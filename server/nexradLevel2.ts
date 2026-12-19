import zlib from 'zlib';
// @ts-expect-error seek-bzip ships CommonJS without bundled .d.ts
import bz2 from 'seek-bzip';
import type { PolarSweepPayload, RadarScopeProductId } from '../src/types';
import { decodePolarSweepBinary, DiskBinaryCache, encodePolarSweepBinary } from './httpPerf';

export type NexradLevel2Moment = 'REF' | 'VEL' | 'SW' | 'RHO' | 'ZDR' | 'PHI';

export interface AwsVolumeEntry {
  key: string;
  iso: string;
  size: number;
}

interface RadialMomentArray {
  firstGateM: number;
  gateSizeM: number;
  numGates: number;
  values: Float32Array; // NaN = below threshold / missing
  rangeFolded?: Uint8Array;
}

interface DecodedRadial {
  azDeg: number;
  elevNum: number;
  elevDeg: number;
  moments: Partial<Record<NexradLevel2Moment, RadialMomentArray>>;
}

interface ElevCutSummary {
  elevNum: number;
  meanElevDeg: number;
  moments: Set<NexradLevel2Moment>;
  radials: DecodedRadial[];
}

export interface DecodedNexradVolume {
  key: string;
  isFullVolume: boolean;
  radialsByElev: Map<number, DecodedRadial[]>;
  cuts: ElevCutSummary[];
  stormMotionMs: { u: number; v: number };
  fetchedAt: number;
}

const POLAR_TTL_MS = 20 * 60_000;
const awsListCache = new Map<string, { ts: number; volumes: AwsVolumeEntry[] }>();
const awsListInFlight = new Map<string, Promise<{ status: 'Live' | 'Fallback/Cached' | 'Unavailable'; volumes: AwsVolumeEntry[] }>>();
const awsVolumeCache = new Map<string, DecodedNexradVolume>();
const awsVolumeInFlight = new Map<string, Promise<DecodedNexradVolume | null>>();
const awsPngCache = new Map<string, { ts: number; png: Buffer }>();
const awsPngInFlight = new Map<string, Promise<Buffer | null>>();
const polarSweepCache = new Map<
  string,
  { ts: number; payload: PolarSweepPayload; gates: Uint8Array; binary: Buffer; rawGrid: Float32Array; actualElevDeg: number }
>();
const polarSweepInFlight = new Map<string, Promise<PolarSweepPayload | null>>();
const polarSweepDiskCache = new DiskBinaryCache('radar-polar-v1', 512 * 1024 * 1024);
const awsPngDiskCache = new DiskBinaryCache('radar-png-v1', 256 * 1024 * 1024);
const radarMercLutCache = new Map<string, Int32Array>();

const PNG_CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = PNG_CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    const srcStart = y * width * 4;
    raw.set(rgba.subarray(srcStart, srcStart + width * 4), rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 1 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function parseAwsKeyTimestamp(key: string): string | null {
  const m = key.match(/[A-Z0-9]{4}(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, yyyy, mm, dd, hh, min, ss] = m;
  return `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}Z`;
}

async function fetchWithRetry(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  retries = 2
): Promise<Response | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal, headers });
      if (resp.ok || resp.status === 206) {
        return resp;
      }
      if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
        return null;
      }
    } catch {
      // Transient UND_ERR_SOCKET / abort — retry with backoff
    } finally {
      clearTimeout(timeout);
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 180 * (attempt + 1)));
    }
  }
  return null;
}

