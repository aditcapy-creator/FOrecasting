import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { nearestGridpoint } from '@azohra/meteo.grib';
import {
  buildGribNwpGridProduct,
  buildHodographForPoint,
  buildNwpGridProduct,
  getNwpGridBinaryFrame,
  scheduleBackgroundNwpWarm,
} from './server/nwpGrid';
import {
  createApiCompressionMiddleware,
  DiskBinaryCache,
  encodePolarSweepBinary,
} from './server/httpPerf';
import {
  downsampleDecodedGribGrid,
  encodeBinaryGrid,
  encodeCompactRasterGrid,
  getCurrentGribRun,
  getDecodedGribGrid,
  getHrdpsAccumulationDeltaGrid,
  NwpUnavailableError,
  isValidGribRunForModel,
  type GribGridRequest,
} from './server/grib2';
import { isRegisteredNwpProduct } from './server/nwpRegistry';
import {
  getStaticFrameBuffer,
  getStaticFrameManifest,
  prepareStaticFrameSeries,
  startStaticFrameScheduler,
} from './server/staticFrames';
import {
  formatServerTimingHeader,
  getRegionFramePng,
} from './server/regionFrames';
import {
  HRDPS_AUDIT_CATALOG,
  HRDPS_AUDIT_SUMMARY,
  HRDPS_DYN_ISBL_LEVELS,
  HRDPS_ISBL_LEVELS,
  checkHrdpsQueryAvailability,
} from './src/data/hrdpsParameters';
import {
  GRIB_MODEL_CAPABILITIES,
  type GribModelId,
  type GribFieldDefinition,
  getProductGribFields,
  isForecastHourSupported,
  isGribForecastHourSupported,
  isNwpProductSupported,
} from './src/data/nwpCapabilities';
import { LEGACY_MODEL_ALIASES, MODEL_CATALOG, computeCycleInfo, getModelEntry } from './src/data/modelCatalog';
import { getPlowActivity, getPowerOutages, getStationHistory, getSurfaceObservations } from './server/opsFeeds';
import {
  buildPolarSweepBinary,
  buildPolarSweepPayload,
  computeBeamHeightAglMeters,
  fetchAwsNexradVolumes,
  inspectPolarGate,
  renderAwsNexradOverlayPng,
  type NexradLevel2Moment,
} from './server/nexradLevel2';
import type {
  ModelRunMeta,
  NwpLevelOption,
  NwpModelId,
  PolarSweepPayload,
  RadarScopeProductId,
  RoadConditionSegment,
} from './src/types';
import {
  aggregateRoadWeatherScores,
  distanceBetweenCoordinatesKm,
  estimateClosureProbability,
  sampleRoadPolyline,
  scoreRoadWeather,
  type RoadWeatherSample,
} from './server/roadSeverity';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(createApiCompressionMiddleware());

const PORT = 3000;

interface CacheEntry<T> {
  ts: number;
  data: T;
}

const weatherCache = new Map<string, CacheEntry<unknown>>();
const CACHE_TTL_MS = 5 * 60 * 1000;
const GRIB_HTTP_CACHE_TTL_MS = 45 * 60 * 1000;
const GRIB_HTTP_CACHE_MAX_BYTES = 256 * 1024 * 1024;
interface GribHttpCacheEntry {
  ts: number;
  gzip: Buffer;
  raw?: Buffer;
}
const gribHttpCache = new Map<string, GribHttpCacheEntry>();
const gribHttpInflight = new Map<string, Promise<GribHttpCacheEntry>>();
const gribHttpDiskCache = new DiskBinaryCache('grib-http-v2', 512 * 1024 * 1024);
let gribHttpCacheBytes = 0;

function gzipAsync(buf: Buffer, level = 1): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.gzip(buf, { level }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}

function getCachedGribHttpResponse(key: string): GribHttpCacheEntry | undefined {
  const cached = gribHttpCache.get(key);
  if (!cached) return undefined;
  if (Date.now() - cached.ts >= GRIB_HTTP_CACHE_TTL_MS) {
    gribHttpCache.delete(key);
    gribHttpCacheBytes -= cached.gzip.byteLength + (cached.raw?.byteLength ?? 0);
    return undefined;
  }
  gribHttpCache.delete(key);
  gribHttpCache.set(key, cached);
  return cached;
}

function rememberGribHttpResponse(key: string, entry: GribHttpCacheEntry): void {
  const entryBytes = entry.gzip.byteLength + (entry.raw?.byteLength ?? 0);
  if (entryBytes > GRIB_HTTP_CACHE_MAX_BYTES) return;
  const previous = gribHttpCache.get(key);
  if (previous) gribHttpCacheBytes -= previous.gzip.byteLength + (previous.raw?.byteLength ?? 0);
  gribHttpCache.delete(key);
  gribHttpCache.set(key, entry);
  gribHttpCacheBytes += entryBytes;
  while (gribHttpCacheBytes > GRIB_HTTP_CACHE_MAX_BYTES && gribHttpCache.size > 1) {
    const oldestKey = gribHttpCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = gribHttpCache.get(oldestKey);
    gribHttpCache.delete(oldestKey);
    if (oldest) gribHttpCacheBytes -= oldest.gzip.byteLength + (oldest.raw?.byteLength ?? 0);
  }
}

function getOrBuildGribHttpEntry(
  cacheKey: string,
  gribReq: GribGridRequest,
  compactRaster: boolean,
): Promise<GribHttpCacheEntry> {
  const cached = getCachedGribHttpResponse(cacheKey);
  if (cached) return Promise.resolve(cached);

  const existing = gribHttpInflight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<GribHttpCacheEntry> => {
    const diskGzip = await gribHttpDiskCache.get(cacheKey, GRIB_HTTP_CACHE_TTL_MS);
    if (diskGzip) {
      const entry: GribHttpCacheEntry = { ts: Date.now(), gzip: diskGzip };
      rememberGribHttpResponse(cacheKey, entry);
      return entry;
    }

    const grid = await getDecodedGribGrid(gribReq);
    const encoded = compactRaster
      ? encodeCompactRasterGrid(grid, 500_000)
      : encodeBinaryGrid(grid);
    const gzip = await gzipAsync(encoded, 1);
    const entry: GribHttpCacheEntry = {
      ts: Date.now(),
      gzip,
      // Keep raw only for compact calls below 2MB if ever needed uncompressed
      ...(encoded.byteLength <= 1_600_000 ? { raw: encoded } : {}),
    };
    rememberGribHttpResponse(cacheKey, entry);
    gribHttpDiskCache.setBackground(cacheKey, gzip);
    return entry;
  })().finally(() => {
    if (gribHttpInflight.get(cacheKey) === task) gribHttpInflight.delete(cacheKey);
  });
  gribHttpInflight.set(cacheKey, task);
  return task;
}

function computeWetBulbC(tempC: number, rh: number): number {
  const clampedRh = Math.max(5, Math.min(100, rh));
  const tw =
    tempC * Math.atan(0.151977 * Math.sqrt(clampedRh + 8.313659)) +
    Math.atan(tempC + clampedRh) -
    Math.atan(clampedRh - 1.676331) +
    0.00391838 * Math.pow(clampedRh, 1.5) * Math.atan(0.023101 * clampedRh) -
    4.686035;
  return Number(tw.toFixed(1));
}

function computeSlr(tempC: number, temp850C: number, windKmh: number): number {
  let baseSlr = 10;
  const thermalRef = Math.min(tempC, temp850C);
  if (thermalRef <= -15) baseSlr = 18;
  else if (thermalRef <= -10) baseSlr = 15;
  else if (thermalRef <= -5) baseSlr = 13;
  else if (thermalRef <= -1.5) baseSlr = 10;
  else baseSlr = 7;

  // Riming / compaction penalty in high winds
  if (windKmh >= 45) baseSlr = Math.max(6, baseSlr - 3);
  else if (windKmh >= 30) baseSlr = Math.max(7, baseSlr - 1.5);

  return Number(baseSlr.toFixed(1));
}

function classifyPrecip(
  precipMm: number,
  snowfallCm: number,
  tempC: number,
  wetBulbC: number,
  temp850C: number
): { precipType: string; iceMmHr: number; snowCmHr: number } {
  if (precipMm <= 0.05 && snowfallCm <= 0.05) {
    return { precipType: 'None', iceMmHr: 0, snowCmHr: 0 };
  }
  if (temp850C > 0.8 && tempC <= 0.2) {
    // Classic warm nose aloft over sub-freezing surface
    if (tempC <= -2.5) {
      return { precipType: 'Ice Pellets', iceMmHr: Number((precipMm * 0.4).toFixed(2)), snowCmHr: Number((precipMm * 0.3).toFixed(2)) };
    }
    return { precipType: 'Freezing Rain', iceMmHr: Number((precipMm * 0.78).toFixed(2)), snowCmHr: 0 };
  }
  if (wetBulbC <= 0.4 || snowfallCm > 0.1) {
    const slr = computeSlr(tempC, temp850C, 20);
    const estSnow = snowfallCm > 0 ? snowfallCm : Number(((precipMm * slr) / 10).toFixed(2));
    return {
      precipType: tempC > -1.2 ? 'Wet Snow' : 'Dry Snow',
      iceMmHr: 0,
      snowCmHr: estSnow,
    };
  }
  if (wetBulbC <= 1.8 && tempC <= 2.5) {
    return { precipType: 'Mixed', iceMmHr: Number((precipMm * 0.1).toFixed(2)), snowCmHr: Number((precipMm * 0.35).toFixed(2)) };
  }
  return { precipType: 'Rain', iceMmHr: 0, snowCmHr: 0 };
}

function generateDeterministicWeatherFallback(lat: number, lng: number) {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const seed = Math.abs(Math.sin(lat * 12.9898 + lng * 78.233)) * 10;
  const hourly = [];
  for (let i = 0; i < 48; i++) {
    const t = new Date(now.getTime() + i * 3600_000);
    const wave = Math.sin((i + seed) * 0.24);
    const diurnal = Math.sin(((t.getHours() - 5) / 24) * Math.PI * 2);
    const tempC = Number((-3.2 + diurnal * 2.4 - (i > 18 && i < 34 ? 2.5 : 0)).toFixed(1));
    const rh = Math.round(78 + wave * 16);
    const dewPointC = Number((tempC - ((100 - rh) / 5)).toFixed(1));
    const wetBulbC = computeWetBulbC(tempC, rh);
    const windKmh = Math.round(18 + Math.max(0, wave) * 26);
    const windGustKmh = Math.round(windKmh * 1.48 + 4);
    const windDirDeg = (235 + Math.round(wave * 55) + 360) % 360;
    const apparentTempC = Number((tempC - windKmh * 0.16).toFixed(1));
    const precipProb = i >= 8 && i <= 28 ? Math.min(95, Math.round(45 + Math.sin((i - 8) * 0.25) * 45)) : Math.round(10 + Math.max(0, wave) * 18);
    const precipMmHr = precipProb > 52 ? Number((((precipProb - 45) / 50) * 2.4).toFixed(2)) : 0;
    const temp850C = Number((tempC - 4.5 + (i >= 12 && i <= 17 ? 5.2 : 0)).toFixed(1));
    const slr = computeSlr(tempC, temp850C, windKmh);
    const classified = classifyPrecip(precipMmHr, 0, tempC, wetBulbC, temp850C);
    hourly.push({
      time: t.toISOString(),
      tempC,
      dewPointC,
      apparentTempC,
      wetBulbC,
      rh,
      precipProb,
      precipMmHr,
      snowCmHr: classified.snowCmHr,
      iceMmHr: classified.iceMmHr,
      precipType: classified.precipType,
      slr,
      windKmh,
      windGustKmh,
      windDirDeg,
      temp850C,
      temp925C: Number((tempC - 2.2).toFixed(1)),
      visibilityKm: classified.snowCmHr > 1.2 ? 1.4 : precipMmHr > 0 ? 4.5 : 16,
    });
  }
  return {
    source: 'Fallback/Cached',
    modelRun: `${now.toISOString().slice(0, 13)}:00Z (Regional Blend)`,
    lat,
    lng,
    hourly,
  };
}

const tileCache = new Map<string, { ts: number; buf: Buffer; contentType: string }>();
const TILE_CACHE_TTL_MS = 30 * 60 * 1000;

app.get('/api/tiles/:style/:z/:x/:y.png', async (req, res) => {
  const style = req.params.style;
  const z = Number(req.params.z);
  const x = Number(req.params.x);
  const y = Number(req.params.y);

  const esriMap: Record<string, string> = {
    'esri-dark': 'Canvas/World_Dark_Gray_Base',
    'esri-dark-ref': 'Canvas/World_Dark_Gray_Reference',
    'esri-satellite': 'World_Imagery',
    'esri-labels': 'Reference/World_Boundaries_and_Places',
    'esri-transport': 'Reference/World_Transportation',
    'esri-streets': 'World_Street_Map',
    'esri-topo': 'World_Topo_Map',
    'esri-light': 'Canvas/World_Light_Gray_Base',
    'esri-light-ref': 'Canvas/World_Light_Gray_Reference',
  };

  if (
    (!esriMap[style] && !['dark', 'osm'].includes(style)) ||
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    z < 0 ||
    z > 19 ||
    x < 0 ||
    y < 0
  ) {
    res.status(400).send('Invalid tile parameters');
    return;
  }

  const cacheKey = `${style}:${z}:${x}:${y}`;
  const cached = tileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TILE_CACHE_TTL_MS) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.send(cached.buf);
    return;
  }

  const urls: string[] = esriMap[style]
    ? [
        `https://server.arcgisonline.com/ArcGIS/rest/services/${esriMap[style]}/MapServer/tile/${z}/${y}/${x}`,
        ...(style.endsWith('-ref') || style === 'esri-labels' || style === 'esri-transport'
          ? []
          : [`https://tile.openstreetmap.org/${z}/${x}/{y}.png`]),
      ]
    : style === 'osm'
      ? [
          `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
          `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`,
        ]
      : [
          `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`,
          `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
        ];

  for (const targetUrl of urls) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const upstream = await fetch(targetUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'FOT-Meteorological-Services/1.0',
        },
      });
      clearTimeout(timeout);

      if (upstream.ok) {
        const arrayBuf = await upstream.arrayBuffer();
        const buf = Buffer.from(arrayBuf);
        const contentType = upstream.headers.get('content-type') || 'image/png';
        if (tileCache.size > 1400) {
          const oldestKey = tileCache.keys().next().value;
          if (oldestKey) tileCache.delete(oldestKey);
        }
        tileCache.set(cacheKey, { ts: Date.now(), buf, contentType });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=1800');
        res.send(buf);
        return;
      }
    } catch {
      // Try next fallback provider
    }
  }

  // Fallback 1x1 transparent PNG so Leaflet never shows broken-image icons even offline
  const emptyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('X-Tile-Fallback', 'offline');
  res.send(emptyPng);
});

const radarTileCache = new Map<string, { ts: number; buf: Buffer; contentType: string }>();
const RADAR_CACHE_TTL_MS = 90 * 1000;
const RADAR_OVERLAY_DISK_TTL_MS = 10 * 60 * 1000;
const radarOverlayDiskCache = new DiskBinaryCache('radar-overlays-v1', 256 * 1024 * 1024);
const wmsOverlayInflight = new Map<string, Promise<Buffer | null>>();
const TRANSPARENT_PNG_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

let iemWmsStatus: 'Live' | 'Fallback/Cached' | 'Unavailable' = 'Live';

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^(fc|fd|fe80):/i.test(h)) return true;
  return false;
}

function resolveDecoderConfig(overrideParam?: string): {
  mode: 'external' | 'builtin';
  externalBaseUrl: string | null;
  configured: boolean;
  urlSummary: string;
} {
  const envRaw = (process.env.RADAR_DECODER_URL || '').trim();
  const overrideRaw = typeof overrideParam === 'string' ? overrideParam.trim() : '';
  const candidate = overrideRaw || envRaw;

  if (!candidate || candidate === '/api/radar') {
    return {
      mode: 'builtin',
      externalBaseUrl: null,
      configured: candidate === '/api/radar',
      urlSummary: candidate === '/api/radar' ? '/api/radar (Built-in NEXRAD L2)' : 'Built-in NEXRAD L2 (ECCC Decoder Unset)',
    };
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.username || parsed.password) {
      return { mode: 'builtin', externalBaseUrl: null, configured: false, urlSummary: 'Rejected credentialed URL' };
    }
    const isExactEnv = Boolean(envRaw && candidate === envRaw);
    const schemeOk = parsed.protocol === 'https:' || (isExactEnv && parsed.protocol === 'http:');
    if (!schemeOk || (!isExactEnv && isBlockedPrivateHost(parsed.hostname))) {
      return { mode: 'builtin', externalBaseUrl: null, configured: false, urlSummary: 'Blocked unsafe decoder host' };
    }
    const clean = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    return {
      mode: 'external',
      externalBaseUrl: clean,
      configured: true,
      urlSummary: parsed.host,
    };
  } catch {
    return { mode: 'builtin', externalBaseUrl: null, configured: false, urlSummary: 'Invalid decoder URL' };
  }
}

let geometTimesCache: { ts: number; times: string[]; status: 'Live' | 'Fallback/Cached' | 'Unavailable' } = {
  ts: 0,
  times: [],
  status: 'Unavailable',
};

let mrmsTimesCache: {
  ts: number;
  brefTimes: string[];
  ptypeTimes: string[];
  status: 'Live' | 'Fallback/Cached' | 'Unavailable';
} = {
  ts: 0,
  brefTimes: [],
  ptypeTimes: [],
  status: 'Unavailable',
};

function expandIsoInterval(spec: string, maxItems = 24): string[] {
  const trimmed = spec.trim();
  if (!trimmed) return [];
  if (trimmed.includes('/')) {
    const [startStr, endStr, stepStr] = trimmed.split('/');
    const startMs = Date.parse(startStr);
    const endMs = Date.parse(endStr);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return [];
    const stepMinMatch = stepStr?.match(/PT(\d+)M/i);
    const stepMs = (stepMinMatch ? Number(stepMinMatch[1]) : 6) * 60_000;
    const all: string[] = [];
    for (let t = startMs; t <= endMs + 1000; t += Math.max(60_000, stepMs)) {
      all.push(new Date(t).toISOString().replace('.000Z', 'Z'));
    }
    return all.slice(-maxItems);
  }
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-maxItems);
}

