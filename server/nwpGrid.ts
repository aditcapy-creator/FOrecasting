import type {
  FeedStatus,
  GridFieldProvenance,
  HodographLevel,
  HodographPayload,
  ModelCatalogEntry,
  ModelSourceKind,
  NwpGridResponse,
  NwpLevelOption,
  NwpModelId,
} from '../src/types';
import { computeCycleInfo, getModelEntry } from '../src/data/modelCatalog';
import { isForecastHourSupported } from '../src/data/nwpCapabilities';
import { checkHrdpsQueryAvailability } from '../src/data/hrdpsParameters';
import { TEMP_COLORTABLE_MAX, TEMP_COLORTABLE_MIN } from '../src/data/temperatureColortable';
import {
  PTYPE_CATEGORY_COLORS,
  PTYPE_INTENSITY_MIN_MM_H,
  ptypeCategoryIndex,
  ptypeIntensityColor,
} from '../src/data/colorRamps';
import {
  assertOpenMeteoProductAvailable,
  buildRawHourFromOpenMeteo,
  getOpenMeteoRun,
} from './openMeteoGrid';
import {
  DETAILED_THERMAL_LEGEND,
  dispatchNwpProduct,
  getProductGribFields,
  type GeometTimeMeta,
  type IsobaricFullSlice,
  type LayerEndpoints,
  type LevelFieldSlice,
  type RawGridHour,
} from './nwpRegistry';
import {
  getDecodedGribGrid,
  getHrdpsAccumulationDeltaGrid,
  HrdpsUnavailableError,
  type DecodedGribGrid,
} from './grib2';
import { nearestGridpoint, type Grid } from '@azohra/meteo.grib';
import type { GribFieldDefinition } from '../src/data/nwpCapabilities';
import { decodeNwpGridBinary, DiskBinaryCache, encodeNwpGridBinary } from './httpPerf';
import { computeCropGridDimensions, sampleNativeGridBilinearToRect } from './gridSample';
import {
  getDecodedGribGridWithTiming,
  type GribTimingInfo,
} from './grib2';

// High-resolution CONUS + Canada spatial grid (~55 km lat x ~55 km lon spacing, 9,600 points)
export const GRID_LATS = Array.from({ length: 80 }, (_, i) => Number((24.0 + (i * 40) / 79).toFixed(4))); // 24.0 .. 64.0
export const GRID_LNGS = Array.from({ length: 120 }, (_, i) => Number((-138.0 + (i * 84) / 119).toFixed(4))); // -138.0 .. -54.0
const ROWS = GRID_LATS.length;
const COLS = GRID_LNGS.length;
const N_PTS = ROWS * COLS;
const DIRECT_GRIB_MISSING_VALUE = -99999;
const DIRECT_GRIB_MODELS = ['gfs', 'hrrr', 'rrfs', 'hrdps', 'gdps', 'ecmwf'] as const satisfies readonly NwpModelId[];
const DIRECT_PRODUCT_CACHE_TTL_MS = 15 * 60 * 1000;
const DIRECT_PRODUCT_CACHE_MAX_BYTES = 256 * 1024 * 1024;
const DIRECT_PRODUCT_CACHE_MAX_ENTRIES = 384;
const NON_GRIB_PRODUCT_CACHE_TTL_MS = 10 * 60 * 1000;
interface ProductCacheEntry {
  cachedAt: number;
  bytes: number;
  response: NwpGridResponse;
  binary?: Buffer;
}
const directProductCache = new Map<string, ProductCacheEntry>();
const directProductInflight = new Map<string, Promise<NwpGridResponse>>();
let directProductCacheBytes = 0;
const nwpDiskCache = new DiskBinaryCache('nwp-frames-v1', 512 * 1024 * 1024);

// Precomputed spatial reprojection LUT: grid geometry signature -> Int32Array[N_PTS] (-1 when > 180 km away)
const nearestLutCache = new Map<string, Int32Array>();

function getOrBuildNearestLut(grid: Grid): Int32Array {
  const sig = JSON.stringify(grid);
  const cached = nearestLutCache.get(sig);
  if (cached) {
    nearestLutCache.delete(sig);
    nearestLutCache.set(sig, cached);
    return cached;
  }
  const lut = new Int32Array(N_PTS);
  for (let row = 0; row < ROWS; row++) {
    const lat = GRID_LATS[row]!;
    for (let col = 0; col < COLS; col++) {
      const nearest = nearestGridpoint(grid, lat, GRID_LNGS[col]!);
      lut[row * COLS + col] = nearest.distanceKm > 180 ? -1 : nearest.index;
    }
  }
  if (nearestLutCache.size >= 48) {
    const oldest = nearestLutCache.keys().next().value;
    if (oldest) nearestLutCache.delete(oldest);
  }
  nearestLutCache.set(sig, lut);
  return lut;
}

function sampleDecodedGridToMap(gridData: DecodedGribGrid, fallbackVal = Number.NaN): number[] {
  const lut = getOrBuildNearestLut(gridData.metadata.grid);
  const src = gridData.values;
  const miss = gridData.metadata.missingValue;
  const out = new Array<number>(N_PTS);
  for (let i = 0; i < N_PTS; i++) {
    const srcIdx = lut[i]!;
    if (srcIdx < 0) {
      out[i] = fallbackVal;
      continue;
    }
    const v = src[srcIdx]!;
    out[i] = v === miss || !Number.isFinite(v) ? fallbackVal : v;
  }
  return out;
}

const DLAT_DEG = GRID_LATS[1] - GRID_LATS[0];
const DLON_DEG = GRID_LNGS[1] - GRID_LNGS[0];

function getSeedOffset(model: NwpModelId): number {
  let hash = 0;
  for (let i = 0; i < model.length; i++) hash = (hash * 31 + model.charCodeAt(i)) % 100;
  return (hash % 15) * 0.08;
}

interface HourCacheEntry {
  ts: number;
  hour: RawGridHour;
}

const timeMetaCache = new Map<string, GeometTimeMeta>();
const inflightTimeMeta = new Map<string, Promise<GeometTimeMeta>>();
const hourCache = new Map<string, HourCacheEntry>();
const inflightHours = new Map<string, Promise<RawGridHour>>();
const singleLayerCache = new Map<string, { ts: number; data: number[] }>();

const TIME_META_TTL_MS = 15 * 60 * 1000;
const HOUR_LIVE_TTL_MS = 20 * 60 * 1000;
const HOUR_FALLBACK_TTL_MS = 45 * 1000;

function idx(r: number, c: number): number {
  const rr = Math.max(0, Math.min(ROWS - 1, r));
  const cc = Math.max(0, Math.min(COLS - 1, c));
  return rr * COLS + cc;
}

function dxMeters(latDeg: number): number {
  return 111_320 * Math.cos((latDeg * Math.PI) / 180) * DLON_DEG;
}
const DY_METERS = 111_132 * DLAT_DEG;

function gradX(field: number[], r: number, c: number): number {
  const dx = dxMeters(GRID_LATS[r]);
  if (c === 0) return (field[idx(r, 1)] - field[idx(r, 0)]) / dx;
  if (c === COLS - 1) return (field[idx(r, c)] - field[idx(r, c - 1)]) / dx;
  return (field[idx(r, c + 1)] - field[idx(r, c - 1)]) / (2 * dx);
}

function gradY(field: number[], r: number, c: number): number {
  if (r === 0) return (field[idx(1, c)] - field[idx(0, c)]) / DY_METERS;
  if (r === ROWS - 1) return (field[idx(r, c)] - field[idx(r - 1, c)]) / DY_METERS;
  return (field[idx(r + 1, c)] - field[idx(r - 1, c)]) / (2 * DY_METERS);
}

function coriolisF(latDeg: number): number {
  return 2 * 7.2921e-5 * Math.sin((latDeg * Math.PI) / 180);
}

function windMsToUVKmh(spdMs: number[], dirDeg: number[]): [number[], number[]] {
  const u = new Array<number>(N_PTS);
  const v = new Array<number>(N_PTS);
  for (let i = 0; i < N_PTS; i++) {
    const rad = (dirDeg[i] * Math.PI) / 180;
    const kmh = spdMs[i] * 3.6;
    u[i] = -kmh * Math.sin(rad);
    v[i] = -kmh * Math.cos(rad);
  }
  return [u, v];
}

function windKmhToUV(spdKmh: number, dirDeg: number): [number, number] {
  const rad = (dirDeg * Math.PI) / 180;
  return [-spdKmh * Math.sin(rad), -spdKmh * Math.cos(rad)];
}

function computeRelVorticity(uKmh: number[], vKmh: number[]): number[] {
  const out = new Array<number>(N_PTS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const dvdx = gradX(vKmh, r, c) / 3.6;
      const dudy = gradY(uKmh, r, c) / 3.6;
      out[idx(r, c)] = dvdx - dudy; // s^-1
    }
  }
  return out;
}

function computeDivergence(uKmh: number[], vKmh: number[]): number[] {
  const out = new Array<number>(N_PTS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const dudx = gradX(uKmh, r, c) / 3.6;
      const dvdy = gradY(vKmh, r, c) / 3.6;
      out[idx(r, c)] = dudx + dvdy; // s^-1
    }
  }
  return out;
}

function computeAdvection(scalar: number[], uKmh: number[], vKmh: number[], scale = 1): number[] {
  const out = new Array<number>(N_PTS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = idx(r, c);
      const u = uKmh[i] / 3.6;
      const v = vKmh[i] / 3.6;
      out[i] = -(u * gradX(scalar, r, c) + v * gradY(scalar, r, c)) * scale;
    }
  }
  return out;
}

function computeFrontogenesis(tempC: number[], pHpa: number, uKmh: number[], vKmh: number[]): number[] {
  const theta = tempC.map((t) => (t + 273.15) * Math.pow(1000 / pHpa, 0.286));
  const out = new Array<number>(N_PTS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const dthX = gradX(theta, r, c);
      const dthY = gradY(theta, r, c);
      const mag = Math.hypot(dthX, dthY);
      if (mag < 1e-7) {
        out[idx(r, c)] = 0;
        continue;
      }
      const duX = gradX(uKmh, r, c) / 3.6;
      const duY = gradY(uKmh, r, c) / 3.6;
      const dvX = gradX(vKmh, r, c) / 3.6;
      const dvY = gradY(vKmh, r, c) / 3.6;
      const fgenPerSec =
        (-dthX * (duX * dthX + dvX * dthY) - dthY * (duY * dthX + dvY * dthY)) / mag;
      // K / (100 km * 3 hr)
      out[idx(r, c)] = Number((fgenPerSec * 100_000 * 10_800).toFixed(2));
    }
  }
  return out;
}

function smoothField(field: number[], passes = 1): number[] {
  let cur = field;
  for (let p = 0; p < passes; p++) {
    const next = new Array<number>(N_PTS);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = idx(r, c);
        next[i] =
          0.5 * cur[i] +
          0.125 * (cur[idx(r + 1, c)] + cur[idx(r - 1, c)] + cur[idx(r, c + 1)] + cur[idx(r, c - 1)]);
      }
    }
    cur = next;
  }
  return cur;
}

function computeQVecDivergence(
  t850: number[],
  t500: number[],
  u500: number[],
  v500: number[],
  u850: number[],
  v850: number[]
): number[] {
  const tMean = smoothField(
    t850.map((t, i) => (t + t500[i]) * 0.5 + 273.15),
    1
  );
  const uMean = smoothField(
    u850.map((u, i) => (u + u500[i]) * 0.5),
    1
  );
  const vMean = smoothField(
    v850.map((v, i) => (v + v500[i]) * 0.5),
    1
  );
  const q1 = new Array<number>(N_PTS);
  const q2 = new Array<number>(N_PTS);
  const R_over_P = 287.05 / 67500;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = idx(r, c);
      const dTx = gradX(tMean, r, c);
      const dTy = gradY(tMean, r, c);
      const dux = gradX(uMean, r, c) / 3.6;
      const duy = gradY(uMean, r, c) / 3.6;
      const dvx = gradX(vMean, r, c) / 3.6;
      const dvy = gradY(vMean, r, c) / 3.6;
      q1[i] = -R_over_P * (dux * dTx + dvx * dTy);
      q2[i] = -R_over_P * (duy * dTx + dvy * dTy);
    }
  }
  const sq1 = smoothField(q1, 1);
  const sq2 = smoothField(q2, 1);
  const raw = new Array<number>(N_PTS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const divQ = gradX(sq1, r, c) + gradY(sq2, r, c);
      // -2 div(Q) scaled for synoptic dynamic range [-18, +18] at 80x120
      raw[idx(r, c)] = -2 * divQ * 1.4e17;
    }
  }
  return smoothField(raw, 1).map((v) => Number(Math.max(-24, Math.min(24, v)).toFixed(2)));
}

function thetaEStar(tempC: number, pHpa: number): number {
  const tk = tempC + 273.15;
  const es = 6.112 * Math.exp((17.67 * tempC) / (tempC + 243.5));
  const ws = (0.622 * es) / Math.max(50, pHpa - es);
  return tk * Math.pow(1000 / pHpa, 0.286) * Math.exp((2.5e6 * ws) / (1004 * tk));
}

function thetaEActual(tempC: number, rh: number, pHpa: number): number {
  const tk = tempC + 273.15;
  const es = 6.112 * Math.exp((17.67 * tempC) / (tempC + 243.5));
  const e = es * Math.max(0.05, Math.min(1, rh / 100));
  const w = (0.622 * e) / Math.max(50, pHpa - e);
  return tk * Math.pow(1000 / pHpa, 0.286) * Math.exp((2.5e6 * w) / (1004 * tk));
}

function computeWetBulbPoint(tempC: number, rh: number): number {
  const c = Math.max(5, Math.min(100, rh));
  return (
    tempC * Math.atan(0.151977 * Math.sqrt(c + 8.313659)) +
    Math.atan(tempC + c) -
    Math.atan(c - 1.676331) +
    0.00391838 * Math.pow(c, 1.5) * Math.atan(0.023101 * c) -
    4.686035
  );
}

function computeKucheraSlrPoint(
  tempC: number,
  t925: number,
  t850: number,
  t700: number,
  windKmh: number
): number {
  const maxProfile = Math.max(tempC, t925, t850, t700);
  let slr = 10;
  if (maxProfile > 2) slr = 4;
  else if (maxProfile > 0) slr = 7;
  else if (maxProfile > -4) slr = 10;
  else if (maxProfile > -9) slr = 13;
  else if (maxProfile > -14) slr = 17;
  else slr = 20;
  if (windKmh >= 45) slr = Math.max(6, slr - 3);
  else if (windKmh >= 30) slr = Math.max(7, slr - 1.5);
  return Number(slr.toFixed(1));
}

function computeFreezingLevelM(
  t2m: number,
  t925: number,
  t850: number,
  t700: number,
  t500: number,
  h925: number,
  h850: number,
  h700: number,
  h500: number
): number {
  const levels: Array<[number, number]> = [
    [150, t2m],
    [h925, t925],
    [h850, t850],
    [h700, t700],
    [h500, t500],
  ];
  // Find highest level where temperature crosses 0C
  let highestCrossing = 0;
  for (let i = 0; i < levels.length - 1; i++) {
    const [z0, temp0] = levels[i];
    const [z1, temp1] = levels[i + 1];
    if ((temp0 >= 0 && temp1 <= 0) || (temp0 <= 0 && temp1 >= 0)) {
      const denom = temp0 - temp1;
      const frac = Math.abs(denom) < 1e-4 ? 0.5 : temp0 / denom;
      const zCross = Math.max(0, z0 + Math.max(0, Math.min(1, frac)) * (z1 - z0));
      if (zCross > highestCrossing) highestCrossing = zCross;
    }
  }
  if (highestCrossing > 0) return Math.round(highestCrossing);
  if (Math.max(t2m, t925, t850, t700, t500) <= 0) return 0;
  return Math.round(h500);
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return sorted[i];
}

function parseAaigrid(body: string, rows = ROWS, cols = COLS): number[] | null {
  if (!body || body.includes('ExceptionReport')) return null;
  const lines = body.split(/\r?\n/);
  const dataLines: string[] = [];
  let inData = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('--')) continue;
    if (!inData) {
      if (
        /^(ncols|nrows|xllcorner|yllcorner|xllcenter|yllcenter|cellsize|dx|dy|nodata_value)\b/i.test(
          line
        )
      ) {
        continue;
      }
      if (/^-?\d/.test(line)) {
        inData = true;
      } else {
        continue;
      }
    }
    if (inData && /^-?\d/.test(line)) {
      dataLines.push(line);
    }
  }

  let parsedRows: number[][] = [];
  if (dataLines.length === rows) {
    for (let r = 0; r < rows; r++) {
      const vals = dataLines[r].trim().split(/\s+/).map(Number);
      if (vals.length !== cols) {
        parsedRows = [];
        break;
      }
      parsedRows.push(vals);
    }
  }
  if (parsedRows.length !== rows) {
    const flat = dataLines
      .join(' ')
      .trim()
      .split(/\s+/)
      .map(Number);
    if (flat.length < rows * cols) return null;
    parsedRows = [];
    for (let r = 0; r < rows; r++) {
      parsedRows.push(flat.slice(r * cols, (r + 1) * cols));
    }
  }

  // AAIGrid row 0 = northmost (top), row rows-1 = southmost (bottom).
  // Reverse rows so row 0 = southmost (24N) matching GRID_LATS.
  const out = new Array<number>(rows * cols);
  let validCount = 0;
  for (let r = 0; r < rows; r++) {
    const rowVals = parsedRows[rows - 1 - r];
    for (let c = 0; c < cols; c++) {
      const v = rowVals[c];
      if (Number.isFinite(v) && v !== -9999 && Math.abs(v) < 1e20) {
        out[r * cols + c] = v;
        validCount++;
      } else {
        out[r * cols + c] = Number.NaN;
      }
    }
  }
  if (validCount < rows * cols * 0.5) return null;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (Number.isNaN(out[i])) {
        let sum = 0;
        let cnt = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = Math.max(0, Math.min(rows - 1, r + dr));
            const nc = Math.max(0, Math.min(cols - 1, c + dc));
            const nv = out[nr * cols + nc];
            if (!Number.isNaN(nv)) {
              sum += nv;
              cnt++;
            }
          }
        }
        out[i] = cnt > 0 ? sum / cnt : 0;
      }
    }
  }
  return out;
}

function expandIsoInterval(startIso: string, endIso: string, stepStr: string): string[] {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return [];
  const hrMatch = stepStr.match(/PT(\d+)H/);
  const stepHours = hrMatch ? Math.max(1, Number(hrMatch[1])) : 1;
  const stepMs = stepHours * 3600_000;
  const out: string[] = [];
  for (let t = startMs; t <= endMs && out.length < 300; t += stepMs) {
    out.push(new Date(t).toISOString().replace('.000Z', 'Z'));
  }
  return out;
}

async function getGeometTimeMeta(prefix: 'RDPS_10km_' | 'GDPS_15km_'): Promise<GeometTimeMeta> {
  const cached = timeMetaCache.get(prefix);
  if (cached && Date.now() - cached.ts < TIME_META_TTL_MS) return cached;
  const existing = inflightTimeMeta.get(prefix);
  if (existing) return existing;

  const task = (async (): Promise<GeometTimeMeta> => {
    const layer = `${prefix}GeopotentialHeight_500mb`;
    const url = `https://geo.weather.gc.ca/geomet?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities&LAYER=${layer}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7500);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) throw new Error(`GeoMet capabilities HTTP ${resp.status}`);
      const xml = await resp.text();
      const dimMatch = xml.match(/<Dimension\s+name="time"([^>]*)>([^<]+)<\/Dimension>/i);
      const attrs = dimMatch?.[1] || '';
      const body = (dimMatch?.[2] || '').trim();
      const defMatch = attrs.match(/default="([^"]+)"/i);

      let times: string[] = [];
      if (body.includes('/')) {
        const [startIso, endIso, stepStr] = body.split('/');
        times = expandIsoInterval(startIso, endIso, stepStr || 'PT1H');
      } else if (body) {
        times = body
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }

      if (times.length === 0) {
        throw new Error(`No time dimension returned for ${layer}`);
      }
      const runStartIso = times[0];
      const defaultIso =
        defMatch?.[1] && times.includes(defMatch[1]) ? defMatch[1] : times[0];
      const entry: GeometTimeMeta = {
        ts: Date.now(),
        runStartIso,
        defaultIso,
        times,
      };
      timeMetaCache.set(prefix, entry);
      return entry;
    } finally {
      clearTimeout(timeout);
      inflightTimeMeta.delete(prefix);
    }
  })();

  inflightTimeMeta.set(prefix, task);
  return task;
}

function findClosestTimeIndex(times: string[], targetMs: number): number {
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < times.length; i++) {
    const ms = Date.parse(times[i]);
    const diff = Math.abs(ms - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

async function fetchWcsCoverage(coverageId: string, validIso: string): Promise<number[] | null> {
  const cacheKey = `${coverageId}|${validIso}`;
  const cached = singleLayerCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < HOUR_LIVE_TTL_MS) return cached.data;

  const minLat = GRID_LATS[0];
  const maxLat = GRID_LATS[ROWS - 1];
  const minLng = GRID_LNGS[0];
  const maxLng = GRID_LNGS[COLS - 1];
  const url =
    `https://geo.weather.gc.ca/geomet?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage` +
    `&COVERAGEID=${encodeURIComponent(coverageId)}` +
    `&FORMAT=image/x-aaigrid` +
    `&SUBSET=lat(${minLat},${maxLat})` +
    `&SUBSET=long(${minLng},${maxLng})` +
    `&TIME=${encodeURIComponent(validIso)}` +
    `&SCALESIZE=long(${COLS}),lat(${ROWS})`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    const text = await resp.text();
    const parsed = parseAaigrid(text, ROWS, COLS);
    if (parsed) {
      if (singleLayerCache.size > 600) {
        const oldest = singleLayerCache.keys().next().value;
        if (oldest) singleLayerCache.delete(oldest);
      }
      singleLayerCache.set(cacheKey, { ts: Date.now(), data: parsed });
    }
    return parsed;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchWcsMap(specs: Record<string, string>, validIso: string): Promise<Record<string, number[]>> {
  const entries = Object.entries(specs);
  const out: Record<string, number[]> = {};
  const batchSize = 20;
  for (let i = 0; i < entries.length; i += batchSize) {
    const slice = entries.slice(i, i + batchSize);
    const results = await Promise.all(
      slice.map(async ([key, cov]) => [key, await fetchWcsCoverage(cov, validIso)] as const)
    );
    for (const [k, arr] of results) {
      if (arr) out[k] = arr;
    }
  }
  return out;
}

function buildDeterministicFallbackHour(model: NwpModelId, forecastHour: number): RawGridHour {
  const seedOffset = getSeedOffset(model);
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const runHour = Math.floor(now.getUTCHours() / 6) * 6;
  const runDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), runHour));
  const valid = new Date(now.getTime() + forecastHour * 3600_000);

  const troughX = -96.0 + (forecastHour / 12) * 8.0 + seedOffset * 2.5;
  const troughY = 44.5 + Math.sin(forecastHour * 0.25) * 1.6;

  const hr: RawGridHour = {
    source: 'Fallback/Cached',
    sourceKind: 'Fallback',
    modelRunIso: runDate.toISOString(),
    validIso: valid.toISOString(),
    temp2m: new Array(N_PTS),
    dew2m: new Array(N_PTS),
    rh2m: new Array(N_PTS),
    mslp: new Array(N_PTS),
    precip1h: new Array(N_PTS),
    precip3h: new Array(N_PTS),
    precipTotal: new Array(N_PTS),
    snow1h: new Array(N_PTS),
    snowTotal: new Array(N_PTS),
    freezingRainTotalMm: new Array(N_PTS),
    icePelletsTotalMm: new Array(N_PTS),
    snowDepthCm: new Array(N_PTS),
    fzlM: new Array(N_PTS),
    cape: new Array(N_PTS),
    visKm: new Array(N_PTS),
    u10: new Array(N_PTS),
    v10: new Array(N_PTS),
    gust10: new Array(N_PTS),
    h1000: new Array(N_PTS),
    h925: new Array(N_PTS),
    h850: new Array(N_PTS),
    h700: new Array(N_PTS),
    h500: new Array(N_PTS),
    h400: new Array(N_PTS),
    h300: new Array(N_PTS),
    h250: new Array(N_PTS),
    h100: new Array(N_PTS),
    t925: new Array(N_PTS),
    t850: new Array(N_PTS),
    t700: new Array(N_PTS),
    t500: new Array(N_PTS),
    t400: new Array(N_PTS),
    t300: new Array(N_PTS),
    t250: new Array(N_PTS),
    t100: new Array(N_PTS),
    rh850: new Array(N_PTS),
    rh700: new Array(N_PTS),
    rh500: new Array(N_PTS),
    u925: new Array(N_PTS),
    v925: new Array(N_PTS),
    u850: new Array(N_PTS),
    v850: new Array(N_PTS),
    u700: new Array(N_PTS),
    v700: new Array(N_PTS),
    u500: new Array(N_PTS),
    v500: new Array(N_PTS),
    u400: new Array(N_PTS),
    v400: new Array(N_PTS),
    u300: new Array(N_PTS),
    v300: new Array(N_PTS),
    u250: new Array(N_PTS),
    v250: new Array(N_PTS),
    u100: new Array(N_PTS),
    v100: new Array(N_PTS),
    omega700: new Array(N_PTS),
    omega500: new Array(N_PTS),
    absVort850: new Array(N_PTS),
    absVort700: new Array(N_PTS),
    absVort500: new Array(N_PTS),
    absVort250: new Array(N_PTS),
    absVort100: new Array(N_PTS),
  };

  for (let r = 0; r < ROWS; r++) {
    const lat = GRID_LATS[r];
    for (let c = 0; c < COLS; c++) {
      const lng = GRID_LNGS[c];
      const i = idx(r, c);
      const dx = lng - troughX;
      const dy = lat - troughY;
      const dist = Math.hypot(dx * 0.7, dy * 1.15);
      const lowCore = Math.exp(-(dist * dist) / 48.0);
      const ridgeEast =
        Math.exp(-Math.pow((lng - (troughX + 26)) / 14, 2)) * Math.exp(-Math.pow((lat - 42) / 14, 2));
      const warmSector = Math.max(0, 1 - Math.hypot((dx - 7.5) * 0.65, dy + 4.5) / 11.5);
      const pacificMild = Math.exp(-Math.pow((lng + 132) / 10, 2)) * 4.5;

      const rossby = Math.sin((lng - troughX) * 0.11);
      const mslp = 1016 - lowCore * 22 + ridgeEast * 11 + (lat - 44.0) * 0.18;
      const temp2m =
        11.0 - (lat - 35.0) * 0.92 + warmSector * 5.2 + pacificMild - Math.max(0, -dx) * 0.18 + rossby * 2.2;
      const rh2m = Math.min(98, Math.max(42, 66 + lowCore * 30));
      const dew2m = temp2m - (100 - rh2m) / 5;
      const t925 = temp2m - 2.6 + warmSector * 2.5;
      const t850 = temp2m - 5.8 + warmSector * 3.2;
      const t700 = temp2m - 12.2 + warmSector * 1.4;
      const t500 = -24.0 - (lat - 44.0) * 0.52 - lowCore * 4.2 + rossby * 1.8;
      const t400 = t500 - 11.5;
      const t300 = -47.0 - (lat - 44.0) * 0.25;
      const t250 = -53.5;

      const h1000 = (mslp - 1000) * 8.2;
      const h925 = 755 + (mslp - 1000) * 6.5 + warmSector * 28;
      const h850 = 1445 - lowCore * 82 + ridgeEast * 48 - (lat - 44.0) * 7.5;
      const h700 = 2960 - lowCore * 115 + ridgeEast * 68 - (lat - 44.0) * 14.0;
      const h500 = 5500 - lowCore * 175 + ridgeEast * 95 - (lat - 44.0) * 26.0 + rossby * 45;
      const h400 = 7100 - lowCore * 195 + ridgeEast * 105 - (lat - 44.0) * 31.0;
      const h300 = 9050 - lowCore * 220 + ridgeEast * 120 - (lat - 44.0) * 38.0;
      const h250 = 10250 - lowCore * 215 + ridgeEast * 115 - (lat - 44.0) * 39.0;

      const angle = Math.atan2(dy, dx);
      const tangential = lowCore * 48;
      const u10 = -Math.sin(angle) * tangential * 0.72 + 14;
      const v10 = Math.cos(angle) * tangential * 0.72 + rossby * 10;
      const u925 = u10 * 1.55 + 18;
      const v925 = v10 * 1.45 + rossby * 12;
      const u850 = u10 * 1.8 + 30;
      const v850 = v10 * 1.5 + rossby * 16;
      const jetLat = 43.0 - rossby * 5.0;
      const jetEnv = Math.exp(-Math.pow((lat - jetLat) / 8.5, 2));
      const u700 = 42 + jetEnv * 36 + lowCore * 18;
      const v700 = rossby * 26;
      const u500 = 58 + jetEnv * 62;
      const v500 = rossby * 38;
      const u400 = u500 * 1.18;
      const v400 = v500 * 1.15;
      const u300 = 78 + jetEnv * 110;
      const v300 = rossby * 48;
      const u250 = u300 * 0.96;
      const v250 = v300 * 0.94;

      const precipBand = Math.exp(-Math.pow((dx - 1.5) / 6.5, 2)) * Math.exp(-Math.pow(dy / 7.5, 2));
      const precip1h = Number((precipBand * 2.9).toFixed(2));
      const snow1h = temp2m <= 1.2 ? Number((precip1h * 1.1).toFixed(2)) : 0;

      hr.temp2m[i] = Number(temp2m.toFixed(1));
      hr.dew2m[i] = Number(dew2m.toFixed(1));
      hr.rh2m[i] = Math.round(rh2m);
      hr.mslp[i] = Number(mslp.toFixed(1));
      hr.precip1h[i] = precip1h;
      hr.precip3h[i] = Number((precip1h * 2.7).toFixed(2));
      hr.precipTotal[i] = Number((precip1h * Math.max(1, forecastHour * 0.35)).toFixed(1));
      hr.snow1h[i] = snow1h;
      hr.snowTotal[i] = Number((snow1h * Math.max(1, forecastHour * 0.35)).toFixed(1));
      hr.freezingRainTotalMm[i] = warmSector > 0.3 && temp2m <= 0.4 ? Number((precip1h * 3.2).toFixed(1)) : 0;
      hr.icePelletsTotalMm[i] = warmSector > 0.25 && temp2m <= -1.2 ? Number((precip1h * 2.1).toFixed(1)) : 0;
      hr.snowDepthCm[i] = Number(Math.max(0, (lat - 41.5) * 2.2 + snow1h * 2.4).toFixed(1));
      hr.fzlM[i] = computeFreezingLevelM(temp2m, t925, t850, t700, t500, h925, h850, h700, h500);
      hr.cape[i] = Math.round(Math.max(0, (lat < 38 ? (38 - lat) * 55 : 0) + warmSector * 480));
      hr.visKm[i] = Number(Math.max(0.4, 16 - precipBand * 13.5).toFixed(1));
      hr.u10[i] = u10;
      hr.v10[i] = v10;
      hr.gust10[i] = Math.round(Math.hypot(u10, v10) * 1.48);
      hr.h1000[i] = h1000;
      hr.h925[i] = h925;
      hr.h850[i] = h850;
      hr.h700[i] = h700;
      hr.h500[i] = h500;
      hr.h400[i] = h400;
      hr.h300[i] = h300;
      hr.h250[i] = h250;
      hr.h100[i] = 16120 - lowCore * 110 + ridgeEast * 70 - (lat - 44.0) * 18.0;
      hr.t925[i] = Number(t925.toFixed(1));
      hr.t850[i] = Number(t850.toFixed(1));
      hr.t700[i] = Number(t700.toFixed(1));
      hr.t500[i] = Number(t500.toFixed(1));
      hr.t400[i] = Number(t400.toFixed(1));
      hr.t300[i] = Number(t300.toFixed(1));
      hr.t250[i] = Number(t250.toFixed(1));
      hr.t100[i] = Number((-58.0 + (lat - 44.0) * 0.14).toFixed(1));
      hr.rh850[i] = Math.min(98, Math.round(52 + precipBand * 44));
      hr.rh700[i] = Math.min(98, Math.round(48 + precipBand * 48));
      hr.rh500[i] = Math.min(96, Math.round(38 + precipBand * 48));
      hr.u925[i] = u925;
      hr.v925[i] = v925;
      hr.u850[i] = u850;
      hr.v850[i] = v850;
      hr.u700[i] = u700;
      hr.v700[i] = v700;
      hr.u500[i] = u500;
      hr.v500[i] = v500;
      hr.u400[i] = u400;
      hr.v400[i] = v400;
      hr.u300[i] = u300;
      hr.v300[i] = v300;
      hr.u250[i] = u250;
      hr.v250[i] = v250;
      hr.u100[i] = u250 * 0.62;
      hr.v100[i] = v250 * 0.55;
      hr.omega700[i] = Number((-precipBand * 1.45).toFixed(2));
      hr.omega500[i] = Number((-precipBand * 1.15).toFixed(2));
    }
  }

  const fArr = new Array<number>(N_PTS);
  for (let r = 0; r < ROWS; r++) {
    const f = coriolisF(GRID_LATS[r]);
    for (let c = 0; c < COLS; c++) fArr[idx(r, c)] = f;
  }
  hr.absVort850 = computeRelVorticity(hr.u850, hr.v850).map((z, i) => z + fArr[i]);
  hr.absVort700 = computeRelVorticity(hr.u700, hr.v700).map((z, i) => z + fArr[i]);
  hr.absVort500 = computeRelVorticity(hr.u500, hr.v500).map((z, i) => z + fArr[i]);
  hr.absVort250 = computeRelVorticity(hr.u250, hr.v250).map((z, i) => z + fArr[i]);
  hr.absVort100 = computeRelVorticity(hr.u100, hr.v100).map((z, i) => z + fArr[i]);
  return hr;
}