async function listS3Prefix(prefix: string): Promise<AwsVolumeEntry[]> {
  const url = `https://unidata-nexrad-level2.s3.amazonaws.com/?list-type=2&prefix=${encodeURIComponent(prefix)}`;
  try {
    const resp = await fetchWithRetry(
      url,
      { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
      6500,
      2
    );
    if (!resp) return [];
    const xml = await resp.text();
    const out: AwsVolumeEntry[] = [];
    const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
    let m: RegExpExecArray | null;
    while ((m = contentsRe.exec(xml)) !== null) {
      const block = m[1];
      const key = block.match(/<Key>([^<]+)<\/Key>/)?.[1];
      const sizeStr = block.match(/<Size>(\d+)<\/Size>/)?.[1];
      if (!key || !key.endsWith('_V06')) continue;
      const iso = parseAwsKeyTimestamp(key);
      if (!iso) continue;
      out.push({ key, iso, size: Number(sizeStr || 0) });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchAwsNexradVolumes(
  stationId: string,
  limit = 16,
  forceRefresh = false
): Promise<{ status: 'Live' | 'Fallback/Cached' | 'Unavailable'; volumes: AwsVolumeEntry[] }> {
  const stn = stationId.toUpperCase();
  const cached = awsListCache.get(stn);
  if (!forceRefresh && cached && Date.now() - cached.ts < 90_000) {
    return {
      status: cached.volumes.length > 0 ? 'Live' : 'Unavailable',
      volumes: cached.volumes.slice(-limit),
    };
  }

  const inflightKey = `${stn}|${forceRefresh ? '1' : '0'}`;
  const existing = awsListInFlight.get(inflightKey);
  if (existing) {
    const res = await existing;
    return { status: res.status, volumes: res.volumes.slice(-limit) };
  }

  const task = (async (): Promise<{ status: 'Live' | 'Fallback/Cached' | 'Unavailable'; volumes: AwsVolumeEntry[] }> => {
    const now = new Date();
    const yest = new Date(now.getTime() - 24 * 3600_000);
    const fmtDate = (d: Date) =>
      `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(
        d.getUTCDate()
      ).padStart(2, '0')}`;

    const [todayVols, yestVols] = await Promise.all([
      listS3Prefix(`${fmtDate(now)}/${stn}/`),
      now.getUTCHours() < 4 ? listS3Prefix(`${fmtDate(yest)}/${stn}/`) : Promise.resolve([]),
    ]);

    const combined = [...yestVols, ...todayVols].sort((a, b) => a.iso.localeCompare(b.iso));
    if (combined.length > 0) {
      awsListCache.set(stn, { ts: Date.now(), volumes: combined });
      return { status: 'Live', volumes: combined };
    }

    if (cached && cached.volumes.length > 0) {
      return { status: 'Fallback/Cached', volumes: cached.volumes };
    }
    return { status: 'Unavailable', volumes: [] };
  })().finally(() => awsListInFlight.delete(inflightKey));

  awsListInFlight.set(inflightKey, task);
  const full = await task;
  return { status: full.status, volumes: full.volumes.slice(-limit) };
}

function estimateMeanStormMotion(cuts: ElevCutSummary[]): { u: number; v: number } {
  // Estimate horizontal steering vector from lowest Doppler VEL cut via weighted least-squares VAD fit
  const velCut = cuts.find((c) => c.moments.has('VEL'));
  if (!velCut || velCut.radials.length < 30) return { u: 0, v: 0 };

  let sSin2 = 0;
  let sCos2 = 0;
  let sSinCos = 0;
  let sVrSin = 0;
  let sVrCos = 0;
  let count = 0;

  for (let i = 0; i < velCut.radials.length; i += 2) {
    const rad = velCut.radials[i];
    const vel = rad.moments.VEL;
    const ref = rad.moments.REF;
    if (!vel) continue;
    const azRad = (rad.azDeg * Math.PI) / 180;
    const sn = Math.sin(azRad);
    const cs = Math.cos(azRad);

    for (let g = 20; g < Math.min(vel.numGates, 640); g += 4) {
      const vr = vel.values[g];
      if (!Number.isFinite(vr) || Math.abs(vr) > 55) continue;
      if (ref && g < ref.numGates) {
        const dbz = ref.values[g];
        if (!Number.isFinite(dbz) || dbz < 10) continue;
      }
      sSin2 += sn * sn;
      sCos2 += cs * cs;
      sSinCos += sn * cs;
      sVrSin += vr * sn;
      sVrCos += vr * cs;
      count++;
    }
  }

  if (count < 40) return { u: 0, v: 0 };
  const det = sSin2 * sCos2 - sSinCos * sSinCos;
  if (Math.abs(det) < 1e-4) return { u: 0, v: 0 };
  const u = (sVrSin * sCos2 - sVrCos * sSinCos) / det;
  const v = (sVrCos * sSin2 - sVrSin * sSinCos) / det;
  if (!Number.isFinite(u) || !Number.isFinite(v)) return { u: 0, v: 0 };
  const spd = Math.hypot(u, v);
  if (spd > 45) {
    const scale = 45 / spd;
    return { u: u * scale, v: v * scale };
  }
  return { u, v };
}

export async function decodeNexradVolume(
  key: string,
  requireFullVolume = false
): Promise<DecodedNexradVolume | null> {
  const cached = awsVolumeCache.get(key);
  if (
    cached &&
    Date.now() - cached.fetchedAt < POLAR_TTL_MS &&
    (!requireFullVolume || cached.isFullVolume)
  ) {
    awsVolumeCache.delete(key);
    awsVolumeCache.set(key, cached);
    return cached;
  }

  const inflightKey = `${key}|${requireFullVolume ? 'full' : 'low'}`;
  const existing = awsVolumeInFlight.get(inflightKey);
  if (existing) return existing;

  const task = decodeNexradVolumeUncached(key, requireFullVolume).finally(() =>
    awsVolumeInFlight.delete(inflightKey)
  );
  awsVolumeInFlight.set(inflightKey, task);
  return task;
}

async function decodeNexradVolumeUncached(
  key: string,
  requireFullVolume: boolean
): Promise<DecodedNexradVolume | null> {
  const cached = awsVolumeCache.get(key);
  if (
    cached &&
    Date.now() - cached.fetchedAt < POLAR_TTL_MS &&
    (!requireFullVolume || cached.isFullVolume)
  ) {
    return cached;
  }

  const url = `https://unidata-nexrad-level2.s3.amazonaws.com/${key}`;
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'FOT-Meteorological-Services/1.0',
    };
    if (!requireFullVolume) {
      // 8.8 MB reliably covers Volume Header + Meta + full split-cut 0.5°/0.9° super-res REF + VEL/ZDR/RHO sweeps
      headers.Range = 'bytes=0-8800000';
    }
    const resp = await fetchWithRetry(url, headers, requireFullVolume ? 22_000 : 14_000, 2);
    if (!resp) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 64 || buf.toString('ascii', 0, 4) !== 'AR2V') return null;

    const radialsByElev = new Map<number, DecodedRadial[]>();
    let pos = 24;
    let seenPastLowCuts = false;

    while (pos + 4 <= buf.length && (requireFullVolume || !seenPastLowCuts)) {
      const rawSz = buf.readInt32BE(pos);
      pos += 4;
      const absSz = Math.abs(rawSz);
      if (absSz === 0 || pos + absSz > buf.length) break;
      const chunk = buf.subarray(pos, pos + absSz);
      pos += absSz;

      let decompressed: Buffer;
      if (chunk.length >= 2 && chunk[0] === 0x42 && chunk[1] === 0x5a) {
        try {
          decompressed = Buffer.from(bz2.decode(chunk));
        } catch {
          continue;
        }
      } else {
        decompressed = chunk;
      }

      let mpos = 0;
      while (mpos + 32 <= decompressed.length) {
        const msgSizeHalfwords = decompressed.readUInt16BE(mpos + 12);
        const msgType = decompressed[mpos + 15];

        if (msgType === 31 && msgSizeHalfwords > 0) {
          const p = mpos + 28;
          if (p + 36 > decompressed.length) break;
          const elevNum = decompressed[p + 22];
          if (!requireFullVolume && elevNum > 5) {
            seenPastLowCuts = true;
            break;
          }
          const azDeg = decompressed.readFloatBE(p + 12);
          const elevDeg = decompressed.readFloatBE(p + 24);
          const dataBlockCount = decompressed.readUInt16BE(p + 30);
          const moments: DecodedRadial['moments'] = {};

          for (let b = 0; b < dataBlockCount; b++) {
            const ptrOff = p + 32 + b * 4;
            if (ptrOff + 4 > decompressed.length) break;
            const ptr = decompressed.readUInt32BE(ptrOff);
            const bp = p + ptr;
            if (bp + 28 > decompressed.length) continue;
            if (decompressed[bp] !== 68) continue;

            const name = decompressed.toString('ascii', bp + 1, bp + 4).trim() as NexradLevel2Moment;
            if (
              name !== 'REF' &&
              name !== 'VEL' &&
              name !== 'SW' &&
              name !== 'RHO' &&
              name !== 'ZDR' &&
              name !== 'PHI'
            ) {
              continue;
            }

            const numGates = decompressed.readUInt16BE(bp + 8);
            const firstGateM = decompressed.readUInt16BE(bp + 10);
            const gateSizeM = decompressed.readUInt16BE(bp + 12);
            const wordSize = decompressed[bp + 19];
            const scale = decompressed.readFloatBE(bp + 20);
            const offset = decompressed.readFloatBE(bp + 24);
            const dataStart = bp + 28;
            const bytesPerGate = wordSize === 16 ? 2 : 1;
            if (dataStart + numGates * bytesPerGate > decompressed.length || scale === 0) continue;

            const values = new Float32Array(numGates);
            const rangeFolded = name === 'VEL' ? new Uint8Array(numGates) : undefined;
            for (let g = 0; g < numGates; g++) {
              const rawVal =
                bytesPerGate === 2
                  ? decompressed.readUInt16BE(dataStart + g * 2)
                  : decompressed[dataStart + g];
              if (rawVal === 0) {
                values[g] = Number.NaN;
              } else if (rawVal === 1) {
                values[g] = Number.NaN;
                if (rangeFolded) rangeFolded[g] = 1;
              } else {
                values[g] = (rawVal - offset) / scale;
              }
            }

            moments[name] = {
              firstGateM,
              gateSizeM,
              numGates,
              values,
              rangeFolded,
            };
          }

          let list = radialsByElev.get(elevNum);
          if (!list) {
            list = [];
            radialsByElev.set(elevNum, list);
          }
          list.push({ azDeg, elevNum, elevDeg, moments });
          mpos += 12 + msgSizeHalfwords * 2;
        } else {
          mpos += 2432;
        }
      }
    }

    if (radialsByElev.size === 0) return null;

    const cuts: ElevCutSummary[] = [];
    for (const [elevNum, list] of radialsByElev) {
      list.sort((a, b) => a.azDeg - b.azDeg);
      let elevSum = 0;
      const mSet = new Set<NexradLevel2Moment>();
      for (const r of list) {
        elevSum += Number.isFinite(r.elevDeg) ? r.elevDeg : 0.5;
        for (const k of Object.keys(r.moments) as NexradLevel2Moment[]) mSet.add(k);
      }
      cuts.push({
        elevNum,
        meanElevDeg: Number((elevSum / Math.max(1, list.length)).toFixed(2)),
        moments: mSet,
        radials: list,
      });
    }
    cuts.sort((a, b) => a.meanElevDeg - b.meanElevDeg || a.elevNum - b.elevNum);

    if (awsVolumeCache.size > 64) {
      const oldest = awsVolumeCache.keys().next().value;
      if (oldest) awsVolumeCache.delete(oldest);
    }

    const decoded: DecodedNexradVolume = {
      key,
      isFullVolume: requireFullVolume,
      radialsByElev,
      cuts,
      stormMotionMs: estimateMeanStormMotion(cuts),
      fetchedAt: Date.now(),
    };
    awsVolumeCache.set(key, decoded);
    return decoded;
  } catch {
    return null;
  }
}

export function computeBeamHeightAglMeters(
  rangeKm: number,
  elevDeg: number,
  towerElevM = 0
): number {
  const Re = 6371.0 * (4 / 3); // Standard 4/3 effective Earth radius (km)
  const elevRad = (elevDeg * Math.PI) / 180;
  const hKm =
    Math.sqrt(rangeKm * rangeKm + Re * Re + 2 * rangeKm * Re * Math.sin(elevRad)) - Re;
  return Math.max(0, Math.round(hKm * 1000 + towerElevM * 0));
}

function lookupAzimuthRadial(radials: DecodedRadial[], targetAz: number): DecodedRadial | null {
  const n = radials.length;
  if (n === 0) return null;
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (radials[mid].azDeg < targetAz) lo = mid + 1;
    else hi = mid - 1;
  }
  const idxA = ((lo % n) + n) % n;
  const idxB = (idxA - 1 + n) % n;
  const diffA = Math.min(Math.abs(radials[idxA].azDeg - targetAz), 360 - Math.abs(radials[idxA].azDeg - targetAz));
  const diffB = Math.min(Math.abs(radials[idxB].azDeg - targetAz), 360 - Math.abs(radials[idxB].azDeg - targetAz));
  return diffA <= diffB ? radials[idxA] : radials[idxB];
}