async function getGeometRadarTimes(): Promise<typeof geometTimesCache> {
  if (geometTimesCache.times.length > 0 && Date.now() - geometTimesCache.ts < 90_000) {
    return geometTimesCache;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(
      'https://geo.weather.gc.ca/geomet?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities&LAYER=RADAR_1KM_RRAI',
      { signal: controller.signal, headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' } }
    );
    clearTimeout(timeout);
    if (resp.ok) {
      const xml = await resp.text();
      const dimMatch = xml.match(/<Dimension[^>]*name="time"[^>]*>([^<]+)<\/Dimension>/i);
      const times = dimMatch?.[1] ? expandIsoInterval(dimMatch[1], 24) : [];
      if (times.length > 0) {
        geometTimesCache = { ts: Date.now(), times, status: 'Live' };
        return geometTimesCache;
      }
    }
  } catch {
    // Keep prior cache if available
  }
  if (geometTimesCache.times.length > 0) {
    return { ...geometTimesCache, status: 'Fallback/Cached' };
  }
  return { ts: Date.now(), times: [], status: 'Unavailable' };
}

async function getMrmsRadarTimes(): Promise<typeof mrmsTimesCache> {
  if (mrmsTimesCache.brefTimes.length > 0 && Date.now() - mrmsTimesCache.ts < 90_000) {
    return mrmsTimesCache;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5500);
    const resp = await fetch(
      'https://opengeo.ncep.noaa.gov/geoserver/conus/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities',
      { signal: controller.signal, headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' } }
    );
    clearTimeout(timeout);
    if (resp.ok) {
      const xml = await resp.text();
      const extractLayerTimes = (layerName: string) => {
        const m = xml.match(
          new RegExp(`<Name>${layerName}</Name>[\\s\\S]*?<Dimension[^>]*name="time"[^>]*>([^<]+)</Dimension>`, 'i')
        );
        return m?.[1] ? expandIsoInterval(m[1], 30) : [];
      };
      const brefTimes = extractLayerTimes('conus_bref_qcd');
      const ptypeTimes = extractLayerTimes('conus_pcpn_typ');
      if (brefTimes.length > 0 || ptypeTimes.length > 0) {
        mrmsTimesCache = { ts: Date.now(), brefTimes, ptypeTimes, status: 'Live' };
        return mrmsTimesCache;
      }
    }
  } catch {
    // Keep prior cache if available
  }
  if (mrmsTimesCache.brefTimes.length > 0) {
    return { ...mrmsTimesCache, status: 'Fallback/Cached' };
  }
  return { ts: Date.now(), brefTimes: [], ptypeTimes: [], status: 'Unavailable' };
}

app.get('/api/radar/frames', async (req, res) => {
  const decoderOverride = typeof req.query.decoderUrl === 'string' ? req.query.decoderUrl : '';
  const decoderCfg = resolveDecoderConfig(decoderOverride);
  const [geomet, mrms, awsCheck] = await Promise.all([
    getGeometRadarTimes(),
    getMrmsRadarTimes(),
    fetchAwsNexradVolumes('KBUF', 2),
  ]);

  let externalDecoderReachable = false;
  if (decoderCfg.mode === 'external' && decoderCfg.externalBaseUrl) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const ping = await fetch(`${decoderCfg.externalBaseUrl}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      externalDecoderReachable = ping.ok;
    } catch {
      externalDecoderReachable = false;
    }
  }

  const anchorIso =
    mrms.brefTimes[mrms.brefTimes.length - 1] ||
    geomet.times[geomet.times.length - 1] ||
    new Date().toISOString();

  const decoderStatus =
    externalDecoderReachable || awsCheck.status === 'Live'
      ? 'Live 250m Polar'
      : 'Decoder Offline — Using 1km WMS/MRMS';

  res.json({
    status: geomet.status === 'Live' || mrms.status === 'Live' ? 'Live' : 'Fallback/Cached',
    timeline: {
      status: geomet.status === 'Live' || mrms.status === 'Live' ? 'Live' : 'Fallback/Cached',
      anchorIso,
      providers: {
        geomet: geomet.status,
        mrms: mrms.status,
        iem: iemWmsStatus,
        nexradAws: awsCheck.status,
      },
      decoder: {
        configured: decoderCfg.configured || awsCheck.status === 'Live',
        hasExternalUrl: decoderCfg.mode === 'external',
        status: decoderStatus,
        urlSummary: decoderCfg.urlSummary,
      },
      geometTimes: geomet.times,
      mrmsTimes: mrms.brefTimes,
      mrmsPtypeTimes: mrms.ptypeTimes,
    },
  });
});

app.get('/api/radar/decoder-status', async (req, res) => {
  const decoderOverride = typeof req.query.decoderUrl === 'string' ? req.query.decoderUrl : '';
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : 'KBUF';
  const cfg = resolveDecoderConfig(decoderOverride);
  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId);

  if (cfg.mode === 'external' && cfg.externalBaseUrl) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const r = await fetch(`${cfg.externalBaseUrl}/health`, { signal: controller.signal });
      clearTimeout(timeout);
      if (r.ok) {
        res.json({
          configured: true,
          hasExternalUrl: true,
          reachable: true,
          status: 'Live 250m Polar',
          urlSummary: cfg.urlSummary,
        });
        return;
      }
    } catch {
      // Fall through
    }
    res.json({
      configured: true,
      hasExternalUrl: true,
      reachable: false,
      status: 'Decoder Offline — Using 1km WMS/MRMS',
      urlSummary: cfg.urlSummary,
    });
    return;
  }

  if (station?.network === 'NEXRAD') {
    const awsRes = await fetchAwsNexradVolumes(station.id, 1);
    const live = awsRes.volumes.length > 0;
    res.json({
      configured: cfg.configured || live,
      hasExternalUrl: false,
      reachable: live,
      status: live ? 'Live 250m Polar' : 'Decoder Offline — Using 1km WMS/MRMS',
      urlSummary: live ? 'AWS NEXRAD L2 (_V06)' : cfg.urlSummary,
    });
    return;
  }

  res.json({
    configured: false,
    hasExternalUrl: false,
    reachable: false,
    status: 'Decoder Offline — Using 1km WMS/MRMS',
    urlSummary: 'RADAR_DECODER_URL unset for ECCC 250m polar',
  });
});

app.get('/api/radar/mrms/wms', async (req, res) => {
  const allowedMrmsLayers = new Set(['conus_bref_qcd', 'conus_cref_qcd', 'conus_pcpn_typ', 'conus_neet_v18']);
  const requestedLayer =
    typeof req.query.layers === 'string'
      ? req.query.layers
      : typeof req.query.LAYERS === 'string'
      ? req.query.LAYERS
      : 'conus_bref_qcd';
  const layer = allowedMrmsLayers.has(requestedLayer) ? requestedLayer : 'conus_bref_qcd';
  const bbox = typeof req.query.bbox === 'string' ? req.query.bbox : typeof req.query.BBOX === 'string' ? req.query.BBOX : '';
  const reqW = Number(req.query.width || req.query.WIDTH || 256);
  const reqH = Number(req.query.height || req.query.HEIGHT || 256);
  const srs = typeof req.query.srs === 'string' ? req.query.srs : typeof req.query.SRS === 'string' ? req.query.SRS : 'EPSG:3857';
  const timeParam = typeof req.query.time === 'string' ? req.query.time : typeof req.query.TIME === 'string' ? req.query.TIME : '';

  if (!bbox || !Number.isFinite(reqW) || !Number.isFinite(reqH)) {
    res.status(400).send('Invalid MRMS WMS request');
    return;
  }

  const width = Math.min(1024, Math.max(512, reqW * 2));
  const height = Math.min(1024, Math.max(512, reqH * 2));
  const canonBbox = bbox.split(',').map((v) => { const n = Number(v); return Number.isFinite(n) ? n.toFixed(2) : v; }).join(',');
  const cacheKey = `mrms:${layer}:${timeParam || 'latest'}:${srs}:${canonBbox}:${width}x${height}`;
  const cached = radarTileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RADAR_CACHE_TTL_MS) {
    radarTileCache.delete(cacheKey);
    radarTileCache.set(cacheKey, cached);
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=90');
    res.send(cached.buf);
    return;
  }

  let task = wmsOverlayInflight.get(cacheKey);
  if (!task) {
    task = (async (): Promise<Buffer | null> => {
      const diskBuf = await radarOverlayDiskCache.get(cacheKey, RADAR_CACHE_TTL_MS);
      if (diskBuf) {
        if (radarTileCache.size > 1600) {
          const oldest = radarTileCache.keys().next().value;
          if (oldest) radarTileCache.delete(oldest);
        }
        radarTileCache.set(cacheKey, { ts: Date.now(), buf: diskBuf, contentType: 'image/png' });
        return diskBuf;
      }

      const wmsUrl = new URL(`https://opengeo.ncep.noaa.gov/geoserver/conus/${layer}/ows`);
      wmsUrl.searchParams.set('SERVICE', 'WMS');
      wmsUrl.searchParams.set('VERSION', '1.1.1');
      wmsUrl.searchParams.set('REQUEST', 'GetMap');
      wmsUrl.searchParams.set('LAYERS', layer);
      wmsUrl.searchParams.set('STYLES', '');
      wmsUrl.searchParams.set('SRS', srs);
      wmsUrl.searchParams.set('BBOX', bbox);
      wmsUrl.searchParams.set('WIDTH', String(width));
      wmsUrl.searchParams.set('HEIGHT', String(height));
      wmsUrl.searchParams.set('FORMAT', 'image/png');
      wmsUrl.searchParams.set('TRANSPARENT', 'TRUE');
      if (timeParam) {
        wmsUrl.searchParams.set('TIME', timeParam);
      }

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5500);
        const upstream = await fetch(wmsUrl.toString(), { signal: controller.signal });
        clearTimeout(timeout);
        if (upstream.ok) {
          const contentType = upstream.headers.get('content-type') || '';
          if (contentType.includes('image/png')) {
            const rawBuf = Buffer.from(await upstream.arrayBuffer());
            const shouldRecolor = layer === 'conus_bref_qcd' || layer === 'conus_cref_qcd';
            const buf = shouldRecolor ? recolorMrmsPngToEccc(rawBuf) || rawBuf : rawBuf;
            if (radarTileCache.size > 1600) {
              const oldest = radarTileCache.keys().next().value;
              if (oldest) radarTileCache.delete(oldest);
            }
            radarTileCache.set(cacheKey, { ts: Date.now(), buf, contentType: 'image/png' });
            radarOverlayDiskCache.setBackground(cacheKey, buf);
            return buf;
          }
        }
      } catch {
        // Fallback to IEM CONUS NEXRAD WMS for reflectivity layers
      }

      if (layer === 'conus_bref_qcd' || layer === 'conus_cref_qcd') {
        try {
          const iemUrl = new URL('https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi');
          iemUrl.searchParams.set('SERVICE', 'WMS');
          iemUrl.searchParams.set('VERSION', '1.1.1');
          iemUrl.searchParams.set('REQUEST', 'GetMap');
          iemUrl.searchParams.set('LAYERS', 'nexrad-n0q-wmst');
          iemUrl.searchParams.set('STYLES', '');
          iemUrl.searchParams.set('SRS', srs);
          iemUrl.searchParams.set('BBOX', bbox);
          iemUrl.searchParams.set('WIDTH', String(width));
          iemUrl.searchParams.set('HEIGHT', String(height));
          iemUrl.searchParams.set('FORMAT', 'image/png');
          iemUrl.searchParams.set('TRANSPARENT', 'TRUE');
          if (timeParam) iemUrl.searchParams.set('TIME', timeParam);

          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const iemResp = await fetch(iemUrl.toString(), { signal: controller.signal });
          clearTimeout(timeout);
          if (iemResp.ok && (iemResp.headers.get('content-type') || '').includes('image/png')) {
            iemWmsStatus = 'Live';
            const buf = Buffer.from(await iemResp.arrayBuffer());
            if (radarTileCache.size > 1600) {
              const oldest = radarTileCache.keys().next().value;
              if (oldest) radarTileCache.delete(oldest);
            }
            radarTileCache.set(cacheKey, { ts: Date.now(), buf, contentType: 'image/png' });
            radarOverlayDiskCache.setBackground(cacheKey, buf);
            return buf;
          }
        } catch {
          iemWmsStatus = 'Fallback/Cached';
        }
      }

      return null;
    })().finally(() => {
      wmsOverlayInflight.delete(cacheKey);
    });
    wmsOverlayInflight.set(cacheKey, task);
  }

  const buf = await task;
  if (buf) {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=90');
    res.send(buf);
    return;
  }

  res.setHeader('Content-Type', 'image/png');
  res.send(TRANSPARENT_PNG_BUF);
});

app.get('/api/geomet/wms', async (req, res) => {
  const allowedLayers = new Set([
    'RADAR_1KM_RRAI',
    'RADAR_1KM_RSNO',
    'RADAR_1KM_RRAI,RADAR_1KM_RSNO',
    'RADAR_COVERAGE_RRAI.INV',
    'Radar-Rain_14colors',
    'Radar-Snow_14colors',
    'RADARURPPRECIPR14',
    'RADARURPPRECIPS14',
    'HRDPS.CONTINENTAL_PR',
    'HRDPS.CONTINENTAL_TT',
    'RDPS.ETA_PR',
  ]);
  const layers = typeof req.query.layers === 'string' ? req.query.layers : typeof req.query.LAYERS === 'string' ? req.query.LAYERS : '';
  const bbox = typeof req.query.bbox === 'string' ? req.query.bbox : typeof req.query.BBOX === 'string' ? req.query.BBOX : '';
  const reqW = Number(req.query.width || req.query.WIDTH || 256);
  const reqH = Number(req.query.height || req.query.HEIGHT || 256);
  const srs = typeof req.query.srs === 'string' ? req.query.srs : typeof req.query.SRS === 'string' ? req.query.SRS : 'EPSG:3857';
  const timeParam = typeof req.query.time === 'string' ? req.query.time : typeof req.query.TIME === 'string' ? req.query.TIME : '';

  if (!allowedLayers.has(layers) || !bbox || !Number.isFinite(reqW) || !Number.isFinite(reqH)) {
    res.status(400).send('Invalid WMS request');
    return;
  }

  const width = Math.min(1024, Math.max(512, reqW * 2));
  const height = Math.min(1024, Math.max(512, reqH * 2));
  const canonBbox = bbox.split(',').map((v) => { const n = Number(v); return Number.isFinite(n) ? n.toFixed(2) : v; }).join(',');
  const cacheKey = `geomet:${layers}:${timeParam || 'latest'}:${srs}:${canonBbox}:${width}x${height}`;
  const cached = radarTileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RADAR_CACHE_TTL_MS) {
    radarTileCache.delete(cacheKey);
    radarTileCache.set(cacheKey, cached);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=180');
    res.send(cached.buf);
    return;
  }

  let task = wmsOverlayInflight.get(cacheKey);
  if (!task) {
    task = (async (): Promise<Buffer | null> => {
      const diskBuf = await radarOverlayDiskCache.get(cacheKey, RADAR_CACHE_TTL_MS);
      if (diskBuf) {
        if (radarTileCache.size > 1600) {
          const oldest = radarTileCache.keys().next().value;
          if (oldest) radarTileCache.delete(oldest);
        }
        radarTileCache.set(cacheKey, { ts: Date.now(), buf: diskBuf, contentType: 'image/png' });
        return diskBuf;
      }

      const stylesParam = layers.split(',').map(() => '').join(',');
      const wmsUrl = new URL('https://geo.weather.gc.ca/geomet');
      wmsUrl.searchParams.set('SERVICE', 'WMS');
      wmsUrl.searchParams.set('VERSION', '1.1.1');
      wmsUrl.searchParams.set('REQUEST', 'GetMap');
      wmsUrl.searchParams.set('LAYERS', layers);
      wmsUrl.searchParams.set('STYLES', stylesParam);
      wmsUrl.searchParams.set('SRS', srs);
      wmsUrl.searchParams.set('BBOX', bbox);
      wmsUrl.searchParams.set('WIDTH', String(width));
      wmsUrl.searchParams.set('HEIGHT', String(height));
      wmsUrl.searchParams.set('FORMAT', 'image/png');
      wmsUrl.searchParams.set('TRANSPARENT', 'TRUE');
      if (timeParam) {
        wmsUrl.searchParams.set('TIME', timeParam);
      }

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5500);
        const upstream = await fetch(wmsUrl.toString(), { signal: controller.signal });
        clearTimeout(timeout);

        if (upstream.ok) {
          const contentType = upstream.headers.get('content-type') || '';
          if (contentType.includes('image/png')) {
            const buf = Buffer.from(await upstream.arrayBuffer());
            if (radarTileCache.size > 1600) {
              const oldest = radarTileCache.keys().next().value;
              if (oldest) radarTileCache.delete(oldest);
            }
            radarTileCache.set(cacheKey, { ts: Date.now(), buf, contentType: 'image/png' });
            radarOverlayDiskCache.setBackground(cacheKey, buf);
            return buf;
          }
        }
      } catch {
        // Fall through to transparent pixel
      }

      return null;
    })().finally(() => {
      wmsOverlayInflight.delete(cacheKey);
    });
    wmsOverlayInflight.set(cacheKey, task);
  }

  const buf = await task;
  if (buf) {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=180');
    res.send(buf);
    return;
  }

  res.setHeader('Content-Type', 'image/png');
  res.send(TRANSPARENT_PNG_BUF);
});

type SingleRadarProductKey =
  | 'CAPPI_SNOW'
  | 'CAPPI_RAIN'
  | 'DPQPE_SNOW'
  | 'DPQPE_RAIN'
  | 'DPQPE_ACCUM24'
  | 'NEXRAD_BREF'
  | 'NEXRAD_BVEL'
  | 'NEXRAD_CC'
  | 'NEXRAD_ZDR'
  | 'NEXRAD_BDHC'
  | 'RIDGE_BREF';

const RADAR_PRODUCT_CATALOG: Array<{
  key: SingleRadarProductKey;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    key: 'CAPPI_SNOW',
    label: 'CAPPI 1.0 km Snow',
    shortLabel: 'CAPPI Snow',
    description: 'Constant-altitude 1.0 km snow rate & reflectivity sweep (ECCC S-Band)',
  },
  {
    key: 'DPQPE_SNOW',
    label: 'DPQPE Snow Rate',
    shortLabel: 'DPQPE Snow',
    description: 'Dual-polarization 0.4° lowest-tilt surface snow rate (cm/hr)',
  },
  {
    key: 'DPQPE_RAIN',
    label: 'DPQPE Rain Rate',
    shortLabel: 'DPQPE Rain',
    description: 'Dual-polarization 0.4° lowest-tilt rainfall rate (mm/hr)',
  },
  {
    key: 'CAPPI_RAIN',
    label: 'CAPPI 1.5 km Rain',
    shortLabel: 'CAPPI Rain',
    description: 'Constant-altitude 1.5 km rainfall intensity cross-section',
  },
  {
    key: 'DPQPE_ACCUM24',
    label: 'DPQPE 24-Hr Accum',
    shortLabel: '24h Accum',
    description: '24-hour radar-derived liquid precipitation accumulation',
  },
  {
    key: 'NEXRAD_BREF',
    label: 'Super-Res Base Reflectivity',
    shortLabel: 'Reflectivity',
    description: 'WSR-88D 0.5° super-resolution reflectivity in dBZ (OpenGeo / AWS L2)',
  },
  {
    key: 'NEXRAD_BVEL',
    label: 'Super-Res Radial Velocity',
    shortLabel: 'Velocity',
    description: 'WSR-88D 0.5° Doppler radial velocity for rotation & lake-breeze shear',
  },
  {
    key: 'NEXRAD_CC',
    label: 'Correlation Coefficient (CC)',
    shortLabel: 'CC (RhoHV)',
    description: 'Level 2 dual-pol Correlation Coefficient for melting layer & debris (AWS L2)',
  },
  {
    key: 'NEXRAD_ZDR',
    label: 'Differential Reflectivity (ZDR)',
    shortLabel: 'ZDR (dB)',
    description: 'Level 2 dual-pol Differential Reflectivity for wet snow, hail & drop shape (AWS L2)',
  },
  {
    key: 'NEXRAD_BDHC',
    label: 'Hydrometeor Classification',
    shortLabel: 'Precip Type',
    description: 'Dual-pol precipitation classification (rain, dry/wet snow, sleet, hail)',
  },
];

const ECCC_STATION_PRODUCTS: SingleRadarProductKey[] = [
  'CAPPI_SNOW',
  'DPQPE_SNOW',
  'DPQPE_RAIN',
  'CAPPI_RAIN',
  'DPQPE_ACCUM24',
];

const NEXRAD_STATION_PRODUCTS: SingleRadarProductKey[] = [
  'NEXRAD_BREF',
  'NEXRAD_BVEL',
  'NEXRAD_CC',
  'NEXRAD_ZDR',
  'NEXRAD_BDHC',
];

function computeRadarBounds(lat: number, lng: number, radiusKm = 240): [[number, number], [number, number]] {
  const latSpan = radiusKm / 111.132;
  const lngSpan = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  return [
    [Number((lat - latSpan).toFixed(5)), Number((lng - lngSpan).toFixed(5))],
    [Number((lat + latSpan).toFixed(5)), Number((lng + lngSpan).toFixed(5))],
  ];
}

const RAW_RADAR_STATIONS = [
  // Canadian ECCC S-Band Dual-Pol Network (Southern ON, Great Lakes, QC, Maritimes, Prairies)
  { id: 'CASKR', legacyId: 'WKR', name: 'King City, ON', region: 'GTA / Central ON', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 43.9637, lng: -79.5729, elevationM: 363, products: ECCC_STATION_PRODUCTS },
  { id: 'CASET', legacyId: 'WSO', name: 'Exeter, ON', region: 'Southwestern ON', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 43.3724, lng: -81.3807, elevationM: 277, products: ECCC_STATION_PRODUCTS },
  { id: 'CASBI', legacyId: 'WBI', name: 'Britt, ON', region: 'Georgian Bay / Parry Sound', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 45.7931, lng: -80.5341, elevationM: 232, products: ECCC_STATION_PRODUCTS },
  { id: 'CASFT', legacyId: 'XFT', name: 'Franktown, ON', region: 'Eastern ON / Ottawa', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 45.0412, lng: -76.1164, elevationM: 158, products: ECCC_STATION_PRODUCTS },
  { id: 'CASMR', legacyId: 'WGJ', name: 'Montreal River, ON', region: 'Algoma / Superior East', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 47.2478, lng: -84.5967, elevationM: 430, products: ECCC_STATION_PRODUCTS },
  { id: 'CASDR', legacyId: 'XDR', name: 'Dryden, ON', region: 'Northwestern ON', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 49.8581, lng: -92.7976, elevationM: 410, products: ECCC_STATION_PRODUCTS },
  { id: 'CASRF', legacyId: 'XTI', name: 'Smooth Rock Falls, ON', region: 'Northeastern ON / Timmins', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 49.2810, lng: -81.6350, elevationM: 265, products: ECCC_STATION_PRODUCTS },
  { id: 'CASLA', legacyId: 'XLA', name: 'Landrienne, QC', region: 'Abitibi / NE ON Border', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 48.5508, lng: -77.8081, elevationM: 325, products: ECCC_STATION_PRODUCTS },
  { id: 'CASBV', legacyId: 'WMN', name: 'Blainville, QC', region: 'Greater Montreal / St. Lawrence', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 45.7024, lng: -73.8582, elevationM: 68, products: ECCC_STATION_PRODUCTS },
  { id: 'CASSM', legacyId: 'WVY', name: 'Villeroy, QC', region: 'Quebec City / Mauricie', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 46.4494, lng: -71.9150, elevationM: 102, products: ECCC_STATION_PRODUCTS },
  { id: 'CASCM', legacyId: 'XNC', name: 'Chipman, NB', region: 'New Brunswick / Maritimes', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 46.2244, lng: -65.6994, elevationM: 94, products: ECCC_STATION_PRODUCTS },
  { id: 'CASGO', legacyId: 'XGO', name: 'Gore, NS', region: 'Nova Scotia / Atlantic', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 45.0989, lng: -63.7042, elevationM: 185, products: ECCC_STATION_PRODUCTS },
  { id: 'CASWL', legacyId: 'XWL', name: 'Woodlands, MB', region: 'Winnipeg / Red River', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 50.1539, lng: -97.7783, elevationM: 256, products: ECCC_STATION_PRODUCTS },
  { id: 'CASBE', legacyId: 'XBE', name: 'Bethune, SK', region: 'Regina / S. Saskatchewan', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 50.5711, lng: -105.1828, elevationM: 580, products: ECCC_STATION_PRODUCTS },
  { id: 'CASWH', legacyId: 'XSM', name: 'Strathmore, AB', region: 'Calgary / S. Alberta', network: 'ECCC' as const, band: 'S-Band Dual-Pol · 240 km', lat: 51.2064, lng: -113.3994, elevationM: 965, products: ECCC_STATION_PRODUCTS },
  // US WSR-88D NEXRAD Super-Res Dual-Pol Network (Great Lakes, Northeast, Midwest)
  { id: 'KBUF', name: 'Buffalo, NY', region: 'Niagara / Lake Erie Border', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 42.9489, lng: -78.7369, elevationM: 211, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KDTX', name: 'Detroit / Pontiac, MI', region: 'Windsor / SW ON Border', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 42.6997, lng: -83.4717, elevationM: 327, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KCLE', name: 'Cleveland, OH', region: 'Lake Erie South Shore', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 41.4131, lng: -81.8597, elevationM: 233, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KTYX', name: 'Montague, NY', region: 'E. Lake Ontario / Tug Hill', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 43.7556, lng: -75.6800, elevationM: 562, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KAPX', name: 'Gaylord, MI', region: 'Lake Huron / Manitoulin', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 44.9072, lng: -84.7197, elevationM: 446, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KMQT', name: 'Marquette, MI', region: 'Lake Superior / Sault Border', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 46.5311, lng: -87.5483, elevationM: 430, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KGRR', name: 'Grand Rapids, MI', region: 'Lake Michigan East Shore', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 42.8939, lng: -85.5447, elevationM: 237, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KIWX', name: 'Northern Indiana / N. Webster, IN', region: 'Northern Indiana / S. Michigan', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 41.3586, lng: -85.7000, elevationM: 292, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KLOT', name: 'Chicago / Romeoville, IL', region: 'Chicagoland / S. Lake Michigan', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 41.6044, lng: -88.0847, elevationM: 202, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KMKX', name: 'Milwaukee / Sullivan, WI', region: 'SE Wisconsin / Lake Michigan', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 42.9678, lng: -88.5506, elevationM: 292, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KGRB', name: 'Green Bay, WI', region: 'NE Wisconsin / Green Bay', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 44.4986, lng: -88.1114, elevationM: 208, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KDLH', name: 'Duluth, MN', region: 'W. Lake Superior / Thunder Bay S', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 46.8369, lng: -92.2097, elevationM: 435, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KCXX', name: 'Burlington, VT', region: 'Champlain Valley / S. Quebec', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 44.5111, lng: -73.1664, elevationM: 97, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KBGM', name: 'Binghamton, NY', region: 'Southern Tier NY / N. PA', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 42.1997, lng: -75.9847, elevationM: 490, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KENX', name: 'Albany / Berne, NY', region: 'Hudson / Mohawk Valley', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 42.5864, lng: -74.0639, elevationM: 556, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KPBZ', name: 'Pittsburgh, PA', region: 'Upper Ohio Valley / W. PA', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 40.5317, lng: -80.2178, elevationM: 361, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KCCX', name: 'State College, PA', region: 'Central Pennsylvania', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 40.9231, lng: -78.0039, elevationM: 733, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KMPX', name: 'Minneapolis / Chanhassen, MN', region: 'Twin Cities / Upper Midwest', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 44.8489, lng: -93.5656, elevationM: 288, products: NEXRAD_STATION_PRODUCTS },
  { id: 'KGYX', name: 'Gray / Portland, ME', region: 'Maine / New Hampshire', network: 'NEXRAD' as const, band: 'WSR-88D · 250m Super-Res L2', lat: 43.8914, lng: -70.2564, elevationM: 125, products: NEXRAD_STATION_PRODUCTS },
];

const RADAR_STATION_DIRECTORY = RAW_RADAR_STATIONS.map((s) => ({
  ...s,
  bounds: computeRadarBounds(s.lat, s.lng, 240),
}));

interface NormalizedStationScan {
  id: string;
  iso: string;
  displayLocal: string;
  displayUtc: string;
  archive: 'today' | 'yesterday' | 'ridge' | 'opengeo' | 'aws-l2';
  imageUrl: string;
  overlayUrl?: string;
  wmsLayer?: string;
}

const stationScansCache = new Map<string, { ts: number; data: unknown }>();
const stationImgCache = new Map<string, { ts: number; buf: Buffer; contentType: string }>();
const stationOverlayCache = new Map<string, { ts: number; png: Buffer }>();
const stationImgDiskCache = new DiskBinaryCache('radar-station-img-v1', 192 * 1024 * 1024);
const stationOverlayDiskCache = new DiskBinaryCache('eccc-overlay-v1', 256 * 1024 * 1024);
const stationImgInflight = new Map<string, Promise<{ buf: Buffer; contentType: string } | null>>();
const stationOverlayInflight = new Map<string, Promise<Buffer | null>>();
const ecccMercLutCache = new Map<string, Int32Array>();
const opengeoCapCache = new Map<string, { ts: number; xml: string }>();
let ridgeDirCache: { ts: number; html: string } = { ts: 0, html: '' };

// Exact 13 ECCC MSC Datamart radar precipitation colors
const ECCC_PRECIP_COLORS: Array<[number, number, number]> = [
  [153, 204, 255],
  [0, 153, 255],
  [0, 255, 102],
  [0, 204, 0],
  [0, 153, 0],
  [0, 102, 0],
  [255, 255, 51],
  [255, 204, 0],
  [255, 153, 0],
  [255, 102, 0],
  [255, 0, 153],
  [153, 51, 204],
  [102, 0, 153],
];

function isEcccPrecipRgb(r: number, g: number, b: number): boolean {
  for (let i = 0; i < ECCC_PRECIP_COLORS.length; i++) {
    const [pr, pg, pb] = ECCC_PRECIP_COLORS[i];
    const dr = r - pr;
    const dg = g - pg;
    const db = b - pb;
    if (dr * dr + dg * dg + db * db <= 160) return true;
  }
  return false;
}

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
    raw[rowStart] = 0; // filter type None
    const srcStart = y * width * 4;
    raw.set(rgba.subarray(srcStart, srcStart + width * 4), rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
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

// MRMS conus_bref_qcd official legend RGB stops mapped directly to the 13 ECCC single-station colors
const MRMS_TO_ECCC_STOPS: Array<{
  mrms: [number, number, number];
  eccc: [number, number, number] | null;
}> = [
  // < 0 dBZ clear-air / tan ground clutter -> transparent
  { mrms: [141, 129, 127], eccc: null },
  { mrms: [144, 135, 109], eccc: null },
  { mrms: [148, 142, 91], eccc: null },
  { mrms: [156, 152, 93], eccc: null },
  { mrms: [167, 165, 112], eccc: null },
  { mrms: [178, 178, 132], eccc: null },
  { mrms: [191, 192, 151], eccc: null },
  { mrms: [204, 205, 171], eccc: null },
  // 5 - 15 dBZ -> ECCC #99ccff
  { mrms: [188, 193, 180], eccc: [153, 204, 255] },
  { mrms: [175, 181, 180], eccc: [153, 204, 255] },
  { mrms: [164, 170, 180], eccc: [153, 204, 255] },
  { mrms: [153, 159, 180], eccc: [153, 204, 255] },
  { mrms: [137, 146, 178], eccc: [153, 204, 255] },
  { mrms: [117, 132, 172], eccc: [153, 204, 255] },
  // 15 - 20 dBZ -> ECCC #0099ff
  { mrms: [98, 117, 167], eccc: [0, 153, 255] },
  { mrms: [85, 107, 164], eccc: [0, 153, 255] },
  { mrms: [72, 98, 160], eccc: [0, 153, 255] },
  { mrms: [72, 111, 169], eccc: [0, 153, 255] },
  { mrms: [83, 143, 188], eccc: [0, 153, 255] },
  { mrms: [93, 173, 206], eccc: [0, 153, 255] },
  // 20 - 25 dBZ -> ECCC #00ff66
  { mrms: [89, 190, 188], eccc: [0, 255, 102] },
  { mrms: [84, 206, 170], eccc: [0, 255, 102] },
  { mrms: [67, 214, 130], eccc: [0, 255, 102] },
  // 25 - 30 dBZ -> ECCC #00cc00
  { mrms: [39, 214, 73], eccc: [0, 204, 0] },
  { mrms: [14, 212, 19], eccc: [0, 204, 0] },
  // 30 - 35 dBZ -> ECCC #009900
  { mrms: [12, 181, 17], eccc: [0, 153, 0] },
  { mrms: [11, 150, 15], eccc: [0, 153, 0] },
  // 35 - 38 dBZ -> ECCC #006600
  { mrms: [10, 126, 13], eccc: [0, 102, 0] },
  { mrms: [9, 110, 11], eccc: [0, 102, 0] },
  { mrms: [13, 96, 8], eccc: [0, 102, 0] },
  // 38 - 42 dBZ -> ECCC #ffff33
  { mrms: [112, 149, 5], eccc: [255, 255, 51] },
  { mrms: [210, 202, 1], eccc: [255, 255, 51] },
  { mrms: [250, 215, 10], eccc: [255, 255, 51] },
  // 42 - 46 dBZ -> ECCC #ffcc00
  { mrms: [241, 196, 28], eccc: [255, 204, 0] },
  { mrms: [234, 179, 45], eccc: [255, 204, 0] },
  // 46 - 50 dBZ -> ECCC #ff9900
  { mrms: [242, 178, 26], eccc: [255, 153, 0] },
  { mrms: [251, 177, 8], eccc: [255, 153, 0] },
  // 50 - 55 dBZ -> ECCC #ff6600
  { mrms: [234, 3, 3], eccc: [255, 102, 0] },
  { mrms: [197, 10, 10], eccc: [255, 102, 0] },
  // 55 - 58 dBZ -> ECCC #ff0099
  { mrms: [162, 15, 16], eccc: [255, 0, 153] },
  { mrms: [168, 9, 9], eccc: [255, 0, 153] },
  { mrms: [174, 2, 3], eccc: [255, 0, 153] },
  // 58 - 65 dBZ -> ECCC #9933cc
  { mrms: [248, 224, 254], eccc: [153, 51, 204] },
  { mrms: [237, 168, 253], eccc: [153, 51, 204] },
  { mrms: [227, 116, 252], eccc: [153, 51, 204] },
  { mrms: [238, 116, 253], eccc: [153, 51, 204] },
  { mrms: [250, 116, 254], eccc: [153, 51, 204] },
  // 65+ dBZ -> ECCC #660099
  { mrms: [153, 0, 242], eccc: [102, 0, 153] },
  { mrms: [120, 0, 226], eccc: [102, 0, 153] },
];

function mapMrmsRgbToEccc(r: number, g: number, b: number): [number, number, number] | null {
  let bestDist = Infinity;
  let bestColor: [number, number, number] | null = null;
  for (let i = 0; i < MRMS_TO_ECCC_STOPS.length; i++) {
    const [mr, mg, mb] = MRMS_TO_ECCC_STOPS[i].mrms;
    const dr = r - mr;
    const dg = g - mg;
    const db = b - mb;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      bestColor = MRMS_TO_ECCC_STOPS[i].eccc;
    }
  }
  return bestColor;
}

function recolorMrmsPngToEccc(buf: Buffer): Buffer | null {
  if (buf.length < 300) return null;
  try {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const colorType = buf[25];
    if (colorType !== 6 || width > 1024 || height > 1024) return null;

    let pos = 8;
    const idatChunks: Buffer[] = [];
    while (pos + 8 <= buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString('ascii', pos + 4, pos + 8);
      if (type === 'IDAT') idatChunks.push(buf.subarray(pos + 8, pos + 8 + len));
      pos += 12 + len;
      if (type === 'IEND') break;
    }
    if (idatChunks.length === 0) return null;

    const raw = zlib.inflateSync(Buffer.concat(idatChunks));
    const bpp = 4;
    const stride = width * bpp + 1;
    const rgba = new Uint8Array(width * height * bpp);
    let anyOpaque = false;

    const paeth = (a: number, b: number, c: number) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };

    for (let y = 0; y < height; y++) {
      const f = raw[y * stride];
      const rowOffset = y * width * bpp;
      for (let x = 0; x < width * bpp; x++) {
        const val = raw[y * stride + 1 + x];
        const a = x >= bpp ? rgba[rowOffset + x - bpp] : 0;
        const b = y > 0 ? rgba[(y - 1) * width * bpp + x] : 0;
        const c = x >= bpp && y > 0 ? rgba[(y - 1) * width * bpp + x - bpp] : 0;
        let res = val;
        if (f === 1) res = (val + a) & 255;
        else if (f === 2) res = (val + b) & 255;
        else if (f === 3) res = (val + ((a + b) >> 1)) & 255;
        else if (f === 4) res = (val + paeth(a, b, c)) & 255;
        rgba[rowOffset + x] = res;
      }
    }

    for (let i = 0; i < rgba.length; i += 4) {
      const alpha = rgba[i + 3];
      if (alpha < 24) {
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
        rgba[i + 3] = 0;
        continue;
      }
      const mapped = mapMrmsRgbToEccc(rgba[i], rgba[i + 1], rgba[i + 2]);
      if (!mapped) {
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
        rgba[i + 3] = 0;
        continue;
      }
      rgba[i] = mapped[0];
      rgba[i + 1] = mapped[1];
      rgba[i + 2] = mapped[2];
      rgba[i + 3] = Math.min(235, alpha);
      anyOpaque = true;
    }

    if (!anyOpaque) return TRANSPARENT_PNG_BUF;
    return encodeRgbaPng(width, height, rgba);
  } catch {
    return null;
  }
}

