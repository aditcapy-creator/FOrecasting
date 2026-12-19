import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  decodeFieldValues,
  decodeFieldValuesAsync,
  fetchIndex,
  fetchRecordBatch,
  findRecord,
  pairSpan,
  parseFields,
  parseGrid,
  parseProduct,
  splitMessages,
  type Grid,
  type IdxFetch,
  type IdxRecord,
  type ProductDefinition,
} from '@azohra/meteo.grib';
import { createNodeJ2kDecoder, createNodeJ2kDecoderPool } from '@azohra/meteo.grib/j2k-node';
import { isGribForecastHourSupported } from '../src/data/nwpCapabilities';
import { HRDPS_DYN_ISBL_LEVELS, HRDPS_ISBL_LEVELS } from '../src/data/hrdpsParameters';

const CACHE_TTL_MS = 45 * 60 * 1000;
const MAX_RANGE_BYTES = 32 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 22000;
const MAX_CONCURRENT_GRIB_DECODES = 4;
const MAX_MEMORY_BYTES = 384 * 1024 * 1024;
const MAX_DISK_CACHE_BYTES = 1536 * 1024 * 1024;
const CACHE_DIRECTORY = path.join(os.tmpdir(), 'fot-meteorological-services-grib-v1');
const require = createRequire(import.meta.url);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export type GribModel = 'gfs' | 'hrrr' | 'rrfs' | 'hrdps' | 'gdps' | 'nam-nest' | 'ecmwf';

interface EccodesHandle {
  getDouble(key: string): number;
  getDoubleArray(key: string): number[];
  delete(): void;
}

interface EccodesApi {
  openGrib(filePath: string): EccodesHandle;
}

const { createEccodes } = require('@meri-imperiumi/eccodes-wasm') as {
  createEccodes: () => Promise<EccodesApi>;
};

export class NwpUnavailableError extends Error {
  readonly unavailable = true;
  readonly classification: string;

  constructor(message: string, classification = 'MODEL_FIELD_UNAVAILABLE') {
    super(message);
    this.name = 'NwpUnavailableError';
    this.classification = classification;
  }
}

export class HrdpsUnavailableError extends NwpUnavailableError {
  constructor(message: string, classification = 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS') {
    super(message, classification);
    this.name = 'HrdpsUnavailableError';
  }
}

export interface GribGridRequest {
  model: GribModel;
  variable: string;
  level: string;
  forecast: string;
  hour: number;
  run?: string;
  stream?: 'hrdps' | 'weong';
  priority?: 'high' | 'low';
}

export interface GribGridMetadata {
  version: 1;
  model: GribModel;
  stream?: 'hrdps' | 'weong';
  run: string;
  forecastHour: number;
  variable: string;
  level: string;
  forecast: string;
  width: number;
  height: number;
  dataType: 'float32';
  byteOrder: 'little-endian';
  missingValue: number;
  product: ProductDefinition;
  grid: Grid;
  croppedToNorthAmerica: boolean;
}

export interface DecodedGribGrid {
  metadata: GribGridMetadata;
  values: Float32Array;
}

export interface GribTimingInfo {
  cache: 'hit-ram' | 'hit-disk' | 'coalesced' | 'miss';
  fetchMs: number;
  decodeMs: number;
  queueWaitMs: number;
}

interface InternalDecodeResult {
  grid: DecodedGribGrid;
  fetchMs: number;
  decodeMs: number;
}

interface MemoryCacheEntry extends DecodedGribGrid {
  cachedAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry>();
const inFlight = new Map<string, Promise<InternalDecodeResult>>();
const indexCache = new Map<string, { cachedAt: number; records: IdxRecord[] }>();
const indexInFlight = new Map<string, Promise<IdxRecord[]>>();
const ecmwfIndexCache = new Map<string, { cachedAt: number; records: EcmwfIndexRecord[] }>();
const ecmwfIndexInFlight = new Map<string, Promise<EcmwfIndexRecord[]>>();
let memoryCacheBytes = 0;
let diskMaintenance: Promise<void> = Promise.resolve();
let diskCacheBytes: number | undefined;
let j2kDecoderPromise: ReturnType<typeof createNodeJ2kDecoder> | undefined;
let j2kPoolPromise: ReturnType<typeof createNodeJ2kDecoderPool> | undefined;
let j2kPoolFailed = false;
let eccodesPromise: Promise<EccodesApi> | undefined;

async function getJ2kDecodeFn(): Promise<
  | { async: true; decode: (cs: Uint8Array) => ReturnType<Awaited<ReturnType<typeof createNodeJ2kDecoderPool>>['decode']> }
  | { async: false; decode: Awaited<ReturnType<typeof createNodeJ2kDecoder>> }
> {
  if (!j2kPoolFailed) {
    try {
      const poolSize = Math.min(4, Math.max(2, os.availableParallelism?.() ?? 4));
      const pool = await (j2kPoolPromise ??= createNodeJ2kDecoderPool({
        size: poolSize,
        codec: 'wasm',
      }));
      return { async: true, decode: (cs) => pool.decode(cs) };
    } catch (err) {
      j2kPoolFailed = true;
      j2kPoolPromise = undefined;
      console.warn('J2K WASM worker pool unavailable, falling back to single-thread decoder:', err);
    }
  }
  const single = await (j2kDecoderPromise ??= createNodeJ2kDecoder({ codec: 'wasm' }));
  return { async: false, decode: single };
}

interface GribDecodeJob<T> {
  priority: 'high' | 'low';
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

const gribDecodeQueue: GribDecodeJob<unknown>[] = [];
let activeGribDecodes = 0;

function drainGribDecodeQueue(): void {
  while (activeGribDecodes < MAX_CONCURRENT_GRIB_DECODES && gribDecodeQueue.length > 0) {
    let nextIdx = gribDecodeQueue.findIndex((job) => job.priority === 'high');
    if (nextIdx < 0) nextIdx = 0;
    const job = gribDecodeQueue.splice(nextIdx, 1)[0]!;
    activeGribDecodes += 1;
    void job
      .run()
      .then(
        (res) => job.resolve(res),
        (err) => job.reject(err),
      )
      .finally(() => {
        activeGribDecodes = Math.max(0, activeGribDecodes - 1);
        setImmediate(drainGribDecodeQueue);
      });
  }
}

function enqueueGribDecode<T>(priority: 'high' | 'low', run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    gribDecodeQueue.push({
      priority,
      run,
      resolve: resolve as (value: unknown) => void,
      reject,
    });
    drainGribDecodeQueue();
  });
}

interface EcmwfIndexRecord {
  param: string;
  levtype: string;
  levelist?: string;
  offset: number;
  length: number;
}

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

function runString(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const h = String(date.getUTCHours()).padStart(2, '0');
  return `${y}${m}${d}${h}`;
}