function sampleMomentAtDistance(mom: RadialMomentArray | undefined, distM: number): number {
  if (!mom || distM < mom.firstGateM) return Number.NaN;
  const gateIdx = Math.floor((distM - mom.firstGateM) / mom.gateSizeM);
  if (gateIdx < 0 || gateIdx >= mom.numGates) return Number.NaN;
  return mom.values[gateIdx];
}

function isRangeFoldedAtDistance(mom: RadialMomentArray | undefined, distM: number): boolean {
  if (!mom || !mom.rangeFolded || distM < mom.firstGateM) return false;
  const gateIdx = Math.floor((distM - mom.firstGateM) / mom.gateSizeM);
  if (gateIdx < 0 || gateIdx >= mom.numGates) return false;
  return mom.rangeFolded[gateIdx] === 1;
}

function selectCutForTilt(
  cuts: ElevCutSummary[],
  targetTiltDeg: number,
  requiredMoment?: NexradLevel2Moment
): ElevCutSummary | null {
  if (cuts.length === 0) return null;
  const pool = requiredMoment ? cuts.filter((c) => c.moments.has(requiredMoment)) : cuts;
  const basePool = pool.length > 0 ? pool : cuts;
  // Strongly prefer azimuthally complete 360°/720° sweeps over partial truncated cuts
  const completePool = basePool.filter((c) => c.radials.length >= 300);
  const searchPool = completePool.length > 0 ? completePool : basePool;

  let best = searchPool[0];
  let bestScore = Math.abs(best.meanElevDeg - targetTiltDeg) - (best.radials.length >= 540 ? 0.04 : 0);
  for (const c of searchPool) {
    const score = Math.abs(c.meanElevDeg - targetTiltDeg) - (c.radials.length >= 540 ? 0.04 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export interface ProductSpec {
  unit: string;
  minVal: number;
  maxVal: number;
  paletteRgba: number[]; // length 256 * 4
  hcaLabels?: string[];
}

function buildLinearPalette(
  stops: Array<{ t: number; rgba: [number, number, number, number] }>,
  discrete = false
): number[] {
  const out = new Array<number>(256 * 4).fill(0);
  // Index 0: transparent, Index 254: range-folded purple, Index 255: clutter slate
  for (let i = 1; i <= 253; i++) {
    const frac = (i - 1) / 252;
    let c: [number, number, number, number] = stops[stops.length - 1].rgba;
    if (discrete) {
      for (let s = stops.length - 1; s >= 0; s--) {
        if (frac >= stops[s].t) {
          c = stops[s].rgba;
          break;
        }
      }
    } else {
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let s = 0; s < stops.length - 1; s++) {
        if (frac >= stops[s].t && frac <= stops[s + 1].t) {
          s0 = stops[s];
          s1 = stops[s + 1];
          break;
        }
      }
      const span = Math.max(1e-6, s1.t - s0.t);
      const u = Math.max(0, Math.min(1, (frac - s0.t) / span));
      c = [
        Math.round(s0.rgba[0] + (s1.rgba[0] - s0.rgba[0]) * u),
        Math.round(s0.rgba[1] + (s1.rgba[1] - s0.rgba[1]) * u),
        Math.round(s0.rgba[2] + (s1.rgba[2] - s0.rgba[2]) * u),
        Math.round(s0.rgba[3] + (s1.rgba[3] - s0.rgba[3]) * u),
      ];
    }
    out[i * 4] = c[0];
    out[i * 4 + 1] = c[1];
    out[i * 4 + 2] = c[2];
    out[i * 4 + 3] = c[3];
  }
  // 254 = Range Folded Purple
  out[254 * 4] = 138;
  out[254 * 4 + 1] = 43;
  out[254 * 4 + 2] = 226;
  out[254 * 4 + 3] = 225;
  // 255 = Clutter / Low SNR
  out[255 * 4] = 71;
  out[255 * 4 + 1] = 85;
  out[255 * 4 + 2] = 105;
  out[255 * 4 + 3] = 150;
  return out;
}

const DBZ_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [153, 204, 255, 195] }, // 2 dBZ
  { t: 0.11, rgba: [0, 153, 255, 220] }, // 10 dBZ
  { t: 0.19, rgba: [0, 255, 102, 232] }, // 15 dBZ
  { t: 0.26, rgba: [0, 204, 0, 238] }, // 20 dBZ
  { t: 0.34, rgba: [0, 153, 0, 242] }, // 25 dBZ
  { t: 0.41, rgba: [0, 102, 0, 246] }, // 30 dBZ
  { t: 0.49, rgba: [255, 255, 51, 248] }, // 35 dBZ
  { t: 0.57, rgba: [255, 204, 0, 250] }, // 40 dBZ
  { t: 0.64, rgba: [255, 153, 0, 252] }, // 45 dBZ
  { t: 0.72, rgba: [255, 102, 0, 254] }, // 50 dBZ
  { t: 0.80, rgba: [255, 0, 153, 255] }, // 55 dBZ
  { t: 0.88, rgba: [153, 51, 204, 255] }, // 60 dBZ
  { t: 0.95, rgba: [102, 0, 153, 255] }, // 65+ dBZ
];