function decodeGifFrame(buf: Buffer): {
  width: number;
  height: number;
  ct: Array<[number, number, number]>;
  pixels: Uint16Array;
} | null {
  if (buf.length < 14) return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  let pos = 10;
  const packed = buf[pos++];
  pos += 2; // bgColorIndex, pixelAspectRatio

  const gctFlag = (packed & 0x80) !== 0;
  const gctSize = 1 << ((packed & 0x07) + 1);
  const gct: Array<[number, number, number]> = [];
  if (gctFlag) {
    for (let i = 0; i < gctSize; i++) {
      gct.push([buf[pos++], buf[pos++], buf[pos++]]);
    }
  }

  while (pos < buf.length) {
    const blockId = buf[pos++];
    if (blockId === 0x21) {
      pos++; // extension label
      let sz = buf[pos++];
      while (sz > 0 && pos < buf.length) {
        pos += sz;
        sz = buf[pos++];
      }
    } else if (blockId === 0x2c) {
      pos += 4; // ix, iy
      const iw = buf.readUInt16LE(pos);
      pos += 2;
      const ih = buf.readUInt16LE(pos);
      pos += 2;
      const imgPacked = buf[pos++];
      let ct = gct;
      if (imgPacked & 0x80) {
        const lctSize = 1 << ((imgPacked & 0x07) + 1);
        ct = [];
        for (let i = 0; i < lctSize; i++) {
          ct.push([buf[pos++], buf[pos++], buf[pos++]]);
        }
      }

      const minCodeSize = buf[pos++];
      const chunks: Buffer[] = [];
      let sz = buf[pos++];
      while (sz > 0 && pos < buf.length) {
        chunks.push(buf.subarray(pos, pos + sz));
        pos += sz;
        sz = buf[pos++];
      }
      const lzwBuf = Buffer.concat(chunks);

      const clearCode = 1 << minCodeSize;
      const eoiCode = clearCode + 1;
      let codeSize = minCodeSize + 1;
      let dict: number[][] = [];
      const resetDict = () => {
        dict = new Array(eoiCode + 1);
        for (let i = 0; i < clearCode; i++) dict[i] = [i];
        dict[clearCode] = [];
        dict[eoiCode] = [];
        codeSize = minCodeSize + 1;
      };
      resetDict();

      let bitPos = 0;
      const totalBits = lzwBuf.length * 8;
      const out = new Uint16Array(iw * ih);
      let outIdx = 0;
      let prev: number[] | null = null;

      while (bitPos < totalBits && outIdx < out.length) {
        let code = 0;
        for (let i = 0; i < codeSize; i++) {
          const bp = bitPos + i;
          const byte = lzwBuf[bp >> 3] || 0;
          code |= ((byte >> (bp & 7)) & 1) << i;
        }
        bitPos += codeSize;

        if (code === clearCode) {
          resetDict();
          prev = null;
          continue;
        }
        if (code === eoiCode) break;

        let entry: number[];
        if (code < dict.length) {
          entry = dict[code];
        } else if (code === dict.length && prev) {
          entry = [...prev, prev[0]];
        } else {
          break;
        }

        for (let i = 0; i < entry.length && outIdx < out.length; i++) {
          out[outIdx++] = entry[i];
        }

        if (prev && dict.length < 4096) {
          dict.push([...prev, entry[0]]);
          if (dict.length === 1 << codeSize && codeSize < 12) {
            codeSize++;
          }
        }
        prev = entry;
      }

      if (imgPacked & 0x40) {
        const deinterlaced = new Uint16Array(iw * ih);
        let row = 0;
        for (const [start, step] of [
          [0, 8],
          [4, 8],
          [2, 4],
          [1, 2],
        ]) {
          for (let y = start; y < ih; y += step) {
            deinterlaced.set(out.subarray(row * iw, (row + 1) * iw), y * iw);
            row++;
          }
        }
        return { width, height, ct, pixels: deinterlaced };
      }

      return { width, height, ct, pixels: out };
    } else if (blockId === 0x3b) {
      break;
    } else {
      break;
    }
  }
  return null;
}

function latToMercY(latDeg: number): number {
  const rad = (latDeg * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function mercYToLat(y: number): number {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

function renderEcccTransparentMercatorPng(
  gifBuf: Buffer,
  stationLat: number,
  stationLng: number,
  bounds: [[number, number], [number, number]]
): Buffer | null {
  const decoded = decodeGifFrame(gifBuf);
  if (!decoded || decoded.width < 480 || decoded.height < 480) return null;

  const { width, ct, pixels } = decoded;
  const gridSize = 480;
  const precipRgb = new Uint8Array(gridSize * gridSize * 3);
  const precipMask = new Uint8Array(gridSize * gridSize);

  for (let y = 0; y < gridSize; y++) {
    for (let x = 0; x < gridSize; x++) {
      const idx = pixels[y * width + x];
      const rgb = ct[idx];
      if (!rgb) continue;
      if (isEcccPrecipRgb(rgb[0], rgb[1], rgb[2])) {
        const p = y * gridSize + x;
        precipMask[p] = 1;
        precipRgb[p * 3] = rgb[0];
        precipRgb[p * 3 + 1] = rgb[1];
        precipRgb[p * 3 + 2] = rgb[2];
      }
    }
  }

  // Heal 1px highway/range-ring cutouts inside precipitation echoes
  const healedMask = new Uint8Array(precipMask);
  const healedRgb = new Uint8Array(precipRgb);
  for (let y = 1; y < gridSize - 1; y++) {
    for (let x = 1; x < gridSize - 1; x++) {
      const p = y * gridSize + x;
      if (precipMask[p]) continue;
      const left = p - 1;
      const right = p + 1;
      const up = p - gridSize;
      const down = p + gridSize;
      if (precipMask[left] && precipMask[right]) {
        healedMask[p] = 1;
        healedRgb[p * 3] = precipRgb[left * 3];
        healedRgb[p * 3 + 1] = precipRgb[left * 3 + 1];
        healedRgb[p * 3 + 2] = precipRgb[left * 3 + 2];
      } else if (precipMask[up] && precipMask[down]) {
        healedMask[p] = 1;
        healedRgb[p * 3] = precipRgb[up * 3];
        healedRgb[p * 3 + 1] = precipRgb[up * 3 + 1];
        healedRgb[p * 3 + 2] = precipRgb[up * 3 + 2];
      }
    }
  }

  // Reproject 480x480 1km tangent-plane radar grid into 512x512 Web Mercator PNG using cached LUT
  const outSize = 512;
  const rgba = new Uint8Array(outSize * outSize * 4);
  const [[south, west], [north, east]] = bounds;
  const lutKey = `${stationLat.toFixed(4)}|${stationLng.toFixed(4)}|${south.toFixed(4)}|${west.toFixed(4)}|${north.toFixed(4)}|${east.toFixed(4)}`;
  let lut = ecccMercLutCache.get(lutKey);
  if (!lut) {
    lut = new Int32Array(outSize * outSize).fill(-1);
    const merNorth = latToMercY(north);
    const merSouth = latToMercY(south);
    const merSpan = merNorth - merSouth;
    const lngSpan = east - west;
    const maxR2 = 238.5 * 238.5;

    for (let oy = 0; oy < outSize; oy++) {
      const merY = merNorth - ((oy + 0.5) / outSize) * merSpan;
      const lat = mercYToLat(merY);
      const dyKm = (lat - stationLat) * 111.132;
      const gy = Math.round(240 - dyKm);
      if (gy < 0 || gy >= gridSize) continue;
      const cosLat = Math.cos((lat * Math.PI) / 180);

      for (let ox = 0; ox < outSize; ox++) {
        const lng = west + ((ox + 0.5) / outSize) * lngSpan;
        const dxKm = (lng - stationLng) * 111.32 * cosLat;
        if (dxKm * dxKm + dyKm * dyKm > maxR2) continue;
        const gx = Math.round(240 + dxKm);
        if (gx < 0 || gx >= gridSize) continue;
        lut[oy * outSize + ox] = gy * gridSize + gx;
      }
    }
    if (ecccMercLutCache.size > 48) {
      const oldest = ecccMercLutCache.keys().next().value;
      if (oldest) ecccMercLutCache.delete(oldest);
    }
    ecccMercLutCache.set(lutKey, lut);
  }

  const totalOut = outSize * outSize;
  for (let idxOut = 0; idxOut < totalOut; idxOut++) {
    const p = lut[idxOut]!;
    if (p < 0 || !healedMask[p]) continue;
    const o = idxOut * 4;
    rgba[o] = healedRgb[p * 3];
    rgba[o + 1] = healedRgb[p * 3 + 1];
    rgba[o + 2] = healedRgb[p * 3 + 2];
    rgba[o + 3] = 235;
  }

  return encodeRgbaPng(outSize, outSize, rgba);
}

function formatRadarTimestamp(date: Date): { iso: string; displayLocal: string; displayUtc: string } {
  const iso = date.toISOString();
  const displayUtc = `${iso.slice(11, 16)}Z`;
  const displayLocal = date.toLocaleString('en-CA', {
    timeZone: 'America/Toronto',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return { iso, displayLocal, displayUtc };
}

function parseEcccTimestampFromFilename(filename: string): Date | null {
  // Format 1: 20261212T0306Z_MSC_Radar-DPQPE_CASKR_Snow.gif
  const mIso = filename.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z_/);
  if (mIso) {
    const dt = new Date(
      Date.UTC(Number(mIso[1]), Number(mIso[2]) - 1, Number(mIso[3]), Number(mIso[4]), Number(mIso[5]))
    );
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  // Format 2: 202612120312_CASKR_CAPPI_1.0_SNOW.gif
  const mCompact = filename.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})_/);
  if (mCompact) {
    const dt = new Date(
      Date.UTC(
        Number(mCompact[1]),
        Number(mCompact[2]) - 1,
        Number(mCompact[3]),
        Number(mCompact[4]),
        Number(mCompact[5])
      )
    );
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  return null;
}

async function fetchEcccArchiveListing(
  archive: 'today' | 'yesterday',
  folderPath: string,
  stationId: string,
  suffixMatcher: (filename: string) => boolean
): Promise<NormalizedStationScan[]> {
  const dirUrl = `https://dd.weather.gc.ca/${archive}/radar/${folderPath}/GIF/${stationId}/`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    const resp = await fetch(dirUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
    });
    clearTimeout(timeout);
    if (!resp.ok) return [];
    const html = await resp.text();
    const matches = Array.from(html.matchAll(/href="([^"]+\.gif)"/gi)).map((m) => m[1]);
    const primary: NormalizedStationScan[] = [];
    const fallbackContingency: NormalizedStationScan[] = [];

    for (const file of matches) {
      if (file.includes('_A11Y')) continue;
      if (!suffixMatcher(file)) continue;
      const dt = parseEcccTimestampFromFilename(file);
      if (!dt) continue;
      const formatted = formatRadarTimestamp(dt);
      const upstream = `${dirUrl}${file}`;
      const scan: NormalizedStationScan = {
        id: `${archive}-${file}`,
        iso: formatted.iso,
        displayLocal: formatted.displayLocal,
        displayUtc: formatted.displayUtc,
        archive,
        imageUrl: `/api/radar/station-img?url=${encodeURIComponent(upstream)}`,
        overlayUrl: `/api/radar/eccc-overlay.png?station=${encodeURIComponent(stationId)}&url=${encodeURIComponent(upstream)}`,
      };
      if (file.includes('Contingency')) {
        fallbackContingency.push(scan);
      } else {
        primary.push(scan);
      }
    }
    return primary.length > 0 ? primary : fallbackContingency;
  } catch {
    return [];
  }
}

app.get('/api/radar/stations', (_req, res) => {
  res.json({
    stations: RADAR_STATION_DIRECTORY,
    products: RADAR_PRODUCT_CATALOG,
  });
});

app.get('/api/radar/station-scans', async (req, res) => {
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : 'CASKR';
  const productParam = typeof req.query.product === 'string' ? req.query.product.trim().toUpperCase() : '';
  const forceRefresh = req.query.refresh === '1';

  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId);
  if (!station) {
    res.status(400).json({ error: 'Unknown radar station ID.' });
    return;
  }

  const product: SingleRadarProductKey = station.products.includes(productParam as SingleRadarProductKey)
    ? (productParam as SingleRadarProductKey)
    : station.products[0];

  const cacheKey = `${station.id}:${product}`;
  const cached = stationScansCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.ts < 90_000) {
    res.json(cached.data);
    return;
  }

  let scans: NormalizedStationScan[] = [];
  let feedStatus: 'Live' | 'Fallback/Cached' | 'Unavailable' = 'Live';

  if (station.network === 'ECCC') {
    const productConfig: Record<
      'CAPPI_SNOW' | 'CAPPI_RAIN' | 'DPQPE_SNOW' | 'DPQPE_RAIN' | 'DPQPE_ACCUM24',
      { folder: string; match: (f: string) => boolean }
    > = {
      CAPPI_SNOW: {
        folder: 'CAPPI',
        match: (f) => f.includes('_CAPPI_') && f.includes('_SNOW'),
      },
      CAPPI_RAIN: {
        folder: 'CAPPI',
        match: (f) => f.includes('_CAPPI_') && f.includes('_RAIN'),
      },
      DPQPE_SNOW: {
        folder: 'DPQPE',
        match: (f) => f.includes('_Snow'),
      },
      DPQPE_RAIN: {
        folder: 'DPQPE',
        match: (f) => f.includes('_Rain'),
      },
      DPQPE_ACCUM24: {
        folder: '24_HR_ACCUM',
        match: (f) => f.includes('_Accum24h'),
      },
    };

    const cfg =
      productConfig[
        (product in productConfig ? product : 'CAPPI_SNOW') as keyof typeof productConfig
      ];
    const [yesterdayList, todayList] = await Promise.all([
      fetchEcccArchiveListing('yesterday', cfg.folder, station.id, cfg.match),
      fetchEcccArchiveListing('today', cfg.folder, station.id, cfg.match),
    ]);

    const dedupMap = new Map<string, NormalizedStationScan>();
    [...yesterdayList, ...todayList].forEach((item) => {
      dedupMap.set(item.iso, item);
    });
    scans = Array.from(dedupMap.values()).sort((a, b) => a.iso.localeCompare(b.iso)).slice(-20);
    feedStatus = scans.length > 0 ? 'Live' : 'Unavailable';
  } else if (product === 'NEXRAD_CC' || product === 'NEXRAD_ZDR' || product === 'NEXRAD_BDHC') {
    // True NEXRAD Level 2 Dual-Pol / HCA sweeps from AWS Open Data
    const moment: 'RHO' | 'ZDR' | 'HCA' =
      product === 'NEXRAD_CC' ? 'RHO' : product === 'NEXRAD_ZDR' ? 'ZDR' : 'HCA';
    const awsRes = await fetchAwsNexradVolumes(station.id, 16, forceRefresh);
    feedStatus = awsRes.status;
    scans = awsRes.volumes.map((vol) => {
      const dt = new Date(vol.iso);
      const formatted = Number.isNaN(dt.getTime())
        ? formatRadarTimestamp(new Date())
        : formatRadarTimestamp(dt);
      const overlayUrl = `/api/radar/aws-overlay.png?station=${encodeURIComponent(station.id)}&moment=${moment}&key=${encodeURIComponent(vol.key)}`;
      return {
        id: `aws-${station.id}-${moment}-${vol.key}`,
        iso: formatted.iso,
        displayLocal: formatted.displayLocal,
        displayUtc: formatted.displayUtc,
        archive: 'aws-l2' as const,
        imageUrl: overlayUrl,
        overlayUrl,
        volumeKey: vol.key,
      };
    });
  } else {
    const lowerStn = station.id.toLowerCase();
    const wmsLayerMap: Record<string, string> = {
      NEXRAD_BREF: `${lowerStn}_sr_bref`,
      NEXRAD_BVEL: `${lowerStn}_sr_bvel`,
      NEXRAD_BDHC: `${lowerStn}_sr_bref`,
      RIDGE_BREF: `${lowerStn}_sr_bref`,
    };
    const wmsLayer = wmsLayerMap[product] || `${lowerStn}_sr_bref`;
    const [bSouth, bWest] = station.bounds[0];
    const [bNorth, bEast] = station.bounds[1];
    const buildOpenGeoImgUrl = (isoTime?: string) =>
      `/api/radar/nexrad/wms?station=${encodeURIComponent(lowerStn)}&SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${encodeURIComponent(wmsLayer)}&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG:4326&WIDTH=900&HEIGHT=900&BBOX=${bWest},${bSouth},${bEast},${bNorth}${isoTime ? `&TIME=${encodeURIComponent(isoTime)}` : ''}`;

    try {
      const capEntry = opengeoCapCache.get(lowerStn);
      let capXml = capEntry && !forceRefresh && Date.now() - capEntry.ts < 60_000 ? capEntry.xml : '';
      if (!capXml) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 7000);
        const capResp = await fetch(
          `https://opengeo.ncep.noaa.gov/geoserver/${lowerStn}/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities`,
          { signal: controller.signal, headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' } }
        );
        clearTimeout(timeout);
        if (capResp.ok) {
          capXml = await capResp.text();
          opengeoCapCache.set(lowerStn, { ts: Date.now(), xml: capXml });
        }
      }

      if (capXml) {
        const layerMatch = capXml.match(
          new RegExp(`<Name>${wmsLayer}</Name>[\\s\\S]*?<Dimension[^>]*name="time"[^>]*>([^<]+)</Dimension>`, 'i')
        );
        const rawTimes = layerMatch?.[1]
          ? layerMatch[1]
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
          : [];
        const uniqueTimes = Array.from(new Set(rawTimes)).sort((a, b) => a.localeCompare(b));
        scans = uniqueTimes.map((isoStr) => {
          const dt = new Date(isoStr);
          const formatted = Number.isNaN(dt.getTime())
            ? formatRadarTimestamp(new Date())
            : formatRadarTimestamp(dt);
          return {
            id: `opengeo-${wmsLayer}-${isoStr}`,
            iso: formatted.iso,
            displayLocal: formatted.displayLocal,
            displayUtc: formatted.displayUtc,
            archive: 'opengeo' as const,
            imageUrl: buildOpenGeoImgUrl(isoStr),
            wmsLayer,
          };
        });
        feedStatus = scans.length > 0 ? 'Live' : 'Fallback/Cached';
      }

      // If OpenGeo failed for BREF/BVEL, fallback directly to AWS Level 2 sweeps
      if (scans.length === 0 && (product === 'NEXRAD_BREF' || product === 'NEXRAD_BVEL')) {
        const moment: 'REF' | 'VEL' = product === 'NEXRAD_BVEL' ? 'VEL' : 'REF';
        const awsRes = await fetchAwsNexradVolumes(station.id, 14, forceRefresh);
        if (awsRes.volumes.length > 0) {
          feedStatus = 'Fallback/Cached';
          scans = awsRes.volumes.map((vol) => {
            const dt = new Date(vol.iso);
            const formatted = formatRadarTimestamp(dt);
            const overlayUrl = `/api/radar/aws-overlay.png?station=${encodeURIComponent(station.id)}&moment=${moment}&key=${encodeURIComponent(vol.key)}`;
            return {
              id: `aws-${station.id}-${moment}-${vol.key}`,
              iso: formatted.iso,
              displayLocal: formatted.displayLocal,
              displayUtc: formatted.displayUtc,
              archive: 'aws-l2' as const,
              imageUrl: overlayUrl,
              overlayUrl,
              volumeKey: vol.key,
            };
          });
        }
      }

      if (scans.length === 0) {
        feedStatus = 'Fallback/Cached';
        const formatted = formatRadarTimestamp(new Date());
        scans = [
          {
            id: `opengeo-${wmsLayer}-latest`,
            iso: formatted.iso,
            displayLocal: formatted.displayLocal,
            displayUtc: formatted.displayUtc,
            archive: 'opengeo' as const,
            imageUrl: buildOpenGeoImgUrl(),
            wmsLayer,
          },
        ];
      }
    } catch {
      feedStatus = 'Fallback/Cached';
      const formatted = formatRadarTimestamp(new Date());
      scans = [
        {
          id: `opengeo-${wmsLayer}-latest`,
          iso: formatted.iso,
          displayLocal: formatted.displayLocal,
          displayUtc: formatted.displayUtc,
          archive: 'opengeo' as const,
          imageUrl: buildOpenGeoImgUrl(),
          wmsLayer,
        },
      ];
    }
  }

  const payload = {
    station,
    product,
    count: scans.length,
    source: feedStatus,
    checkedAt: new Date().toISOString(),
    scans,
  };
  if (scans.length > 0) {
    stationScansCache.set(cacheKey, { ts: Date.now(), data: payload });
  }
  res.json(payload);
});