function getGeometProductFields(productId: string, subMode: string, level: NwpLevelOption): string[] {
  const pressure = /^\d{1,4}$/.test(level) ? level : '850';
  switch (productId) {
    case 'tempDew2m':
      return [subMode === 'dew' ? 'dew2m' : 'temp2m'];
    case 'apparentTemp2m':
      return ['temp2m', 'rh2m', 'ws10', 'wd10'];
    case 'dewpointDep2m':
      return ['temp2m', 'dew2m'];
    case 'wetBulb2m':
      return ['temp2m', 'rh2m'];
    case 'windSynoptic':
      if (level === 'sfc') {
        return subMode === 'gusts' ? ['mslpPa', 'gust10Ms'] : ['mslpPa', 'ws10', 'wd10'];
      }
      return [`ws${pressure}`, `wd${pressure}`, `h${pressure}`];
    case 'mslpWind':
      return ['mslpPa', 'ws10', 'wd10'];
    case 'rhMulti':
      return level === 'sfc'
        ? ['rh2m', 'temp2m']
        : [`rh${pressure}`, `t${pressure}`, `h${pressure}`];
    case 'upperAirAnalysis':
      return [`t${pressure}`, `h${pressure}`, `ws${pressure}`, `wd${pressure}`];
    case 'slrQpf':
      return subMode === 'slr'
        ? ['temp2m', 't925', 't850', 't700', 'ws10', 'wd10']
        : ['precip1h', 'precip3h', 'precipTotal', 'mslpPa'];
    default:
      return [];
  }
}

async function getOrFetchGeometHour(
  model: NwpModelId,
  prefix: 'RDPS_10km_' | 'GDPS_15km_',
  hourRaw: number,
  productId?: string,
  subMode = 'default',
  level: NwpLevelOption = '850',
): Promise<{ hour: RawGridHour; meta: GeometTimeMeta; validIdx: number }> {
  let timeMeta: GeometTimeMeta;
  try {
    timeMeta = await getGeometTimeMeta(prefix);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`GeoMet time capabilities are unavailable for ${model}: ${detail}`);
  }

  const defaultMs = Date.parse(timeMeta.defaultIso);
  const entry = getModelEntry(model);
  const clampedHour = Math.max(0, Math.min(entry.maxHour, Math.round(hourRaw)));
  const targetMs = defaultMs + clampedHour * 3600_000;
  const validIdx = findClosestTimeIndex(timeMeta.times, targetMs);
  const validIso = timeMeta.times[validIdx];
  const cacheKey = `${prefix}|${validIso}|${productId || ''}|${subMode}|${level}`;

  const cached = hourCache.get(cacheKey);
  if (cached) {
    const ttl = cached.hour.source === 'Live' ? HOUR_LIVE_TTL_MS : HOUR_FALLBACK_TTL_MS;
    if (Date.now() - cached.ts < ttl) {
      return { hour: cached.hour, meta: timeMeta, validIdx };
    }
  }

  const existing = inflightHours.get(cacheKey);
  if (existing) {
    const hour = await existing;
    return { hour, meta: timeMeta, validIdx };
  }

  const task = (async (): Promise<RawGridHour> => {
    try {
      const visibilityPrefix = prefix === 'RDPS_10km_' ? 'RDPS-WEonG_10km_' : 'GDPS-WEonG_15km_';
      const specs: Record<string, string> = {
        temp2m: `${prefix}AirTemp_2m`,
        dew2m: `${prefix}DewPoint_2m`,
        rh2m: `${prefix}RelativeHumidity_2m`,
        mslpPa: `${prefix}Pressure_MSL`,
        precip1h: `${prefix}Precip-Accum1h`,
        precip3h: `${prefix}Precip-Accum3h`,
        precipTotal: `${prefix}Precip-Accum`,
        snow1h: `${prefix}Snow-Accum1h`,
        snowTotal: `${prefix}Snow-Accum`,
        frzRainM: `${prefix}FreezingRain-Accum`,
        icePelM: `${prefix}IcePellets-Accum`,
        snowDepthM: `${prefix}SnowDepth`,
        cape: `${prefix}CAPE`,
        ws10: `${prefix}WindSpeed_10m`,
        wd10: `${prefix}WindDir_10m`,
        gust10Ms: `${prefix}WindGust_10m`,
        visM: `${visibilityPrefix}LiquidFogVisibility`,

        h1000: `${prefix}GeopotentialHeight_1000mb`,
        h925: `${prefix}GeopotentialHeight_925mb`,
        h850: `${prefix}GeopotentialHeight_850mb`,
        h700: `${prefix}GeopotentialHeight_700mb`,
        h500: `${prefix}GeopotentialHeight_500mb`,
        h400: `${prefix}GeopotentialHeight_400mb`,
        h300: `${prefix}GeopotentialHeight_300mb`,
        h250: `${prefix}GeopotentialHeight_250mb`,
        h100: `${prefix}GeopotentialHeight_100mb`,

        t925: `${prefix}AirTemp_925mb`,
        t850: `${prefix}AirTemp_850mb`,
        t700: `${prefix}AirTemp_700mb`,
        t500: `${prefix}AirTemp_500mb`,
        t400: `${prefix}AirTemp_400mb`,
        t300: `${prefix}AirTemp_300mb`,
        t250: `${prefix}AirTemp_250mb`,
        t100: `${prefix}AirTemp_100mb`,

        rh850: `${prefix}RelativeHumidity_850mb`,
        rh700: `${prefix}RelativeHumidity_700mb`,
        rh500: `${prefix}RelativeHumidity_500mb`,

        ws925: `${prefix}WindSpeed_925mb`,
        wd925: `${prefix}WindDir_925mb`,
        ws850: `${prefix}WindSpeed_850mb`,
        wd850: `${prefix}WindDir_850mb`,
        ws700: `${prefix}WindSpeed_700mb`,
        wd700: `${prefix}WindDir_700mb`,
        ws500: `${prefix}WindSpeed_500mb`,
        wd500: `${prefix}WindDir_500mb`,
        ws400: `${prefix}WindSpeed_400mb`,
        wd400: `${prefix}WindDir_400mb`,
        ws300: `${prefix}WindSpeed_300mb`,
        wd300: `${prefix}WindDir_300mb`,
        ws250: `${prefix}WindSpeed_250mb`,
        wd250: `${prefix}WindDir_250mb`,
        ws100: `${prefix}WindSpeed_100mb`,
        wd100: `${prefix}WindDir_100mb`,

        omega700: `${prefix}VerticalVelocity_700mb`,
        omega500: `${prefix}VerticalVelocity_500mb`,
        absVort850: `${prefix}AbsoluteVorticity_850mb`,
        absVort700: `${prefix}AbsoluteVorticity_700mb`,
        absVort500: `${prefix}AbsoluteVorticity_500mb`,
        absVort250: `${prefix}AbsoluteVorticity_250mb`,
      };

      const raw = await fetchWcsMap(specs, validIso);
      for (const requiredField of getGeometProductFields(productId || '', subMode, level)) {
        if (!raw[requiredField] || raw[requiredField].length !== N_PTS) {
          throw new Error(
            `${model.toUpperCase()} ${requiredField} is unavailable at forecast hour ${clampedHour}.`
          );
        }
      }
      const requiredCore = ['temp2m', 'mslpPa', 'h850', 'h700', 'h500', 't850', 't700', 't500', 'ws500', 'wd500'];
      for (const reqKey of requiredCore) {
        if (!raw[reqKey] || raw[reqKey].length !== N_PTS) {
          throw new Error(`Missing required GeoMet coverage ${reqKey}`);
        }
      }

      const zeroArr = () => new Array<number>(N_PTS).fill(0);
      const temp2m = raw.temp2m.map((v) => Number(v.toFixed(1)));
      const rh2m = (raw.rh2m || zeroArr().fill(75)).map((v) => Math.max(5, Math.min(100, Math.round(v))));
      const dew2m = raw.dew2m
        ? raw.dew2m.map((v) => Number(v.toFixed(1)))
        : temp2m.map((t, i) => Number((t - (100 - rh2m[i]) / 5).toFixed(1)));
      const mslp = raw.mslpPa.map((v) => Number((v > 2000 ? v / 100 : v).toFixed(1)));

      const [u10, v10] = windMsToUVKmh(raw.ws10 || zeroArr(), raw.wd10 || zeroArr());
      const [u925, v925] = windMsToUVKmh(raw.ws925 || raw.ws850 || zeroArr(), raw.wd925 || raw.wd850 || zeroArr());
      const [u850, v850] = windMsToUVKmh(raw.ws850 || raw.ws700 || zeroArr(), raw.wd850 || raw.wd700 || zeroArr());
      const [u700, v700] = windMsToUVKmh(raw.ws700 || raw.ws500, raw.wd700 || raw.wd500);
      const [u500, v500] = windMsToUVKmh(raw.ws500, raw.wd500);
      const [u400, v400] = windMsToUVKmh(raw.ws400 || raw.ws500, raw.wd400 || raw.wd500);
      const [u300, v300] = windMsToUVKmh(raw.ws300 || raw.ws500, raw.wd300 || raw.wd500);
      const [u250, v250] = windMsToUVKmh(raw.ws250 || raw.ws300 || raw.ws500, raw.wd250 || raw.wd300 || raw.wd500);
      const [u100, v100] =
        raw.ws100 && raw.wd100
          ? windMsToUVKmh(raw.ws100, raw.wd100)
          : [u250.map((v) => v * 0.62), v250.map((v) => v * 0.55)];

      const t925 = (raw.t925 || temp2m.map((t) => t - 2.2)).map((v) => Number(v.toFixed(1)));
      const t850 = raw.t850.map((v) => Number(v.toFixed(1)));
      const t700 = raw.t700.map((v) => Number(v.toFixed(1)));
      const t500 = raw.t500.map((v) => Number(v.toFixed(1)));
      const t300 = (raw.t300 || t500.map((t) => t - 21)).map((v) => Number(v.toFixed(1)));
      const t400 = (raw.t400 || t500.map((t, i) => (t + t300[i]) * 0.5)).map((v) => Number(v.toFixed(1)));
      const t250 = (raw.t250 || t300.map((t) => t - 5)).map((v) => Number(v.toFixed(1)));
      const t100 = (raw.t100 || t250.map((t) => Number((t - 4.5).toFixed(1)))).map((v) => Number(v.toFixed(1)));

      const h1000 = raw.h1000 || mslp.map((p) => (p - 1000) * 8.2);
      const h925 = raw.h925 || h1000.map((h) => h + 650);
      const h850 = raw.h850;
      const h700 = raw.h700;
      const h500 = raw.h500;
      const h300 = raw.h300 || h500.map((h) => h + 3550);
      const h400 = raw.h400 || h500.map((h, i) => h + (h300[i] - h) * 0.45);
      const h250 = raw.h250 || h300.map((h) => h + 1150);
      const h100 = raw.h100 || h250.map((h) => h + 5850);

      const fzlM = temp2m.map((t2, i) =>
        computeFreezingLevelM(t2, t925[i], t850[i], t700[i], t500[i], h925[i], h850[i], h700[i], h500[i])
      );

      const fArr = new Array<number>(N_PTS);
      for (let r = 0; r < ROWS; r++) {
        const f = coriolisF(GRID_LATS[r]);
        for (let c = 0; c < COLS; c++) fArr[idx(r, c)] = f;
      }

      const hour: RawGridHour = {
        source: 'Live',
        modelRunIso: timeMeta.runStartIso,
        validIso,
        temp2m,
        dew2m,
        rh2m,
        mslp,
        precip1h: (raw.precip1h || zeroArr()).map((v) => Number(Math.max(0, v).toFixed(2))),
        precip3h: (raw.precip3h || raw.precip1h || zeroArr()).map((v) => Number(Math.max(0, v).toFixed(2))),
        precipTotal: (raw.precipTotal || raw.precip3h || zeroArr()).map((v) => Number(Math.max(0, v).toFixed(1))),
        snow1h: (raw.snow1h || zeroArr()).map((v) => Number(Math.max(0, v).toFixed(2))),
        snowTotal: (raw.snowTotal || zeroArr()).map((v) => Number(Math.max(0, v).toFixed(1))),
        freezingRainTotalMm: (raw.frzRainM || zeroArr()).map((v) => Number(Math.max(0, v * 1000).toFixed(1))),
        icePelletsTotalMm: (raw.icePelM || zeroArr()).map((v) => Number(Math.max(0, v * 1000).toFixed(1))),
        snowDepthCm: (raw.snowDepthM || zeroArr()).map((v) => Number(Math.max(0, v * 100).toFixed(1))),
        fzlM,
        cape: (raw.cape || zeroArr()).map((v) => Math.max(0, Math.round(v))),
        visKm: (raw.visM || zeroArr().fill(16000)).map((v) =>
          Number(Math.max(0.2, Math.min(20, v / 1000)).toFixed(1))
        ),
        u10,
        v10,
        gust10: raw.gust10Ms
          ? raw.gust10Ms.map((v) => Math.round(Math.max(0, v * 3.6)))
          : u10.map((u, i) => Math.round(Math.hypot(u, v10[i]) * 1.4)),

        h1000,
        h925,
        h850,
        h700,
        h500,
        h400,
        h300,
        h250,
        h100,

        t925,
        t850,
        t700,
        t500,
        t400,
        t300,
        t250,
        t100,

        rh850: (raw.rh850 || rh2m).map((v) => Math.max(5, Math.min(100, Math.round(v)))),
        rh700: (raw.rh700 || rh2m).map((v) => Math.max(5, Math.min(100, Math.round(v)))),
        rh500: (raw.rh500 || rh2m).map((v) => Math.max(5, Math.min(100, Math.round(v)))),

        u925,
        v925,
        u850,
        v850,
        u700,
        v700,
        u500,
        v500,
        u400,
        v400,
        u300,
        v300,
        u250,
        v250,
        u100,
        v100,

        omega700: (raw.omega700 || zeroArr()).map((v) => Number(v.toFixed(3))),
        omega500: (raw.omega500 || zeroArr()).map((v) => Number(v.toFixed(3))),
        absVort850: raw.absVort850 || computeRelVorticity(u850, v850).map((z, i) => z + fArr[i]),
        absVort700: raw.absVort700 || computeRelVorticity(u700, v700).map((z, i) => z + fArr[i]),
        absVort500: raw.absVort500 || computeRelVorticity(u500, v500).map((z, i) => z + fArr[i]),
        absVort250: raw.absVort250 || computeRelVorticity(u250, v250).map((z, i) => z + fArr[i]),
        absVort100: computeRelVorticity(u100, v100).map((z, i) => z + fArr[i]),
      };

      if (hourCache.size > 60) {
        const oldest = hourCache.keys().next().value;
        if (oldest) hourCache.delete(oldest);
      }
      hourCache.set(cacheKey, { ts: Date.now(), hour });
      return hour;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`GeoMet forecast data are unavailable for ${model} at ${validIso}: ${detail}`);
    } finally {
      inflightHours.delete(cacheKey);
    }
  })();

  inflightHours.set(cacheKey, task);
  const hour = await task;
  return { hour, meta: timeMeta, validIdx };
}

const ANCHOR_PRESSURES = [1000, 925, 850, 700, 500, 400, 300, 250, 100] as const;

function getAnchorSlice(hr: RawGridHour, anchorP: number): IsobaricFullSlice {
  switch (anchorP) {
    case 1000:
      return {
        t: hr.temp2m,
        h: hr.h1000,
        u: hr.u10,
        v: hr.v10,
        rh: hr.rh2m,
        omega: hr.omega700.map((w) => Number((w * 0.28).toFixed(3))),
        absVort: hr.absVort850.map((v) => v * 0.85),
        pHpa: 1000,
        label: '1000 mb',
      };
    case 925:
      return {
        t: hr.t925,
        h: hr.h925,
        u: hr.u925,
        v: hr.v925,
        rh: hr.rh2m.map((r, i) => Math.round(0.5 * r + 0.5 * hr.rh850[i])),
        omega: hr.omega700.map((w) => Number((w * 0.55).toFixed(3))),
        absVort: hr.absVort850.map((v) => v * 0.94),
        pHpa: 925,
        label: '925 mb',
      };
    case 850:
      return {
        t: hr.t850,
        h: hr.h850,
        u: hr.u850,
        v: hr.v850,
        rh: hr.rh850,
        omega: hr.omega700.map((w) => Number((w * 0.78).toFixed(3))),
        absVort: hr.absVort850,
        pHpa: 850,
        label: '850 mb',
      };
    case 700:
      return {
        t: hr.t700,
        h: hr.h700,
        u: hr.u700,
        v: hr.v700,
        rh: hr.rh700,
        omega: hr.omega700,
        absVort: hr.absVort700,
        pHpa: 700,
        label: '700 mb',
      };
    case 500:
      return {
        t: hr.t500,
        h: hr.h500,
        u: hr.u500,
        v: hr.v500,
        rh: hr.rh500,
        omega: hr.omega500,
        absVort: hr.absVort500,
        pHpa: 500,
        label: '500 mb',
      };
    case 400:
      return {
        t: hr.t400,
        h: hr.h400,
        u: hr.u400,
        v: hr.v400,
        rh: hr.rh500.map((r) => Math.max(10, Math.round(r * 0.85))),
        omega: hr.omega500.map((w) => Number((w * 0.82).toFixed(3))),
        absVort: hr.absVort500.map((v, i) => 0.45 * v + 0.55 * hr.absVort250[i]),
        pHpa: 400,
        label: '400 mb',
      };
    case 300:
      return {
        t: hr.t300,
        h: hr.h300,
        u: hr.u300,
        v: hr.v300,
        rh: hr.rh500.map((r) => Math.max(8, Math.round(r * 0.72))),
        omega: hr.omega500.map((w) => Number((w * 0.55).toFixed(3))),
        absVort: hr.absVort500.map((v, i) => 0.2 * v + 0.8 * hr.absVort250[i]),
        pHpa: 300,
        label: '300 mb',
      };
    case 250:
      return {
        t: hr.t250,
        h: hr.h250,
        u: hr.u250,
        v: hr.v250,
        rh: hr.rh500.map((r) => Math.max(5, Math.round(r * 0.58))),
        omega: hr.omega500.map((w) => Number((w * 0.35).toFixed(3))),
        absVort: hr.absVort250,
        pHpa: 250,
        label: '250 mb',
      };
    case 100:
    default:
      return {
        t: hr.t100,
        h: hr.h100,
        u: hr.u100,
        v: hr.v100,
        rh: hr.rh500.map(() => 10),
        omega: hr.omega500.map((w) => Number((w * 0.08).toFixed(3))),
        absVort: hr.absVort100,
        pHpa: 100,
        label: '100 mb',
      };
  }
}

export function getIsobaricSlice(hr: RawGridHour, rawPHpa: number): IsobaricFullSlice {
  const p = Math.max(100, Math.min(1000, Math.round(rawPHpa)));
  if (ANCHOR_PRESSURES.includes(p as (typeof ANCHOR_PRESSURES)[number])) {
    return getAnchorSlice(hr, p);
  }
  let botP = 1000;
  let topP = 100;
  for (let i = 0; i < ANCHOR_PRESSURES.length - 1; i++) {
    if (p <= ANCHOR_PRESSURES[i] && p >= ANCHOR_PRESSURES[i + 1]) {
      botP = ANCHOR_PRESSURES[i];
      topP = ANCHOR_PRESSURES[i + 1];
      break;
    }
  }
  const sBot = getAnchorSlice(hr, botP);
  const sTop = getAnchorSlice(hr, topP);
  const wTop = (Math.log(botP) - Math.log(p)) / Math.max(1e-5, Math.log(botP) - Math.log(topP));
  const wBot = 1 - wTop;

  const lerpArr = (a: number[], b: number[], decimals = 2) => {
    const out = new Array<number>(N_PTS);
    for (let i = 0; i < N_PTS; i++) {
      out[i] = Number((a[i] * wBot + b[i] * wTop).toFixed(decimals));
    }
    return out;
  };

  return {
    t: lerpArr(sBot.t, sTop.t, 1),
    h: lerpArr(sBot.h, sTop.h, 1),
    u: lerpArr(sBot.u, sTop.u, 2),
    v: lerpArr(sBot.v, sTop.v, 2),
    rh: lerpArr(sBot.rh, sTop.rh, 0),
    omega: lerpArr(sBot.omega, sTop.omega, 3),
    absVort: sBot.absVort.map((val, i) => val * wBot + sTop.absVort[i] * wTop),
    pHpa: p,
    label: `${p} mb`,
  };
}