const VEL_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [0, 255, 255, 250] }, // -60 kt
  { t: 0.17, rgba: [0, 224, 150, 246] }, // -40 kt
  { t: 0.33, rgba: [0, 196, 64, 240] }, // -20 kt
  { t: 0.42, rgba: [20, 148, 42, 225] }, // -10 kt
  { t: 0.48, rgba: [92, 98, 108, 165] }, // 0 kt
  { t: 0.52, rgba: [132, 62, 62, 205] }, // +2 kt
  { t: 0.58, rgba: [184, 42, 42, 232] }, // +10 kt
  { t: 0.67, rgba: [236, 36, 36, 244] }, // +20 kt
  { t: 0.83, rgba: [255, 96, 28, 250] }, // +40 kt
  { t: 1.0, rgba: [255, 196, 255, 255] }, // +60 kt
];

const CC_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [56, 82, 128, 195] }, // 0.55
  { t: 0.30, rgba: [56, 152, 236, 230] }, // 0.70
  { t: 0.50, rgba: [245, 212, 36, 242] }, // 0.80
  { t: 0.70, rgba: [249, 115, 22, 246] }, // 0.90
  { t: 0.80, rgba: [225, 29, 72, 250] }, // 0.95
  { t: 0.86, rgba: [236, 72, 153, 252] }, // 0.98
  { t: 0.90, rgba: [248, 180, 230, 254] }, // 1.00
  { t: 0.96, rgba: [255, 255, 255, 255] }, // 1.03+
];

const ZDR_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [109, 40, 217, 215] }, // -2.0 dB
  { t: 0.25, rgba: [59, 130, 246, 225] }, // 0.0
  { t: 0.35, rgba: [16, 185, 129, 234] }, // +0.8
  { t: 0.48, rgba: [163, 230, 53, 242] }, // +1.8
  { t: 0.62, rgba: [250, 204, 21, 248] }, // +3.0
  { t: 0.78, rgba: [249, 115, 22, 252] }, // +4.2
  { t: 0.90, rgba: [239, 68, 68, 254] }, // +5.2
  { t: 1.0, rgba: [236, 72, 153, 255] }, // +6.0
];

const KDP_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [71, 85, 105, 180] }, // -0.5 deg/km
  { t: 0.14, rgba: [56, 189, 248, 215] }, // 0.3
  { t: 0.28, rgba: [16, 185, 129, 232] }, // 1.0
  { t: 0.45, rgba: [250, 204, 21, 246] }, // 2.0
  { t: 0.65, rgba: [249, 115, 22, 250] }, // 3.2
  { t: 0.85, rgba: [239, 68, 68, 254] }, // 4.5
  { t: 1.0, rgba: [236, 72, 153, 255] }, // 6.0
];

const SNOW_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [186, 230, 253, 195] }, // 0.2 cm/h
  { t: 0.15, rgba: [56, 189, 248, 220] }, // 1.0
  { t: 0.32, rgba: [59, 130, 246, 235] }, // 2.5
  { t: 0.50, rgba: [99, 102, 241, 244] }, // 4.5
  { t: 0.72, rgba: [168, 85, 247, 250] }, // 7.0
  { t: 1.0, rgba: [236, 72, 153, 255] }, // 10+ cm/h
];

const RAIN_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [134, 239, 172, 195] }, // 0.5 mm/h
  { t: 0.15, rgba: [34, 197, 94, 225] }, // 5
  { t: 0.35, rgba: [250, 204, 21, 240] }, // 15
  { t: 0.58, rgba: [249, 115, 22, 248] }, // 35
  { t: 0.80, rgba: [239, 68, 68, 254] }, // 65
  { t: 1.0, rgba: [217, 70, 239, 255] }, // 100+ mm/h
];

const SHEAR_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [56, 189, 248, 210] }, // -12 x10^-3/s (anticyclonic)
  { t: 0.28, rgba: [59, 130, 246, 190] },
  { t: 0.45, rgba: [71, 85, 105, 110] }, // near zero
  { t: 0.56, rgba: [250, 204, 21, 225] }, // +2
  { t: 0.72, rgba: [249, 115, 22, 246] }, // +5
  { t: 0.86, rgba: [239, 68, 68, 252] }, // +8
  { t: 1.0, rgba: [244, 63, 94, 255] }, // +12
];

const SW_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [51, 65, 85, 165] }, // 1 kt
  { t: 0.25, rgba: [56, 189, 248, 210] }, // 6 kt
  { t: 0.5, rgba: [250, 204, 21, 238] }, // 12 kt
  { t: 0.75, rgba: [249, 115, 22, 248] }, // 18 kt
  { t: 1.0, rgba: [239, 68, 68, 255] }, // 26+ kt
];

const VIL_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [56, 189, 248, 195] }, // 2 kg/m2
  { t: 0.16, rgba: [16, 185, 129, 225] }, // 10
  { t: 0.35, rgba: [250, 204, 21, 242] }, // 22
  { t: 0.58, rgba: [249, 115, 22, 248] }, // 38
  { t: 0.80, rgba: [239, 68, 68, 254] }, // 52
  { t: 1.0, rgba: [236, 72, 153, 255] }, // 70+
];

const EET_STOPS: Array<{ t: number; rgba: [number, number, number, number] }> = [
  { t: 0.0, rgba: [56, 189, 248, 190] }, // 5 kft
  { t: 0.22, rgba: [16, 185, 129, 220] }, // 18 kft
  { t: 0.45, rgba: [250, 204, 21, 240] }, // 30 kft
  { t: 0.68, rgba: [249, 115, 22, 248] }, // 44 kft
  { t: 0.88, rgba: [239, 68, 68, 254] }, // 56 kft
  { t: 1.0, rgba: [236, 72, 153, 255] }, // 65 kft
];