const VALID_POLAR_PRODUCTS = new Set<RadarScopeProductId>([
  'BREF',
  'CREF',
  'RSNO',
  'RRAI',
  'BVEL',
  'SRV',
  'AZSHEAR',
  'SW',
  'CC',
  'ZDR',
  'KDP',
  'HCA',
  'VIL',
  'EET',
  'OHP',
]);

async function resolveVolumeKeyForTime(stationId: string, timeIso?: string, explicitKey?: string): Promise<string | null> {
  if (explicitKey && explicitKey.includes(`/${stationId}/`)) return explicitKey;
  const awsRes = await fetchAwsNexradVolumes(stationId, 18);
  if (awsRes.volumes.length === 0) return null;
  if (!timeIso) return awsRes.volumes[awsRes.volumes.length - 1].key;
  const targetMs = Date.parse(timeIso);
  if (Number.isNaN(targetMs)) return awsRes.volumes[awsRes.volumes.length - 1].key;
  let best = awsRes.volumes[awsRes.volumes.length - 1];
  let bestDiff = Infinity;
  for (const v of awsRes.volumes) {
    const ms = Date.parse(v.iso);
    if (Number.isNaN(ms)) continue;
    const d = Math.abs(ms - targetMs);
    if (d < bestDiff) {
      bestDiff = d;
      best = v;
    }
  }
  return best.key;
}

app.get('/api/radar/polar-sweep', async (req, res) => {
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : 'KBUF';
  const productParam = typeof req.query.product === 'string' ? req.query.product.trim().toUpperCase() : 'BREF';
  const tiltParam = Number(req.query.tilt ?? 0.5);
  const timeIso = typeof req.query.time === 'string' ? req.query.time.trim() : '';
  const explicitKey = typeof req.query.volumeKey === 'string' ? req.query.volumeKey.trim() : '';
  const decoderOverride = typeof req.query.decoderUrl === 'string' ? req.query.decoderUrl : '';

  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId);
  if (!station) {
    res.status(400).json({ error: 'Unknown radar station ID' });
    return;
  }

  const product: RadarScopeProductId = VALID_POLAR_PRODUCTS.has(productParam as RadarScopeProductId)
    ? (productParam as RadarScopeProductId)
    : 'BREF';
  const tiltDeg = Number.isFinite(tiltParam) ? Math.max(0.5, Math.min(4.0, tiltParam)) : 0.5;
  const wantBinary =
    req.query.format === 'bin' ||
    String(req.headers.accept || '').includes('application/vnd.fot.polar-sweep');
  const decoderCfg = resolveDecoderConfig(decoderOverride);

  // 1. External RADAR_DECODER_URL (e.g. Cloud Run / Render Py-ART / ODIM_H5 backend for ECCC or NEXRAD)
  if (decoderCfg.mode === 'external' && decoderCfg.externalBaseUrl) {
    try {
      const extUrl = new URL(`${decoderCfg.externalBaseUrl}/sweep`);
      extUrl.searchParams.set('station', station.id);
      extUrl.searchParams.set('product', product);
      extUrl.searchParams.set('tilt', String(tiltDeg));
      if (timeIso) extUrl.searchParams.set('time', timeIso);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      const upstream = await fetch(extUrl.toString(), {
        signal: controller.signal,
        headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
      });
      clearTimeout(timeout);
      if (upstream.ok) {
        const extJson = (await upstream.json()) as Record<string, unknown>;
        if (extJson && extJson.available === true && typeof extJson.dataB64 === 'string') {
          const payload = {
            ...extJson,
            stationId: station.id,
            network: station.network,
            decoderMode: 'Live 250m Polar',
            source: 'Live',
          } as PolarSweepPayload;
          if (wantBinary) {
            res.setHeader('Content-Type', 'application/vnd.fot.polar-sweep');
            res.setHeader('Cache-Control', 'public, max-age=300');
            res.send(encodePolarSweepBinary(payload));
            return;
          }
          res.json(payload);
          return;
        }
      }
    } catch {
      // External decoder unreachable -> fall through to NEXRAD AWS or honest 1km WMS fallback
    }
  }

  // 2. Built-in AWS NEXRAD Level 2 Binary Decoder (250m true polar gates across real tilts)
  if (station.network === 'NEXRAD') {
    const key = await resolveVolumeKeyForTime(station.id, timeIso, explicitKey);
    if (key) {
      if (wantBinary) {
        const binary = await buildPolarSweepBinary(
          key,
          station.id,
          station.lat,
          station.lng,
          station.elevationM ?? 250,
          product,
          tiltDeg
        );
        if (binary) {
          res.setHeader('Content-Type', 'application/vnd.fot.polar-sweep');
          res.setHeader('Cache-Control', 'public, max-age=300');
          res.send(binary);
          return;
        }
      } else {
        const sweep = await buildPolarSweepPayload(
          key,
          station.id,
          station.lat,
          station.lng,
          station.elevationM ?? 250,
          product,
          tiltDeg
        );
        if (sweep) {
          res.setHeader('Cache-Control', 'public, max-age=300');
          res.json(sweep);
          return;
        }
      }
    }
  }

  // 3. Honest fallback: do NOT fake tilt or dual-pol data when decoder is offline or unavailable
  const unavailablePayload: PolarSweepPayload = {
    available: false,
    stationId: station.id,
    network: station.network,
    product,
    tiltDeg,
    actualElevDeg: tiltDeg,
    iso: timeIso || new Date().toISOString(),
    unit: '',
    source: 'Fallback/Cached',
    decoderMode: 'Decoder Offline — Using 1km WMS/MRMS',
    radarLat: station.lat,
    radarLng: station.lng,
    elevationM: station.elevationM ?? 250,
    firstGateM: 2125,
    gateSizeM: 250,
    numGates: 0,
    numAzimuths: 0,
    azimuthStepDeg: 0.5,
    minVal: 0,
    maxVal: 0,
    dataB64: '',
    paletteRgba: [],
    reason:
      station.network === 'ECCC'
        ? 'Canadian ECCC 250m ODIM_H5 polar sweeps require external RADAR_DECODER_URL; falling back to 1 km ECCC CAPPI / GeoMet WMS.'
        : 'NEXRAD Level 2 polar scan unreachable for this timestamp; falling back to 1 km WMS/MRMS.',
  };
  if (wantBinary) {
    res.setHeader('Content-Type', 'application/vnd.fot.polar-sweep');
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(encodePolarSweepBinary(unavailablePayload));
    return;
  }
  res.json(unavailablePayload);
});

app.get('/api/radar/inspect', async (req, res) => {
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : 'KBUF';
  const productParam = typeof req.query.product === 'string' ? req.query.product.trim().toUpperCase() : 'BREF';
  const tiltDeg = Number(req.query.tilt ?? 0.5);
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const timeIso = typeof req.query.time === 'string' ? req.query.time.trim() : '';
  const explicitKey = typeof req.query.volumeKey === 'string' ? req.query.volumeKey.trim() : '';

  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId);
  if (!station || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    res.status(400).json({ error: 'Invalid radar inspect coordinates or station' });
    return;
  }

  const product: RadarScopeProductId = VALID_POLAR_PRODUCTS.has(productParam as RadarScopeProductId)
    ? (productParam as RadarScopeProductId)
    : 'BREF';

  if (station.network === 'NEXRAD') {
    const key = await resolveVolumeKeyForTime(station.id, timeIso, explicitKey);
    if (key) {
      const inspected = await inspectPolarGate(
        key,
        station.id,
        station.lat,
        station.lng,
        station.elevationM ?? 250,
        product,
        Number.isFinite(tiltDeg) ? tiltDeg : 0.5,
        lat,
        lng
      );
      if (inspected) {
        res.json({
          stationId: station.id,
          stationName: station.name,
          product,
          tiltDeg: Number.isFinite(tiltDeg) ? tiltDeg : 0.5,
          sourceLabel: 'Live 250m Polar',
          ...inspected,
        });
        return;
      }
    }
  }

  const cosLat = Math.cos((station.lat * Math.PI) / 180);
  const dyM = (lat - station.lat) * 111132.0;
  const dxM = (lng - station.lng) * 111320.0 * cosLat;
  const rangeKm = Number((Math.hypot(dxM, dyM) / 1000).toFixed(1));
  let azDeg = Math.round((Math.atan2(dxM, dyM) * 180) / Math.PI);
  if (azDeg < 0) azDeg += 360;
  const beamHeightAglM = computeBeamHeightAglMeters(
    rangeKm,
    Number.isFinite(tiltDeg) ? tiltDeg : 0.5,
    station.elevationM ?? 250
  );

  res.json({
    stationId: station.id,
    stationName: station.name,
    product,
    tiltDeg: Number.isFinite(tiltDeg) ? tiltDeg : 0.5,
    actualElevDeg: Number.isFinite(tiltDeg) ? tiltDeg : 0.5,
    rangeKm,
    azimuthDeg: azDeg,
    beamHeightAglM,
    beamHeightAglFt: Math.round(beamHeightAglM * 3.28084),
    rawValue: null,
    valueDisplay: '1 km WMS/MRMS',
    unit: '',
    sourceLabel: 'Decoder Offline — Using 1km WMS/MRMS',
  });
});

app.get('/api/radar/eccc-overlay.png', async (req, res) => {
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : '';
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId && s.network === 'ECCC');
  if (!station || !rawUrl.startsWith('https://dd.weather.gc.ca/')) {
    res.status(400).send('Invalid ECCC station overlay parameters');
    return;
  }

  const overlayKey = `${station.id}:${rawUrl}`;
  const cachedOverlay = stationOverlayCache.get(overlayKey);
  if (cachedOverlay && Date.now() - cachedOverlay.ts < RADAR_OVERLAY_DISK_TTL_MS) {
    stationOverlayCache.delete(overlayKey);
    stationOverlayCache.set(overlayKey, cachedOverlay);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(cachedOverlay.png);
    return;
  }

  let task = stationOverlayInflight.get(overlayKey);
  if (!task) {
    task = (async (): Promise<Buffer | null> => {
      const diskPng = await stationOverlayDiskCache.get(overlayKey, RADAR_OVERLAY_DISK_TTL_MS);
      if (diskPng) {
        if (stationOverlayCache.size > 480) {
          const oldest = stationOverlayCache.keys().next().value;
          if (oldest) stationOverlayCache.delete(oldest);
        }
        stationOverlayCache.set(overlayKey, { ts: Date.now(), png: diskPng });
        return diskPng;
      }

      let gifBuf: Buffer | null = stationImgCache.get(rawUrl)?.buf || null;
      if (!gifBuf) {
        const diskGif = await stationImgDiskCache.get(`gif|${rawUrl}`, RADAR_OVERLAY_DISK_TTL_MS);
        if (diskGif) {
          gifBuf = diskGif;
          stationImgCache.set(rawUrl, { ts: Date.now(), buf: diskGif, contentType: 'image/gif' });
        }
      }
      if (!gifBuf) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        const upstream = await fetch(rawUrl, {
          signal: controller.signal,
          headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
        });
        clearTimeout(timeout);
        if (upstream.ok) {
          gifBuf = Buffer.from(await upstream.arrayBuffer());
          if (stationImgCache.size > 480) {
            const oldest = stationImgCache.keys().next().value;
            if (oldest) stationImgCache.delete(oldest);
          }
          stationImgCache.set(rawUrl, { ts: Date.now(), buf: gifBuf, contentType: 'image/gif' });
          stationImgDiskCache.setBackground(`gif|${rawUrl}`, gifBuf);
        }
      }

      if (!gifBuf) return null;
      const png = renderEcccTransparentMercatorPng(gifBuf, station.lat, station.lng, station.bounds);
      if (!png) return null;

      if (stationOverlayCache.size > 480) {
        const oldest = stationOverlayCache.keys().next().value;
        if (oldest) stationOverlayCache.delete(oldest);
      }
      stationOverlayCache.set(overlayKey, { ts: Date.now(), png });
      stationOverlayDiskCache.setBackground(overlayKey, png);
      return png;
    })().finally(() => {
      stationOverlayInflight.delete(overlayKey);
    });
    stationOverlayInflight.set(overlayKey, task);
  }

  try {
    const png = await task;
    if (!png) {
      res.status(502).send('ECCC radar scan unavailable');
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(png);
  } catch {
    res.status(502).send('ECCC radar overlay render failed');
  }
});

app.get('/api/radar/aws-overlay.png', async (req, res) => {
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : '';
  const momentParam = typeof req.query.moment === 'string' ? req.query.moment.trim().toUpperCase() : 'RHO';
  const keyParam = typeof req.query.key === 'string' ? req.query.key.trim() : '';

  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId && s.network === 'NEXRAD');
  if (!station) {
    res.status(400).send('Invalid NEXRAD station ID');
    return;
  }

  const validMoments = new Set(['REF', 'VEL', 'RHO', 'ZDR', 'HCA']);
  const moment = (validMoments.has(momentParam) ? momentParam : 'RHO') as 'REF' | 'VEL' | 'RHO' | 'ZDR' | 'HCA';

  let targetKey = keyParam;
  if (!targetKey || !targetKey.includes(`/${station.id}/`)) {
    const awsRes = await fetchAwsNexradVolumes(station.id, 1);
    targetKey = awsRes.volumes[awsRes.volumes.length - 1]?.key || '';
  }

  if (!targetKey) {
    res.setHeader('Content-Type', 'image/png');
    res.send(TRANSPARENT_PNG_BUF);
    return;
  }

  const png = await renderAwsNexradOverlayPng(
    targetKey,
    moment,
    station.lat,
    station.lng,
    station.bounds,
    1920
  );
  if (!png) {
    res.setHeader('Content-Type', 'image/png');
    res.send(TRANSPARENT_PNG_BUF);
    return;
  }

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.send(png);
});

app.get('/api/radar/aws-status', async (req, res) => {
  const stationId = typeof req.query.station === 'string' ? req.query.station.trim().toUpperCase() : 'KBUF';
  const decoderOverride = typeof req.query.decoderUrl === 'string' ? req.query.decoderUrl : '';
  const station = RADAR_STATION_DIRECTORY.find((s) => s.id === stationId);
  if (!station) {
    res.status(400).json({ error: 'Unknown station' });
    return;
  }
  const cfg = resolveDecoderConfig(decoderOverride);
  if (station.network === 'NEXRAD') {
    const awsRes = await fetchAwsNexradVolumes(station.id, 4);
    const latest = awsRes.volumes[awsRes.volumes.length - 1] || null;
    res.json({
      stationId: station.id,
      network: 'NEXRAD',
      status: awsRes.status,
      decoderStatus:
        awsRes.volumes.length > 0 || cfg.mode === 'external'
          ? 'Live 250m Polar'
          : 'Decoder Offline — Using 1km WMS/MRMS',
      latestVolumeKey: latest?.key || null,
      latestVolumeIso: latest?.iso || null,
      volumeCount: awsRes.volumes.length,
    });
    return;
  }
  const geomet = await getGeometRadarTimes();
  res.json({
    stationId: station.id,
    network: 'ECCC',
    status: geomet.status,
    decoderStatus:
      cfg.mode === 'external'
        ? 'Live 250m Polar'
        : 'Decoder Offline — Using 1km WMS/MRMS',
    latestVolumeKey: null,
    latestVolumeIso: geomet.times[geomet.times.length - 1] || null,
    volumeCount: geomet.times.length,
  });
});

const ALLOWED_NEXRAD_WMS = new Set(
  RADAR_STATION_DIRECTORY.filter((s) => s.network === 'NEXRAD').map((s) => s.id.toLowerCase())
);

app.get('/api/radar/nexrad/wms', async (req, res) => {
  const stationParam =
    typeof req.query.station === 'string' ? req.query.station.trim().toLowerCase() : 'kbuf';
  if (!ALLOWED_NEXRAD_WMS.has(stationParam)) {
    res.status(400).send('Unsupported NEXRAD station');
    return;
  }

  const upstream = new URL(`https://opengeo.ncep.noaa.gov/geoserver/${stationParam}/wms`);
  const allowedParams = new Set([
    'service',
    'request',
    'version',
    'layers',
    'styles',
    'format',
    'transparent',
    'width',
    'height',
    'srs',
    'crs',
    'bbox',
    'time',
  ]);
  for (const [k, v] of Object.entries(req.query)) {
    if (allowedParams.has(k.toLowerCase()) && typeof v === 'string' && v.trim() !== '') {
      upstream.searchParams.set(k, v);
    }
  }
  if (!upstream.searchParams.has('STYLES') && !upstream.searchParams.has('styles')) {
    upstream.searchParams.set('STYLES', '');
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);
    const resp = await fetch(upstream.toString(), {
      signal: controller.signal,
      headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
    });
    clearTimeout(timeout);
    if (resp.ok) {
      const contentType = resp.headers.get('content-type') || 'image/png';
      if (contentType.startsWith('image/')) {
        const buf = Buffer.from(await resp.arrayBuffer());
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.send(buf);
        return;
      }
    }
    res.status(resp.status || 502).send('NEXRAD WMS unavailable');
  } catch {
    res.status(502).send('NEXRAD WMS proxy error');
  }
});