function recentRuns(model: GribModel, now = new Date()): string[] {
  if (model === 'nam-nest') {
    throw new Error('NAM Nest is retired; provide an archived run explicitly');
  }
  const publicationLagHours: Record<Exclude<GribModel, 'nam-nest'>, number> = {
    gfs: 4,
    hrrr: 2,
    rrfs: 2,
    // HRDPS forecast files are published later than the cycle timestamp.
    hrdps: 5,
    gdps: 4,
    ecmwf: 5,
  };
  const cycleInterval = model === 'gdps' ? 12 : 6;
  const candidate = new Date(now.getTime() - publicationLagHours[model] * 60 * 60 * 1000);
  candidate.setUTCHours(Math.floor(candidate.getUTCHours() / cycleInterval) * cycleInterval, 0, 0, 0);
  return [runString(candidate)];
}

export function getCurrentGribRun(model: Exclude<GribModel, 'nam-nest'>, now = new Date()): string {
  return recentRuns(model, now)[0];
}

function validateRun(run: string): string {
  if (!isValidGribRun(run)) throw new Error('run must be a valid UTC YYYYMMDDHH cycle');
  return run;
}

export function isValidGribRun(run: string): boolean {
  if (!/^\d{10}$/.test(run)) return false;
  const year = Number(run.slice(0, 4));
  const month = Number(run.slice(4, 6));
  const day = Number(run.slice(6, 8));
  const hour = Number(run.slice(8, 10));
  const parsed = new Date(Date.UTC(year, month - 1, day, hour));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day &&
    parsed.getUTCHours() === hour &&
    hour % 6 === 0
  );
}

export function isValidGribRunForModel(run: string, model: GribModel): boolean {
  if (!isValidGribRun(run)) return false;
  return model !== 'gdps' || Number(run.slice(8, 10)) % 12 === 0;
}

function noaaGribUrl(model: 'gfs' | 'hrrr' | 'rrfs' | 'nam-nest', run: string, hour: number): string {
  const date = run.slice(0, 8);
  const cycle = run.slice(8, 10);
  const forecast = String(hour).padStart(3, '0');
  if (model === 'gfs') {
    return `https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.${date}/${cycle}/atmos/gfs.t${cycle}z.pgrb2.0p25.f${forecast}`;
  }
  if (model === 'hrrr') {
    return `https://noaa-hrrr-bdp-pds.s3.amazonaws.com/hrrr.${date}/conus/hrrr.t${cycle}z.wrfprsf${String(hour).padStart(2, '0')}.grib2`;
  }
  if (model === 'rrfs') {
    return `https://nomads.ncep.noaa.gov/pub/data/nccf/com/rrfs/prod/rrfs.${date}/${cycle}/rrfs.t${cycle}z.pr.f${forecast}.conus.grib2`;
  }
  return `https://noaa-nam-pds.s3.amazonaws.com/nam.${date}/nam.t${cycle}z.conusnest.hiresf${String(hour).padStart(2, '0')}.tm00.grib2`;
}

const HRDPS_VARIABLES = new Set([
  'APCP', 'APCP-Accum1h', 'APCP-Accum3h', 'APCP-Accum6h',
  'ACPCP',
  'WEARN', 'WEARN-Accum1h', 'WEARN-Accum3h', 'WEARN-Accum6h',
  'WEAFR', 'WEAFR-Accum1h', 'WEAFR-Accum3h', 'WEAFR-Accum6h',
  'WEAPE', 'WEAPE-Accum1h', 'WEAPE-Accum3h', 'WEAPE-Accum6h',
  'WEASN', 'WEASN-Accum1h', 'WEASN-Accum3h', 'WEASN-Accum6h',
  'PTYPE', 'PRATE',
  'SNOD', 'SDEN', 'SDWE',
  'DEPR', 'DPT', 'TMP', 'RH', 'SPFH', 'DEN',
  'GUST', 'GUST-Max', 'GUST-Min', 'UGRD', 'VGRD', 'WDIR', 'WIND',
  'HGT', 'ABSV', 'VVEL',
  'PRES', 'PRMSL', 'TCDC', 'CWAT',
  'CAPE', 'LFTX', 'MU-VT-LI', 'SHWINX', 'SWEAT', 'HLCY', 'VWSH', 'HPBL',
  'WetBulbGlobeTemp', 'WCHIL', 'Humidex',
  'DLWRF', 'DSWRF', 'NLWRS', 'NSWRS', 'LHTFL', 'SHTFL', 'ULWRF', 'USWRF',
  'SOILW', 'SOILVIC', 'TSOIL', 'WTMP', 'VIS',
]);

const WEONG_VARIABLES = new Set([
  'TMP', 'DPT', 'WSPD', 'WDIR', 'GUST',
  'VISIFG', 'VISLFG', 'BLSN', 'PROBBLSN',
  'PROBPCPN', 'PROBRA', 'PROBSN', 'PROBFZRA', 'PROBPL', 'PROBDZ', 'PROBFZDZ', 'PROBSNSQ', 'PROBTSOCRNC',
  'PCPNTYPE', 'DMNTPCPNTYPE', 'SCNDPCPNTYPE', 'CHARPCPN', 'TPCPNINTSTI', 'HGTSNLVL', 'SKSTATE',
  'APCP', 'APCP-Accum1h', 'APCP-Accum3h',
  'WEARN', 'WEARN-Accum1h', 'WEARN-Accum3h',
  'WEAFR', 'WEAFR-Accum1h', 'WEAFR-Accum3h',
  'WEAPE', 'WEAPE-Accum1h', 'WEAPE-Accum3h',
  'WEASN', 'WEASN-Accum1h', 'WEASN-Accum3h',
]);

const HRDPS_ZERO_HOUR_UNAVAILABLE_VARS = new Set([
  'APCP', 'APCP-Accum1h', 'APCP-Accum3h', 'APCP-Accum6h',
  'ACPCP',
  'WEARN', 'WEARN-Accum1h', 'WEARN-Accum3h', 'WEARN-Accum6h',
  'WEAFR', 'WEAFR-Accum1h', 'WEAFR-Accum3h', 'WEAFR-Accum6h',
  'WEAPE', 'WEAPE-Accum1h', 'WEAPE-Accum3h', 'WEAPE-Accum6h',
  'WEASN', 'WEASN-Accum1h', 'WEASN-Accum3h', 'WEASN-Accum6h',
  'PTYPE', 'PRATE',
]);

const HRDPS_AGL_HEIGHTS = new Set([2, 10, 40, 80, 120]);
const HRDPS_ISBY_SLABS = new Set(['1000-500', '1000-850', '850-700']);

const GDPS_VARIABLES: Record<string, string> = {
  APCP: 'PrecipAmt',
  DPT: 'DewPointTemp',
  HGT: 'GeopotentialHeight',
  PRMSL: 'MeanSeaLevelPressure',
  RH: 'RelHum',
  SPFH: 'SpecHum',
  TMP: 'AirTemp',
  UGRD: 'UGRD',
  VGRD: 'VGRD',
};