const HCA_LABELS = [
  'None',
  'Clutter / Bio',
  'Dry Snow',
  'Ice Crystals',
  'Wet Snow / Bright Band',
  'Graupel',
  'Light / Mod Rain',
  'Heavy Rain',
  'Hail / Big Drops',
];

function buildHcaPalette(): number[] {
  const colors: Record<number, [number, number, number, number]> = {
    1: [100, 116, 139, 185], // Clutter
    2: [56, 189, 248, 232], // Dry Snow
    3: [186, 230, 253, 220], // Ice Crystals
    4: [129, 140, 248, 242], // Wet Snow / Melting
    5: [249, 115, 22, 246], // Graupel
    6: [34, 197, 94, 238], // Light/Mod Rain
    7: [22, 163, 74, 248], // Heavy Rain
    8: [236, 72, 153, 255], // Hail / Big Drops
  };
  const out = new Array<number>(256 * 4).fill(0);
  for (let i = 1; i <= 253; i++) {
    const cls = Math.round(1 + ((i - 1) / 252) * 7);
    const c = colors[cls] || colors[2];
    out[i * 4] = c[0];
    out[i * 4 + 1] = c[1];
    out[i * 4 + 2] = c[2];
    out[i * 4 + 3] = c[3];
  }
  return out;
}

export function getRadarScopeProductSpec(product: RadarScopeProductId): ProductSpec {
  switch (product) {
    case 'BREF':
    case 'CREF':
      return { unit: 'dBZ', minVal: 2, maxVal: 70, paletteRgba: buildLinearPalette(DBZ_STOPS, true) };
    case 'RSNO':
      return { unit: 'cm/h', minVal: 0.2, maxVal: 10, paletteRgba: buildLinearPalette(SNOW_STOPS) };
    case 'RRAI':
      return { unit: 'mm/h', minVal: 0.5, maxVal: 100, paletteRgba: buildLinearPalette(RAIN_STOPS) };
    case 'BVEL':
    case 'SRV':
      return { unit: 'kt', minVal: -60, maxVal: 60, paletteRgba: buildLinearPalette(VEL_STOPS) };
    case 'AZSHEAR':
      return { unit: '10⁻³ s⁻¹', minVal: -12, maxVal: 12, paletteRgba: buildLinearPalette(SHEAR_STOPS) };
    case 'SW':
      return { unit: 'kt', minVal: 1, maxVal: 26, paletteRgba: buildLinearPalette(SW_STOPS) };
    case 'CC':
      return { unit: 'RhoHV', minVal: 0.55, maxVal: 1.05, paletteRgba: buildLinearPalette(CC_STOPS) };
    case 'ZDR':
      return { unit: 'dB', minVal: -2.0, maxVal: 6.0, paletteRgba: buildLinearPalette(ZDR_STOPS) };
    case 'KDP':
      return { unit: '°/km', minVal: -0.5, maxVal: 6.0, paletteRgba: buildLinearPalette(KDP_STOPS) };
    case 'HCA':
      return {
        unit: 'Class',
        minVal: 1,
        maxVal: 8,
        paletteRgba: buildHcaPalette(),
        hcaLabels: HCA_LABELS,
      };
    case 'VIL':
      return { unit: 'kg/m²', minVal: 2, maxVal: 70, paletteRgba: buildLinearPalette(VIL_STOPS) };
    case 'EET':
      return { unit: 'kft', minVal: 5, maxVal: 65, paletteRgba: buildLinearPalette(EET_STOPS) };
    case 'OHP':
      return { unit: 'mm', minVal: 0.5, maxVal: 75, paletteRgba: buildLinearPalette(RAIN_STOPS) };
  }
}

function classifyHydrometeor(dbz: number, zdr: number, cc: number, kdp: number): number {
  if (!Number.isFinite(dbz) || dbz < 2) return 0;
  if (Number.isFinite(cc) && cc < 0.72) return 1; // Clutter / Non-Met
  if (dbz >= 52 && ((Number.isFinite(zdr) && zdr < 1.2) || (Number.isFinite(cc) && cc < 0.94))) {
    return 8; // Hail / Big Drops
  }
  if (Number.isFinite(cc) && cc >= 0.74 && cc < 0.935 && Number.isFinite(zdr) && zdr > 1.2) {
    return 4; // Wet Snow / Melting Bright Band
  }
  if (dbz >= 36 && Number.isFinite(zdr) && zdr <= 0.8 && Number.isFinite(cc) && cc >= 0.94) {
    return 5; // Graupel
  }
  if (dbz >= 40 && ((Number.isFinite(kdp) && kdp >= 1.2) || (Number.isFinite(zdr) && zdr >= 1.8))) {
    return 7; // Heavy Rain
  }
  if (dbz >= 22 && Number.isFinite(zdr) && zdr >= 0.9 && Number.isFinite(cc) && cc >= 0.96) {
    return 6; // Light/Mod Rain
  }
  if (dbz < 16 && Number.isFinite(zdr) && zdr >= 0.4) {
    return 3; // Ice Crystals / Plates
  }
  return 2; // Dry Snow
}

export async function buildPolarSweepBinary(
  key: string,
  stationId: string,
  radarLat: number,
  radarLng: number,
  elevationM: number,
  product: RadarScopeProductId,
  tiltDeg: number
): Promise<Buffer | null> {
  const cacheKey = `${key}|${product}|${tiltDeg.toFixed(1)}`;
  const cached = polarSweepCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < POLAR_TTL_MS) {
    polarSweepCache.delete(cacheKey);
    polarSweepCache.set(cacheKey, cached);
    return cached.binary;
  }
  const diskBuf = await polarSweepDiskCache.get(cacheKey, POLAR_TTL_MS);
  if (diskBuf) return diskBuf;
  const payload = await buildPolarSweepPayload(key, stationId, radarLat, radarLng, elevationM, product, tiltDeg);
  if (!payload) return null;
  const afterCached = polarSweepCache.get(cacheKey);
  return afterCached ? afterCached.binary : encodePolarSweepBinary(payload);
}