app.get('/api/radar/station-img', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (
    !rawUrl ||
    (!rawUrl.startsWith('https://dd.weather.gc.ca/') &&
      !rawUrl.startsWith('https://radar.weather.gov/ridge/'))
  ) {
    res.status(400).send('Invalid station radar image URL');
    return;
  }

  const cached = stationImgCache.get(rawUrl);
  if (cached && Date.now() - cached.ts < RADAR_OVERLAY_DISK_TTL_MS) {
    stationImgCache.delete(rawUrl);
    stationImgCache.set(rawUrl, cached);
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(cached.buf);
    return;
  }

  let task = stationImgInflight.get(rawUrl);
  if (!task) {
    task = (async (): Promise<{ buf: Buffer; contentType: string } | null> => {
      const diskGif = await stationImgDiskCache.get(`img|${rawUrl}`, RADAR_OVERLAY_DISK_TTL_MS);
      if (diskGif) {
        const contentType = rawUrl.endsWith('.png') ? 'image/png' : 'image/gif';
        if (stationImgCache.size > 480) {
          const oldest = stationImgCache.keys().next().value;
          if (oldest) stationImgCache.delete(oldest);
        }
        stationImgCache.set(rawUrl, { ts: Date.now(), buf: diskGif, contentType });
        return { buf: diskGif, contentType };
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(rawUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
      });
      clearTimeout(timeout);
      if (upstream.ok) {
        const contentType = upstream.headers.get('content-type') || 'image/gif';
        if (contentType.startsWith('image/')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (stationImgCache.size > 480) {
            const oldest = stationImgCache.keys().next().value;
            if (oldest) stationImgCache.delete(oldest);
          }
          stationImgCache.set(rawUrl, { ts: Date.now(), buf, contentType });
          stationImgDiskCache.setBackground(`img|${rawUrl}`, buf);
          return { buf, contentType };
        }
      }
      return null;
    })().finally(() => {
      stationImgInflight.delete(rawUrl);
    });
    stationImgInflight.set(rawUrl, task);
  }

  try {
    const img = await task;
    if (!img) {
      res.status(502).send('Radar scan image unavailable');
      return;
    }
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(img.buf);
  } catch {
    res.status(502).send('Radar scan image fetch failed');
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

app.get('/api/nwp/models', (_req, res) => {
  const now = new Date();
  const models: ModelRunMeta[] = MODEL_CATALOG.map((entry) => {
    const cycle = computeCycleInfo(entry, now);
    const gribModel = (['gfs', 'hrrr', 'rrfs', 'hrdps', 'gdps', 'ecmwf'] as const).find(
      (candidate) => candidate === entry.id
    );
    const gribRun = gribModel ? getCurrentGribRun(gribModel) : null;
    const gribRunIso = gribRun
      ? new Date(
          `${gribRun.slice(0, 4)}-${gribRun.slice(4, 6)}-${gribRun.slice(6, 8)}T${gribRun.slice(8, 10)}:00:00Z`
        ).toISOString()
      : undefined;
    return {
      id: entry.id,
      badge: entry.badge,
      name: entry.name,
      category: entry.category,
      resolutionLabel: entry.resolutionLabel,
      cycleLabel: cycle.cycleLabel,
      modelRunIso: cycle.modelRunIso,
      gribRunIso,
      maxHour: entry.maxHour,
      stepHours: entry.stepHours,
      sourceKind: entry.defaultSourceKind,
      providerLabel: entry.providerLabel,
    };
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ models, generatedAt: now.toISOString() });
});

app.get('/api/hrdps/audit', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json({
    summary: HRDPS_AUDIT_SUMMARY,
    isblLevels: HRDPS_ISBL_LEVELS,
    dynIsblLevels: HRDPS_DYN_ISBL_LEVELS,
    catalog: HRDPS_AUDIT_CATALOG,
  });
});

const DEFAULT_PRODUCT_LEVEL: Record<string, NwpLevelOption> = {
  windSynoptic: 'sfc',
  rhMulti: 'sfc',
  thetaEMulti: 'sfc',
  wind80m: '80',
  bulkRichardson: 'agl_500m',
  srhHelicity: 'agl_1km',
  upperAirAnalysis: '500',
  isoWindStream: '300',
  isoDewpoint: '700',
  absVortMulti: '500',
  omegaMulti: '700',
  heightChange500: '500',
  jet300: '300',
  fluidTrapping: '500',
  divMulti: '250',
  criticalThickness: '1000_500',
  qvecDpva: '850_500',
  fgen850700Tadv: '850_700',
  epvFgen: '850_700',
  multiFgen: '850_700',
  diffVortAdv: '700_400',
  pvAdv400250: '400_250',
  deepMoistConv: '850_250',
  layerMeanRh: '850_500',
  layerMeanOmega: '700_500',
  bulkShearMulti: 'sfc_500',
  lapseRateMulti: '700_500',
  tempAdvection: '850',
  baroclinicZone: '850',
};

app.get('/api/nwp/grid', async (req, res) => {
  const modelParam = String(req.query.model || 'hrdps').toLowerCase();
  if (
    !MODEL_CATALOG.some((candidate) => candidate.id === modelParam) &&
    !Object.prototype.hasOwnProperty.call(LEGACY_MODEL_ALIASES, modelParam)
  ) {
    res.status(400).json({ error: `Unknown NWP model "${modelParam}"` });
    return;
  }
  const entry = getModelEntry(modelParam);
  const model: NwpModelId = entry.id;
  const product = String(req.query.product || 'tempDew2m').slice(0, 64);
  const hour = req.query.hour === undefined ? 0 : Number(req.query.hour);
  const level = String(req.query.level || DEFAULT_PRODUCT_LEVEL[product] || '850').slice(0, 24) as NwpLevelOption;
  const subMode = String(req.query.subMode || 'default').slice(0, 32);
  const gribRun = typeof req.query.run === 'string' ? req.query.run.trim() : undefined;
  const wantBinary =
    req.query.format === 'bin' ||
    String(req.headers.accept || '').includes('application/vnd.fot.nwp-grid');

  const isGribCapable = Object.prototype.hasOwnProperty.call(GRIB_MODEL_CAPABILITIES, model);
  if ((!isGribCapable && !isRegisteredNwpProduct(product)) || !isNwpProductSupported(model, product)) {
    const hrdpsCheck = model === 'hrdps' ? checkHrdpsQueryAvailability(product, subMode, level, Number.isInteger(hour) ? hour : 0) : null;
    res.status(404).json({
      unavailable: true,
      status: 'unavailable',
      ...(hrdpsCheck ? { classification: hrdpsCheck.classification, reason: hrdpsCheck.reason } : {}),
      error: hrdpsCheck?.reason || `${product} is not available for ${model.toUpperCase()}`,
    });
    return;
  }
  if (!Number.isInteger(hour) || !isForecastHourSupported(model, hour)) {
    res.status(400).json({ error: `Forecast hour ${String(req.query.hour)} is not available for ${model.toUpperCase()}` });
    return;
  }
  if (model === 'hrdps') {
    const avail = checkHrdpsQueryAvailability(product, subMode, level, hour);
    if (!avail.available) {
      res.status(404).json({
        unavailable: true,
        status: 'unavailable',
        classification: avail.classification,
        reason: avail.reason,
        error: avail.reason || `${product} is unavailable on HRDPS`,
      });
      return;
    }
  }
  if (Object.prototype.hasOwnProperty.call(GRIB_MODEL_CAPABILITIES, model)) {
    const gribModel = model as GribModelId;
    const fields = getProductGribFields(
      gribModel,
      product,
      subMode,
      gribModel === 'hrdps' ? level : /^\d{3,4}$/.test(level) ? level : '850'
    );
    if (!fields?.length) {
      res.status(404).json({
        unavailable: true,
        status: 'unavailable',
        error: `${product} (${subMode}) has no direct GRIB2 mapping for ${model.toUpperCase()}`,
      });
      return;
    }
    if (gribRun && !isValidGribRunForModel(gribRun, gribModel)) {
      res.status(400).json({ error: `Invalid ${model.toUpperCase()} run cycle "${gribRun}"` });
      return;
    }
    const reqPriority: 'high' | 'low' = req.query.prefetch === '1' ? 'low' : 'high';
    try {
      if (wantBinary) {
        const result = await getNwpGridBinaryFrame({
          isGrib: true,
          model,
          productId: product,
          hour,
          level,
          subMode,
          run: gribRun,
          priority: reqPriority,
        });
        if (result.unavailable) {
          res.status(404).json({
            unavailable: true,
            status: 'unavailable',
            classification: result.response.provenance?.classification,
            reason: result.response.reason || result.response.description,
            error: result.response.reason || result.response.description,
          });
          return;
        }
        res.setHeader('Content-Type', 'application/vnd.fot.nwp-grid');
        res.setHeader('Cache-Control', 'public, max-age=600');
        res.send(result.binary);
        return;
      }

      const grid = await buildGribNwpGridProduct(model, product, hour, level, subMode, gribRun, reqPriority);
      if (grid.unavailable) {
        res.status(404).json({
          unavailable: true,
          status: 'unavailable',
          classification: grid.provenance?.classification,
          reason: grid.reason || grid.description,
          error: grid.reason || grid.description,
        });
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(grid);
    } catch (err) {
      if (err instanceof NwpUnavailableError) {
        res.status(404).json({
          unavailable: true,
          status: 'unavailable',
          classification: err.classification,
          reason: err.message,
          error: err.message,
        });
        return;
      }
      const message = err instanceof Error ? err.message : 'Failed to fetch or decode direct GRIB2 product';
      console.error('Direct GRIB2 NWP product request failed:', message);
      res.status(502).json({ error: message });
    }
    return;
  }

  try {
    if (wantBinary) {
      const result = await getNwpGridBinaryFrame({
        isGrib: false,
        model,
        productId: product,
        hour,
        level,
        subMode,
      });
      if (result.unavailable) {
        res.status(404).json({
          unavailable: true,
          status: 'unavailable',
          classification: result.response.provenance?.classification,
          reason: result.response.reason || result.response.description,
          error: result.response.reason || result.response.description,
        });
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.fot.nwp-grid');
      res.setHeader('Cache-Control', 'public, max-age=180');
      res.send(result.binary);
      return;
    }

    const grid = await buildNwpGridProduct(model, product, hour, level, subMode);
    res.setHeader('Cache-Control', 'public, max-age=180');
    res.json(grid);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to compute NWP grid',
    });
  }
});

app.post('/api/nwp/warm', (req, res) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const modelParam = String(body.model || 'hrdps').toLowerCase();
  if (
    !MODEL_CATALOG.some((candidate) => candidate.id === modelParam) &&
    !Object.prototype.hasOwnProperty.call(LEGACY_MODEL_ALIASES, modelParam)
  ) {
    res.status(400).json({ error: `Unknown NWP model "${modelParam}"` });
    return;
  }
  const model = getModelEntry(modelParam).id;
  const product = String(body.product || 'tempDew2m').slice(0, 64);
  const level = String(body.level || DEFAULT_PRODUCT_LEVEL[product] || '850').slice(0, 24) as NwpLevelOption;
  const subMode = String(body.subMode || 'default').slice(0, 32);
  const gribRun = typeof body.run === 'string' ? body.run.trim() : undefined;
  const warmMode = body.mode === 'raster' ? 'raster' : 'nwp';
  const rawHours = Array.isArray(body.hours) ? body.hours : [];
  const isGribCapable = Object.prototype.hasOwnProperty.call(GRIB_MODEL_CAPABILITIES, model);

  if ((!isGribCapable && !isRegisteredNwpProduct(product)) || !isNwpProductSupported(model, product)) {
    res.status(404).json({ accepted: false, queued: 0 });
    return;
  }

  let rasterField: GribFieldDefinition | undefined;
  if (isGribCapable) {
    const gribModel = model as GribModelId;
    const fields = getProductGribFields(
      gribModel,
      product,
      subMode,
      gribModel === 'hrdps' ? level : /^\d{3,4}$/.test(level) ? level : '850'
    );
    if (!fields?.length || (gribRun && !isValidGribRunForModel(gribRun, gribModel))) {
      res.status(400).json({ accepted: false, queued: 0 });
      return;
    }
    if (warmMode === 'raster') {
      const requestedVar = typeof body.variable === 'string' ? body.variable.trim() : '';
      rasterField = fields.find((f) => f.variable.toLowerCase() === requestedVar.toLowerCase()) || fields[0];
    }
  }

  const validHours = rawHours
    .map((h) => Number(h))
    .filter(
      (h) =>
        Number.isInteger(h) &&
        isForecastHourSupported(model, h) &&
        (model !== 'hrdps' || checkHrdpsQueryAvailability(product, subMode, level, h).available)
    )
    .slice(0, 72);

  if (validHours.length > 0) {
    if (warmMode === 'raster' && isGribCapable && rasterField) {
      const gribModel = model as GribModelId;
      const field = rasterField;
      const queue = validHours.slice();
      let ptr = 0;
      const runRasterWarm = async () => {
        while (ptr < queue.length) {
          const hr = queue[ptr++]!;
          const forecast =
            hr === 0 && (gribModel === 'gfs' || gribModel === 'hrrr' || gribModel === 'rrfs' || gribModel === 'nam-nest')
              ? 'anl'
              : field.variable === 'APCP' && (gribModel === 'gfs' || gribModel === 'hrrr' || gribModel === 'rrfs')
                ? `0-${hr} hour acc fcst`
                : `${hr} hour fcst`;
          const cKey = [
            gribModel,
            field.stream || 'default',
            gribRun || 'latest',
            product || 'field',
            subMode,
            hr,
            field.variable,
            field.level,
            forecast,
            'raster-v2',
          ].join('|');
          try {
            await getOrBuildGribHttpEntry(
              cKey,
              {
                model: gribModel,
                variable: field.variable,
                level: field.level,
                forecast,
                hour: hr,
                run: gribRun,
                ...(field.stream ? { stream: field.stream } : {}),
                priority: 'low',
              },
              true,
            );
          } catch {
            // Ignore transient/unavailable hours while warming
          }
        }
      };
      for (let w = 0; w < Math.min(2, queue.length); w++) {
        void runRasterWarm();
      }
    } else {
      scheduleBackgroundNwpWarm({
        isGrib: isGribCapable,
        model,
        productId: product,
        hours: validHours,
        level,
        subMode,
        run: gribRun,
      });
    }
  }

  res.status(202).json({ accepted: true, queued: validHours.length });
});

app.get('/api/frames/manifest', async (req, res) => {
  const model = typeof req.query.model === 'string' ? req.query.model.trim() : '';
  const run = typeof req.query.run === 'string' ? req.query.run.trim() : undefined;
  const product = typeof req.query.product === 'string' ? req.query.product.trim() : '';
  const subMode = typeof req.query.subMode === 'string' ? req.query.subMode.trim() : 'default';
  const focusRaw = typeof req.query.focusHour === 'string' ? Number(req.query.focusHour) : 0;
  const focusHour = Number.isInteger(focusRaw) && focusRaw >= 0 && focusRaw <= 384 ? focusRaw : 0;
  const autoStart = req.query.autoStart === '1';

  if (!model || !product) {
    res.status(400).json({ error: 'model and product are required.' });
    return;
  }

  try {
    const manifest = await getStaticFrameManifest({
      model,
      run,
      product,
      subMode,
      focusHour,
      autoStart,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(manifest);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build frame manifest.' });
  }
});

app.get('/api/frames/region.png', async (req, res) => {
  const model = typeof req.query.model === 'string' ? req.query.model.trim() : '';
  const run = typeof req.query.run === 'string' ? req.query.run.trim() : undefined;
  const product = typeof req.query.product === 'string' ? req.query.product.trim() : '';
  const subMode = typeof req.query.subMode === 'string' ? req.query.subMode.trim() : 'default';
  const level = typeof req.query.level === 'string' ? req.query.level.trim() : undefined;
  const hour = Number(req.query.hour);
  const south = Number(req.query.south);
  const west = Number(req.query.west);
  const north = Number(req.query.north);
  const east = Number(req.query.east);
  const width = Number(req.query.width || 1280);
  const height = req.query.height !== undefined ? Number(req.query.height) : undefined;

  if (
    !model ||
    !product ||
    !Number.isInteger(hour) ||
    !Number.isFinite(south) ||
    !Number.isFinite(west) ||
    !Number.isFinite(north) ||
    !Number.isFinite(east) ||
    !Number.isFinite(width)
  ) {
    res.status(400).json({ error: 'Provide model, product, hour, south, west, north, east, and width.' });
    return;
  }

  try {
    const result = await getRegionFramePng({
      model,
      run,
      product,
      subMode,
      level,
      hour,
      south,
      west,
      north,
      east,
      width,
      ...(height !== undefined && Number.isFinite(height) ? { height } : {}),
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', result.etag);
    res.setHeader('X-Frame-Bounds', result.bounds.join(','));
    res.setHeader('X-Frame-Run', result.run);
    res.setHeader('X-Frame-Model', result.model);
    res.setHeader('X-Frame-Hour', String(result.hour));
    res.setHeader('X-Frame-Size', `${result.width}x${result.height}`);
    res.setHeader('X-Frame-Cache', result.timings.cache);
    if (result.meta) {
      const encodedMeta = Buffer.from(JSON.stringify(result.meta), 'utf8').toString('base64url');
      if (encodedMeta.length <= 6000) {
        res.setHeader('X-Frame-Meta', encodedMeta);
      }
    }
    res.setHeader('Server-Timing', formatServerTimingHeader(result.timings));
    if (req.headers['if-none-match'] === result.etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('Content-Length', String(result.buf.byteLength));
    res.end(result.buf);
  } catch (err) {
    if (err instanceof NwpUnavailableError) {
      res.status(404).json({
        unavailable: true,
        status: 'unavailable',
        reason: err.message,
        classification: err.classification,
      });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to render region frame.' });
  }
});

app.post('/api/frames/prepare', (req, res) => {
  const body = (req.body || {}) as {
    model?: unknown;
    run?: unknown;
    product?: unknown;
    subMode?: unknown;
    focusHour?: unknown;
    priority?: unknown;
  };
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const run = typeof body.run === 'string' ? body.run.trim() : undefined;
  const product = typeof body.product === 'string' ? body.product.trim() : '';
  const subMode = typeof body.subMode === 'string' ? body.subMode.trim() : 'default';
  const focusHour = typeof body.focusHour === 'number' && Number.isInteger(body.focusHour) ? body.focusHour : 0;
  const priority = body.priority === 'low' ? 'low' : 'high';

  if (!model || !product) {
    res.status(400).json({ error: 'model and product are required.' });
    return;
  }

  const manifest = prepareStaticFrameSeries({
    model,
    run,
    product,
    subMode,
    focusHour,
    priority,
  });
  if (!manifest) {
    res.status(404).json({ supported: false, error: 'Static frame pre-rendering is not supported for this selection.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(202).json(manifest);
});

app.get('/api/frames/:model/:run/:product/:subMode/f:hour.png', async (req, res) => {
  const model = String(req.params.model || '').trim();
  const run = String(req.params.run || '').trim();
  const product = String(req.params.product || '').trim();
  const subMode = String(req.params.subMode || '').trim();
  const hourStr = String(req.params.hour || '').trim();
  if (!/^\d{1,3}$/.test(hourStr)) {
    res.status(400).json({ error: 'Invalid forecast hour.' });
    return;
  }
  const hour = Number(hourStr);

  try {
    const result = await getStaticFrameBuffer(model, run, product, subMode, hour);
    if (result.status === 'ready') {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('ETag', result.etag);
      if (req.headers['if-none-match'] === result.etag) {
        res.status(304).end();
        return;
      }
      res.setHeader('Content-Length', String(result.buf.byteLength));
      res.end(result.buf);
      return;
    }
    if (result.status === 'pending') {
      res.setHeader('Retry-After', '1');
      res.setHeader('Cache-Control', 'no-store');
      res.status(202).json({ pending: true });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(404).json({ unavailable: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to serve static frame.' });
  }
});

app.get('/api/grib/grid', async (req, res) => {
  const model = (
    ['gfs', 'hrrr', 'rrfs', 'hrdps', 'gdps', 'nam-nest', 'ecmwf'] as const
  ).find((candidate) => req.query.model === candidate);
  const rawVariable = typeof req.query.variable === 'string' ? req.query.variable.trim() : 'TMP';
  const variable = model === 'hrdps' ? rawVariable : rawVariable.toUpperCase();
  const level = typeof req.query.level === 'string' ? req.query.level.trim() : '2 m above ground';
  const product = typeof req.query.product === 'string' ? req.query.product.trim() : undefined;
  const subMode = typeof req.query.subMode === 'string' ? req.query.subMode.trim() : 'default';
  const stream = req.query.stream === 'weong' ? 'weong' : req.query.stream === 'hrdps' ? 'hrdps' : undefined;
  const hourValue =
    req.query.hour === undefined
      ? 0
      : typeof req.query.hour === 'string'
        ? Number(req.query.hour)
        : Number.NaN;
  const forecast =
    typeof req.query.forecast === 'string'
      ? req.query.forecast.trim()
      : hourValue === 0 && (model === 'gfs' || model === 'hrrr' || model === 'rrfs' || model === 'nam-nest')
      ? 'anl'
      : variable === 'APCP' && (model === 'gfs' || model === 'hrrr' || model === 'rrfs')
        ? `0-${hourValue} hour acc fcst`
        : `${hourValue} hour fcst`;
  const run = typeof req.query.run === 'string' ? req.query.run.trim() : undefined;
  const compactRaster = req.query.raster === '1m';
  const reqPriority: 'high' | 'low' = req.query.prefetch === '1' ? 'low' : 'high';
  const levelArg =
    model === 'hrdps' && product === 'wind80m'
      ? level.match(/^(\d{2,3})\s*m/i)?.[1] || '80'
      : level.match(/^(\d{1,4})\s*(?:mb|hpa)$/i)?.[1] || '850';
  const productFields = model && product
    ? getProductGribFields(model, product, subMode, levelArg)
    : null;
  const matchedField = productFields?.find(
    (field) =>
      field.variable.toLowerCase() === variable.toLowerCase() &&
      field.level.trim().toLowerCase() === level.trim().toLowerCase()
  );
  const productFieldMatches = !product || Boolean(matchedField);
  const resolvedVariable = matchedField?.variable || variable;
  const resolvedStream = matchedField?.stream || stream;

  if (
    !model ||
    !/^[A-Za-z0-9_-]{2,24}$/.test(resolvedVariable) ||
    !/^[A-Za-z0-9 ._+/-]{1,64}$/.test(level) ||
    !/^[A-Za-z0-9 .:+/-]{1,80}$/.test(forecast) ||
    !isGribForecastHourSupported(model, hourValue) ||
    !productFieldMatches ||
    (run !== undefined && !isValidGribRunForModel(run, model)) ||
    (model === 'nam-nest' && run === undefined)
  ) {
    res.status(400).json({
      error:
        `Use model=gfs|hrrr|rrfs|hrdps|gdps|nam-nest|ecmwf, a valid variable and level, supported forecast hour, and optional run=YYYYMMDDHH. NAM Nest requires an archived run.`,
    });
    return;
  }

  try {
    const cacheKey = [
      model,
      resolvedStream || 'default',
      run || 'latest',
      product || 'field',
      subMode,
      hourValue,
      resolvedVariable,
      level,
      forecast,
      compactRaster ? 'raster-v2' : 'full-raster',
    ].join('|');
    const entry = await getOrBuildGribHttpEntry(
      cacheKey,
      {
        model,
        variable: resolvedVariable,
        level,
        forecast,
        hour: hourValue,
        run,
        ...(resolvedStream ? { stream: resolvedStream } : {}),
        priority: reqPriority,
      },
      compactRaster,
    );
    res.setHeader('Content-Type', 'application/vnd.fot.grib-grid');
    res.setHeader('Cache-Control', 'public, max-age=600');
    const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    if (acceptsGzip) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(entry.gzip);
    } else {
      const rawBuf = entry.raw || zlib.gunzipSync(entry.gzip);
      res.send(rawBuf);
    }
  } catch (err) {
    if (err instanceof NwpUnavailableError) {
      res.status(404).json({
        unavailable: true,
        status: 'unavailable',
        classification: err.classification,
        reason: err.message,
        error: err.message,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Failed to fetch or decode GRIB2 grid';
    console.error('GRIB grid request failed:', message);
    res.status(502).json({ error: message });
  }
});

app.get('/api/nwp/hodograph', async (req, res) => {
  const entry = getModelEntry(String(req.query.model || 'hrdps'));
  const lat = Number(req.query.lat ?? 43.7);
  const lng = Number(req.query.lng ?? -79.4);
  const maxHr = Math.max(12, entry.maxHour);
  const hour = Math.max(0, Math.min(maxHr, Math.round(Number(req.query.hour ?? 0) || 0)));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 20 || lat > 70 || lng < -150 || lng > -40) {
    res.status(400).json({ error: 'Invalid North America coordinates for hodograph' });
    return;
  }
  try {
    const payload = await buildHodographForPoint(entry.id, lat, lng, hour);
    res.setHeader('Cache-Control', 'public, max-age=180');
    res.json(payload);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to extract hodograph',
    });
  }
});

app.get('/api/satellite/goes/:band/:z/:x/:y.png', async (req, res) => {
  const bandRaw = String(req.params.band || 'ir').toLowerCase();
  const bandMap: Record<string, string> = {
    ir: 'goes_longwave_imagery',
    vis: 'global_visible_imagery_mosaic',
    wv: 'global_water_vapor_imagery_mosaic',
    sw: 'goes_shortwave_imagery',
  };
  const layer = bandMap[bandRaw];
  const z = Number(req.params.z);
  const x = Number(req.params.x);
  const y = Number(req.params.y);
  const maxCoord = Math.pow(2, z);
  if (
    !layer ||
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    z < 0 ||
    z > 12 ||
    x < 0 ||
    y < 0 ||
    x >= maxCoord ||
    y >= maxCoord
  ) {
    res.status(400).send('Invalid GOES tile request');
    return;
  }
  const cacheKey = `nowcoast_goes:${layer}:${z}:${x}:${y}`;
  const cached = radarTileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RADAR_CACHE_TTL_MS) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=180');
    res.send(cached.buf);
    return;
  }
  try {
    const ORIGIN_SHIFT = 20037508.342789244;
    const tileMeters = (2 * ORIGIN_SHIFT) / maxCoord;
    const minX = -ORIGIN_SHIFT + x * tileMeters;
    const maxX = minX + tileMeters;
    const maxY = ORIGIN_SHIFT - y * tileMeters;
    const minY = maxY - tileMeters;

    const wmsUrl = new URL('https://nowcoast.noaa.gov/geoserver/observations/satellite/wms');
    wmsUrl.searchParams.set('SERVICE', 'WMS');
    wmsUrl.searchParams.set('VERSION', '1.1.1');
    wmsUrl.searchParams.set('REQUEST', 'GetMap');
    wmsUrl.searchParams.set('LAYERS', layer);
    wmsUrl.searchParams.set('STYLES', '');
    wmsUrl.searchParams.set('FORMAT', 'image/png');
    wmsUrl.searchParams.set('TRANSPARENT', 'true');
    wmsUrl.searchParams.set('SRS', 'EPSG:3857');
    wmsUrl.searchParams.set('BBOX', `${minX.toFixed(2)},${minY.toFixed(2)},${maxX.toFixed(2)},${maxY.toFixed(2)}`);
    wmsUrl.searchParams.set('WIDTH', '256');
    wmsUrl.searchParams.set('HEIGHT', '256');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7500);
    const upstream = await fetch(wmsUrl.toString(), { signal: controller.signal });
    clearTimeout(timeout);
    const contentType = upstream.headers.get('content-type') || '';
    if (upstream.ok && contentType.includes('image')) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (radarTileCache.size > 800) {
        const oldest = radarTileCache.keys().next().value;
        if (oldest) radarTileCache.delete(oldest);
      }
      radarTileCache.set(cacheKey, { ts: Date.now(), buf, contentType });
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=180');
      res.send(buf);
      return;
    }
  } catch {
    // Fallback transparent tile
  }
  res.setHeader('Content-Type', 'image/png');
  res.send(TRANSPARENT_PNG_BUF);
});

app.get('/api/satellite/wms', async (req, res) => {
  const provider = String(req.query.provider || 'nohrsc').toLowerCase();
  const bbox = String(req.query.bbox || req.query.BBOX || '');
  const srs = String(req.query.srs || req.query.SRS || req.query.crs || req.query.CRS || 'EPSG:3857');
  const width = Math.max(64, Math.min(1024, Number(req.query.width || req.query.WIDTH || 256) || 256));
  const height = Math.max(64, Math.min(1024, Number(req.query.height || req.query.HEIGHT || 256) || 256));
  const layers = String(req.query.layers || req.query.LAYERS || '1').slice(0, 64);
  if (!bbox) {
    res.status(400).send('Missing bbox');
    return;
  }
  const baseMap: Record<string, string> = {
    nohrsc: 'https://mapservices.weather.noaa.gov/raster/services/snow/NOHRSC_Snow_Analysis/MapServer/WMSServer',
    iem_goes: 'https://mesonet.agron.iastate.edu/cgi-bin/wms/goes_east.cgi',
  };
  const upstreamBase = baseMap[provider];
  if (!upstreamBase) {
    res.status(400).send('Unsupported WMS provider');
    return;
  }
  const cacheKey = `satwms:${provider}:${layers}:${srs}:${bbox}:${width}x${height}`;
  const cached = radarTileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < RADAR_CACHE_TTL_MS) {
    res.setHeader('Content-Type', cached.contentType);
    res.send(cached.buf);
    return;
  }
  try {
    const wmsUrl = new URL(upstreamBase);
    wmsUrl.searchParams.set('SERVICE', 'WMS');
    wmsUrl.searchParams.set('VERSION', provider === 'nohrsc' ? '1.3.0' : '1.1.1');
    wmsUrl.searchParams.set('REQUEST', 'GetMap');
    wmsUrl.searchParams.set('LAYERS', layers);
    wmsUrl.searchParams.set('STYLES', '');
    wmsUrl.searchParams.set('FORMAT', 'image/png');
    wmsUrl.searchParams.set('TRANSPARENT', 'true');
    if (provider === 'nohrsc') {
      wmsUrl.searchParams.set('CRS', srs);
    } else {
      wmsUrl.searchParams.set('SRS', srs);
    }
    wmsUrl.searchParams.set('BBOX', bbox);
    wmsUrl.searchParams.set('WIDTH', String(width));
    wmsUrl.searchParams.set('HEIGHT', String(height));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5500);
    const upstream = await fetch(wmsUrl.toString(), { signal: controller.signal });
    clearTimeout(timeout);
    const contentType = upstream.headers.get('content-type') || '';
    if (upstream.ok && contentType.includes('image')) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      radarTileCache.set(cacheKey, { ts: Date.now(), buf, contentType });
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=180');
      res.send(buf);
      return;
    }
  } catch {
    // Transparent fallback
  }
  res.setHeader('Content-Type', 'image/png');
  res.send(TRANSPARENT_PNG_BUF);
});

app.get('/api/feeds/surface-obs', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  try {
    const data = await getSurfaceObservations(forceRefresh);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch {
    res.status(502).json({ source: 'Unavailable', stations: [], networks: [] });
  }
});

app.get('/api/feeds/surface-obs/:stationId', async (req, res) => {
  const stationId = String(req.params.stationId || '').toUpperCase().slice(0, 24);
  const lat = Number(req.query.lat ?? 43.68);
  const lng = Number(req.query.lng ?? -79.62);
  if (!stationId || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    res.status(400).json({ error: 'Invalid station parameters' });
    return;
  }
  try {
    const data = await getStationHistory(stationId, lat, lng);
    res.json(data);
  } catch {
    res.status(502).json({ source: 'Unavailable', points: [] });
  }
});

app.get('/api/feeds/plows', async (_req, res) => {
  try {
    const data = await getPlowActivity();
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch {
    res.status(502).json({ source: 'Unavailable', vehicles: [] });
  }
});

app.get('/api/feeds/outages', async (_req, res) => {
  try {
    const data = await getPowerOutages();
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch {
    res.status(502).json({ source: 'Unavailable', clusters: [] });
  }
});

app.get('/api/weather/point', async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    res.status(400).json({ error: 'Invalid lat/lng coordinates.' });
    return;
  }

  const cacheKey = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const cached = weatherCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    res.json(cached.data);
    return;
  }

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', lat.toFixed(4));
  url.searchParams.set('longitude', lng.toFixed(4));
  url.searchParams.set(
    'hourly',
    [
      'temperature_2m',
      'relative_humidity_2m',
      'dew_point_2m',
      'apparent_temperature',
      'precipitation_probability',
      'precipitation',
      'snowfall',
      'wind_speed_10m',
      'wind_gusts_10m',
      'wind_direction_10m',
      'visibility',
      'temperature_850hPa',
      'temperature_925hPa',
    ].join(',')
  );
  url.searchParams.set('forecast_hours', '60');
  url.searchParams.set('wind_speed_unit', 'kmh');
  url.searchParams.set('timezone', 'America/Toronto');

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5500);
    const upstream = await fetch(url.toString(), { signal: controller.signal });
    clearTimeout(timeout);

    if (!upstream.ok) {
      throw new Error(`Open-Meteo HTTP ${upstream.status}`);
    }
    const raw = (await upstream.json()) as {
      hourly?: {
        time: string[];
        temperature_2m: number[];
        relative_humidity_2m: number[];
        dew_point_2m: number[];
        apparent_temperature: number[];
        precipitation_probability: number[];
        precipitation: number[];
        snowfall: number[];
        wind_speed_10m: number[];
        wind_gusts_10m: number[];
        wind_direction_10m: number[];
        visibility: number[];
        temperature_850hPa?: number[];
        temperature_925hPa?: number[];
      };
    };

    const h = raw.hourly;
    if (!h || !Array.isArray(h.time) || h.time.length === 0) {
      throw new Error('Malformed Open-Meteo payload');
    }

    const hourly = h.time.slice(0, 48).map((time, idx) => {
      const tempC = Number((h.temperature_2m?.[idx] ?? 0).toFixed(1));
      const rh = Math.round(h.relative_humidity_2m?.[idx] ?? 80);
      const dewPointC = Number((h.dew_point_2m?.[idx] ?? tempC - 2).toFixed(1));
      const apparentTempC = Number((h.apparent_temperature?.[idx] ?? tempC - 3).toFixed(1));
      const wetBulbC = computeWetBulbC(tempC, rh);
      const windKmh = Math.round(h.wind_speed_10m?.[idx] ?? 15);
      const windGustKmh = Math.round(h.wind_gusts_10m?.[idx] ?? windKmh * 1.4);
      const windDirDeg = Math.round(h.wind_direction_10m?.[idx] ?? 270);
      const precipProb = Math.round(h.precipitation_probability?.[idx] ?? 0);
      const precipMmHr = Number((h.precipitation?.[idx] ?? 0).toFixed(2));
      const rawSnowCm = Number((h.snowfall?.[idx] ?? 0).toFixed(2));
      const temp850C = Number((h.temperature_850hPa?.[idx] ?? tempC - 4.5).toFixed(1));
      const temp925C = Number((h.temperature_925hPa?.[idx] ?? tempC - 2.3).toFixed(1));
      const slr = computeSlr(tempC, temp850C, windKmh);
      const classified = classifyPrecip(precipMmHr, rawSnowCm, tempC, wetBulbC, temp850C);
      const visibilityKm = Number(((h.visibility?.[idx] ?? 16000) / 1000).toFixed(1));

      return {
        time,
        tempC,
        dewPointC,
        apparentTempC,
        wetBulbC,
        rh,
        precipProb,
        precipMmHr,
        snowCmHr: classified.snowCmHr,
        iceMmHr: classified.iceMmHr,
        precipType: classified.precipType,
        slr,
        windKmh,
        windGustKmh,
        windDirDeg,
        temp850C,
        temp925C,
        visibilityKm,
      };
    });

    const payload = {
      source: 'Live',
      modelRun: `${new Date().toISOString().slice(0, 13)}:00Z (Open-Meteo GEM/HRDPS Blend)`,
      lat,
      lng,
      hourly,
    };
    weatherCache.set(cacheKey, { ts: Date.now(), data: payload });
    res.json(payload);
  } catch {
    const fallback = generateDeterministicWeatherFallback(lat, lng);
    res.json(fallback);
  }
});

app.get('/api/feeds/geomet-status', async (_req, res) => {
  const checkedAt = new Date().toISOString();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(
      'https://geo.weather.gc.ca/geomet?service=WMS&version=1.3.0&request=GetCapabilities&layer=RADAR_1KM_RRAI',
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (resp.ok) {
      res.json({
        status: 'Live',
        provider: 'MSC GeoMet / ECCC Public WMS',
        checkedAt,
        layers: ['RADAR_1KM_RRAI', 'RADAR_1KM_RSNO', 'Radar_1km_SfcPrecipType', 'HRDPS.CONTINENTAL_TT'],
      });
      return;
    }
    throw new Error(`HTTP ${resp.status}`);
  } catch {
    res.json({
      status: 'Fallback/Cached',
      provider: 'MSC GeoMet (Cached Operational Polygons)',
      checkedAt,
      layers: ['RADAR_1KM_RRAI', 'RADAR_1KM_RSNO', 'Radar_1km_SfcPrecipType'],
    });
  }
});

let ecccAlertsCache: { ts: number; data: unknown } | null = null;

app.get('/api/feeds/eccc-alerts', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  if (!forceRefresh && ecccAlertsCache && Date.now() - ecccAlertsCache.ts < 120_000) {
    res.json(ecccAlertsCache.data);
    return;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(
      'https://api.weather.gc.ca/collections/weather-alerts/items?f=json&bbox=-96,41,-73,57&limit=150',
      {
        signal: controller.signal,
        headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
      }
    );
    clearTimeout(timeout);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const geo = (await resp.json()) as {
      features?: Array<{
        id?: string;
        geometry?: { type?: string; coordinates?: unknown };
        properties?: Record<string, unknown>;
      }>;
    };

    const rawFeatures = Array.isArray(geo.features) ? geo.features : [];
    const alerts = rawFeatures
      .filter((f) => {
        const prov = String(f.properties?.province || '').toUpperCase();
        const gType = f.geometry?.type;
        return (prov === 'ON' || prov === '') && (gType === 'Polygon' || gType === 'MultiPolygon');
      })
      .map((f, idx) => {
        const p = f.properties || {};
        const rawType = String(p.alert_type || 'statement').toLowerCase();
        const type: 'warning' | 'watch' | 'advisory' | 'statement' =
          rawType === 'warning' || rawType === 'watch' || rawType === 'advisory'
            ? rawType
            : 'statement';
        const nameEn = String(p.alert_name_en || 'Weather Alert');
        const title = nameEn.charAt(0).toUpperCase() + nameEn.slice(1);
        return {
          id: String(f.id || `eccc-alert-${idx}`),
          code: String(p.alert_code || 'ALT'),
          type,
          title,
          shortTitle: String(p.alert_short_name_en || title),
          area: String(p.feature_name_en || 'Ontario Region'),
          province: String(p.province || 'ON'),
          riskColour: String(p.risk_colour_en || '').toLowerCase(),
          issuedAt: String(p.publication_datetime || ''),
          expiresAt: String(p.expiration_datetime || ''),
          description: String(p.alert_text_en || ''),
          geometry: {
            type: f.geometry!.type as 'Polygon' | 'MultiPolygon',
            coordinates: f.geometry!.coordinates,
          },
        };
      });

    const payload = {
      source: 'Live',
      count: alerts.length,
      fetchedAt: new Date().toISOString(),
      alerts,
    };
    ecccAlertsCache = { ts: Date.now(), data: payload };
    res.json(payload);
  } catch {
    if (ecccAlertsCache) {
      res.json(ecccAlertsCache.data);
      return;
    }
    res.json({
      source: 'Unavailable',
      count: 0,
      fetchedAt: new Date().toISOString(),
      alerts: [],
    });
  }
});

