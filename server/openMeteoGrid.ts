import type { ModelCatalogEntry, ModelSourceKind } from '../src/types';
import type { RawGridHour } from './nwpRegistry';

// 10 x 15 = 150 anchor points spanning CONUS + Canada (24..64°N, -138..-54°W)
const ANCHOR_ROWS = 10;
const ANCHOR_COLS = 15;
const ANCHOR_LATS = Array.from({ length: ANCHOR_ROWS }, (_, r) =>
  Number((24.0 + (r * 40) / (ANCHOR_ROWS - 1)).toFixed(2))
);
const ANCHOR_LNGS = Array.from({ length: ANCHOR_COLS }, (_, c) =>
  Number((-138.0 + (c * 84) / (ANCHOR_COLS - 1)).toFixed(2))
);

const ANCHOR_COORDS: Array<{ lat: number; lng: number }> = [];
for (let r = 0; r < ANCHOR_ROWS; r++) {
  for (let c = 0; c < ANCHOR_COLS; c++) {
    ANCHOR_COORDS.push({ lat: ANCHOR_LATS[r], lng: ANCHOR_LNGS[c] });
  }
}

export interface OpenMeteoRunCacheEntry {
  ts: number;
  modelRunIso: string;
  times: string[];
  sourceKind: ModelSourceKind;
  hourlyByPoint: Array<Record<string, Array<number | null> | string[] | undefined>>;
}

export function assertOpenMeteoProductAvailable(
  entry: ModelCatalogEntry,
  run: OpenMeteoRunCacheEntry,
  forecastHour: number,
  productId: string,
  subMode: string,
  level: string,
): void {
  const targetMs = Date.parse(run.modelRunIso) + Math.max(0, forecastHour) * 3600_000;
  const timeIndex = run.times.findIndex((time) => {
    const timestamp = Date.parse(time.endsWith('Z') ? time : `${time}Z`);
    return Number.isFinite(timestamp) && Math.abs(timestamp - targetMs) <= 30 * 60_000;
  });
  if (timeIndex < 0) {
    throw new Error(`${entry.badge} forecast hour ${forecastHour} is unavailable.`);
  }

  const pressureLevel = /^\d{1,4}$/.test(level) ? level : '850';
  const requiredByProduct: Record<string, string[]> = {
    tempDew2m: [subMode === 'dew' ? 'dew_point_2m' : 'temperature_2m'],
    apparentTemp2m: ['temperature_2m', 'relative_humidity_2m', 'wind_speed_10m'],
    dewpointDep2m: ['temperature_2m', 'dew_point_2m'],
    wetBulb2m: ['temperature_2m', 'relative_humidity_2m'],
    windSynoptic:
      level === 'sfc'
        ? subMode === 'gusts'
          ? ['wind_gusts_10m', 'pressure_msl']
          : ['wind_speed_10m', 'wind_direction_10m', 'pressure_msl']
        : [
            `wind_speed_${pressureLevel}hPa`,
            `wind_direction_${pressureLevel}hPa`,
            `geopotential_height_${pressureLevel}hPa`,
          ],
    rhMulti:
      level === 'sfc'
        ? ['relative_humidity_2m', 'temperature_2m']
        : [
            `relative_humidity_${pressureLevel}hPa`,
            `temperature_${pressureLevel}hPa`,
            `geopotential_height_${pressureLevel}hPa`,
          ],
    upperAirAnalysis: [
      `temperature_${pressureLevel}hPa`,
      `geopotential_height_${pressureLevel}hPa`,
      `wind_speed_${pressureLevel}hPa`,
      `wind_direction_${pressureLevel}hPa`,
    ],
    mslpWind: ['pressure_msl', 'wind_speed_10m', 'wind_direction_10m'],
    slrQpf:
      subMode === 'slr'
        ? ['temperature_2m', 'temperature_925hPa', 'temperature_850hPa', 'temperature_700hPa', 'wind_speed_10m']
        : ['precipitation', 'pressure_msl'],
    snowDepth: ['snow_depth', 'temperature_2m'],
  };
  const required = requiredByProduct[productId];
  if (!required) return;

  for (const field of required) {
    const unavailable = run.hourlyByPoint.some((hourly) => {
      const fieldKeys = Object.keys(hourly).filter((key) => key === field || key.startsWith(`${field}_member`));
      return !fieldKeys.some((key) => {
        const values = hourly[key];
        const value = values?.[timeIndex];
        return typeof value === 'number' && Number.isFinite(value);
      });
    });
    if (unavailable) {
      throw new Error(`${entry.badge} ${field} is unavailable at forecast hour ${forecastHour}.`);
    }
  }
}

const omRunCache = new Map<string, OpenMeteoRunCacheEntry>();
const omInflight = new Map<string, Promise<OpenMeteoRunCacheEntry | null>>();
const OM_TTL_MS = 25 * 60 * 1000;

function isPointInModelDomain(omModel: string, lat: number, lng: number): boolean {
  if (omModel === 'gfs_hrrr') {
    return lat >= 25 && lat <= 50 && lng >= -123 && lng <= -68;
  }
  if (omModel === 'ncep_nbm_conus') {
    return lat >= 25 && lat <= 52 && lng >= -124 && lng <= -66 && (lng <= -68 || lat >= 36);
  }
  if (omModel === 'gem_hrdps_continental') {
    return (
      (lat >= 43 && lat <= 63 && lng >= -124 && lng <= -58) ||
      (lat >= 37 && lat <= 46 && lng >= -86 && lng <= -62)
    );
  }
  return true;
}