function ecccVariable(model: 'hrdps' | 'gdps', variable: string, stream?: 'hrdps' | 'weong'): string {
  if (model === 'hrdps') {
    if (stream === 'weong') {
      if (WEONG_VARIABLES.has(variable)) return variable;
      throw new HrdpsUnavailableError(`Variable "${variable}" is not published in MSC_HRDPS-WEonG.`, 'WEONG_RAW');
    }
    if (HRDPS_VARIABLES.has(variable)) return variable;
    throw new HrdpsUnavailableError(`Variable "${variable}" is not published in continental MSC_HRDPS GRIB2.`);
  }
  if (model === 'gdps' && GDPS_VARIABLES[variable]) return GDPS_VARIABLES[variable];
  throw new Error(`Unsupported ${model.toUpperCase()} variable "${variable}"`);
}

function ecccLevel(model: 'hrdps' | 'gdps', level: string, variable: string): string {
  if (model === 'hrdps') {
    if (variable === 'PRMSL' && /^(?:surface|sfc|msl)$/i.test(level)) return 'MSL';
    if (/^MSL$/i.test(level)) return 'MSL';
    if (/^(?:surface|sfc)$/i.test(level)) return 'Sfc';
    if (/^EATM$/i.test(level) || /entire atmosphere/i.test(level)) {
      return variable === 'TCDC' ? 'Sfc' : 'EATM';
    }
    if (/^NTAT$/i.test(level)) return 'NTAT';
    if (/^DBS-0-(?:1|10)cm$/i.test(level)) return level;
    if (/^ETAL_6500$/i.test(level)) return 'ETAL_6500';
    const isby = level.match(/^ISBY-(\d+-\d+)$/i);
    if (isby) {
      if (!HRDPS_ISBY_SLABS.has(isby[1]!)) {
        throw new HrdpsUnavailableError(`ISBY thickness slab ${isby[1]} is not published on HRDPS.`);
      }
      return `ISBY-${isby[1]}`;
    }
    const agl = level.match(/^(?:AGL-)?(\d+)\s*(?:m(?: above ground)?)$/i);
    if (agl) {
      const meters = Number(agl[1]);
      if (!HRDPS_AGL_HEIGHTS.has(meters)) {
        throw new HrdpsUnavailableError(
          `${meters} m AGL is not published on HRDPS (only 2m, 10m, 40m, 80m, and 120m AGL are available).`,
        );
      }
      return `AGL-${meters}m`;
    }
    const pressure = level.match(/^(?:(?:ISBL_|IsbL-)?)(\d{1,4})(?:\s*(?:mb|hpa))?$/i);
    if (pressure && /(?:ISBL_|IsbL-|mb|hpa)/i.test(level)) {
      const pNum = Number(pressure[1]);
      if (variable === 'ABSV' || variable === 'VVEL') {
        if (!HRDPS_DYN_ISBL_LEVELS.includes(pNum)) {
          throw new HrdpsUnavailableError(
            `HRDPS ${variable} is only published at 1000, 850, 700, 500, and 250 mb (${pNum} mb unavailable).`,
          );
        }
      } else if (!HRDPS_ISBL_LEVELS.includes(pNum)) {
        throw new HrdpsUnavailableError(
          `${pNum} mb is not published on continental HRDPS 2.5 km ISBL levels.`,
        );
      }
      return `ISBL_${String(pNum).padStart(4, '0')}`;
    }
    throw new HrdpsUnavailableError(`Level "${level}" is not supported on HRDPS.`);
  }

  if (/^(?:surface|sfc)$/i.test(level)) return 'Sfc';
  const agl = level.match(/^(?:AGL-)?(\d+)\s*(?:m(?: above ground)?)$/i);
  if (agl) return `AGL-${Number(agl[1])}m`;
  const pressure = level.match(/^(?:(?:ISBL_|IsbL-)?)(\d{1,4})(?:\s*(?:mb|hpa))?$/i);
  if (pressure && /(?:ISBL_|IsbL-|mb|hpa)/i.test(level)) {
    const value = pressure[1].padStart(4, '0');
    return `IsbL-${value}`;
  }
  throw new Error(`Unsupported ${model.toUpperCase()} level "${level}"`);
}

function ecccGribUrl(model: 'hrdps' | 'gdps', request: GribGridRequest, run: string): string {
  const date = run.slice(0, 8);
  const cycle = run.slice(8, 10);
  const hour = String(request.hour).padStart(3, '0');
  const forecast = String(request.hour).padStart(3, '0');
  const variable = ecccVariable(model, request.variable, request.stream);
  if (model === 'hrdps') {
    if (request.stream === 'weong' && request.hour === 0) {
      throw new HrdpsUnavailableError(
        'MSC_HRDPS-WEonG files begin at PT001H and are unavailable at PT000H.',
        'WEONG_RAW',
      );
    }
    if (request.hour === 0 && HRDPS_ZERO_HOUR_UNAVAILABLE_VARS.has(variable)) {
      throw new HrdpsUnavailableError(
        `HRDPS ${variable} begins at PT001H and is unavailable at PT000H.`,
        'HRDPS_RAW',
      );
    }
    const accumMatch = variable.match(/-Accum(\d+)h$/);
    if (accumMatch && request.hour < Number(accumMatch[1])) {
      throw new HrdpsUnavailableError(
        `HRDPS ${variable} requires forecast hour >= ${accumMatch[1]}.`,
        'HRDPS_RAW',
      );
    }
  }
  const level = ecccLevel(model, request.level, variable);
  const product =
    model === 'hrdps'
      ? request.stream === 'weong'
        ? 'HRDPS-WEonG'
        : 'HRDPS'
      : 'GDPS';
  const folder =
    model === 'hrdps'
      ? 'model_hrdps/continental/2.5km'
      : 'model_gdps/15km';
  const grid = model === 'hrdps' ? 'RLatLon0.0225' : 'LatLon0.15';
  const filename = `${date}T${cycle}Z_MSC_${product}_${variable}_${level}_${grid}_PT${forecast}H.grib2`;
  return `https://dd.weather.gc.ca/${date}/WXO-DD/${folder}/${cycle}/${hour}/${filename}`;
}

function ecmwfGribUrl(run: string, hour: number): string {
  const date = run.slice(0, 8);
  const cycle = run.slice(8, 10);
  return `https://data.ecmwf.int/forecasts/${date}/${cycle}z/ifs/0p25/oper/${date}${cycle}0000-${hour}h-oper-fc.grib2`;
}

function ecmwfFieldSelector(variable: string, level: string): {
  param: string;
  levtype: string;
  levelist?: string;
} {
  const pressure = level.match(/^(\d+(?:\.\d+)?)\s*(?:mb|hpa)$/i);
  const levtype = pressure ? 'pl' : 'sfc';
  const levelist = pressure ? String(Number(pressure[1])) : undefined;
  const parameters: Record<string, { surface: string; pressure: string }> = {
    DPT: { surface: '2d', pressure: 'd' },
    HGT: { surface: 'z', pressure: 'gh' },
    RH: { surface: '2r', pressure: 'r' },
    SPFH: { surface: '2q', pressure: 'q' },
    TMP: { surface: '2t', pressure: 't' },
    UGRD: { surface: '10u', pressure: 'u' },
    VGRD: { surface: '10v', pressure: 'v' },
  };
  if (variable === 'PRMSL' && levtype === 'sfc') {
    return { param: 'msl', levtype };
  }
  if (variable === 'APCP' && levtype === 'sfc') {
    return { param: 'tp', levtype };
  }
  const selected = parameters[variable];
  if (!selected) throw new Error(`Unsupported ECMWF variable "${variable}"`);
  return {
    param: pressure ? selected.pressure : selected.surface,
    levtype,
    ...(levelist ? { levelist } : {}),
  };
}