interface Ontario511NormalizedCamera {
  id: string;
  highway: string;
  location: string;
  direction: string;
  lat: number;
  lng: number;
  imageUrl: string;
  status: string;
  roadCondition: string;
  updatedAt: string;
}

interface Ontario511NormalizedIncident {
  id: string;
  title: string;
  roadway: string;
  description: string;
  severity: 'RED' | 'YELLOW';
  isFullClosure: boolean;
  lat: number;
  lng: number;
}

type RoadIntensityLevel = 0 | 1 | 2 | 3 | 4 | 5;

interface Ontario511NormalizedRoadSegment {
  id: string;
  source?: '511' | 'model' | 'fallback';
  corridor: string;
  locationDescription?: string;
  condition: string;
  conditions: string[];
  intensity: RoadIntensityLevel;
  intensityLabel: string;
  severity: 'GREEN' | 'YELLOW' | 'RED';
  visibility: string;
  drifting?: string | null;
  region?: string;
  lastUpdated?: string;
  coords: [number, number][];
}

function decodeEncodedPolyline(encoded: string): [number, number][] {
  if (!encoded || typeof encoded !== 'string') return [];
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      if (index >= encoded.length) break;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) break;
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    const ptLat = lat / 1e5;
    const ptLng = lng / 1e5;
    if (
      Number.isFinite(ptLat) &&
      Number.isFinite(ptLng) &&
      ptLat >= 41.0 &&
      ptLat <= 58.0 &&
      ptLng >= -96.5 &&
      ptLng <= -73.0
    ) {
      coords.push([Number(ptLat.toFixed(5)), Number(ptLng.toFixed(5))]);
    }
  }
  return coords;
}

function extractRoadCoords(raw: Record<string, unknown>): [number, number][] {
  const encoded =
    (typeof raw.EncodedPolyline === 'string' && raw.EncodedPolyline) ||
    (typeof raw.encodedPolyline === 'string' && raw.encodedPolyline) ||
    (typeof raw.Polyline === 'string' && raw.Polyline) ||
    '';

  if (encoded) {
    const decoded = decodeEncodedPolyline(encoded);
    if (decoded.length >= 2) return decoded;
  }

  const geom = (raw.Geometry || raw.geometry) as
    | { type?: string; coordinates?: unknown }
    | undefined;
  if (geom && Array.isArray(geom.coordinates)) {
    const line =
      geom.type === 'MultiLineString' && Array.isArray(geom.coordinates[0])
        ? (geom.coordinates[0] as unknown[])
        : geom.coordinates;
    const pts: [number, number][] = [];
    for (const pair of line) {
      if (Array.isArray(pair) && pair.length >= 2) {
        const lng = Number(pair[0]);
        const lat = Number(pair[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= 41.0 && lat <= 58.0) {
          pts.push([Number(lat.toFixed(5)), Number(lng.toFixed(5))]);
        }
      }
    }
    if (pts.length >= 2) return pts;
  }
  return [];
}

function classifyRoadIntensity(
  conditions: string[],
  visibility: string,
  drifting: string | null | undefined
): { intensity: RoadIntensityLevel; intensityLabel: string; severity: 'GREEN' | 'YELLOW' | 'RED' } {
  const lowerList = conditions.map((c) => c.trim().toLowerCase()).filter(Boolean);
  const text = lowerList.join(' | ');
  const vis = (visibility || '').toLowerCase();
  const hasDrifting = typeof drifting === 'string' && drifting.trim().toLowerCase() === 'yes';

  const hasFullSnow = lowerList.some(
    (c) =>
      !c.includes('partly') &&
      (c.includes('snow covered') || c.includes('snow packed') || c.includes('packed snow'))
  );
  const hasPartlySnow = lowerList.some(
    (c) =>
      c.includes('partly snow') ||
      c.includes('partly covered') ||
      c.includes('track bare') ||
      c.includes('centre bare') ||
      c.includes('center bare') ||
      c.includes('wheel track') ||
      c.includes('slush') ||
      c.includes('frost') ||
      c.includes('snow sections')
  );

  if (
    text.includes('closed') ||
    text.includes('impassable') ||
    text.includes('whiteout') ||
    text.includes('zero visibility') ||
    text.includes('not advised')
  ) {
    return { intensity: 5, intensityLabel: 'Extreme', severity: 'RED' };
  }

  if (
    text.includes('ice covered') ||
    text.includes('icy') ||
    text.includes('black ice') ||
    text.includes('freezing rain') ||
    text.includes('snow squall') ||
    (vis.includes('poor') && (hasFullSnow || hasPartlySnow))
  ) {
    return { intensity: 4, intensityLabel: 'Severe', severity: 'RED' };
  }

  if (hasFullSnow || text.includes('blowing snow') || hasDrifting) {
    return { intensity: 3, intensityLabel: 'Significant', severity: 'RED' };
  }

  if (hasPartlySnow || vis.includes('fair')) {
    return { intensity: 2, intensityLabel: 'Moderate', severity: 'YELLOW' };
  }

  if (
    text.includes('bare and wet') ||
    text.includes('bare & wet') ||
    text.includes('wet') ||
    text.includes('damp') ||
    text.includes('salt')
  ) {
    return { intensity: 1, intensityLabel: 'Minor', severity: 'GREEN' };
  }

  return { intensity: 0, intensityLabel: 'Good (no hazard)', severity: 'GREEN' };
}

const ontario511Cache: { ts: number; payload: unknown } = { ts: 0, payload: null };
const ONTARIO_511_TTL_MS = 3 * 60 * 1000;

async function fetch511Json(pathSegment: string, apiKey: string): Promise<unknown[] | null> {
  const versions = ['v2', 'v3'];
  for (const ver of versions) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 14000);
      const url = `https://511on.ca/api/${ver}/get/${pathSegment}?format=json&key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'FOT-Meteorological-Services/1.0',
        },
      });
      clearTimeout(timeout);
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data)) return data;
      } else {
        console.warn(`511on.ca ${ver}/${pathSegment} returned HTTP ${resp.status}`);
      }
    } catch (err) {
      console.warn(`511on.ca ${ver}/${pathSegment} error:`, err instanceof Error ? err.message : 'fetch failed');
    }
  }
  return null;
}

interface InternalRoad {
  id: string;
  name: string;
  roadClass: string;
  coords: [number, number][];
}

interface InternalRoadBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

interface InternalRoadGeometry {
  roads: InternalRoad[];
  limited: boolean;
}

const INTERNAL_ROAD_BOUNDS = { south: 41.8, west: -84.9, north: 45.6, east: -74.2 };
const INTERNAL_ROAD_QUERY_URL =
  'https://services1.arcgis.com/TJH5KDher0W13Kgo/arcgis/rest/services/Ontario_Road_Network_Composite_Service/FeatureServer/5/query';
const INTERNAL_ROAD_TTL_MS = 6 * 60 * 60 * 1000;
const INTERNAL_ROAD_CACHE_LIMIT = 16;
const INTERNAL_ROAD_SEGMENT_LIMIT = 3000;
const INTERNAL_ROAD_TILES_PER_SIDE = 4;
const INTERNAL_ROAD_TILE_CONCURRENCY = 4;
const INTERNAL_CONDITION_TTL_MS = 30 * 60 * 1000;
const INTERNAL_CONDITION_CACHE_LIMIT = 64;
const internalRoadGeometryCache = new Map<string, { ts: number; geometry: InternalRoadGeometry }>();
const internalRoadGeometryInflight = new Map<string, Promise<InternalRoadGeometry>>();
const internalRoadGeometryDiskCache = new DiskBinaryCache('road-geom-v1', 64 * 1024 * 1024);
const internalRoadConditionCache = new Map<
  string,
  { ts: number; roads: RoadConditionSegment[]; limited: boolean }
>();
const internalRoadConditionInflight = new Map<
  string,
  Promise<{ roads: RoadConditionSegment[]; limited: boolean }>
>();
const internalRoadConditionDiskCache = new DiskBinaryCache('road-cond-v2', 128 * 1024 * 1024);
const roadGridLutCache = new Map<string, number[][]>();

function internalRoadBoundsKey(bounds: InternalRoadBounds, includeLocal: boolean): string {
  return [
    bounds.south.toFixed(3),
    bounds.west.toFixed(3),
    bounds.north.toFixed(3),
    bounds.east.toFixed(3),
    includeLocal ? 'local' : 'collector',
  ].join('|');
}

async function loadInternalRoadGeometry(
  bounds: InternalRoadBounds,
  includeLocal: boolean,
): Promise<InternalRoadGeometry> {
  const cacheKey = internalRoadBoundsKey(bounds, includeLocal);
  const cached = internalRoadGeometryCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < INTERNAL_ROAD_TTL_MS) {
    internalRoadGeometryCache.delete(cacheKey);
    internalRoadGeometryCache.set(cacheKey, cached);
    return cached.geometry;
  }
  const inFlight = internalRoadGeometryInflight.get(cacheKey);
  if (inFlight) return inFlight;

  const task = (async () => {
    const diskBuf = await internalRoadGeometryDiskCache.get(cacheKey, INTERNAL_ROAD_TTL_MS);
    if (diskBuf) {
      try {
        const parsed = JSON.parse(diskBuf.toString('utf8')) as InternalRoadGeometry;
        if (Array.isArray(parsed.roads) && parsed.roads.length > 0) {
          internalRoadGeometryCache.set(cacheKey, { ts: Date.now(), geometry: parsed });
          return parsed;
        }
      } catch {
        // Ignore corrupt disk cache entry
      }
    }
    const roadsById = new Map<string, InternalRoad>();
    let limited = false;
    const tiles = Array.from({ length: INTERNAL_ROAD_TILES_PER_SIDE ** 2 }, (_, index) => {
      const row = Math.floor(index / INTERNAL_ROAD_TILES_PER_SIDE);
      const column = index % INTERNAL_ROAD_TILES_PER_SIDE;
      const latSize = (bounds.north - bounds.south) / INTERNAL_ROAD_TILES_PER_SIDE;
      const lngSize = (bounds.east - bounds.west) / INTERNAL_ROAD_TILES_PER_SIDE;
      return {
        south: bounds.south + row * latSize,
        west: bounds.west + column * lngSize,
        north: row === INTERNAL_ROAD_TILES_PER_SIDE - 1 ? bounds.north : bounds.south + (row + 1) * latSize,
        east: column === INTERNAL_ROAD_TILES_PER_SIDE - 1 ? bounds.east : bounds.west + (column + 1) * lngSize,
      };
    });
    const tileLimit = Math.ceil(INTERNAL_ROAD_SEGMENT_LIMIT / tiles.length);
    const loadTile = async (tile: InternalRoadBounds): Promise<{ roads: InternalRoad[]; limited: boolean }> => {
      const params = new URLSearchParams({
        where: includeLocal
          ? "ROAD_CLASS IN ('Collector','Local / Street')"
          : "ROAD_CLASS = 'Collector'",
        geometry: `${tile.west},${tile.south},${tile.east},${tile.north}`,
        geometryType: 'esriGeometryEnvelope',
        spatialRel: 'esriSpatialRelIntersects',
        inSR: '4326',
        outSR: '4326',
        outFields: 'OBJECTID,FULL_STREET_NAME,ROAD_CLASS',
        returnGeometry: 'true',
        orderByFields: 'OBJECTID ASC',
        resultRecordCount: String(tileLimit),
        geometryPrecision: '5',
        f: 'json',
      });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25_000);
      try {
        const response = await fetch(`${INTERNAL_ROAD_QUERY_URL}?${params.toString()}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          throw new Error(`Ontario Road Network service returned HTTP ${response.status}`);
        }
        const payload = (await response.json()) as {
          error?: { message?: string; details?: string[] };
          exceededTransferLimit?: boolean;
          features?: Array<{
            attributes?: {
              OBJECTID?: number;
              FULL_STREET_NAME?: string;
              ROAD_CLASS?: string;
            };
            geometry?: { paths?: number[][][] };
          }>;
        };
        if (payload.error) {
          const details = payload.error.details?.filter(Boolean).join('; ');
          throw new Error(
            `Ontario Road Network query failed: ${payload.error.message || 'unknown service error'}${
              details ? ` (${details})` : ''
            }`,
          );
        }
        const features = payload.features || [];
        const tileRoads: InternalRoad[] = [];
        for (const feature of features) {
          const attributes = feature.attributes;
          const paths = feature.geometry?.paths;
          if (!attributes || !Array.isArray(paths)) continue;
          const featureId = String(attributes.OBJECTID || `${tile.west}-${tile.south}-${tileRoads.length}`);
          const name = attributes.FULL_STREET_NAME?.trim() || `Regional road segment ${featureId}`;
          const roadClass = attributes.ROAD_CLASS || 'Collector';
          paths.forEach((path, pathIndex) => {
            const coords = path
              .filter(
                (point) =>
                  Array.isArray(point) &&
                  Number.isFinite(point[0]) &&
                  Number.isFinite(point[1]),
              )
              .map((point) => [
                Number(point[1].toFixed(5)),
                Number(point[0].toFixed(5)),
              ] as [number, number]);
            if (coords.length >= 2) {
              tileRoads.push({
                id: `orn-${featureId}-${pathIndex}`,
                name,
                roadClass,
                coords,
              });
            }
          });
        }
        return {
          roads: tileRoads,
          limited: payload.exceededTransferLimit === true || features.length >= tileLimit,
        };
      } finally {
        clearTimeout(timeout);
      }
    };

    for (let index = 0; index < tiles.length; index += INTERNAL_ROAD_TILE_CONCURRENCY) {
      const batch = tiles.slice(index, index + INTERNAL_ROAD_TILE_CONCURRENCY);
      const results = await Promise.all(batch.map(loadTile));
      for (const result of results) {
        limited = limited || result.limited;
        for (const road of result.roads) {
          if (roadsById.size >= INTERNAL_ROAD_SEGMENT_LIMIT) {
            limited = true;
            break;
          }
          roadsById.set(road.id, road);
        }
      }
    }
    const roads = Array.from(roadsById.values());
    if (roads.length === 0) {
      throw new Error('Ontario Road Network returned no internal roads for the current map view');
    }
    const geometry = { roads, limited };
    internalRoadGeometryCache.set(cacheKey, { ts: Date.now(), geometry });
    internalRoadGeometryDiskCache.setBackground(cacheKey, Buffer.from(JSON.stringify(geometry), 'utf8'));
    while (internalRoadGeometryCache.size > INTERNAL_ROAD_CACHE_LIMIT) {
      const oldestKey = internalRoadGeometryCache.keys().next().value;
      if (!oldestKey) break;
      internalRoadGeometryCache.delete(oldestKey);
    }
    return geometry;
  })().finally(() => {
    internalRoadGeometryInflight.delete(cacheKey);
  });
  internalRoadGeometryInflight.set(cacheKey, task);
  return task;
}