function getComplementaryDomainModel(omModel: string): string | null {
  if (omModel === 'gem_hrdps_continental') return 'gem_regional';
  if (omModel === 'gfs_hrrr' || omModel === 'ncep_nbm_conus') return 'gfs_global';
  return null;
}

function bilinearUpsample(
  anchorVals: number[],
  targetLats: number[],
  targetLngs: number[],
  decimals = 2
): number[] {
  const rows = targetLats.length;
  const cols = targetLngs.length;
  const out = new Array<number>(rows * cols);
  const latMin = ANCHOR_LATS[0];
  const latMax = ANCHOR_LATS[ANCHOR_ROWS - 1];
  const lngMin = ANCHOR_LNGS[0];
  const lngMax = ANCHOR_LNGS[ANCHOR_COLS - 1];

  for (let r = 0; r < rows; r++) {
    const rf = Math.max(0, Math.min(ANCHOR_ROWS - 1, ((targetLats[r] - latMin) / (latMax - latMin)) * (ANCHOR_ROWS - 1)));
    const r0 = Math.floor(rf);
    const r1 = Math.min(ANCHOR_ROWS - 1, r0 + 1);
    const fr = rf - r0;

    for (let c = 0; c < cols; c++) {
      const cf = Math.max(0, Math.min(ANCHOR_COLS - 1, ((targetLngs[c] - lngMin) / (lngMax - lngMin)) * (ANCHOR_COLS - 1)));
      const c0 = Math.floor(cf);
      const c1 = Math.min(ANCHOR_COLS - 1, c0 + 1);
      const fc = cf - c0;

      const v00 = anchorVals[r0 * ANCHOR_COLS + c0];
      const v01 = anchorVals[r0 * ANCHOR_COLS + c1];
      const v10 = anchorVals[r1 * ANCHOR_COLS + c0];
      const v11 = anchorVals[r1 * ANCHOR_COLS + c1];
      const top = v00 * (1 - fc) + v01 * fc;
      const bot = v10 * (1 - fc) + v11 * fc;
      const val = top * (1 - fr) + bot * fr;
      out[r * cols + c] = Number(val.toFixed(decimals));
    }
  }
  return out;
}

const CORE_HOURLY_VARS = [
  'temperature_2m',
  'dew_point_2m',
  'relative_humidity_2m',
  'pressure_msl',
  'precipitation',
  'snowfall',
  'snow_depth',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'visibility',
  'cape',
  'convective_inhibition',
  'boundary_layer_height',
  'lifted_index',
  'temperature_925hPa',
  'temperature_850hPa',
  'temperature_700hPa',
  'temperature_500hPa',
  'temperature_300hPa',
  'temperature_250hPa',
  'relative_humidity_850hPa',
  'relative_humidity_700hPa',
  'relative_humidity_500hPa',
  'geopotential_height_1000hPa',
  'geopotential_height_925hPa',
  'geopotential_height_850hPa',
  'geopotential_height_700hPa',
  'geopotential_height_500hPa',
  'geopotential_height_300hPa',
  'geopotential_height_250hPa',
  'wind_speed_925hPa',
  'wind_direction_925hPa',
  'wind_speed_850hPa',
  'wind_direction_850hPa',
  'wind_speed_700hPa',
  'wind_direction_700hPa',
  'wind_speed_500hPa',
  'wind_direction_500hPa',
  'wind_speed_300hPa',
  'wind_direction_300hPa',
  'wind_speed_250hPa',
  'wind_direction_250hPa',
  'vertical_velocity_700hPa',
  'vertical_velocity_500hPa',
].join(',');

const ENSEMBLE_HOURLY_VARS = [
  'temperature_2m',
  'dew_point_2m',
  'relative_humidity_2m',
  'pressure_msl',
  'precipitation',
  'snowfall',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'cloud_cover',
  'cape',
  'temperature_850hPa',
  'temperature_500hPa',
  'geopotential_height_500hPa',
  'wind_speed_850hPa',
  'wind_direction_850hPa',
  'wind_speed_500hPa',
  'wind_direction_500hPa',
].join(',');

type HourlyPointPayload = Record<string, Array<number | null> | string[] | undefined>;