export async function buildPolarSweepPayload(
  key: string,
  stationId: string,
  radarLat: number,
  radarLng: number,
  elevationM: number,
  product: RadarScopeProductId,
  tiltDeg: number
): Promise<PolarSweepPayload | null> {
  const cacheKey = `${key}|${product}|${tiltDeg.toFixed(1)}`;
  const cached = polarSweepCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < POLAR_TTL_MS) {
    polarSweepCache.delete(cacheKey);
    polarSweepCache.set(cacheKey, cached);
    return cached.payload;
  }

  const existing = polarSweepInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<PolarSweepPayload | null> => {
    const diskBuf = await polarSweepDiskCache.get(cacheKey, POLAR_TTL_MS);
    if (diskBuf) {
      try {
        const decoded = decodePolarSweepBinary(diskBuf);
        const payload: PolarSweepPayload = {
          ...decoded.payload,
          dataB64: Buffer.from(decoded.gates.buffer, decoded.gates.byteOffset, decoded.gates.byteLength).toString('base64'),
        };
        const rawGrid = new Float32Array(decoded.gates.length).fill(Number.NaN);
        const span = Math.max(1e-6, payload.maxVal - payload.minVal);
        for (let i = 0; i < decoded.gates.length; i++) {
          const q = decoded.gates[i]!;
          if (q >= 1 && q <= 253) {
            rawGrid[i] = payload.minVal + ((q - 1) / 252) * span;
          }
        }
        if (polarSweepCache.size > 192) {
          const oldest = polarSweepCache.keys().next().value;
          if (oldest) polarSweepCache.delete(oldest);
        }
        polarSweepCache.set(cacheKey, {
          ts: Date.now(),
          payload,
          gates: decoded.gates,
          binary: diskBuf,
          rawGrid,
          actualElevDeg: payload.actualElevDeg,
        });
        return payload;
      } catch {
        // Recompute on invalid disk entry
      }
    }

    const needsFull =
      tiltDeg > 0.95 || product === 'CREF' || product === 'VIL' || product === 'EET';
    const volume = await decodeNexradVolume(key, needsFull);
    if (!volume || volume.cuts.length === 0) return null;

    const needMoment: NexradLevel2Moment | undefined =
      product === 'BVEL' || product === 'SRV' || product === 'AZSHEAR'
        ? 'VEL'
        : product === 'SW'
        ? 'SW'
        : product === 'CC'
        ? 'RHO'
        : product === 'ZDR'
        ? 'ZDR'
        : product === 'KDP'
        ? 'PHI'
        : 'REF';

    const baseCut = selectCutForTilt(volume.cuts, tiltDeg, needMoment);
    if (!baseCut || baseCut.radials.length === 0) return null;

    const refGateCut = selectCutForTilt(volume.cuts, baseCut.meanElevDeg, 'REF') || baseCut;

    const firstGateM = 2125;
    const gateSizeM = 250;
    const numGates = 1192;
    const isSuperResAz = baseCut.radials.length >= 540;
    const numAzimuths = isSuperResAz ? 720 : 360;
    const azimuthStepDeg = 360 / numAzimuths;

    const spec = getRadarScopeProductSpec(product);
    const rawGrid = new Float32Array(numAzimuths * numGates).fill(Number.NaN);
    const qData = new Uint8Array(numAzimuths * numGates);

    const isColumnProduct = product === 'CREF' || product === 'VIL' || product === 'EET';
    const refCuts = isColumnProduct ? volume.cuts.filter((c) => c.moments.has('REF')) : [];

    for (let a = 0; a < numAzimuths; a++) {
      const azDeg = (a + 0.5) * azimuthStepDeg;
      const rad = lookupAzimuthRadial(baseCut.radials, azDeg);
      if (!rad) continue;
      const refRad =
        rad.moments.REF ? rad : lookupAzimuthRadial(refGateCut.radials, azDeg);
      const leftRad =
        product === 'AZSHEAR'
          ? lookupAzimuthRadial(baseCut.radials, (azDeg - azimuthStepDeg + 360) % 360)
          : null;
      const rightRad =
        product === 'AZSHEAR'
          ? lookupAzimuthRadial(baseCut.radials, (azDeg + azimuthStepDeg) % 360)
          : null;
      const azStepRad = ((azimuthStepDeg * 2) * Math.PI) / 180;

      const colRadials = isColumnProduct
        ? refCuts.map((c) => ({
            elevDeg: c.meanElevDeg,
            rad: lookupAzimuthRadial(c.radials, azDeg),
          }))
        : [];

      const azRad = (azDeg * Math.PI) / 180;
      const stormVr =
        volume.stormMotionMs.u * Math.sin(azRad) + volume.stormMotionMs.v * Math.cos(azRad);

      for (let g = 0; g < numGates; g++) {
        const distM = firstGateM + g * gateSizeM;
        const cellIdx = a * numGates + g;

        if (isColumnProduct) {
          let maxDbz = Number.NaN;
          let topKm = Number.NaN;
          const pts: Array<{ hM: number; zLin: number }> = [];
          const rangeKm = distM / 1000;

          for (const cr of colRadials) {
            const zVal = sampleMomentAtDistance(cr.rad?.moments.REF, distM);
            if (!Number.isFinite(zVal) || zVal < 2) continue;
            if (!Number.isFinite(maxDbz) || zVal > maxDbz) maxDbz = zVal;
            const hM = computeBeamHeightAglMeters(rangeKm, cr.elevDeg, elevationM);
            if (zVal >= 18.5) {
              const topEstKm = hM / 1000;
              if (!Number.isFinite(topKm) || topEstKm > topKm) topKm = topEstKm;
            }
            if (product === 'VIL' && zVal >= 5) {
              const capped = Math.min(56, zVal);
              pts.push({ hM, zLin: Math.pow(10, capped / 10) });
            }
          }

          if (product === 'CREF') {
            rawGrid[cellIdx] = maxDbz;
          } else if (product === 'EET') {
            rawGrid[cellIdx] = Number.isFinite(topKm) ? topKm * 3.28084 : Number.NaN;
          } else if (product === 'VIL') {
            if (pts.length >= 1) {
              let vil = 0;
              if (pts.length === 1) {
                vil = 3.44e-6 * Math.pow(pts[0].zLin, 4 / 7) * 1200;
              } else {
                for (let k = 0; k < pts.length - 1; k++) {
                  const dh = Math.max(250, pts[k + 1].hM - pts[k].hM);
                  const zAvg = 0.5 * (pts[k].zLin + pts[k + 1].zLin);
                  vil += 3.44e-6 * Math.pow(zAvg, 4 / 7) * dh;
                }
              }
              rawGrid[cellIdx] = vil >= 1.5 ? vil : Number.NaN;
            }
          }
        } else if (product === 'BREF' || product === 'RSNO' || product === 'RRAI' || product === 'OHP') {
          const dbz = sampleMomentAtDistance(rad.moments.REF ?? refRad?.moments.REF, distM);
          if (!Number.isFinite(dbz) || dbz < 2) continue;
          if (product === 'BREF') {
            rawGrid[cellIdx] = dbz;
          } else if (product === 'RSNO') {
            if (dbz < 5) continue;
            const zLin = Math.pow(10, dbz / 10);
            const liqMmHr = Math.pow(zLin / 75, 0.5);
            rawGrid[cellIdx] = liqMmHr * 1.2;
          } else {
            if (dbz < 10) continue;
            const zLin = Math.pow(10, dbz / 10);
            const rainMmHr = Math.pow(zLin / 300, 1 / 1.4);
            rawGrid[cellIdx] = rainMmHr;
          }
        } else if (product === 'BVEL' || product === 'SRV') {
          if (isRangeFoldedAtDistance(rad.moments.VEL, distM)) {
            qData[cellIdx] = 254;
            continue;
          }
          const vMs = sampleMomentAtDistance(rad.moments.VEL, distM);
          if (!Number.isFinite(vMs)) continue;
          const refDbz = sampleMomentAtDistance(refRad?.moments.REF, distM);
          if (Number.isFinite(refDbz) && refDbz < -5) continue;
          const adjMs = product === 'SRV' ? vMs - stormVr : vMs;
          rawGrid[cellIdx] = adjMs * 1.94384;
        } else if (product === 'AZSHEAR') {
          const vL = sampleMomentAtDistance(leftRad?.moments.VEL, distM);
          const vR = sampleMomentAtDistance(rightRad?.moments.VEL, distM);
          const refDbz = sampleMomentAtDistance(refRad?.moments.REF, distM);
          if (!Number.isFinite(vL) || !Number.isFinite(vR) || !Number.isFinite(refDbz) || refDbz < 10) continue;
          const dv = vR - vL;
          if (Math.abs(dv) > 45) continue;
          const shear = (dv / Math.max(1200, distM * azStepRad)) * 1000;
          if (Math.abs(shear) >= 0.4) rawGrid[cellIdx] = shear;
        } else if (product === 'SW') {
          const swMs = sampleMomentAtDistance(rad.moments.SW, distM);
          if (!Number.isFinite(swMs)) continue;
          rawGrid[cellIdx] = swMs * 1.94384;
        } else if (product === 'CC' || product === 'ZDR' || product === 'KDP' || product === 'HCA') {
          const refDbz = sampleMomentAtDistance(refRad?.moments.REF, distM);
          if (!Number.isFinite(refDbz) || refDbz < 0) continue;
          if (product === 'CC') {
            rawGrid[cellIdx] = sampleMomentAtDistance(rad.moments.RHO, distM);
          } else if (product === 'ZDR') {
            rawGrid[cellIdx] = sampleMomentAtDistance(rad.moments.ZDR, distM);
          } else if (product === 'KDP') {
            if (refDbz < 16) continue;
            const phiM = rad.moments.PHI;
            if (!phiM) continue;
            const p1 = sampleMomentAtDistance(phiM, distM - 1000);
            const p2 = sampleMomentAtDistance(phiM, distM + 1000);
            if (!Number.isFinite(p1) || !Number.isFinite(p2)) continue;
            let dPhi = p2 - p1;
            if (dPhi < -180) dPhi += 360;
            if (dPhi > 180) dPhi -= 360;
            const kdp = (0.5 * dPhi) / 2.0;
            if (kdp >= -0.8 && kdp <= 9.0) rawGrid[cellIdx] = kdp;
          } else {
            const zdr = sampleMomentAtDistance(rad.moments.ZDR, distM);
            const cc = sampleMomentAtDistance(rad.moments.RHO, distM);
            let kdp = Number.NaN;
            if (rad.moments.PHI) {
              const p1 = sampleMomentAtDistance(rad.moments.PHI, distM - 1000);
              const p2 = sampleMomentAtDistance(rad.moments.PHI, distM + 1000);
              if (Number.isFinite(p1) && Number.isFinite(p2)) {
                let dPhi = p2 - p1;
                if (dPhi < -180) dPhi += 360;
                if (dPhi > 180) dPhi -= 360;
                kdp = 0.25 * dPhi;
              }
            }
            const cls = classifyHydrometeor(refDbz, zdr, cc, kdp);
            if (cls > 0) rawGrid[cellIdx] = cls;
          }
        }

        const val = rawGrid[cellIdx];
        if (!Number.isFinite(val)) continue;
        if (val < spec.minVal && product !== 'BVEL' && product !== 'SRV' && product !== 'AZSHEAR' && product !== 'ZDR' && product !== 'KDP' && product !== 'CC') {
          continue;
        }
        const clamped = Math.max(spec.minVal, Math.min(spec.maxVal, val));
        const norm = (clamped - spec.minVal) / Math.max(1e-6, spec.maxVal - spec.minVal);
        qData[cellIdx] = Math.max(1, Math.min(253, Math.round(1 + norm * 252)));
      }
    }

    const iso = parseAwsKeyTimestamp(key) || new Date().toISOString();
    const payloadMeta: PolarSweepPayload = {
      available: true,
      stationId,
      network: 'NEXRAD',
      product,
      tiltDeg,
      actualElevDeg: baseCut.meanElevDeg,
      iso,
      unit: spec.unit,
      source: 'Live',
      decoderMode: 'Live 250m Polar',
      radarLat,
      radarLng,
      elevationM,
      firstGateM,
      gateSizeM,
      numGates,
      numAzimuths,
      azimuthStepDeg,
      minVal: spec.minVal,
      maxVal: spec.maxVal,
      dataB64: '',
      paletteRgba: spec.paletteRgba,
      hcaLabels: spec.hcaLabels,
    };

    const binary = encodePolarSweepBinary(payloadMeta, qData);
    polarSweepDiskCache.setBackground(cacheKey, binary);

    const payload: PolarSweepPayload = {
      ...payloadMeta,
      dataB64: Buffer.from(qData).toString('base64'),
    };

    if (polarSweepCache.size > 192) {
      const oldest = polarSweepCache.keys().next().value;
      if (oldest) polarSweepCache.delete(oldest);
    }
    polarSweepCache.set(cacheKey, {
      ts: Date.now(),
      payload,
      gates: qData,
      binary,
      rawGrid,
      actualElevDeg: baseCut.meanElevDeg,
    });

    return payload;
  })().finally(() => polarSweepInFlight.delete(cacheKey));

  polarSweepInFlight.set(cacheKey, task);
  return task;
}