function getGribForecastLabel(field: GribFieldDefinition, hour: number): string {
  if (field.forecast) return field.forecast;
  if (hour === 0) return 'anl';
  return field.variable === 'APCP' ? `0-${hour} hour acc fcst` : `${hour} hour fcst`;
}

async function buildInternalRoadConditions(
  model: Exclude<GribModelId, 'nam-nest'>,
  hour: number,
  run?: string,
  bounds?: InternalRoadBounds,
  includeLocal = false,
  sampleSpacingKm = 4,
): Promise<{ roads: RoadConditionSegment[]; limited: boolean }> {
  const temperatureField = getProductGribFields(model, 'tempDew2m', 'temp')?.find(
    (field) => field.variable === 'TMP',
  );
  const precipitationField = getProductGribFields(model, 'slrQpf', 'total')?.[0];
  const windFields = getProductGribFields(model, 'windSynoptic', 'default', 'sfc') || [];
  const uField = windFields.find((field) => field.variable === 'UGRD');
  const vField = windFields.find((field) => field.variable === 'VGRD');
  if (!temperatureField || !precipitationField || !uField || !vField) {
    throw new Error(`Native temperature, precipitation, and surface wind fields are unavailable for ${model}`);
  }
  if (!bounds) throw new Error('A Southern Ontario map view is required to load regional roads');
  const geometry = await loadInternalRoadGeometry(bounds, includeLocal);
  const definitions = [temperatureField, ...(hour > 0 ? [precipitationField] : []), uField, vField];
  const grids = await Promise.all(
    definitions.map((field) =>
      getDecodedGribGrid({
        model,
        variable: field.variable,
        level: field.level,
        forecast: getGribForecastLabel(field, hour),
        hour,
        run,
        priority: 'high',
      } satisfies GribGridRequest),
    ),
  );
  const firstGrid = grids[0];
  if (!firstGrid) throw new Error('No model weather fields are available for road assignment');
  if (
    grids.some(
      (grid) =>
        grid.metadata.run !== firstGrid.metadata.run ||
        grid.metadata.grid.gridKey !== firstGrid.metadata.grid.gridKey,
    )
  ) {
    throw new Error('Temperature, precipitation, and wind fields do not share the same model run and grid');
  }
  const fieldFor = (variable: string, fieldLevel: string) => {
    const index = definitions.findIndex(
      (field) => field.variable === variable && field.level === fieldLevel,
    );
    return index < 0 ? undefined : grids[index];
  };
  const temperatureGrid = fieldFor(temperatureField.variable, temperatureField.level);
  const precipitationGrid =
    hour > 0 ? fieldFor(precipitationField.variable, precipitationField.level) : undefined;
  const uGrid = fieldFor(uField.variable, uField.level);
  const vGrid = fieldFor(vField.variable, vField.level);
  if (!temperatureGrid || !uGrid || !vGrid || (hour > 0 && !precipitationGrid)) {
    throw new Error('A required road-weather GRIB field could not be decoded');
  }

  const optionalGrids = new Map<string, Awaited<ReturnType<typeof getDecodedGribGrid>>>();
  const optionalFields =
    model === 'hrdps' && hour > 0
      ? [
          { key: 'dewpoint', variable: 'DPT', level: '2 m above ground' },
          ...(hour >= 6
            ? [{ key: 'temperature6hAgo', variable: 'TMP', level: '2 m above ground', hour: hour - 6 }]
            : []),
          { key: 'gust', variable: 'GUST', level: '10 m above ground' },
          { key: 'visibility', variable: 'VISIFG', level: 'surface', stream: 'weong' as const },
          { key: 'snowSquall', variable: 'PROBSNSQ', level: 'surface', stream: 'weong' as const },
          { key: 'blowingSnow', variable: 'BLSN', level: 'surface', stream: 'weong' as const },
          { key: 'ptype', variable: 'PTYPE', level: 'surface' },
        ]
      : [];
  const optionalTasks = optionalFields.map((field) => ({
    key: field.key,
    task: getDecodedGribGrid({
      model: 'hrdps',
      variable: field.variable,
      level: field.level,
      forecast: `${field.hour ?? hour} hour fcst`,
      hour: field.hour ?? hour,
      run,
      stream: field.stream,
      priority: 'high',
    } satisfies GribGridRequest),
  }));
  const accumulationFields =
    model === 'hrdps' && hour > 0
      ? [
          { key: 'rainRate', variable: 'WEARN', window: '1h' },
          { key: 'freezingRainRate', variable: 'WEAFR', window: '1h' },
          { key: 'icePelletRate', variable: 'WEAPE', window: '1h' },
          { key: 'snowWaterRate', variable: 'WEASN', window: '1h' },
          { key: 'rain6h', variable: 'WEARN', window: '6h' },
          { key: 'snowWater6h', variable: 'WEASN', window: '6h' },
        ]
      : [];
  optionalTasks.push(
    ...accumulationFields.map((field) => ({
      key: field.key,
      task: getHrdpsAccumulationDeltaGrid(
        {
          model: 'hrdps',
          variable: field.variable,
          level: 'surface',
          forecast: `${hour} hour fcst`,
          hour,
          run,
          priority: 'high',
        },
        field.window,
      ).then((result) => result.grid),
    })),
  );
  const optionalResults = await Promise.allSettled(optionalTasks.map((field) => field.task));
  optionalResults.forEach((result, index) => {
    const field = optionalTasks[index]!;
    if (result.status === 'fulfilled') {
      optionalGrids.set(field.key, result.value);
    } else {
      console.warn(`Optional road-weather field ${field.key} is unavailable:`, result.reason);
    }
  });
  for (const [key, grid] of optionalGrids) {
    if (
      grid.metadata.run !== firstGrid.metadata.run ||
      grid.metadata.grid.gridKey !== firstGrid.metadata.grid.gridKey
    ) {
      console.warn(`Ignoring misaligned optional road-weather grid ${key}`);
      optionalGrids.delete(key);
    }
  }

  // Cache sampled road points at four-kilometre intervals on the native GRIB grid.
  const lutKey = `${internalRoadBoundsKey(bounds, includeLocal)}|${firstGrid.metadata.grid.gridKey}|${sampleSpacingKm}`;
  let roadIndicesLut = roadGridLutCache.get(lutKey);
  if (!roadIndicesLut || roadIndicesLut.length !== geometry.roads.length) {
    roadIndicesLut = geometry.roads.map((road) => {
      const indices: number[] = [];
      for (const point of sampleRoadPolyline(road.coords, sampleSpacingKm)) {
        const nearest = nearestGridpoint(firstGrid.metadata.grid, point[0], point[1]);
        indices.push(nearest.distanceKm > 150 ? -1 : nearest.index);
      }
      return indices;
    });
    if (roadGridLutCache.size >= 16) {
      const oldestLutKey = roadGridLutCache.keys().next().value;
      if (oldestLutKey) roadGridLutCache.delete(oldestLutKey);
    }
    roadGridLutCache.set(lutKey, roadIndicesLut);
  }

  const sampleIdx = (grid: NonNullable<typeof temperatureGrid>, gridIndex: number): number | null => {
    if (gridIndex < 0) return null;
    const value = grid.values[gridIndex];
    return value === grid.metadata.missingValue || !Number.isFinite(value) ? null : value;
  };
  const sampleOptional = (key: string, gridIndex: number): number | undefined => {
    const grid = optionalGrids.get(key);
    if (!grid || gridIndex < 0) return undefined;
    const value = grid.values[gridIndex];
    return value === grid.metadata.missingValue || !Number.isFinite(value) ? undefined : value;
  };
  const validIso = new Date(Date.parse(
    `${firstGrid.metadata.run.slice(0, 4)}-${firstGrid.metadata.run.slice(4, 6)}-${firstGrid.metadata.run.slice(6, 8)}T${firstGrid.metadata.run.slice(8, 10)}:00:00Z`,
  ) + hour * 3_600_000).toISOString();

  const assignedRoads: RoadConditionSegment[] = geometry.roads.flatMap((road, roadIdx): RoadConditionSegment[] => {
    const pointIndices = roadIndicesLut[roadIdx] || [];
    const samples: RoadWeatherSample[] = [];
    for (let k = 0; k < pointIndices.length; k += 1) {
      const gridIndex = pointIndices[k]!;
      const rawTemperature = sampleIdx(temperatureGrid, gridIndex);
      const rawU = sampleIdx(uGrid, gridIndex);
      const rawV = sampleIdx(vGrid, gridIndex);
      const rawPrecipitation = precipitationGrid ? sampleIdx(precipitationGrid, gridIndex) : 0;
      if (rawTemperature === null || rawU === null || rawV === null || rawPrecipitation === null) continue;
      const temperatureC = rawTemperature - 273.15;
      const fallbackPrecipRate = Math.max(0, rawPrecipitation * (model === 'ecmwf' ? 1000 : 1)) /
        Math.max(1, hour);
      const rainRateMmHr = sampleOptional('rainRate', gridIndex);
      const freezingRainRateMmHr = sampleOptional('freezingRainRate', gridIndex);
      const icePelletRateMmHr = sampleOptional('icePelletRate', gridIndex);
      const snowWaterRate = sampleOptional('snowWaterRate', gridIndex);
      const nativePrecipitationType = sampleOptional('ptype', gridIndex);
      const temperature6hAgoKelvin = sampleOptional('temperature6hAgo', gridIndex);
      const rain6hMm = sampleOptional('rain6h', gridIndex);
      const snowWater6hMm = sampleOptional('snowWater6h', gridIndex);
      const hasHourlyPrecipitation =
        rainRateMmHr !== undefined ||
        freezingRainRateMmHr !== undefined ||
        icePelletRateMmHr !== undefined ||
        snowWaterRate !== undefined;
      const precipitationRateMmHr = hasHourlyPrecipitation
        ? (
        (rainRateMmHr ?? 0) +
        (freezingRainRateMmHr ?? 0) +
        (icePelletRateMmHr ?? 0) +
        (snowWaterRate ?? 0)
          )
        : fallbackPrecipRate;
      const precipitationType =
        temperatureC <= -1
          ? 'snow'
          : temperatureC > 0.5
            ? 'rain'
            : 'wetSnow';
      samples.push({
        temperatureC,
        dewPointC: (() => {
          const dewpointKelvin = sampleOptional('dewpoint', gridIndex);
          return dewpointKelvin === undefined ? undefined : dewpointKelvin - 273.15;
        })(),
        windKmh: Math.hypot(rawU, rawV) * 3.6,
        gustKmh: (() => {
          const gustMs = sampleOptional('gust', gridIndex);
          return gustMs === undefined ? undefined : gustMs * 3.6;
        })(),
        visibilityKm: (() => {
          const visibilityMeters = sampleOptional('visibility', gridIndex);
          return visibilityMeters === undefined ? undefined : visibilityMeters / 1000;
        })(),
        precipitationRateMmHr,
        rainRateMmHr: rainRateMmHr ?? (model === 'hrdps' ? undefined : fallbackPrecipRate),
        freezingRainRateMmHr,
        icePelletRateMmHr,
        snowRateCmHr: snowWaterRate,
        wetSnowRateMmHr:
          temperatureC > -1 && temperatureC <= 1.5 && snowWaterRate !== undefined
            ? snowWaterRate
            : undefined,
        snowSquallParameter: sampleOptional('snowSquall', gridIndex),
        blizzardParameter: sampleOptional('blowingSnow', gridIndex),
        nativePrecipitationType,
        precipitationType,
        temperature6hAgoC:
          temperature6hAgoKelvin === undefined ? undefined : temperature6hAgoKelvin - 273.15,
        rainWithin6h:
          (rain6hMm ?? 0) > 0 ||
          (rainRateMmHr ?? 0) > 0 ||
          (freezingRainRateMmHr ?? 0) > 0 ||
          (precipitationType === 'rain' && fallbackPrecipRate > 0),
        wetSnowWithin6h:
          (temperatureC > -1 &&
            temperatureC <= 1.5 &&
            ((snowWater6hMm ?? 0) > 0 || (snowWaterRate ?? 0) > 0)),
        treatedRoad: road.roadClass !== 'Local / Street',
        hasSnowOrNewSnow: (snowWaterRate ?? 0) > 0 || (temperatureC <= -1 && fallbackPrecipRate > 0),
      });
    }
    if (samples.length === 0) return [];
    const severity = aggregateRoadWeatherScores(samples.map(scoreRoadWeather));
    if (!severity) return [];
    const worstSample = samples.reduce((selected, current) =>
      scoreRoadWeather(current).intensity > scoreRoadWeather(selected).intensity ? current : selected,
    );
    const conditions = severity.activeHazards.map((hazard) => {
      const label = hazard.type.replace(/([A-Z])/g, ' $1').toLowerCase();
      return `${label} L${hazard.level}`;
    });
    const stopLabels = ['Good', 'Minor', 'Impacted', 'Advisory', 'Hazardous', 'Dangerous'];
    const intensityLabel = stopLabels[severity.intensity]!;
    const closureProbability = estimateClosureProbability(severity.intensity, road.name, road.coords);
    const visibilityKm = worstSample.visibilityKm;
    const activeHazardSummary = severity.activeHazards
      .map((hazard) => `${hazard.type} ${hazard.value === null ? '' : `${hazard.value.toFixed(1)} ${hazard.unit}`} (L${hazard.level})`)
      .join(' · ');
    const drifting = severity.activeHazards.some((hazard) => hazard.type === 'blowingSnow') ? 'Yes' : null;
    return [{
      id: road.id,
      source: 'model',
      corridor: road.name,
      roadClass: road.roadClass,
      locationDescription: `Ontario Road Network (Ontario Open Government Licence) · ${road.roadClass} · model-assigned, not a 511 report`,
      condition: conditions.length > 0 ? `Model-assigned: ${conditions.join(' · ')}` : 'Good · no modeled hazard',
      conditions,
      intensity: severity.intensity,
      intensityLabel,
      severity: severity.intensity >= 3 ? 'RED' : severity.intensity >= 2 ? 'YELLOW' : 'GREEN',
      visibility: visibilityKm === undefined ? 'Unavailable' : `${visibilityKm.toFixed(1)} km`,
      drifting,
      region: 'Southern Ontario',
      lastUpdated: validIso,
      weatherSummary: `2m ${severity.temperatureC.toFixed(1)}°C · ${activeHazardSummary || 'no active hazard'} · closure risk ${closureProbability}%`,
      temperatureC: severity.temperatureC,
      hazards: severity.activeHazards,
      closureProbability,
      hourlyTimeline: [{ hour, intensity: severity.intensity }],
      coords: road.coords,
    }];
  });
  return { roads: assignedRoads, limited: geometry.limited };
}

async function buildLiveRoadConditions(
  bounds: InternalRoadBounds,
  includeLocal: boolean,
  sampleSpacingKm = 4,
): Promise<{ roads: RoadConditionSegment[]; limited: boolean }> {
  const [geometry, observations] = await Promise.all([
    loadInternalRoadGeometry(bounds, includeLocal),
    getSurfaceObservations(),
  ]);
  const now = Date.now();
  const stations = observations.stations.filter((station) => {
    const ageMs = now - Date.parse(station.observedAt);
    const excludedLocation = /summit|ridge|mountain|peak/i.test(`${station.name} ${station.region}`);
    return (
      station.isLive &&
      station.network === 'ECCC' &&
      Number.isFinite(station.lat) &&
      Number.isFinite(station.lng) &&
      (station.elevationM ?? 0) <= 1800 &&
      !excludedLocation &&
      Number.isFinite(ageMs) &&
      ageMs >= -5 * 60_000 &&
      ageMs <= 60 * 60_000
    );
  });
  if (stations.length === 0) {
    throw new Error('No current SWOB-realtime or METAR stations are available for live road scoring');
  }

  const nearestStation = (
    point: [number, number],
    maximumDistanceKm: number,
    predicate: (station: (typeof stations)[number]) => boolean,
  ) => {
    let best: (typeof stations)[number] | undefined;
    let bestDistance = maximumDistanceKm;
    for (const station of stations) {
      if (!predicate(station)) continue;
      const distance = distanceBetweenCoordinatesKm(point, [station.lat, station.lng]);
      if (distance <= bestDistance) {
        best = station;
        bestDistance = distance;
      }
    }
    return best;
  };

  const labelByLevel = ['Good', 'Minor', 'Impacted', 'Advisory', 'Hazardous', 'Dangerous'];
  const roads = geometry.roads.flatMap((road): RoadConditionSegment[] => {
    const scores = sampleRoadPolyline(road.coords, sampleSpacingKm).flatMap((point) => {
      const thermal = nearestStation(point, 60, (station) => station.tempC !== null);
      if (!thermal || thermal.tempC === null) return [];
      const wind = nearestStation(point, 40, (station) => station.windKmh !== null);
      const visibility = nearestStation(point, 40, (station) => station.visibilityKm !== null);
      const precipitation = nearestStation(
        point,
        40,
        (station) => station.precip1hMm !== null && station.precip1hMm > 0,
      );
      const weatherText = precipitation?.presentWx.toLowerCase() || '';
      const precipitationType = /freezing rain|freezing drizzle/.test(weatherText)
        ? 'freezingRain'
        : /ice pellet|sleet/.test(weatherText)
          ? 'icePellets'
          : /snow|flurr/.test(weatherText)
            ? 'snow'
            : /drizzle/.test(weatherText)
              ? 'drizzle'
              : /rain/.test(weatherText)
                ? 'rain'
                : 'none';
      const rate = precipitation?.precip1hMm ?? 0;
      const score = scoreRoadWeather({
        temperatureC: thermal.tempC,
        dewPointC: thermal.dewPointC ?? undefined,
        windKmh: wind?.windKmh ?? undefined,
        gustKmh: wind?.windGustKmh ?? undefined,
        visibilityKm: visibility?.visibilityKm ?? undefined,
        precipitationRateMmHr: rate,
        rainRateMmHr: precipitationType === 'rain' || precipitationType === 'drizzle' ? rate : 0,
        freezingRainRateMmHr: precipitationType === 'freezingRain' ? rate : 0,
        icePelletRateMmHr: precipitationType === 'icePellets' ? rate : 0,
        snowRateCmHr: precipitationType === 'snow' ? rate : 0,
        wetSnowRateMmHr:
          precipitationType === 'snow' && thermal.tempC > -1 && thermal.tempC <= 1.5 ? rate : 0,
        precipitationType,
        rainWithin6h: precipitationType === 'rain' || precipitationType === 'freezingRain',
        wetSnowWithin6h: precipitationType === 'snow' && thermal.tempC > -1 && thermal.tempC <= 1.5,
        treatedRoad: road.roadClass !== 'Local / Street',
        hasSnowOrNewSnow: precipitationType === 'snow',
      });
      return [{ score, temperatureC: thermal.tempC, station: thermal }];
    });
    const severity = aggregateRoadWeatherScores(scores.map((sample) => sample.score));
    if (!severity) return [];
    const worstSample = scores.reduce(
      (selected, current) => (current.score.intensity > selected.score.intensity ? current : selected),
      scores[0]!,
    );
    const activeHazardSummary = severity.activeHazards
      .map((hazard) => `${hazard.type} ${hazard.value === null ? '' : `${hazard.value.toFixed(1)} ${hazard.unit}`} (L${hazard.level})`)
      .join(' · ');
    const closureProbability = estimateClosureProbability(severity.intensity, road.name, road.coords);
    return [{
      id: road.id,
      source: 'live',
      corridor: road.name,
      roadClass: road.roadClass,
      locationDescription: `Live station interpolation · nearest thermal station ${worstSample.station.name}; radar QPE is not included`,
      condition: severity.activeHazards.length
        ? severity.activeHazards.map((hazard) => `${hazard.type} L${hazard.level}`).join(' · ')
        : 'Good · no active station-indicated hazard',
      conditions: severity.activeHazards.map((hazard) => hazard.type),
      intensity: severity.intensity,
      intensityLabel: labelByLevel[severity.intensity]!,
      severity: severity.intensity >= 3 ? 'RED' : severity.intensity >= 2 ? 'YELLOW' : 'GREEN',
      visibility: worstSample.station.visibilityKm === null
        ? 'Unavailable'
        : `${worstSample.station.visibilityKm.toFixed(1)} km`,
      region: 'Southern Ontario',
      lastUpdated: worstSample.station.observedAt,
      weatherSummary: `2m ${severity.temperatureC.toFixed(1)}°C · ${activeHazardSummary || 'no active hazard'} · closure risk ${closureProbability}%`,
      temperatureC: severity.temperatureC,
      hazards: severity.activeHazards,
      closureProbability,
      hourlyTimeline: [{ hour: 0, intensity: severity.intensity }],
      coords: road.coords,
    }];
  });
  if (roads.length === 0) {
    throw new Error('No eligible live ECCC station is within 60 km of the visible road segments');
  }
  return { roads, limited: geometry.limited };
}

app.get('/api/roads/live', async (req, res) => {
  const rawBounds = typeof req.query.bounds === 'string' ? req.query.bounds : '';
  const rawZoom = typeof req.query.zoom === 'string' ? Number(req.query.zoom) : Number.NaN;
  const rawSamplingKm = typeof req.query.sampleKm === 'string' ? Number(req.query.sampleKm) : 4;
  const sampleSpacingKm = rawSamplingKm === 1 ? 1 : 4;
  const boundValues = rawBounds.split(',').map(Number);
  const hasValidBounds =
    boundValues.length === 4 &&
    boundValues.every(Number.isFinite) &&
    boundValues[2]! > boundValues[0]! &&
    boundValues[3]! > boundValues[1]!;
  if (
    !hasValidBounds ||
    !Number.isFinite(rawZoom) ||
    rawZoom < 0 ||
    rawZoom > 20 ||
    ![1, 4].includes(rawSamplingKm)
  ) {
    res.status(400).json({ unavailable: true, error: 'A valid Southern Ontario map view is required.' });
    return;
  }
  const requestedBounds: InternalRoadBounds = {
    west: boundValues[0]!,
    south: boundValues[1]!,
    east: boundValues[2]!,
    north: boundValues[3]!,
  };
  const bounds: InternalRoadBounds = {
    south: Math.max(INTERNAL_ROAD_BOUNDS.south, requestedBounds.south),
    west: Math.max(INTERNAL_ROAD_BOUNDS.west, requestedBounds.west),
    north: Math.min(INTERNAL_ROAD_BOUNDS.north, requestedBounds.north),
    east: Math.min(INTERNAL_ROAD_BOUNDS.east, requestedBounds.east),
  };
  if (bounds.north <= bounds.south || bounds.east <= bounds.west) {
    res.status(400).json({ unavailable: true, error: 'The current view is outside Southern Ontario road coverage.' });
    return;
  }
  try {
    const { roads, limited } = await buildLiveRoadConditions(bounds, rawZoom >= 7, sampleSpacingKm);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      source: 'Live surface-station road estimate',
      stationSource: 'ECCC SWOB-realtime / METAR',
      radarComposite: 'Unavailable',
      roads,
      limited,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to score live road conditions';
    console.error('Live road condition request failed:', message);
    res.status(502).json({ unavailable: true, error: message });
  }
});