async function fetchOpenMeteoBatch(
  coords: Array<{ lat: number; lng: number }>,
  baseUrl: string,
  modelParam: string,
  hourlyVars: string,
  forecastHours: number,
  timeoutMs = 22_000
): Promise<Array<{ hourly?: HourlyPointPayload }>> {
  if (coords.length === 0) return [];
  const url = new URL(baseUrl);
  url.searchParams.set('latitude', coords.map((c) => c.lat).join(','));
  url.searchParams.set('longitude', coords.map((c) => c.lng).join(','));
  url.searchParams.set('hourly', hourlyVars);
  if (modelParam && modelParam !== 'best_match') {
    url.searchParams.set('models', modelParam);
  }
  url.searchParams.set('forecast_hours', String(Math.max(6, Math.min(384, forecastHours))));
  url.searchParams.set('wind_speed_unit', 'kmh');
  url.searchParams.set('timezone', 'GMT');

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url.toString(), { signal: controller.signal });
      if ((resp.status === 429 || resp.status >= 500) && attempt === 0) {
        clearTimeout(timeout);
        await new Promise((r) => setTimeout(r, resp.status === 429 ? 1400 : 800));
        continue;
      }
      if (!resp.ok) {
        throw new Error(`Open-Meteo HTTP ${resp.status}`);
      }
      const raw = (await resp.json()) as unknown;
      return Array.isArray(raw) ? raw : [raw as { hourly?: HourlyPointPayload }];
    } catch (err) {
      lastErr = err;
      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)));
      if (isAbort && attempt === 0) {
        clearTimeout(timeout);
        await new Promise((r) => setTimeout(r, 750));
        continue;
      }
      if (isAbort) {
        throw new Error(`Open-Meteo request timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Open-Meteo HTTP 429');
}

async function fetchOpenMeteoChunked(
  coords: Array<{ lat: number; lng: number }>,
  baseUrl: string,
  modelParam: string,
  hourlyVars: string,
  forecastHours: number,
  chunkSize = 40
): Promise<Array<{ hourly?: HourlyPointPayload }>> {
  const out: Array<{ hourly?: HourlyPointPayload }> = [];
  for (let start = 0; start < coords.length; start += chunkSize) {
    const slice = coords.slice(start, start + chunkSize);
    try {
      const items = await fetchOpenMeteoBatch(slice, baseUrl, modelParam, hourlyVars, forecastHours);
      out.push(...items);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (slice.length > 20 && /timed out|aborted/i.test(msg)) {
        const mid = Math.ceil(slice.length / 2);
        const left = await fetchOpenMeteoBatch(slice.slice(0, mid), baseUrl, modelParam, hourlyVars, forecastHours, 24_000);
        const right = await fetchOpenMeteoBatch(slice.slice(mid), baseUrl, modelParam, hourlyVars, forecastHours, 24_000);
        out.push(...left, ...right);
      } else {
        throw err;
      }
    }
  }
  return out;
}

function alignHourlyToTimes(hourly: HourlyPointPayload | undefined, targetTimes: string[]): HourlyPointPayload {
  if (!hourly) return {};
  const srcTimes = (hourly.time as string[] | undefined) || [];
  if (
    srcTimes.length === targetTimes.length &&
    srcTimes.length > 0 &&
    srcTimes[0] === targetTimes[0] &&
    srcTimes[srcTimes.length - 1] === targetTimes[targetTimes.length - 1]
  ) {
    return hourly;
  }
  const timeToIdx = new Map<string, number>();
  for (let i = 0; i < srcTimes.length; i++) {
    timeToIdx.set(srcTimes[i], i);
  }
  const aligned: HourlyPointPayload = { time: targetTimes };
  for (const [k, arr] of Object.entries(hourly)) {
    if (k === 'time' || !Array.isArray(arr)) continue;
    aligned[k] = targetTimes.map((t, i) => {
      const matchIdx = timeToIdx.get(t);
      const pick = matchIdx !== undefined ? matchIdx : Math.min(arr.length - 1, i);
      return (arr[pick] as number | null) ?? null;
    });
  }
  return aligned;
}

async function fetchCoastWatchMurSstAnchors(): Promise<number[] | null> {
  const url =
    'https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41.json?analysed_sst[(last)][(24.0):40:(64.0)][(-138.0):60:(-54.0)]';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      table?: { rows?: Array<[string, number, number, number | null]> };
    };
    const rows = json.table?.rows;
    if (!Array.isArray(rows) || rows.length === 0) return null;

    const waterPts: Array<{ lat: number; lng: number; sst: number }> = [];
    for (const row of rows) {
      const lat = Number(row[1]);
      const lng = Number(row[2]);
      const sst = row[3];
      if (typeof sst === 'number' && Number.isFinite(sst)) {
        waterPts.push({ lat, lng, sst });
      }
    }
    if (waterPts.length < 40) return null;

    // Map each anchor point to the local mean/nearest valid water SST within ~4.5°, fallback to global latitudinal coastal SST
    return ANCHOR_COORDS.map((pt) => {
      let wSum = 0;
      let valSum = 0;
      let bestDist2 = Infinity;
      let bestVal = 10;
      for (const wp of waterPts) {
        const dLat = wp.lat - pt.lat;
        const dLng = (wp.lng - pt.lng) * Math.cos((pt.lat * Math.PI) / 180);
        const d2 = dLat * dLat + dLng * dLng;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestVal = wp.sst;
        }
        if (d2 <= 6.25) {
          const w = 1 / (d2 + 0.08);
          wSum += w;
          valSum += wp.sst * w;
        }
      }
      return Number((wSum > 0 ? valSum / wSum : bestVal).toFixed(2));
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

let omRateLimitedUntil = 0;

export async function getOpenMeteoRun(
  entry: ModelCatalogEntry,
  modelRunIso: string
): Promise<OpenMeteoRunCacheEntry | null> {
  const isEnsemble = Boolean(entry.openMeteoEnsembleModel);
  const omModel = entry.openMeteoEnsembleModel || entry.openMeteoModel;
  if (!omModel && entry.id !== 'ostia_sst') return null;

  const isMarine = entry.id === 'ostia_sst';
  const cacheKey = `${isMarine ? 'mur_sst' : isEnsemble ? 'ens' : 'det'}:${omModel || 'sst'}:${modelRunIso.slice(0, 13)}`;
  const cached = omRunCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < OM_TTL_MS) {
    return cached;
  }

  if (Date.now() < omRateLimitedUntil) {
    return null;
  }

  const pending = omInflight.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<OpenMeteoRunCacheEntry | null> => {
    try {
      if (isMarine) {
        const [murAnchors, wxAll] = await Promise.all([
          fetchCoastWatchMurSstAnchors(),
          fetchOpenMeteoChunked(ANCHOR_COORDS, 'https://api.open-meteo.com/v1/forecast', 'best_match', CORE_HOURLY_VARS, 12),
        ]);
        const marineFallback = murAnchors
          ? null
          : await fetchOpenMeteoChunked(
              ANCHOR_COORDS,
              'https://marine-api.open-meteo.com/v1/marine',
              '',
              'sea_surface_temperature',
              12
            );
        const times = ((wxAll[0]?.hourly?.time as string[] | undefined) || []).slice();
        const hourlyByPoint: OpenMeteoRunCacheEntry['hourlyByPoint'] = wxAll.map((item, idx) => {
          const h = item.hourly || {};
          const sstSeries: Array<number | null> = murAnchors
            ? new Array<number>(Math.max(1, times.length)).fill(murAnchors[idx])
            : (marineFallback?.[idx]?.hourly?.sea_surface_temperature as Array<number | null> | undefined) || [];
          return {
            ...h,
            sea_surface_temperature: sstSeries,
          };
        });
        const resEntry: OpenMeteoRunCacheEntry = {
          ts: Date.now(),
          modelRunIso,
          times,
          sourceKind: 'Live API',
          hourlyByPoint,
        };
        omRunCache.set(cacheKey, resEntry);
        return resEntry;
      }

      const baseUrl = isEnsemble
        ? 'https://ensemble-api.open-meteo.com/v1/ensemble'
        : 'https://api.open-meteo.com/v1/forecast';
      const vars = isEnsemble ? ENSEMBLE_HOURLY_VARS : CORE_HOURLY_VARS;
      const forecastHrs = Math.max(24, Math.min(168, entry.maxHour + 6));
      const compModel = !isEnsemble ? getComplementaryDomainModel(omModel!) : null;

      let combined: HourlyPointPayload[];
      let times: string[];

      if (compModel) {
        const inIndices: number[] = [];
        const outIndices: number[] = [];
        const inCoords: Array<{ lat: number; lng: number }> = [];
        const outCoords: Array<{ lat: number; lng: number }> = [];
        ANCHOR_COORDS.forEach((pt, idx) => {
          if (isPointInModelDomain(omModel!, pt.lat, pt.lng)) {
            inIndices.push(idx);
            inCoords.push(pt);
          } else {
            outIndices.push(idx);
            outCoords.push(pt);
          }
        });

        const primaryItems = await fetchOpenMeteoChunked(inCoords, baseUrl, omModel!, vars, forecastHrs);
        const compItems =
          outCoords.length > 0
            ? await fetchOpenMeteoChunked(outCoords, baseUrl, compModel, vars, forecastHrs)
            : [];

        times = ((primaryItems[0]?.hourly?.time as string[] | undefined) || []).slice();
        if (times.length === 0) return null;

        combined = new Array<HourlyPointPayload>(ANCHOR_COORDS.length);
        inIndices.forEach((ptIdx, k) => {
          combined[ptIdx] = primaryItems[k]?.hourly || {};
        });
        outIndices.forEach((ptIdx, k) => {
          combined[ptIdx] = alignHourlyToTimes(compItems[k]?.hourly, times);
        });
      } else {
        const rAll = await fetchOpenMeteoChunked(ANCHOR_COORDS, baseUrl, omModel!, vars, forecastHrs);
        combined = rAll.map((item) => item.hourly || {});
        times = (combined[0]?.time as string[] | undefined) || [];
        if (times.length === 0) return null;
      }

      const resEntry: OpenMeteoRunCacheEntry = {
        ts: Date.now(),
        modelRunIso,
        times,
        sourceKind: entry.defaultSourceKind,
        hourlyByPoint: combined,
      };
      if (omRunCache.size > 24) {
        const oldest = omRunCache.keys().next().value;
        if (oldest) omRunCache.delete(oldest);
      }
      omRunCache.set(cacheKey, resEntry);
      return resEntry;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('429')) {
        omRateLimitedUntil = Date.now() + 15_000;
      }
      // Prefer a slightly stale cached run over failing outright on transient timeout/abort
      if (cached) {
        console.warn(`Open-Meteo refresh failed for ${entry.id} (${msg}); serving stale cached run.`);
        return cached;
      }
      const modelPrefix = `${isMarine ? 'mur_sst' : isEnsemble ? 'ens' : 'det'}:${omModel || 'sst'}:`;
      for (const [k, v] of omRunCache.entries()) {
        if (k.startsWith(modelPrefix)) {
          console.warn(`Open-Meteo fetch failed for ${entry.id} (${msg}); serving previous cached run.`);
          return v;
        }
      }
      console.warn(`Open-Meteo batch fetch failed for ${entry.id}:`, msg);
      return null;
    } finally {
      omInflight.delete(cacheKey);
    }
  })();

  omInflight.set(cacheKey, task);
  return task;
}

function windKmhDirToUV(spdKmh: number[], dirDeg: number[]): [number[], number[]] {
  const n = spdKmh.length;
  const u = new Array<number>(n);
  const v = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const rad = (dirDeg[i] * Math.PI) / 180;
    u[i] = Number((-spdKmh[i] * Math.sin(rad)).toFixed(2));
    v[i] = Number((-spdKmh[i] * Math.cos(rad)).toFixed(2));
  }
  return [u, v];
}

export function buildRawHourFromOpenMeteo(
  entry: ModelCatalogEntry,
  run: OpenMeteoRunCacheEntry,
  forecastHour: number,
  lats: number[],
  lngs: number[],
  computeRelVorticity: (u: number[], v: number[]) => number[],
  coriolisF: (lat: number) => number,
  computeFreezingLevelM: (
    t2m: number,
    t925: number,
    t850: number,
    t700: number,
    t500: number,
    h925: number,
    h850: number,
    h700: number,
    h500: number
  ) => number
): RawGridHour {
  const targetMs = Date.parse(run.modelRunIso) + Math.max(0, forecastHour) * 3600_000;
  let tIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < run.times.length; i++) {
    const ms = Date.parse(run.times[i].endsWith('Z') ? run.times[i] : `${run.times[i]}Z`);
    if (Number.isNaN(ms)) continue;
    const diff = Math.abs(ms - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      tIdx = i;
    }
  }
  if (!Number.isFinite(bestDiff) || bestDiff > 30 * 60_000) {
    throw new Error(`Forecast hour ${forecastHour} is unavailable for ${entry.badge}.`);
  }

  const validIso = run.times[tIdx].endsWith('Z') ? run.times[tIdx] : `${run.times[tIdx]}Z`;

  const rows = lats.length;
  const cols = lngs.length;
  const nPts = rows * cols;
  const isEnsemble = Boolean(entry.openMeteoEnsembleModel);
  const memberKeyCache = new Map<string, string[]>();

  const getMemberKeys = (hObj: HourlyPointPayload, field: string): string[] => {
    const cacheId = `${field}`;
    const existing = memberKeyCache.get(cacheId);
    if (existing) return existing;
    const prefix = `${field}_member`;
    const matched = Object.keys(hObj).filter((k) => k === field || k.startsWith(prefix));
    if (matched.length > 0) memberKeyCache.set(cacheId, matched);
    return matched;
  };

  // Sample anchor array at tIdx; for ensembles, average across all members (circular mean for wind direction)
  const sampleAnchor = (
    field: string,
    fallbackFn: (idxPt: number) => number,
    isAngleDeg = false
  ): number[] => {
    const arr = new Array<number>(ANCHOR_COORDS.length);
    for (let p = 0; p < ANCHOR_COORDS.length; p++) {
      const hObj = run.hourlyByPoint[p];
      if (!hObj) {
        arr[p] = fallbackFn(p);
        continue;
      }
      if (isEnsemble) {
        const keys = getMemberKeys(hObj, field);
        if (keys.length > 1) {
          let sum = 0;
          let sumSin = 0;
          let sumCos = 0;
          let count = 0;
          for (const k of keys) {
            const rawArr = hObj[k];
            const val =
              rawArr && typeof rawArr[tIdx] === 'number' && Number.isFinite(rawArr[tIdx]!)
                ? (rawArr[tIdx] as number)
                : null;
            if (val !== null) {
              if (isAngleDeg) {
                const rad = (val * Math.PI) / 180;
                sumSin += Math.sin(rad);
                sumCos += Math.cos(rad);
              } else {
                sum += val;
              }
              count++;
            }
          }
          if (count > 0) {
            arr[p] = isAngleDeg
              ? ((Math.atan2(sumSin, sumCos) * 180) / Math.PI + 360) % 360
              : sum / count;
            continue;
          }
        }
      }
      const rawArr = hObj[field];
      const v =
        rawArr && typeof rawArr[tIdx] === 'number' && Number.isFinite(rawArr[tIdx]!)
          ? (rawArr[tIdx] as number)
          : null;
      arr[p] = v !== null ? v : fallbackFn(p);
    }
    return arr;
  };

  const aTemp2m = sampleAnchor('temperature_2m', () => 0);
  const aRh2m = sampleAnchor('relative_humidity_2m', () => 74);
  const aDew2m = sampleAnchor('dew_point_2m', (p) => aTemp2m[p] - (100 - aRh2m[p]) / 5);
  const aMslp = sampleAnchor('pressure_msl', () => 1014);
  const aPrecip1h = sampleAnchor('precipitation', () => 0).map((v) => Math.max(0, v));
  const aSnow1h = sampleAnchor('snowfall', (p) => (aTemp2m[p] <= 1.2 ? aPrecip1h[p] * 0.9 : 0)).map((v) =>
    Math.max(0, v)
  );
  const aSnowDepthM = sampleAnchor('snow_depth', (p) => Math.max(0, (ANCHOR_COORDS[p].lat - 42) * 0.025));
  const aCape = sampleAnchor('cape', () => 0).map((v) => Math.max(0, v));
  const aCin = sampleAnchor('convective_inhibition', (p) =>
    aCape[p] > 100 ? -Math.max(5, Math.round((aTemp2m[p] - aDew2m[p]) * 10)) : -15
  );
  const aCloud = sampleAnchor('cloud_cover', (p) => (aPrecip1h[p] > 0.1 ? 85 : 42));
  const aCloudLow = sampleAnchor('cloud_cover_low', (p) => Math.min(100, aCloud[p] * 0.85));
  const aCloudMid = sampleAnchor('cloud_cover_mid', (p) => Math.min(100, aCloud[p] * 0.75));
  const aCloudHigh = sampleAnchor('cloud_cover_high', (p) => Math.min(100, aCloud[p] * 0.65));
  const aVisM = sampleAnchor('visibility', (p) => (aPrecip1h[p] > 1.5 ? 2400 : 16000));
  const aPbl = sampleAnchor('boundary_layer_height', () => 680);
  const aLi = sampleAnchor('lifted_index', (p) => (aCape[p] > 500 ? -4 : 3));

  const aWs10 = sampleAnchor('wind_speed_10m', () => 18);
  const aWd10 = sampleAnchor('wind_direction_10m', () => 255, true);
  const aGust10 = sampleAnchor('wind_gusts_10m', (p) => aWs10[p] * 1.48);

  const aT850 = sampleAnchor('temperature_850hPa', (p) => aTemp2m[p] - 5.2);
  const aT925 = sampleAnchor('temperature_925hPa', (p) => 0.52 * aTemp2m[p] + 0.48 * aT850[p]);
  const aT700 = sampleAnchor('temperature_700hPa', (p) => aT850[p] - 8.5);
  const aT500 = sampleAnchor('temperature_500hPa', (p) => aT700[p] - 15.8);
  const aT300 = sampleAnchor('temperature_300hPa', (p) => aT500[p] - 21.5);
  const aT250 = sampleAnchor('temperature_250hPa', (p) => aT300[p] - 5.2);

  const aH1000 = sampleAnchor('geopotential_height_1000hPa', (p) => (aMslp[p] - 1000) * 8.2);
  const aH850 = sampleAnchor('geopotential_height_850hPa', (p) => aH1000[p] + 1320 + (aT850[p] + 5) * 3.8);
  const aH925 = sampleAnchor('geopotential_height_925hPa', (p) => 0.48 * aH1000[p] + 0.52 * aH850[p]);
  const aH700 = sampleAnchor('geopotential_height_700hPa', (p) => aH850[p] + 1500 + (aT700[p] + 12) * 4.5);
  const aH500 = sampleAnchor('geopotential_height_500hPa', (p) => aH700[p] + 2520 + (aT500[p] + 25) * 6.5);
  const aH300 = sampleAnchor('geopotential_height_300hPa', (p) => aH500[p] + 3560);
  const aH250 = sampleAnchor('geopotential_height_250hPa', (p) => aH300[p] + 1150);

  const aRh850 = sampleAnchor('relative_humidity_850hPa', (p) =>
    Math.min(98, aRh2m[p] * 0.92 + (aPrecip1h[p] > 0.1 ? 15 : 0))
  );
  const aRh700 = sampleAnchor('relative_humidity_700hPa', (p) =>
    Math.min(96, aRh850[p] * 0.88 + (aPrecip1h[p] > 0.1 ? 12 : 0))
  );
  const aRh500 = sampleAnchor('relative_humidity_500hPa', (p) => Math.min(94, aRh700[p] * 0.82));

  const aWs850 = sampleAnchor('wind_speed_850hPa', (p) => aWs10[p] * 1.9);
  const aWd850 = sampleAnchor('wind_direction_850hPa', (p) => (aWd10[p] + 22) % 360, true);
  const aWs925 = sampleAnchor('wind_speed_925hPa', (p) => 0.55 * aWs10[p] + 0.45 * aWs850[p]);
  const aWd925 = sampleAnchor('wind_direction_925hPa', (p) => (aWd10[p] + 12) % 360, true);
  const aWs700 = sampleAnchor('wind_speed_700hPa', (p) => aWs850[p] * 1.28);
  const aWd700 = sampleAnchor('wind_direction_700hPa', (p) => (aWd850[p] + 15) % 360, true);
  const aWs500 = sampleAnchor('wind_speed_500hPa', (p) => aWs700[p] * 1.38);
  const aWd500 = sampleAnchor('wind_direction_500hPa', (p) => (aWd700[p] + 10) % 360, true);
  const aWs300 = sampleAnchor('wind_speed_300hPa', (p) => aWs500[p] * 1.35);
  const aWd300 = sampleAnchor('wind_direction_300hPa', (p) => aWd500[p], true);
  const aWs250 = sampleAnchor('wind_speed_250hPa', (p) => aWs300[p] * 1.04);
  const aWd250 = sampleAnchor('wind_direction_250hPa', (p) => aWd300[p], true);

  // Open-Meteo vertical_velocity_* is geometric w (m/s, +upward). Convert to pressure velocity omega (Pa/s, -upward)
  const aOmega700 = sampleAnchor('vertical_velocity_700hPa', (p) => Math.min(2.2, aPrecip1h[p] * 0.35) / 8.5).map(
    (w) => Number((-w * 8.5).toFixed(3))
  );
  const aOmega500 = sampleAnchor('vertical_velocity_500hPa', (p) => Math.min(1.8, aPrecip1h[p] * 0.28) / 6.5).map(
    (w) => Number((-w * 6.5).toFixed(3))
  );

  const aSst = sampleAnchor('sea_surface_temperature', (p) => Math.max(0.4, Math.min(28, aTemp2m[p] * 0.6 + 8.5)));

  const temp2m = bilinearUpsample(aTemp2m, lats, lngs, 1);
  const rh2m = bilinearUpsample(aRh2m, lats, lngs, 0).map((v) => Math.max(5, Math.min(100, v)));
  const dew2m = bilinearUpsample(aDew2m, lats, lngs, 1);
  const mslp = bilinearUpsample(aMslp, lats, lngs, 1);
  const precip1h = bilinearUpsample(aPrecip1h, lats, lngs, 2).map((v) => Math.max(0, v));
  const snow1h = bilinearUpsample(aSnow1h, lats, lngs, 2).map((v) => Math.max(0, v));
  const snowDepthCm = bilinearUpsample(aSnowDepthM, lats, lngs, 1).map((v) =>
    Math.max(0, Number((v * 100).toFixed(1)))
  );
  const cape = bilinearUpsample(aCape, lats, lngs, 0).map((v) => Math.max(0, v));
  const cin = bilinearUpsample(aCin, lats, lngs, 0).map((v) => Math.min(0, -Math.abs(v)));
  const cloudCover = bilinearUpsample(aCloud, lats, lngs, 0).map((v) => Math.max(0, Math.min(100, v)));
  const cloudCoverLow = bilinearUpsample(aCloudLow, lats, lngs, 0).map((v) => Math.max(0, Math.min(100, v)));
  const cloudCoverMid = bilinearUpsample(aCloudMid, lats, lngs, 0).map((v) => Math.max(0, Math.min(100, v)));
  const cloudCoverHigh = bilinearUpsample(aCloudHigh, lats, lngs, 0).map((v) => Math.max(0, Math.min(100, v)));
  const visKm = bilinearUpsample(aVisM, lats, lngs, 1).map((v) =>
    Number(Math.max(0.2, Math.min(24, v / 1000)).toFixed(1))
  );
  const pblHeight = bilinearUpsample(aPbl, lats, lngs, 0).map((v) => Math.max(80, v));
  const liftedIndex = bilinearUpsample(aLi, lats, lngs, 1);
  const sstC = bilinearUpsample(aSst, lats, lngs, 1);

  const [u10, v10] = windKmhDirToUV(
    bilinearUpsample(aWs10, lats, lngs, 1),
    bilinearUpsample(aWd10, lats, lngs, 0)
  );
  const gust10 = bilinearUpsample(aGust10, lats, lngs, 0);

  const [u925, v925] = windKmhDirToUV(
    bilinearUpsample(aWs925, lats, lngs, 1),
    bilinearUpsample(aWd925, lats, lngs, 0)
  );
  const [u850, v850] = windKmhDirToUV(
    bilinearUpsample(aWs850, lats, lngs, 1),
    bilinearUpsample(aWd850, lats, lngs, 0)
  );
  const [u700, v700] = windKmhDirToUV(
    bilinearUpsample(aWs700, lats, lngs, 1),
    bilinearUpsample(aWd700, lats, lngs, 0)
  );
  const [u500, v500] = windKmhDirToUV(
    bilinearUpsample(aWs500, lats, lngs, 1),
    bilinearUpsample(aWd500, lats, lngs, 0)
  );
  const [u300, v300] = windKmhDirToUV(
    bilinearUpsample(aWs300, lats, lngs, 1),
    bilinearUpsample(aWd300, lats, lngs, 0)
  );
  const [u250, v250] = windKmhDirToUV(
    bilinearUpsample(aWs250, lats, lngs, 1),
    bilinearUpsample(aWd250, lats, lngs, 0)
  );
  const u400 = u500.map((val, i) => Number((0.55 * val + 0.45 * u300[i]).toFixed(2)));
  const v400 = v500.map((val, i) => Number((0.55 * val + 0.45 * v300[i]).toFixed(2)));
  const u100 = u250.map((val) => Number((val * 0.62).toFixed(2)));
  const v100 = v250.map((val) => Number((val * 0.55).toFixed(2)));

  const h1000 = bilinearUpsample(aH1000, lats, lngs, 1);
  const h925 = bilinearUpsample(aH925, lats, lngs, 1);
  const h850 = bilinearUpsample(aH850, lats, lngs, 1);
  const h700 = bilinearUpsample(aH700, lats, lngs, 1);
  const h500 = bilinearUpsample(aH500, lats, lngs, 1);
  const h300 = bilinearUpsample(aH300, lats, lngs, 1);
  const h400 = h500.map((val, i) => Number((val + (h300[i] - val) * 0.45).toFixed(1)));
  const h250 = bilinearUpsample(aH250, lats, lngs, 1);
  const h100 = h250.map((val) => Number((val + 5850).toFixed(1)));

  const t925 = bilinearUpsample(aT925, lats, lngs, 1);
  const t850 = bilinearUpsample(aT850, lats, lngs, 1);
  const t700 = bilinearUpsample(aT700, lats, lngs, 1);
  const t500 = bilinearUpsample(aT500, lats, lngs, 1);
  const t300 = bilinearUpsample(aT300, lats, lngs, 1);
  const t400 = t500.map((val, i) => Number((0.5 * val + 0.5 * t300[i]).toFixed(1)));
  const t250 = bilinearUpsample(aT250, lats, lngs, 1);
  const t100 = t250.map((val) => Number((val - 4.5).toFixed(1)));

  const rh850 = bilinearUpsample(aRh850, lats, lngs, 0);
  const rh700 = bilinearUpsample(aRh700, lats, lngs, 0);
  const rh500 = bilinearUpsample(aRh500, lats, lngs, 0);

  const fzlM = temp2m.map((t2, i) =>
    computeFreezingLevelM(t2, t925[i], t850[i], t700[i], t500[i], h925[i], h850[i], h700[i], h500[i])
  );

  // Sum hourly precip & snowfall from hour 0 up to forecastHour where available
  const sampleCumulative = (field: string): number[] => {
    const startIdx = Math.max(0, tIdx - Math.max(0, forecastHour));
    const anchorSums = new Array<number>(ANCHOR_COORDS.length);
    for (let p = 0; p < ANCHOR_COORDS.length; p++) {
      const rawArr = run.hourlyByPoint[p]?.[field];
      if (!rawArr || !Array.isArray(rawArr)) {
        throw new Error(`Open-Meteo did not return ${field} for the requested forecast window.`);
      }
      let sum = 0;
      for (let ti = startIdx; ti <= tIdx; ti++) {
        const val = rawArr[ti];
        if (typeof val === 'number' && Number.isFinite(val)) {
          sum += Math.max(0, val);
        } else {
          throw new Error(`Open-Meteo did not return ${field} for the full forecast window.`);
        }
      }
      anchorSums[p] = sum;
    }
    return bilinearUpsample(anchorSums, lats, lngs, 1).map((v) => Math.max(0, v));
  };

  const sampleWindowSum = (field: string, hrsBack: number): number[] => {
    const startIdx = Math.max(0, tIdx - hrsBack + 1);
    const anchorSums = new Array<number>(ANCHOR_COORDS.length);
    for (let p = 0; p < ANCHOR_COORDS.length; p++) {
      const rawArr = run.hourlyByPoint[p]?.[field];
      if (!rawArr || !Array.isArray(rawArr)) {
        throw new Error(`Open-Meteo did not return ${field} for the requested forecast window.`);
      }
      let sum = 0;
      for (let ti = startIdx; ti <= tIdx; ti++) {
        const val = rawArr[ti];
        if (typeof val === 'number' && Number.isFinite(val)) {
          sum += Math.max(0, val);
        } else {
          throw new Error(`Open-Meteo did not return ${field} for the full forecast window.`);
        }
      }
      anchorSums[p] = sum;
    }
    return bilinearUpsample(
      anchorSums,
      lats,
      lngs,
      2
    ).map((v) => Math.max(0, v));
  };

  const precip3h = sampleWindowSum('precipitation', 3);
  const precipTotal = sampleCumulative('precipitation');
  const snowTotal = sampleCumulative('snowfall');

  const freezingRainTotalMm = precipTotal.map((p, i) =>
    temp2m[i] <= 0.3 && Math.max(t925[i], t850[i]) > 0.5 ? Number((p * 0.55).toFixed(1)) : 0
  );
  const icePelletsTotalMm = precipTotal.map((p, i) =>
    temp2m[i] <= -1.2 && Math.max(t925[i], t850[i]) > 0.2 ? Number((p * 0.42).toFixed(1)) : 0
  );

  const omega700 = bilinearUpsample(aOmega700, lats, lngs, 3);
  const omega500 = bilinearUpsample(aOmega500, lats, lngs, 3);

  const fArr = new Array<number>(nPts);
  for (let r = 0; r < rows; r++) {
    const f = coriolisF(lats[r]);
    for (let c = 0; c < cols; c++) fArr[r * cols + c] = f;
  }

  return {
    source: run.sourceKind === 'Fallback' ? 'Fallback/Cached' : 'Live',
    sourceKind: run.sourceKind,
    modelRunIso: run.modelRunIso,
    validIso,
    temp2m,
    dew2m,
    rh2m,
    mslp,
    precip1h,
    precip3h,
    precipTotal,
    snow1h,
    snowTotal,
    freezingRainTotalMm,
    icePelletsTotalMm,
    snowDepthCm,
    fzlM,
    cape,
    cin,
    cloudCover,
    cloudCoverLow,
    cloudCoverMid,
    cloudCoverHigh,
    pblHeight,
    liftedIndex,
    sstC,
    visKm,
    u10,
    v10,
    gust10,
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
    rh850,
    rh700,
    rh500,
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
    omega700,
    omega500,
    absVort850: computeRelVorticity(u850, v850).map((z, i) => z + fArr[i]),
    absVort700: computeRelVorticity(u700, v700).map((z, i) => z + fArr[i]),
    absVort500: computeRelVorticity(u500, v500).map((z, i) => z + fArr[i]),
    absVort250: computeRelVorticity(u250, v250).map((z, i) => z + fArr[i]),
    absVort100: computeRelVorticity(u100, v100).map((z, i) => z + fArr[i]),
  };
}