const rangedFetch: IdxFetch = async (url, init) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let response: Response;
  try {
    const headers = { ...(init?.headers || {}) };
    const requestedRange = headers.Range;
    const openEndedRange = requestedRange?.match(/^bytes=(\d+)-$/);
    if (openEndedRange) {
      const start = Number(openEndedRange[1]);
      headers.Range = `bytes=${start}-${start + MAX_RANGE_BYTES - 1}`;
    }
    response = await fetch(url, { headers, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
  if (response.status !== (init?.headers?.Range ? 206 : 200)) clearTimeout(timer);

  const readBody = async <T>(reader: () => Promise<T>): Promise<T> => {
    try {
      const body = await reader();
      const byteLength =
        body instanceof ArrayBuffer ? body.byteLength : typeof body === 'string' ? body.length : 0;
      if (byteLength > MAX_RANGE_BYTES) {
        throw new Error(`GRIB upstream response exceeded ${MAX_RANGE_BYTES} bytes`);
      }
      return body;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    status: response.status,
    text: () => readBody(() => response.text()),
    arrayBuffer: () => readBody(() => response.arrayBuffer()),
  };
};

async function getIndex(url: string): Promise<IdxRecord[]> {
  const cached = indexCache.get(url);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    indexCache.delete(url);
    indexCache.set(url, cached);
    return cached.records;
  }
  const existing = indexInFlight.get(url);
  if (existing) return existing;
  const task = fetchIndex(rangedFetch, `${url}.idx`)
    .then((records) => {
      if (indexCache.size >= 256) {
        const oldest = indexCache.keys().next().value;
        if (oldest) indexCache.delete(oldest);
      }
      indexCache.set(url, { cachedAt: Date.now(), records });
      return records;
    })
    .finally(() => indexInFlight.delete(url));
  indexInFlight.set(url, task);
  return task;
}

async function getEcmwfIndex(url: string): Promise<EcmwfIndexRecord[]> {
  const cached = ecmwfIndexCache.get(url);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
    ecmwfIndexCache.delete(url);
    ecmwfIndexCache.set(url, cached);
    return cached.records;
  }
  const existing = ecmwfIndexInFlight.get(url);
  if (existing) return existing;
  const task = (async () => {
    const response = await rangedFetch(url.replace(/\.grib2$/i, '.index'));
    if (response.status !== 200) {
      throw new Error(`${url} index answered ${response.status}`);
    }
    const records = (await response.text())
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line): EcmwfIndexRecord => {
        const record = JSON.parse(line) as {
          param?: unknown;
          levtype?: unknown;
          levelist?: unknown;
          _offset?: unknown;
          _length?: unknown;
        };
        const offset = Number(record._offset);
        const length = Number(record._length);
        if (
          typeof record.param !== 'string' ||
          typeof record.levtype !== 'string' ||
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(length) ||
          offset < 0 ||
          length <= 0 ||
          length > MAX_RANGE_BYTES
        ) {
          throw new Error('ECMWF index contains an invalid field record');
        }
        return {
          param: record.param,
          levtype: record.levtype,
          ...(record.levelist === undefined ? {} : { levelist: String(record.levelist) }),
          offset,
          length,
        };
      });
    if (ecmwfIndexCache.size >= 256) {
      const oldest = ecmwfIndexCache.keys().next().value;
      if (oldest) ecmwfIndexCache.delete(oldest);
    }
    ecmwfIndexCache.set(url, { cachedAt: Date.now(), records });
    return records;
  })().finally(() => ecmwfIndexInFlight.delete(url));
  ecmwfIndexInFlight.set(url, task);
  return task;
}