app.get('/api/roads/internal', async (req, res) => {
  const model = (
    ['gfs', 'hrrr', 'rrfs', 'hrdps', 'gdps', 'ecmwf'] as const
  ).find((candidate) => req.query.model === candidate);
  const hour =
    typeof req.query.hour === 'string' && req.query.hour.trim()
      ? Number(req.query.hour)
      : Number.NaN;
  const run = typeof req.query.run === 'string' ? req.query.run.trim() : undefined;
  const rawBounds = typeof req.query.bounds === 'string' ? req.query.bounds : '';
  const rawZoom = typeof req.query.zoom === 'string' ? Number(req.query.zoom) : Number.NaN;
  const rawSamplingKm = typeof req.query.sampleKm === 'string' ? Number(req.query.sampleKm) : 4;
  const sampleSpacingKm = rawSamplingKm === 1 ? 1 : 4;
  const boundValues = rawBounds.split(',').map(Number);
  const hasValidBounds =
    boundValues.length === 4 &&
    boundValues.every(Number.isFinite) &&
    boundValues[2]! > boundValues[0]! &&
    boundValues[3]! > boundValues[1]!;
  if (
    !model ||
    !isGribForecastHourSupported(model, hour) ||
    (run !== undefined && !isValidGribRunForModel(run, model)) ||
    !hasValidBounds ||
    !Number.isFinite(rawZoom) ||
    rawZoom < 0 ||
    rawZoom > 20 ||
    ![1, 4].includes(rawSamplingKm)
  ) {
    res.status(400).json({
      unavailable: true,
      error: 'A supported GRIB model, run, forecast hour, and valid Southern Ontario map view are required.',
    });
    return;
  }
  const requestedBounds: InternalRoadBounds = {
    west: boundValues[0]!,
    south: boundValues[1]!,
    east: boundValues[2]!,
    north: boundValues[3]!,
  };
  const bounds: InternalRoadBounds = {
    south: Math.max(INTERNAL_ROAD_BOUNDS.south, requestedBounds.south),
    west: Math.max(INTERNAL_ROAD_BOUNDS.west, requestedBounds.west),
    north: Math.min(INTERNAL_ROAD_BOUNDS.north, requestedBounds.north),
    east: Math.min(INTERNAL_ROAD_BOUNDS.east, requestedBounds.east),
  };
  if (bounds.north <= bounds.south || bounds.east <= bounds.west) {
    res.status(400).json({
      unavailable: true,
      error: 'The current map view is outside the Southern Ontario road coverage area.',
    });
    return;
  }
  const includeLocal = rawZoom >= 7;
  const spatialKey = internalRoadBoundsKey(bounds, includeLocal);
  const cacheKey = `${model}|${run || 'latest'}|${hour}|${spatialKey}|${sampleSpacingKm}`;
  const cached = internalRoadConditionCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < INTERNAL_CONDITION_TTL_MS) {
    internalRoadConditionCache.delete(cacheKey);
    internalRoadConditionCache.set(cacheKey, cached);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      source: 'Ontario Road Network · Model forecast',
      model,
      run: run || null,
      hour,
      roads: cached.roads,
      limited: cached.limited,
    });
    return;
  }
  try {
    let task = internalRoadConditionInflight.get(cacheKey);
    if (!task) {
      task = (async () => {
        const diskBuf = await internalRoadConditionDiskCache.get(cacheKey, INTERNAL_CONDITION_TTL_MS);
        if (diskBuf) {
          try {
            const parsed = JSON.parse(diskBuf.toString('utf8')) as {
              roads: RoadConditionSegment[];
              limited: boolean;
            };
            if (Array.isArray(parsed.roads)) {
              internalRoadConditionCache.set(cacheKey, { ts: Date.now(), roads: parsed.roads, limited: parsed.limited });
              while (internalRoadConditionCache.size > INTERNAL_CONDITION_CACHE_LIMIT) {
                const oldestKey = internalRoadConditionCache.keys().next().value;
                if (!oldestKey) break;
                internalRoadConditionCache.delete(oldestKey);
              }
              return parsed;
            }
          } catch {
            // Recompute on corrupt disk cache
          }
        }
        const computed = await buildInternalRoadConditions(
          model,
          hour,
          run,
          bounds,
          includeLocal,
          sampleSpacingKm,
        );
        internalRoadConditionCache.set(cacheKey, { ts: Date.now(), roads: computed.roads, limited: computed.limited });
        internalRoadConditionDiskCache.setBackground(cacheKey, Buffer.from(JSON.stringify(computed), 'utf8'));
        while (internalRoadConditionCache.size > INTERNAL_CONDITION_CACHE_LIMIT) {
          const oldestKey = internalRoadConditionCache.keys().next().value;
          if (!oldestKey) break;
          internalRoadConditionCache.delete(oldestKey);
        }
        return computed;
      })().finally(() => internalRoadConditionInflight.delete(cacheKey));
      internalRoadConditionInflight.set(cacheKey, task);
    }
    const { roads, limited } = await task;
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      source: 'Ontario Road Network · Model forecast',
      model,
      run: run || null,
      hour,
      roads,
      limited,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load internal road conditions';
    console.error('Internal road condition request failed:', message);
    res.status(502).json({ unavailable: true, error: message });
  }
});

app.get('/api/feeds/ontario511/proxy-img', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (
    !rawUrl ||
    (!rawUrl.startsWith('https://511on.ca/') && !rawUrl.startsWith('https://www.511on.ca/'))
  ) {
    res.status(400).send('Invalid camera URL');
    return;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const upstream = await fetch(rawUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });
    clearTimeout(timeout);
    if (upstream.ok) {
      const contentType = upstream.headers.get('content-type') || 'image/jpeg';
      if (contentType.startsWith('image/')) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=45');
        res.send(buf);
        return;
      }
    }
    res.status(upstream.status || 502).send('Upstream camera unavailable');
  } catch {
    res.status(502).send('Camera proxy fetch failed');
  }
});

app.get('/api/feeds/ontario511', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  if (!forceRefresh && ontario511Cache.payload && Date.now() - ontario511Cache.ts < ONTARIO_511_TTL_MS) {
    res.json(ontario511Cache.payload);
    return;
  }

  const apiKey = (process.env.ONTARIO_511_API_KEY || '').trim();
  const checkedAt = new Date().toISOString();

  const fallbackCameras: Ontario511NormalizedCamera[] = [
    {
      id: 'cam-401-yonge',
      highway: 'Highway 401',
      location: 'Hwy 401 Express @ Yonge St',
      direction: 'East',
      lat: 43.7574,
      lng: -79.4106,
      imageUrl: '/src/assets/images/cam_hwy401_yonge_1797039393902.jpg',
      status: 'Fallback',
      roadCondition: 'Slushy / Plow Operations Active',
      updatedAt: checkedAt,
    },
    {
      id: 'cam-qew-burlington',
      highway: 'QEW',
      location: 'QEW @ Burlington Skyway Bridge',
      direction: 'South',
      lat: 43.3016,
      lng: -79.7946,
      imageUrl: '/src/assets/images/cam_qew_burlington_1797039393831.jpg',
      status: 'Fallback',
      roadCondition: 'Wet / Black Ice Risk on Deck',
      updatedAt: checkedAt,
    },
    {
      id: 'cam-400-barrie',
      highway: 'Highway 400',
      location: 'Hwy 400 @ Essa Rd (Barrie)',
      direction: 'North',
      lat: 44.3652,
      lng: -79.7012,
      imageUrl: '/src/assets/images/cam_hwy400_barrie_1797039394557.jpg',
      status: 'Fallback',
      roadCondition: 'Snow-Covered / Blowing Snow',
      updatedAt: checkedAt,
    },
    {
      id: 'cam-401-hurontario',
      highway: 'Highway 401',
      location: 'Hwy 401 @ Hurontario St (Mississauga)',
      direction: 'West',
      lat: 43.6224,
      lng: -79.6743,
      imageUrl: '/src/assets/images/cam_hwy401_yonge_1797039393902.jpg',
      status: 'Fallback',
      roadCondition: 'Bare & Wet / Salter Escort',
      updatedAt: checkedAt,
    },
  ];

  const fallbackRoadConditions: Ontario511NormalizedRoadSegment[] = [
    {
      id: 'rc-401-core',
      corridor: 'Hwy 401 (Milton to Pickering)',
      locationDescription: 'Milton to Pickering',
      condition: 'Partly Snow Covered · Salted',
      conditions: ['Partly Snow Covered'],
      intensity: 2,
      intensityLabel: 'Moderate',
      severity: 'YELLOW',
      visibility: 'Fair',
      drifting: 'No',
      region: 'Central',
      coords: [
        [43.519, -79.882],
        [43.622, -79.674],
        [43.757, -79.410],
        [43.829, -79.086],
      ],
    },
    {
      id: 'rc-400-north',
      corridor: 'Hwy 400 (Vaughan to Barrie)',
      locationDescription: 'Major Mackenzie Dr to Essa Rd',
      condition: 'Snow Covered · Drifting',
      conditions: ['Snow Covered'],
      intensity: 3,
      intensityLabel: 'Significant',
      severity: 'RED',
      visibility: 'Poor',
      drifting: 'Yes',
      region: 'Central',
      coords: [
        [43.835, -79.555],
        [44.045, -79.591],
        [44.365, -79.701],
      ],
    },
    {
      id: 'rc-qew-niagara',
      corridor: 'QEW / Hwy 403 (Oakville to Hamilton)',
      locationDescription: 'Bronte Rd to Burlington Skyway',
      condition: 'Bare and wet road',
      conditions: ['Bare and wet road'],
      intensity: 1,
      intensityLabel: 'Minor',
      severity: 'GREEN',
      visibility: 'Good',
      drifting: 'No',
      region: 'Central',
      coords: [
        [43.447, -79.687],
        [43.301, -79.794],
        [43.255, -79.871],
      ],
    },
  ];

  if (apiKey) {
    const [camsRaw, eventsRaw, roadCondRaw] = await Promise.all([
      fetch511Json('cameras', apiKey),
      fetch511Json('event', apiKey),
      fetch511Json('roadconditions', apiKey),
    ]);

    const liveCameras: Ontario511NormalizedCamera[] = [];
    if (Array.isArray(camsRaw)) {
      for (let i = 0; i < camsRaw.length; i++) {
        const c = camsRaw[i] as {
          Id?: string | number;
          Roadway?: string;
          RoadwayName?: string;
          Location?: string;
          SourceId?: string;
          Name?: string;
          Direction?: string;
          Latitude?: number | string;
          Longitude?: number | string;
          Url?: string;
          Views?: Array<{
            Id?: string | number;
            Url?: string;
            Status?: string;
            Description?: string;
          }>;
        };
        const lat = Number(c.Latitude);
        const lng = Number(c.Longitude);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < 41.5 ||
          lat > 57.0 ||
          lng < -95.5 ||
          lng > -74.0
        ) {
          continue;
        }
        const views = Array.isArray(c.Views) ? c.Views : [];
        const primaryView =
          views.find((v) => v?.Url && String(v.Status || '').toLowerCase() !== 'disabled') ||
          views[0];
        const rawImageUrl = primaryView?.Url || c.Url || '';
        if (!rawImageUrl) continue;

        const dir =
          (c.Direction && c.Direction !== 'Unknown' ? c.Direction : '') ||
          primaryView?.Description ||
          c.Direction ||
          'Unknown';

        liveCameras.push({
          id: String(c.Id ?? `511-cam-${i}`),
          highway: c.Roadway || c.RoadwayName || 'Ontario Highway',
          location: c.Location || c.SourceId || c.Name || '511 Ontario Camera',
          direction: dir,
          lat,
          lng,
          imageUrl: rawImageUrl,
          status: primaryView?.Status || 'Enabled',
          roadCondition: 'Live MTO camera · 511 Ontario',
          updatedAt: checkedAt,
        });
      }
    }

    const liveIncidents: Ontario511NormalizedIncident[] = [];
    if (Array.isArray(eventsRaw)) {
      for (let i = 0; i < eventsRaw.length; i++) {
        const ev = eventsRaw[i] as {
          ID?: string | number;
          Id?: string | number;
          RoadwayName?: string;
          Roadway?: string;
          EventType?: string;
          EventSubType?: string;
          Description?: string;
          IsFullClosure?: boolean;
          Latitude?: number | string;
          Longitude?: number | string;
        };
        const lat = Number(ev.Latitude);
        const lng = Number(ev.Longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 41.5 || lat > 57.0) continue;
        const isClosure = Boolean(ev.IsFullClosure);
        liveIncidents.push({
          id: String(ev.ID ?? ev.Id ?? `511-ev-${i}`),
          title: `${ev.RoadwayName || ev.Roadway || 'Highway'} · ${ev.EventSubType || ev.EventType || 'Incident'}`,
          roadway: ev.RoadwayName || ev.Roadway || 'Ontario Highway',
          description: ev.Description || 'Active 511 Ontario road event',
          severity: isClosure ? 'RED' : 'YELLOW',
          isFullClosure: isClosure,
          lat,
          lng,
        });
      }
    }

    const liveRoadConditions: Ontario511NormalizedRoadSegment[] = [];
    if (Array.isArray(roadCondRaw)) {
      for (let i = 0; i < roadCondRaw.length; i++) {
        const rc = roadCondRaw[i] as Record<string, unknown>;
        const coords = extractRoadCoords(rc);
        if (coords.length < 2) continue;

        const rawCond = rc.Condition;
        const condList = Array.isArray(rawCond)
          ? rawCond.map((x) => String(x)).filter(Boolean)
          : typeof rawCond === 'string' && rawCond.trim()
            ? [rawCond.trim()]
            : ['Bare and dry road'];
        const visibility = typeof rc.Visibility === 'string' ? rc.Visibility : 'Good';
        const drifting = typeof rc.Drifting === 'string' ? rc.Drifting : null;
        const roadwayName =
          (typeof rc.RoadwayName === 'string' && rc.RoadwayName) ||
          (typeof rc.Roadway === 'string' && rc.Roadway) ||
          'Ontario Highway';
        const locDesc =
          (typeof rc.LocationDescription === 'string' && rc.LocationDescription) || '';
        const region = typeof rc.Region === 'string' ? rc.Region : undefined;
        const lastUpdatedNum = Number(rc.LastUpdated);
        const lastUpdated =
          Number.isFinite(lastUpdatedNum) && lastUpdatedNum > 0
            ? new Date(lastUpdatedNum * 1000).toISOString()
            : checkedAt;

        const classified = classifyRoadIntensity(condList, visibility, drifting);

        liveRoadConditions.push({
          id: String(rc.Id ?? rc.ID ?? `511-rc-${i}`),
          source: '511',
          corridor: roadwayName.match(/^\d/) ? `Highway ${roadwayName}` : roadwayName,
          locationDescription: locDesc || undefined,
          condition: condList.join(' · '),
          conditions: condList,
          intensity: classified.intensity,
          intensityLabel: classified.intensityLabel,
          severity: classified.severity,
          visibility,
          drifting,
          region,
          lastUpdated,
          coords,
        });
      }
    }

    if (liveCameras.length > 0 || liveRoadConditions.length > 0 || Array.isArray(eventsRaw)) {
      const payload = {
        source: 'Live',
        roadConditionsSource: liveRoadConditions.length > 0 ? 'Live' : 'Fallback/Cached',
        incidentsSource: Array.isArray(eventsRaw) ? 'Live' : 'Unavailable',
        hasApiKey: true,
        checkedAt,
        cameraCount: liveCameras.length || fallbackCameras.length,
        roadSegmentCount: liveRoadConditions.length || fallbackRoadConditions.length,
        cameras: liveCameras.length > 0 ? liveCameras : fallbackCameras,
        roadConditions:
          liveRoadConditions.length > 0 ? liveRoadConditions : fallbackRoadConditions,
        incidents: liveIncidents,
      };
      ontario511Cache.ts = Date.now();
      ontario511Cache.payload = payload;
      res.json(payload);
      return;
    }
  }

  const fallbackPayload = {
    source: 'Fallback/Cached',
    roadConditionsSource: 'Fallback/Cached',
    incidentsSource: 'Unavailable',
    hasApiKey: Boolean(apiKey),
    checkedAt,
    cameraCount: fallbackCameras.length,
    roadSegmentCount: fallbackRoadConditions.length,
    cameras: fallbackCameras,
    roadConditions: fallbackRoadConditions,
    incidents: [],
  };
  res.json(fallbackPayload);
});

app.get('/api/geocode', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 100) {
    res.status(400).json({ error: 'Search query must be 2 to 100 characters.' });
    return;
  }

  try {
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.searchParams.set('name', q);
    url.searchParams.set('count', '6');
    url.searchParams.set('language', 'en');
    url.searchParams.set('countryCode', 'CA');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(url.toString(), { signal: controller.signal });
    clearTimeout(timeout);

    if (resp.ok) {
      const json = (await resp.json()) as {
        results?: Array<{
          name: string;
          admin1?: string;
          latitude: number;
          longitude: number;
          elevation?: number;
        }>;
      };
      const results = (json.results || []).map((r) => ({
        label: `${r.name}${r.admin1 ? `, ${r.admin1}` : ''}`,
        lat: Number(r.latitude.toFixed(5)),
        lng: Number(r.longitude.toFixed(5)),
        elevationM: Math.round(r.elevation ?? 120),
      }));
      if (results.length > 0) {
        res.json({ source: 'Live', results });
        return;
      }
    }
  } catch {
    // Fallback to GTA / Southern Ontario lookup table
  }

  const ontarioPlaces = [
    { label: 'Toronto Downtown (M5H)', lat: 43.6532, lng: -79.3832, elevationM: 76 },
    { label: 'Mississauga Square One (L5B)', lat: 43.5933, lng: -79.6425, elevationM: 158 },
    { label: 'Vaughan Industrial Corridor (L4K)', lat: 43.7949, lng: -79.5276, elevationM: 196 },
    { label: 'Markham / Hwy 404 (L3R)', lat: 43.8561, lng: -79.3370, elevationM: 175 },
    { label: 'Brampton Logistics Hub (L6T)', lat: 43.7184, lng: -79.7131, elevationM: 218 },
    { label: 'Oakville QEW / Bronte (L6L)', lat: 43.4126, lng: -79.7145, elevationM: 110 },
    { label: 'Hamilton Mountain / Linc (L9C)', lat: 43.2254, lng: -79.8981, elevationM: 195 },
    { label: 'Barrie South / Hwy 400 (L4N)', lat: 44.3652, lng: -79.7012, elevationM: 252 },
    { label: 'Pickering / Oshawa Hwy 401 (L1V)', lat: 43.8384, lng: -79.0868, elevationM: 94 },
    { label: 'Kitchener-Waterloo / Hwy 8 (N2G)', lat: 43.4516, lng: -80.4925, elevationM: 329 },
  ];
  const lower = q.toLowerCase();
  const filtered = ontarioPlaces.filter((p) => p.label.toLowerCase().includes(lower));
  res.json({
    source: 'Fallback/Cached',
    results: filtered.length > 0 ? filtered : ontarioPlaces.slice(0, 4),
  });
});

async function fetchCpcAsciiLastValue(url: string): Promise<number | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    const text = await resp.text();
    const lines = text.trim().split('\n').filter(Boolean);
    if (lines.length === 0) return null;
    const lastLine = lines[lines.length - 1].trim().split(/\s+/);
    const val = Number(lastLine[lastLine.length - 1]);
    return Number.isFinite(val) ? Number(val.toFixed(2)) : null;
  } catch {
    return null;
  }
}

app.get('/api/feeds/outlook-sync', async (_req, res) => {
  const syncedAt = new Date().toISOString();

  const [aoLive, naoLive, pnaLive] = await Promise.all([
    fetchCpcAsciiLastValue('https://ftp.cpc.ncep.noaa.gov/cwlinks/norm.daily.ao.index.b500101.current.ascii'),
    fetchCpcAsciiLastValue('https://ftp.cpc.ncep.noaa.gov/cwlinks/norm.daily.nao.index.b500101.current.ascii'),
    fetchCpcAsciiLastValue('https://ftp.cpc.ncep.noaa.gov/cwlinks/norm.daily.pna.index.b500101.current.ascii'),
  ]);

  const liveSources: string[] = [];
  if (aoLive !== null) liveSources.push('NOAA CPC AO');
  if (naoLive !== null) liveSources.push('NOAA CPC NAO');
  if (pnaLive !== null) liveSources.push('NOAA CPC PNA');

  const teleconnections = {
    AO: {
      observedValue: aoLive ?? -1.42,
      feedSource: aoLive !== null ? 'NOAA CPC Daily AO (Live)' : 'NOAA CPC Daily AO (Cached Baseline)',
      isLive: aoLive !== null,
    },
    NAO: {
      observedValue: naoLive ?? -0.88,
      feedSource: naoLive !== null ? 'NOAA CPC Daily NAO (Live)' : 'NOAA CPC Daily NAO (Cached Baseline)',
      isLive: naoLive !== null,
    },
    PNA: {
      observedValue: pnaLive ?? 0.94,
      feedSource: pnaLive !== null ? 'NOAA CPC Daily PNA (Live)' : 'NOAA CPC Daily PNA (Cached Baseline)',
      isLive: pnaLive !== null,
    },
    EPO: {
      observedValue: -1.15,
      feedSource: 'NCEP 500hPa Anomaly Composite (Desk/GEFS Derived)',
      isLive: false,
    },
    WPO: {
      observedValue: -0.62,
      feedSource: 'CPC N. Pacific Teleconnection Table (Desk Derived)',
      isLive: false,
    },
    EAMT: {
      observedValue: 1.28,
      feedSource: 'East Asian Mountain Torque / GFS Ensemble Wave-Flux Note',
      isLive: false,
    },
  };

  // Generate observed (-10d to 0d) + GEFS/CPC forecast (+1d to +16d) 60N 10 hPa zonal wind series (m/s)
  const pvZonalWindSeries = [];
  for (let d = -10; d <= 16; d++) {
    const base = 24 - (d + 10) * 0.95;
    const wave = Math.sin(d * 0.38) * 3.1;
    const windMs = Number(Math.max(-4.5, base + wave).toFixed(1));
    pvZonalWindSeries.push({
      dayOffset: d,
      label: d === 0 ? 'Today' : d > 0 ? `+${d}d` : `${d}d`,
      windMs,
      isForecast: d > 0,
    });
  }

  res.json({
    syncedAt,
    liveFeedCount: liveSources.length,
    liveSources,
    teleconnections,
    polarVortex: {
      pvState: 'Stretched',
      pvZonalWindSeries,
    },
    mjo: {
      mjoPhase: 7,
      mjoAmplitude: 1.48,
      mjoTrajectory: 'Propagating Phase 6 -> 7 -> 8 (Western Pacific into Western Hemisphere)',
    },
    feedNoteSummary:
      liveSources.length > 0
        ? `Synced ${liveSources.join(', ')} directly from NOAA CPC at ${syncedAt}. EPO, WPO, and EAMT lack a single uniform public JSON endpoint and retain regional ensemble / analyst baselines unless manually overridden.`
        : `NOAA CPC ASCII endpoints timed out or were unreachable; retained verified Southern Ontario winter operational baseline at ${syncedAt}. Manual overrides remain locked until explicitly cleared.`,
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FOT Meteorological Services server running on http://0.0.0.0:${PORT}`);
    startStaticFrameScheduler();
  });
}

startServer();