export async function inspectPolarGate(
  key: string,
  stationId: string,
  radarLat: number,
  radarLng: number,
  elevationM: number,
  product: RadarScopeProductId,
  tiltDeg: number,
  targetLat: number,
  targetLng: number
): Promise<{
  rawValue: number | null;
  valueDisplay: string;
  unit: string;
  rangeKm: number;
  azimuthDeg: number;
  actualElevDeg: number;
  beamHeightAglM: number;
  beamHeightAglFt: number;
} | null> {
  const payload = await buildPolarSweepPayload(
    key,
    stationId,
    radarLat,
    radarLng,
    elevationM,
    product,
    tiltDeg
  );
  if (!payload) return null;
  const cacheKey = `${key}|${product}|${tiltDeg.toFixed(1)}`;
  const cached = polarSweepCache.get(cacheKey);
  if (!cached) return null;

  const cosLat = Math.cos((radarLat * Math.PI) / 180);
  const dyM = (targetLat - radarLat) * 111132.0;
  const dxM = (targetLng - radarLng) * 111320.0 * cosLat;
  const distM = Math.hypot(dxM, dyM);
  const rangeKm = distM / 1000;
  let azDeg = (Math.atan2(dxM, dyM) * 180) / Math.PI;
  if (azDeg < 0) azDeg += 360;

  const beamHeightAglM = computeBeamHeightAglMeters(rangeKm, cached.actualElevDeg, elevationM);
  const beamHeightAglFt = Math.round(beamHeightAglM * 3.28084);

  const azIdx = Math.floor(azDeg / payload.azimuthStepDeg) % payload.numAzimuths;
  const gateIdx = Math.floor((distM - payload.firstGateM) / payload.gateSizeM);

  let rawValue: number | null = null;
  if (gateIdx >= 0 && gateIdx < payload.numGates) {
    const v = cached.rawGrid[azIdx * payload.numGates + gateIdx];
    if (Number.isFinite(v)) rawValue = v;
  }

  let valueDisplay = 'No Echo';
  if (rawValue !== null) {
    if (product === 'HCA') {
      valueDisplay = HCA_LABELS[Math.round(rawValue)] || `Class ${Math.round(rawValue)}`;
    } else if (product === 'CC') {
      valueDisplay = rawValue.toFixed(3);
    } else {
      valueDisplay = `${rawValue.toFixed(1)} ${payload.unit}`;
    }
  }

  return {
    rawValue,
    valueDisplay,
    unit: payload.unit,
    rangeKm: Number(rangeKm.toFixed(1)),
    azimuthDeg: Math.round(azDeg),
    actualElevDeg: cached.actualElevDeg,
    beamHeightAglM,
    beamHeightAglFt,
  };
}