async function fetchWholeGrib(url: string): Promise<Uint8Array> {
  const response = await rangedFetch(url);
  if (response.status !== 200) throw new Error(`${url} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 20) throw new Error(`${url} returned a truncated GRIB2 field`);
  return bytes;
}

function findEcmwfRecord(
  records: EcmwfIndexRecord[],
  selector: ReturnType<typeof ecmwfFieldSelector>,
): EcmwfIndexRecord {
  const record = records.find(
    (candidate) =>
      candidate.param === selector.param &&
      candidate.levtype === selector.levtype &&
      candidate.levelist === selector.levelist,
  );
  if (!record) {
    const missing = new Error(
      `ECMWF index does not contain ${selector.param}:${selector.levtype}:${selector.levelist ?? 'surface'}`,
    );
    missing.name = 'MissingRecordError';
    throw missing;
  }
  return record;
}

function normalizeLongitude(lng: number): number {
  return ((lng + 180) % 360 + 360) % 360 - 180;
}

function float32Values(values: Float64Array): Float32Array {
  const output = new Float32Array(values.length);
  for (let index = 0; index < values.length; index++) output[index] = values[index];
  return output;
}

let eccodesSupportedCached: boolean | undefined;

export function isEccodesWasmSupported(): boolean {
  if (eccodesSupportedCached !== undefined) return eccodesSupportedCached;
  try {
    const entryPath = require.resolve('@meri-imperiumi/eccodes-wasm');
    const wasmPath = path.join(path.dirname(entryPath), 'build', 'eccodes', 'eccodes.wasm');
    const wasmBytes = readFileSync(wasmPath);
    eccodesSupportedCached = WebAssembly.validate(wasmBytes);
  } catch {
    eccodesSupportedCached = false;
  }
  return eccodesSupportedCached;
}

async function decodeWithEccodesWasm(bytes: Uint8Array): Promise<{
  values: Float64Array;
  missingValue: number;
}> {
  if (!isEccodesWasmSupported()) {
    throw new HrdpsUnavailableError(
      'ECMWF GRIB2 (DRT 5.42 CCSDS) decoding requires a WebAssembly runtime supporting table64/memory64, which is unavailable on this Node.js version.',
      'RUNTIME_UNSUPPORTED',
    );
  }
  const filename = path.join(CACHE_DIRECTORY, `ecmwf-${randomUUID()}.grib2`);
  let handle: EccodesHandle | undefined;
  let fileCreated = false;
  try {
    await mkdir(CACHE_DIRECTORY, { recursive: true });
    fileCreated = true;
    await writeFile(filename, bytes);
    const eccodes = await (eccodesPromise ??= createEccodes());
    handle = eccodes.openGrib(filename);
    return {
      values: Float64Array.from(handle.getDoubleArray('values')),
      missingValue: handle.getDouble('missingValue'),
    };
  } finally {
    try {
      handle?.delete();
    } finally {
      if (fileCreated) {
        try {
          await unlink(filename);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            console.error('Could not remove temporary ECMWF GRIB file:', error);
          }
        }
      }
    }
  }
}

function cropGfsToNorthAmerica(
  source: Float64Array,
  grid: Grid,
): { values: Float32Array; grid: Grid; cropped: boolean } {
  if (grid.kind !== 'latlon') {
    return { values: float32Values(source), grid, cropped: false };
  }
  if (grid.jPointsAreConsecutive || grid.alternativeRowScanning) {
    throw new Error('Regular lat-lon grid scan layout is not supported for North America cropping');
  }
  if (source.length !== grid.ni * grid.nj) {
    throw new Error(`GRIB grid has ${source.length} values, expected ${grid.ni * grid.nj}`);
  }

  const rows: Array<{ index: number; latitude: number }> = [];
  for (let row = 0; row < grid.nj; row++) {
    const latitude =
      grid.latitudeOfFirstGridPoint +
      (grid.jScansPositively ? 1 : -1) * row * grid.jDirectionIncrement;
    if (latitude >= 10 && latitude <= 85) rows.push({ index: row, latitude });
  }
  const columns: Array<{ index: number; longitude: number }> = [];
  for (let column = 0; column < grid.ni; column++) {
    const longitude = normalizeLongitude(
      grid.longitudeOfFirstGridPoint +
        (grid.iScansNegatively ? -1 : 1) * column * grid.iDirectionIncrement,
    );
    if (longitude >= -170 && longitude <= -40) columns.push({ index: column, longitude });
  }
  if (rows.length === 0 || columns.length === 0) {
    throw new Error('GFS grid does not intersect the configured North America extent');
  }

  const output = new Float32Array(rows.length * columns.length);
  for (let row = 0; row < rows.length; row++) {
    const sourceRowOffset = rows[row].index * grid.ni;
    const targetRowOffset = row * columns.length;
    for (let column = 0; column < columns.length; column++) {
      output[targetRowOffset + column] = source[sourceRowOffset + columns[column].index];
    }
  }

  const firstRow = rows[0];
  const lastRow = rows[rows.length - 1];
  const firstColumn = columns[0];
  const lastColumn = columns[columns.length - 1];
  return {
    values: output,
    grid: {
      ...grid,
      ni: columns.length,
      nj: rows.length,
      numberOfDataPoints: output.length,
      latitudeOfFirstGridPoint: firstRow.latitude,
      latitudeOfLastGridPoint: lastRow.latitude,
      longitudeOfFirstGridPoint: firstColumn.longitude,
      longitudeOfLastGridPoint: lastColumn.longitude,
    },
    cropped: true,
  };
}

export function downsampleDecodedGribGrid(
  grid: DecodedGribGrid,
  maxValues = 1_000_000,
): DecodedGribGrid {
  const { metadata } = grid;
  const sourceGrid = metadata.grid;
  const sourceCount = metadata.width * metadata.height;
  if (
    !Number.isInteger(maxValues) ||
    maxValues <= 0 ||
    grid.values.length !== sourceCount
  ) {
    throw new Error('Cannot downsample a GRIB grid with invalid dimensions');
  }
  if (sourceCount <= maxValues || sourceGrid.jPointsAreConsecutive || sourceGrid.alternativeRowScanning) {
    return grid;
  }

  const stride = Math.ceil(Math.sqrt(sourceCount / maxValues));
  const width = Math.ceil(metadata.width / stride);
  const height = Math.ceil(metadata.height / stride);
  const values = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    const sourceRow = row * stride;
    for (let column = 0; column < width; column += 1) {
      const sourceColumn = column * stride;
      values[row * width + column] = grid.values[sourceRow * metadata.width + sourceColumn];
    }
  }

  const lastSourceRow = (height - 1) * stride;
  const lastSourceColumn = (width - 1) * stride;
  const sampledGrid: Grid =
    sourceGrid.kind === 'lambert'
      ? {
          ...sourceGrid,
          ni: width,
          nj: height,
          numberOfDataPoints: values.length,
          dxM: sourceGrid.dxM * stride,
          dyM: sourceGrid.dyM * stride,
        }
      : {
          ...sourceGrid,
          ni: width,
          nj: height,
          numberOfDataPoints: values.length,
          iDirectionIncrement: sourceGrid.iDirectionIncrement * stride,
          jDirectionIncrement: sourceGrid.jDirectionIncrement * stride,
          latitudeOfLastGridPoint:
            sourceGrid.latitudeOfFirstGridPoint +
            (sourceGrid.jScansPositively ? 1 : -1) *
              lastSourceRow *
              sourceGrid.jDirectionIncrement,
          longitudeOfLastGridPoint: normalizeLongitude(
            sourceGrid.longitudeOfFirstGridPoint +
              (sourceGrid.iScansNegatively ? -1 : 1) *
                lastSourceColumn *
                sourceGrid.iDirectionIncrement,
          ),
        };

  return {
    metadata: {
      ...metadata,
      width,
      height,
      grid: sampledGrid,
    },
    values,
  };
}

function cachePath(key: string): string {
  return path.join(CACHE_DIRECTORY, `${hashKey(key)}.bin`);
}

function encodeBinaryGrid(grid: DecodedGribGrid): Buffer {
  const metadata = Buffer.from(JSON.stringify(grid.metadata), 'utf8');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(metadata.length, 0);
  let values: Buffer;
  if (IS_LITTLE_ENDIAN) {
    values = Buffer.from(grid.values.buffer, grid.values.byteOffset, grid.values.byteLength);
  } else {
    values = Buffer.allocUnsafe(grid.values.length * Float32Array.BYTES_PER_ELEMENT);
    for (let index = 0; index < grid.values.length; index++) {
      values.writeFloatLE(grid.values[index], index * Float32Array.BYTES_PER_ELEMENT);
    }
  }
  return Buffer.concat([header, metadata, values]);
}

export function encodeCompactRasterGrid(grid: DecodedGribGrid, maxValues = 500_000): Buffer {
  const sampled = downsampleDecodedGribGrid(grid, maxValues);
  const src = sampled.values;
  const count = src.length;
  const missingValue = sampled.metadata.missingValue;

  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const v = src[i]!;
    if (v !== missingValue && Number.isFinite(v)) {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 0;
  }

  const span = maxVal - minVal;
  const scale = span > 1e-9 ? 65534 / span : 0;
  const planes = Buffer.allocUnsafe(count * 2);
  let prev = 0;
  for (let i = 0; i < count; i += 1) {
    const v = src[i]!;
    let q: number;
    if (v === missingValue || !Number.isFinite(v)) {
      q = 65535;
    } else if (scale === 0) {
      q = 0;
    } else {
      q = Math.max(0, Math.min(65534, Math.round((v - minVal) * scale)));
    }
    const delta = (q - prev) & 0xffff;
    prev = q;
    planes[i] = delta & 0xff;
    planes[count + i] = delta >>> 8;
  }

  const metadata = Buffer.from(
    JSON.stringify({
      ...sampled.metadata,
      version: 2,
      dataType: 'uint16-delta-planes',
      quantMin: minVal,
      quantMax: maxVal,
    }),
    'utf8',
  );
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(metadata.length, 0);
  return Buffer.concat([header, metadata, planes]);
}

function decodeBinaryGrid(buffer: Buffer): DecodedGribGrid {
  if (buffer.length < 4) throw new Error('GRIB cache entry is truncated');
  const metadataLength = buffer.readUInt32BE(0);
  const valuesOffset = 4 + metadataLength;
  if (metadataLength === 0 || valuesOffset > buffer.length || (buffer.length - valuesOffset) % 4 !== 0) {
    throw new Error('GRIB cache entry has invalid binary framing');
  }
  const metadata = JSON.parse(buffer.toString('utf8', 4, valuesOffset)) as GribGridMetadata;
  const count = (buffer.length - valuesOffset) / 4;
  let values: Float32Array;
  if (IS_LITTLE_ENDIAN) {
    const rawSlice = buffer.subarray(valuesOffset);
    const aligned = Buffer.allocUnsafe(rawSlice.byteLength);
    rawSlice.copy(aligned);
    values = new Float32Array(aligned.buffer, aligned.byteOffset, count);
  } else {
    values = new Float32Array(count);
    for (let index = 0; index < count; index++) {
      values[index] = buffer.readFloatLE(valuesOffset + index * 4);
    }
  }
  if (values.length !== metadata.width * metadata.height) {
    throw new Error('GRIB cache entry grid dimensions do not match its values');
  }
  return { metadata, values };
}

function remember(key: string, grid: DecodedGribGrid): void {
  const old = memoryCache.get(key);
  if (old) memoryCacheBytes -= old.values.byteLength;
  memoryCache.set(key, { ...grid, cachedAt: Date.now() });
  memoryCacheBytes += grid.values.byteLength;
  while (memoryCacheBytes > MAX_MEMORY_BYTES && memoryCache.size > 1) {
    const oldestKey = memoryCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = memoryCache.get(oldestKey);
    memoryCache.delete(oldestKey);
    if (oldest) memoryCacheBytes -= oldest.values.byteLength;
  }
}

async function readDiskCache(key: string): Promise<DecodedGribGrid | null> {
  const filename = cachePath(key);
  let fileInfo;
  try {
    fileInfo = await stat(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (Date.now() - fileInfo.mtimeMs >= CACHE_TTL_MS) {
    await unlink(filename);
    return null;
  }
  const contents = await readFile(filename);
  let grid: DecodedGribGrid;
  try {
    grid = decodeBinaryGrid(contents);
  } catch (error) {
    console.warn('Discarding invalid GRIB disk cache entry:', error);
    await unlink(filename);
    return null;
  }
  remember(key, grid);
  return grid;
}

async function writeDiskCache(key: string, grid: DecodedGribGrid): Promise<void> {
  const task = diskMaintenance.then(async () => {
    await mkdir(CACHE_DIRECTORY, { recursive: true });
    const filename = cachePath(key);
    const temporary = `${filename}.${process.pid}.${Date.now()}.tmp`;
    const encoded = encodeBinaryGrid(grid);
    let previousSize = 0;
    try {
      previousSize = (await stat(filename)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      await writeFile(temporary, encoded);
      await rename(temporary, filename);
    } catch (error) {
      try {
        await unlink(temporary);
      } catch (cleanupError) {
        console.error('Could not remove temporary GRIB cache file:', cleanupError);
      }
      throw error;
    }
    if (diskCacheBytes === undefined) {
      diskCacheBytes = await trimDiskCacheFiles();
    } else {
      diskCacheBytes = Math.max(0, diskCacheBytes - previousSize + encoded.byteLength);
      if (diskCacheBytes > MAX_DISK_CACHE_BYTES) {
        diskCacheBytes = await trimDiskCacheFiles();
      }
    }
  });
  diskMaintenance = task.then(
    () => undefined,
    () => undefined,
  );
  await task;
}

async function trimDiskCacheFiles(): Promise<number> {
  const entries = await readdir(CACHE_DIRECTORY, { withFileTypes: true });
  const files: Array<{ filename: string; size: number; modifiedAt: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
    const filename = path.join(CACHE_DIRECTORY, entry.name);
    const info = await stat(filename);
    files.push({ filename, size: info.size, modifiedAt: info.mtimeMs });
  }
  let totalBytes = files.reduce((total, file) => total + file.size, 0);
  if (totalBytes <= MAX_DISK_CACHE_BYTES) return totalBytes;
  files.sort((a, b) => a.modifiedAt - b.modifiedAt);
  for (const file of files) {
    if (totalBytes <= MAX_DISK_CACHE_BYTES) break;
    try {
      await unlink(file.filename);
      totalBytes -= file.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return totalBytes;
}

function indexRecordForField(
  records: IdxRecord[],
  selected: IdxRecord,
  fields: ReturnType<typeof parseFields>,
): number {
  const siblings = records.filter((record) => record.offset === selected.offset);
  if (siblings.length !== fields.length) {
    if (fields.length === 1 && siblings.length === 1) return 0;
    throw new Error(
      `GRIB index has ${siblings.length} subrecords at byte ${selected.offset}, but the message has ${fields.length} fields`,
    );
  }
  const fieldIndex = siblings.indexOf(selected);
  if (fieldIndex < 0 || fieldIndex >= fields.length) {
    throw new Error('Could not map the selected .idx record to its GRIB subfield');
  }
  return fieldIndex;
}

async function decodeGridBytes(
  bytes: Uint8Array,
  request: GribGridRequest,
  run: string,
  fieldIndex = 0,
): Promise<DecodedGribGrid> {
  if (bytes.length < 20 || bytes.length > MAX_RANGE_BYTES) {
    throw new Error(`Invalid GRIB bytes returned for ${request.variable}:${request.level}`);
  }
  const messages = splitMessages(bytes);
  if (messages.length !== 1) {
    throw new Error(`Expected one GRIB2 message for ${request.variable}:${request.level}`);
  }
  const fields = parseFields(messages[0]);
  if ((request.model === 'hrdps' || request.model === 'gdps' || request.model === 'ecmwf') && fields.length !== 1) {
    throw new Error(`${request.model.toUpperCase()} field file did not contain exactly one GRIB field`);
  }
  const field = fields[fieldIndex];
  if (!field) throw new Error('Selected GRIB subfield is missing');
  const product = parseProduct(field.section4);
  const dataRepresentationTemplate = (field.section5[9] << 8) | field.section5[10];
  const nativeGrid = parseGrid(field.section3);
  let decoded;
  if (dataRepresentationTemplate === 42 && request.model === 'ecmwf') {
    decoded = await decodeWithEccodesWasm(bytes);
  } else if (dataRepresentationTemplate === 40) {
    const j2k = await getJ2kDecodeFn();
    if (j2k.async) {
      decoded = await decodeFieldValuesAsync(field, { decodeJ2k: j2k.decode });
    } else {
      await new Promise<void>((resolve) => setImmediate(resolve));
      decoded = decodeFieldValues(field, { decodeJ2k: j2k.decode });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } else {
    decoded = decodeFieldValues(field);
  }
  if (decoded.values.length !== nativeGrid.ni * nativeGrid.nj) {
    throw new Error(
      `GRIB grid has ${decoded.values.length} values, expected ${nativeGrid.ni * nativeGrid.nj}`,
    );
  }
  const regional =
    request.model === 'gfs' || request.model === 'gdps' || request.model === 'ecmwf'
      ? cropGfsToNorthAmerica(decoded.values, nativeGrid)
      : { values: float32Values(decoded.values), grid: nativeGrid, cropped: false };
  const metadata: GribGridMetadata = {
    version: 1,
    model: request.model,
    ...(request.stream ? { stream: request.stream } : {}),
    run,
    forecastHour: request.hour,
    variable: request.variable,
    level: request.level,
    forecast: request.forecast,
    width: regional.grid.ni,
    height: regional.grid.nj,
    dataType: 'float32',
    byteOrder: 'little-endian',
    missingValue: decoded.missingValue,
    product,
    grid: regional.grid,
    croppedToNorthAmerica: regional.cropped,
  };
  return { metadata, values: regional.values };
}

async function fetchNoaaField(request: GribGridRequest, run: string): Promise<DecodedGribGrid> {
  const model = request.model as 'gfs' | 'hrrr' | 'rrfs' | 'nam-nest';
  const url = noaaGribUrl(model, run, request.hour);
  const records = await getIndex(url);
  const selected = findRecord(records, request.variable, request.level, request.forecast);
  const siblings = records.filter((record) => record.offset === selected.offset);
  const recordSpan =
    siblings.length > 1
      ? siblings.reduce((longest, record) => pairSpan(longest, record))
      : selected;
  if (recordSpan.length !== undefined && recordSpan.length > MAX_RANGE_BYTES) {
    throw new Error(`GRIB field exceeds the ${MAX_RANGE_BYTES}-byte range limit`);
  }
  const recordBytes = await fetchRecordBatch(rangedFetch, url, [recordSpan], {
    concurrency: 1,
    maxSpanBytes: MAX_RANGE_BYTES,
  });
  const bytes = recordBytes.get(recordSpan);
  if (!bytes) throw new Error(`No GRIB byte range returned for ${request.variable}:${request.level}`);
  const messages = splitMessages(bytes);
  if (messages.length !== 1) {
    throw new Error(`Expected one GRIB2 message for ${request.variable}:${request.level}`);
  }
  const fields = parseFields(messages[0]);
  const fieldIndex = indexRecordForField(records, selected, fields);
  return decodeGridBytes(bytes, request, run, fieldIndex);
}

async function fetchEcccField(request: GribGridRequest, run: string): Promise<DecodedGribGrid> {
  const url = ecccGribUrl(request.model as 'hrdps' | 'gdps', request, run);
  return decodeGridBytes(await fetchWholeGrib(url), request, run);
}

async function fetchEcmwfField(request: GribGridRequest, run: string): Promise<DecodedGribGrid> {
  const url = ecmwfGribUrl(run, request.hour);
  const selector = ecmwfFieldSelector(request.variable, request.level);
  const selected = findEcmwfRecord(await getEcmwfIndex(url), selector);
  const record: IdxRecord = {
    variable: selected.param,
    level: selected.levelist ?? selected.levtype,
    forecast: request.forecast,
    offset: selected.offset,
    length: selected.length,
  };
  const recordBytes = await fetchRecordBatch(rangedFetch, url, [record], {
    concurrency: 1,
    maxSpanBytes: MAX_RANGE_BYTES,
  });
  const bytes = recordBytes.get(record);
  if (!bytes) throw new Error(`No ECMWF byte range returned for ${request.variable}:${request.level}`);
  return decodeGridBytes(bytes, request, run);
}

async function decodeFromRunTimed(
  request: GribGridRequest,
  run: string,
): Promise<InternalDecodeResult> {
  if (request.model === 'hrdps' || request.model === 'gdps') {
    const url = ecccGribUrl(request.model, request, run);
    const tFetch0 = performance.now();
    const bytes = await fetchWholeGrib(url);
    const fetchMs = performance.now() - tFetch0;
    const tDec0 = performance.now();
    const grid = await decodeGridBytes(bytes, request, run);
    const decodeMs = performance.now() - tDec0;
    return { grid, fetchMs, decodeMs };
  }
  if (request.model === 'ecmwf') {
    const url = ecmwfGribUrl(run, request.hour);
    const tFetch0 = performance.now();
    const selector = ecmwfFieldSelector(request.variable, request.level);
    const selected = findEcmwfRecord(await getEcmwfIndex(url), selector);
    const record: IdxRecord = {
      variable: selected.param,
      level: selected.levelist ?? selected.levtype,
      forecast: request.forecast,
      offset: selected.offset,
      length: selected.length,
    };
    const recordBytes = await fetchRecordBatch(rangedFetch, url, [record], {
      concurrency: 1,
      maxSpanBytes: MAX_RANGE_BYTES,
    });
    const bytes = recordBytes.get(record);
    const fetchMs = performance.now() - tFetch0;
    if (!bytes) throw new Error(`No ECMWF byte range returned for ${request.variable}:${request.level}`);
    const tDec0 = performance.now();
    const grid = await decodeGridBytes(bytes, request, run);
    const decodeMs = performance.now() - tDec0;
    return { grid, fetchMs, decodeMs };
  }
  const model = request.model as 'gfs' | 'hrrr' | 'rrfs' | 'nam-nest';
  const url = noaaGribUrl(model, run, request.hour);
  const tFetch0 = performance.now();
  const records = await getIndex(url);
  const selected = findRecord(records, request.variable, request.level, request.forecast);
  const siblings = records.filter((record) => record.offset === selected.offset);
  const recordSpan =
    siblings.length > 1
      ? siblings.reduce((longest, record) => pairSpan(longest, record))
      : selected;
  if (recordSpan.length !== undefined && recordSpan.length > MAX_RANGE_BYTES) {
    throw new Error(`GRIB field exceeds the ${MAX_RANGE_BYTES}-byte range limit`);
  }
  const recordBytes = await fetchRecordBatch(rangedFetch, url, [recordSpan], {
    concurrency: 1,
    maxSpanBytes: MAX_RANGE_BYTES,
  });
  const bytes = recordBytes.get(recordSpan);
  const fetchMs = performance.now() - tFetch0;
  if (!bytes) throw new Error(`No GRIB byte range returned for ${request.variable}:${request.level}`);
  const tDec0 = performance.now();
  const messages = splitMessages(bytes);
  if (messages.length !== 1) {
    throw new Error(`Expected one GRIB2 message for ${request.variable}:${request.level}`);
  }
  const fields = parseFields(messages[0]);
  const fieldIndex = indexRecordForField(records, selected, fields);
  const grid = await decodeGridBytes(bytes, request, run, fieldIndex);
  const decodeMs = performance.now() - tDec0;
  return { grid, fetchMs, decodeMs };
}

export async function getDecodedGribGridWithTiming(
  request: GribGridRequest,
): Promise<{ grid: DecodedGribGrid; timing: GribTimingInfo }> {
  if (request.model === 'nam-nest' && !request.run) {
    throw new Error('NAM Nest is retired; provide an archived run explicitly');
  }
  if (request.run && !isValidGribRunForModel(request.run, request.model)) {
    throw new Error(`Invalid ${request.model.toUpperCase()} run cycle "${request.run}"`);
  }
  if (!isGribForecastHourSupported(request.model, request.hour)) {
    throw new Error(`Forecast hour ${request.hour} is not available for ${request.model.toUpperCase()}`);
  }
  const runs = request.run
    ? [request.run]
    : recentRuns(request.model);
  let lastError: unknown;
  for (const run of runs) {
    const key = [
      request.model,
      request.stream || 'default',
      run,
      request.hour,
      request.variable,
      request.level,
      request.forecast,
    ].join('|');
    const cached = memoryCache.get(key);
    if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
      memoryCache.delete(key);
      memoryCache.set(key, cached);
      return {
        grid: { metadata: cached.metadata, values: cached.values },
        timing: { cache: 'hit-ram', fetchMs: 0, decodeMs: 0, queueWaitMs: 0 },
      };
    }

    // Check single-flight in-flight map BEFORE disk read so duplicate requests share one fetch/decode
    const existing = inFlight.get(key);
    if (existing) {
      const tWait0 = performance.now();
      const result = await existing;
      return {
        grid: result.grid,
        timing: {
          cache: 'coalesced',
          fetchMs: result.fetchMs,
          decodeMs: result.decodeMs,
          queueWaitMs: performance.now() - tWait0,
        },
      };
    }

    const tDisk0 = performance.now();
    const diskCached = await readDiskCache(key);
    if (diskCached) {
      return {
        grid: diskCached,
        timing: { cache: 'hit-disk', fetchMs: 0, decodeMs: performance.now() - tDisk0, queueWaitMs: 0 },
      };
    }

    let task = inFlight.get(key);
    let wasCoalesced = Boolean(task);
    let queueWaitMs = 0;
    if (!task) {
      const priority = request.priority || 'high';
      const tEnq0 = performance.now();
      task = enqueueGribDecode(priority, async () => {
        queueWaitMs = performance.now() - tEnq0;
        return decodeFromRunTimed(request, run);
      })
        .then((res) => {
          remember(key, res.grid);
          void writeDiskCache(key, res.grid).catch(() => undefined);
          return res;
        })
        .finally(() => inFlight.delete(key));
      inFlight.set(key, task);
    }
    try {
      const res = await task;
      return {
        grid: res.grid,
        timing: {
          cache: wasCoalesced ? 'coalesced' : 'miss',
          fetchMs: res.fetchMs,
          decodeMs: res.decodeMs,
          queueWaitMs,
        },
      };
    } catch (error) {
      lastError = error;
      if (error instanceof NwpUnavailableError) {
        throw error;
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (
        (error instanceof Error && error.name === 'MissingRecordError') ||
        /\bis not in the GRIB index\b/i.test(errorMessage) ||
        /\banswered 404\b/i.test(errorMessage)
      ) {
        throw new NwpUnavailableError(
          `${request.model.toUpperCase()} ${run} F${String(request.hour).padStart(3, '0')} unavailable: ${errorMessage}`,
        );
      }
      throw error instanceof Error
        ? new Error(`${request.model.toUpperCase()} ${run} F${String(request.hour).padStart(3, '0')} unavailable: ${error.message}`, { cause: error })
        : error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No current model run is available');
}

export async function getDecodedGribGrid(
  request: GribGridRequest,
): Promise<DecodedGribGrid> {
  const { grid } = await getDecodedGribGridWithTiming(request);
  return grid;
}

const NATIVE_BUCKET_VARS = new Set(['APCP', 'WEARN', 'WEAFR', 'WEAPE', 'WEASN']);

export async function getHrdpsAccumulationDeltaGrid(
  request: GribGridRequest,
  window: string,
): Promise<{
  grid: DecodedGribGrid;
  rule: 'cumulative_delta' | 'interval_bucket';
  startHour: number;
  endHour: number;
}> {
  if (request.model !== 'hrdps') {
    throw new Error('getHrdpsAccumulationDeltaGrid is only valid for HRDPS');
  }
  if (window === '120h' || window === '240h' || window === '1w') {
    throw new HrdpsUnavailableError(
      `Accumulation window ${window} exceeds continental HRDPS 48h horizon.`,
    );
  }
  const endHour = request.hour;
  if (endHour <= 0) {
    throw new HrdpsUnavailableError(
      `HRDPS ${request.variable} accumulation begins at PT001H and is unavailable at PT000H.`,
      'HRDPS_RAW',
    );
  }

  if (window === 'total' || window === 'qpfTotal' || window === 'default' || window === 'qpf') {
    const grid = await getDecodedGribGrid(request);
    return { grid, rule: 'cumulative_delta', startHour: 0, endHour };
  }

  const windowMatch = window.match(/^(\d+)h$/i);
  if (!windowMatch) {
    const grid = await getDecodedGribGrid(request);
    return { grid, rule: 'cumulative_delta', startHour: 0, endHour };
  }

  const windowHours = Number(windowMatch[1]);
  if (!Number.isFinite(windowHours) || windowHours <= 0 || windowHours > 48) {
    throw new HrdpsUnavailableError(
      `Accumulation window ${window} is unavailable on HRDPS.`,
    );
  }

  const startHour = Math.max(0, endHour - windowHours);

  // Native 1h bucket optimization when requesting 1h interval for supported ECCC precip/winter fields
  if (windowHours === 1 && NATIVE_BUCKET_VARS.has(request.variable)) {
    const bucketGrid = await getDecodedGribGrid({
      ...request,
      variable: `${request.variable}-Accum1h`,
    });
    return { grid: bucketGrid, rule: 'interval_bucket', startHour: endHour - 1, endHour };
  }

  if (startHour === 0) {
    const endGrid = await getDecodedGribGrid(request);
    return { grid: endGrid, rule: 'cumulative_delta', startHour: 0, endHour };
  }

  const [endGrid, startGrid] = await Promise.all([
    getDecodedGribGrid({ ...request, hour: endHour }),
    getDecodedGribGrid({ ...request, hour: startHour }),
  ]);

  if (
    endGrid.values.length !== startGrid.values.length ||
    endGrid.metadata.run !== startGrid.metadata.run
  ) {
    throw new Error(`HRDPS ${request.variable} delta grids for F${endHour}-F${startHour} are misaligned`);
  }

  const deltaValues = new Float32Array(endGrid.values.length);
  const missEnd = endGrid.metadata.missingValue;
  const missStart = startGrid.metadata.missingValue;
  for (let i = 0; i < deltaValues.length; i += 1) {
    const vEnd = endGrid.values[i]!;
    const vStart = startGrid.values[i]!;
    if (
      !Number.isFinite(vEnd) ||
      !Number.isFinite(vStart) ||
      vEnd === missEnd ||
      vStart === missStart
    ) {
      deltaValues[i] = missEnd;
    } else {
      deltaValues[i] = Math.max(0, vEnd - vStart);
    }
  }

  return {
    grid: {
      metadata: endGrid.metadata,
      values: deltaValues,
    },
    rule: 'cumulative_delta',
    startHour,
    endHour,
  };
}

export { encodeBinaryGrid };
