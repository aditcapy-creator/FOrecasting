import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Grid } from '@azohra/meteo.grib';
import { getProductGribFields, isGribForecastHourSupported, type GribModelId } from '../src/data/nwpCapabilities';
import {
  NYS_MESONET_TEMP_HEX_STOPS,
  TEMP_COLORTABLE_MAX,
  TEMP_COLORTABLE_MIN,
} from '../src/data/temperatureColortable';
import { getCurrentGribRun, getDecodedGribGrid, HrdpsUnavailableError, isEccodesWasmSupported, isValidGribRunForModel, type DecodedGribGrid } from './grib2';

export type StaticGribModel = Exclude<GribModelId, 'nam-nest'>;

export interface StaticDomainConfig {
  south: number;
  west: number;
  north: number;
  east: number;
  width: number;
  height: number;
}

export interface StaticSeriesManifest {
  supported: boolean;
  model: StaticGribModel;
  run: string;
  product: string;
  subMode: string;
  variable: string;
  level: string;
  domainBounds: [number, number, number, number]; // [south, west, north, east]
  width: number;
  height: number;
  urlTemplate: string;
  totalHours: number;
  readyHours: number[];
  pendingHours: number[];
  unavailableHours: number[];
  complete: boolean;
  generating: boolean;
}

interface ColorStop {
  value: number;
  color: string;
  alpha?: number;
}

interface PaletteSpec {
  id: string;
  plte: Buffer; // colorCount * 3 RGB bytes
  trns: Buffer; // colorCount alpha bytes (index 0 is always fully transparent)
  colorCount: number;
  valueToIndex: Uint8Array; // 255 entries (bucket 0..254 -> deduplicated palette index 0..colorCount-1)
  minVal: number;
  maxVal: number;
  zeroBreak: boolean;
  categorical: boolean;
}

const STATIC_MODELS: StaticGribModel[] = ['hrdps', 'hrrr', 'rrfs', 'gfs', 'gdps', 'ecmwf'];
const STATIC_ROOT_DIR = path.join(os.tmpdir(), 'fot-static-frames-v3');
const MAX_RAM_BYTES = 192 * 1024 * 1024;
const MAX_DISK_RUNS_PER_PRODUCT = 2;
const RENDER_CONCURRENCY = 4;

// Mercator height helper so domains never distort or waste pixels
function mercY(latDeg: number): number {
  const clamped = Math.max(-85, Math.min(85, latDeg));
  return Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
}

function makeDomain(south: number, west: number, north: number, east: number, width: number): StaticDomainConfig {
  const dLngRad = ((east - west) * Math.PI) / 180;
  const dMercY = mercY(north) - mercY(south);
  const height = Math.max(256, Math.round((width * dMercY) / dLngRad));
  return { south, west, north, east, width, height };
}

const MODEL_DOMAINS: Record<StaticGribModel, StaticDomainConfig> = {
  hrdps: makeDomain(29.0, -135.0, 62.0, -52.0, 1280),
  hrrr: makeDomain(22.5, -128.0, 52.5, -64.0, 1280),
  rrfs: makeDomain(22.5, -128.0, 52.5, -64.0, 1280),
  gfs: makeDomain(15.0, -145.0, 68.0, -45.0, 1200),
  gdps: makeDomain(15.0, -145.0, 68.0, -45.0, 1200),
  ecmwf: makeDomain(15.0, -145.0, 68.0, -45.0, 1200),
};

const TEMPERATURE_STEPS: ColorStop[] = NYS_MESONET_TEMP_HEX_STOPS;

const TEMPERATURE_COLD_STEPS: ColorStop[] = [
  { value: -40, color: '#3b0764' },
  { value: -30, color: '#4338ca' },
  { value: -20, color: '#1d4ed8' },
  { value: -10, color: '#0284c7' },
  { value: -5, color: '#0891b2' },
  { value: -1, color: '#06b6d4' },
  { value: 0, color: '#0ea5e9' },
];

const TEMPERATURE_WARM_STEPS: ColorStop[] = [
  { value: 0, color: '#facc15' },
  { value: 1, color: '#f97316' },
  { value: 5, color: '#ef4444' },
  { value: 10, color: '#dc2626' },
  { value: 20, color: '#b91c1c' },
  { value: 30, color: '#7f1d1d' },
  { value: 40, color: '#5b1520' },
];