function getOrBuildRadarMercatorLut(
  radarLat: number,
  radarLng: number,
  bounds: [[number, number], [number, number]],
  size: number,
  firstGateM: number,
  gateSizeM: number,
  numGates: number,
  numAzimuths: number,
  azimuthStepDeg: number
): Int32Array {
  const [southLat, westLng] = bounds[0];
  const [northLat, eastLng] = bounds[1];
  const lutKey = `${radarLat.toFixed(4)}|${radarLng.toFixed(4)}|${southLat.toFixed(4)}|${westLng.toFixed(4)}|${northLat.toFixed(4)}|${eastLng.toFixed(4)}|${size}|${firstGateM}|${gateSizeM}|${numGates}|${numAzimuths}`;
  const cached = radarMercLutCache.get(lutKey);
  if (cached) {
    radarMercLutCache.delete(lutKey);
    radarMercLutCache.set(lutKey, cached);
    return cached;
  }

  const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const yNorth = mercY(northLat);
  const ySouth = mercY(southLat);
  const cosLat = Math.cos((radarLat * Math.PI) / 180);
  const mPerDegLat = 111132.0;
  const mPerDegLng = 111320.0 * cosLat;
  const maxRangeM = firstGateM + numGates * gateSizeM;

  const lut = new Int32Array(size * size).fill(-1);
  for (let py = 0; py < size; py++) {
    const ty = (py + 0.5) / size;
    const my = yNorth - ty * (yNorth - ySouth);
    const lat = (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * (180 / Math.PI);
    const dyM = (lat - radarLat) * mPerDegLat;
    for (let px = 0; px < size; px++) {
      const tx = (px + 0.5) / size;
      const lng = westLng + tx * (eastLng - westLng);
      const dxM = (lng - radarLng) * mPerDegLng;
      const distM = Math.hypot(dxM, dyM);
      if (distM > maxRangeM || distM < firstGateM) continue;
      let az = (Math.atan2(dxM, dyM) * 180) / Math.PI;
      if (az < 0) az += 360;
      const azIdx = Math.floor(az / azimuthStepDeg) % numAzimuths;
      const gateIdx = Math.floor((distM - firstGateM) / gateSizeM);
      if (gateIdx < 0 || gateIdx >= numGates) continue;
      lut[py * size + px] = azIdx * numGates + gateIdx;
    }
  }
  if (radarMercLutCache.size > 24) {
    const oldest = radarMercLutCache.keys().next().value;
    if (oldest) radarMercLutCache.delete(oldest);
  }
  radarMercLutCache.set(lutKey, lut);
  return lut;
}

export async function renderAwsNexradOverlayPng(
  key: string,
  moment: 'REF' | 'VEL' | 'RHO' | 'ZDR' | 'HCA',
  radarLat: number,
  radarLng: number,
  bounds: [[number, number], [number, number]],
  size = 1920
): Promise<Buffer | null> {
  const productMap: Record<'REF' | 'VEL' | 'RHO' | 'ZDR' | 'HCA', RadarScopeProductId> = {
    REF: 'BREF',
    VEL: 'BVEL',
    RHO: 'CC',
    ZDR: 'ZDR',
    HCA: 'HCA',
  };
  const product = productMap[moment];
  const cacheKey = `${key}|${moment}|${size}`;
  const cached = awsPngCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < POLAR_TTL_MS) {
    awsPngCache.delete(cacheKey);
    awsPngCache.set(cacheKey, cached);
    return cached.png;
  }

  const existing = awsPngInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<Buffer | null> => {
    const diskPng = await awsPngDiskCache.get(cacheKey, POLAR_TTL_MS);
    if (diskPng) {
      if (awsPngCache.size > 192) {
        const oldest = awsPngCache.keys().next().value;
        if (oldest) awsPngCache.delete(oldest);
      }
      awsPngCache.set(cacheKey, { ts: Date.now(), png: diskPng });
      return diskPng;
    }

    const sweep = await buildPolarSweepPayload(key, 'NEXRAD', radarLat, radarLng, 250, product, 0.5);
    if (!sweep) return null;

    const sweepEntry = polarSweepCache.get(`${key}|${product}|0.5`);
    const rawBuf = sweepEntry?.gates || Buffer.from(sweep.dataB64, 'base64');
    const lut = getOrBuildRadarMercatorLut(
      radarLat,
      radarLng,
      bounds,
      size,
      sweep.firstGateM,
      sweep.gateSizeM,
      sweep.numGates,
      sweep.numAzimuths,
      sweep.azimuthStepDeg
    );

    const rgba = new Uint8Array(size * size * 4);
    const totalPixels = size * size;
    const pal = sweep.paletteRgba;
    for (let idx = 0; idx < totalPixels; idx++) {
      const gateCell = lut[idx]!;
      if (gateCell < 0) continue;
      const q = rawBuf[gateCell]!;
      if (!q) continue;
      const outIdx = idx * 4;
      const pIdx = q * 4;
      rgba[outIdx] = pal[pIdx]!;
      rgba[outIdx + 1] = pal[pIdx + 1]!;
      rgba[outIdx + 2] = pal[pIdx + 2]!;
      rgba[outIdx + 3] = pal[pIdx + 3]!;
    }

    const png = encodeRgbaPng(size, size, rgba);
    if (awsPngCache.size > 192) {
      const oldest = awsPngCache.keys().next().value;
      if (oldest) awsPngCache.delete(oldest);
    }
    awsPngCache.set(cacheKey, { ts: Date.now(), png });
    awsPngDiskCache.setBackground(cacheKey, png);
    return png;
  })().finally(() => awsPngInFlight.delete(cacheKey));

  awsPngInFlight.set(cacheKey, task);
  return task;
}