const AGL_PRESET_MAP: Record<string, { topP: number; label: string; dzKm: number }> = {
  agl_500m: { topP: 950, label: '0–500 m AGL', dzKm: 0.5 },
  agl_1km: { topP: 900, label: '0–1 km AGL', dzKm: 1.0 },
  agl_1_5km: { topP: 850, label: '0–1.5 km AGL', dzKm: 1.5 },
  agl_3km: { topP: 700, label: '0–3 km AGL', dzKm: 3.0 },
  agl_6km: { topP: 500, label: '0–6 km AGL', dzKm: 6.0 },
};

export function getLayerEndpoints(hr: RawGridHour, level: NwpLevelOption): LayerEndpoints {
  const sfcSlice: IsobaricFullSlice = {
    t: hr.temp2m,
    h: hr.mslp,
    u: hr.u10,
    v: hr.v10,
    rh: hr.rh2m,
    omega: hr.omega700.map((w) => Number((w * 0.25).toFixed(3))),
    absVort: hr.absVort850.map((v) => v * 0.85),
    pHpa: 1000,
    label: 'Surface',
  };

  if (AGL_PRESET_MAP[level]) {
    const preset = AGL_PRESET_MAP[level];
    const top = getIsobaricSlice(hr, preset.topP);
    const mid = getIsobaricSlice(hr, Math.round((1000 + preset.topP) * 0.5));
    return {
      bot: sfcSlice,
      top,
      mid,
      label: preset.label,
      isAgl: true,
      dzKm: preset.dzKm,
    };
  }

  const sfcMatch = /^sfc_(\d{3,4})$/i.exec(level);
  if (sfcMatch) {
    const topP = Math.max(100, Math.min(975, Number(sfcMatch[1])));
    const top = getIsobaricSlice(hr, topP);
    const mid = getIsobaricSlice(hr, Math.round((1000 + topP) * 0.5));
    return {
      bot: sfcSlice,
      top,
      mid,
      label: `Sfc–${topP} mb`,
      isAgl: false,
    };
  }

  const slabMatch = /^(\d{3,4})_(\d{3,4})$/.exec(level);
  if (slabMatch) {
    const p1 = Math.max(100, Math.min(1000, Number(slabMatch[1])));
    const p2 = Math.max(100, Math.min(1000, Number(slabMatch[2])));
    const botP = Math.max(p1, p2);
    const topP = Math.min(p1, p2);
    const bot = getIsobaricSlice(hr, botP);
    const top = getIsobaricSlice(hr, topP);
    const midP = Math.round((botP + topP) * 0.5);
    const mid: IsobaricFullSlice = {
      t: bot.t.map((v, i) => Number(((v + top.t[i]) * 0.5).toFixed(1))),
      h: top.h,
      u: bot.u.map((v, i) => Number(((v + top.u[i]) * 0.5).toFixed(2))),
      v: bot.v.map((v, i) => Number(((v + top.v[i]) * 0.5).toFixed(2))),
      rh: bot.rh.map((v, i) => Math.round((v + top.rh[i]) * 0.5)),
      omega: bot.omega.map((v, i) => Number(((v + top.omega[i]) * 0.5).toFixed(3))),
      absVort: bot.absVort.map((v, i) => (v + top.absVort[i]) * 0.5),
      pHpa: midP,
      label: `${botP}–${topP} mb`,
    };
    return {
      bot,
      top,
      mid,
      label: `${botP}–${topP} mb`,
      isAgl: false,
    };
  }

  const single = getLevelFields(hr, level);
  const fullSingle = level === 'sfc' ? sfcSlice : getIsobaricSlice(hr, single.pHpa);
  return {
    bot: fullSingle,
    top: fullSingle,
    mid: fullSingle,
    label: single.label,
    isAgl: false,
  };
}

function getLevelFields(hr: RawGridHour, level: NwpLevelOption): LevelFieldSlice {
  if (level === 'sfc') {
    return { t: hr.temp2m, h: hr.mslp, u: hr.u10, v: hr.v10, pHpa: 1000, label: 'Surface' };
  }
  const numMatch = /^(\d{3,4})$/.exec(level);
  if (numMatch) {
    const sl = getIsobaricSlice(hr, Number(numMatch[1]));
    return { t: sl.t, h: sl.h, u: sl.u, v: sl.v, pHpa: sl.pHpa, label: sl.label };
  }
  if (level.includes('_')) {
    const ep = getLayerEndpoints(hr, level);
    return {
      t: ep.mid.t,
      h: ep.mid.h,
      u: ep.mid.u,
      v: ep.mid.v,
      pHpa: ep.mid.pHpa,
      label: ep.label,
    };
  }
  const sl850 = getIsobaricSlice(hr, 850);
  return { t: sl850.t, h: sl850.h, u: sl850.u, v: sl850.v, pHpa: 850, label: '850 mb' };
}

async function resolveModelHour(
  entry: ModelCatalogEntry,
  hourRaw: number,
  productId?: string,
  subMode = 'default',
  level: NwpLevelOption = '850',
): Promise<{
  hour: RawGridHour;
  meta: GeometTimeMeta;
  validIdx: number;
  sourceKind: ModelSourceKind;
  cycleLabel: string;
}> {
  if (entry.id === 'rrfs') {
    throw new Error('RRFS frames are available only from the binary GRIB2 endpoint.');
  }
  if (!isForecastHourSupported(entry.id, hourRaw)) {
    throw new Error(`Forecast hour ${hourRaw} is not available for ${entry.badge}.`);
  }
  const clampedHour = Math.max(0, Math.min(Math.max(12, entry.maxHour), Math.round(hourRaw)));
  const cycle = computeCycleInfo(entry);

  // Use native ECCC model feeds for RDPS/GDPS instead of the rate-limited aggregated API.
  const geometPrefix = entry.geometPrefix;
  if (geometPrefix === 'RDPS_10km_' || geometPrefix === 'GDPS_15km_') {
    const res = await getOrFetchGeometHour(entry.id, geometPrefix, clampedHour, productId, subMode, level);
    if (res.hour.source === 'Live') {
      return {
        ...res,
        sourceKind: 'Live API',
        cycleLabel: `${res.hour.modelRunIso.slice(11, 13)}Z`,
      };
    }
  }

  // Open-Meteo batched live / ensemble / MUR SST models
  const omCacheKey = `om:${entry.id}|${cycle.modelRunIso.slice(0, 13)}|${clampedHour}`;
  const cachedOm = hourCache.get(omCacheKey);
  if (cachedOm && Date.now() - cachedOm.ts < HOUR_LIVE_TTL_MS) {
    const times = [cachedOm.hour.validIso];
    return {
      hour: cachedOm.hour,
      meta: {
        ts: cachedOm.ts,
        runStartIso: cachedOm.hour.modelRunIso,
        defaultIso: cachedOm.hour.modelRunIso,
        times,
      },
      validIdx: 0,
      sourceKind: cachedOm.hour.sourceKind || entry.defaultSourceKind,
      cycleLabel: cycle.cycleLabel,
    };
  }

  // For Realtime image/mosaic models (mrms, goes_sat, nohrsc, ims_ice), pair with RTMA/best_match underlying grid
  const effectiveOmEntry: ModelCatalogEntry =
    entry.openMeteoModel || entry.openMeteoEnsembleModel || entry.id === 'ostia_sst'
      ? entry
      : { ...entry, openMeteoModel: 'best_match' };

  const omRun = await getOpenMeteoRun(effectiveOmEntry, cycle.modelRunIso);
  if (omRun) {
    if (productId) {
      assertOpenMeteoProductAvailable(entry, omRun, clampedHour, productId, subMode, level);
    }
    const built = buildRawHourFromOpenMeteo(
      entry,
      omRun,
      clampedHour,
      GRID_LATS,
      GRID_LNGS,
      computeRelVorticity,
      coriolisF,
      computeFreezingLevelM
    );
    if (hourCache.size > 90) {
      const oldest = hourCache.keys().next().value;
      if (oldest) hourCache.delete(oldest);
    }
    hourCache.set(omCacheKey, { ts: Date.now(), hour: built });
    return {
      hour: built,
      meta: {
        ts: omRun.ts,
        runStartIso: built.modelRunIso,
        defaultIso: built.modelRunIso,
        times: omRun.times.slice(0, 48).map((t) => (t.endsWith('Z') ? t : `${t}Z`)),
      },
      validIdx: Math.min(clampedHour, Math.max(0, omRun.times.length - 1)),
      sourceKind: entry.defaultSourceKind,
      cycleLabel: cycle.cycleLabel,
    };
  }

  throw new Error(
    `No live forecast data is available for ${entry.badge} at forecast hour ${clampedHour}.`
  );
}

export async function buildNwpGridProduct(
  model: NwpModelId,
  productId: string,
  hourRaw: number,
  level: NwpLevelOption = '850',
  subMode = 'default'
): Promise<NwpGridResponse> {
  const key = `ng|${model}|${productId}|${hourRaw}|${level}|${subMode}`;
  const cached = directProductCache.get(key);
  if (cached && Date.now() - cached.cachedAt < NON_GRIB_PRODUCT_CACHE_TTL_MS) {
    directProductCache.delete(key);
    directProductCache.set(key, cached);
    return cached.response;
  }
  const existing = directProductInflight.get(key);
  if (existing) return existing;

  const task = buildNwpGridProductUncached(model, productId, hourRaw, level, subMode)
    .then((response) => {
      const bin = encodeNwpGridBinary(response);
      rememberDirectProduct(key, response, bin);
      nwpDiskCache.setBackground(key, bin);
      return response;
    })
    .finally(() => directProductInflight.delete(key));
  directProductInflight.set(key, task);
  return task;
}

async function buildNwpGridProductUncached(
  model: NwpModelId,
  productId: string,
  hourRaw: number,
  level: NwpLevelOption = '850',
  subMode = 'default'
): Promise<NwpGridResponse> {
  const entry = getModelEntry(model);
  const { hour: hr, meta: timeMeta, validIdx, sourceKind, cycleLabel } = await resolveModelHour(
    entry,
    hourRaw,
    productId,
    subMode,
    level
  );
  const hourIdx = Math.max(0, Math.min(Math.max(12, entry.maxHour), Math.round(hourRaw)));
  const geometPrefix: 'RDPS_10km_' | 'GDPS_15km_' =
    entry.geometPrefix === 'GDPS_15km_' ? 'GDPS_15km_' : 'RDPS_10km_';

  const base = {
    model: entry.id,
    modelLabel: entry.badge,
    resolutionLabel: entry.resolutionLabel,
    source: hr.source,
    sourceKind,
    cycleLabel,
    modelRunIso: hr.modelRunIso,
    validIso: hr.validIso,
    forecastHour: hourIdx,
    productId,
    level,
    rows: ROWS,
    cols: COLS,
    lats: GRID_LATS,
    lngs: GRID_LNGS,
  };

  const makeResponse = (
    cfg: Omit<NwpGridResponse, keyof typeof base | 'minVal' | 'maxVal'> & {
      minVal?: number;
      maxVal?: number;
    }
  ): NwpGridResponse => {
    const vals = cfg.values;
    let computedMin = Infinity;
    let computedMax = -Infinity;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i]!;
      if (Number.isFinite(v)) {
        if (v < computedMin) computedMin = v;
        if (v > computedMax) computedMax = v;
      }
    }
    if (!Number.isFinite(computedMin)) computedMin = 0;
    if (!Number.isFinite(computedMax)) computedMax = 0;
    return {
      ...base,
      ...cfg,
      minVal: cfg.minVal ?? computedMin,
      maxVal: cfg.maxVal ?? computedMax,
    };
  };

  return dispatchNwpProduct({
    model: entry.id,
    geometPrefix,
    productId,
    hourIdx,
    level,
    subMode,
    hr,
    timeMeta,
    validIdx,
    calc: {
      rows: ROWS,
      cols: COLS,
      nPts: N_PTS,
      lats: GRID_LATS,
      lngs: GRID_LNGS,
      getLevelFields,
      getIsobaricSlice,
      getLayerEndpoints,
      gradX,
      gradY,
      smoothField,
      computeRelVorticity,
      computeDivergence,
      computeAdvection,
      computeFrontogenesis,
      computeQVecDivergence,
      thetaEStar,
      thetaEActual,
      computeWetBulbPoint,
      computeKucheraSlrPoint,
      percentileSorted,
      findClosestTimeIndex,
      fetchWcsCoverage,
      getRunHour: async (hIdx: number) => {
        const resolved = await resolveModelHour(entry, hIdx, productId, subMode, level);
        return resolved.hour;
      },
    },
    makeResponse,
  });
}

function estimateGridResponseBytes(response: NwpGridResponse, binary?: Buffer): number {
  const arrays = [
    response.values,
    response.intensityValues,
    response.contourValues,
    response.auxContourValues,
    response.windU,
    response.windV,
    response.secondaryWindU,
    response.secondaryWindV,
  ];
  return (
    (binary?.byteLength ?? 0) +
    arrays.reduce((total, values) => total + (values?.length ?? 0) * Float64Array.BYTES_PER_ELEMENT, 0)
  );
}

function rememberDirectProduct(key: string, response: NwpGridResponse, binary?: Buffer): ProductCacheEntry {
  const previous = directProductCache.get(key);
  if (previous) directProductCacheBytes -= previous.bytes;
  const bytes = estimateGridResponseBytes(response, binary);
  const entry: ProductCacheEntry = { cachedAt: Date.now(), bytes, response, ...(binary ? { binary } : {}) };
  directProductCache.delete(key);
  directProductCache.set(key, entry);
  directProductCacheBytes += bytes;
  while (
    directProductCache.size > DIRECT_PRODUCT_CACHE_MAX_ENTRIES ||
    (directProductCacheBytes > DIRECT_PRODUCT_CACHE_MAX_BYTES && directProductCache.size > 1)
  ) {
    const oldestKey = directProductCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = directProductCache.get(oldestKey);
    directProductCache.delete(oldestKey);
    if (oldest) directProductCacheBytes -= oldest.bytes;
  }
  return entry;
}

export async function buildGribNwpGridProduct(
  model: NwpModelId,
  productId: string,
  hour: number,
  level: NwpLevelOption = '850',
  subMode = 'default',
  run?: string,
  priority: 'high' | 'low' = 'high',
): Promise<NwpGridResponse> {
  const key = ['nwp3', model, run || 'latest', productId, hour, level, subMode].join('|');
  const cached = directProductCache.get(key);
  if (cached && Date.now() - cached.cachedAt < DIRECT_PRODUCT_CACHE_TTL_MS) {
    directProductCache.delete(key);
    directProductCache.set(key, cached);
    return cached.response;
  }
  if (cached) {
    directProductCache.delete(key);
    directProductCacheBytes -= cached.bytes;
  }
  const existing = directProductInflight.get(key);
  if (existing) return existing;

  const task = (async () => {
    const diskBuf = await nwpDiskCache.get(key, DIRECT_PRODUCT_CACHE_TTL_MS);
    if (diskBuf) {
      try {
        const decoded = decodeNwpGridBinary(diskBuf);
        rememberDirectProduct(key, decoded, diskBuf);
        return decoded;
      } catch {
        // Recompute on corrupt disk cache entry
      }
    }
    const response = await buildGribNwpGridProductUncached(model, productId, hour, level, subMode, run, priority);
    if (response.unavailable) {
      return response;
    }
    const bin = encodeNwpGridBinary(response);
    rememberDirectProduct(key, response, bin);
    nwpDiskCache.setBackground(key, bin);
    return response;
  })().finally(() => directProductInflight.delete(key));
  directProductInflight.set(key, task);
  return task;
}

export async function getNwpGridBinaryFrame(options: {
  isGrib: boolean;
  model: NwpModelId;
  productId: string;
  hour: number;
  level: NwpLevelOption;
  subMode: string;
  run?: string;
  priority?: 'high' | 'low';
}): Promise<{ unavailable: true; response: NwpGridResponse } | { unavailable: false; binary: Buffer }> {
  const key = options.isGrib
    ? ['nwp3', options.model, options.run || 'latest', options.productId, options.hour, options.level, options.subMode].join('|')
    : `ng|${options.model}|${options.productId}|${options.hour}|${options.level}|${options.subMode}`;
  const ttl = options.isGrib ? DIRECT_PRODUCT_CACHE_TTL_MS : NON_GRIB_PRODUCT_CACHE_TTL_MS;

  const cached = directProductCache.get(key);
  if (cached && Date.now() - cached.cachedAt < ttl) {
    directProductCache.delete(key);
    directProductCache.set(key, cached);
    if (cached.response.unavailable) return { unavailable: true, response: cached.response };
    if (cached.binary) return { unavailable: false, binary: cached.binary };
    const bin = encodeNwpGridBinary(cached.response);
    cached.binary = bin;
    return { unavailable: false, binary: bin };
  }

  const diskBuf = await nwpDiskCache.get(key, ttl);
  if (diskBuf) {
    return { unavailable: false, binary: diskBuf };
  }

  const response = options.isGrib
    ? await buildGribNwpGridProduct(
        options.model,
        options.productId,
        options.hour,
        options.level,
        options.subMode,
        options.run,
        options.priority || 'high',
      )
    : await buildNwpGridProduct(options.model, options.productId, options.hour, options.level, options.subMode);

  if (response.unavailable) {
    return { unavailable: true, response };
  }

  const afterEntry = directProductCache.get(key);
  if (afterEntry?.binary) return { unavailable: false, binary: afterEntry.binary };
  const bin = encodeNwpGridBinary(response);
  if (afterEntry) afterEntry.binary = bin;
  return { unavailable: false, binary: bin };
}

export function scheduleBackgroundNwpWarm(options: {
  isGrib: boolean;
  model: NwpModelId;
  productId: string;
  hours: number[];
  level: NwpLevelOption;
  subMode: string;
  run?: string;
}): void {
  const queue = options.hours.slice(0, 72);
  let idxPtr = 0;
  const concurrency = 2;
  const runWorker = async () => {
    while (idxPtr < queue.length) {
      const hr = queue[idxPtr++]!;
      try {
        if (options.isGrib) {
          await buildGribNwpGridProduct(options.model, options.productId, hr, options.level, options.subMode, options.run, 'low');
        } else {
          await buildNwpGridProduct(options.model, options.productId, hr, options.level, options.subMode);
        }
      } catch {
        // Ignore individual unavailable forecast hours during background warming
      }
    }
  };
  for (let i = 0; i < Math.min(concurrency, queue.length); i++) {
    void runWorker();
  }
}

const HRDPS_ACCUM_FIELD_VARS = new Set(['APCP', 'ACPCP', 'WEARN', 'WEAFR', 'WEAPE', 'WEASN']);
const HRDPS_ACCUM_PRODUCT_IDS = new Set([
  'slrQpf',
  'convectivePrecip',
  'rainAccum',
  'iceAccum',
  'icePelletsAccum',
  'snowSweAccum',
  'snow1h',
  'snowTotals',
  'kucheraSlr',
  'ptypeComposite',
]);
const PTYPE_INTENSITY_FIELDS = new Set(['WEARN', 'WEAFR', 'WEAPE', 'WEASN']);

export interface CropRegionSpec {
  south: number;
  west: number;
  north: number;
  east: number;
  rows: number;
  cols: number;
}

export interface RegionProductTiming {
  gribCache: GribTimingInfo['cache'] | 'none';
  fetchMs: number;
  decodeMs: number;
  queueWaitMs: number;
}

const REGION_MODEL_SPACING_KM: Record<string, number> = {
  hrdps: 2.5,
  hrrr: 3.0,
  rrfs: 3.0,
  gdps: 15.0,
  ecmwf: 25.0,
  gfs: 25.0,
};

const regionProductCache = new Map<string, { cachedAt: number; bytes: number; response: NwpGridResponse }>();
const regionProductInflight = new Map<string, Promise<{ response: NwpGridResponse; timing: RegionProductTiming }>>();
let regionProductCacheBytes = 0;
const REGION_PRODUCT_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const REGION_PRODUCT_CACHE_TTL_MS = 10 * 60 * 1000;

function rememberRegionProduct(key: string, response: NwpGridResponse): void {
  const bytes = (response.values.length + (response.intensityValues?.length ?? 0)) * 4 + 2048;
  if (bytes > REGION_PRODUCT_CACHE_MAX_BYTES / 2) return;
  const prev = regionProductCache.get(key);
  if (prev) regionProductCacheBytes -= prev.bytes;
  regionProductCache.delete(key);
  regionProductCache.set(key, { cachedAt: Date.now(), bytes, response });
  regionProductCacheBytes += bytes;
  while (regionProductCacheBytes > REGION_PRODUCT_CACHE_MAX_BYTES && regionProductCache.size > 1) {
    const oldestKey = regionProductCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = regionProductCache.get(oldestKey);
    regionProductCache.delete(oldestKey);
    if (oldest) regionProductCacheBytes -= oldest.bytes;
  }
}

export async function buildGribNwpGridProductRegion(options: {
  model: NwpModelId;
  productId: string;
  hour: number;
  level?: NwpLevelOption;
  subMode?: string;
  run?: string;
  bounds: [number, number, number, number]; // [south, west, north, east]
  priority?: 'high' | 'low';
}): Promise<{ response: NwpGridResponse; timing: RegionProductTiming }> {
  const level: NwpLevelOption = options.level || '850';
  const subMode = options.subMode || 'default';
  const [south, west, north, east] = options.bounds;
  const spacingKm = REGION_MODEL_SPACING_KM[options.model] ?? 15;
  const baseDims = computeCropGridDimensions(south, west, north, east, spacingKm, 110_000);
  // Add a 2-cell halo around viewport bounds so finite-difference gradients stay artifact-free at edges
  const padLat = Math.max(0.08, ((north - south) / Math.max(1, baseDims.rows - 1)) * 2);
  const padLng = Math.max(0.08, ((east - west) / Math.max(1, baseDims.cols - 1)) * 2);
  const crop: CropRegionSpec = {
    south: Math.max(-84, south - padLat),
    north: Math.min(84, north + padLat),
    west: Math.max(-180, west - padLng),
    east: Math.min(180, east + padLng),
    rows: baseDims.rows + 4,
    cols: baseDims.cols + 4,
  };
  const key = [
    'rg3',
    options.model,
    options.run || 'latest',
    options.productId,
    options.hour,
    level,
    subMode,
    south.toFixed(3),
    west.toFixed(3),
    north.toFixed(3),
    east.toFixed(3),
    crop.rows,
    crop.cols,
  ].join('|');

  const cached = regionProductCache.get(key);
  if (cached && Date.now() - cached.cachedAt < REGION_PRODUCT_CACHE_TTL_MS) {
    regionProductCache.delete(key);
    regionProductCache.set(key, cached);
    return {
      response: cached.response,
      timing: { gribCache: 'hit-ram', fetchMs: 0, decodeMs: 0, queueWaitMs: 0 },
    };
  }
  const existing = regionProductInflight.get(key);
  if (existing) return existing;

  const task = (async () => {
    const timing: RegionProductTiming = { gribCache: 'none', fetchMs: 0, decodeMs: 0, queueWaitMs: 0 };
    const response = await buildGribNwpGridProductUncached(
      options.model,
      options.productId,
      options.hour,
      level,
      subMode,
      options.run,
      options.priority || 'high',
      crop,
      timing,
    );
    if (!response.unavailable) {
      rememberRegionProduct(key, response);
    }
    return { response, timing };
  })().finally(() => {
    regionProductInflight.delete(key);
  });
  regionProductInflight.set(key, task);
  return task;
}

const DEFAULT_GRID_LATS = GRID_LATS;
const DEFAULT_GRID_LNGS = GRID_LNGS;
const DEFAULT_ROWS = ROWS;
const DEFAULT_COLS = COLS;
const DEFAULT_N_PTS = N_PTS;
const DEFAULT_DLAT_DEG = DLAT_DEG;
const DEFAULT_DLON_DEG = DLON_DEG;
const DEFAULT_DY_METERS = DY_METERS;
const defaultDxMeters = dxMeters;
const defaultIdx = idx;
const defaultSampleDecodedGridToMap = sampleDecodedGridToMap;