const QPF_STEPS: ColorStop[] = [
  { value: 0, color: '#0f172a', alpha: 0 },
  { value: 0.1, color: '#c4ddf8' },
  { value: 0.5, color: '#72b7e8' },
  { value: 1, color: '#2589d2' },
  { value: 2.5, color: '#21894f' },
  { value: 5, color: '#73b84a' },
  { value: 10, color: '#e5da38' },
  { value: 20, color: '#f1a42d' },
  { value: 40, color: '#e74b34' },
  { value: 70, color: '#b52c99' },
];

function parseHexRgb(hexStr: string): [number, number, number] {
  const hex = hexStr.replace(/^#/, '');
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function colorAt(value: number, steps: ColorStop[]): [number, number, number, number] {
  let selected = steps[0]!;
  for (const step of steps) {
    if (value < step.value) break;
    selected = step;
  }
  const [r, g, b] = parseHexRgb(selected.color);
  return [r, g, b, selected.alpha ?? 255];
}

function buildPaletteSpec(variable: string): PaletteSpec {
  const colors: Array<[number, number, number, number]> = [[0, 0, 0, 0]]; // index 0: transparent
  const colorToIdx = new Map<string, number>();
  colorToIdx.set('0,0,0,0', 0);

  const registerColor = (rgba: [number, number, number, number]): number => {
    if (rgba[3] === 0) return 0;
    const key = `${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]}`;
    const existing = colorToIdx.get(key);
    if (existing !== undefined) return existing;
    const idx = colors.length;
    colors.push(rgba);
    colorToIdx.set(key, idx);
    return idx;
  };

  const valueToIndex = new Uint8Array(255);
  let id = 'qpf';
  let minVal = 0;
  let maxVal = 100;
  let zeroBreak = false;

  if (variable === 'TMP' || variable === 'DPT') {
    id = variable === 'TMP' ? 'temp-nys-mesonet' : 'dewpoint-nys-mesonet';
    minVal = TEMP_COLORTABLE_MIN;
    maxVal = TEMP_COLORTABLE_MAX;
    zeroBreak = false;
    for (let t = 0; t < 255; t += 1) {
      const value = minVal + (t / 254) * (maxVal - minVal);
      valueToIndex[t] = registerColor(colorAt(value, TEMPERATURE_STEPS));
    }
  } else {
    for (let t = 0; t < 255; t += 1) {
      const value = (t / 254) * 100;
      valueToIndex[t] = registerColor(colorAt(value, QPF_STEPS));
    }
  }

  const colorCount = colors.length;
  const plte = Buffer.alloc(colorCount * 3);
  const trns = Buffer.alloc(colorCount, 255);
  for (let i = 0; i < colorCount; i += 1) {
    const rgba = colors[i]!;
    plte[i * 3] = rgba[0];
    plte[i * 3 + 1] = rgba[1];
    plte[i * 3 + 2] = rgba[2];
    trns[i] = rgba[3];
  }

  return { id, plte, trns, colorCount, valueToIndex, minVal, maxVal, zeroBreak, categorical: false };
}

const PALETTE_CACHE = new Map<string, PaletteSpec>();
function getPaletteSpec(variable: string): PaletteSpec {
  let spec = PALETTE_CACHE.get(variable);
  if (!spec) {
    spec = buildPaletteSpec(variable);
    PALETTE_CACHE.set(variable, spec);
  }
  return spec;
}

// Fast PNG CRC32 table
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function deflateAsync(buf: Buffer, level = 6): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.deflate(buf, { level }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}

async function encodePalettedPng(width: number, height: number, indices: Uint8Array, palette: PaletteSpec): Promise<Buffer> {
  const bitDepth = palette.colorCount <= 16 ? 4 : 8;
  const rowBytes = bitDepth === 4 ? (width + 1) >> 1 : width;
  const stride = rowBytes + 1;
  const raw = Buffer.allocUnsafe(stride * height);

  if (bitDepth === 4) {
    for (let y = 0; y < height; y += 1) {
      const outRow = y * stride;
      raw[outRow] = 0; // Filter None — compresses contoured flat bands cleanly
      const srcRow = y * width;
      let dst = outRow + 1;
      for (let x = 0; x < width; x += 2) {
        const hi = indices[srcRow + x]! & 0x0f;
        const lo = x + 1 < width ? indices[srcRow + x + 1]! & 0x0f : 0;
        raw[dst++] = (hi << 4) | lo;
      }
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * stride;
      raw[rowStart] = 0;
      const srcStart = y * width;
      raw.set(indices.subarray(srcStart, srcStart + width), rowStart + 1);
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = 3; // Color type 3: Indexed-color
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Only emit tRNS up to the last non-opaque palette entry (index 0 is transparent)
  let trnsLen = 1;
  for (let i = palette.trns.length - 1; i >= 0; i -= 1) {
    if (palette.trns[i]! < 255) {
      trnsLen = i + 1;
      break;
    }
  }
  const compressed = await deflateAsync(raw, 6);
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', palette.plte),
    pngChunk('tRNS', palette.trns.subarray(0, trnsLen)),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Cached EPSG:3857 pixel -> source grid index LUT (0 arithmetic when rendering subsequent hours!)
const projLutCache = new Map<string, Int32Array>();

function lambertCone(phi1: number, phi2: number): number {
  if (Math.abs(phi1 - phi2) < 1e-6) return Math.sin(phi1);
  return (
    Math.log(Math.cos(phi1) / Math.cos(phi2)) /
    Math.log(Math.tan(Math.PI / 4 + phi2 * 0.5) / Math.tan(Math.PI / 4 + phi1 * 0.5))
  );
}

function getProjectionLut(model: StaticGribModel, grid: Grid, domain: StaticDomainConfig): Int32Array {
  const key = `${model}|${grid.gridKey}|${domain.width}x${domain.height}`;
  const cached = projLutCache.get(key);
  if (cached) return cached;

  const { width, height, west, east, south, north } = domain;
  const lut = new Int32Array(width * height);
  lut.fill(-1);

  const southMerc = mercY(south);
  const northMerc = mercY(north);
  const dLng = east - west;
  const dMerc = northMerc - southMerc;
  const deg2rad = Math.PI / 180;
  const rad2deg = 180 / Math.PI;

  const ni = grid.ni;
  const nj = grid.nj;

  if (grid.kind === 'lambert') {
    const phi1 = grid.latin1 * deg2rad;
    const phi2 = grid.latin2 * deg2rad;
    const phiD = grid.laD * deg2rad;
    const loV = grid.loV * deg2rad;
    const n = lambertCone(phi1, phi2);
    const f = (Math.cos(phi1) * Math.pow(Math.tan(Math.PI / 4 + phi1 * 0.5), n)) / n;
    const rhoD = (grid.earthRadiusM * f) / Math.pow(Math.tan(Math.PI / 4 + phiD * 0.5), n);
    const proj = (latDeg: number, lngDeg: number): [number, number] => {
      const phi = latDeg * deg2rad;
      const rho = (grid.earthRadiusM * f) / Math.pow(Math.tan(Math.PI / 4 + phi * 0.5), n);
      const theta = n * (lngDeg * deg2rad - loV);
      return [rho * Math.sin(theta), rhoD - rho * Math.cos(theta)];
    };
    const [x0, y0] = proj(grid.latitudeOfFirstGridPoint, grid.longitudeOfFirstGridPoint);
    const dx = grid.iScansNegatively ? -grid.dxM : grid.dxM;
    const dy = grid.jScansPositively ? grid.dyM : -grid.dyM;

    for (let py = 0; py < height; py += 1) {
      const mY = northMerc - ((py + 0.5) / height) * dMerc;
      const lat = (2 * Math.atan(Math.exp(mY)) - Math.PI / 2) * rad2deg;
      const rowOffset = py * width;
      for (let px = 0; px < width; px += 1) {
        const lng = west + ((px + 0.5) / width) * dLng;
        const [x, y] = proj(lat, lng);
        const ix = Math.round((x - x0) / dx);
        const iy = Math.round((y - y0) / dy);
        if (ix >= 0 && iy >= 0 && ix < ni && iy < nj) {
          lut[rowOffset + px] = iy * ni + ix;
        }
      }
    }
  } else if (grid.kind === 'rotated') {
    const spLat = grid.southPoleLatitude;
    const spLng = grid.southPoleLongitude * deg2rad;
    const cosSpLng = Math.cos(spLng);
    const sinSpLng = Math.sin(spLng);
    const rotAngle = (90 + spLat) * deg2rad;
    const cosRot = Math.cos(rotAngle);
    const sinRot = Math.sin(rotAngle);
    const firstLat = grid.latitudeOfFirstGridPoint;
    const firstLng = grid.longitudeOfFirstGridPoint;
    const stepX = grid.iScansNegatively ? -grid.iDirectionIncrement : grid.iDirectionIncrement;
    const stepY = grid.jScansPositively ? grid.jDirectionIncrement : -grid.jDirectionIncrement;
    const lastLng = firstLng + stepX * (ni - 1);
    const lngCenter = (firstLng + lastLng) * 0.5;

    for (let py = 0; py < height; py += 1) {
      const mY = northMerc - ((py + 0.5) / height) * dMerc;
      const latRad = 2 * Math.atan(Math.exp(mY)) - Math.PI / 2;
      const cosLat = Math.cos(latRad);
      const sinLat = Math.sin(latRad);
      const rowOffset = py * width;
      for (let px = 0; px < width; px += 1) {
        const lngRad = (west + ((px + 0.5) / width) * dLng) * deg2rad;
        const gx = cosLat * Math.cos(lngRad);
        const gy = cosLat * Math.sin(lngRad);
        const gz = sinLat;
        const rx = gx * cosSpLng + gy * sinSpLng;
        const ry = -gx * sinSpLng + gy * cosSpLng;
        const rotX = rx * cosRot + gz * sinRot;
        const rotZ = Math.max(-1, Math.min(1, -rx * sinRot + gz * cosRot));
        const rLat = Math.asin(rotZ) * rad2deg;
        let rLng = Math.atan2(ry, rotX) * rad2deg;
        rLng += 360 * Math.floor((lngCenter - rLng + 180) / 360);
        const ix = Math.round((rLng - firstLng) / stepX);
        const iy = Math.round((rLat - firstLat) / stepY);
        if (ix >= 0 && iy >= 0 && ix < ni && iy < nj) {
          lut[rowOffset + px] = iy * ni + ix;
        }
      }
    }
  } else if (grid.kind === 'latlon') {
    const firstLat = grid.latitudeOfFirstGridPoint;
    const firstLng = grid.longitudeOfFirstGridPoint;
    const stepX = grid.iScansNegatively ? -grid.iDirectionIncrement : grid.iDirectionIncrement;
    const stepY = grid.jScansPositively ? grid.jDirectionIncrement : -grid.jDirectionIncrement;
    const lastLng = firstLng + stepX * (ni - 1);
    const lngCenter = (firstLng + lastLng) * 0.5;

    for (let py = 0; py < height; py += 1) {
      const mY = northMerc - ((py + 0.5) / height) * dMerc;
      const lat = (2 * Math.atan(Math.exp(mY)) - Math.PI / 2) * rad2deg;
      const iy = Math.round((lat - firstLat) / stepY);
      if (iy < 0 || iy >= nj) continue;
      const srcRow = iy * ni;
      const rowOffset = py * width;
      for (let px = 0; px < width; px += 1) {
        let lng = west + ((px + 0.5) / width) * dLng;
        lng += 360 * Math.floor((lngCenter - lng + 180) / 360);
        const ix = Math.round((lng - firstLng) / stepX);
        if (ix >= 0 && ix < ni) {
          lut[rowOffset + px] = srcRow + ix;
        }
      }
    }
  }

  if (projLutCache.size >= 24) {
    const oldest = projLutCache.keys().next().value;
    if (oldest) projLutCache.delete(oldest);
  }
  projLutCache.set(key, lut);
  return lut;
}

function isSupportedStaticProduct(model: string, product: string, subMode: string): boolean {
  if (!STATIC_MODELS.includes(model as StaticGribModel)) return false;
  if (product === 'tempDew2m' && (subMode === 'temp' || subMode === 'dew')) return true;
  if (product === 'slrQpf' && subMode === 'total') return true;
  return false;
}

function resolveStaticField(model: StaticGribModel, product: string, subMode: string): { variable: string; level: string } | null {
  if (!isSupportedStaticProduct(model, product, subMode)) return null;
  const field = getProductGribFields(model, product, subMode)?.[0];
  if (!field) return null;
  return { variable: field.variable, level: field.level };
}

function getModelForecastHours(model: StaticGribModel, product: string, subMode: string): number[] {
  const maxByModel: Record<StaticGribModel, number> = {
    hrdps: 48,
    hrrr: 48,
    rrfs: 60,
    gfs: 120,
    gdps: 120,
    ecmwf: 120,
  };
  const maxH = maxByModel[model];
  const minH = product === 'slrQpf' && subMode === 'total' ? 1 : 0;
  const hours: number[] = [];
  for (let h = minH; h <= maxH; h += 1) {
    if (isGribForecastHourSupported(model, h)) hours.push(h);
  }
  return hours;
}

function frameCacheKey(model: StaticGribModel, run: string, product: string, subMode: string, hour: number): string {
  return `${model}|${run}|${product}|${subMode}|${hour}`;
}

function seriesCacheKey(model: StaticGribModel, run: string, product: string, subMode: string): string {
  return `${model}|${run}|${product}|${subMode}`;
}

function frameDiskPath(model: StaticGribModel, run: string, product: string, subMode: string, hour: number): string {
  const safeHour = String(hour).padStart(3, '0');
  return path.join(STATIC_ROOT_DIR, model, run, product, subMode, `f${safeHour}.png`);
}

function seriesDiskDir(model: StaticGribModel, run: string, product: string, subMode: string): string {
  return path.join(STATIC_ROOT_DIR, model, run, product, subMode);
}

// Hot RAM LRU for instant <2ms static image responses
const ramCache = new Map<string, { buf: Buffer; etag: string }>();
let ramCacheBytes = 0;

function rememberRamFrame(key: string, buf: Buffer): { buf: Buffer; etag: string } {
  const etag = `"${createHash('sha1').update(buf).digest('base64url').slice(0, 16)}"`;
  const existing = ramCache.get(key);
  if (existing) ramCacheBytes -= existing.buf.byteLength;
  ramCache.delete(key);
  const entry = { buf, etag };
  ramCache.set(key, entry);
  ramCacheBytes += buf.byteLength;
  while (ramCacheBytes > MAX_RAM_BYTES && ramCache.size > 1) {
    const oldestKey = ramCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = ramCache.get(oldestKey);
    ramCache.delete(oldestKey);
    if (oldest) ramCacheBytes -= oldest.buf.byteLength;
  }
  return entry;
}

interface SeriesTrackState {
  model: StaticGribModel;
  run: string;
  product: string;
  subMode: string;
  variable: string;
  level: string;
  hours: number[];
  ready: Set<number>;
  unavailable: Set<number>;
  generating: boolean;
  hydrated: boolean;
}

const seriesStates = new Map<string, SeriesTrackState>();
const inFlightFrameRenders = new Map<string, Promise<Buffer | null>>();

function getOrCreateSeriesState(
  model: StaticGribModel,
  run: string,
  product: string,
  subMode: string,
  variable: string,
  level: string,
): SeriesTrackState {
  const key = seriesCacheKey(model, run, product, subMode);
  let state = seriesStates.get(key);
  if (!state) {
    state = {
      model,
      run,
      product,
      subMode,
      variable,
      level,
      hours: getModelForecastHours(model, product, subMode),
      ready: new Set(),
      unavailable: new Set(),
      generating: false,
      hydrated: false,
    };
    seriesStates.set(key, state);
  }
  return state;
}

async function hydrateSeriesFromDisk(state: SeriesTrackState): Promise<void> {
  if (state.hydrated) return;
  state.hydrated = true;
  const dir = seriesDiskDir(state.model, state.run, state.product, state.subMode);
  try {
    const entries = await readdir(dir);
    for (const name of entries) {
      const match = /^f(\d{3})\.png$/.exec(name);
      if (match) {
        const hour = Number(match[1]);
        if (state.hours.includes(hour)) state.ready.add(hour);
      }
    }
  } catch {
    // Directory doesn't exist yet
  }
}

async function pruneOldRuns(model: StaticGribModel, currentRun: string): Promise<void> {
  const modelDir = path.join(STATIC_ROOT_DIR, model);
  try {
    const runs = (await readdir(modelDir)).filter((r) => /^\d{10}$/.test(r)).sort().reverse();
    const keep = new Set([currentRun, ...runs.slice(0, MAX_DISK_RUNS_PER_PRODUCT - 1)]);
    for (const run of runs) {
      if (!keep.has(run)) {
        await rm(path.join(modelDir, run), { recursive: true, force: true }).catch(() => undefined);
        const prefix = `${model}|${run}|`;
        for (const k of Array.from(seriesStates.keys())) {
          if (k.startsWith(prefix)) seriesStates.delete(k);
        }
        for (const k of Array.from(ramCache.keys())) {
          if (k.startsWith(prefix)) {
            const entry = ramCache.get(k);
            ramCache.delete(k);
            if (entry) ramCacheBytes -= entry.buf.byteLength;
          }
        }
      }
    }
  } catch {
    // Ignore missing model dir
  }
}

async function renderGridToPalettedPng(
  model: StaticGribModel,
  variable: string,
  grid: DecodedGribGrid,
): Promise<Buffer> {
  const domain = MODEL_DOMAINS[model];
  const palette = getPaletteSpec(variable);
  const lut = getProjectionLut(model, grid.metadata.grid, domain);
  const pixelCount = domain.width * domain.height;
  const indices = new Uint8Array(pixelCount);
  const src = grid.values;
  const missing = grid.metadata.missingValue;
  const isTemp = variable === 'TMP' || variable === 'DPT';
  const isEcmwfPrecip = variable === 'APCP' && model === 'ecmwf';
  const span = Math.max(1e-6, palette.maxVal - palette.minVal);

  const valueToIndex = palette.valueToIndex;
  for (let i = 0; i < pixelCount; i += 1) {
    const srcIdx = lut[i]!;
    if (srcIdx < 0) continue;
    let val = src[srcIdx]!;
    if (val === missing || !Number.isFinite(val)) continue;
    if (isTemp) val -= 273.15;
    if (isEcmwfPrecip) val *= 1000;

    if (palette.zeroBreak) {
      const bucket =
        val < 0
          ? Math.floor(Math.max(0, Math.min(1, 1 + val / 40)) * 127)
          : 128 + Math.floor(Math.max(0, Math.min(1, val / 40)) * 126);
      indices[i] = valueToIndex[bucket]!;
    } else if (variable === 'APCP' && val < 0.1) {
      indices[i] = 0;
    } else {
      const norm = Math.max(0, Math.min(1, (val - palette.minVal) / span));
      const bucket = Math.floor(norm * 254);
      indices[i] = valueToIndex[bucket]!;
    }
  }

  return encodePalettedPng(domain.width, domain.height, indices, palette);
}

async function renderAndStoreFrame(
  state: SeriesTrackState,
  hour: number,
  priority: 'high' | 'low',
): Promise<Buffer | null> {
  const fKey = frameCacheKey(state.model, state.run, state.product, state.subMode, hour);
  const ram = ramCache.get(fKey);
  if (ram) {
    state.ready.add(hour);
    return ram.buf;
  }

  const diskFile = frameDiskPath(state.model, state.run, state.product, state.subMode, hour);
  try {
    const info = await stat(diskFile);
    if (info.size > 0) {
      const buf = await readFile(diskFile);
      rememberRamFrame(fKey, buf);
      state.ready.add(hour);
      state.unavailable.delete(hour);
      return buf;
    }
  } catch {
    // Not on disk yet -> render
  }

  const existing = inFlightFrameRenders.get(fKey);
  if (existing) return existing;

  const task = (async (): Promise<Buffer | null> => {
    const forecast =
      hour === 0 && (state.model === 'gfs' || state.model === 'hrrr' || state.model === 'rrfs')
        ? 'anl'
        : state.variable === 'APCP' && (state.model === 'gfs' || state.model === 'hrrr' || state.model === 'rrfs')
          ? `0-${hour} hour acc fcst`
          : `${hour} hour fcst`;

    try {
      const grid = await getDecodedGribGrid({
        model: state.model,
        variable: state.variable,
        level: state.level,
        forecast,
        hour,
        run: state.run,
        priority,
      });
      const png = await renderGridToPalettedPng(state.model, state.variable, grid);
      rememberRamFrame(fKey, png);
      state.ready.add(hour);
      state.unavailable.delete(hour);

      const dir = path.dirname(diskFile);
      await mkdir(dir, { recursive: true });
      const tmpFile = `${diskFile}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmpFile, png);
      await rename(tmpFile, diskFile).catch(async () => {
        await unlink(tmpFile).catch(() => undefined);
      });
      return png;
    } catch (err) {
      if (err instanceof HrdpsUnavailableError || (err instanceof Error && /\b404\b/.test(err.message))) {
        state.unavailable.add(hour);
      }
      return null;
    }
  })().finally(() => {
    inFlightFrameRenders.delete(fKey);
  });

  inFlightFrameRenders.set(fKey, task);
  return task;
}

export async function getStaticFrameBuffer(
  modelParam: string,
  run: string,
  product: string,
  subMode: string,
  hour: number,
): Promise<{ status: 'ready'; buf: Buffer; etag: string } | { status: 'pending' } | { status: 'unavailable' }> {
  const model = STATIC_MODELS.find((m) => m === modelParam);
  if (!model || !isValidGribRunForModel(run, model)) return { status: 'unavailable' };
  const field = resolveStaticField(model, product, subMode);
  if (!field || !Number.isInteger(hour) || !isGribForecastHourSupported(model, hour)) {
    return { status: 'unavailable' };
  }
  if (product === 'slrQpf' && subMode === 'total' && hour === 0) {
    return { status: 'unavailable' };
  }

  const fKey = frameCacheKey(model, run, product, subMode, hour);
  const ram = ramCache.get(fKey);
  if (ram) {
    ramCache.delete(fKey);
    ramCache.set(fKey, ram);
    return { status: 'ready', buf: ram.buf, etag: ram.etag };
  }

  const diskFile = frameDiskPath(model, run, product, subMode, hour);
  try {
    const buf = await readFile(diskFile);
    if (buf.byteLength > 0) {
      const entry = rememberRamFrame(fKey, buf);
      const state = getOrCreateSeriesState(model, run, product, subMode, field.variable, field.level);
      state.ready.add(hour);
      return { status: 'ready', buf: entry.buf, etag: entry.etag };
    }
  } catch {
    // Not on disk yet
  }

  const state = getOrCreateSeriesState(model, run, product, subMode, field.variable, field.level);
  await hydrateSeriesFromDisk(state);
  if (state.unavailable.has(hour)) return { status: 'unavailable' };

  // Kick off high-priority background render for this exact hour so next retry serves static PNG immediately
  void renderAndStoreFrame(state, hour, 'high');
  return { status: 'pending' };
}

export function prepareStaticFrameSeries(options: {
  model: string;
  run?: string;
  product: string;
  subMode: string;
  focusHour?: number;
  priority?: 'high' | 'low';
}): StaticSeriesManifest | null {
  const model = STATIC_MODELS.find((m) => m === options.model);
  if (!model) return null;
  const field = resolveStaticField(model, options.product, options.subMode);
  if (!field) return null;
  const run = options.run && isValidGribRunForModel(options.run, model) ? options.run : getCurrentGribRun(model);
  const state = getOrCreateSeriesState(model, run, options.product, options.subMode, field.variable, field.level);

  const focus = Number.isInteger(options.focusHour) ? Number(options.focusHour) : 0;
  const priority = options.priority || 'high';

  if (!state.generating) {
    state.generating = true;
    void (async () => {
      try {
        await hydrateSeriesFromDisk(state);
        const remaining = state.hours
          .filter((h) => !state.ready.has(h) && !state.unavailable.has(h))
          .sort((a, b) => Math.abs(a - focus) - Math.abs(b - focus) || a - b);

        if (remaining.length > 0) {
          let ptr = 0;
          const worker = async () => {
            while (ptr < remaining.length) {
              const hr = remaining[ptr++]!;
              await renderAndStoreFrame(state, hr, priority);
            }
          };
          await Promise.all(Array.from({ length: Math.min(RENDER_CONCURRENCY, remaining.length) }, worker));
        }
        await pruneOldRuns(model, run);
      } finally {
        state.generating = false;
      }
    })();
  }

  return buildManifest(state);
}

function buildManifest(state: SeriesTrackState): StaticSeriesManifest {
  const domain = MODEL_DOMAINS[state.model];
  const readyHours = state.hours.filter((h) => state.ready.has(h));
  const unavailableHours = state.hours.filter((h) => state.unavailable.has(h));
  const pendingHours = state.hours.filter((h) => !state.ready.has(h) && !state.unavailable.has(h));
  return {
    supported: true,
    model: state.model,
    run: state.run,
    product: state.product,
    subMode: state.subMode,
    variable: state.variable,
    level: state.level,
    domainBounds: [domain.south, domain.west, domain.north, domain.east],
    width: domain.width,
    height: domain.height,
    urlTemplate: `/api/frames/${state.model}/${state.run}/${state.product}/${state.subMode}/f{hhh}.png`,
    totalHours: state.hours.length,
    readyHours,
    pendingHours,
    unavailableHours,
    complete: pendingHours.length === 0 && readyHours.length > 0,
    generating: state.generating,
  };
}

export async function getStaticFrameManifest(options: {
  model: string;
  run?: string;
  product: string;
  subMode: string;
  focusHour?: number;
  autoStart?: boolean;
}): Promise<StaticSeriesManifest | { supported: false }> {
  const model = STATIC_MODELS.find((m) => m === options.model);
  if (!model) return { supported: false };
  const field = resolveStaticField(model, options.product, options.subMode);
  if (!field) return { supported: false };
  const run = options.run && isValidGribRunForModel(options.run, model) ? options.run : getCurrentGribRun(model);
  const state = getOrCreateSeriesState(model, run, options.product, options.subMode, field.variable, field.level);
  await hydrateSeriesFromDisk(state);

  const pending = state.hours.filter((h) => !state.ready.has(h) && !state.unavailable.has(h));
  if (options.autoStart !== false && pending.length > 0 && !state.generating) {
    return (
      prepareStaticFrameSeries({
        model,
        run,
        product: options.product,
        subMode: options.subMode,
        focusHour: options.focusHour,
        priority: 'high',
      }) || buildManifest(state)
    );
  }
  return buildManifest(state);
}

let schedulerTimer: NodeJS.Timeout | null = null;
let schedulerRunning = false;

async function runScheduledCycleWarm(): Promise<void> {
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    // Keep the first default frame warm without rendering every forecast hour on startup.
    for (const model of STATIC_MODELS) {
      if (model === 'ecmwf' && !isEccodesWasmSupported()) continue;
      const run = getCurrentGribRun(model);
      const field = resolveStaticField(model, 'tempDew2m', 'temp');
      if (!field) continue;
      const state = getOrCreateSeriesState(model, run, 'tempDew2m', 'temp', field.variable, field.level);
      await hydrateSeriesFromDisk(state);
      const remaining = state.hours.includes(0) && !state.ready.has(0) && !state.unavailable.has(0)
        ? [0]
        : [];
      if (remaining.length === 0) continue;

      state.generating = true;
      try {
        let ptr = 0;
        const worker = async () => {
          while (ptr < remaining.length) {
            const hr = remaining[ptr++]!;
            await renderAndStoreFrame(state, hr, model === 'hrdps' ? 'high' : 'low');
          }
        };
        await Promise.all(Array.from({ length: Math.min(model === 'hrdps' ? 4 : 2, remaining.length) }, worker));
        await pruneOldRuns(model, run);
      } finally {
        state.generating = false;
      }
    }
  } finally {
    schedulerRunning = false;
  }
}

export function startStaticFrameScheduler(): void {
  if (schedulerTimer) return;
  // Delay briefly so Express/Vite finishes booting and stays responsive immediately
  setTimeout(() => {
    void runScheduledCycleWarm();
  }, 1500);
  // Check for newly published cycles every 15 minutes
  schedulerTimer = setInterval(() => {
    void runScheduledCycleWarm();
  }, 15 * 60 * 1000);
  schedulerTimer.unref?.();
}