async function buildGribNwpGridProductUncached(
  model: NwpModelId,
  productId: string,
  hour: number,
  level: NwpLevelOption = '850',
  subMode = 'default',
  run?: string,
  priority: 'high' | 'low' = 'high',
  cropRegion?: CropRegionSpec,
  timingOut?: RegionProductTiming,
): Promise<NwpGridResponse> {
  const GRID_LATS = cropRegion
    ? Array.from({ length: cropRegion.rows }, (_, i) =>
        Number((cropRegion.south + (i * (cropRegion.north - cropRegion.south)) / Math.max(1, cropRegion.rows - 1)).toFixed(5))
      )
    : DEFAULT_GRID_LATS;
  const GRID_LNGS = cropRegion
    ? Array.from({ length: cropRegion.cols }, (_, i) =>
        Number((cropRegion.west + (i * (cropRegion.east - cropRegion.west)) / Math.max(1, cropRegion.cols - 1)).toFixed(5))
      )
    : DEFAULT_GRID_LNGS;
  const ROWS = cropRegion ? cropRegion.rows : DEFAULT_ROWS;
  const COLS = cropRegion ? cropRegion.cols : DEFAULT_COLS;
  const N_PTS = cropRegion ? ROWS * COLS : DEFAULT_N_PTS;
  const DLAT_DEG = cropRegion ? (cropRegion.north - cropRegion.south) / Math.max(1, ROWS - 1) : DEFAULT_DLAT_DEG;
  const DLON_DEG = cropRegion ? (cropRegion.east - cropRegion.west) / Math.max(1, COLS - 1) : DEFAULT_DLON_DEG;
  const DY_METERS = cropRegion ? 111_132 * DLAT_DEG : DEFAULT_DY_METERS;
  const dxMeters = cropRegion
    ? (latDeg: number): number => 111_320 * Math.max(0.15, Math.cos((latDeg * Math.PI) / 180)) * DLON_DEG
    : defaultDxMeters;
  const idx = cropRegion
    ? (r: number, c: number): number =>
        Math.max(0, Math.min(ROWS - 1, r)) * COLS + Math.max(0, Math.min(COLS - 1, c))
    : defaultIdx;
  const sampleDecodedGridToMap = cropRegion
    ? (gridData: DecodedGribGrid, fallbackVal = Number.NaN): number[] =>
        sampleNativeGridBilinearToRect(gridData, GRID_LATS, GRID_LNGS, fallbackVal)
    : defaultSampleDecodedGridToMap;

  const gribModel = DIRECT_GRIB_MODELS.find((candidate) => candidate === model);
  if (!gribModel) throw new Error(`${model.toUpperCase()} does not have a direct GRIB2 feed`);

  const hrdpsCheck =
    gribModel === 'hrdps' ? checkHrdpsQueryAvailability(productId, subMode, level, hour) : null;
  if (hrdpsCheck && !hrdpsCheck.available) {
    throw new HrdpsUnavailableError(
      hrdpsCheck.reason || `${productId} (${subMode}, ${level}) is unavailable on HRDPS`,
      hrdpsCheck.classification,
    );
  }

  const pressure = /^\d{3,4}$/.test(level) ? level : '850';
  const definitions = getProductGribFields(
    gribModel,
    productId,
    subMode,
    gribModel === 'hrdps' ? level : pressure,
  );
  if (!definitions?.length) {
    if (gribModel === 'hrdps') {
      throw new HrdpsUnavailableError(
        `${productId} (${subMode}, ${level}) is not available on continental HRDPS 2.5 km GRIB2`,
      );
    }
    throw new Error(`${productId} (${subMode}) is not directly available from GRIB2 for ${model.toUpperCase()}`);
  }
  if (productId === 'windSynoptic' && subMode === 'gusts' && gribModel !== 'hrdps') {
    throw new Error(`Wind gusts are not directly mapped for ${model.toUpperCase()}`);
  }
  if (productId === 'cloudCover' && !['default', 'total'].includes(subMode)) {
    throw new Error(`Only total cloud cover is directly mapped for ${model.toUpperCase()}`);
  }
  if (
    productId === 'slrQpf' &&
    subMode !== 'slr' &&
    !['default', 'total', 'qpfTotal'].includes(subMode) &&
    gribModel !== 'hrdps'
  ) {
    throw new Error(`QPF interval "${subMode}" is not directly mapped for ${model.toUpperCase()}`);
  }

  const forecastFor = (field: GribFieldDefinition): string =>
    field.forecast ||
    (field.variable === 'APCP' && hour > 0
      ? `0-${hour} hour acc fcst`
      : hour === 0
        ? 'anl'
        : `${hour} hour fcst`);

  let accumRuleUsed: GridFieldProvenance['accumulationRule'] = 'instant';
  let accumWindowNote: string | undefined;
  const missingPtypeRateFields = new Set<string>();

  const decoded: Array<DecodedGribGrid | null> = await Promise.all(
    definitions.map(async (field) => {
      const req = {
        model: gribModel,
        variable: field.variable,
        level: field.level,
        forecast: forecastFor(field),
        hour,
        run,
        stream: field.stream,
        priority,
      };
      if (
        gribModel === 'hrdps' &&
        HRDPS_ACCUM_PRODUCT_IDS.has(productId) &&
        HRDPS_ACCUM_FIELD_VARS.has(field.variable) &&
        subMode !== 'slr'
      ) {
        const accumulationWindow =
          productId === 'ptypeComposite' && PTYPE_INTENSITY_FIELDS.has(field.variable)
            ? '1h'
            : subMode;
        try {
          const res = await getHrdpsAccumulationDeltaGrid(req, accumulationWindow);
          accumRuleUsed = res.rule;
          accumWindowNote =
            res.rule === 'interval_bucket'
              ? `Native -Accum1h bucket (F${String(res.startHour).padStart(2, '0')}–F${String(res.endHour).padStart(2, '0')})`
              : `Cumulative delta P(F${String(res.endHour).padStart(2, '0')}) - P(F${String(res.startHour).padStart(2, '0')})`;
          return res.grid;
        } catch (error) {
          const isMissingRateField =
            productId === 'ptypeComposite' &&
            PTYPE_INTENSITY_FIELDS.has(field.variable) &&
            (error instanceof HrdpsUnavailableError ||
              (error instanceof Error && /\banswered 404\b/.test(error.message)));
          if (!isMissingRateField) throw error;
          missingPtypeRateFields.add(field.variable);
          return null;
        }
      }
      if (
        gribModel === 'hrdps' &&
        productId === 'snowDepth' &&
        field.variable === 'SNOD' &&
        /^change(\d+)h$/i.test(subMode)
      ) {
        const wHours = Number(subMode.match(/^change(\d+)h$/i)![1]);
        const startHr = Math.max(0, hour - wHours);
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `SNOD(F${String(hour).padStart(2, '0')}) - SNOD(F${String(startHr).padStart(2, '0')})`;
        if (startHr === hour) return getDecodedGribGrid(req);
        const [endGrid, startGrid] = await Promise.all([
          getDecodedGribGrid(req),
          getDecodedGribGrid({ ...req, hour: startHr }),
        ]);
        const deltaVals = new Float32Array(endGrid.values.length);
        const missEnd = endGrid.metadata.missingValue;
        const missStart = startGrid.metadata.missingValue;
        for (let i = 0; i < deltaVals.length; i += 1) {
          const ve = endGrid.values[i]!;
          const vs = startGrid.values[i]!;
          deltaVals[i] =
            !Number.isFinite(ve) || !Number.isFinite(vs) || ve === missEnd || vs === missStart
              ? missEnd
              : ve - vs;
        }
        return { metadata: endGrid.metadata, values: deltaVals };
      }
      if (gribModel === 'hrdps' && productId === 'snowDepth' && field.variable === 'SNOD' && subMode === 'positiveChange') {
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `max(0, SNOD(F${String(hour).padStart(2, '0')}) - SNOD(F00))`;
        if (hour === 0) {
          const g0 = await getDecodedGribGrid(req);
          return { metadata: g0.metadata, values: new Float32Array(g0.values.length) };
        }
        const [endGrid, startGrid] = await Promise.all([
          getDecodedGribGrid(req),
          getDecodedGribGrid({ ...req, hour: 0 }),
        ]);
        const deltaVals = new Float32Array(endGrid.values.length);
        const missEnd = endGrid.metadata.missingValue;
        const missStart = startGrid.metadata.missingValue;
        for (let i = 0; i < deltaVals.length; i += 1) {
          const ve = endGrid.values[i]!;
          const vs = startGrid.values[i]!;
          deltaVals[i] =
            !Number.isFinite(ve) || !Number.isFinite(vs) || ve === missEnd || vs === missStart
              ? missEnd
              : Math.max(0, ve - vs);
        }
        return { metadata: endGrid.metadata, values: deltaVals };
      }
      if (timingOut) {
        const res = await getDecodedGribGridWithTiming(req);
        timingOut.fetchMs = Math.max(timingOut.fetchMs, res.timing.fetchMs);
        timingOut.decodeMs = Math.max(timingOut.decodeMs, res.timing.decodeMs);
        timingOut.queueWaitMs = Math.max(timingOut.queueWaitMs, res.timing.queueWaitMs);
        if (timingOut.gribCache === 'none' || res.timing.cache === 'miss') {
          timingOut.gribCache = res.timing.cache;
        }
        return res.grid;
      }
      return getDecodedGribGrid(req);
    }),
  );

  const first = decoded[0];
  if (!first) throw new Error(`No GRIB2 fields were selected for ${productId}`);
  for (const field of decoded.slice(1)) {
    if (!field) continue;
    if (
      field.metadata.run !== first.metadata.run ||
      field.metadata.width !== first.metadata.width ||
      field.metadata.height !== first.metadata.height
    ) {
      throw new Error(`GRIB2 fields for ${productId} do not share one run and grid definition`);
    }
  }

  const sampled = new Map<string, number[]>();
  const fieldKey = (variable: string, fieldLevel: string) =>
    `${variable.toUpperCase()}|${fieldLevel.trim().toLowerCase()}`;
  for (let fieldIndex = 0; fieldIndex < definitions.length; fieldIndex++) {
    const definition = definitions[fieldIndex];
    const gridData = decoded[fieldIndex];
    if (!definition || !gridData) continue;
    sampled.set(fieldKey(definition.variable, definition.level), sampleDecodedGridToMap(gridData));
  }

  const get = (variable: string, fieldLevel: string): number[] => {
    const values = sampled.get(fieldKey(variable, fieldLevel));
    if (!values) throw new Error(`GRIB2 product mapping is missing ${variable}:${fieldLevel}`);
    return values;
  };
  const has = (variable: string, fieldLevel: string): boolean =>
    sampled.has(fieldKey(variable, fieldLevel));
  const surfaceLevel = '2 m above ground';
  const windLevel = '10 m above ground';
  const pressureLevel = `${pressure} mb`;
  const celsius = (values: number[]) =>
    values.map((value) => (Number.isFinite(value) ? value - 273.15 : Number.NaN));
  const windKmh = (values: number[]) =>
    values.map((value) => (Number.isFinite(value) ? value * 3.6 : Number.NaN));
  const temp2m = () => celsius(get('TMP', surfaceLevel));
  const dewpoint2m = () => celsius(get('DPT', surfaceLevel));
  const u10 = () => windKmh(get('UGRD', windLevel));
  const v10 = () => windKmh(get('VGRD', windLevel));
  const minMax = (values: number[]): [number, number] => {
    const finite = values.filter(Number.isFinite);
    if (finite.length === 0) throw new Error(`GRIB2 data for ${productId} has no points in the map domain`);
    return [Math.min(...finite), Math.max(...finite)];
  };
  const clean = (values: number[] | undefined): number[] | undefined =>
    values?.map((value) => (Number.isFinite(value) ? value : DIRECT_GRIB_MISSING_VALUE));
  const heightDam = (p: string) =>
    get('HGT', `${p} mb`).map((value) => (Number.isFinite(value) ? value / 10 : Number.NaN));

  let title = productId;
  let description = 'Direct GRIB2 model field.';
  let unit = '';
  let values: number[] = [];
  let minVal = 0;
  let maxVal = 100;
  let colorScale: NwpGridResponse['colorScale'] = 'thermal';
  let legendStops: NwpGridResponse['legendStops'] = [];
  let intensityValues: number[] | undefined;
  let contourValues: number[] | undefined;
  let contourLabel: string | undefined;
  let contourUnit: string | undefined;
  let contourStep: number | undefined;
  let contourLevels: number[] | undefined;
  let highlightContour: number | undefined;
  let highlightContourLabel: string | undefined;
  let auxContourValues: number[] | undefined;
  let auxHighlightValue: number | undefined;
  let auxHighlightLabel: string | undefined;
  let auxHighlightColor: string | undefined;
  let auxHighlightWeight: number | undefined;
  let contourSmoothPasses: number | undefined;
  let contourWeight: number | undefined;
  let contourColor: string | undefined;
  let contourSolid: boolean | undefined;
  let highlightContourColor: string | undefined;
  let windU: number[] | undefined;
  let windV: number[] | undefined;
  let windLevelLabel: string | undefined;
  let vectorMode: NwpGridResponse['vectorMode'];
  let isDerived = false;
  let ptypeIntensityWindowUsed = false;

  const parseWinHours = (sm: string | undefined, defH: number): { hours: number; label: string } => {
    const m = (sm || '').toLowerCase();
    const match = /(\d+)\s*h/.exec(m) || /^(\d+)$/.exec(m);
    if (match) {
      const h = Math.max(1, Math.min(48, Number(match[1])));
      return { hours: h, label: `${h}-Hr` };
    }
    return { hours: defH, label: `${defH}-Hr` };
  };

  const parseSlab = (lvl: string, defBot = '850', defTop = '700'): { bot: string; top: string } => {
    const parts = lvl.split('_');
    if (parts.length === 2 && (parts[0] === 'sfc' || /^\d{2,4}$/.test(parts[0]!)) && /^\d{2,4}$/.test(parts[1]!)) {
      return { bot: parts[0]!, top: parts[1]! };
    }
    return { bot: defBot, top: defTop };
  };

  const smoothFinite = (field: number[], passes = 1): number[] => {
    let cur = field;
    for (let pass = 0; pass < passes; pass++) {
      const next = new Array<number>(N_PTS);
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const center = cur[idx(r, c)]!;
          if (!Number.isFinite(center)) {
            next[idx(r, c)] = Number.NaN;
            continue;
          }
          let sum = 0.5 * center;
          let wt = 0.5;
          for (const ni of [idx(r + 1, c), idx(r - 1, c), idx(r, c + 1), idx(r, c - 1)]) {
            const nv = cur[ni]!;
            if (Number.isFinite(nv)) {
              sum += 0.125 * nv;
              wt += 0.125;
            }
          }
          next[idx(r, c)] = sum / wt;
        }
      }
      cur = next;
    }
    return cur;
  };

  const gradXSafe = (field: number[], r: number, c: number): number => {
    const dx = dxMeters(GRID_LATS[r]!);
    const vC = field[idx(r, c)]!;
    const vL = c > 0 ? field[idx(r, c - 1)]! : vC;
    const vR = c < COLS - 1 ? field[idx(r, c + 1)]! : vC;
    if (Number.isFinite(vR) && Number.isFinite(vL) && c > 0 && c < COLS - 1) return (vR - vL) / (2 * dx);
    if (Number.isFinite(vR) && Number.isFinite(vC)) return (vR - vC) / dx;
    if (Number.isFinite(vC) && Number.isFinite(vL)) return (vC - vL) / dx;
    return 0;
  };

  const gradYSafe = (field: number[], r: number, c: number): number => {
    const vC = field[idx(r, c)]!;
    const vD = r > 0 ? field[idx(r - 1, c)]! : vC;
    const vU = r < ROWS - 1 ? field[idx(r + 1, c)]! : vC;
    if (Number.isFinite(vU) && Number.isFinite(vD) && r > 0 && r < ROWS - 1) return (vU - vD) / (2 * DY_METERS);
    if (Number.isFinite(vU) && Number.isFinite(vC)) return (vU - vC) / DY_METERS;
    if (Number.isFinite(vC) && Number.isFinite(vD)) return (vC - vD) / DY_METERS;
    return 0;
  };

  const advectSafe = (scalar: number[], uKmh: number[], vKmh: number[], scale = 1): number[] => {
    const out = new Array<number>(N_PTS);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = idx(r, c);
        if (!Number.isFinite(scalar[i]) || !Number.isFinite(uKmh[i]) || !Number.isFinite(vKmh[i])) {
          out[i] = Number.NaN;
          continue;
        }
        const u = uKmh[i]! / 3.6;
        const v = vKmh[i]! / 3.6;
        out[i] = -(u * gradXSafe(scalar, r, c) + v * gradYSafe(scalar, r, c)) * scale;
      }
    }
    return out;
  };

  const divSafe = (uKmh: number[], vKmh: number[]): number[] => {
    const out = new Array<number>(N_PTS);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = idx(r, c);
        if (!Number.isFinite(uKmh[i]) || !Number.isFinite(vKmh[i])) {
          out[i] = Number.NaN;
          continue;
        }
        out[i] = gradXSafe(uKmh, r, c) / 3.6 + gradYSafe(vKmh, r, c) / 3.6;
      }
    }
    return out;
  };

  const relVortSafe = (uKmh: number[], vKmh: number[]): number[] => {
    const out = new Array<number>(N_PTS);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = idx(r, c);
        if (!Number.isFinite(uKmh[i]) || !Number.isFinite(vKmh[i])) {
          out[i] = Number.NaN;
          continue;
        }
        out[i] = gradXSafe(vKmh, r, c) / 3.6 - gradYSafe(uKmh, r, c) / 3.6;
      }
    }
    return out;
  };

  const absVortForLevel = (pStr: string, uKmh: number[], vKmh: number[]): number[] => {
    const lvlStr = `${pStr} mb`;
    if (has('ABSV', lvlStr)) return get('ABSV', lvlStr);
    const rv = relVortSafe(uKmh, vKmh);
    const out = new Array<number>(N_PTS);
    for (let r = 0; r < ROWS; r++) {
      const f = coriolisF(GRID_LATS[r]!);
      for (let c = 0; c < COLS; c++) {
        const i = idx(r, c);
        out[i] = Number.isFinite(rv[i]) ? rv[i]! + f : Number.NaN;
      }
    }
    return out;
  };

  const fgenSafe = (tempC: number[], pHpa: number, uKmh: number[], vKmh: number[]): number[] => {
    const theta = tempC.map((t) => (Number.isFinite(t) ? (t + 273.15) * Math.pow(1000 / pHpa, 0.286) : Number.NaN));
    const out = new Array<number>(N_PTS);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const i = idx(r, c);
        if (!Number.isFinite(theta[i]) || !Number.isFinite(uKmh[i]) || !Number.isFinite(vKmh[i])) {
          out[i] = Number.NaN;
          continue;
        }
        const dthX = gradXSafe(theta, r, c);
        const dthY = gradYSafe(theta, r, c);
        const mag = Math.hypot(dthX, dthY);
        if (mag < 1e-7) {
          out[i] = 0;
          continue;
        }
        const duX = gradXSafe(uKmh, r, c) / 3.6;
        const duY = gradYSafe(uKmh, r, c) / 3.6;
        const dvX = gradXSafe(vKmh, r, c) / 3.6;
        const dvY = gradYSafe(vKmh, r, c) / 3.6;
        const fgenPerSec = (-dthX * (duX * dthX + dvX * dthY) - dthY * (duY * dthX + dvY * dthY)) / mag;
        out[i] = Number((fgenPerSec * 100_000 * 10_800).toFixed(2));
      }
    }
    return out;
  };

  const sampleOtherHourField = async (variable: string, fieldLevel: string, targetHour: number): Promise<number[]> => {
    const forecastStr = targetHour === 0 ? 'anl' : `${targetHour} hour fcst`;
    const g = await getDecodedGribGrid({
      model: gribModel,
      variable,
      level: fieldLevel,
      forecast: forecastStr,
      hour: targetHour,
      run,
    });
    return sampleDecodedGridToMap(g);
  };

  const windowBadge =
    subMode === 'default' || subMode === 'total' || subMode === 'qpfTotal'
      ? `F00–F${String(hour).padStart(2, '0')} Total`
      : `${subMode.toUpperCase()} Window`;

  switch (productId) {
    case 'tempDew2m': {
      const isDew = subMode === 'dew';
      title = isDew ? '2m Dew Point Temperature' : '2m Temperature & 0°C Isotherm';
      unit = '°C';
      values = isDew ? dewpoint2m() : temp2m();
      minVal = TEMP_COLORTABLE_MIN;
      maxVal = TEMP_COLORTABLE_MAX;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'apparentTemp2m': {
      if (has('WCHIL', 'surface') && gribModel === 'hrdps') {
        const wchil = celsius(get('WCHIL', 'surface'));
        const temp = temp2m();
        const rh = get('RH', surfaceLevel);
        const surfaceU = u10();
        const surfaceV = v10();
        values = wchil.map((wc, i) => {
          const t = temp[i]!;
          if (Number.isFinite(t) && t <= 10 && Number.isFinite(wc)) return wc;
          const humidity = rh[i]!;
          const spd = Math.hypot(surfaceU[i]!, surfaceV[i]!);
          if (![t, humidity, spd].every(Number.isFinite)) return wc;
          const vaporPressure = 6.112 * Math.exp((17.67 * t) / (t + 243.5)) * (humidity / 100);
          return t + 0.33 * vaporPressure - 0.7 * (spd / 3.6) - 4.0;
        });
        description = 'Raw HRDPS WCHIL_Sfc wind chill blended with Steadman apparent temperature above 10°C.';
      } else {
        isDerived = true;
        const temp = temp2m();
        const rh = get('RH', surfaceLevel);
        const surfaceU = u10();
        const surfaceV = v10();
        const speed = temp.map((_, i) => Math.hypot(surfaceU[i]!, surfaceV[i]!));
        values = temp.map((t, i) => {
          const humidity = rh[i]!;
          if (![t, humidity, speed[i]!].every(Number.isFinite)) return Number.NaN;
          if (t <= 10 && speed[i]! >= 4.8) {
            const power = Math.pow(speed[i]!, 0.16);
            return 13.12 + 0.6215 * t - 11.37 * power + 0.3965 * t * power;
          }
          const vaporPressure = 6.112 * Math.exp((17.67 * t) / (t + 243.5)) * (humidity / 100);
          return t + 0.33 * vaporPressure - 0.7 * (speed[i]! / 3.6) - 4.0;
        });
      }
      title = '2m Apparent Temperature (Wind Chill / Feels Like)';
      unit = '°C';
      minVal = TEMP_COLORTABLE_MIN;
      maxVal = TEMP_COLORTABLE_MAX;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'wbgt2m': {
      title = 'Wet-Bulb Globe Temperature (WBGT)';
      description = 'Raw HRDPS WetBulbGlobeTemp_Sfc thermal index.';
      unit = '°C';
      values = celsius(get('WetBulbGlobeTemp', 'surface'));
      minVal = TEMP_COLORTABLE_MIN;
      maxVal = TEMP_COLORTABLE_MAX;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'dewpointDep2m': {
      title = '2m Dewpoint Depression (T − Td)';
      unit = '°C';
      if (has('DEPR', surfaceLevel)) {
        values = get('DEPR', surfaceLevel).map((v) => (Number.isFinite(v) ? Math.max(0, v) : Number.NaN));
        description = 'Raw HRDPS DEPR_AGL-2m dewpoint depression.';
      } else {
        isDerived = true;
        const temp = temp2m();
        const dew = dewpoint2m();
        values = temp.map((value, i) => Math.max(0, value - dew[i]!));
      }
      minVal = 0;
      maxVal = 14;
      colorScale = 'visibility';
      contourValues = values;
      contourLevels = [1, 2, 4, 8];
      highlightContour = 2;
      highlightContourLabel = '2°C';
      break;
    }
    case 'wetBulb2m': {
      isDerived = true;
      title = '2m Wet-Bulb Temperature (Dynamic Cooling)';
      unit = '°C';
      const temp = temp2m();
      const rh = get('RH', surfaceLevel);
      values = temp.map((value, i) =>
        Number.isFinite(value) && Number.isFinite(rh[i])
          ? computeWetBulbPoint(value, rh[i]!)
          : Number.NaN,
      );
      minVal = TEMP_COLORTABLE_MIN;
      maxVal = TEMP_COLORTABLE_MAX;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = 'Tw 0°C';
      break;
    }
    case 'upperAirAnalysis': {
      const p = Number(pressure);
      const t = celsius(get('TMP', pressureLevel));
      values = t;
      title = `${pressure} mb Heights, Temps & Wind Barbs`;
      description = `Geopotential heights, temperature, and ${pressure} mb wind vectors from direct GRIB2 fields.`;
      unit = '°C';
      minVal = p <= 225 ? -70 : p <= 325 ? -62 : p <= 450 ? -52 : p <= 550 ? -42 : TEMP_COLORTABLE_MIN;
      maxVal = p <= 225 ? -38 : p <= 325 ? -32 : p <= 450 ? -20 : p <= 550 ? -6 : TEMP_COLORTABLE_MAX;
      colorScale = p <= 550 ? 'thermalUpper' : 'thermal';
      contourValues = heightDam(pressure);
      if (model === 'ecmwf') {
        contourValues = contourValues.map((value) =>
          Number.isFinite(value) ? value / 9.80665 : Number.NaN,
        );
      }
      contourLabel = `${pressure} mb Height`;
      contourUnit = 'dam';
      contourStep = p <= 550 ? 6 : 3;
      if (p > 550) {
        auxContourValues = t;
        auxHighlightValue = 0;
        auxHighlightLabel = '0°C';
      }
      windU = windKmh(get('UGRD', pressureLevel));
      windV = windKmh(get('VGRD', pressureLevel));
      windLevelLabel = `${pressure} mb`;
      break;
    }
    case 'windSynoptic': {
      const isSurface = level === 'sfc';
      if (isSurface && subMode === 'gusts') {
        values = windKmh(get('GUST', windLevel));
        title = '10m Wind Gusts & MSLP';
        description = 'Raw HRDPS 10m wind gusts (km/h) with MSLP isobars.';
      } else {
        const u = isSurface ? u10() : windKmh(get('UGRD', pressureLevel));
        const v = isSurface ? v10() : windKmh(get('VGRD', pressureLevel));
        values = u.map((value, i) => Math.hypot(value, v[i]!));
        title = isSurface ? '10m Wind Speed & MSLP' : `${pressure} mb Wind Speed & Barbs`;
        windU = u;
        windV = v;
      }
      unit = 'km/h';
      minVal = 0;
      maxVal = isSurface ? (subMode === 'gusts' ? 110 : 85) : 130;
      colorScale = 'wind';
      contourValues = isSurface
        ? get('PRMSL', 'surface').map((value) => value / 100)
        : heightDam(pressure);
      if (!isSurface && model === 'ecmwf') {
        contourValues = contourValues.map((value) =>
          Number.isFinite(value) ? value / 9.80665 : Number.NaN,
        );
      }
      contourLabel = isSurface ? 'MSLP' : `${pressure} mb Height`;
      contourUnit = isSurface ? 'hPa' : 'dam';
      contourStep = 4;
      if (isSurface) {
        highlightContour = 1000;
        highlightContourLabel = '1000';
      }
      windLevelLabel = isSurface ? (subMode === 'gusts' ? '10m Gusts' : '10m Wind') : `${pressure} mb`;
      break;
    }
    case 'wind80m': {
      const normalized = level === '850' ? '80' : level;
      const aglLevel = `${normalized} m above ground`;
      const u = windKmh(get('UGRD', aglLevel));
      const v = windKmh(get('VGRD', aglLevel));
      values = u.map((val, i) => Math.hypot(val, v[i]!));
      title = `${normalized} m AGL Wind Speed & Barbs`;
      description = `Raw HRDPS ${normalized} m AGL wind speed and vectors.`;
      unit = 'km/h';
      minVal = 0;
      maxVal = 110;
      colorScale = 'wind';
      windU = u;
      windV = v;
      windLevelLabel = `${normalized}m AGL`;
      break;
    }
    case 'gustAccum10m': {
      values = windKmh(get('GUST-Max', windLevel));
      title = `10m Peak Wind Gusts (${windowBadge})`;
      description = 'Raw HRDPS 10m maximum wind gust field (GUST-Max_AGL-10m).';
      unit = 'km/h';
      minVal = 0;
      maxVal = 120;
      colorScale = 'wind';
      break;
    }
    case 'mslpWind': {
      values = get('PRMSL', 'surface').map((value) => value / 100);
      title = 'MSLP Isobars & 10m Surface Wind Barbs';
      unit = 'hPa';
      minVal = 976;
      maxVal = 1036;
      colorScale = 'divergence';
      contourValues = values;
      contourLabel = 'MSLP';
      contourUnit = 'hPa';
      contourStep = 4;
      highlightContour = 1000;
      highlightContourLabel = '1000';
      windU = u10();
      windV = v10();
      windLevelLabel = '10m Wind';
      break;
    }
    case 'rhMulti': {
      const isSurface = level === 'sfc';
      const rh = get('RH', isSurface ? surfaceLevel : pressureLevel);
      const temp = isSurface ? temp2m() : celsius(get('TMP', pressureLevel));
      if (subMode === 'ice') isDerived = true;
      values = rh.map((value, i) => {
        if (!Number.isFinite(value) || !Number.isFinite(temp[i])) return Number.NaN;
        if (subMode !== 'ice' || temp[i]! >= 0) return value;
        const t = temp[i]!;
        return Math.min(115, Math.round(value * (
          Math.exp((17.67 * t) / (t + 243.5)) / Math.exp((22.46 * t) / (t + 272.62))
        )));
      });
      title = `${isSurface ? '2 m' : `${pressure} mb`} Relative Humidity${subMode === 'ice' ? ' (w.r.t. Ice)' : ''}`;
      unit = '%';
      minVal = 15;
      maxVal = subMode === 'ice' ? 110 : 100;
      colorScale = 'moisture';
      contourValues = values;
      contourLevels = [50, 70, 80, 90, 100];
      highlightContour = 80;
      highlightContourLabel = '80%';
      const rhWindLvl = isSurface ? windLevel : pressureLevel;
      if (has('UGRD', rhWindLvl) && has('VGRD', rhWindLvl)) {
        windU = windKmh(get('UGRD', rhWindLvl));
        windV = windKmh(get('VGRD', rhWindLvl));
        windLevelLabel = isSurface ? '10 m' : `${pressure} mb`;
      }
      break;
    }
    case 'slrQpf': {
      if (subMode === 'slr') {
        isDerived = true;
        const temp = temp2m();
        const t925 = celsius(get('TMP', '925 mb'));
        const t850 = celsius(get('TMP', '850 mb'));
        const t700 = celsius(get('TMP', '700 mb'));
        const surfaceU = u10();
        const surfaceV = v10();
        values = temp.map((t, i) => {
          const profile = [t, t925[i]!, t850[i]!, t700[i]!];
          if (!profile.every(Number.isFinite)) return Number.NaN;
          const maxProfile = Math.max(...profile);
          let slr = maxProfile > 2 ? 4 : maxProfile > 0 ? 7 : maxProfile > -4 ? 10 :
            maxProfile > -9 ? 13 : maxProfile > -14 ? 17 : 20;
          const wind = Math.hypot(surfaceU[i]!, surfaceV[i]!);
          if (wind >= 45) slr = Math.max(6, slr - 3);
          else if (wind >= 30) slr = Math.max(7, slr - 1.5);
          return slr;
        });
        title = 'Snow-to-Liquid Ratio (SLR)';
        unit = ':1';
        minVal = 4;
        maxVal = 20;
        colorScale = 'snow';
      } else {
        values = get('APCP', 'surface').map((value) =>
          model === 'ecmwf' ? value * 1000 : value,
        );
        title = `Liquid Equivalent QPF (${windowBadge})`;
        description = accumWindowNote || 'Total accumulated precipitation APCP_Sfc.';
        unit = 'mm';
        minVal = 0;
        maxVal = subMode === '1h' || subMode === '3h' ? 25 : 100;
        colorScale = 'moisture';
      }
      break;
    }
    case 'convectivePrecip': {
      values = get('ACPCP', 'surface');
      title = `Convective Precipitation (${windowBadge})`;
      description = accumWindowNote || 'Raw HRDPS ACPCP_Sfc convective precipitation accumulation.';
      unit = 'mm';
      minVal = 0;
      maxVal = subMode === '3h' || subMode === '6h' ? 35 : 75;
      colorScale = 'moisture';
      break;
    }
    case 'rainAccum': {
      values = get('WEARN', 'surface');
      title = `Liquid Rain Accumulation (${windowBadge})`;
      description = accumWindowNote || 'Raw HRDPS WEARN_Sfc liquid rain accumulation.';
      unit = 'mm';
      minVal = 0;
      maxVal = subMode === '3h' || subMode === '6h' ? 35 : 90;
      colorScale = 'moisture';
      break;
    }
    case 'iceAccum': {
      const weafr = get('WEAFR', 'surface');
      if (subMode === 'qpf') {
        values = weafr;
        title = `Freezing Rain Liquid Equiv [QPF] (${windowBadge})`;
        description = accumWindowNote || 'Raw HRDPS WEAFR_Sfc freezing rain water equivalent.';
      } else {
        isDerived = true;
        const temp = temp2m();
        const rh = get('RH', surfaceLevel);
        const surfaceU = u10();
        const surfaceV = v10();
        values = weafr.map((mm, i) => {
          if (!Number.isFinite(mm)) return Number.NaN;
          if (mm <= 0.02) return 0;
          const t = temp[i]!;
          const humidity = rh[i]!;
          const spd = Math.hypot(surfaceU[i]!, surfaceV[i]!);
          if (![t, humidity, spd].every(Number.isFinite)) return mm * 0.72;
          const tw = computeWetBulbPoint(t, humidity);
          const coldFactor = tw <= -3 ? 0.92 : tw <= -0.5 ? 0.78 : tw <= 0.5 ? 0.45 : 0.15;
          const windFactor = Math.min(1.25, 0.78 + spd / 95);
          return Number((mm * coldFactor * windFactor).toFixed(2));
        });
        title = `Freezing Rain [FRAM Radial Ice] (${windowBadge})`;
        description = accumWindowNote
          ? `FRAM accretion derived from ${accumWindowNote} + 2m wet-bulb & 10m wind.`
          : 'FRAM radial ice accretion derived from HRDPS WEAFR_Sfc + 2m wet-bulb & 10m wind.';
      }
      unit = 'mm';
      minVal = 0;
      maxVal = 25;
      colorScale = 'ice';
      break;
    }
    case 'icePelletsAccum': {
      values = get('WEAPE', 'surface');
      title = `Ice Pellets / Sleet Accumulation (${windowBadge})`;
      description = accumWindowNote || 'Raw HRDPS WEAPE_Sfc sleet water-equivalent accumulation.';
      unit = 'mm';
      minVal = 0;
      maxVal = 25;
      colorScale = 'ice';
      break;
    }
    case 'snowSweAccum': {
      values = get('WEASN', 'surface');
      title = `Snow Water Equivalent [WEASN] (${windowBadge})`;
      description = accumWindowNote || 'Raw HRDPS WEASN_Sfc solid snow liquid equivalent.';
      unit = 'mm';
      minVal = 0;
      maxVal = 40;
      colorScale = 'snow';
      break;
    }
    case 'snowDensity': {
      if (subMode === 'sdwe') {
        values = get('SDWE', 'surface');
        title = 'Snowpack Water Equivalent (SDWE)';
        description = 'Raw HRDPS SDWE_Sfc ground snow water equivalent (mm).';
        unit = 'mm';
        minVal = 0;
        maxVal = 150;
      } else {
        values = get('SDEN', 'surface');
        title = 'Snowpack Bulk Density (SDEN)';
        description = 'Raw HRDPS SDEN_Sfc snow density (kg/m³).';
        unit = 'kg/m³';
        minVal = 50;
        maxVal = 450;
      }
      colorScale = 'snow';
      break;
    }
    case 'snow1h': {
      isDerived = true;
      const weasn = get('WEASN', 'surface');
      values = weasn.map((mm) => (Number.isFinite(mm) ? mm * 1.0 : Number.NaN)); // 1 mm SWE * 10:1 -> cm (*1.0)
      title = `Snowfall Rate [10:1] (${windowBadge})`;
      description = accumWindowNote || '10:1 snowfall accumulation from HRDPS WEASN_Sfc.';
      unit = 'cm';
      minVal = 0;
      maxVal = subMode === '1h' ? 8 : 25;
      colorScale = 'snow';
      contourValues = get('PRMSL', 'surface').map((v) => v / 100);
      contourLabel = 'MSLP';
      contourUnit = 'hPa';
      contourStep = 4;
      highlightContour = 1000;
      highlightContourLabel = '1000';
      break;
    }
    case 'snowTotals': {
      isDerived = true;
      const weasn = get('WEASN', 'surface');
      values = weasn.map((mm) => (Number.isFinite(mm) ? mm * 1.0 : Number.NaN)); // 10:1 -> 1 mm = 1 cm
      title = `Snowfall Total [10:1] (${windowBadge})`;
      description = accumWindowNote || '10:1 snowfall derived from raw HRDPS WEASN_Sfc.';
      unit = 'cm';
      minVal = 0;
      maxVal = 60;
      colorScale = 'snow';
      break;
    }
    case 'kucheraSlr': {
      isDerived = true;
      const weasn = get('WEASN', 'surface');
      const temp = temp2m();
      const t925 = celsius(get('TMP', '925 mb'));
      const t850 = celsius(get('TMP', '850 mb'));
      const t700 = celsius(get('TMP', '700 mb'));
      const surfaceU = u10();
      const surfaceV = v10();
      values = weasn.map((mm, i) => {
        if (!Number.isFinite(mm)) return Number.NaN;
        const profile = [temp[i]!, t925[i]!, t850[i]!, t700[i]!];
        if (!profile.every(Number.isFinite)) return Number((mm * 1.0).toFixed(1));
        const maxProfile = Math.max(...profile);
        let slr = maxProfile > 2 ? 4 : maxProfile > 0 ? 7 : maxProfile > -4 ? 10 :
          maxProfile > -9 ? 13 : maxProfile > -14 ? 17 : 20;
        const wind = Math.hypot(surfaceU[i]!, surfaceV[i]!);
        if (wind >= 45) slr = Math.max(6, slr - 3);
        else if (wind >= 30) slr = Math.max(7, slr - 1.5);
        return Number(((mm * slr) / 10).toFixed(1));
      });
      title = `Snowfall [Kuchera SLR] (${windowBadge})`;
      description = accumWindowNote
        ? `Kuchera snowfall derived from ${accumWindowNote} and HRDPS vertical max-T profile.`
        : 'Kuchera snowfall derived from HRDPS WEASN_Sfc and vertical max-T profile.';
      unit = 'cm';
      minVal = 0;
      maxVal = 70;
      colorScale = 'snow';
      break;
    }
    case 'snowDepth': {
      const rawSnod = get('SNOD', 'surface').map((value) => (Number.isFinite(value) ? value * 100 : Number.NaN));
      values = rawSnod;
      if (subMode === 'positiveChange') {
        isDerived = true;
        title = 'Snowfall Total [Positive Depth Change]';
        description = accumWindowNote || 'Positive snow depth accumulation from SNOD_Sfc.';
        unit = 'cm';
        minVal = 0;
        maxVal = 50;
      } else if (/^change(\d+)h$/i.test(subMode)) {
        isDerived = true;
        title = `Snow Depth Change (${subMode.replace('change', '')})`;
        description = accumWindowNote || 'Snow depth delta from SNOD_Sfc.';
        unit = 'cm';
        minVal = -15;
        maxVal = 30;
      } else {
        title = 'Positive Snow Depth on Ground';
        description = 'Raw HRDPS SNOD_Sfc snow depth on ground (cm).';
        unit = 'cm';
        minVal = 0;
        maxVal = 60;
      }
      colorScale = 'snow';
      break;
    }
    case 'ptypeComposite': {
      if (subMode === 'probSn' || subMode === 'probFzra' || subMode === 'probPl') {
        const varMap = { probSn: 'PROBSN', probFzra: 'PROBFZRA', probPl: 'PROBPL' } as const;
        const labelMap = {
          probSn: 'WEonG Snow Probability (%)',
          probFzra: 'WEonG Freezing Rain Probability (%)',
          probPl: 'WEonG Ice Pellets Probability (%)',
        } as const;
        const vName = varMap[subMode];
        values = get(vName, 'surface');
        title = labelMap[subMode];
        description = `Raw MSC_HRDPS-WEonG_${vName}_Sfc probability field.`;
        unit = '%';
        minVal = 0;
        maxVal = 100;
        colorScale = subMode === 'probSn' ? 'snow' : 'ice';
      } else if (subMode === 'weong') {
        values = get('DMNTPCPNTYPE', 'surface');
        title = 'Dominant Precipitation Type (WEonG)';
        description = 'Raw MSC_HRDPS-WEonG_DMNTPCPNTYPE_Sfc categorical precipitation type.';
        unit = 'cat';
        minVal = 0;
        maxVal = 8;
        colorScale = 'ptype';
      } else {
        values = get('PTYPE', 'surface');
        title = 'Precipitation Type Mask (HRDPS PTYPE)';
        description = 'HRDPS precipitation type with hourly precipitation intensity shading and MSLP isobars.';
        unit = 'cat';
        minVal = 0;
        maxVal = 8;
        colorScale = 'ptype';
        const getOptionalRateGrid = (variable: string) =>
          has(variable, 'surface') ? get(variable, 'surface') : new Array<number>(N_PTS).fill(Number.NaN);
        const rain = getOptionalRateGrid('WEARN');
        const freezingRain = getOptionalRateGrid('WEAFR');
        const icePellets = getOptionalRateGrid('WEAPE');
        const snow = getOptionalRateGrid('WEASN');
        ptypeIntensityWindowUsed = true;
        const selectedRates = values.map((value, index) => {
          if (!Number.isFinite(value) || value < 0) return Number.NaN;
          const category = ptypeCategoryIndex(value);
          const rate =
            category === 1
              ? rain[index]
              : category === 2
                ? freezingRain[index]
                : category === 3
                  ? icePellets[index]
                  : category === 4
                    ? snow[index]
                    : 0;
          return Number.isFinite(rate) && rate! >= 0 ? rate! : Number.NaN;
        });
        let ptypeFiniteCount = 0;
        let ptypeNonzeroCount = 0;
        let ptypeMin = Number.POSITIVE_INFINITY;
        let ptypeMax = Number.NEGATIVE_INFINITY;
        let precipCellCount = 0;
        let rateFiniteCount = 0;
        let rateNonzeroCount = 0;
        let rateVisibleCount = 0;
        let rateMin = Number.POSITIVE_INFINITY;
        let rateMax = Number.NEGATIVE_INFINITY;
        for (let index = 0; index < values.length; index += 1) {
          const value = values[index]!;
          if (!Number.isFinite(value) || value < 0) continue;
          ptypeFiniteCount += 1;
          ptypeMin = Math.min(ptypeMin, value);
          ptypeMax = Math.max(ptypeMax, value);
          const category = ptypeCategoryIndex(value);
          if (category === 0) continue;
          ptypeNonzeroCount += 1;
          precipCellCount += 1;
          const rate = selectedRates[index]!;
          if (!Number.isFinite(rate)) continue;
          rateFiniteCount += 1;
          rateMin = Math.min(rateMin, rate);
          rateMax = Math.max(rateMax, rate);
          if (rate > 0) rateNonzeroCount += 1;
          if (rate >= PTYPE_INTENSITY_MIN_MM_H) rateVisibleCount += 1;
        }
        const hasUsableIntensity =
          precipCellCount > 0 && rateFiniteCount > 0 && rateVisibleCount > 0;
        const intensityUnavailable =
          precipCellCount > 0 && !hasUsableIntensity;
        intensityValues = hasUsableIntensity ? selectedRates : undefined;
        if (intensityUnavailable) {
          description = 'HRDPS precipitation type; no valid 1h rate above 0.05 mm/h, so the mask is transparent.';
        }
        if (process.env.NODE_ENV !== 'production' && priority === 'high') {
          const formatRange = (min: number, max: number, count: number) =>
            count > 0 ? `${min.toFixed(3)}..${max.toFixed(3)}` : 'none';
          console.info(
            `[ptype-intensity] ${model} F${String(hour).padStart(3, '0')} ` +
            `${cropRegion ? 'region' : 'grid'} ` +
            `PTYPE min=${formatRange(ptypeMin, ptypeMax, ptypeFiniteCount)} ` +
            `nonzero=${ptypeNonzeroCount}/${ptypeFiniteCount}; ` +
            `1h-rate(mm/h) min=${formatRange(rateMin, rateMax, rateFiniteCount)} ` +
            `nonzero=${rateNonzeroCount}/${rateFiniteCount}; ` +
            `visible=${rateVisibleCount}; ` +
            `precipCells=${precipCellCount} ` +
            `missingFields=${Array.from(missingPtypeRateFields).join(',') || 'none'} ` +
            `mask=${intensityUnavailable ? 'transparent' : 'rate-shaded'}`,
          );
        }
        const legendColor = (category: number) =>
          `#${ptypeIntensityColor(category, 1)
            .slice(0, 3)
            .map((channel) => channel.toString(16).padStart(2, '0'))
            .join('')}`;
        const categoryLegendColor = (category: number) =>
          `#${PTYPE_CATEGORY_COLORS[category]!
            .map((channel) => channel.toString(16).padStart(2, '0'))
            .join('')}`;
        legendStops = [
          { value: 'Dry', color: '#0f172a', pct: 0 },
          {
            value: 'Rain',
            ...(hasUsableIntensity ? { subLabel: 'converted dBZ' } : {}),
            color: hasUsableIntensity ? legendColor(1) : categoryLegendColor(1),
            pct: 25,
          },
          {
            value: 'FZRA',
            ...(hasUsableIntensity ? { subLabel: 'converted dBZ' } : {}),
            color: hasUsableIntensity ? legendColor(2) : categoryLegendColor(2),
            pct: 50,
          },
          {
            value: 'Sleet',
            ...(hasUsableIntensity ? { subLabel: 'converted dBZ' } : {}),
            color: hasUsableIntensity ? legendColor(3) : categoryLegendColor(3),
            pct: 75,
          },
          {
            value: 'Snow',
            ...(hasUsableIntensity ? { subLabel: 'converted dBZ' } : {}),
            color: hasUsableIntensity ? legendColor(4) : categoryLegendColor(4),
            pct: 100,
          },
        ];
        auxContourValues = temp2m();
        auxHighlightValue = 0;
        auxHighlightLabel = '0°C';
      }
      contourValues = get('PRMSL', 'surface').map((v) => v / 100);
      contourLabel = 'MSLP';
      contourUnit = 'hPa';
      contourStep = 4;
      highlightContour = 1000;
      highlightContourLabel = '1000';
      break;
    }
    case 'sfcZeroIsotherm': {
      values = temp2m();
      title = 'Surface 0°C Isotherm & 2m Temperature';
      description = 'Raw HRDPS TMP_AGL-2m with highlighted 0°C freezing transition and MSLP isobars.';
      unit = '°C';
      minVal = -22;
      maxVal = 18;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 2;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      auxContourValues = get('PRMSL', 'surface').map((v) => v / 100);
      auxHighlightValue = 1000;
      auxHighlightLabel = '1000';
      break;
    }
    case 'warmNoseFzl': {
      values = get('HGTSNLVL', 'surface');
      title = 'Snow Level / Freezing Altitude (WEonG HGTSNLVL)';
      description = 'Raw MSC_HRDPS-WEonG_HGTSNLVL_Sfc snow-level altitude with 850 mb 0°C contour.';
      unit = 'm';
      minVal = 0;
      maxVal = 3500;
      colorScale = 'fzl';
      contourValues = celsius(get('TMP', '850 mb'));
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '850 0°C';
      break;
    }
    case 'visBlowingSnow': {
      values = get('VISIFG', 'surface').map((m) => (Number.isFinite(m) ? Math.min(25, m / 1000) : Number.NaN));
      title = 'Surface Visibility (WEonG VISIFG)';
      description = 'Raw MSC_HRDPS-WEonG_VISIFG_Sfc visibility (km) with 10m gust 50 km/h contour.';
      unit = 'km';
      minVal = 0;
      maxVal = 20;
      colorScale = 'visibility';
      contourValues = windKmh(get('GUST', windLevel));
      contourLevels = [40, 50, 65, 80];
      highlightContour = 50;
      highlightContourLabel = '50 km/h';
      break;
    }
    case 'blsnProb': {
      if (subMode === 'severity') {
        values = get('BLSN', 'surface');
        title = 'Blowing Snow Severity Index (WEonG BLSN)';
        description = 'Raw MSC_HRDPS-WEonG_BLSN_Sfc blowing snow indicator.';
        unit = 'idx';
        minVal = 0;
        maxVal = 4;
      } else {
        values = get('PROBBLSN', 'surface');
        title = 'Blowing Snow Probability (WEonG PROBBLSN)';
        description = 'Raw MSC_HRDPS-WEonG_PROBBLSN_Sfc blowing snow probability (%).';
        unit = '%';
        minVal = 0;
        maxVal = 100;
      }
      colorScale = 'visibility';
      break;
    }
    case 'snowSquallProb': {
      values = get('PROBSNSQ', 'surface');
      title = 'Snow Squall Probability (WEonG PROBSNSQ)';
      description = 'Raw MSC_HRDPS-WEonG_PROBSNSQ_Sfc snow squall probability (%) with 10m wind barbs.';
      unit = '%';
      minVal = 0;
      maxVal = 100;
      colorScale = 'snow';
      windU = u10();
      windV = v10();
      windLevelLabel = '10m Wind';
      break;
    }
    case 'pblHeight': {
      values = get('HPBL', 'surface');
      title = 'Planetary Boundary Layer (PBL) Height';
      description = 'Raw MSC_HRDPS_HPBL_Sfc boundary layer mixing depth (m AGL).';
      unit = 'm';
      minVal = 50;
      maxVal = 2500;
      colorScale = 'fzl';
      break;
    }
    case 'cloudCover': {
      values = get('TCDC', gribModel === 'hrdps' ? 'surface' : 'entire atmosphere (considered as a single layer)');
      title = 'Total Cloud Cover (TCDC)';
      unit = '%';
      minVal = 0;
      maxVal = 100;
      colorScale = 'cloud';
      break;
    }
    case 'radiationFlux': {
      if (subMode === 'dlwrf') {
        values = get('DLWRF', 'surface');
        title = 'Downward Longwave Radiation (DLWRF)';
        minVal = 120;
        maxVal = 420;
      } else if (subMode === 'olr') {
        values = get('ULWRF', 'NTAT');
        title = 'TOA Outgoing Longwave Radiation (OLR)';
        minVal = 120;
        maxVal = 310;
      } else if (subMode === 'shtfl') {
        values = get('SHTFL', 'surface');
        title = 'Surface Sensible Heat Flux (SHTFL)';
        minVal = -150;
        maxVal = 350;
      } else if (subMode === 'lhtfl') {
        values = get('LHTFL', 'surface');
        title = 'Surface Latent Heat Flux (LHTFL)';
        minVal = -50;
        maxVal = 350;
      } else {
        values = get('DSWRF', 'surface');
        title = 'Downward Shortwave Solar Flux (DSWRF)';
        minVal = 0;
        maxVal = 900;
      }
      description = 'Raw HRDPS radiative or surface heat flux (W/m²).';
      unit = 'W/m²';
      colorScale = 'thermal';
      break;
    }
    case 'soilMoisture': {
      if (subMode === '0-1cm') {
        values = get('SOILW', 'DBS-0-1cm');
        title = 'Top 0–1 cm Soil Moisture (SOILW)';
        unit = 'm³/m³';
        minVal = 0;
        maxVal = 0.55;
      } else if (subMode === 'index') {
        values = get('SOILVIC', 'surface');
        title = 'Surface Volumetric Soil Index (SOILVIC)';
        unit = 'idx';
        minVal = 0;
        maxVal = 1;
      } else {
        values = get('SOILW', 'DBS-0-10cm');
        title = '0–10 cm Subsurface Soil Moisture (SOILW)';
        unit = 'm³/m³';
        minVal = 0;
        maxVal = 0.55;
      }
      description = 'Raw HRDPS subsurface soil moisture field.';
      colorScale = 'moisture';
      break;
    }
    case 'absVortMulti': {
      values = get('ABSV', pressureLevel).map((v) => (Number.isFinite(v) ? v * 1e5 : Number.NaN));
      title = `${pressure} mb Absolute Vorticity & Heights`;
      description = `Raw HRDPS ABSV_ISBL_${pressure.padStart(4, '0')} (10⁻⁵ s⁻¹) with geopotential heights.`;
      unit = '10⁻⁵ s⁻¹';
      minVal = -4;
      maxVal = 32;
      colorScale = 'vorticity';
      contourValues = heightDam(pressure);
      contourLabel = `${pressure} mb Height`;
      contourUnit = 'dam';
      contourStep = Number(pressure) <= 550 ? 6 : 3;
      break;
    }
    case 'omegaMulti': {
      values = get('VVEL', pressureLevel).map((v) => (Number.isFinite(v) ? v * 10 : Number.NaN));
      title = `${pressure} mb Vertical Velocity (Omega)`;
      description = `Raw HRDPS VVEL_ISBL_${pressure.padStart(4, '0')} (μb/s; negative = ascent).`;
      unit = 'μb/s';
      minVal = -25;
      maxVal = 25;
      colorScale = 'omega';
      contourValues = heightDam(pressure);
      contourLabel = `${pressure} mb Height`;
      contourUnit = 'dam';
      contourStep = Number(pressure) <= 550 ? 6 : 3;
      break;
    }
    case 'criticalThickness': {
      const nativeMap: Record<string, string> = {
        '1000_500': 'ISBY-1000-500',
        '1000_850': 'ISBY-1000-850',
        '850_700': 'ISBY-850-700',
      };
      if (nativeMap[level]) {
        values = get('HGT', nativeMap[level]!).map((m) => (Number.isFinite(m) ? m / 10 : Number.NaN));
      } else {
        isDerived = true;
        const [bot, top] = level.split('_');
        const hBot = get('HGT', `${bot} mb`);
        const hTop = get('HGT', `${top} mb`);
        values = hTop.map((ht, i) => (Number.isFinite(ht) && Number.isFinite(hBot[i]) ? (ht - hBot[i]!) / 10 : Number.NaN));
      }
      const [botLabel, topLabel] = level.split('_');
      title = `${botLabel}–${topLabel} mb Critical Thickness`;
      description = nativeMap[level]
        ? `Raw HRDPS HGT_${nativeMap[level]} thickness (dam).`
        : `Derived hypsometric thickness from HRDPS HGT_${botLabel} and HGT_${topLabel}.`;
      unit = 'dam';
      if (level === '1000_500') {
        minVal = 498;
        maxVal = 576;
        contourStep = 6;
        highlightContour = 540;
        highlightContourLabel = '540 dam';
      } else if (level === '1000_850') {
        minVal = 120;
        maxVal = 142;
        contourStep = 2;
        highlightContour = 130;
        highlightContourLabel = '130 dam';
      } else {
        minVal = 144;
        maxVal = 164;
        contourStep = 2;
        highlightContour = 154;
        highlightContourLabel = '154 dam';
      }
      contourValues = values;
      colorScale = 'thermalUpper';
      break;
    }
    case 'capeLapse': {
      values = get('CAPE', 'surface');
      title = 'Surface-Based CAPE (HRDPS CAPE_Sfc)';
      description = 'Raw HRDPS CAPE_Sfc convective available potential energy (J/kg).';
      unit = 'J/kg';
      minVal = 0;
      maxVal = 3000;
      colorScale = 'spcCape';
      break;
    }
    case 'srhHelicity': {
      values = get('HLCY', 'surface');
      title = '0–3 km Storm-Relative Helicity (HRDPS HLCY_Sfc)';
      description = 'Raw HRDPS HLCY_Sfc storm-relative helicity (m²/s²).';
      unit = 'm²/s²';
      minVal = 0;
      maxVal = 500;
      colorScale = 'spcHelicity';
      break;
    }
    case 'tempChange2m': {
      isDerived = true;
      const win = parseWinHours(subMode, 6);
      const tNow = temp2m();
      if (hour >= 1) {
        const pastHr = Math.max(0, hour - win.hours);
        const span = Math.max(1, hour - pastHr);
        const tPast = celsius(await sampleOtherHourField('TMP', surfaceLevel, pastHr));
        const scale = win.hours / span;
        values = tNow.map((t, i) =>
          Number.isFinite(t) && Number.isFinite(tPast[i]) ? Number((((t - tPast[i]!) * scale)).toFixed(1)) : Number.NaN,
        );
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `TMP_AGL-2m(F${String(hour).padStart(2, '0')}) - TMP_AGL-2m(F${String(pastHr).padStart(2, '0')})`;
      } else {
        const fwdHr = Math.min(48, win.hours);
        const tFwd = celsius(await sampleOtherHourField('TMP', surfaceLevel, fwdHr));
        const scale = win.hours / Math.max(1, fwdHr);
        values = tNow.map((t, i) =>
          Number.isFinite(t) && Number.isFinite(tFwd[i]) ? Number(((tFwd[i]! - t) * scale).toFixed(1)) : Number.NaN,
        );
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `TMP_AGL-2m(F${String(fwdHr).padStart(2, '0')}) - TMP_AGL-2m(F00)`;
      }
      title = `${win.label} 2m Temperature Change`;
      description = `${win.label} surface 2m air temperature rise (red) or Arctic cold-front plunge (blue) in °C.`;
      unit = '°C';
      minVal = -15;
      maxVal = 15;
      colorScale = 'divergence';
      contourValues = values;
      contourLevels = [-10, -5, -2, 2, 5, 10];
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'tempMax2m':
    case 'tempMin2m': {
      isDerived = true;
      const isMax = productId === 'tempMax2m';
      const win = parseWinHours(subMode, 12);
      const tNow = temp2m();
      const startHr = Math.max(0, hour - win.hours);
      const span = hour - startHr;
      const step = span <= 6 ? 1 : 3;
      const sampleHrs: number[] = [];
      for (let h = startHr; h < hour; h += step) sampleHrs.push(h);
      const extrema = tNow.slice();
      for (const h of sampleHrs) {
        const tH = celsius(await sampleOtherHourField('TMP', surfaceLevel, h));
        for (let i = 0; i < N_PTS; i++) {
          const val = tH[i];
          if (!Number.isFinite(val)) continue;
          if (!Number.isFinite(extrema[i])) {
            extrema[i] = val!;
          } else {
            extrema[i] = isMax ? Math.max(extrema[i]!, val!) : Math.min(extrema[i]!, val!);
          }
        }
      }
      values = extrema.map((v) => (Number.isFinite(v) ? Number(v.toFixed(1)) : Number.NaN));
      accumRuleUsed = 'cumulative_delta';
      accumWindowNote = `${isMax ? 'MAX' : 'MIN'} TMP_AGL-2m across F${String(startHr).padStart(2, '0')}–F${String(hour).padStart(2, '0')}`;
      title = `${win.label} 2m ${isMax ? 'Maximum' : 'Minimum'} Temperature`;
      description = `${win.label} window ${isMax ? 'peak' : 'minimum'} 2m temperature ending F${String(hour).padStart(2, '0')} (°C).`;
      unit = '°C';
      minVal = -28;
      maxVal = 24;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'lowest30Temp': {
      isDerived = true;
      const t2m = temp2m();
      const t970 = celsius(get('TMP', '970 mb'));
      values = t2m.map((t, i) =>
        Number.isFinite(t) && Number.isFinite(t970[i])
          ? Number((0.5 * (t + t970[i]!)).toFixed(1))
          : Number.NaN,
      );
      title = 'Lowest 30 mb Mean Temperature';
      description = 'Boundary-layer mean temperature across surface (2m) and 970 mb (°C).';
      unit = '°C';
      minVal = -25;
      maxVal = 20;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'lowest30Wind': {
      isDerived = true;
      const uS = u10();
      const vS = v10();
      const u970 = windKmh(get('UGRD', '970 mb'));
      const v970 = windKmh(get('VGRD', '970 mb'));
      const uMean = uS.map((u, i) => (Number.isFinite(u) && Number.isFinite(u970[i]) ? 0.5 * (u + u970[i]!) : Number.NaN));
      const vMean = vS.map((v, i) => (Number.isFinite(v) && Number.isFinite(v970[i]) ? 0.5 * (v + v970[i]!) : Number.NaN));
      values = uMean.map((u, i) =>
        Number.isFinite(u) && Number.isFinite(vMean[i]) ? Math.round(Math.hypot(u, vMean[i]!)) : Number.NaN,
      );
      title = 'Lowest 30 mb Mean Wind';
      description = 'Boundary-layer mean wind speed and vectors across 10m AGL and 970 mb (km/h).';
      unit = 'km/h';
      minVal = 0;
      maxVal = 95;
      colorScale = 'wind';
      contourValues = get('PRMSL', 'surface').map((p) => (Number.isFinite(p) ? p / 100 : Number.NaN));
      contourStep = 4;
      highlightContour = 1000;
      highlightContourLabel = '1000';
      windU = uMean;
      windV = vMean;
      windLevelLabel = '0–30 mb Mean';
      break;
    }
    case 'lowest30Thermo': {
      isDerived = true;
      const isRh = subMode === 'rh';
      if (isRh) {
        const rh2 = get('RH', surfaceLevel);
        const rh970 = get('RH', '970 mb');
        values = rh2.map((r, i) =>
          Number.isFinite(r) && Number.isFinite(rh970[i]) ? Math.round(0.5 * (r + rh970[i]!)) : Number.NaN,
        );
        title = 'Lowest 30 mb Mean Relative Humidity';
        description = 'Boundary-layer mean RH across 2m AGL and 970 mb (%).';
        unit = '%';
        minVal = 20;
        maxVal = 100;
        colorScale = 'moisture';
        contourValues = values;
        contourLevels = [60, 80, 90];
      } else {
        const td2 = dewpoint2m();
        const t970 = celsius(get('TMP', '970 mb'));
        const depr970 = get('DEPR', '970 mb');
        values = td2.map((td, i) => {
          const td970 = Number.isFinite(t970[i]) && Number.isFinite(depr970[i]) ? t970[i]! - depr970[i]! : Number.NaN;
          return Number.isFinite(td) && Number.isFinite(td970) ? Number((0.5 * (td + td970)).toFixed(1)) : Number.NaN;
        });
        title = 'Lowest 30 mb Mean Dewpoint';
        description = 'Boundary-layer mean dewpoint across 2m AGL and 970 mb (°C).';
        unit = '°C';
        minVal = -25;
        maxVal = 20;
        colorScale = 'thermal';
        contourValues = values;
        contourStep = 4;
        highlightContour = 0;
        highlightContourLabel = '0°C';
      }
      break;
    }
    case 'spcFlightCat': {
      isDerived = true;
      const visKm = get('VISIFG', 'surface').map((v) => (Number.isFinite(v) ? v / 1000 : Number.NaN));
      const t2m = temp2m();
      const td2m = dewpoint2m();
      const uS = u10();
      const vS = v10();
      values = visKm.map((vis, i) => {
        if (!Number.isFinite(vis)) return Number.NaN;
        const spread = Number.isFinite(t2m[i]) && Number.isFinite(td2m[i]) ? Math.max(0, t2m[i]! - td2m[i]!) : 10;
        const lclFt = spread * 400; // ~125 m/C -> ~400 ft/C
        if (vis < 1.6 || lclFt < 500) return 3; // LIFR
        if (vis < 4.8 || lclFt < 1000) return 2; // IFR
        if (vis < 8.0 || lclFt < 3000) return 1; // MVFR
        return 0; // VFR
      });
      title = 'Aviation Flight Category & Visibility (VFR/MVFR/IFR/LIFR)';
      description = 'Derived flight category (0=VFR, 1=MVFR, 2=IFR, 3=LIFR) from WEonG VISIFG & 2m LCL ceiling.';
      unit = 'Cat';
      minVal = 0;
      maxVal = 3;
      colorScale = 'cape';
      legendStops = [
        { value: 'VFR', color: '#10b981' },
        { value: 'MVFR', color: '#38bdf8' },
        { value: 'IFR', color: '#f59e0b' },
        { value: 'LIFR', color: '#e11d48' },
      ];
      windU = uS;
      windV = vS;
      windLevelLabel = '10 m';
      break;
    }
    case 'bulkRichardson': {
      isDerived = true;
      const topP = level === 'agl_1km' ? '850' : '925';
      const labelDepth = level === 'agl_1km' ? '0–1 km' : '0–500 m';
      const t2m = temp2m();
      const tTop = celsius(get('TMP', `${topP} mb`));
      const zSfc = get('HGT', 'surface');
      const zTop = get('HGT', `${topP} mb`);
      const uS = u10();
      const vS = v10();
      const uTop = windKmh(get('UGRD', `${topP} mb`));
      const vTop = windKmh(get('VGRD', `${topP} mb`));
      values = smoothFinite(
        t2m.map((t0, i) => {
          if (![t0, tTop[i], zSfc[i], zTop[i], uS[i], vS[i], uTop[i], vTop[i]].every(Number.isFinite)) {
            return Number.NaN;
          }
          const th0 = t0 + 273.15;
          const thTop = (tTop[i]! + 273.15) * Math.pow(1000 / Number(topP), 0.286);
          const dz = Math.max(120, zTop[i]! - zSfc[i]!);
          const dU = (uTop[i]! - uS[i]!) / 3.6;
          const dV = (vTop[i]! - vS[i]!) / 3.6;
          const dSpd2 = Math.max(2, dU * dU + dV * dV);
          const ri = ((9.80665 / Math.max(220, th0)) * (thTop - th0) * dz) / dSpd2;
          return Number(Math.max(-2, Math.min(8, ri)).toFixed(2));
        }),
        1,
      );
      title = `${labelDepth} Boundary-Layer Bulk Richardson Number`;
      description = `Stability vs wind shear ratio across ${labelDepth} (<0.25 = strong turbulent gust mixing).`;
      unit = 'Ri';
      minVal = -0.5;
      maxVal = 3.0;
      colorScale = 'thermal';
      contourValues = values;
      contourLevels = [0.25, 1.0, 2.0];
      highlightContour = 0.25;
      highlightContourLabel = 'Ri 0.25';
      windU = uTop;
      windV = vTop;
      windLevelLabel = `${topP} mb`;
      break;
    }
    case 'mslpChange': {
      isDerived = true;
      const win = parseWinHours(subMode, 3);
      const pNow = get('PRMSL', 'surface').map((v) => (Number.isFinite(v) ? v / 100 : Number.NaN));
      if (hour >= 1) {
        const pastHr = Math.max(0, hour - win.hours);
        const span = Math.max(1, hour - pastHr);
        const pPast = (await sampleOtherHourField('PRMSL', 'surface', pastHr)).map((v) =>
          Number.isFinite(v) ? v / 100 : Number.NaN,
        );
        const scale = win.hours / span;
        values = pNow.map((p, i) =>
          Number.isFinite(p) && Number.isFinite(pPast[i]) ? Number(((p - pPast[i]!) * scale).toFixed(1)) : Number.NaN,
        );
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `PRMSL(F${String(hour).padStart(2, '0')}) - PRMSL(F${String(pastHr).padStart(2, '0')})`;
      } else {
        const fwdHr = Math.min(48, win.hours);
        const pFwd = (await sampleOtherHourField('PRMSL', 'surface', fwdHr)).map((v) =>
          Number.isFinite(v) ? v / 100 : Number.NaN,
        );
        const scale = win.hours / Math.max(1, fwdHr);
        values = pNow.map((p, i) =>
          Number.isFinite(p) && Number.isFinite(pFwd[i]) ? Number(((pFwd[i]! - p) * scale).toFixed(1)) : Number.NaN,
        );
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `PRMSL(F${String(fwdHr).padStart(2, '0')}) - PRMSL(F00)`;
      }
      title = `${win.label} MSLP Pressure Change (Isallobars)`;
      description = `${win.label} surface pressure falls (blue = deepening cyclone) and rises (red = cold high building).`;
      unit = 'hPa';
      minVal = -14;
      maxVal = 14;
      colorScale = 'divergence';
      contourValues = pNow;
      contourLabel = 'MSLP';
      contourUnit = 'hPa';
      contourStep = 4;
      highlightContour = 1000;
      highlightContourLabel = '1000';
      break;
    }
    case 'mslpRunMin': {
      isDerived = true;
      const pNow = get('PRMSL', 'surface').map((v) => (Number.isFinite(v) ? v / 100 : Number.NaN));
      const pMin = pNow.slice();
      const step = hour <= 12 ? 1 : hour <= 24 ? 2 : 3;
      for (let h = 0; h < hour; h += step) {
        const pH = (await sampleOtherHourField('PRMSL', 'surface', h)).map((v) =>
          Number.isFinite(v) ? v / 100 : Number.NaN,
        );
        for (let i = 0; i < N_PTS; i++) {
          if (Number.isFinite(pH[i]) && (!Number.isFinite(pMin[i]) || pH[i]! < pMin[i]!)) {
            pMin[i] = pH[i]!;
          }
        }
      }
      values = pMin.map((v) => (Number.isFinite(v) ? Number(v.toFixed(1)) : Number.NaN));
      accumRuleUsed = 'cumulative_delta';
      accumWindowNote = `MIN PRMSL_Sfc across F00–F${String(hour).padStart(2, '0')}`;
      title = `Run Minimum MSLP Track (F00–F${String(hour).padStart(2, '0')})`;
      description = 'Minimum MSLP achieved through active forecast hour tracing cyclone core swaths (hPa).';
      unit = 'hPa';
      minVal = 965;
      maxVal = 1025;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 4;
      highlightContour = 1000;
      highlightContourLabel = '1000';
      break;
    }
    case 'heightChange500': {
      isDerived = true;
      const win = parseWinHours(subMode, 12);
      const hNow = heightDam(pressure);
      if (hour >= 1) {
        const pastHr = Math.max(0, hour - win.hours);
        const span = Math.max(1, hour - pastHr);
        const hPast = (await sampleOtherHourField('HGT', pressureLevel, pastHr)).map((v) =>
          Number.isFinite(v) ? v / 10 : Number.NaN,
        );
        const scale = win.hours / span;
        values = hNow.map((h, i) =>
          Number.isFinite(h) && Number.isFinite(hPast[i]) ? Number(((h - hPast[i]!) * scale).toFixed(1)) : Number.NaN,
        );
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `HGT_${pressure}(F${String(hour).padStart(2, '0')}) - HGT_${pressure}(F${String(pastHr).padStart(2, '0')})`;
      } else {
        const fwdHr = Math.min(48, win.hours);
        const hFwd = (await sampleOtherHourField('HGT', pressureLevel, fwdHr)).map((v) =>
          Number.isFinite(v) ? v / 10 : Number.NaN,
        );
        const scale = win.hours / Math.max(1, fwdHr);
        values = hNow.map((h, i) =>
          Number.isFinite(h) && Number.isFinite(hFwd[i]) ? Number(((hFwd[i]! - h) * scale).toFixed(1)) : Number.NaN,
        );
        accumRuleUsed = 'cumulative_delta';
        accumWindowNote = `HGT_${pressure}(F${String(fwdHr).padStart(2, '0')}) - HGT_${pressure}(F00)`;
      }
      title = `${win.label} ${pressure} mb Height Change (ΔH)`;
      description = `${win.label} ${pressure} mb geopotential height falls (blue) and rises (red) in decameters.`;
      unit = 'dam';
      minVal = -18;
      maxVal = 18;
      colorScale = 'divergence';
      contourValues = hNow;
      contourLabel = `${pressure} mb Height`;
      contourUnit = 'dam';
      contourStep = Number(pressure) <= 550 ? 6 : 3;
      break;
    }
    case 'thetaEMulti': {
      isDerived = true;
      const isSurface = level === 'sfc';
      const pNum = isSurface ? 1000 : Number(pressure);
      const t = isSurface ? temp2m() : celsius(get('TMP', pressureLevel));
      const rh = get('RH', isSurface ? surfaceLevel : pressureLevel);
      values = t.map((tv, i) =>
        Number.isFinite(tv) && Number.isFinite(rh[i])
          ? Number((thetaEActual(tv, rh[i]!, pNum) - 273.15).toFixed(1))
          : Number.NaN,
      );
      title = `${isSurface ? '2 m' : `${pressure} mb`} Equivalent Potential Temp (θe)`;
      description = `Equivalent potential temperature θe (°C) derived from HRDPS TMP & RH.`;
      unit = '°C';
      minVal = -15;
      maxVal = 55;
      colorScale = 'thermal';
      contourValues = values;
      contourStep = 6;
      windU = isSurface ? u10() : windKmh(get('UGRD', pressureLevel));
      windV = isSurface ? v10() : windKmh(get('VGRD', pressureLevel));
      windLevelLabel = isSurface ? '10 m' : `${pressure} mb`;
      break;
    }
    case 'thetaEAdv2m': {
      isDerived = true;
      const t = temp2m();
      const rh = get('RH', surfaceLevel);
      const u = u10();
      const v = v10();
      const thE = t.map((tv, i) =>
        Number.isFinite(tv) && Number.isFinite(rh[i]) ? thetaEActual(tv, rh[i]!, 1000) - 273.15 : Number.NaN,
      );
      values = smoothFinite(advectSafe(thE, u, v, 3600), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      title = '2m Theta-E Advection';
      description = 'Surface horizontal advection of θe (°C/hr) derived from HRDPS 2m TMP/RH & 10m wind.';
      unit = '°C/hr';
      minVal = -4;
      maxVal = 4;
      colorScale = 'divergence';
      contourValues = thE;
      contourStep = 6;
      windU = u;
      windV = v;
      windLevelLabel = '10m Wind';
      break;
    }
    case 'sfcTempAdv': {
      isDerived = true;
      const t = temp2m();
      const u = u10();
      const v = v10();
      values = smoothFinite(advectSafe(t, u, v, 3600), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      title = 'Surface 2m Temperature Advection';
      description = 'Near-surface 10m wind thermal advection (-V₁₀·∇T₂m in °C/hr).';
      unit = '°C/hr';
      minVal = -2.5;
      maxVal = 2.5;
      colorScale = 'divergence';
      contourValues = t;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      windU = u;
      windV = v;
      windLevelLabel = '10m Wind';
      break;
    }
    case 'mixingRatioSfc': {
      isDerived = true;
      const is100 = subMode === 'lowest100';
      if (is100) {
        const s1000 = get('SPFH', '1000 mb');
        const s950 = get('SPFH', '950 mb');
        const s925 = get('SPFH', '925 mb');
        const s900 = get('SPFH', '900 mb');
        values = s1000.map((a, i) => {
          const pts = [a, s950[i]!, s925[i]!, s900[i]!];
          if (!pts.every(Number.isFinite)) return Number.NaN;
          return Number((((pts[0]! + pts[1]! + pts[2]! + pts[3]!) / 4) * 1000).toFixed(2));
        });
      } else {
        values = get('SPFH', surfaceLevel).map((q) => (Number.isFinite(q) ? Number((q * 1000).toFixed(2)) : Number.NaN));
      }
      title = is100 ? 'Lowest 100 hPa Mean Mixing Ratio' : 'Surface Water Vapor Mixing Ratio';
      description = is100
        ? 'Mean specific humidity (g/kg) across HRDPS 1000–900 mb.'
        : 'Raw HRDPS SPFH_AGL-2m specific humidity (g/kg).';
      unit = 'g/kg';
      minVal = 0.5;
      maxVal = 16;
      colorScale = 'moisture';
      contourValues = values;
      contourLevels = [3, 6, 9, 12];
      break;
    }
    case 'sfcConvergence': {
      isDerived = true;
      const isMoist = subMode === 'moisture';
      const u = u10();
      const v = v10();
      const spfh = isMoist ? get('SPFH', surfaceLevel) : null;
      const div = smoothFinite(divSafe(u, v), 1);
      values = div.map((d, i) => {
        if (!Number.isFinite(d)) return Number.NaN;
        const cVal = -d * 1e5;
        if (!isMoist || !spfh) return Number(cVal.toFixed(2));
        const q = spfh[i]! * 1000;
        return Number.isFinite(q) ? Number((cVal * Math.max(0.3, q / 5)).toFixed(2)) : Number.NaN;
      });
      title = isMoist ? 'Surface Moisture Convergence' : 'Surface 10m Wind Convergence';
      description = 'Horizontal convergence derived from HRDPS 10m winds (and 2m SPFH).';
      unit = '10⁻⁵ s⁻¹';
      minVal = -5;
      maxVal = 8;
      colorScale = 'moisture';
      windU = u;
      windV = v;
      windLevelLabel = '10m Wind';
      break;
    }
    case 'sfcFgen': {
      isDerived = true;
      const t = temp2m();
      const u = u10();
      const v = v10();
      values = smoothFinite(fgenSafe(t, 1000, u, v), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      title = 'Surface Frontogenesis & Thermal Gradient';
      description = '2m/10m surface kinematic frontogenesis (K / 100km·3hr) from HRDPS fields.';
      unit = 'K/100km·3h';
      minVal = 0;
      maxVal = 6;
      colorScale = 'fgen';
      contourValues = t;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      windU = u;
      windV = v;
      windLevelLabel = '10m Wind';
      break;
    }
    case 'spcSurfaceStream': {
      isDerived = true;
      const u = u10();
      const v = v10();
      if (subMode === 'dew') {
        values = dewpoint2m();
        title = 'Surface Dewpoint (°C) & Wind Streamlines';
        unit = '°C';
        minVal = -25;
        maxVal = 20;
        colorScale = 'thermal';
      } else if (subMode === 'wetbulb') {
        const t = temp2m();
        const rh = get('RH', surfaceLevel);
        values = t.map((tv, i) =>
          Number.isFinite(tv) && Number.isFinite(rh[i]) ? Number(computeWetBulbPoint(tv, rh[i]!).toFixed(1)) : Number.NaN,
        );
        title = 'Surface Wet-Bulb Temp (°C) & Wind Streamlines';
        unit = '°C';
        minVal = -25;
        maxVal = 20;
        colorScale = 'thermal';
      } else if (subMode === 'thetae') {
        const t = temp2m();
        const rh = get('RH', surfaceLevel);
        values = t.map((tv, i) =>
          Number.isFinite(tv) && Number.isFinite(rh[i]) ? Number(thetaEActual(tv, rh[i]!, 1000).toFixed(1)) : Number.NaN,
        );
        title = 'Surface Equivalent Potential Temp (θe) & Streamlines';
        unit = 'K';
        minVal = 265;
        maxVal = 355;
        colorScale = 'thermalUpper';
      } else {
        values = temp2m();
        title = 'Surface Temperature (°C) & Wind Streamlines';
        unit = '°C';
        minVal = -25;
        maxVal = 20;
        colorScale = 'thermal';
      }
      description = 'SPC Surface Analysis from HRDPS 2m/10m fields with continuous streamlines and 2 mb isobars.';
      contourValues = get('PRMSL', 'surface').map((p) => (Number.isFinite(p) ? p / 100 : Number.NaN));
      contourStep = 2;
      contourSmoothPasses = 2;
      contourColor = 'rgba(241, 245, 249, 0.78)';
      contourSolid = true;
      windU = u;
      windV = v;
      windLevelLabel = '10m Streamlines';
      vectorMode = 'streamlines';
      break;
    }
    case 'spcMoistureConv': {
      isDerived = true;
      const q = get('SPFH', surfaceLevel).map((val) => (Number.isFinite(val) ? val * 1000 : Number.NaN));
      const u = u10();
      const v = v10();
      const qU = q.map((qv, i) => (Number.isFinite(qv) && Number.isFinite(u[i]) ? qv * u[i]! : Number.NaN));
      const qV = q.map((qv, i) => (Number.isFinite(qv) && Number.isFinite(v[i]) ? qv * v[i]! : Number.NaN));
      const divQ = divSafe(qU, qV);
      values = smoothFinite(divQ.map((d) => (Number.isFinite(d) ? Number((-d * 1e4).toFixed(2)) : Number.NaN)), 1);
      title = 'Surface Moisture Convergence';
      description = 'SPC Surface Moisture Flux Convergence (−∇·(qV)) from HRDPS 2m SPFH & 10m wind.';
      unit = '10⁻⁴ g/kg/s';
      minVal = -6;
      maxVal = 12;
      colorScale = 'moisture';
      contourValues = values;
      contourLevels = [2, 4, 8];
      highlightContour = 4;
      highlightContourLabel = '+4';
      windU = u;
      windV = v;
      windLevelLabel = '10m';
      break;
    }
    case 'sleetZone': {
      isDerived = true;
      const t2 = temp2m();
      const t925 = celsius(get('TMP', '925 mb'));
      const t850 = celsius(get('TMP', '850 mb'));
      const t700 = celsius(get('TMP', '700 mb'));
      values = t2.map((tv, i) => {
        if (![tv, t925[i], t850[i], t700[i]].every(Number.isFinite)) return Number.NaN;
        const warmNose = Math.max(t925[i]!, t850[i]!, t700[i]!);
        if (warmNose > 0.1 && tv <= -0.8) {
          const refreezeDepth = Math.min(1, Math.abs(tv + 0.8) / 4.5);
          return Math.round(35 + refreezeDepth * 65);
        }
        return 0;
      });
      title = 'Ice Pellet / Sleet Potential Zone';
      description = 'Refreezing potential in deep sub-freezing boundary layer beneath an elevated warm nose.';
      unit = '%';
      minVal = 0;
      maxVal = 100;
      colorScale = 'ice';
      contourValues = t2;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'warmNoseEnergy': {
      isDerived = true;
      const t2 = temp2m();
      const t925 = celsius(get('TMP', '925 mb'));
      const t850 = celsius(get('TMP', '850 mb'));
      const t700 = celsius(get('TMP', '700 mb'));
      values = t2.map((tv, i) => {
        if (![tv, t925[i], t850[i], t700[i]].every(Number.isFinite)) return Number.NaN;
        const aloftMax = Math.max(t925[i]!, t850[i]!, t700[i]!);
        if (aloftMax <= 0 && tv <= 0) return Number(aloftMax.toFixed(1));
        return Number(Math.max(tv, aloftMax).toFixed(1));
      });
      title = 'Warm-Nose Peak Temp Aloft (925–700 mb)';
      description = 'Peak temperature across 925–700 mb (>0°C melting layer) with surface 0°C freezing line.';
      unit = '°C';
      minVal = -25;
      maxVal = 20;
      colorScale = 'thermal';
      contourValues = values;
      contourLevels = [-12, -8, -4, 0, 4, 8];
      highlightContour = 0;
      highlightContourLabel = '0°C';
      auxContourValues = t2;
      auxHighlightValue = 0;
      auxHighlightLabel = 'Sfc 0°C';
      auxHighlightColor = '#f43f5e';
      auxHighlightWeight = 2.2;
      break;
    }
    case 'snowSquallFgen': {
      isDerived = true;
      const t2 = temp2m();
      const t850 = celsius(get('TMP', '850 mb'));
      const rh850 = get('RH', '850 mb');
      const u = u10();
      const v = v10();
      const conv = smoothFinite(divSafe(u, v), 1);
      values = t850.map((t85, i) => {
        if (![t85, t2[i], rh850[i], conv[i]].every(Number.isFinite)) return Number.NaN;
        const lapse = Math.max(0, t2[i]! - t85);
        const deltaT = Math.max(0, 4.5 - t85);
        const lakeBoost = deltaT >= 13 ? (deltaT - 10) * 0.45 : deltaT >= 9 ? 0.8 : 0.1;
        const rhFactor = rh850[i]! / 100;
        const convTerm = Math.max(0, -conv[i]! * 1e5) * 0.45;
        return Number(Math.max(0, Math.min(10, (lakeBoost + lapse * 0.08) * rhFactor + convTerm)).toFixed(1));
      });
      title = 'Snow Squall Parameter (SNSQ / Lake-Effect)';
      description = 'Derived from HRDPS 850 mb thermal instability, 850 mb RH, and 10m convergence.';
      unit = 'index';
      minVal = 0;
      maxVal = 10;
      colorScale = 'snow';
      contourValues = t850;
      contourStep = 4;
      windU = u;
      windV = v;
      windLevelLabel = '10m Wind';
      break;
    }
    case 'oprhDgz': {
      isDerived = true;
      const t850 = celsius(get('TMP', '850 mb'));
      const t700 = celsius(get('TMP', '700 mb'));
      const rh850 = get('RH', '850 mb');
      const rh700 = get('RH', '700 mb');
      const w700 = get('VVEL', '700 mb');
      const w500 = get('VVEL', '500 mb');
      values = smoothFinite(
        w700.map((w7, i) =>
          Number.isFinite(w7) && Number.isFinite(w500[i]) ? Number((0.5 * (w7 + w500[i]!) * 10).toFixed(1)) : Number.NaN,
        ),
        1,
      );
      const oprh = smoothFinite(
        w700.map((w7, i) => {
          if (![w7, w500[i], t700[i], t850[i], rh700[i], rh850[i]].every(Number.isFinite)) return Number.NaN;
          const wMid = Math.max(0, -(w7 + w500[i]!) * 0.5);
          const dgzTemp = (t700[i]! + t850[i]!) * 0.5;
          const inDgz = dgzTemp <= -8 && dgzTemp >= -20 ? 1.35 : 0.75;
          const rhDgz = (rh700[i]! + rh850[i]!) * 0.5;
          return Number((wMid * (rhDgz / 100) * inDgz * 10).toFixed(1));
        }),
        1,
      );
      title = '-3°C to -10°C Layer Omega + DGZ OPRH';
      description = 'Mid-level vertical velocity Omega (μb/s) overlaid with peak DGZ OPRH loops (5, 7, 9).';
      unit = 'μb/s';
      minVal = -28;
      maxVal = 28;
      colorScale = 'omega';
      contourValues = oprh;
      contourLabel = 'DGZ OPRH';
      contourLevels = [5, 7, 9];
      contourWeight = 1.6;
      highlightContour = 5;
      highlightContourLabel = '5';
      contourColor = '#000000';
      highlightContourColor = '#000000';
      contourSolid = true;
      break;
    }
    case 'bulkShearBanding': {
      isDerived = true;
      const t2 = temp2m();
      const u10V = u10();
      const v10V = v10();
      const u850V = windKmh(get('UGRD', '850 mb'));
      const v850V = windKmh(get('VGRD', '850 mb'));
      const u700V = windKmh(get('UGRD', '700 mb'));
      const v700V = windKmh(get('VGRD', '700 mb'));
      let snow1hVals = new Array<number>(N_PTS).fill(0);
      if (hour >= 1) {
        const weasnRes = await getHrdpsAccumulationDeltaGrid(
          {
            model: 'hrdps',
            variable: 'WEASN',
            level: 'surface',
            forecast: `${hour} hour fcst`,
            hour,
            run,
          },
          '1h',
        );
        const sampledSnow = sampleDecodedGridToMap(weasnRes.grid, 0);
        snow1hVals = sampledSnow.map((v) => Math.max(0, v));
      }
      values = smoothFinite(
        t2.map((tv, i) => {
          if (![tv, u10V[i], v10V[i], u700V[i], v700V[i]].every(Number.isFinite)) return Number.NaN;
          const shearKt = Math.hypot(u700V[i]! - u10V[i]!, v700V[i]! - v10V[i]!) * 0.539957;
          const sn = snow1hVals[i]!;
          return Number((shearKt * 0.45 + (sn > 0.05 ? 12 + sn * 4 : 0)).toFixed(1));
        }),
        1,
      );
      title = 'Sfc–700 mb Bulk Shear + 850 mb Wind + 2m Temp + 1h Snow';
      description = 'Low-to-mid bulk shear & 1-hr snowfall banding intensity with crimson 2m isotherms (°C) & 850 mb barbs.';
      unit = 'band idx';
      minVal = 10;
      maxVal = 40;
      colorScale = 'banding';
      contourValues = t2;
      contourLabel = '2m Temp';
      contourUnit = '°C';
      contourLevels = [-18, -14, -10, -6, -2, 0, 4, 8, 12, 16, 20];
      contourWeight = 1.35;
      contourColor = '#dc2626';
      highlightContour = 0;
      highlightContourLabel = '0°C';
      highlightContourColor = '#ef4444';
      contourSolid = true;
      windU = u850V;
      windV = v850V;
      windLevelLabel = '850 mb';
      break;
    }
    case 'isoWindStream': {
      isDerived = true;
      const p = Number(pressure);
      const u = windKmh(get('UGRD', pressureLevel));
      const v = windKmh(get('VGRD', pressureLevel));
      values = u.map((uv, i) =>
        Number.isFinite(uv) && Number.isFinite(v[i]) ? Math.round(Math.hypot(uv, v[i]!) * 0.539957) : Number.NaN,
      );
      title = `${pressure} mb Isotachs & Wind Barbs`;
      description = `${pressure} mb wind speed isotachs (kt) overlaid with geopotential heights (dam) and wind barbs.`;
      unit = 'kt';
      minVal = p >= 700 ? 10 : 25;
      maxVal = p >= 700 ? 85 : 155;
      colorScale = 'wind';
      contourValues = heightDam(pressure);
      contourStep = p <= 550 ? 6 : 3;
      windU = u;
      windV = v;
      windLevelLabel = `${pressure} mb`;
      break;
    }
    case 'isoDewpoint': {
      isDerived = true;
      const isDep = subMode === 'dep';
      const t = celsius(get('TMP', pressureLevel));
      const depr = get('DEPR', pressureLevel);
      values = t.map((tv, i) => {
        if (!Number.isFinite(tv) || !Number.isFinite(depr[i])) return Number.NaN;
        const d = Math.max(0, depr[i]!);
        return isDep ? Number(d.toFixed(1)) : Number((tv - d).toFixed(1));
      });
      title = `${pressure} mb ${isDep ? 'Dewpoint Depression (T − Td)' : 'Dewpoint Temperature'}`;
      description = `${pressure} mb moisture field derived from raw HRDPS TMP & DEPR.`;
      unit = '°C';
      minVal = isDep ? 0 : -45;
      maxVal = isDep ? 20 : 15;
      colorScale = isDep ? 'visibility' : 'moisture';
      contourValues = values;
      contourStep = isDep ? 4 : 5;
      highlightContour = isDep ? 3 : 0;
      highlightContourLabel = isDep ? '3°C' : '0°C';
      break;
    }
    case 'jet300': {
      isDerived = true;
      const p = Number(pressure);
      const u = windKmh(get('UGRD', pressureLevel));
      const v = windKmh(get('VGRD', pressureLevel));
      values = u.map((uv, i) =>
        Number.isFinite(uv) && Number.isFinite(v[i]) ? Math.round(Math.hypot(uv, v[i]!) * 0.539957) : Number.NaN,
      );
      const div = smoothFinite(divSafe(u, v), 1).map((d) => (Number.isFinite(d) ? Number((d * 1e5).toFixed(2)) : Number.NaN));
      title = `${pressure} mb Jet Streak & Upper Divergence`;
      description = `${pressure} mb wind speed (kt) shaded with divergence contours (10⁻⁵ s⁻¹).`;
      unit = 'kt';
      minVal = p >= 700 ? 10 : 30;
      maxVal = p >= 700 ? 85 : 150;
      colorScale = 'wind';
      contourValues = div;
      contourLevels = [2, 4, 6];
      windU = u;
      windV = v;
      windLevelLabel = `${pressure} mb`;
      break;
    }
    case 'fluidTrapping': {
      isDerived = true;
      const u = windKmh(get('UGRD', pressureLevel));
      const v = windKmh(get('VGRD', pressureLevel));
      const vort = relVortSafe(u, v);
      values = u.map((uv, i) => {
        if (!Number.isFinite(uv) || !Number.isFinite(v[i]) || !Number.isFinite(vort[i])) return Number.NaN;
        const spd = Math.max(5, Math.hypot(uv, v[i]!) / 3.6);
        return Number(((Math.abs(vort[i]!) / spd) * 1e6).toFixed(1));
      });
      title = `${pressure} mb Fluid Trapping Diagnostic`;
      description = `Waveguide curvature-to-wind trapping index at ${pressure} mb diagnosing blocking.`;
      unit = 'index';
      minVal = 0;
      maxVal = 15;
      colorScale = 'vorticity';
      contourValues = heightDam(pressure);
      contourStep = 6;
      windU = u;
      windV = v;
      windLevelLabel = `${pressure} mb`;
      break;
    }
    case 'qvecDpva': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '850', '500');
      const botP = bot === 'sfc' ? '1000' : bot;
      const tBot = celsius(get('TMP', `${botP} mb`));
      const tTop = celsius(get('TMP', `${top} mb`));
      const uBot = windKmh(get('UGRD', `${botP} mb`));
      const vBot = windKmh(get('VGRD', `${botP} mb`));
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      // Q-vector divergence safely over valid HRDPS points
      const tMean = smoothFinite(
        tBot.map((tb, i) => (Number.isFinite(tb) && Number.isFinite(tTop[i]) ? (tb + tTop[i]!) * 0.5 + 273.15 : Number.NaN)),
        1,
      );
      const uMean = smoothFinite(
        uBot.map((ub, i) => (Number.isFinite(ub) && Number.isFinite(uTop[i]) ? (ub + uTop[i]!) * 0.5 : Number.NaN)),
        1,
      );
      const vMean = smoothFinite(
        vBot.map((vb, i) => (Number.isFinite(vb) && Number.isFinite(vTop[i]) ? (vb + vTop[i]!) * 0.5 : Number.NaN)),
        1,
      );
      const q1 = new Array<number>(N_PTS);
      const q2 = new Array<number>(N_PTS);
      const rOverP = 287.05 / Math.max(25000, ((Number(botP) + Number(top)) * 0.5) * 100);
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const i = idx(r, c);
          if (!Number.isFinite(tMean[i]) || !Number.isFinite(uMean[i]) || !Number.isFinite(vMean[i])) {
            q1[i] = Number.NaN;
            q2[i] = Number.NaN;
            continue;
          }
          const dTx = gradXSafe(tMean, r, c);
          const dTy = gradYSafe(tMean, r, c);
          const dux = gradXSafe(uMean, r, c) / 3.6;
          const duy = gradYSafe(uMean, r, c) / 3.6;
          const dvx = gradXSafe(vMean, r, c) / 3.6;
          const dvy = gradYSafe(vMean, r, c) / 3.6;
          q1[i] = -rOverP * (dux * dTx + dvx * dTy);
          q2[i] = -rOverP * (duy * dTx + dvy * dTy);
        }
      }
      const sq1 = smoothFinite(q1, 1);
      const sq2 = smoothFinite(q2, 1);
      const qdivRaw = new Array<number>(N_PTS);
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const i = idx(r, c);
          qdivRaw[i] =
            Number.isFinite(sq1[i]) && Number.isFinite(sq2[i])
              ? Math.max(-24, Math.min(24, -2 * (gradXSafe(sq1, r, c) + gradYSafe(sq2, r, c)) * 1.4e17))
              : Number.NaN;
        }
      }
      values = smoothFinite(qdivRaw, 1).map((val) => (Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN));
      const absVBot = absVortForLevel(botP, uBot, vBot);
      const absVTop = absVortForLevel(top, uTop, vTop);
      const advBot = advectSafe(absVBot, uBot, vBot, 1e9);
      const advTop = advectSafe(absVTop, uTop, vTop, 1e9);
      const dpva = smoothFinite(
        advTop.map((a, i) => (Number.isFinite(a) && Number.isFinite(advBot[i]) ? a - advBot[i]! : Number.NaN)),
        1,
      ).map((val) => (Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN));
      title = `${botP}–${top} mb Q-Vector Divergence + DPVA`;
      description = `Quasi-geostrophic -2∇·Q forcing across ${botP}–${top} mb with DPVA contours.`;
      unit = '10⁻¹⁸';
      minVal = -18;
      maxVal = 18;
      colorScale = 'divergence';
      contourValues = dpva;
      contourLabel = `${botP}–${top} DPVA`;
      contourLevels = [4, 8, 12, 16];
      contourWeight = 2.1;
      contourColor = '#000000';
      highlightContour = 8;
      highlightContourLabel = '8';
      highlightContourColor = '#000000';
      contourSolid = true;
      break;
    }
    case 'fgen850700Tadv': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '850', '700');
      const botP = bot === 'sfc' ? '850' : bot;
      const tBot = celsius(get('TMP', `${botP} mb`));
      const tTop = celsius(get('TMP', `${top} mb`));
      const uBot = windKmh(get('UGRD', `${botP} mb`));
      const vBot = windKmh(get('VGRD', `${botP} mb`));
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      const midT = tBot.map((tb, i) => (Number.isFinite(tb) && Number.isFinite(tTop[i]) ? 0.5 * (tb + tTop[i]!) : Number.NaN));
      const midU = uBot.map((ub, i) => (Number.isFinite(ub) && Number.isFinite(uTop[i]) ? 0.5 * (ub + uTop[i]!) : Number.NaN));
      const midV = vBot.map((vb, i) => (Number.isFinite(vb) && Number.isFinite(vTop[i]) ? 0.5 * (vb + vTop[i]!) : Number.NaN));
      const midP = 0.5 * (Number(botP) + Number(top));
      values = smoothFinite(fgenSafe(midT, midP, midU, midV), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      const t850 = celsius(get('TMP', '850 mb'));
      const u850 = windKmh(get('UGRD', '850 mb'));
      const v850 = windKmh(get('VGRD', '850 mb'));
      const tadv = smoothFinite(advectSafe(t850, u850, v850, 3600), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      title = `${botP}–${top} mb Frontogenesis + 850 mb Temp Adv`;
      description = `Sloping ${botP}–${top} mb frontogenetic forcing with 850 mb thermal advection & wind barbs.`;
      unit = 'K/100km·3h';
      minVal = 0;
      maxVal = 6;
      colorScale = 'fgen';
      contourValues = tadv;
      contourLabel = '850 mb T-Adv';
      contourUnit = '°C/h';
      contourLevels = [-4, -2, -1, 1, 2, 4];
      contourWeight = 1.4;
      contourSolid = true;
      highlightContour = 1;
      highlightContourLabel = '+1';
      windU = u850;
      windV = v850;
      windLevelLabel = '850 mb';
      break;
    }
    case 'epvFgen': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '850', '700');
      const botP = bot === 'sfc' ? '1000' : bot;
      const tBot = celsius(get('TMP', `${botP} mb`));
      const tTop = celsius(get('TMP', `${top} mb`));
      const uBot = windKmh(get('UGRD', `${botP} mb`));
      const vBot = windKmh(get('VGRD', `${botP} mb`));
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      const midT = tBot.map((tb, i) => (Number.isFinite(tb) && Number.isFinite(tTop[i]) ? 0.5 * (tb + tTop[i]!) : Number.NaN));
      const midU = uBot.map((ub, i) => (Number.isFinite(ub) && Number.isFinite(uTop[i]) ? 0.5 * (ub + uTop[i]!) : Number.NaN));
      const midV = vBot.map((vb, i) => (Number.isFinite(vb) && Number.isFinite(vTop[i]) ? 0.5 * (vb + vTop[i]!) : Number.NaN));
      const fgen = smoothFinite(fgenSafe(midT, 0.5 * (Number(botP) + Number(top)), midU, midV), 1);
      const thEBot = tBot.map((t) => (Number.isFinite(t) ? thetaEStar(t, Number(botP)) : Number.NaN));
      const thETop = tTop.map((t) => (Number.isFinite(t) ? thetaEStar(t, Number(top)) : Number.NaN));
      const absV = absVortForLevel(botP, midU, midV);
      const dp = Math.max(5000, (Number(botP) - Number(top)) * 100);
      const epvRaw = new Array<number>(N_PTS);
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const i = idx(r, c);
          if (![thEBot[i], thETop[i], uBot[i], uTop[i], vBot[i], vTop[i], absV[i]].every(Number.isFinite)) {
            epvRaw[i] = Number.NaN;
            continue;
          }
          const duDp = (uTop[i]! - uBot[i]!) / (3.6 * -dp);
          const dvDp = (vTop[i]! - vBot[i]!) / (3.6 * -dp);
          const dthX = gradXSafe(thEBot, r, c);
          const dthY = gradYSafe(thEBot, r, c);
          const dthDp = (thETop[i]! - thEBot[i]!) / -dp;
          epvRaw[i] = 9.81 * (-dvDp * dthX + duDp * dthY - absV[i]! * dthDp) * 1e6;
        }
      }
      values = smoothFinite(epvRaw, 1).map((val) => (Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN));
      title = `${botP}–${top} mb EPV* + Frontogenesis`;
      description = `Saturated EPV* across ${botP}–${top} mb (PVU; <0 = CSI) with FGEN contours.`;
      unit = 'PVU';
      minVal = -1.8;
      maxVal = 3.6;
      colorScale = 'epv';
      contourValues = fgen;
      contourLabel = `${botP}–${top} FGEN`;
      contourLevels = [1, 3, 5, 9];
      contourWeight = 1.8;
      highlightContour = 1;
      highlightContourLabel = '1';
      contourColor = '#22c55e';
      highlightContourColor = '#16a34a';
      contourSolid = true;
      break;
    }
    case 'multiFgen': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '850', '700');
      const isSfc = bot === 'sfc';
      const tBot = isSfc ? temp2m() : celsius(get('TMP', `${bot} mb`));
      const tTop = celsius(get('TMP', `${top} mb`));
      const uBot = isSfc ? u10() : windKmh(get('UGRD', `${bot} mb`));
      const vBot = isSfc ? v10() : windKmh(get('VGRD', `${bot} mb`));
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      const midT = tBot.map((tb, i) => (Number.isFinite(tb) && Number.isFinite(tTop[i]) ? 0.5 * (tb + tTop[i]!) : Number.NaN));
      const midU = uBot.map((ub, i) => (Number.isFinite(ub) && Number.isFinite(uTop[i]) ? 0.5 * (ub + uTop[i]!) : Number.NaN));
      const midV = vBot.map((vb, i) => (Number.isFinite(vb) && Number.isFinite(vTop[i]) ? 0.5 * (vb + vTop[i]!) : Number.NaN));
      const botPNum = isSfc ? 1000 : Number(bot);
      values = smoothFinite(fgenSafe(midT, 0.5 * (botPNum + Number(top)), midU, midV), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      title = `${isSfc ? 'Sfc' : bot}–${top} mb Petterssen Frontogenesis`;
      description = `2D kinematic frontogenesis forcing across ${isSfc ? 'Sfc' : bot}–${top} mb (K / 100km·3hr).`;
      unit = 'K/100km·3h';
      minVal = 0;
      maxVal = 6;
      colorScale = 'fgen';
      contourValues = heightDam(top);
      contourStep = 3;
      windU = midU;
      windV = midV;
      windLevelLabel = `${isSfc ? 'Sfc' : bot}–${top} mb`;
      break;
    }
    case 'tempAdvection': {
      isDerived = true;
      const isSurface = level === 'sfc';
      const t = isSurface ? temp2m() : celsius(get('TMP', pressureLevel));
      const u = isSurface ? u10() : windKmh(get('UGRD', pressureLevel));
      const v = isSurface ? v10() : windKmh(get('VGRD', pressureLevel));
      values = smoothFinite(advectSafe(t, u, v, 3600), 1).map((val) =>
        Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN,
      );
      title = `${isSurface ? 'Sfc' : `${pressure} mb`} Temperature Advection`;
      description = `Horizontal thermal advection (-V·∇T in °C/hr) with wind barbs and isotherms.`;
      unit = '°C/hr';
      minVal = -3;
      maxVal = 3;
      colorScale = 'divergence';
      contourValues = t;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      windU = u;
      windV = v;
      windLevelLabel = isSurface ? '10 m' : `${pressure} mb`;
      break;
    }
    case 'diffVortAdv': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '700', '400');
      const botP = bot === 'sfc' ? '1000' : bot;
      const uBot = windKmh(get('UGRD', `${botP} mb`));
      const vBot = windKmh(get('VGRD', `${botP} mb`));
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      const avBot = absVortForLevel(botP, uBot, vBot);
      const avTop = absVortForLevel(top, uTop, vTop);
      const advBot = advectSafe(avBot, uBot, vBot, 1e9);
      const advTop = advectSafe(avTop, uTop, vTop, 1e9);
      values = smoothFinite(
        advTop.map((a, i) =>
          Number.isFinite(a) && Number.isFinite(advBot[i]) ? Math.max(-20, Math.min(20, a - advBot[i]!)) : Number.NaN,
        ),
        1,
      ).map((val) => (Number.isFinite(val) ? Number(val.toFixed(2)) : Number.NaN));
      title = `${botP}–${top} mb Differential Vorticity Advection`;
      description = `Vertical differential cyclonic vorticity advection across ${botP}–${top} mb.`;
      unit = '10⁻⁹ s⁻²';
      minVal = -16;
      maxVal = 16;
      colorScale = 'divergence';
      contourValues = heightDam(top);
      contourStep = 6;
      windU = uTop;
      windV = vTop;
      windLevelLabel = `${top} mb`;
      break;
    }
    case 'pvAdv400250': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '400', '250');
      const botP = bot === 'sfc' ? '1000' : bot;
      const tBot = celsius(get('TMP', `${botP} mb`));
      const tTop = celsius(get('TMP', `${top} mb`));
      const uBot = windKmh(get('UGRD', `${botP} mb`));
      const vBot = windKmh(get('VGRD', `${botP} mb`));
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      const avBot = absVortForLevel(botP, uBot, vBot);
      const avTop = absVortForLevel(top, uTop, vTop);
      const dpPa = Math.max(5000, Math.abs(Number(botP) - Number(top)) * 100);
      const pvTop = tBot.map((tb, i) => {
        if (![tb, tTop[i], avBot[i], avTop[i]].every(Number.isFinite)) return Number.NaN;
        const thBot = (tb + 273.15) * Math.pow(1000 / Number(botP), 0.286);
        const thTop = (tTop[i]! + 273.15) * Math.pow(1000 / Number(top), 0.286);
        const dThetaDp = Math.max(0.0005, (thTop - thBot) / dpPa);
        const avMean = 0.5 * (avBot[i]! + avTop[i]!);
        return Number(((9.80665 * avMean * dThetaDp) * 1e6).toFixed(2)); // PVU
      });
      values = smoothFinite(advectSafe(pvTop, uTop, vTop, 3600), 1).map((val) =>
        Number.isFinite(val) ? Number(Math.max(-2.5, Math.min(2.5, val)).toFixed(2)) : Number.NaN,
      );
      title = `${botP}–${top} mb Ertel PV & PV Advection`;
      description = `Upper-level potential vorticity advection (PVU/hr) with 1.5 PVU dynamic tropopause contour.`;
      unit = 'PVU/hr';
      minVal = -1.5;
      maxVal = 1.5;
      colorScale = 'divergence';
      contourValues = smoothFinite(pvTop, 1);
      contourLevels = [1.0, 1.5, 2.0, 3.0];
      highlightContour = 1.5;
      highlightContourLabel = '1.5 PVU';
      windU = uTop;
      windV = vTop;
      windLevelLabel = `${top} mb`;
      break;
    }
    case 'divMulti': {
      isDerived = true;
      const isSurface = level === 'sfc';
      const u = isSurface ? u10() : windKmh(get('UGRD', pressureLevel));
      const v = isSurface ? v10() : windKmh(get('VGRD', pressureLevel));
      values = smoothFinite(divSafe(u, v), 1).map((d) =>
        Number.isFinite(d) ? Number((d * 1e5).toFixed(2)) : Number.NaN,
      );
      title = `${isSurface ? '10 m' : `${pressure} mb`} Horizontal Divergence / Convergence`;
      description = `Divergence (+ red) and Convergence (− blue) in 10⁻⁵ s⁻¹.`;
      unit = '10⁻⁵ s⁻¹';
      minVal = -8;
      maxVal = 8;
      colorScale = 'divergence';
      contourValues = isSurface
        ? get('PRMSL', 'surface').map((p) => (Number.isFinite(p) ? p / 100 : Number.NaN))
        : heightDam(pressure);
      contourStep = isSurface ? 4 : 6;
      windU = u;
      windV = v;
      windLevelLabel = isSurface ? '10 m' : `${pressure} mb`;
      break;
    }
    case 'deepMoistConv': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '850', '250');
      const botP = bot === 'sfc' ? '1000' : bot;
      const uBot = windKmh(get('UGRD', `${botP} mb`));
      const vBot = windKmh(get('VGRD', `${botP} mb`));
      const rhBot = get('RH', `${botP} mb`);
      const uTop = windKmh(get('UGRD', `${top} mb`));
      const vTop = windKmh(get('VGRD', `${top} mb`));
      const divBot = divSafe(uBot, vBot);
      const divTop = divSafe(uTop, vTop);
      values = smoothFinite(
        divBot.map((db, i) =>
          Number.isFinite(db) && Number.isFinite(rhBot[i])
            ? Number(((-db * 1e5) * Math.max(0.1, rhBot[i]! / 100)).toFixed(2))
            : Number.NaN,
        ),
        1,
      );
      title = `${botP}–${top} mb Moisture Convergence & Diff. Divergence`;
      description = `${botP} mb moisture convergence shaded with (${top} − ${botP} mb) differential divergence contours.`;
      unit = '10⁻⁵ s⁻¹';
      minVal = -6;
      maxVal = 6;
      colorScale = 'divergence';
      contourValues = smoothFinite(
        divTop.map((dt, i) =>
          Number.isFinite(dt) && Number.isFinite(divBot[i]) ? Number(((dt - divBot[i]!) * 1e5).toFixed(2)) : Number.NaN,
        ),
        1,
      );
      contourLevels = [2, 4, 6, 8];
      windU = uTop;
      windV = vTop;
      windLevelLabel = `${top} mb`;
      break;
    }
    case 'layerMeanRh': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '850', '500');
      const botP = bot === 'sfc' ? '1000' : bot;
      const isIvt = subMode === 'ivt';
      if (isIvt) {
        const qBot = get('SPFH', `${botP} mb`);
        const qTop = get('SPFH', `${top} mb`);
        const uBot = windKmh(get('UGRD', `${botP} mb`));
        const vBot = windKmh(get('VGRD', `${botP} mb`));
        const uTop = windKmh(get('UGRD', `${top} mb`));
        const vTop = windKmh(get('VGRD', `${top} mb`));
        const dpPa = Math.max(10_000, Math.abs(Number(botP) - Number(top)) * 100);
        values = qBot.map((qb, i) => {
          if (![qb, qTop[i], uBot[i], vBot[i], uTop[i], vTop[i]].every(Number.isFinite)) return Number.NaN;
          const qMean = 0.5 * (qb + qTop[i]!);
          const spdMs = Math.hypot(0.5 * (uBot[i]! + uTop[i]!), 0.5 * (vBot[i]! + vTop[i]!)) / 3.6;
          return Math.round((qMean * spdMs * dpPa) / 9.81);
        });
        title = `${botP}–${top} mb Integrated Vapor Transport (IVT)`;
        description = `Moisture transport across ${botP}–${top} mb (kg/m/s) from HRDPS SPFH & winds.`;
        unit = 'kg/m/s';
        minVal = 0;
        maxVal = 750;
        contourLevels = [250, 450, 650];
        highlightContour = 250;
        highlightContourLabel = '250';
        windU = uBot.map((ub, i) => 0.5 * (ub + uTop[i]!));
        windV = vBot.map((vb, i) => 0.5 * (vb + vTop[i]!));
        windLevelLabel = `${botP}–${top} mb`;
      } else {
        const rhBot = get('RH', `${botP} mb`);
        const rhTop = get('RH', `${top} mb`);
        values = rhBot.map((rb, i) =>
          Number.isFinite(rb) && Number.isFinite(rhTop[i]) ? Math.round(0.5 * (rb + rhTop[i]!)) : Number.NaN,
        );
        title = `${botP}–${top} mb Layer-Mean Relative Humidity`;
        description = `Slab-averaged relative humidity across ${botP}–${top} mb (%).`;
        unit = '%';
        minVal = 15;
        maxVal = 100;
        contourLevels = [50, 70, 80, 90];
        highlightContour = 80;
        highlightContourLabel = '80%';
      }
      colorScale = 'moisture';
      contourValues = values;
      break;
    }
    case 'layerMeanOmega': {
      isDerived = true;
      const { bot, top } = parseSlab(level, '700', '500');
      const botP = bot === 'sfc' ? '1000' : bot;
      const wBot = get('VVEL', `${botP} mb`);
      const wTop = get('VVEL', `${top} mb`);
      values = smoothFinite(
        wBot.map((wb, i) =>
          Number.isFinite(wb) && Number.isFinite(wTop[i]) ? Number((0.5 * (wb + wTop[i]!) * 10).toFixed(1)) : Number.NaN,
        ),
        1,
      );
      title = `${botP}–${top} mb Layer-Mean Vertical Velocity (ω)`;
      description = `Mean vertical motion across ${botP}–${top} mb (μb/s; negative = rising air).`;
      unit = 'μb/s';
      minVal = -28;
      maxVal = 28;
      colorScale = 'omega';
      contourValues = heightDam(top);
      contourStep = 6;
      break;
    }
    case 'baroclinicZone': {
      isDerived = true;
      const isSurface = level === 'sfc';
      const t = isSurface ? temp2m() : celsius(get('TMP', pressureLevel));
      const gradMag = new Array<number>(N_PTS);
      for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
          const i = idx(r, c);
          if (!Number.isFinite(t[i])) {
            gradMag[i] = Number.NaN;
            continue;
          }
          const gx = gradXSafe(t, r, c) * 100_000;
          const gy = gradYSafe(t, r, c) * 100_000;
          gradMag[i] = Number(Math.hypot(gx, gy).toFixed(2));
        }
      }
      values = smoothFinite(gradMag, 1);
      title = `${isSurface ? 'Sfc' : `${pressure} mb`} Thermal Gradient (|∇T|)`;
      description = 'Horizontal temperature packing (°C / 100 km) pinpointing sharp fronts.';
      unit = '°C/100km';
      minVal = 0;
      maxVal = 8;
      colorScale = 'fgen';
      contourValues = t;
      contourStep = 4;
      highlightContour = 0;
      highlightContourLabel = '0°C';
      break;
    }
    case 'bulkShearMulti': {
      isDerived = true;
      let uBot: number[];
      let vBot: number[];
      let uTop: number[];
      let vTop: number[];
      let shearLabel: string;
      if (level === 'agl_500m') {
        uBot = u10();
        vBot = v10();
        uTop = windKmh(get('UGRD', '80 m above ground'));
        vTop = windKmh(get('VGRD', '80 m above ground'));
        shearLabel = '10–80 m AGL';
      } else if (level === 'agl_1km' || level === 'agl_1_5km') {
        uBot = u10();
        vBot = v10();
        uTop = windKmh(get('UGRD', '850 mb'));
        vTop = windKmh(get('VGRD', '850 mb'));
        shearLabel = '0–1.5 km';
      } else if (level === 'agl_3km') {
        uBot = u10();
        vBot = v10();
        uTop = windKmh(get('UGRD', '700 mb'));
        vTop = windKmh(get('VGRD', '700 mb'));
        shearLabel = '0–3 km';
      } else if (level === 'agl_6km') {
        uBot = u10();
        vBot = v10();
        uTop = windKmh(get('UGRD', '500 mb'));
        vTop = windKmh(get('VGRD', '500 mb'));
        shearLabel = '0–6 km';
      } else {
        const { bot, top } = parseSlab(level, 'sfc', '500');
        const isSfc = bot === 'sfc';
        uBot = isSfc ? u10() : windKmh(get('UGRD', `${bot} mb`));
        vBot = isSfc ? v10() : windKmh(get('VGRD', `${bot} mb`));
        uTop = windKmh(get('UGRD', `${top} mb`));
        vTop = windKmh(get('VGRD', `${top} mb`));
        shearLabel = `${isSfc ? 'Sfc' : bot}–${top} mb`;
      }
      values = uBot.map((ub, i) =>
        [ub, vBot[i], uTop[i], vTop[i]].every(Number.isFinite)
          ? Math.round(Math.hypot(uTop[i]! - ub, vTop[i]! - vBot[i]!) * 0.539957)
          : Number.NaN,
      );
      title = `${shearLabel} Bulk Wind Shear`;
      description = `Vector bulk wind shear magnitude (${shearLabel}, knots) from HRDPS wind fields.`;
      unit = 'kt';
      minVal = 10;
      maxVal = 85;
      colorScale = 'wind';
      contourValues = values;
      contourLevels = [30, 45, 60, 75];
      windU = uTop;
      windV = vTop;
      windLevelLabel = shearLabel;
      break;
    }
    case 'lapseRateMulti': {
      isDerived = true;
      let tBot: number[];
      let tTop: number[];
      let hBot: number[];
      let hTop: number[];
      let lrLabel: string;
      let fixedDzKm: number | undefined;
      if (level === 'agl_500m') {
        tBot = temp2m();
        tTop = celsius(get('TMP', '120 m above ground'));
        hBot = new Array<number>(N_PTS).fill(2);
        hTop = new Array<number>(N_PTS).fill(120);
        fixedDzKm = 0.118;
        lrLabel = '2–120 m AGL';
      } else if (level === 'agl_1km' || level === 'agl_1_5km' || level === 'agl_3km' || level === 'agl_6km') {
        const topP = level === 'agl_3km' ? '700' : level === 'agl_6km' ? '500' : '850';
        tBot = temp2m();
        tTop = celsius(get('TMP', `${topP} mb`));
        hBot = get('HGT', 'surface');
        hTop = get('HGT', `${topP} mb`);
        lrLabel = `Sfc–${topP} mb`;
      } else {
        const { bot, top } = parseSlab(level, '700', '500');
        const isSfc = bot === 'sfc';
        tBot = isSfc ? temp2m() : celsius(get('TMP', `${bot} mb`));
        tTop = celsius(get('TMP', `${top} mb`));
        hBot = get('HGT', isSfc ? 'surface' : `${bot} mb`);
        hTop = get('HGT', `${top} mb`);
        lrLabel = `${isSfc ? 'Sfc' : bot}–${top} mb`;
      }
      values = tBot.map((tb, i) => {
        if (![tb, tTop[i], hBot[i], hTop[i]].every(Number.isFinite)) return Number.NaN;
        const dzKm = fixedDzKm ?? Math.max(0.5, (hTop[i]! - hBot[i]!) / 1000);
        return Number(((tb - tTop[i]!) / dzKm).toFixed(1));
      });
      title = `${lrLabel} Environmental Lapse Rate`;
      description = `Vertical temperature lapse rate across ${lrLabel} (°C/km).`;
      unit = '°C/km';
      minVal = 3.5;
      maxVal = 9.0;
      colorScale = 'cape';
      contourValues = values;
      contourLevels = [6.0, 7.0, 8.0];
      highlightContour = 7.0;
      highlightContourLabel = '7.0';
      break;
    }
    case 'spcLapseRates': {
      isDerived = true;
      let tBot: number[];
      let tTop: number[];
      let hBot: number[];
      let hTop: number[];
      let lrTitle: string;
      if (subMode === '0_3km') {
        tBot = temp2m();
        tTop = celsius(get('TMP', '700 mb'));
        hBot = get('HGT', 'surface');
        hTop = get('HGT', '700 mb');
        lrTitle = '0–3 km Lapse Rate';
      } else {
        const botP = subMode === '850_500' ? '850' : '700';
        tBot = celsius(get('TMP', `${botP} mb`));
        tTop = celsius(get('TMP', '500 mb'));
        hBot = get('HGT', `${botP} mb`);
        hTop = get('HGT', '500 mb');
        lrTitle = `${botP}–500 mb Lapse Rate`;
      }
      values = tBot.map((tb, i) => {
        if (![tb, tTop[i], hBot[i], hTop[i]].every(Number.isFinite)) return Number.NaN;
        const dzKm = Math.max(0.8, (hTop[i]! - hBot[i]!) / 1000);
        return Number(((tb - tTop[i]!) / dzKm).toFixed(1));
      });
      title = `SPC ${lrTitle}`;
      description = `Environmental temperature lapse rate (°C/km) derived from HRDPS TMP & HGT.`;
      unit = '°C/km';
      minVal = 3.5;
      maxVal = 9.5;
      colorScale = 'cape';
      contourValues = values;
      contourLevels = [6.0, 7.0, 8.0];
      highlightContour = 7.0;
      highlightContourLabel = '7.0';
      break;
    }
    case 'kIndexTotalTotals': {
      const mode = subMode || 'k';
      if (mode === 'showalter') {
        values = get('SHWINX', '500 mb');
        title = 'Showalter Stability Index (HRDPS SHWINX)';
        description = 'Raw MSC_HRDPS_SHWINX_ISBL_0500 lifted 850 mb index (°C).';
        unit = '°C';
        minVal = -6;
        maxVal = 14;
        colorScale = 'divergence';
        contourLevels = [-2, 0, 3, 6];
      } else if (mode === 'sweat') {
        isDerived = true;
        const t850 = celsius(get('TMP', '850 mb'));
        const t500 = celsius(get('TMP', '500 mb'));
        const depr850 = get('DEPR', '850 mb');
        const u850 = windKmh(get('UGRD', '850 mb'));
        const v850 = windKmh(get('VGRD', '850 mb'));
        const u500 = windKmh(get('UGRD', '500 mb'));
        const v500 = windKmh(get('VGRD', '500 mb'));
        values = t850.map((t85, i) => {
          if (![t85, t500[i], depr850[i], u850[i], v850[i], u500[i], v500[i]].every(Number.isFinite)) return Number.NaN;
          const td85 = t85 - Math.max(0, depr850[i]!);
          const ttTerm = Math.max(0, t85 + td85 - 2 * t500[i]! - 49);
          const w850kt = Math.hypot(u850[i]!, v850[i]!) * 0.539957;
          const w500kt = Math.hypot(u500[i]!, v500[i]!) * 0.539957;
          return Math.round(Math.max(0, 12 * Math.max(0, td85) + 20 * ttTerm + 2 * w850kt + w500kt));
        });
        title = 'SWEAT Severe Weather Threat Index';
        description = 'Computed from HRDPS 850/500 mb TMP, DEPR & winds.';
        unit = 'index';
        minVal = 50;
        maxVal = 450;
        colorScale = 'cape';
        contourLevels = [150, 250, 350];
      } else {
        isDerived = true;
        const t850 = celsius(get('TMP', '850 mb'));
        const t700 = celsius(get('TMP', '700 mb'));
        const t500 = celsius(get('TMP', '500 mb'));
        const depr850 = get('DEPR', '850 mb');
        const depr700 = get('DEPR', '700 mb');
        const isTt = mode === 'tt';
        values = t850.map((t85, i) => {
          if (![t85, t700[i], t500[i], depr850[i], depr700[i]].every(Number.isFinite)) return Number.NaN;
          const td85 = t85 - Math.max(0, depr850[i]!);
          return isTt
            ? Number((t85 + td85 - 2 * t500[i]!).toFixed(1))
            : Number((t85 - t500[i]! + td85 - Math.max(0, depr700[i]!)).toFixed(1));
        });
        title = isTt ? 'Total Totals Instability Index' : 'K-Index Moisture & Convective Potential';
        description = `Derived from HRDPS 850/700/500 mb TMP & DEPR.`;
        unit = 'index';
        minVal = isTt ? 25 : 0;
        maxVal = isTt ? 56 : 40;
        colorScale = 'cape';
        contourLevels = isTt ? [40, 44, 48, 52] : [20, 28, 34];
      }
      contourValues = values;
      break;
    }
    case 'pwatMoisture': {
      isDerived = true;
      const isIvt = subMode === 'ivt';
      if (isIvt) {
        const q850 = get('SPFH', '850 mb');
        const u850 = windKmh(get('UGRD', '850 mb'));
        const v850 = windKmh(get('VGRD', '850 mb'));
        values = q850.map((q, i) => {
          if (![q, u850[i], v850[i]].every(Number.isFinite)) return Number.NaN;
          const spdMs = Math.hypot(u850[i]!, v850[i]!) / 3.6;
          return Math.round(q * 1000 * spdMs * 15);
        });
        title = '850 mb Vapor Transport (IVT)';
        description = 'Moisture transport derived from HRDPS 850 mb SPFH & wind.';
        unit = 'kg/m/s';
        minVal = 0;
        maxVal = 800;
        contourLevels = [250, 500, 750];
        highlightContour = 250;
        highlightContourLabel = '250';
        windU = u850;
        windV = v850;
        windLevelLabel = '850 mb';
      } else {
        const pLevs = [1000, 925, 850, 700, 500, 300, 200, 100];
        const qFields = pLevs.map((p) => get('SPFH', `${p} mb`));
        values = qFields[0]!.map((_, i) => {
          let pwatMm = 0;
          for (let k = 0; k < pLevs.length - 1; k++) {
            const q1 = qFields[k]![i]!;
            const q2 = qFields[k + 1]![i]!;
            if (!Number.isFinite(q1) || !Number.isFinite(q2)) return Number.NaN;
            const dpPa = (pLevs[k]! - pLevs[k + 1]!) * 100;
            pwatMm += (0.5 * (q1 + q2) * dpPa) / 9.80665;
          }
          return Number(pwatMm.toFixed(1));
        });
        title = 'Total Precipitable Water (PWAT)';
        description = 'Column-integrated water vapor (mm) across HRDPS 1000–100 mb SPFH.';
        unit = 'mm';
        minVal = 4;
        maxVal = 48;
        contourLevels = [12, 20, 30, 40];
        highlightContour = 20;
        highlightContourLabel = '20 mm';
      }
      colorScale = 'moisture';
      contourValues = values;
      break;
    }
    case 'convectiveCin': {
      isDerived = true;
      const t2m = temp2m();
      const td2m = dewpoint2m();
      const cape = get('CAPE', 'surface');
      values = t2m.map((t, i) =>
        Number.isFinite(t) && Number.isFinite(td2m[i])
          ? Math.round(Math.max(0, t - td2m[i]!) * 125)
          : Number.NaN,
      );
      title = 'Lifting Condensation Level (LCL Height AGL)';
      description = 'Derived cloud-base LCL height (m AGL) from HRDPS 2m temperature & dewpoint, with CAPE contours.';
      unit = 'm';
      minVal = 100;
      maxVal = 2400;
      colorScale = 'thermal';
      contourValues = cape;
      contourLevels = [250, 750, 1500, 2500];
      highlightContour = 500;
      highlightContourLabel = 'CAPE 500';
      break;
    }
    default:
      throw new Error(`${productId} does not have a direct GRIB2 product compositor`);
  }

  const [computedMin, computedMax] = minMax(values);
  const runDate = first.metadata.run;
  const modelRunIso = `${runDate.slice(0, 4)}-${runDate.slice(4, 6)}-${runDate.slice(6, 8)}T${runDate.slice(8, 10)}:00:00.000Z`;
  const validIso = new Date(Date.parse(modelRunIso) + hour * 3_600_000).toISOString();
  const entry = getModelEntry(model);
  if (legendStops.length === 0) {
    if (colorScale === 'thermal' || colorScale === 'thermalUpper') {
      legendStops = DETAILED_THERMAL_LEGEND;
    } else if (colorScale === 'wind') {
      legendStops = [
        { value: '0', color: '#0f172a' },
        { value: '25', color: '#0284c7' },
        { value: '45', color: '#10b981' },
        { value: '65', color: '#f59e0b' },
        { value: '90+', color: '#ef4444' },
      ];
    } else if (colorScale === 'divergence') {
      legendStops = [
        { value: '976', color: '#2563eb' },
        { value: '992', color: '#38bdf8' },
        { value: '1008', color: '#94a3b8' },
        { value: '1020', color: '#f59e0b' },
        { value: '1036', color: '#dc2626' },
      ];
    } else if (colorScale === 'moisture') {
      legendStops = [
        { value: '0', color: '#0f172a' },
        { value: '25', color: '#38bdf8' },
        { value: '50', color: '#10b981' },
        { value: '75', color: '#f59e0b' },
        { value: '100+', color: '#2dd4bf' },
      ];
    } else if (colorScale === 'snow') {
      legendStops = [
        { value: '0', color: '#0f172a' },
        { value: '5', color: '#38bdf8' },
        { value: '15', color: '#818cf8' },
        { value: '30', color: '#c084fc' },
        { value: '50+', color: '#f472b6' },
      ];
    } else if (colorScale === 'ice') {
      legendStops = [
        { value: '0', color: '#0f172a' },
        { value: '2', color: '#f472b6' },
        { value: '6', color: '#ec4899' },
        { value: '12', color: '#db2777' },
        { value: '20+', color: '#be185d' },
      ];
    } else if (colorScale === 'ptype') {
      legendStops = [
        { value: 'None', color: '#0f172a' },
        { value: 'Rain', color: '#22c55e' },
        { value: 'FZRA', color: '#ec4899' },
        { value: 'Sleet', color: '#a855f7' },
        { value: 'Snow', color: '#38bdf8' },
      ];
    } else if (colorScale === 'cloud') {
      legendStops = [
        { value: '0%', color: '#0f172a' },
        { value: '25%', color: '#64748b' },
        { value: '55%', color: '#94a3b8' },
        { value: '80%', color: '#cbd5e1' },
        { value: '100%', color: '#ffffff' },
      ];
    } else {
      legendStops = [
        { value: String(minVal), color: '#0f172a' },
        { value: String(Math.round((minVal + maxVal) / 2)), color: '#0ea5e9' },
        { value: String(maxVal), color: '#f59e0b' },
      ];
    }
  }

  const hasWeong = definitions.some((d) => d.stream === 'weong');
  const provenance: GridFieldProvenance | undefined =
    gribModel === 'hrdps'
      ? {
          stream: isDerived
            ? 'Derived'
            : hasWeong
              ? 'MSC_HRDPS-WEonG'
              : 'MSC_HRDPS',
          rawVariables: Array.from(new Set(definitions.map((d) => d.variable))),
          rawLevels: Array.from(new Set(definitions.map((d) => d.level))),
          ...(accumWindowNote
            ? {
                accumulationWindow: ptypeIntensityWindowUsed ? '1h' : subMode,
                note: accumWindowNote,
              }
            : {}),
          accumulationRule: accumRuleUsed,
          isDerived,
          classification: isDerived
            ? 'DERIVED_OR_ENGINE'
            : hasWeong
              ? 'WEONG_RAW'
              : 'HRDPS_RAW',
        }
      : undefined;

  const response: NwpGridResponse = {
    model,
    modelLabel: entry.badge,
    resolutionLabel: entry.resolutionLabel,
    source: 'Live',
    sourceKind: 'Live API',
    cycleLabel: `${runDate.slice(8, 10)}Z`,
    modelRunIso,
    validIso,
    forecastHour: hour,
    productId,
    level,
    title,
    description,
    unit,
    rows: ROWS,
    cols: COLS,
    lats: GRID_LATS,
    lngs: GRID_LNGS,
    values: clean(values)!,
    ...(intensityValues ? { intensityValues: clean(intensityValues)! } : {}),
    minVal: Number.isFinite(minVal) ? minVal : computedMin,
    maxVal: Number.isFinite(maxVal) ? maxVal : computedMax,
    missingValue: DIRECT_GRIB_MISSING_VALUE,
    ...(provenance ? { provenance } : {}),
    colorScale,
    legendStops,
    contourValues: clean(contourValues),
    contourLabel,
    contourUnit,
    contourStep,
    contourLevels,
    contourSmoothPasses,
    contourWeight,
    contourColor,
    contourSolid,
    highlightContour,
    highlightContourLabel,
    highlightContourColor,
    auxContourValues: clean(auxContourValues),
    auxHighlightValue,
    auxHighlightLabel,
    auxHighlightColor,
    auxHighlightWeight,
    windU: clean(windU),
    windV: clean(windV),
    windLevelLabel,
    ...(vectorMode ? { vectorMode } : {}),
  };
  return response;
}

export async function buildHodographForPoint(
  model: NwpModelId,
  lat: number,
  lng: number,
  hourRaw: number
): Promise<HodographPayload> {
  const entry = getModelEntry(model);
  const { hour: hr, sourceKind } = await resolveModelHour(entry, hourRaw);
  const hourIdx = Math.max(0, Math.min(Math.max(12, entry.maxHour), Math.round(hourRaw)));

  const r = Math.max(0, Math.min(ROWS - 1, Math.round(((lat - GRID_LATS[0]) / (GRID_LATS[ROWS - 1] - GRID_LATS[0])) * (ROWS - 1))));
  const c = Math.max(0, Math.min(COLS - 1, Math.round(((lng - GRID_LNGS[0]) / (GRID_LNGS[COLS - 1] - GRID_LNGS[0])) * (COLS - 1))));
  const i = r * COLS + c;

  const pressureStops = [1000, 950, 925, 850, 800, 750, 700, 600, 500, 400, 300, 250];
  const levels: HodographLevel[] = pressureStops.map((p) => {
    if (p === 1000) {
      const uKt = hr.u10[i] * 0.539957;
      const vKt = hr.v10[i] * 0.539957;
      const spdKt = Math.hypot(uKt, vKt);
      const dirDeg = ((Math.atan2(-uKt, -vKt) * 180) / Math.PI + 360) % 360;
      return {
        pressureMb: 1000,
        heightAglM: 10,
        tempC: Number(hr.temp2m[i].toFixed(1)),
        dewPointC: Number(hr.dew2m[i].toFixed(1)),
        windDirDeg: Math.round(dirDeg),
        windKt: Math.round(spdKt),
        uKt: Number(uKt.toFixed(1)),
        vKt: Number(vKt.toFixed(1)),
      };
    }
    const sl = getIsobaricSlice(hr, p);
    const uKt = sl.u[i] * 0.539957;
    const vKt = sl.v[i] * 0.539957;
    const spdKt = Math.hypot(uKt, vKt);
    const dirDeg = ((Math.atan2(-uKt, -vKt) * 180) / Math.PI + 360) % 360;
    const hAgl = Math.max(120, Math.round(sl.h[i] - hr.h1000[i]));
    const rhVal = Math.max(10, Math.min(99, sl.rh[i]));
    const td = sl.t[i] - (100 - rhVal) / 5;
    return {
      pressureMb: p,
      heightAglM: hAgl,
      tempC: Number(sl.t[i].toFixed(1)),
      dewPointC: Number(td.toFixed(1)),
      windDirDeg: Math.round(dirDeg),
      windKt: Math.round(spdKt),
      uKt: Number(uKt.toFixed(1)),
      vKt: Number(vKt.toFixed(1)),
    };
  });

  // Mean 0-6 km wind & 0-500m vs 5.5-6 km shear for Bunkers Storm Motion
  const sfc = levels[0];
  const lv500 = levels.find((l) => l.pressureMb === 500) || levels[8];
  const lv850 = levels.find((l) => l.pressureMb === 850) || levels[3];
  const lv300 = levels.find((l) => l.pressureMb === 300) || levels[10];

  const sub6 = levels.filter((l) => l.heightAglM <= 6200);
  const uMean = sub6.reduce((s, l) => s + l.uKt, 0) / Math.max(1, sub6.length);
  const vMean = sub6.reduce((s, l) => s + l.vKt, 0) / Math.max(1, sub6.length);

  const du06 = lv500.uKt - sfc.uKt;
  const dv06 = lv500.vKt - sfc.vKt;
  const shearMag = Math.max(1, Math.hypot(du06, dv06));
  // 14.57 kt (7.5 m/s) orthogonal deviation
  const devKt = 14.57;
  const brU = uMean + (devKt * dv06) / shearMag;
  const brV = vMean - (devKt * du06) / shearMag;
  const blU = uMean - (devKt * dv06) / shearMag;
  const blV = vMean + (devKt * du06) / shearMag;

  // Corfidi MCS Vectors: MBE = V_mean(850-300) - V_850LLJ; Upshear = V_mean - MBE; Downshear = V_mean + MBE
  const cloudU = (lv850.uKt + lv500.uKt + lv300.uKt) / 3;
  const cloudV = (lv850.vKt + lv500.vKt + lv300.vKt) / 3;
  const cuU = cloudU - lv850.uKt;
  const cuV = cloudV - lv850.vKt;
  const cdU = cloudU + cuU * 0.55;
  const cdV = cloudV + cuV * 0.55;

  const toVec = (u: number, v: number) => ({
    uKt: Number(u.toFixed(1)),
    vKt: Number(v.toFixed(1)),
    dirDeg: Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360),
    spdKt: Math.round(Math.hypot(u, v)),
  });

  // Compute 0-1 km & 0-3 km Storm-Relative Helicity using Bunkers Right (m^2/s^2)
  const ktToMs = 0.514444;
  const calcSrh = (maxH: number) => {
    const pts = levels.filter((l) => l.heightAglM <= maxH);
    let srh = 0;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      const ux1 = (a.uKt - brU) * ktToMs;
      const vy1 = (a.vKt - brV) * ktToMs;
      const ux2 = (b.uKt - brU) * ktToMs;
      const vy2 = (b.vKt - brV) * ktToMs;
      srh += ux1 * vy2 - ux2 * vy1;
    }
    return Math.round(srh);
  };

  const srh01 = calcSrh(1100);
  const srh03 = calcSrh(3200);
  const lv925 = levels.find((l) => l.pressureMb === 925) || levels[2];
  const shear01Kt = Math.round(Math.hypot(lv925.uKt - sfc.uKt, lv925.vKt - sfc.vKt));
  const shear06Kt = Math.round(shearMag);
  const sbcape = Math.round(hr.cape[i]);
  const mlcape = Math.round(sbcape * 0.78);
  const effInflowBaseM = sbcape >= 150 ? 0 : 850;
  const effInflowTopM = sbcape >= 150 ? 2100 : 2500;
  const effSrh = Math.round(srh01 * 0.65 + srh03 * 0.35);
  const effShearKt = Math.round(shear06Kt * 0.92);
  const scp = Number(
    Math.max(0, (mlcape / 1000) * (Math.max(0, effSrh) / 50) * Math.min(1.5, effShearKt / 40)).toFixed(1)
  );
  const stpEff = Number(
    Math.max(
      0,
      (mlcape / 1500) *
        (Math.max(0, effSrh) / 150) *
        Math.min(1.5, effShearKt / 40) *
        Math.max(0.25, Math.min(1.2, (2000 - Math.min(1800, (hr.temp2m[i] - hr.dew2m[i]) * 125)) / 1000))
    ).toFixed(1)
  );

  return {
    lat: Number(lat.toFixed(3)),
    lng: Number(lng.toFixed(3)),
    model: entry.id,
    modelLabel: entry.badge,
    validIso: hr.validIso,
    forecastHour: hourIdx,
    sourceKind,
    levels,
    bunkersRight: toVec(brU, brV),
    bunkersLeft: toVec(blU, blV),
    corfidiUp: toVec(cuU, cuV),
    corfidiDown: toVec(cdU, cdV),
    srh01,
    srh03,
    effSrh,
    shear01Kt,
    shear06Kt,
    effShearKt,
    effInflowBaseM,
    effInflowTopM,
    sbcape,
    mlcape,
    stpEff,
    scp,
  };
}

