import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  BarChart3,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  ClipboardCheck,
  Clock,
  Crosshair,
  Download,
  Edit3,
  Info,
  Layers,
  MapPin,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  ClientSite,
  EcccWeatherAlert,
  FeedStatus,
  HighwayCamera,
  HodographPayload,
  HourlyPoint,
  MesonetNetwork,
  MesonetPlotFields,
  MesonetStationObs,
  ModelRunMeta,
  NwpGridResponse,
  NwpLevelOption,
  NwpModelId,
  PlowVehicle,
  PowerOutageCluster,
  PolarSweepPayload,
  RadarCursorInspection,
  RadarDecoderBadge,
  RadarMosaicProduct,
  RadarProductKey,
  RadarProductMeta,
  RadarScanFrame,
  RadarScopeProductId,
  RadarStationInfo,
  RadarTiltDeg,
  RadarTimelineInfo,
  RadarViewMode,
  RoadConditionSegment,
  RoadIncident,
  RoadIntensityLevel,
  SavedOverlayBundle,
  SpcMesoTabId,
  ThreatLevel,
} from '../types';
import { ThreatBadge } from './ThreatBadge';
import { CameraFullscreenModal } from './CameraFullscreenModal';
import { SiteEditorDrawer } from './SiteEditorDrawer';
import { MesonetStationModal, buildMesonetPlotHtml } from './MesonetStationModal';
import { buildNwpCanvasDataUrl, renderNwpVectorFeatures } from './NwpMapOverlay';
import {
  nwpResponseToRaster,
  WebGlNwpGridLayer,
  type NwpRasterGrid,
  type NwpRasterStyle,
} from './WebGlNwpGridLayer';
import { decodeBinaryGribRasterInWorker } from './nwpRasterDecodeClient';
import {
  StaticFrameBitmapLayer,
  type StaticFrameBitmap,
  type StaticFrameBounds,
} from './StaticFrameBitmapLayer';
import { VerticalLevelControls } from './VerticalLevelControls';
import { ModelSelectorDrawer } from './ModelSelectorDrawer';
import { HrdpsAuditModal } from './HrdpsAuditModal';
import { HodographPanel } from './HodographPanel';
import {
  WebGlPolarRadarLayer,
  computeClientBeamHeightAglMeters,
  decodePolarSweepBuffers,
  sampleClientSweepAtLatLng,
  type DecodedSweepClient,
} from './WebGlPolarRadarLayer';
import {
  DEFAULT_SAVED_BUNDLES,
  OVERLAY_CATALOG,
  OVERLAY_GROUPS,
  formatLevelDisplay,
  getCatalogParameterCount,
  type OverlayCatalogItem,
  type OverlayGroupId,
} from '../data/nwpProducts';
import { TEMP_COLORTABLE_MAX, TEMP_COLORTABLE_MIN } from '../data/temperatureColortable';
import { getScalarContourStyle } from '../data/scalarContourStyle';
import { ptypeIntensityColor } from '../data/colorRamps';
import { SPC_MESO_TABS, computeCycleInfo, getModelEntry } from '../data/modelCatalog';
import {
  MODEL_CAPABILITIES,
  getProductGribFields,
  isForecastHourSupported,
  isNwpProductSupported,
  type GribModelId,
} from '../data/nwpCapabilities';
import {
  isHrdpsMinHour1Product,
  normalizeHrdpsSelection,
} from '../data/hrdpsParameters';
import { windDegToCompass } from '../utils/weatherMath';
import {
  browserFrameCache,
  decodeNwpGridBinary,
  decodePolarSweepBinaryClient,
} from '../utils/binaryFrames';
import operationsMapCitiesUrl from '../data/operations-map-cities.json?url';
import operationsMapLinesUrl from '../data/operations-map-lines.geojson?url';

interface OperationsMapViewProps {
  sites: ClientSite[];
  isAdmin: boolean;
  onOpenMeteogram: (siteId: string) => void;
  onSaveSite: (
    siteData: Omit<ClientSite, 'id' | 'updatedBy' | 'createdAt' | 'updatedAt'>,
    existingId?: string
  ) => Promise<void>;
  onDeleteSite: (siteId: string) => Promise<void>;
}

type OverlayKey = string;
type GroupId = OverlayGroupId;
type OverlayMeta = OverlayCatalogItem;

interface RegionPreset {
  id: string;
  group: 'Continental' | 'Ontario Corridors' | 'GTA Sectors';
  label: string;
  lat: number;
  lng: number;
  zoom: number;
}

interface OperationsMapCity {
  name: string;
  population: number;
  rank: number;
  capital: boolean;
  lat: number;
  lng: number;
}

type NwpGribModelId = Exclude<GribModelId, 'nam-nest'>;

interface BinaryGribRequest {
  model: NwpGribModelId;
  variable: 'TMP' | 'DPT' | 'APCP';
  product: string;
  subMode: string;
  run: string;
  level: string;
  hour: number;
  forecast?: string;
}

interface SharedInFlightTask<T> {
  controller: AbortController;
  promise: Promise<T>;
  subscribers: number;
  settled: boolean;
}

function formatGribRun(runIso: string): string {
  const date = new Date(runIso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(
    date.getUTCDate()
  ).padStart(2, '0')}${String(date.getUTCHours()).padStart(2, '0')}`;
}

interface MapExportSnapshot {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  zIndex: number;
  order: number;
}

function snapshotCanvasSource(
  source: CanvasImageSource,
  width: number,
  height: number,
  scale: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create a canvas for the map image.');
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  context.getImageData(0, 0, 1, 1);
  return canvas;
}

function cloneWithComputedStyles(source: Element): Element {
  const clone = source.cloneNode(true) as Element;
  const copyStyles = (from: Element, to: Element) => {
    const computed = window.getComputedStyle(from);
    const styleElement = to as HTMLElement | SVGElement;
    for (let index = 0; index < computed.length; index += 1) {
      const property = computed.item(index);
      styleElement.style.setProperty(
        property,
        computed.getPropertyValue(property),
        computed.getPropertyPriority(property)
      );
    }
    const sourceChildren = Array.from(from.children);
    const cloneChildren = Array.from(to.children);
    sourceChildren.forEach((child, index) => {
      const cloneChild = cloneChildren[index];
      if (cloneChild) copyStyles(child, cloneChild);
    });
  };
  copyStyles(source, clone);
  return clone;
}

function mapElementToSvg(element: Element, width: number, height: number): string {
  const clone = cloneWithComputedStyles(element) as HTMLElement | SVGElement;
  clone.style.setProperty('position', 'relative');
  clone.style.setProperty('transform', 'none');
  clone.style.setProperty('left', '0');
  clone.style.setProperty('top', '0');
  clone.style.setProperty('margin', '0');
  clone.style.setProperty('width', `${width}px`);
  clone.style.setProperty('height', `${height}px`);
  if (clone instanceof SVGElement) {
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
  }
  const nodeMarkup = new XMLSerializer().serializeToString(clone);
  const foreignMarkup =
    element instanceof SVGElement
      ? nodeMarkup
      : `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;overflow:visible">${nodeMarkup}</div>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${foreignMarkup}</foreignObject></svg>`;
}

function modelRoadDensityBucket(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(index)) >>> 0;
  }
  return hash % 100;
}

function isModelRoadVisibleAtDensity(segment: Pick<RoadConditionSegment, 'id' | 'roadClass'>, density: number): boolean {
  return segment.roadClass === 'Collector' || modelRoadDensityBucket(segment.id) < density;
}

function roadClosureColor(probability: number): string {
  if (probability >= 80) return '#9333ea';
  if (probability >= 60) return '#dc2626';
  if (probability >= 40) return '#f97316';
  if (probability >= 20) return '#facc15';
  return '#16a34a';
}

function distanceToRoadKm(point: [number, number], coords: [number, number][]): number {
  if (coords.length < 2) return Infinity;
  const latScale = 111.32;
  let minimum = Infinity;
  for (let index = 1; index < coords.length; index += 1) {
    const start = coords[index - 1]!;
    const end = coords[index]!;
    const cosine = Math.cos((((start[0] + end[0] + point[0]) / 3) * Math.PI) / 180);
    const px = point[1] * latScale * cosine;
    const py = point[0] * latScale;
    const ax = start[1] * latScale * cosine;
    const ay = start[0] * latScale;
    const bx = end[1] * latScale * cosine;
    const by = end[0] * latScale;
    const dx = bx - ax;
    const dy = by - ay;
    const denominator = dx * dx + dy * dy;
    const ratio = denominator === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / denominator));
    minimum = Math.min(minimum, Math.hypot(px - (ax + ratio * dx), py - (ay + ratio * dy)));
  }
  return minimum;
}

function camerasNearRoad(segment: RoadConditionSegment, cameras: HighwayCamera[]): HighwayCamera[] {
  const routeMatch =
    segment.corridor.match(/\b(?:hwy|highway|route)\s*(\d{1,3})\b/i) ||
    segment.corridor.match(/\b(400|401|402)\b/);
  const routeNumber = routeMatch?.[1];
  const bounds = segment.coords.reduce(
    (current, [lat, lng]) => ({
      south: Math.min(current.south, lat),
      north: Math.max(current.north, lat),
      west: Math.min(current.west, lng),
      east: Math.max(current.east, lng),
    }),
    { south: Infinity, north: -Infinity, west: Infinity, east: -Infinity },
  );
  const south = bounds.south - 0.02;
  const north = bounds.north + 0.02;
  const west = bounds.west - 0.03;
  const east = bounds.east + 0.03;
  return cameras
    .filter((camera) => camera.lat >= south && camera.lat <= north && camera.lng >= west && camera.lng <= east)
    .map((camera) => ({
      camera,
      distanceKm: distanceToRoadKm([camera.lat, camera.lng], segment.coords),
      sameRoute: Boolean(routeNumber && new RegExp(`\\b${routeNumber}\\b`).test(camera.highway)),
    }))
    .filter(({ distanceKm, sameRoute }) => distanceKm <= 0.15 || (sameRoute && distanceKm <= 1))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 3)
    .map(({ camera }) => camera);
}

function closureRiskWithIncidents(segment: RoadConditionSegment, incidents: RoadIncident[]): number {
  let probability = segment.closureProbability ?? 0;
  const routeMatch =
    segment.corridor.match(/\b(?:hwy|highway|route)\s*(\d{1,3})\b/i) ||
    segment.corridor.match(/\b(400|401|402)\b/);
  const routeNumber = routeMatch?.[1];
  incidents.forEach((incident) => {
    const distance = distanceToRoadKm([incident.lat, incident.lng], segment.coords);
    const sameRoute = Boolean(
      routeNumber && new RegExp(`\\b${routeNumber}\\b`).test(incident.roadway),
    );
    if (distance <= 0.15 || (sameRoute && distance <= 1)) {
      probability = incident.isFullClosure ? 100 : Math.max(probability, 25);
    }
  });
  return probability;
}

const MAX_BINARY_FRAME_CACHE_BYTES = 384 * 1024 * 1024;
const MAX_BACKGROUND_NWP_PREFETCHES = 6;
const MAX_STATIC_BITMAP_CACHE = 48;
const NWP_IDB_TTL_MS = 12 * 60 * 1000;
const POLAR_IDB_TTL_MS = 15 * 60 * 1000;
const REGION_FRAME_RENDER_VERSION = '10';
const NWP_PREFETCH_DEBUG =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('debugNwpPreload') === '1';

function logNwpPreload(
  event: 'start' | 'cache' | 'in-flight' | 'complete' | 'abort' | 'fail',
  model: string,
  init: string,
  hour: number,
  variable: string,
): void {
  if (!NWP_PREFETCH_DEBUG) return;
  console.debug(`[NWP preload] ${event}`, { model, init, fhr: hour, variable });
}

function getNwpPreloadHours(forecastSlots: number[], activeHour: number): number[] {
  return [...new Set(forecastSlots)]
    .filter((hour) => hour !== activeHour)
    .sort(
      (a, b) =>
        Math.abs(a - activeHour) - Math.abs(b - activeHour) ||
        (a > activeHour ? -1 : 1)
    );
}

interface SnappedRegionSpec {
  south: number;
  west: number;
  north: number;
  east: number;
  width: number;
  bounds: StaticFrameBounds;
  key: string;
}

function snapStepForZoom(zoom: number): number {
  const raw = 360 / Math.pow(2, zoom + 3.5);
  const candidates = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2];
  for (const c of candidates) {
    if (raw <= c) return c;
  }
  return 2;
}

function computeSnappedRegion(map: L.Map): SnappedRegionSpec {
  const b = map.getBounds();
  const size = map.getSize();
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const rawS = b.getSouth();
  const rawN = b.getNorth();
  const rawW = b.getWest();
  const rawE = b.getEast();
  const padLat = Math.max(0.1, (rawN - rawS) * 0.15);
  const padLng = Math.max(0.1, (rawE - rawW) * 0.15);
  const step = snapStepForZoom(map.getZoom());

  const south = Number(Math.max(-82, Math.floor((rawS - padLat) / step) * step).toFixed(3));
  const north = Number(Math.min(82, Math.ceil((rawN + padLat) / step) * step).toFixed(3));
  const west = Number(Math.max(-180, Math.floor((rawW - padLng) / step) * step).toFixed(3));
  const east = Number(Math.min(180, Math.ceil((rawE + padLng) / step) * step).toFixed(3));

  const targetW = Math.round((Math.max(320, size.x) * 1.3 * dpr) / 32) * 32;
  const width = Math.max(512, Math.min(1600, targetW));
  const bounds: StaticFrameBounds = [south, west, north, east];
  const key = `${south},${west},${north},${east}|${width}`;
  return { south, west, north, east, width, bounds, key };
}

interface StaticFrameManifestClient {
  supported: boolean;
  model: string;
  run: string;
  product: string;
  subMode: string;
  domainBounds: StaticFrameBounds;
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

interface StaticRegionFrameResult {
  bitmap: StaticFrameBitmap;
  bounds: StaticFrameBounds;
  meta: { title: string; unit: string; legendStops: NwpGridResponse['legendStops'] } | null;
}

interface StaticRegionFrameError extends Error {
  status?: number;
  reason?: string;
  classification?: string;
}

function parseStaticFrameBounds(
  response: Response,
  fallback: StaticFrameBounds,
): StaticFrameBounds {
  const raw = response.headers.get('x-frame-bounds');
  if (!raw) return fallback;
  const parts = raw.split(',').map(Number);
  if (parts.length === 4 && parts.every((value) => Number.isFinite(value))) {
    return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
  }
  return fallback;
}

function parseStaticFrameMeta(
  response: Response,
): StaticRegionFrameResult['meta'] {
  const raw = response.headers.get('x-frame-meta');
  if (!raw) return null;
  try {
    const binary = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      title?: string;
      unit?: string;
      legendStops?: NwpGridResponse['legendStops'];
    };
    if (parsed.title && Array.isArray(parsed.legendStops)) {
      return {
        title: parsed.title,
        unit: parsed.unit || '',
        legendStops: parsed.legendStops,
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function decodeStaticBitmapBlob(blob: Blob): Promise<StaticFrameBitmap> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      // Fallback below
    }
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = objectUrl;
    if (typeof img.decode === 'function') {
      await img.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Static frame image decode failed'));
      });
    }
    return img;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function fetchWithPriority(
  url: string,
  init: RequestInit,
  priority: 'high' | 'low',
): Promise<Response> {
  return fetch(url, { ...init, priority } as RequestInit);
}

function shareInFlightTask<T>(
  requests: Map<string, SharedInFlightTask<T>>,
  key: string,
  signal: AbortSignal,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }

  let task = requests.get(key);
  if (!task) {
    const controller = new AbortController();
    let entry: SharedInFlightTask<T>;
    const promise = Promise.resolve()
      .then(() => operation(controller.signal))
      .finally(() => {
        entry.settled = true;
        if (requests.get(key) === entry) requests.delete(key);
      });
    entry = { controller, promise, subscribers: 0, settled: false };
    task = entry;
    requests.set(key, entry);
  }

  task.subscribers += 1;
  return new Promise<T>((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', onAbort);
      task!.subscribers -= 1;
      if (task!.subscribers === 0 && !task!.settled) task!.controller.abort();
    };
    const onAbort = () => {
      release();
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }

    task!.promise.then(
      (value) => {
        if (released) return;
        release();
        resolve(value);
      },
      (error: unknown) => {
        if (released) return;
        release();
        reject(error);
      }
    );
  });
}

function isGribModelId(model: NwpModelId): model is NwpGribModelId {
  return ['gfs', 'hrrr', 'rrfs', 'hrdps', 'gdps', 'ecmwf'].includes(model);
}

function getBinaryGribRequest(
  model: NwpModelId,
  product: string | null,
  subMode: string,
  hour: number,
  run: string,
): BinaryGribRequest | null {
  if (!isGribModelId(model)) return null;
  if (!Number.isInteger(hour) || hour < 0) return null;
  if (!product || !run) return null;
  if (product === 'tempDew2m' && (subMode === 'temp' || subMode === 'dew')) {
    const field = getProductGribFields(model, product, subMode)?.[0];
    if (!field || (field.variable !== 'TMP' && field.variable !== 'DPT')) return null;
    return {
      model,
      variable: field.variable,
      product,
      subMode,
      run,
      level: field.level,
      hour,
      ...(hour === 0 ? { forecast: 'anl' } : {}),
    };
  }
  if (product === 'slrQpf' && subMode === 'total' && hour > 0) {
    const field = getProductGribFields(model, product, subMode)?.[0];
    if (!field || field.variable !== 'APCP') return null;
    return {
      model,
      variable: 'APCP',
      product,
      subMode,
      run,
      level: field.level,
      hour,
    };
  }
  return null;
}

function isModelProductAvailable(model: NwpModelId, product: string): boolean {
  return isNwpProductSupported(model, product) || getModelEntry(model).defaultProductOverride === product;
}

function makeNwpFrameCacheKey(
  model: NwpModelId,
  run: string,
  product: string,
  hour: number,
  level: NwpLevelOption,
  subMode: string,
): string {
  return [
    model,
    run,
    product,
    hour,
    level,
    subMode,
    product === 'ptypeComposite' && subMode === 'default' ? 'ptype-mask-v2' : '',
  ].join('|');
}

function makeBinaryFrameCacheKey(request: BinaryGribRequest): string {
  return [
    'raster-1m',
    request.model,
    request.run,
    request.product,
    request.hour,
    request.variable,
    request.level,
    request.forecast ?? '',
    request.product === 'ptypeComposite' ? 'ptype-mask-v2' : '',
  ].join('|');
}

function makeBinaryFrameSeriesKey(request: BinaryGribRequest): string {
  return [
    request.model,
    request.run,
    request.product,
    request.subMode,
    request.variable,
    request.level,
  ].join('|');
}

function getBinaryRasterStyle(request: BinaryGribRequest): NwpRasterStyle {
  if (request.variable === 'TMP' || request.variable === 'DPT') {
    const contourStyle = getScalarContourStyle('tempDew2m', 'thermal', '°C');
    return {
      minVal: TEMP_COLORTABLE_MIN,
      maxVal: TEMP_COLORTABLE_MAX,
      colorScale: 'thermal',
      productId: 'tempDew2m',
      model: request.model,
      title: request.variable === 'DPT' ? '2m Dewpoint' : '2m Temperature',
      unit: '°C',
      legendStops: [],
      ...(contourStyle
        ? {
            contourStep: contourStyle.interval,
          }
        : {}),
    };
  }
  return {
    minVal: 0,
    maxVal: 100,
    colorScale: 'snow',
    productId: 'slrQpf',
    model: request.model,
    title: 'Total QPF',
    unit: 'mm',
    legendStops: [],
  };
}

const REGION_PRESETS: RegionPreset[] = [
  { id: 'na-conus-canada', group: 'Continental', label: 'North America · CONUS & Canada', lat: 46.5, lng: -95.0, zoom: 4 },
  { id: 'canada-wide', group: 'Continental', label: 'Canada · Coast to Coast', lat: 54.0, lng: -96.0, zoom: 4 },
  { id: 'conus-wide', group: 'Continental', label: 'CONUS · Continental US', lat: 38.8, lng: -96.5, zoom: 4 },
  { id: 'great-lakes', group: 'Continental', label: 'Great Lakes & Midwest', lat: 43.8, lng: -85.5, zoom: 6 },
  { id: 'northeast-atlantic', group: 'Continental', label: 'Northeast US & Atlantic Canada', lat: 44.5, lng: -69.5, zoom: 5 },
  { id: 'gta-wide', group: 'Ontario Corridors', label: 'Southern Ontario · GTA Core', lat: 43.76, lng: -79.48, zoom: 9 },
  { id: 'ontario-all', group: 'Ontario Corridors', label: 'Province-Wide · Ontario 511', lat: 44.35, lng: -79.25, zoom: 7 },
  { id: 'simcoe-snowbelt', group: 'Ontario Corridors', label: 'Barrie · Simcoe Snowbelt (400)', lat: 44.34, lng: -79.68, zoom: 11 },
  { id: 'golden-horseshoe', group: 'Ontario Corridors', label: 'Golden Horseshoe · QEW / Niagara', lat: 43.28, lng: -79.62, zoom: 10 },
  { id: 'kw-401', group: 'Ontario Corridors', label: 'Kitchener-Waterloo · Hwy 401 West', lat: 43.45, lng: -80.38, zoom: 11 },
  { id: 'toronto-metro', group: 'GTA Sectors', label: 'Toronto · Downtown & 401/DVP', lat: 43.69, lng: -79.39, zoom: 12 },
  { id: 'vaughan-york', group: 'GTA Sectors', label: 'Vaughan · York Industrial (400/407)', lat: 43.82, lng: -79.51, zoom: 12 },
  { id: 'peel-mississauga', group: 'GTA Sectors', label: 'Peel · Mississauga & Brampton', lat: 43.65, lng: -79.68, zoom: 12 },
  { id: 'durham-east', group: 'GTA Sectors', label: 'Durham · Pickering to Oshawa', lat: 43.86, lng: -78.98, zoom: 11 },
];

const COLORBAR_STOPS = [
  { label: '0.5', color: '#475569' },
  { label: '1', color: '#64748b' },
  { label: '2', color: '#0ea5e9' },
  { label: '4', color: '#0284c7' },
  { label: '6', color: '#2563eb' },
  { label: '8', color: '#4f46e5' },
  { label: '10', color: '#7c3aed' },
  { label: '15', color: '#9333ea' },
  { label: '20', color: '#c026d3' },
  { label: '25', color: '#db2777' },
  { label: '30', color: '#e11d48' },
  { label: '40', color: '#f97316' },
  { label: '50+', color: '#ffb32c' },
];

const ROAD_INTENSITY_STOPS: Array<{
  level: RoadIntensityLevel;
  label: string;
  color: string;
}> = [
  { level: 0, label: '0 · Good', color: '#16a34a' },
  { level: 1, label: '1 · Minor', color: '#16a34a' },
  { level: 2, label: '2 · Impacted', color: '#facc15' },
  { level: 3, label: '3 · Advisory', color: '#f97316' },
  { level: 4, label: '4 · Hazardous', color: '#dc2626' },
  { level: 5, label: '5 · Dangerous', color: '#9333ea' },
];

const DBZ_COLORBAR_STOPS = [
  { label: 'Trace', color: '#99ccff' },
  { label: '5', color: '#0099ff' },
  { label: '15', color: '#00ff66' },
  { label: '20', color: '#00cc00' },
  { label: '25', color: '#009900' },
  { label: '30', color: '#006600' },
  { label: '35', color: '#ffff33' },
  { label: '40', color: '#ffcc00' },
  { label: '45', color: '#ff9900' },
  { label: '50', color: '#ff6600' },
  { label: '55', color: '#ff0099' },
  { label: '60', color: '#9933cc' },
  { label: '65+', color: '#660099' },
];

const VEL_COLORBAR_STOPS = [
  { label: '-50', color: '#00ffff' },
  { label: '-35', color: '#00e096' },
  { label: '-20', color: '#00c440' },
  { label: '-10', color: '#14942a' },
  { label: '0', color: '#5c626c' },
  { label: '+10', color: '#b82a2a' },
  { label: '+20', color: '#ec2424' },
  { label: '+35', color: '#ff601c' },
  { label: '+50 kt', color: '#ffc4ff' },
];

const CC_COLORBAR_STOPS = [
  { label: '0.60', color: '#385280' },
  { label: '0.75', color: '#3898ec' },
  { label: '0.85', color: '#f5d424' },
  { label: '0.91', color: '#f97316' },
  { label: '0.95', color: '#e11d48' },
  { label: '0.98', color: '#ec4899' },
  { label: '1.00', color: '#f8b4e6' },
  { label: '1.02+', color: '#ffffff' },
];

const ZDR_COLORBAR_STOPS = [
  { label: '-1.5', color: '#6d28d9' },
  { label: '0.0', color: '#3b82f6' },
  { label: '+0.5', color: '#10b981' },
  { label: '+1.2', color: '#a3e635' },
  { label: '+2.0', color: '#facc15' },
  { label: '+3.0', color: '#f97316' },
  { label: '+4.0', color: '#ef4444' },
  { label: '+5.5 dB', color: '#ec4899' },
];

const PTYPE_COLORBAR_STOPS = [
  { label: 'Rain', color: '#00c853' },
  { label: 'Conv Rain', color: '#ffeb3b' },
  { label: 'Dry Snow', color: '#38bdf8' },
  { label: 'Wet Snow', color: '#818cf8' },
  { label: 'Ice / Mix', color: '#ec4899' },
  { label: 'Graupel', color: '#f97316' },
];

const RSNO_COLORBAR_STOPS = [
  { label: '0.2', color: '#bae6fd' },
  { label: '0.5', color: '#7dd3fc' },
  { label: '1.0', color: '#38bdf8' },
  { label: '2.0', color: '#0284c7' },
  { label: '4.0', color: '#6366f1' },
  { label: '6.0', color: '#a855f7' },
  { label: '10+ cm/h', color: '#ec4899' },
];

const RRAI_COLORBAR_STOPS = [
  { label: '0.5', color: '#4ade80' },
  { label: '2', color: '#22c55e' },
  { label: '5', color: '#15803d' },
  { label: '10', color: '#facc15' },
  { label: '25', color: '#f97316' },
  { label: '50', color: '#ef4444' },
  { label: '100+ mm/h', color: '#c026d3' },
];

const AZSHEAR_COLORBAR_STOPS = [
  { label: '-8', color: '#06b6d4' },
  { label: '-4', color: '#3b82f6' },
  { label: '0', color: '#334155' },
  { label: '+4', color: '#f59e0b' },
  { label: '+8', color: '#ef4444' },
  { label: '+12 10⁻³/s', color: '#f43f5e' },
];

const SW_COLORBAR_STOPS = [
  { label: '2', color: '#1e3a8a' },
  { label: '6', color: '#06b6d4' },
  { label: '10', color: '#22c55e' },
  { label: '14', color: '#facc15' },
  { label: '18', color: '#f97316' },
  { label: '24+ kt', color: '#ef4444' },
];

const KDP_COLORBAR_STOPS = [
  { label: '-0.5', color: '#475569' },
  { label: '0.5', color: '#38bdf8' },
  { label: '1.5', color: '#22c55e' },
  { label: '2.5', color: '#facc15' },
  { label: '4.0', color: '#f97316' },
  { label: '6.0+ °/km', color: '#e11d48' },
];

const HCA_COLORBAR_STOPS = [
  { label: 'GC/Bio', color: '#64748b' },
  { label: 'Dry Snow', color: '#38bdf8' },
  { label: 'Wet Snow', color: '#818cf8' },
  { label: 'Ice Cryst', color: '#a5f3fc' },
  { label: 'Graupel', color: '#f59e0b' },
  { label: 'Rain', color: '#22c55e' },
  { label: 'Heavy Rain', color: '#eab308' },
  { label: 'Hail', color: '#ef4444' },
];

const VIL_COLORBAR_STOPS = [
  { label: '2', color: '#38bdf8' },
  { label: '10', color: '#22c55e' },
  { label: '20', color: '#facc15' },
  { label: '35', color: '#f97316' },
  { label: '50', color: '#ef4444' },
  { label: '70+ kg/m²', color: '#d946ef' },
];

const EET_COLORBAR_STOPS = [
  { label: '10', color: '#38bdf8' },
  { label: '20', color: '#22c55e' },
  { label: '30', color: '#facc15' },
  { label: '40', color: '#f97316' },
  { label: '50', color: '#ef4444' },
  { label: '60+ kft', color: '#c084fc' },
];

const OHP_COLORBAR_STOPS = [
  { label: '0.5', color: '#38bdf8' },
  { label: '2.5', color: '#0ea5e9' },
  { label: '5', color: '#22c55e' },
  { label: '10', color: '#facc15' },
  { label: '25', color: '#f97316' },
  { label: '50+ mm', color: '#ef4444' },
];

const RADAR_TILTS: readonly RadarTiltDeg[] = [0.5, 0.9, 1.3, 1.8, 2.4, 3.1, 4.0] as const;

const RADARSCOPE_PRODUCT_GROUPS: Array<{
  title: string;
  items: Array<{ id: RadarScopeProductId; label: string; unit: string; fullName: string; nexradOnly?: boolean }>;
}> = [
  {
    title: 'Reflectivity',
    items: [
      { id: 'BREF', label: 'Base Ref', unit: 'dBZ', fullName: 'Super-Res Base Reflectivity' },
      { id: 'CREF', label: 'Comp Ref', unit: 'dBZ', fullName: 'Composite Reflectivity' },
      { id: 'RSNO', label: 'Snow Rate', unit: 'cm/h', fullName: 'Radar Snowfall Rate' },
      { id: 'RRAI', label: 'Rain Rate', unit: 'mm/h', fullName: 'Radar Rainfall Rate' },
    ],
  },
  {
    title: 'Velocity & Shear',
    items: [
      { id: 'BVEL', label: 'Velocity', unit: 'kt', fullName: 'Base Radial Velocity', nexradOnly: true },
      { id: 'SRV', label: 'SRV', unit: 'kt', fullName: 'Storm-Relative Velocity', nexradOnly: true },
      { id: 'AZSHEAR', label: 'Az Shear', unit: '10⁻³ s⁻¹', fullName: 'Azimuthal Shear', nexradOnly: true },
      { id: 'SW', label: 'Spec Width', unit: 'kt', fullName: 'Spectrum Width', nexradOnly: true },
    ],
  },
  {
    title: 'Dual-Polarization',
    items: [
      { id: 'CC', label: 'CC', unit: 'RhoHV', fullName: 'Correlation Coefficient (CC)', nexradOnly: true },
      { id: 'ZDR', label: 'ZDR', unit: 'dB', fullName: 'Differential Reflectivity (ZDR)', nexradOnly: true },
      { id: 'KDP', label: 'KDP', unit: '°/km', fullName: 'Specific Differential Phase (KDP)', nexradOnly: true },
      { id: 'HCA', label: 'HCA', unit: 'Class', fullName: 'Hydrometeor Classification', nexradOnly: true },
    ],
  },
  {
    title: 'Derived',
    items: [
      { id: 'VIL', label: 'VIL', unit: 'kg/m²', fullName: 'Vertically Integrated Liquid', nexradOnly: true },
      { id: 'EET', label: 'Echo Tops', unit: 'kft', fullName: 'Enhanced Echo Tops', nexradOnly: true },
      { id: 'OHP', label: '1h Precip', unit: 'mm', fullName: '1-Hour Precipitation Accumulation' },
    ],
  },
];

const RADARSCOPE_META_BY_ID: Record<RadarScopeProductId, { label: string; unit: string; fullName: string }> =
  RADARSCOPE_PRODUCT_GROUPS.reduce((acc, grp) => {
    grp.items.forEach((it) => {
      acc[it.id] = { label: it.label, unit: it.unit, fullName: it.fullName };
    });
    return acc;
  }, {} as Record<RadarScopeProductId, { label: string; unit: string; fullName: string }>);

const MOSAIC_PRODUCTS: Array<{ id: RadarMosaicProduct; label: string; title: string; unit: string }> = [
  { id: 'REFLECTIVITY', label: 'Base dBZ', title: 'US MRMS + ECCC GeoMet Base Reflectivity', unit: 'dBZ' },
  { id: 'CREF', label: 'Comp dBZ', title: 'US MRMS + ECCC Composite Reflectivity', unit: 'dBZ' },
  { id: 'RSNO', label: 'Snow Rate', title: 'ECCC GeoMet 1 km Snowfall Rate', unit: 'cm/h' },
  { id: 'RRAI', label: 'Rain Rate', title: 'ECCC GeoMet 1 km Rainfall Rate', unit: 'mm/h' },
  { id: 'PTYPE', label: 'Precip Type', title: 'MRMS + GeoMet Surface Precipitation Type', unit: 'Class' },
  { id: 'EET', label: 'Echo Tops', title: 'NOAA MRMS 18 dBZ Echo Tops', unit: 'kft' },
];

const FALLBACK_RADAR_STATIONS: RadarStationInfo[] = [
  { id: 'CASKR', legacyId: 'WKR', name: 'King City, ON', region: 'GTA / Central ON', network: 'ECCC', band: 'S-Band Dual-Pol · 240 km', lat: 43.9637, lng: -79.5729, elevationM: 363, products: ['CAPPI_SNOW', 'DPQPE_SNOW', 'DPQPE_RAIN', 'CAPPI_RAIN', 'DPQPE_ACCUM24'] },
  { id: 'CASET', legacyId: 'WSO', name: 'Exeter, ON', region: 'Southwestern ON', network: 'ECCC', band: 'S-Band Dual-Pol · 240 km', lat: 43.3724, lng: -81.3807, elevationM: 277, products: ['CAPPI_SNOW', 'DPQPE_SNOW', 'DPQPE_RAIN', 'CAPPI_RAIN', 'DPQPE_ACCUM24'] },
  { id: 'CASBI', legacyId: 'WBI', name: 'Britt, ON', region: 'Georgian Bay', network: 'ECCC', band: 'S-Band Dual-Pol · 240 km', lat: 45.7931, lng: -80.5341, elevationM: 232, products: ['CAPPI_SNOW', 'DPQPE_SNOW', 'DPQPE_RAIN', 'CAPPI_RAIN', 'DPQPE_ACCUM24'] },
  { id: 'CASFT', legacyId: 'XFT', name: 'Franktown, ON', region: 'Eastern ON', network: 'ECCC', band: 'S-Band Dual-Pol · 240 km', lat: 45.0412, lng: -76.1164, elevationM: 158, products: ['CAPPI_SNOW', 'DPQPE_SNOW', 'DPQPE_RAIN', 'CAPPI_RAIN', 'DPQPE_ACCUM24'] },
  { id: 'KBUF', name: 'Buffalo, NY', region: 'Niagara / Lake Erie', network: 'NEXRAD', band: 'WSR-88D · 250m Super-Res L2', lat: 42.9489, lng: -78.7369, elevationM: 211, products: ['NEXRAD_BREF', 'NEXRAD_BVEL', 'NEXRAD_CC', 'NEXRAD_ZDR', 'NEXRAD_BDHC'] },
  { id: 'KDTX', name: 'Detroit / Pontiac, MI', region: 'Windsor / SW ON Border', network: 'NEXRAD', band: 'WSR-88D · 250m Super-Res L2', lat: 42.6997, lng: -83.4717, elevationM: 327, products: ['NEXRAD_BREF', 'NEXRAD_BVEL', 'NEXRAD_CC', 'NEXRAD_ZDR', 'NEXRAD_BDHC'] },
  { id: 'KCLE', name: 'Cleveland, OH', region: 'Lake Erie South Shore', network: 'NEXRAD', band: 'WSR-88D · 250m Super-Res L2', lat: 41.4131, lng: -81.8597, elevationM: 233, products: ['NEXRAD_BREF', 'NEXRAD_BVEL', 'NEXRAD_CC', 'NEXRAD_ZDR', 'NEXRAD_BDHC'] },
  { id: 'KTYX', name: 'Montague, NY', region: 'E. Lake Ontario', network: 'NEXRAD', band: 'WSR-88D · 250m Super-Res L2', lat: 43.7556, lng: -75.68, elevationM: 562, products: ['NEXRAD_BREF', 'NEXRAD_BVEL', 'NEXRAD_CC', 'NEXRAD_ZDR', 'NEXRAD_BDHC'] },
  { id: 'KAPX', name: 'Gaylord, MI', region: 'Lake Huron', network: 'NEXRAD', band: 'WSR-88D · 250m Super-Res L2', lat: 44.9072, lng: -84.7197, elevationM: 446, products: ['NEXRAD_BREF', 'NEXRAD_BVEL', 'NEXRAD_CC', 'NEXRAD_ZDR', 'NEXRAD_BDHC'] },
  { id: 'KMQT', name: 'Marquette, MI', region: 'Lake Superior', network: 'NEXRAD', band: 'WSR-88D · 250m Super-Res L2', lat: 46.5311, lng: -87.5483, elevationM: 430, products: ['NEXRAD_BREF', 'NEXRAD_BVEL', 'NEXRAD_CC', 'NEXRAD_ZDR', 'NEXRAD_BDHC'] },
];

type BasemapStyle =
  | 'dark-terrain'
  | 'esri-dark'
  | 'esri-satellite'
  | 'esri-streets'
  | 'esri-topo'
  | 'esri-light'
  | 'osm'
  | 'vector';

type RightTab = 'regions' | 'sites' | 'cameras' | 'probe';

export const OperationsMapView: React.FC<OperationsMapViewProps> = ({
  sites,
  isAdmin,
  onOpenMeteogram,
  onSaveSite,
  onDeleteSite,
}) => {
  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<{
    sitesGroup: L.LayerGroup;
    overlayGroup: L.LayerGroup;
    nwpVectorGroup: L.LayerGroup;
    nwpShadeOverlay: L.ImageOverlay | null;
    nwpShaderLayer: WebGlNwpGridLayer | null;
    staticFrameLayer: StaticFrameBitmapLayer | null;
    nwpWmsLayer: L.Layer | null;
    nwpWmsKey: string;
    mesonetGroup: L.LayerGroup;
    roadSegmentsGroup: L.LayerGroup;
    roadCanvas: L.Canvas;
    radarStationsGroup: L.LayerGroup;
    camerasGroup: L.LayerGroup;
    vectorBaseGroup: L.LayerGroup;
    mrmsRadarWms: L.TileLayer.WMS | null;
    mrmsRadarKey: string;
    geometRadarWms: L.TileLayer.WMS | null;
    geometRadarKey: string;
    geometCoverageWms: L.TileLayer.WMS | null;
    polarRadarLayer: WebGlPolarRadarLayer | null;
    ecccStationOverlay: L.ImageOverlay | null;
    nexradStationWms: L.TileLayer.WMS | null;
    nexradWmsKey: string;
    activeBaseLayer: L.TileLayer | null;
    activeHillshadeLayer: L.TileLayer | null;
    activeRefLayer: L.TileLayer | null;
    activeTransportLayer: L.TileLayer | null;
    referenceBoundaryGroup: L.GeoJSON;
    cityLabelsGroup: L.LayerGroup;
  } | null>(null);

  const [leftRailOpen, setLeftRailOpen] = useState(true);
  const [rightRailOpen, setRightRailOpen] = useState(true);
  const [paramFilterTab, setParamFilterTab] = useState<'all' | 'spc' | 'active' | 'favorites' | 'bundles'>('all');
  const [activeSpcTab, setActiveSpcTab] = useState<SpcMesoTabId>('surface');
  const [favoriteKeys, setFavoriteKeys] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('fot_map_favorites_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage access errors
    }
    return ['fgen850700Tadv', 'qvecDpva', 'tempDew2m', 'snow1h', 'upperAirAnalysis'];
  });
  const [savedBundles, setSavedBundles] = useState<SavedOverlayBundle[]>(() => {
    try {
      const raw = window.localStorage.getItem('fot_map_bundles_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // Ignore storage access errors
    }
    return DEFAULT_SAVED_BUNDLES;
  });
  const [activeBundleId, setActiveBundleId] = useState<string | null>(null);
  const [isSavingBundle, setIsSavingBundle] = useState(false);
  const [bundleDraftName, setBundleDraftName] = useState('');
  const [floatingLevelHudOpen, setFloatingLevelHudOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightTab>('regions');
  const [activeRegionId, setActiveRegionId] = useState<string>('gta-wide');
  const [regionGroupsOpen, setRegionGroupsOpen] = useState<{
    continental: boolean;
    corridors: boolean;
    gta: boolean;
  }>({
    continental: true,
    corridors: true,
    gta: true,
  });

  const [basemapStyle, setBasemapStyle] = useState<BasemapStyle>('dark-terrain');
  const [searchQuery, setSearchQuery] = useState('');
  const [paramSearch, setParamSearch] = useState('');
  const [threatFilter, setThreatFilter] = useState<'ALL' | ThreatLevel>('ALL');
  const [showSitePins, setShowSitePins] = useState(true);
  const [mapViewportTick, setMapViewportTick] = useState(0);
  const [mapCities, setMapCities] = useState<OperationsMapCity[]>([]);
  const [isExportingMapImage, setIsExportingMapImage] = useState(false);
  const [mapExportNotice, setMapExportNotice] = useState('');

  const [selectedSite, setSelectedSite] = useState<ClientSite | null>(sites[0] || null);
  const [timelineStep, setTimelineStep] = useState(0); // -12..-1 = -120m..-10m Obs Radar, 0 = Live/+0h, +1..+maxHour = Model Fcst
  const [isPlaying, setIsPlaying] = useState(false);

  const [expandedGroups, setExpandedGroups] = useState<Record<GroupId, boolean>>({
    radar: true,
    surface: true,
    winter: true,
    upperAir: false,
    dynamics: false,
    convective: false,
    realtime: true,
    roads: true,
  });

  const [nwpModel, setNwpModel] = useState<NwpModelId>('hrdps');
  const [modelRunMetaMap, setModelRunMetaMap] = useState<Record<string, ModelRunMeta>>({});
  const [activeNwpProduct, setActiveNwpProduct] = useState<string | null>(() => {
    const modelId: NwpModelId = 'hrdps';
    const configuredProduct = getModelEntry(modelId).defaultProductOverride;
    const product = configuredProduct && isModelProductAvailable(modelId, configuredProduct)
      ? configuredProduct
      : 'tempDew2m';
    return isModelProductAvailable(modelId, product) ? product : null;
  });
  const [nwpLevelOverrides, setNwpLevelOverrides] = useState<Record<string, NwpLevelOption>>({});
  const [nwpSubModeOverrides, setNwpSubModeOverrides] = useState<Record<string, string>>({});
  const [nwpGrid, setNwpGrid] = useState<NwpGridResponse | null>(null);
  const [binaryGribRaster, setBinaryGribRaster] = useState<{
    key: string;
    seriesKey: string;
    raster: NwpRasterGrid;
  } | null>(null);
  const [nwpLoading, setNwpLoading] = useState(false);
  const [nwpPreloadProgress, setNwpPreloadProgress] = useState<{
    ready: number;
    total: number;
    failed: number;
  } | null>(null);
  const [preloadActiveReadyIdentity, setPreloadActiveReadyIdentity] = useState('');
  const [nwpStatus, setNwpStatus] = useState<FeedStatus>('Live');
  const [nwpError, setNwpError] = useState('');
  const [nwpUnavailableInfo, setNwpUnavailableInfo] = useState<{
    reason: string;
    classification?: string;
  } | null>(null);
  const [modelSwitchNotice, setModelSwitchNotice] = useState<string | null>(null);
  const [hrdpsAuditOpen, setHrdpsAuditOpen] = useState(false);
  const [nwpOpacity, setNwpOpacity] = useState(0.82);
  const nwpGridCacheRef = useRef<Map<string, NwpGridResponse>>(new Map());
  const binaryGribCacheRef = useRef<Map<string, NwpRasterGrid>>(new Map());
  const binaryGribCacheBytesRef = useRef(0);
  const binaryFrameFetchesRef = useRef<Map<string, SharedInFlightTask<ArrayBuffer>>>(new Map());
  const binaryFrameRasterTasksRef = useRef<Map<string, SharedInFlightTask<NwpRasterGrid>>>(new Map());
  const nwpGridFrameTasksRef = useRef<Map<string, SharedInFlightTask<NwpGridResponse>>>(new Map());
  const staticRegionFrameTasksRef = useRef<Map<string, SharedInFlightTask<StaticRegionFrameResult>>>(new Map());
  const staticBitmapCacheRef = useRef<Map<string, StaticFrameBitmap>>(new Map());
  const regionBoundsCacheRef = useRef<Map<string, StaticFrameBounds>>(new Map());
  const regionMetaCacheRef = useRef<
    Map<string, { title: string; unit: string; legendStops: NwpGridResponse['legendStops'] }>
  >(new Map());
  const [regionMeta, setRegionMeta] = useState<{
    title: string;
    unit: string;
    legendStops: NwpGridResponse['legendStops'];
  } | null>(null);
  const [regionFallbackKey, setRegionFallbackKey] = useState<string | null>(null);
  const activeStaticUrlRef = useRef<string | null>(null);
  const [staticBitmapTick, setStaticBitmapTick] = useState(0);
  const nwpLoadingRef = useRef(false);
  nwpLoadingRef.current = nwpLoading;
  const nwpRasterCacheRef = useRef<WeakMap<NwpGridResponse, NwpRasterGrid>>(new WeakMap());
  const nwpCanvasCacheRef = useRef<
    WeakMap<NwpGridResponse, { key: string; dataUrl: string; bounds: [[number, number], [number, number]] }>
  >(new WeakMap());
  const nwpVectorRenderRef = useRef<{
    grid: NwpGridResponse | null;
    product: string | null;
    model: string | null;
  }>({ grid: null, product: null, model: null });

  const activeModelEntry = useMemo(() => getModelEntry(nwpModel), [nwpModel]);
  const activeModelRunIso = useMemo(
    () =>
      modelRunMetaMap[nwpModel]?.gribRunIso ||
      modelRunMetaMap[nwpModel]?.modelRunIso ||
      computeCycleInfo(activeModelEntry).modelRunIso,
    [nwpModel, activeModelEntry, modelRunMetaMap]
  );
  const timelineSlots = useMemo(() => {
    const obsSlots = Array.from({ length: 12 }, (_, idx) => -12 + idx); // -12..-1
    const fcstSlots = [0];
    const forecast = MODEL_CAPABILITIES[nwpModel].forecast;
    if (forecast.maxHour > forecast.minHour) {
      for (let h = forecast.minHour + forecast.stepHours; h <= forecast.maxHour; h += forecast.stepHours) {
        if (isForecastHourSupported(nwpModel, h)) fcstSlots.push(h);
      }
    }
    return [...obsSlots, ...fcstSlots];
  }, [nwpModel]);

  const activeSlotIndex = useMemo(() => {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < timelineSlots.length; i++) {
      const diff = Math.abs(timelineSlots[i] - timelineStep);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }, [timelineSlots, timelineStep]);

  const snappedTimelineStep = timelineSlots[activeSlotIndex] ?? 0;
  const forecastHour = Math.max(0, snappedTimelineStep);

  useEffect(() => {
    const modelMeta = modelRunMetaMap[nwpModel];
    if (!modelMeta) return;
    const runKey = `${nwpModel}|${activeModelRunIso}`;
    if (autoAlignedTimelineRunRef.current === runKey) return;
    autoAlignedTimelineRunRef.current = runKey;
    if (timelineStep !== 0) return;
    const runTime = Date.parse(activeModelRunIso);
    if (!Number.isFinite(runTime)) return;
    const elapsedHours = Math.max(0, (Date.now() - runTime) / 3_600_000);
    const stepHours = MODEL_CAPABILITIES[nwpModel].forecast.stepHours;
    const targetHour = Math.floor(elapsedHours / stepHours) * stepHours;
    const availableHours = timelineSlots.filter((hour) => hour >= 0 && hour <= targetHour);
    setTimelineStep(availableHours[availableHours.length - 1] ?? 0);
  }, [nwpModel, activeModelRunIso, modelRunMetaMap, timelineSlots, timelineStep]);

  useEffect(() => {
    if (snappedTimelineStep !== timelineStep) {
      setTimelineStep(snappedTimelineStep);
    }
  }, [snappedTimelineStep, timelineStep]);

  const nwpModelRef = useRef<NwpModelId>(nwpModel);
  const forecastHourRef = useRef<number>(forecastHour);
  const internalRoadFrameKeyRef = useRef('');
  const internalRoadClientCacheRef = useRef<Map<string, { roads: RoadConditionSegment[]; limited: boolean }>>(
    new Map()
  );
  const autoAlignedTimelineRunRef = useRef('');
  nwpModelRef.current = nwpModel;
  forecastHourRef.current = forecastHour;

  const [activeOverlays, setActiveOverlays] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    OVERLAY_CATALOG.forEach((item) => {
      init[item.key] = item.isNwpGrid
        ? item.key === activeNwpProduct
        : ['stationRadar', 'roadConditions', 'closuresIncidents'].includes(item.key);
    });
    return init;
  });

  const [baseTileStatus, setBaseTileStatus] = useState<FeedStatus>('Live');
  const [geometStatus, setGeometStatus] = useState<FeedStatus>('Live');
  const [ecccAlertsStatus, setEcccAlertsStatus] = useState<FeedStatus>('Live');
  const [ontario511Status, setOntario511Status] = useState<FeedStatus>('Fallback/Cached');
  const [openMeteoStatus, setOpenMeteoStatus] = useState<FeedStatus>('Live');
  const [surfaceStatus, setSurfaceStatus] = useState<FeedStatus>('Live');
  const [plowStatus, setPlowStatus] = useState<FeedStatus>('Fallback/Cached');
  const [outageStatus, setOutageStatus] = useState<FeedStatus>('Fallback/Cached');

  const [ecccAlerts, setEcccAlerts] = useState<EcccWeatherAlert[]>([]);
  const [surfaceStations, setSurfaceStations] = useState<MesonetStationObs[]>([]);
  const [mesonetFields, setMesonetFields] = useState<MesonetPlotFields>({
    temp: true,
    dewPoint: true,
    windBarb: true,
    mslp: false,
    wx: true,
  });
  const [mesonetNetworkFilter, setMesonetNetworkFilter] = useState<'ALL' | MesonetNetwork>('ALL');
  const [mesonetDensity, setMesonetDensity] = useState<number>(60);
  const [mesonetAutoDeclutter, setMesonetAutoDeclutter] = useState<boolean>(true);
  const [mesonetVisibleCount, setMesonetVisibleCount] = useState<number>(0);
  const [selectedMesonetStation, setSelectedMesonetStation] = useState<MesonetStationObs | null>(null);

  const [plowVehicles, setPlowVehicles] = useState<PlowVehicle[]>([]);
  const [outageClusters, setOutageClusters] = useState<PowerOutageCluster[]>([]);

  const [cameras, setCameras] = useState<HighwayCamera[]>([]);
  const [roadSegments, setRoadSegments] = useState<RoadConditionSegment[]>([]);
  const [internalRoadSegments, setInternalRoadSegments] = useState<RoadConditionSegment[]>([]);
  const [roadConditionsStatus, setRoadConditionsStatus] = useState<FeedStatus>('Fallback/Cached');
  const [internalRoadError, setInternalRoadError] = useState('');
  const [internalRoadLoading, setInternalRoadLoading] = useState(false);
  const [internalRoadLimited, setInternalRoadLimited] = useState(false);
  const [liveRoadRefreshTick, setLiveRoadRefreshTick] = useState(0);
  const [roadDensity, setRoadDensity] = useState(60);
  useEffect(() => {
    if (
      timelineStep !== 0 ||
      (!activeOverlays.roadConditions && !activeOverlays.roadClosureProbability)
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setLiveRoadRefreshTick((tick) => tick + 1);
    }, 6 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [
    timelineStep,
    activeOverlays.roadConditions,
    activeOverlays.roadClosureProbability,
  ]);
  const visibleModelRoadCount = useMemo(
    () => internalRoadSegments.filter((segment) => isModelRoadVisibleAtDensity(segment, roadDensity)).length,
    [internalRoadSegments, roadDensity]
  );
  const [incidents, setIncidents] = useState<RoadIncident[]>([]);
  const [incidentsSource, setIncidentsSource] = useState<FeedStatus>('Unavailable');
  const [activeCamera, setActiveCamera] = useState<HighwayCamera | null>(null);
  const [cameraFilter, setCameraFilter] = useState('');
  const [radarViewMode, setRadarViewMode] = useState<RadarViewMode>('single');
  const [mosaicProduct, setMosaicProduct] = useState<RadarMosaicProduct>('REFLECTIVITY');
  const [showGeometCoverage, setShowGeometCoverage] = useState<boolean>(false);
  const [singleRadarProduct, setSingleRadarProduct] = useState<RadarScopeProductId>('BREF');
  const [radarTiltDeg, setRadarTiltDeg] = useState<RadarTiltDeg>(0.5);
  const [decoderUrlOverride, setDecoderUrlOverride] = useState<string>(() => {
    try {
      return window.localStorage.getItem('fot_radar_decoder_url') || '';
    } catch {
      return '';
    }
  });
  const [decoderUrlDraft, setDecoderUrlDraft] = useState<string>(() => {
    try {
      return window.localStorage.getItem('fot_radar_decoder_url') || '';
    } catch {
      return '';
    }
  });
  const [decoderConfigOpen, setDecoderConfigOpen] = useState<boolean>(false);
  const [decoderStatusInfo, setDecoderStatusInfo] = useState<{
    status: RadarDecoderBadge;
    urlSummary: string;
    reachable: boolean;
  }>({
    status: 'Decoder Offline — Using 1km WMS/MRMS',
    urlSummary: 'Checking decoder…',
    reachable: false,
  });
  const [activePolarSweep, setActivePolarSweep] = useState<PolarSweepPayload | null>(null);
  const [polarSweepLoading, setPolarSweepLoading] = useState<boolean>(false);
  const polarPayloadCacheRef = useRef<Map<string, PolarSweepPayload>>(new Map());
  const polarDecodedCacheRef = useRef<Map<string, DecodedSweepClient>>(new Map());
  const activeDecodedSweepRef = useRef<DecodedSweepClient | null>(null);

  const [cursorInspect, setCursorInspect] = useState<RadarCursorInspection | null>(null);
  const [inspectPinMode, setInspectPinMode] = useState<boolean>(false);
  const inspectPinModeRef = useRef<boolean>(false);
  const inspectPinnedRef = useRef<boolean>(false);

  const [activeRadarStationId, setActiveRadarStationId] = useState<string>('CASKR');
  const [stationDirectory, setStationDirectory] = useState<RadarStationInfo[]>([]);
  const [stationProductsCatalog, setStationProductsCatalog] = useState<RadarProductMeta[]>([]);
  const [stationProduct, setStationProduct] = useState<RadarProductKey>('CAPPI_SNOW');
  const [stationScans, setStationScans] = useState<RadarScanFrame[]>([]);
  const [stationScanLoading, setStationScanLoading] = useState<boolean>(false);
  const [stationRadarOpacity, setStationRadarOpacity] = useState<number>(0.88);
  const [showStationRangeRing, setShowStationRangeRing] = useState<boolean>(true);
  const [radarTimeline, setRadarTimeline] = useState<RadarTimelineInfo | null>(null);
  const [radarPreloadProgress, setRadarPreloadProgress] = useState<{ ready: number; total: number } | null>(null);
  const [stationStatusMap, setStationStatusMap] = useState<
    Record<string, { status: FeedStatus; latestIso?: string | null; volumeKey?: string | null; decoderStatus?: RadarDecoderBadge }>
  >({});
  const stationScansCacheRef = useRef<Record<string, RadarScanFrame[]>>({});
  const radarTilePreloadGenRef = useRef(0);
  const [legendFocus, setLegendFocus] = useState<'auto' | 'nwp' | 'dbz' | 'roads'>('auto');

  const [pointProbe, setPointProbe] = useState<{
    lat: number;
    lng: number;
    modelRun: string;
    source: string;
    hourly: HourlyPoint[];
  } | null>(null);
  const [probeLoading, setProbeLoading] = useState(false);
  const [hodographData, setHodographData] = useState<HodographPayload | null>(null);
  const [hodographLoading, setHodographLoading] = useState(false);

  // Admin management state
  const [manageOpen, setManageOpen] = useState(false);
  const [editingSite, setEditingSite] = useState<ClientSite | null>(null);
  const [isPickingLocation, setIsPickingLocation] = useState(false);
  const [pickedCoords, setPickedCoords] = useState<{ lat: number; lng: number } | null>(null);
  const isPickingRef = useRef(false);

  useEffect(() => {
    isPickingRef.current = isPickingLocation;
  }, [isPickingLocation]);

  useEffect(() => {
    inspectPinModeRef.current = inspectPinMode;
  }, [inspectPinMode]);

  const filteredSites = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sites.filter((s) => {
      if (threatFilter !== 'ALL' && s.threatLevel !== threatFilter) return false;
      if (!q) return true;
      return (
        s.siteName.toLowerCase().includes(q) ||
        s.clientName.toLowerCase().includes(q) ||
        s.municipality.toLowerCase().includes(q) ||
        s.postalCode.toLowerCase().includes(q)
      );
    });
  }, [sites, searchQuery, threatFilter]);

  const loadFeeds = async (forceRefresh = false) => {
    try {
      const decQ = decoderUrlOverride ? `&decoderUrl=${encodeURIComponent(decoderUrlOverride)}` : '';
      const [geoResp, o511Resp, radarFramesResp, alertsResp, surfaceResp, plowsResp, outagesResp] =
        await Promise.all([
          fetch('/api/feeds/geomet-status'),
          fetch(`/api/feeds/ontario511${forceRefresh ? '?refresh=1' : ''}`),
          fetch(`/api/radar/frames${decQ ? `?${decQ.slice(1)}` : ''}`),
          fetch(`/api/feeds/eccc-alerts${forceRefresh ? '?refresh=1' : ''}`),
          fetch(`/api/feeds/surface-obs${forceRefresh ? '?refresh=1' : ''}`),
          fetch('/api/feeds/plows'),
          fetch('/api/feeds/outages'),
        ]);
      if (geoResp.ok) {
        const g = (await geoResp.json()) as { status: FeedStatus };
        setGeometStatus(g.status);
      }
      if (o511Resp.ok) {
        const o = (await o511Resp.json()) as {
          source: FeedStatus;
          roadConditionsSource?: FeedStatus;
          cameras: HighwayCamera[];
          roadConditions: RoadConditionSegment[];
          incidents?: RoadIncident[];
          incidentsSource?: FeedStatus;
        };
        setOntario511Status(o.source);
        setRoadConditionsStatus(o.roadConditionsSource || o.source);
        setCameras(Array.isArray(o.cameras) ? o.cameras : []);
        setRoadSegments(Array.isArray(o.roadConditions) ? o.roadConditions : []);
        setIncidents(Array.isArray(o.incidents) ? o.incidents : []);
        setIncidentsSource(o.incidentsSource || 'Unavailable');
      }
      if (radarFramesResp.ok) {
        const rf = (await radarFramesResp.json()) as {
          timeline?: RadarTimelineInfo;
        };
        if (rf.timeline) setRadarTimeline(rf.timeline);
      }
      if (alertsResp.ok) {
        const al = (await alertsResp.json()) as {
          source: FeedStatus;
          alerts?: EcccWeatherAlert[];
        };
        setEcccAlertsStatus(al.source || 'Live');
        setEcccAlerts(Array.isArray(al.alerts) ? al.alerts : []);
      }
      if (surfaceResp.ok) {
        const sf = (await surfaceResp.json()) as {
          source: FeedStatus;
          stations?: MesonetStationObs[];
        };
        setSurfaceStatus(sf.source || 'Live');
        setSurfaceStations(Array.isArray(sf.stations) ? sf.stations : []);
      }
      if (plowsResp.ok) {
        const pl = (await plowsResp.json()) as {
          source: FeedStatus;
          vehicles?: PlowVehicle[];
        };
        setPlowStatus(pl.source || 'Fallback/Cached');
        setPlowVehicles(Array.isArray(pl.vehicles) ? pl.vehicles : []);
      }
      if (outagesResp.ok) {
        const out = (await outagesResp.json()) as {
          source: FeedStatus;
          clusters?: PowerOutageCluster[];
        };
        setOutageStatus(out.source || 'Fallback/Cached');
        setOutageClusters(Array.isArray(out.clusters) ? out.clusters : []);
      }
    } catch {
      setGeometStatus('Fallback/Cached');
      setOntario511Status('Fallback/Cached');
      setEcccAlertsStatus('Unavailable');
      setSurfaceStatus('Unavailable');
    }
  };

  useEffect(() => {
    if (
      timelineStep !== 0 ||
      (!activeOverlays.roadConditions && !activeOverlays.roadClosureProbability)
    ) {
      return;
    }
    const timer = window.setInterval(() => loadFeeds(true), 6 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [
    timelineStep,
    activeOverlays.roadConditions,
    activeOverlays.roadClosureProbability,
    decoderUrlOverride,
  ]);

  useEffect(() => {
    loadFeeds();
    fetch('/api/radar/stations')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { stations?: RadarStationInfo[]; products?: RadarProductMeta[] } | null) => {
        if (!data) return;
        if (Array.isArray(data.stations)) setStationDirectory(data.stations);
        if (Array.isArray(data.products)) setStationProductsCatalog(data.products);
      })
      .catch(() => {});
    const refreshModelRunMeta = () => {
      fetch('/api/nwp/models', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { models?: ModelRunMeta[] } | null) => {
          if (!data || !Array.isArray(data.models)) return;
          const map: Record<string, ModelRunMeta> = {};
          data.models.forEach((m) => {
            map[m.id] = m;
          });
          setModelRunMetaMap(map);
        })
        .catch(() => {});
    };
    refreshModelRunMeta();
    const modelRunRefreshTimer = window.setInterval(refreshModelRunMeta, 60_000);
    window.addEventListener('focus', refreshModelRunMeta);
    return () => {
      window.clearInterval(modelRunRefreshTimer);
      window.removeEventListener('focus', refreshModelRunMeta);
    };
  }, []);

  const effectiveStations = useMemo(
    () => (stationDirectory.length > 0 ? stationDirectory : FALLBACK_RADAR_STATIONS),
    [stationDirectory]
  );

  const resolvedStationId = activeRadarStationId;

  const activeStationMeta = useMemo(
    () => effectiveStations.find((s) => s.id === resolvedStationId) || effectiveStations[0] || null,
    [effectiveStations, resolvedStationId]
  );

  const effectiveStationProduct: RadarProductKey = useMemo(() => {
    if (!activeStationMeta) return stationProduct;
    if (singleRadarProduct === 'RSNO' && activeStationMeta.products.includes('DPQPE_SNOW')) return 'DPQPE_SNOW';
    if (singleRadarProduct === 'RRAI' && activeStationMeta.products.includes('DPQPE_RAIN')) return 'DPQPE_RAIN';
    if (singleRadarProduct === 'OHP' && activeStationMeta.products.includes('DPQPE_ACCUM24')) return 'DPQPE_ACCUM24';
    if ((singleRadarProduct === 'BREF' || singleRadarProduct === 'CREF') && activeStationMeta.products.includes('CAPPI_SNOW')) {
      return activeStationMeta.products.includes(stationProduct) ? stationProduct : 'CAPPI_SNOW';
    }
    return activeStationMeta.products.includes(stationProduct)
      ? stationProduct
      : activeStationMeta.products[0];
  }, [activeStationMeta, stationProduct, singleRadarProduct]);

  useEffect(() => {
    if (!activeStationMeta) return;
    if (!activeStationMeta.products.includes(stationProduct)) {
      setStationProduct(activeStationMeta.products[0]);
    }
  }, [activeStationMeta, stationProduct]);

  // Check Decoder Status for active station + decoderUrlOverride
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ station: resolvedStationId });
    if (decoderUrlOverride) params.set('decoderUrl', decoderUrlOverride);
    fetch(`/api/radar/decoder-status?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { status?: RadarDecoderBadge; urlSummary?: string; reachable?: boolean } | null) => {
        if (cancelled || !data) return;
        setDecoderStatusInfo({
          status: data.status || 'Decoder Offline — Using 1km WMS/MRMS',
          urlSummary: data.urlSummary || '',
          reachable: Boolean(data.reachable),
        });
      })
      .catch(() => {
        if (!cancelled) {
          setDecoderStatusInfo({
            status: 'Decoder Offline — Using 1km WMS/MRMS',
            urlSummary: 'Status check failed',
            reachable: false,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [resolvedStationId, decoderUrlOverride]);

  // Unified timeline timestamp matching for radar (past -120m..0m obs + 0m live)
  const matchedRadarTimeline = useMemo(() => {
    const anchorMs =
      radarTimeline?.anchorIso && !Number.isNaN(Date.parse(radarTimeline.anchorIso))
        ? Date.parse(radarTimeline.anchorIso)
        : Date.now();
    const targetMs = timelineStep <= 0 ? anchorMs + timelineStep * 10 * 60_000 : anchorMs;

    const pickClosestIso = (list: string[] | undefined): string => {
      if (!list || list.length === 0) return '';
      if (timelineStep > 0) return list[list.length - 1];
      let best = list[list.length - 1];
      let bestDiff = Infinity;
      for (const iso of list) {
        const ms = Date.parse(iso);
        if (Number.isNaN(ms)) continue;
        const diff = Math.abs(ms - targetMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = iso;
        }
      }
      return best;
    };

    return {
      targetMs,
      anchorMs,
      geometTime: pickClosestIso(radarTimeline?.geometTimes),
      mrmsTime: pickClosestIso(radarTimeline?.mrmsTimes),
      mrmsPtypeTime: pickClosestIso(radarTimeline?.mrmsPtypeTimes),
    };
  }, [radarTimeline, timelineStep]);

  // Fetch site-specific scan list whenever Single-Site Radar is active
  const needStationScans = Boolean(activeOverlays.stationRadar);
  useEffect(() => {
    if (!needStationScans) {
      if (!activeOverlays.liveRadar) setRadarPreloadProgress(null);
      return;
    }
    const cacheKey = `${resolvedStationId}:${effectiveStationProduct}`;
    const cached = stationScansCacheRef.current[cacheKey];
    if (cached && cached.length > 0) {
      setStationScans(cached);
      setStationScanLoading(false);
    } else {
      setStationScanLoading(true);
    }

    let cancelled = false;
    fetch(
      `/api/radar/station-scans?station=${encodeURIComponent(resolvedStationId)}&product=${encodeURIComponent(
        effectiveStationProduct
      )}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { scans?: RadarScanFrame[]; source?: FeedStatus } | null) => {
        if (cancelled || !data) return;
        const list = Array.isArray(data.scans) ? data.scans : [];
        stationScansCacheRef.current[cacheKey] = list;
        setStationScans(list);
        if (data.source) {
          const latestIso = list[list.length - 1]?.iso || null;
          setStationStatusMap((prev) => ({
            ...prev,
            [resolvedStationId]: { status: data.source!, latestIso },
          }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setStationScanLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [needStationScans, activeOverlays.liveRadar, resolvedStationId, effectiveStationProduct]);

  // Match active station scan directly to the unified top timeline scrubber
  const activeStationScan = useMemo(() => {
    if (stationScans.length === 0) return null;
    if (timelineStep > 0) return stationScans[stationScans.length - 1];
    let best = stationScans[stationScans.length - 1];
    let bestDiff = Infinity;
    for (const scan of stationScans) {
      const ms = Date.parse(scan.iso);
      if (Number.isNaN(ms)) continue;
      const diff = Math.abs(ms - matchedRadarTimeline.targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = scan;
      }
    }
    return best;
  }, [stationScans, matchedRadarTimeline.targetMs, timelineStep]);

  // Fetch & Render 250 m WebGL Polar Sweep for Single-Site Radar (with honest 1km WMS/MRMS fallback)
  useEffect(() => {
    if (!needStationScans) {
      setActivePolarSweep(null);
      activeDecodedSweepRef.current = null;
      layersRef.current?.polarRadarLayer?.setSweep(null);
      return;
    }

    const scanIso = activeStationScan?.iso || '';
    const volKey = activeStationScan?.volumeKey || '';
    const cacheKey = `${resolvedStationId}|${singleRadarProduct}|${radarTiltDeg}|${volKey || scanIso || 'latest'}|${decoderUrlOverride}`;

    const cachedPayload = polarPayloadCacheRef.current.get(cacheKey);
    if (cachedPayload) {
      polarPayloadCacheRef.current.delete(cacheKey);
      polarPayloadCacheRef.current.set(cacheKey, cachedPayload);
      setActivePolarSweep(cachedPayload);
      setPolarSweepLoading(false);
      if (cachedPayload.available) {
        let decoded = polarDecodedCacheRef.current.get(cacheKey);
        if (!decoded) {
          const d = decodePolarSweepBuffers(cachedPayload);
          if (d) {
            polarDecodedCacheRef.current.set(cacheKey, d);
            decoded = d;
          }
        } else {
          polarDecodedCacheRef.current.delete(cacheKey);
          polarDecodedCacheRef.current.set(cacheKey, decoded);
        }
        activeDecodedSweepRef.current = decoded || null;
        layersRef.current?.polarRadarLayer?.setSweep(decoded || null);
      } else {
        activeDecodedSweepRef.current = null;
        layersRef.current?.polarRadarLayer?.setSweep(null);
      }
      return;
    }

    const controller = new AbortController();
    setPolarSweepLoading(true);
    const params = new URLSearchParams({
      station: resolvedStationId,
      product: singleRadarProduct,
      tilt: String(radarTiltDeg),
      format: 'bin',
    });
    if (scanIso) params.set('time', scanIso);
    if (volKey) params.set('volumeKey', volKey);
    if (decoderUrlOverride) params.set('decoderUrl', decoderUrlOverride);

    const rememberPolarSweep = (payload: PolarSweepPayload, decoded: DecodedSweepClient | null) => {
      if (polarPayloadCacheRef.current.size >= 96 && !polarPayloadCacheRef.current.has(cacheKey)) {
        const oldest = polarPayloadCacheRef.current.keys().next().value;
        if (oldest) {
          polarPayloadCacheRef.current.delete(oldest);
          polarDecodedCacheRef.current.delete(oldest);
        }
      }
      polarPayloadCacheRef.current.delete(cacheKey);
      polarPayloadCacheRef.current.set(cacheKey, payload);
      if (decoded) {
        polarDecodedCacheRef.current.delete(cacheKey);
        polarDecodedCacheRef.current.set(cacheKey, decoded);
      }
      setActivePolarSweep(payload);
      activeDecodedSweepRef.current = decoded;
      layersRef.current?.polarRadarLayer?.setSweep(decoded);
    };

    (async () => {
      try {
        const idbBuf = await browserFrameCache.get(`polar:${cacheKey}`, POLAR_IDB_TTL_MS);
        if (controller.signal.aborted) return;
        if (idbBuf) {
          const { payload, decoded } = decodePolarSweepBinaryClient(idbBuf);
          rememberPolarSweep(payload, decoded);
          return;
        }

        const resp = await fetchWithPriority(
          `/api/radar/polar-sweep?${params.toString()}`,
          { signal: controller.signal },
          'high'
        );
        if (controller.signal.aborted || !resp.ok) return;
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('application/vnd.fot.polar-sweep')) {
          const buf = await resp.arrayBuffer();
          if (controller.signal.aborted) return;
          const { payload, decoded } = decodePolarSweepBinaryClient(buf);
          rememberPolarSweep(payload, decoded);
          browserFrameCache.setBackground(`polar:${cacheKey}`, buf);
        } else {
          const payload = (await resp.json()) as PolarSweepPayload | null;
          if (controller.signal.aborted || !payload) return;
          const decoded = payload.available ? decodePolarSweepBuffers(payload) : null;
          rememberPolarSweep(payload, decoded);
        }
      } catch {
        if (!controller.signal.aborted) {
          activeDecodedSweepRef.current = null;
          layersRef.current?.polarRadarLayer?.setSweep(null);
        }
      } finally {
        if (!controller.signal.aborted) setPolarSweepLoading(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [
    needStationScans,
    resolvedStationId,
    singleRadarProduct,
    radarTiltDeg,
    activeStationScan?.iso,
    activeStationScan?.volumeKey,
    decoderUrlOverride,
  ]);

  // Background preloader for Single-Site 250 m polar sweeps OR 1 km ECCC PNG overlays across timeline scans
  useEffect(() => {
    if (!needStationScans || stationScans.length === 0) return;

    const isPolarCapable =
      Boolean(decoderUrlOverride) || activeStationMeta?.network === 'NEXRAD';

    if (!isPolarCapable) {
      // Preload 1 km ECCC Mercator PNG frames for instant timeline scrubbing
      const urls = stationScans
        .map((s) => s.overlayUrl)
        .filter((u): u is string => Boolean(u));
      if (urls.length === 0) {
        setRadarPreloadProgress(null);
        return;
      }

      let cancelled = false;
      const activeUrl = activeStationScan?.overlayUrl || urls[urls.length - 1];
      const activeIdx = Math.max(0, urls.indexOf(activeUrl));
      const orderedUrls: string[] = [];
      const seen = new Set<string>();
      for (let offset = 0; offset < urls.length; offset++) {
        for (const idx of [activeIdx - offset, activeIdx + offset]) {
          if (idx >= 0 && idx < urls.length && !seen.has(urls[idx])) {
            seen.add(urls[idx]);
            orderedUrls.push(urls[idx]);
          }
        }
      }

      let readyCount = 0;
      setRadarPreloadProgress({ ready: 0, total: orderedUrls.length });

      const preloadOne = (url: string) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (!cancelled) {
              readyCount += 1;
              setRadarPreloadProgress({ ready: readyCount, total: orderedUrls.length });
            }
            resolve();
          };
          img.onload = () => {
            if (typeof img.decode === 'function') {
              img.decode().then(finish, finish);
            } else {
              finish();
            }
          };
          img.onerror = finish;
          img.src = url;
        });

      const run = async () => {
        let ptr = 0;
        const worker = async () => {
          while (!cancelled && ptr < orderedUrls.length) {
            const url = orderedUrls[ptr++]!;
            await preloadOne(url);
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, orderedUrls.length) }, worker));
      };
      void run();

      return () => {
        cancelled = true;
      };
    }

    // Polar-capable station: prefetch all timeline scans aggressively in parallel outward from active scan
    const controller = new AbortController();
    const activeVolKey = activeStationScan?.volumeKey || activeStationScan?.iso || '';
    const activeIdx = Math.max(
      0,
      stationScans.findIndex((s) => (s.volumeKey || s.iso) === activeVolKey)
    );
    const pool: typeof stationScans = [];
    const seenKeys = new Set<string>();
    for (let offset = 0; offset < stationScans.length; offset++) {
      for (const idx of [activeIdx - offset, activeIdx + offset]) {
        if (idx >= 0 && idx < stationScans.length) {
          const s = stationScans[idx];
          const k = s.volumeKey || s.iso || String(idx);
          if (!seenKeys.has(k)) {
            seenKeys.add(k);
            pool.push(s);
          }
        }
      }
    }
    const total = pool.length;
    if (total === 0) return;

    const countReady = () =>
      pool.filter((s) =>
        polarPayloadCacheRef.current.has(
          `${resolvedStationId}|${singleRadarProduct}|${radarTiltDeg}|${s.volumeKey || s.iso || 'latest'}|${decoderUrlOverride}`
        )
      ).length;

    setRadarPreloadProgress({ ready: countReady(), total });

    let nextPoolIdx = 0;
    const storePreloadedPolar = (cKey: string, payload: PolarSweepPayload, decoded: DecodedSweepClient | null) => {
      if (polarPayloadCacheRef.current.size >= 96 && !polarPayloadCacheRef.current.has(cKey)) {
        const oldest = polarPayloadCacheRef.current.keys().next().value;
        if (oldest) {
          polarPayloadCacheRef.current.delete(oldest);
          polarDecodedCacheRef.current.delete(oldest);
        }
      }
      polarPayloadCacheRef.current.delete(cKey);
      polarPayloadCacheRef.current.set(cKey, payload);
      if (decoded) {
        polarDecodedCacheRef.current.delete(cKey);
        polarDecodedCacheRef.current.set(cKey, decoded);
      }
    };

    const runPolarWorker = async () => {
      while (!controller.signal.aborted && nextPoolIdx < pool.length) {
        const scan = pool[nextPoolIdx++]!;
        const cKey = `${resolvedStationId}|${singleRadarProduct}|${radarTiltDeg}|${scan.volumeKey || scan.iso || 'latest'}|${decoderUrlOverride}`;
        if (!polarPayloadCacheRef.current.has(cKey)) {
          try {
            const idbBuf = await browserFrameCache.get(`polar:${cKey}`, POLAR_IDB_TTL_MS);
            if (controller.signal.aborted) return;
            if (idbBuf) {
              const { payload, decoded } = decodePolarSweepBinaryClient(idbBuf);
              storePreloadedPolar(cKey, payload, decoded);
            } else {
              const params = new URLSearchParams({
                station: resolvedStationId,
                product: singleRadarProduct,
                tilt: String(radarTiltDeg),
                time: scan.iso,
                format: 'bin',
              });
              if (scan.volumeKey) params.set('volumeKey', scan.volumeKey);
              if (decoderUrlOverride) params.set('decoderUrl', decoderUrlOverride);
              const resp = await fetchWithPriority(
                `/api/radar/polar-sweep?${params.toString()}`,
                { signal: controller.signal },
                'low'
              );
              if (resp.ok && !controller.signal.aborted) {
                const ct = resp.headers.get('content-type') || '';
                if (ct.includes('application/vnd.fot.polar-sweep')) {
                  const buf = await resp.arrayBuffer();
                  if (!controller.signal.aborted) {
                    const { payload, decoded } = decodePolarSweepBinaryClient(buf);
                    storePreloadedPolar(cKey, payload, decoded);
                    browserFrameCache.setBackground(`polar:${cKey}`, buf);
                  }
                } else {
                  const payload = (await resp.json()) as PolarSweepPayload;
                  const decoded = payload.available ? decodePolarSweepBuffers(payload) : null;
                  storePreloadedPolar(cKey, payload, decoded);
                }
              }
            }
          } catch {
            // Ignore aborted or transient background preloads
          }
        }
        if (!controller.signal.aborted) {
          setRadarPreloadProgress({ ready: countReady(), total });
        }
      }
    };

    void Promise.all(Array.from({ length: Math.min(5, total) }, runPolarWorker));

    return () => {
      controller.abort();
    };
  }, [
    needStationScans,
    stationScans,
    activeStationMeta?.network,
    resolvedStationId,
    singleRadarProduct,
    radarTiltDeg,
    decoderUrlOverride,
  ]);

  // Background preloader for Regional Mosaic (MRMS + GeoMet) viewport WMS snapshots across recent timeline frames
  useEffect(() => {
    if (!activeOverlays.liveRadar || needStationScans || !radarTimeline) return;
    const map = mapRef.current;
    if (!map) return;

    const gen = ++radarTilePreloadGenRef.current;
    const controller = new AbortController();
    const bounds = map.getBounds();
    const tileZoom = Math.max(2, Math.min(18, Math.round(map.getZoom())));
    const nTiles = Math.pow(2, tileZoom);
    const ORIGIN_SHIFT = 20037508.342789244;
    const tileMeters = (2 * ORIGIN_SHIFT) / nTiles;
    const lngToX = (lng: number) => Math.max(0, Math.min(nTiles - 1, Math.floor(((lng + 180) / 360) * nTiles)));
    const latToY = (lat: number) => {
      const clamped = Math.max(-85, Math.min(85, lat));
      const rad = (clamped * Math.PI) / 180;
      const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * nTiles;
      return Math.max(0, Math.min(nTiles - 1, Math.floor(y)));
    };
    const minTileX = lngToX(bounds.getWest());
    const maxTileX = lngToX(bounds.getEast());
    const minTileY = latToY(bounds.getNorth());
    const maxTileY = latToY(bounds.getSouth());
    const centerTileX = (minTileX + maxTileX) / 2;
    const centerTileY = (minTileY + maxTileY) / 2;
    const tileCoords: Array<{ x: number; y: number; dist: number }> = [];
    for (let tx = minTileX; tx <= maxTileX; tx += 1) {
      for (let ty = minTileY; ty <= maxTileY; ty += 1) {
        tileCoords.push({ x: tx, y: ty, dist: Math.hypot(tx - centerTileX, ty - centerTileY) });
      }
    }
    tileCoords.sort((a, b) => a.dist - b.dist);
    const tileBboxes = tileCoords.slice(0, 9).map(({ x, y }) => {
      const minX = -ORIGIN_SHIFT + x * tileMeters;
      const maxX = minX + tileMeters;
      const maxY = ORIGIN_SHIFT - y * tileMeters;
      const minY = maxY - tileMeters;
      return `${minX.toFixed(2)},${minY.toFixed(2)},${maxX.toFixed(2)},${maxY.toFixed(2)}`;
    });

    const timesPool =
      mosaicProduct === 'RSNO' || mosaicProduct === 'RRAI'
        ? radarTimeline.geometTimes.slice(-12).reverse()
        : mosaicProduct === 'PTYPE'
        ? radarTimeline.mrmsPtypeTimes.slice(-12).reverse()
        : radarTimeline.mrmsTimes.slice(-12).reverse();

    if (timesPool.length === 0 || tileBboxes.length === 0) return;

    const total = timesPool.length;
    let doneFrames = 0;
    setRadarPreloadProgress({ ready: 0, total });

    let nextIdx = 0;
    const runMosaicWorker = async () => {
      while (!controller.signal.aborted && gen === radarTilePreloadGenRef.current && nextIdx < timesPool.length) {
        const tIso = timesPool[nextIdx++]!;
        const reqs: Promise<unknown>[] = [];
        if (mosaicProduct !== 'RSNO' && mosaicProduct !== 'RRAI') {
          const mrmsLayer =
            mosaicProduct === 'CREF'
              ? 'conus_cref_qcd'
              : mosaicProduct === 'PTYPE'
              ? 'conus_pcpn_typ'
              : mosaicProduct === 'EET'
              ? 'conus_neet_v18'
              : 'conus_bref_qcd';
          for (const bbox of tileBboxes) {
            reqs.push(
              fetchWithPriority(
                `/api/radar/mrms/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${mrmsLayer}&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG%3A3857&WIDTH=256&HEIGHT=256&BBOX=${encodeURIComponent(
                  bbox
                )}&TIME=${encodeURIComponent(tIso)}`,
                { signal: controller.signal },
                'low'
              ).catch(() => {})
            );
          }
        }
        if (mosaicProduct !== 'EET') {
          const geoLayer =
            mosaicProduct === 'RSNO'
              ? 'RADAR_1KM_RSNO'
              : mosaicProduct === 'RRAI'
              ? 'RADAR_1KM_RRAI'
              : 'RADAR_1KM_RRAI,RADAR_1KM_RSNO';
          for (const bbox of tileBboxes) {
            reqs.push(
              fetchWithPriority(
                `/api/geomet/wms?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${encodeURIComponent(
                  geoLayer
                )}&STYLES=&FORMAT=image/png&TRANSPARENT=true&SRS=EPSG%3A3857&WIDTH=256&HEIGHT=256&BBOX=${encodeURIComponent(
                  bbox
                )}&TIME=${encodeURIComponent(tIso)}`,
                { signal: controller.signal },
                'low'
              ).catch(() => {})
            );
          }
        }
        await Promise.all(reqs);
        if (controller.signal.aborted || gen !== radarTilePreloadGenRef.current) return;
        doneFrames += 1;
        setRadarPreloadProgress({ ready: doneFrames, total });
      }
    };

    void Promise.all(Array.from({ length: Math.min(4, total) }, runMosaicWorker));

    return () => {
      controller.abort();
    };
  }, [
    activeOverlays.liveRadar,
    needStationScans,
    mosaicProduct,
    radarTimeline,
    mapViewportTick,
  ]);

  // Unified Top Timeline Playback (animates radar history, dynamic model horizon, or combined loop)
  useEffect(() => {
    if (!isPlaying) return;
    const radarActive = activeOverlays.liveRadar || activeOverlays.stationRadar;
    const zeroIdx = timelineSlots.indexOf(0);
    const minSlotIdx = radarActive && !activeNwpProduct ? 0 : radarActive ? Math.max(0, zeroIdx - 6) : Math.max(0, zeroIdx);
    const maxSlotIdx = activeNwpProduct ? timelineSlots.length - 1 : Math.max(0, zeroIdx);
    const intervalMs = activeNwpProduct ? 900 : 700;

    const id = window.setInterval(() => {
      setTimelineStep((prev) => {
        let curIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < timelineSlots.length; i++) {
          const d = Math.abs(timelineSlots[i] - prev);
          if (d < bestD) {
            bestD = d;
            curIdx = i;
          }
        }
        const nextIdx = curIdx >= maxSlotIdx || curIdx < minSlotIdx ? minSlotIdx : curIdx + 1;
        return timelineSlots[nextIdx] ?? 0;
      });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [isPlaying, activeOverlays.liveRadar, activeOverlays.stationRadar, activeNwpProduct, timelineSlots]);

  const updateInspectorAtLatLng = (lat: number, lng: number, isPinned: boolean) => {
    const st =
      effectiveStations.find((s) => s.id === resolvedStationId) ||
      effectiveStations[0] ||
      null;
    const decoded = activeDecodedSweepRef.current;

    if (decoded && activeOverlays.stationRadar) {
      const sample = sampleClientSweepAtLatLng(decoded, lat, lng);
      const pMeta = RADARSCOPE_META_BY_ID[decoded.payload.product];
      setCursorInspect({
        lat,
        lng,
        stationId: decoded.payload.stationId,
        stationName: st?.name || decoded.payload.stationId,
        product: decoded.payload.product,
        productLabel: pMeta?.fullName || decoded.payload.product,
        valueDisplay: sample.valueDisplay,
        rawValue: sample.rawValue,
        unit: decoded.payload.unit,
        tiltDeg: decoded.payload.tiltDeg,
        actualElevDeg: decoded.payload.actualElevDeg,
        rangeKm: sample.rangeKm,
        azimuthDeg: sample.azimuthDeg,
        beamHeightAglM: sample.beamHeightAglM,
        beamHeightAglFt: sample.beamHeightAglFt,
        sourceLabel: decoded.payload.decoderMode,
        isPinned,
      });
      return;
    }

    if ((activeOverlays.liveRadar || activeOverlays.stationRadar) && st) {
      const cosLat = Math.cos((st.lat * Math.PI) / 180);
      const dyM = (lat - st.lat) * 111132.0;
      const dxM = (lng - st.lng) * 111320.0 * cosLat;
      const rangeKm = Number((Math.hypot(dxM, dyM) / 1000).toFixed(1));
      let azDeg = Math.round((Math.atan2(dxM, dyM) * 180) / Math.PI);
      if (azDeg < 0) azDeg += 360;
      const elev = activeOverlays.stationRadar ? radarTiltDeg : 0.5;
      const beamHeightAglM = computeClientBeamHeightAglMeters(rangeKm, elev);
      const beamHeightAglFt = Math.round(beamHeightAglM * 3.28084);
      const mMeta = MOSAIC_PRODUCTS.find((m) => m.id === mosaicProduct);

      setCursorInspect({
        lat,
        lng,
        stationId: st.id,
        stationName: st.name,
        product: activeOverlays.stationRadar ? singleRadarProduct : mosaicProduct,
        productLabel: activeOverlays.stationRadar
          ? `${st.id} · ${effectiveStationProduct.replace(/_/g, ' ')}`
          : mMeta?.title || 'Regional 1 km Mosaic',
        valueDisplay: rangeKm <= 240 ? '1 km WMS/MRMS' : 'Regional Composite',
        rawValue: null,
        unit: activeOverlays.stationRadar
          ? RADARSCOPE_META_BY_ID[singleRadarProduct]?.unit || ''
          : mMeta?.unit || 'dBZ',
        tiltDeg: elev,
        actualElevDeg: elev,
        rangeKm,
        azimuthDeg: azDeg,
        beamHeightAglM,
        beamHeightAglFt,
        sourceLabel: activeOverlays.stationRadar
          ? decoderStatusInfo.status
          : '1 km MRMS / GeoMet WMS',
        isPinned,
      });
    }
  };

  const inspectHandlerRef = useRef(updateInspectorAtLatLng);
  inspectHandlerRef.current = updateInspectorAtLatLng;

  // Initialize Leaflet map once (with maxZoom: 19, WebGlPolarRadarLayer, and zero zoom caps)
  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;

    const map = L.map(mapDivRef.current, {
      center: [43.82, -79.55],
      zoom: 8,
      minZoom: 3,
      maxZoom: 19,
      zoomControl: true,
      attributionControl: false,
    });

    const vectorPane = map.createPane('basemapVectorPane');
    vectorPane.style.zIndex = '180';

    const vectorBaseGroup = L.layerGroup().addTo(map);
    L.polygon(
      [
        [43.18, -79.85],
        [43.35, -79.74],
        [43.62, -79.35],
        [43.82, -78.85],
        [44.02, -77.65],
        [43.25, -77.65],
        [43.15, -79.2],
      ],
      {
        pane: 'basemapVectorPane',
        color: '#1e3a5f',
        weight: 1,
        fillColor: '#0c1c30',
        fillOpacity: 0.9,
        interactive: false,
      }
    ).addTo(vectorBaseGroup);

    L.polygon(
      [
        [44.45, -80.4],
        [44.85, -80.1],
        [44.85, -79.65],
        [44.48, -79.78],
      ],
      {
        pane: 'basemapVectorPane',
        color: '#1e3a5f',
        weight: 1,
        fillColor: '#0c1c30',
        fillOpacity: 0.9,
        interactive: false,
      }
    ).addTo(vectorBaseGroup);

    const vectorHighways: [number, number][][] = [
      [
        [43.4, -80.5],
        [43.52, -79.88],
        [43.64, -79.62],
        [43.76, -79.41],
        [43.83, -79.08],
        [43.92, -78.6],
      ],
      [
        [43.16, -79.15],
        [43.25, -79.85],
        [43.45, -79.68],
        [43.62, -79.48],
      ],
      [
        [43.72, -79.52],
        [44.04, -79.59],
        [44.37, -79.7],
      ],
    ];
    vectorHighways.forEach((coords) => {
      L.polyline(coords, {
        pane: 'basemapVectorPane',
        color: '#334155',
        weight: 1.5,
        interactive: false,
      }).addTo(vectorBaseGroup);
    });

    const radarPane = map.createPane('radarPane');
    radarPane.style.zIndex = '320';
    radarPane.style.pointerEvents = 'none';

    const mrmsRadarWms = L.tileLayer.wms('/api/radar/mrms/wms', {
      layers: 'conus_bref_qcd',
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      pane: 'radarPane',
      className: 'fot-radar-tiles',
      opacity: 0.88,
      maxZoom: 19,
    });

    const geometRadarWms = L.tileLayer.wms('/api/geomet/wms', {
      layers: 'RADAR_1KM_RRAI,RADAR_1KM_RSNO',
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      pane: 'radarPane',
      className: 'fot-radar-tiles',
      opacity: 0.86,
      maxZoom: 19,
    });

    const geometCoverageWms = L.tileLayer.wms('/api/geomet/wms', {
      layers: 'RADAR_COVERAGE_RRAI.INV',
      format: 'image/png',
      transparent: true,
      version: '1.1.1',
      pane: 'radarPane',
      className: 'fot-radar-tiles',
      opacity: 0.38,
      maxZoom: 19,
    });

    const polarRadarLayer = new WebGlPolarRadarLayer('radarPane', 0.88);

    const nwpShadePane = map.createPane('nwpShadePane');
    nwpShadePane.style.zIndex = '310';
    nwpShadePane.style.pointerEvents = 'none';

    const nwpVectorPane = map.createPane('nwpVectorPane');
    nwpVectorPane.style.zIndex = '335';
    nwpVectorPane.style.pointerEvents = 'none';

    const terrainReliefPane = map.createPane('terrainReliefPane');
    terrainReliefPane.style.zIndex = '210';
    terrainReliefPane.style.pointerEvents = 'none';

    const referenceBoundaryPane = map.createPane('referenceBoundaryPane');
    referenceBoundaryPane.style.zIndex = '440';
    referenceBoundaryPane.style.pointerEvents = 'none';

    const cityLabelPane = map.createPane('cityLabelPane');
    cityLabelPane.style.zIndex = '680';
    cityLabelPane.style.pointerEvents = 'none';

    const roadPane = map.createPane('roadConditionsPane');
    roadPane.style.zIndex = '450';
    const roadCanvas = L.canvas({ pane: 'roadConditionsPane', padding: 0.5 });

    const overlayGroup = L.layerGroup().addTo(map);
    const nwpVectorGroup = L.layerGroup().addTo(map);
    const mesonetGroup = L.layerGroup().addTo(map);
    const roadSegmentsGroup = L.layerGroup().addTo(map);
    const radarStationsGroup = L.layerGroup().addTo(map);
    const sitesGroup = L.layerGroup().addTo(map);
    const camerasGroup = L.layerGroup().addTo(map);
    const referenceBoundaryGroup = L.geoJSON(undefined, {
      pane: 'referenceBoundaryPane',
      style: (feature) => ({
        color: '#ffffff',
        weight: 1.2,
        opacity: 1,
        fill: false,
      }),
      interactive: false,
    });
    const cityLabelsGroup = L.layerGroup();
    const referenceDataController = new AbortController();

    map.on('mousemove', (ev: L.LeafletMouseEvent) => {
      if (inspectPinnedRef.current) return;
      inspectHandlerRef.current(ev.latlng.lat, ev.latlng.lng, false);
    });

    map.on('click', async (ev: L.LeafletMouseEvent) => {
      const { lat, lng } = ev.latlng;
      if (isPickingRef.current) {
        setPickedCoords({ lat, lng });
        setIsPickingLocation(false);
        return;
      }
      if (inspectPinModeRef.current) {
        inspectPinnedRef.current = true;
        inspectHandlerRef.current(lat, lng, true);
        return;
      }
      inspectHandlerRef.current(lat, lng, false);
      setProbeLoading(true);
      setHodographLoading(true);
      setRightRailOpen(true);
      setRightTab('probe');
      try {
        const [ptResp, hodoResp] = await Promise.all([
          fetch(`/api/weather/point?lat=${lat.toFixed(4)}&lng=${lng.toFixed(4)}`),
          fetch(
            `/api/nwp/hodograph?lat=${lat.toFixed(4)}&lng=${lng.toFixed(4)}&model=${encodeURIComponent(
              nwpModelRef.current
            )}&hour=${forecastHourRef.current}`
          ),
        ]);
        if (ptResp.ok) {
          const data = await ptResp.json();
          setPointProbe(data);
          setOpenMeteoStatus(data.source === 'Live' ? 'Live' : 'Fallback/Cached');
        }
        if (hodoResp.ok) {
          const hData = (await hodoResp.json()) as HodographPayload;
          setHodographData(hData);
        }
      } catch {
        setOpenMeteoStatus('Unavailable');
      } finally {
        setProbeLoading(false);
        setHodographLoading(false);
      }
    });

    const refLabelPane = map.createPane('esriRefLabelPane');
    refLabelPane.style.zIndex = '430';
    refLabelPane.style.pointerEvents = 'none';

    let viewportTimer: number | null = null;
    const bumpViewport = () => {
      if (viewportTimer !== null) window.clearTimeout(viewportTimer);
      viewportTimer = window.setTimeout(() => {
        setMapViewportTick((t) => t + 1);
      }, 120);
    };
    map.on('moveend', bumpViewport);
    map.on('zoomend', bumpViewport);
    map.on('resize', bumpViewport);
    window.addEventListener('resize', bumpViewport);

    mapRef.current = map;
    layersRef.current = {
      sitesGroup,
      overlayGroup,
      nwpVectorGroup,
      nwpShadeOverlay: null,
      nwpShaderLayer: null,
      staticFrameLayer: null,
      nwpWmsLayer: null,
      nwpWmsKey: '',
      mesonetGroup,
      roadSegmentsGroup,
      roadCanvas,
      radarStationsGroup,
      camerasGroup,
      vectorBaseGroup,
      mrmsRadarWms,
      mrmsRadarKey: 'conus_bref_qcd|latest',
      geometRadarWms,
      geometRadarKey: 'RADAR_1KM_RRAI,RADAR_1KM_RSNO|latest',
      geometCoverageWms,
      polarRadarLayer,
      ecccStationOverlay: null,
      nexradStationWms: null,
      nexradWmsKey: '',
      activeBaseLayer: null,
      activeHillshadeLayer: null,
      activeRefLayer: null,
      activeTransportLayer: null,
      referenceBoundaryGroup,
      cityLabelsGroup,
    };

    void Promise.all([
      fetch(operationsMapLinesUrl, { signal: referenceDataController.signal }),
      fetch(operationsMapCitiesUrl, { signal: referenceDataController.signal }),
    ])
      .then(async ([linesResponse, citiesResponse]) => {
        if (!linesResponse.ok || !citiesResponse.ok) {
          throw new Error(
            `Map reference data request failed (${linesResponse.status}/${citiesResponse.status}).`
          );
        }
        return Promise.all([linesResponse.json(), citiesResponse.json() as Promise<OperationsMapCity[]>]);
      })
      .then(([lines, cities]) => {
        if (referenceDataController.signal.aborted) return;
        referenceBoundaryGroup.addData(lines);
        setMapCities(cities);
      })
      .catch((error: unknown) => {
        if (!referenceDataController.signal.aborted) {
          console.error('Operations map reference geography could not be loaded:', error);
        }
      });

    polarRadarLayer.addTo(map);

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 150);
    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize();
    });
    resizeObserver.observe(mapDivRef.current);

    return () => {
      window.clearTimeout(resizeTimer);
      referenceDataController.abort();
      if (viewportTimer !== null) window.clearTimeout(viewportTimer);
      map.off('moveend', bumpViewport);
      map.off('zoomend', bumpViewport);
      map.off('resize', bumpViewport);
      window.removeEventListener('resize', bumpViewport);
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Recalculate map size smoothly when rails toggle
  useEffect(() => {
    const t = window.setTimeout(() => {
      mapRef.current?.invalidateSize();
    }, 180);
    return () => window.clearTimeout(t);
  }, [leftRailOpen, rightRailOpen]);

  useEffect(() => {
    const map = mapRef.current;
    const labels = layersRef.current?.cityLabelsGroup;
    if (!map || !labels) return;
    labels.clearLayers();
    if (basemapStyle !== 'dark-terrain') return;

    const zoom = map.getZoom();
    const minimumPopulation =
      zoom < 4 ? 750_000 : zoom < 5 ? 200_000 : zoom < 6 ? 60_000 : zoom < 7 ? 20_000 : 10_000;
    const viewportBounds = map.getBounds();
    const size = map.getSize();
    const candidates = mapCities
      .filter(
        (city) =>
          city.population >= minimumPopulation &&
          viewportBounds.contains(L.latLng(city.lat, city.lng))
      )
      .map((city) => ({
        city,
        point: map.latLngToContainerPoint([city.lat, city.lng]),
        fontSize: city.population >= 1_000_000 ? 11 : city.population >= 250_000 ? 10.5 : 10,
      }))
      .sort(
        (a, b) =>
          Number(b.city.capital) - Number(a.city.capital) ||
          b.city.population - a.city.population ||
          a.city.rank - b.city.rank
      );
    const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];

    for (const { city, point, fontSize } of candidates) {
      const labelWidth = Math.ceil(city.name.length * fontSize * 0.66 + 4);
      const labelHeight = 14;
      const labelBox = {
        left: point.x - labelWidth / 2 - 5,
        right: point.x + labelWidth / 2 + 5,
        top: point.y - labelHeight / 2 - 4,
        bottom: point.y + labelHeight / 2 + 4,
      };
      if (
        labelBox.left < 0 ||
        labelBox.right > size.x ||
        labelBox.top < 0 ||
        labelBox.bottom > size.y ||
        placed.some(
          (existing) =>
            labelBox.left < existing.right &&
            labelBox.right > existing.left &&
            labelBox.top < existing.bottom &&
            labelBox.bottom > existing.top
        )
      ) {
        continue;
      }
      placed.push(labelBox);

      const content = document.createElement('span');
      content.className = 'fot-city-label';
      content.textContent = city.name.toLocaleUpperCase('en-US');
      content.style.fontSize = `${fontSize}px`;
      const icon = L.divIcon({
        className: 'fot-city-label-icon',
        html: content,
        iconSize: [labelWidth, labelHeight],
        iconAnchor: [labelWidth / 2, labelHeight / 2],
      });
      L.marker([city.lat, city.lng], {
        pane: 'cityLabelPane',
        icon,
        interactive: false,
        keyboard: false,
      }).addTo(labels);
    }
  }, [basemapStyle, mapCities, mapViewportTick]);

  // Basemap switching (with maxNativeZoom + maxZoom: 19 so raster sources remain crisp)
  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!map || !layers) return;

    if (layers.activeBaseLayer && map.hasLayer(layers.activeBaseLayer)) {
      map.removeLayer(layers.activeBaseLayer);
      layers.activeBaseLayer = null;
    }
    if (layers.activeHillshadeLayer && map.hasLayer(layers.activeHillshadeLayer)) {
      map.removeLayer(layers.activeHillshadeLayer);
      layers.activeHillshadeLayer = null;
    }
    if (layers.activeRefLayer && map.hasLayer(layers.activeRefLayer)) {
      map.removeLayer(layers.activeRefLayer);
      layers.activeRefLayer = null;
    }
    if (layers.activeTransportLayer && map.hasLayer(layers.activeTransportLayer)) {
      map.removeLayer(layers.activeTransportLayer);
      layers.activeTransportLayer = null;
    }

    const useDarkTerrain = basemapStyle === 'dark-terrain';
    for (const layer of [layers.referenceBoundaryGroup, layers.cityLabelsGroup]) {
      if (useDarkTerrain && !map.hasLayer(layer)) layer.addTo(map);
      else if (!useDarkTerrain && map.hasLayer(layer)) map.removeLayer(layer);
    }

    if (basemapStyle === 'vector') {
      setBaseTileStatus('Fallback/Cached');
      return;
    }

    const basePathMap: Record<Exclude<BasemapStyle, 'vector'>, string> = {
      'dark-terrain': '/api/tiles/esri-dark/{z}/{x}/{y}.png',
      'esri-dark': '/api/tiles/esri-dark/{z}/{x}/{y}.png',
      'esri-satellite': '/api/tiles/esri-satellite/{z}/{x}/{y}.png',
      'esri-streets': '/api/tiles/esri-streets/{z}/{x}/{y}.png',
      'esri-topo': '/api/tiles/esri-topo/{z}/{x}/{y}.png',
      'esri-light': '/api/tiles/esri-light/{z}/{x}/{y}.png',
      osm: '/api/tiles/osm/{z}/{x}/{y}.png',
    };

    const nativeMax =
      basemapStyle === 'osm'
        ? 19
        : basemapStyle === 'dark-terrain'
        ? 18
        : basemapStyle === 'esri-dark' || basemapStyle === 'esri-light'
        ? 16
        : 17;

    const nextLayer = L.tileLayer(basePathMap[basemapStyle], {
      pane: useDarkTerrain ? 'terrainReliefPane' : 'tilePane',
      maxNativeZoom: nativeMax,
      maxZoom: 19,
      className: useDarkTerrain ? 'fot-dark-base' : '',
      attribution:
        useDarkTerrain
          ? '&copy; Esri'
          : basemapStyle === 'osm'
          ? '&copy; OpenStreetMap contributors'
          : '&copy; Esri, HERE, Garmin, Maxar',
    });

    nextLayer.on('load', () => {
      setBaseTileStatus('Live');
    });
    nextLayer.on('tileerror', () => {
      setBaseTileStatus('Fallback/Cached');
    });

    nextLayer.addTo(map);
    layers.activeBaseLayer = nextLayer;

    if (useDarkTerrain) {
      const hillshade = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
        {
          pane: 'terrainReliefPane',
          className: 'fot-dark-hillshade',
          opacity: 0.5,
          maxNativeZoom: 14,
          maxZoom: 19,
          attribution: '&copy; Esri',
        }
      );
      hillshade.addTo(map);
      layers.activeHillshadeLayer = hillshade;
    }

    // Only overlay road/transport lines on Street Map; keep weather/satellite views clean like the reference maps
    if (basemapStyle === 'esri-streets') {
      const transportLayer = L.tileLayer('/api/tiles/esri-transport/{z}/{x}/{y}.png', {
        maxNativeZoom: 16,
        maxZoom: 19,
        pane: 'esriRefLabelPane',
        opacity: 0.45,
        className: 'fot-ref-transport',
      });
      transportLayer.addTo(map);
      layers.activeTransportLayer = transportLayer;
    }

    if (!useDarkTerrain) {
      const refLayer = L.tileLayer('/api/tiles/esri-labels/{z}/{x}/{y}.png', {
        maxNativeZoom: 16,
        maxZoom: 19,
        pane: 'esriRefLabelPane',
        opacity: 1,
        className: 'fot-ref-labels',
      });
      refLayer.addTo(map);
      layers.activeRefLayer = refLayer;
    }
  }, [basemapStyle]);

  // Render Client Site Markers
  useEffect(() => {
    const groups = layersRef.current;
    if (!groups) return;
    groups.sitesGroup.clearLayers();
    if (!showSitePins) return;

    filteredSites.forEach((site, index) => {
      const borderColor =
        site.threatLevel === 'RED'
          ? '#f43f5e'
          : site.threatLevel === 'YELLOW'
          ? '#ffb32c'
          : '#34d399';
      const textColor =
        site.threatLevel === 'RED'
          ? '#fda4af'
          : site.threatLevel === 'YELLOW'
          ? '#ffb32c'
          : '#6ee7b7';

      const icon = L.divIcon({
        className: 'fot-site-pin',
        html: `<div style="min-width:22px;height:20px;padding:0 6px;border-radius:10px;background:#0c1219;border:1.5px solid ${borderColor};box-shadow:0 2px 8px rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;font-family:'IBM Plex Mono',monospace;font-variant-numeric:tabular-nums;font-size:10px;font-weight:700;color:${textColor};">${index + 1}</div>`,
        iconSize: [24, 20],
        iconAnchor: [12, 10],
      });

      const marker = L.marker([site.lat, site.lng], { icon });
      marker.bindTooltip(`${site.siteName} (${site.threatLevel})`, { direction: 'top' });
      marker.on('click', () => {
        setSelectedSite(site);
        setRightRailOpen(true);
        setRightTab('sites');
      });
      marker.addTo(groups.sitesGroup);
    });
  }, [filteredSites, showSitePins]);

  // Render Ontario 511 Camera Markers (all 977 live cameras + dark inline popup)
  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;
    groups.camerasGroup.clearLayers();
    if (!activeOverlays.cameras511) return;

    const camIcon = L.divIcon({
      className: 'fot-cam-pin',
      html: '<div class="fot-cam-badge"></div>',
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });

    cameras.forEach((cam) => {
      const marker = L.marker([cam.lat, cam.lng], { icon: camIcon });
      marker.bindTooltip(`${cam.highway}: ${cam.location}`, { direction: 'top', offset: [0, -8] });

      marker.on('click', () => {
        const card = document.createElement('div');
        card.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-2.5';

        const header = document.createElement('div');
        header.className = 'pr-5';
        const titleEl = document.createElement('div');
        titleEl.className = 'text-xs font-semibold text-slate-100 leading-snug';
        titleEl.textContent = cam.location;
        const metaEl = document.createElement('div');
        metaEl.className = 'text-[10px] font-mono tracking-[0.12em] uppercase text-slate-400 mt-0.5';
        metaEl.textContent = `${cam.highway} · ${cam.direction || 'Corridor'}`;
        header.appendChild(titleEl);
        header.appendChild(metaEl);
        card.appendChild(header);

        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'relative rounded-lg overflow-hidden bg-black aspect-video border border-[#1a2432] cursor-pointer';
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.alt = cam.location;
        img.className = 'w-full h-full object-cover';
        const bust = Date.now();
        img.src = cam.imageUrl.startsWith('http')
          ? `${cam.imageUrl}${cam.imageUrl.includes('?') ? '&' : '?'}t=${bust}`
          : cam.imageUrl;
        img.onerror = () => {
          img.onerror = null;
          if (cam.imageUrl.startsWith('https://511on.ca/')) {
            img.src = `/api/feeds/ontario511/proxy-img?url=${encodeURIComponent(cam.imageUrl)}`;
          }
        };

        const fsBadge = document.createElement('span');
        fsBadge.className =
          'absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded bg-black/80 border border-slate-700 text-[9px] font-mono tracking-[0.1em] uppercase text-slate-100';
        fsBadge.textContent = '⛶ FULL SCREEN';

        thumbWrap.appendChild(img);
        thumbWrap.appendChild(fsBadge);
        thumbWrap.addEventListener('click', () => setActiveCamera(cam));
        card.appendChild(thumbWrap);

        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className =
          'w-full py-2 px-3 rounded-lg bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] text-xs font-semibold transition-colors cursor-pointer';
        openBtn.textContent = '⛶ Open camera viewer';
        openBtn.addEventListener('click', () => setActiveCamera(cam));
        card.appendChild(openBtn);

        const footerEl = document.createElement('div');
        footerEl.className = 'text-[10px] font-mono text-slate-400';
        footerEl.textContent = cam.roadCondition || 'Live MTO camera · 511 Ontario';
        card.appendChild(footerEl);

        L.popup({
          className: 'fot-cam-popup',
          maxWidth: 290,
          minWidth: 276,
          offset: [0, -8],
        })
          .setLatLng([cam.lat, cam.lng])
          .setContent(card)
          .openOn(map);
      });

      marker.addTo(groups.camerasGroup);
    });
  }, [cameras, activeOverlays.cameras511]);

  // Render Dynamic Meteorological & Operational Overlays + Synchronized Composite Radar
  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;

    groups.overlayGroup.clearLayers();
    groups.radarStationsGroup.clearLayers();

    const showMosaicMrms =
      activeOverlays.liveRadar && mosaicProduct !== 'RSNO' && mosaicProduct !== 'RRAI';
    const showMosaicGeomet =
      activeOverlays.liveRadar && mosaicProduct !== 'EET';
    const showCoverageMask =
      activeOverlays.liveRadar && showGeometCoverage;

    if (groups.mrmsRadarWms) {
      if (showMosaicMrms) {
        const targetLayer =
          mosaicProduct === 'CREF'
            ? 'conus_cref_qcd'
            : mosaicProduct === 'PTYPE'
            ? 'conus_pcpn_typ'
            : mosaicProduct === 'EET'
            ? 'conus_neet_v18'
            : 'conus_bref_qcd';
        const targetTime =
          mosaicProduct === 'PTYPE'
            ? matchedRadarTimeline.mrmsPtypeTime
            : matchedRadarTimeline.mrmsTime;
        const nextKey = `${targetLayer}|${targetTime || 'latest'}`;
        if (groups.mrmsRadarKey !== nextKey) {
          if (map.hasLayer(groups.mrmsRadarWms)) map.removeLayer(groups.mrmsRadarWms);
          const opts: L.WMSOptions & { time?: string } = {
            layers: targetLayer,
            format: 'image/png',
            transparent: true,
            version: '1.1.1',
            pane: 'radarPane',
            className: 'fot-radar-tiles',
            opacity: 0.88,
            maxZoom: 19,
          };
          if (targetTime) opts.time = targetTime;
          groups.mrmsRadarWms = L.tileLayer.wms('/api/radar/mrms/wms', opts);
          groups.mrmsRadarKey = nextKey;
        }
        if (!map.hasLayer(groups.mrmsRadarWms)) groups.mrmsRadarWms.addTo(map);
      } else if (map.hasLayer(groups.mrmsRadarWms)) {
        map.removeLayer(groups.mrmsRadarWms);
      }
    }

    if (groups.geometRadarWms) {
      if (showMosaicGeomet) {
        const targetLayers =
          mosaicProduct === 'RSNO'
            ? 'RADAR_1KM_RSNO'
            : mosaicProduct === 'RRAI'
            ? 'RADAR_1KM_RRAI'
            : 'RADAR_1KM_RRAI,RADAR_1KM_RSNO';
        const targetTime = matchedRadarTimeline.geometTime;
        const nextKey = `${targetLayers}|${targetTime || 'latest'}`;
        if (groups.geometRadarKey !== nextKey) {
          if (map.hasLayer(groups.geometRadarWms)) map.removeLayer(groups.geometRadarWms);
          const opts: L.WMSOptions & { time?: string } = {
            layers: targetLayers,
            format: 'image/png',
            transparent: true,
            version: '1.1.1',
            pane: 'radarPane',
            className: 'fot-radar-tiles',
            opacity: mosaicProduct === 'PTYPE' || mosaicProduct === 'RSNO' || mosaicProduct === 'RRAI' ? 0.88 : 0.82,
            maxZoom: 19,
          };
          if (targetTime) opts.time = targetTime;
          groups.geometRadarWms = L.tileLayer.wms('/api/geomet/wms', opts);
          groups.geometRadarKey = nextKey;
        }
        if (!map.hasLayer(groups.geometRadarWms)) groups.geometRadarWms.addTo(map);
      } else if (map.hasLayer(groups.geometRadarWms)) {
        map.removeLayer(groups.geometRadarWms);
      }
    }

    if (groups.geometCoverageWms) {
      if (showCoverageMask) {
        if (!map.hasLayer(groups.geometCoverageWms)) groups.geometCoverageWms.addTo(map);
      } else if (map.hasLayer(groups.geometCoverageWms)) {
        map.removeLayer(groups.geometCoverageWms);
      }
    }

    if (activeOverlays.liveRadar || activeOverlays.stationRadar) {
      effectiveStations.forEach((st) => {
        const isActive = st.id === resolvedStationId;
        if (isActive && showStationRangeRing) {
          [120000, 240000].forEach((r) => {
            L.circle([st.lat, st.lng], {
              radius: r,
              color: st.network === 'ECCC' ? '#38bdf8' : '#ffb32c',
              weight: r === 240000 ? 1.3 : 1,
              opacity: activeOverlays.stationRadar ? 0.58 : 0.34,
              dashArray: '4 6',
              fill: false,
              interactive: false,
            }).addTo(groups.radarStationsGroup);
          });
        }
        const netCls = st.network === 'ECCC' ? 'is-eccc' : 'is-nexrad';
        const icon = L.divIcon({
          className: 'fot-radar-station-wrap',
          html: `<div class="fot-radar-station ${netCls} ${isActive ? 'is-active' : ''}">${st.id}</div>`,
          iconSize: [54, 20],
          iconAnchor: [27, 10],
        });
        const m = L.marker([st.lat, st.lng], { icon });
        const stInfo = stationStatusMap[st.id];
        const statusSuffix = stInfo ? ` · ${stInfo.status}` : '';
        m.bindTooltip(`${st.id} · ${st.name} (${st.network}${statusSuffix}) — Click to inspect`, {
          direction: 'top',
          offset: [0, -8],
        });
        m.on('click', () => {
          setRadarViewMode('single');
          setActiveRadarStationId(st.id);
          setActiveOverlays((prev) => ({ ...prev, stationRadar: true }));

          const card = document.createElement('div');
          card.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-2 min-w-[245px]';

          const head = document.createElement('div');
          head.className = 'flex items-center justify-between gap-2 pr-4';
          const title = document.createElement('div');
          title.className = 'text-xs font-semibold text-slate-100';
          title.textContent = `${st.id} · ${st.name}`;
          const net = document.createElement('span');
          net.className = `text-[10px] font-mono font-semibold ${
            st.network === 'ECCC' ? 'text-sky-300' : 'text-[#ffb32c]'
          }`;
          net.textContent = st.network;
          head.appendChild(title);
          head.appendChild(net);
          card.appendChild(head);

          const meta = document.createElement('div');
          meta.className = 'text-[10.5px] font-mono text-slate-400';
          meta.textContent = `${st.region} · ${st.band}`;
          card.appendChild(meta);

          const statusLine = document.createElement('div');
          statusLine.className = 'text-[10.5px] font-mono text-slate-300 pt-1 border-t border-[#1a2432]';
          const cachedStatus = stationStatusMap[st.id];
          statusLine.textContent = cachedStatus
            ? `${cachedStatus.decoderStatus || cachedStatus.status}${cachedStatus.latestIso ? ` · ${cachedStatus.latestIso.slice(11, 16)}Z` : ''}`
            : 'Checking live radar feed...';
          card.appendChild(statusLine);

          const prodRow = document.createElement('div');
          prodRow.className = 'flex flex-wrap gap-1 pt-1';
          st.products.forEach((pk) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
              'px-2 py-0.5 rounded bg-[#141f2d] hover:bg-[#1e2e42] border border-[#26384e] text-[10px] font-mono text-slate-200 cursor-pointer';
            btn.textContent = pk
              .replace('NEXRAD_BREF', 'BREF')
              .replace('NEXRAD_BVEL', 'BVEL')
              .replace('NEXRAD_CC', 'CC')
              .replace('NEXRAD_ZDR', 'ZDR')
              .replace('NEXRAD_BDHC', 'HCA')
              .replace('CAPPI_', 'CAPPI ')
              .replace('DPQPE_ACCUM24', '24H')
              .replace('DPQPE_', 'DPQPE ');
            btn.addEventListener('click', () => {
              setRadarViewMode('single');
              setActiveRadarStationId(st.id);
              setStationProduct(pk);
              if (pk === 'NEXRAD_BVEL') setSingleRadarProduct('BVEL');
              else if (pk === 'NEXRAD_CC') setSingleRadarProduct('CC');
              else if (pk === 'NEXRAD_ZDR') setSingleRadarProduct('ZDR');
              else if (pk === 'NEXRAD_BDHC') setSingleRadarProduct('HCA');
              else if (pk === 'DPQPE_SNOW') setSingleRadarProduct('RSNO');
              else if (pk === 'DPQPE_RAIN') setSingleRadarProduct('RRAI');
              else if (pk === 'DPQPE_ACCUM24') setSingleRadarProduct('OHP');
              else setSingleRadarProduct('BREF');
              setActiveOverlays((prev) => ({ ...prev, stationRadar: true }));
            });
            prodRow.appendChild(btn);
          });
          card.appendChild(prodRow);

          L.popup({ className: 'fot-cam-popup', maxWidth: 290, offset: [0, -8] })
            .setLatLng([st.lat, st.lng])
            .setContent(card)
            .openOn(map);

          const awsParams = new URLSearchParams({ station: st.id });
          if (decoderUrlOverride) awsParams.set('decoderUrl', decoderUrlOverride);
          fetch(`/api/radar/aws-status?${awsParams.toString()}`)
            .then((r) => (r.ok ? r.json() : null))
            .then(
              (
                d: {
                  status?: FeedStatus;
                  latestVolumeIso?: string | null;
                  latestVolumeKey?: string | null;
                  decoderStatus?: RadarDecoderBadge;
                } | null
              ) => {
                if (!d) return;
                const statusVal = d.status || 'Fallback/Cached';
                setStationStatusMap((prev) => ({
                  ...prev,
                  [st.id]: {
                    status: statusVal,
                    latestIso: d.latestVolumeIso,
                    volumeKey: d.latestVolumeKey,
                    decoderStatus: d.decoderStatus,
                  },
                }));
                const glyph = statusVal === 'Live' ? '●' : statusVal === 'Fallback/Cached' ? '▲' : '✖';
                const timeStr = d.latestVolumeIso ? ` · ${d.latestVolumeIso.slice(11, 16)}Z` : '';
                const modeLabel = d.decoderStatus || (d.latestVolumeKey ? 'Live 250m Polar' : statusVal);
                statusLine.textContent = `${glyph} ${modeLabel}${timeStr}`;
                statusLine.className = `text-[10.5px] font-mono pt-1 border-t border-[#1a2432] ${
                  d.decoderStatus === 'Live 250m Polar' || statusVal === 'Live'
                    ? 'text-emerald-400'
                    : statusVal === 'Fallback/Cached'
                    ? 'text-[#ffb32c]'
                    : 'text-rose-400'
                }`;
              }
            )
            .catch(() => {});
        });
        m.addTo(groups.radarStationsGroup);
      });
    }

    if (activeOverlays.ecccAlerts && ecccAlerts.length > 0) {
      ecccAlerts.forEach((alert) => {
        const isWarning = alert.type === 'warning' || alert.riskColour === 'red';
        const isWatch = alert.type === 'watch' || alert.riskColour === 'orange';
        const isAdvisory = alert.type === 'advisory' || alert.riskColour === 'yellow';
        const strokeColor = isWarning
          ? '#ef4444'
          : isWatch
          ? '#f97316'
          : isAdvisory
          ? '#eab308'
          : '#38bdf8';
        const fillColor = isWarning
          ? '#dc2626'
          : isWatch
          ? '#ea580c'
          : isAdvisory
          ? '#ca8a04'
          : '#0284c7';

        const feature = {
          type: 'Feature' as const,
          properties: { id: alert.id },
          geometry: alert.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon,
        };

        const layer = L.geoJSON(feature, {
          style: {
            color: strokeColor,
            weight: isWarning ? 2 : 1.5,
            dashArray: isWarning ? undefined : '5 4',
            fillColor,
            fillOpacity: isWarning ? 0.18 : isWatch ? 0.14 : 0.11,
          },
        });

        layer.bindTooltip(`${alert.title} · ${alert.area}`, { sticky: true });

        const popupCard = document.createElement('div');
        popupCard.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-2 min-w-[240px] max-w-[300px]';

        const topRow = document.createElement('div');
        topRow.className = 'flex items-start justify-between gap-2 pr-4';
        const titleEl = document.createElement('div');
        titleEl.className = 'text-xs font-semibold text-slate-100 leading-snug';
        titleEl.textContent = alert.title;
        const typeEl = document.createElement('span');
        typeEl.className =
          'px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-[#131d29] border border-[#243447] shrink-0';
        typeEl.style.color = strokeColor;
        typeEl.textContent = alert.type;
        topRow.appendChild(titleEl);
        topRow.appendChild(typeEl);
        popupCard.appendChild(topRow);

        const areaEl = document.createElement('div');
        areaEl.className = 'text-[11px] font-medium text-slate-300';
        areaEl.textContent = alert.area;
        popupCard.appendChild(areaEl);

        const timeParts: string[] = [];
        if (alert.issuedAt) {
          const d = new Date(alert.issuedAt);
          if (!Number.isNaN(d.getTime())) {
            timeParts.push(
              `Issued ${d.toLocaleTimeString('en-CA', {
                timeZone: 'America/Toronto',
                hour: '2-digit',
                minute: '2-digit',
              })}`
            );
          }
        }
        if (alert.expiresAt) {
          const d = new Date(alert.expiresAt);
          if (!Number.isNaN(d.getTime())) {
            timeParts.push(
              `Exp ${d.toLocaleTimeString('en-CA', {
                timeZone: 'America/Toronto',
                hour: '2-digit',
                minute: '2-digit',
              })} EST`
            );
          }
        }
        if (timeParts.length > 0) {
          const timeEl = document.createElement('div');
          timeEl.className = 'text-[10px] font-mono text-slate-400';
          timeEl.textContent = timeParts.join(' · ');
          popupCard.appendChild(timeEl);
        }

        if (alert.description) {
          const descEl = document.createElement('div');
          descEl.className =
            'text-[11px] text-slate-300 bg-[#070b10] border border-[#1a2432] rounded p-2 max-h-36 overflow-y-auto whitespace-pre-line leading-relaxed';
          descEl.textContent = alert.description.slice(0, 900);
          popupCard.appendChild(descEl);
        }

        layer.bindPopup(popupCard, { className: 'fot-cam-popup', maxWidth: 320 });
        layer.addTo(groups.overlayGroup);
      });
    }

    if (activeOverlays.closuresIncidents) {
      incidents.forEach((inc) => {
        const badgeColor = inc.severity === 'RED' ? '#ef4444' : '#fb923c';
        const icon = L.divIcon({
          className: 'fot-incident-pin',
          html: `<div style="width:19px;height:19px;border-radius:4px;background:#0c1219;border:1.5px solid ${badgeColor};color:${badgeColor};font-family:JetBrains Mono,monospace;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.7);">!</div>`,
          iconSize: [19, 19],
          iconAnchor: [9, 9],
        });
        const popupWrap = document.createElement('div');
        popupWrap.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-1 text-xs';
        const titleEl = document.createElement('div');
        titleEl.className = 'font-semibold text-slate-100 pr-4';
        titleEl.textContent = inc.title;
        const descEl = document.createElement('div');
        descEl.className = 'text-slate-300';
        descEl.textContent = inc.description;
        popupWrap.appendChild(titleEl);
        popupWrap.appendChild(descEl);

        L.marker([inc.lat, inc.lng], { icon })
          .bindPopup(popupWrap, { className: 'fot-cam-popup', maxWidth: 280 })
          .addTo(groups.overlayGroup);
      });
    }

    if (activeOverlays.plowActivity && plowVehicles.length > 0) {
      plowVehicles.forEach((p) => {
        const bucketColor =
          p.recencyBucket === '<4h'
            ? '#10b981'
            : p.recencyBucket === '4-12h'
            ? '#ffb32c'
            : '#f43f5e';

        if (p.routeCoords.length >= 2) {
          L.polyline(p.routeCoords, {
            color: bucketColor,
            weight: 4.5,
            opacity: 0.72,
            dashArray: p.recencyBucket === '<4h' ? undefined : '6 4',
          }).addTo(groups.overlayGroup);
        }

        const icon = L.divIcon({
          className: 'fot-plow-pin',
          html: `<div style="padding:2px 6px;border-radius:4px;background:#090e14;border:1.5px solid ${bucketColor};color:${bucketColor};font-family:JetBrains Mono,monospace;font-size:9.5px;font-weight:700;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.8);">${p.unitCode}</div>`,
          iconSize: [74, 18],
          iconAnchor: [37, 9],
        });

        const card = document.createElement('div');
        card.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-1.5 min-w-[230px]';
        const h = document.createElement('div');
        h.className = 'text-xs font-semibold text-slate-100 pr-4';
        h.textContent = `${p.unitCode} · ${p.operator}`;
        const sub = document.createElement('div');
        sub.className = 'text-[11px] text-slate-300';
        sub.textContent = `${p.corridor} (${p.sector})`;
        const meta = document.createElement('div');
        meta.className = 'text-[10px] font-mono text-slate-400 pt-1 border-t border-[#1a2432] space-y-0.5';
        meta.textContent = `${p.vehicleType} · ${p.status} · ${p.speedKmh} km/h · Pass ${p.minutesSincePass}m ago (${p.recencyBucket}) · ${p.spreadRate}`;
        card.appendChild(h);
        card.appendChild(sub);
        card.appendChild(meta);

        L.marker([p.lat, p.lng], { icon })
          .bindTooltip(`${p.unitCode}: ${p.corridor} (${p.recencyBucket})`, { direction: 'top' })
          .bindPopup(card, { className: 'fot-cam-popup', maxWidth: 290 })
          .addTo(groups.overlayGroup);
      });
    }

    if (activeOverlays.powerOutages && outageClusters.length > 0) {
      outageClusters.forEach((o) => {
        const strokeColor = o.severity === 'RED' ? '#ef4444' : '#f97316';
        const fillColor = o.severity === 'RED' ? '#dc2626' : '#ea580c';

        const card = document.createElement('div');
        card.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-1.5 min-w-[235px]';
        const h = document.createElement('div');
        h.className = 'text-xs font-semibold text-slate-100 pr-4';
        h.textContent = `${o.utility} · ${o.municipality}`;
        const area = document.createElement('div');
        area.className = 'text-[11px] text-slate-300';
        area.textContent = o.area;
        const stats = document.createElement('div');
        stats.className = 'text-[11px] font-mono text-[#ffb32c] font-semibold';
        stats.textContent = `${o.customersAffected.toLocaleString()} customers affected · ETR ${o.etr}`;
        const crew = document.createElement('div');
        crew.className = 'text-[10px] font-mono text-slate-400 pt-1 border-t border-[#1a2432]';
        crew.textContent = `Status: ${o.crewStatus} · Cause: ${o.cause}`;
        card.appendChild(h);
        card.appendChild(area);
        card.appendChild(stats);
        card.appendChild(crew);

        if (o.polygon.length >= 3) {
          L.polygon(o.polygon, {
            color: strokeColor,
            weight: 1.8,
            fillColor,
            fillOpacity: 0.24,
          })
            .bindPopup(card, { className: 'fot-cam-popup', maxWidth: 300 })
            .addTo(groups.overlayGroup);
        }

        const pin = L.divIcon({
          className: 'fot-outage-pin',
          html: `<div style="padding:2px 6px;border-radius:4px;background:#090e14;border:1.5px solid ${strokeColor};color:${strokeColor};font-family:JetBrains Mono,monospace;font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.8);">⚡ ${o.customersAffected}</div>`,
          iconSize: [58, 18],
          iconAnchor: [29, 9],
        });
        L.marker([o.lat, o.lng], { icon: pin })
          .bindTooltip(`${o.utility}: ${o.customersAffected} out (${o.etr})`, { direction: 'top' })
          .bindPopup(card, { className: 'fot-cam-popup', maxWidth: 300 })
          .addTo(groups.overlayGroup);
      });
    }
  }, [
    activeOverlays,
    forecastHour,
    incidents,
    ecccAlerts,
    plowVehicles,
    outageClusters,
    mosaicProduct,
    showGeometCoverage,
    resolvedStationId,
    activeRadarStationId,
    showStationRangeRing,
    effectiveStations,
    matchedRadarTimeline,
    stationStatusMap,
    decoderUrlOverride,
  ]);

  // Fetch and Render Spatial NWP Model Grid (HRDPS 2.5km / HRRR 3km / RAP 13km)
  const activeNwpItem = useMemo(
    () => (activeNwpProduct ? OVERLAY_CATALOG.find((o) => o.key === activeNwpProduct) || null : null),
    [activeNwpProduct]
  );

  const { activeNwpLevel, activeNwpSubMode } = useMemo(() => {
    if (!activeNwpItem) {
      return { activeNwpLevel: '850' as NwpLevelOption, activeNwpSubMode: 'default' };
    }
    const rawLevel = nwpLevelOverrides[activeNwpItem.key] || activeNwpItem.defaultLevel || '850';
    const rawSubMode =
      nwpSubModeOverrides[activeNwpItem.key] ||
      activeNwpItem.defaultWindow ||
      activeNwpItem.defaultSubMode ||
      'default';
    if (nwpModel === 'hrdps') {
      const normalized = normalizeHrdpsSelection(activeNwpItem.key, rawLevel, rawSubMode);
      return { activeNwpLevel: normalized.level, activeNwpSubMode: normalized.subMode };
    }
    return { activeNwpLevel: rawLevel, activeNwpSubMode: rawSubMode };
  }, [activeNwpItem, nwpLevelOverrides, nwpSubModeOverrides, nwpModel]);

  const binaryGribRequest = useMemo(
    () => getBinaryGribRequest(
      nwpModel,
      activeNwpProduct,
      activeNwpSubMode,
      forecastHour,
      formatGribRun(activeModelRunIso)
    ),
    [nwpModel, activeNwpProduct, activeNwpSubMode, forecastHour, activeModelRunIso]
  );
  const binaryGribKey = binaryGribRequest ? makeBinaryFrameCacheKey(binaryGribRequest) : null;
  const binaryGribSeriesKey = binaryGribRequest ? makeBinaryFrameSeriesKey(binaryGribRequest) : null;
  const displayedBinaryGribRaster =
    binaryGribSeriesKey && binaryGribRaster?.seriesKey === binaryGribSeriesKey
      ? binaryGribRaster.raster
      : null;
  const regionIdentityKey = `${nwpModel}|${activeNwpProduct || ''}|${activeNwpSubMode}|${activeNwpLevel}`;
  const isRegionEligible = Boolean(
    activeNwpProduct &&
    isGribModelId(nwpModel) &&
    regionFallbackKey !== regionIdentityKey
  );
  const regionRequestedRun = isGribModelId(nwpModel) ? formatGribRun(activeModelRunIso) : '';
  const activeRegionSpec = useMemo(() => {
    const map = mapRef.current;
    if (!isRegionEligible || !map) return null;
    return computeSnappedRegion(map);
  }, [isRegionEligible, mapViewportTick]);
  const preloadVariable =
    binaryGribRequest?.variable ??
    `${activeNwpProduct || ''}:${activeNwpSubMode}:${activeNwpLevel}`;
  const preloadSeriesIdentity = [
    nwpModel,
    regionRequestedRun || activeModelRunIso,
    activeNwpProduct || '',
    preloadVariable,
    activeNwpSubMode,
    activeNwpLevel,
  ].join('|');
  const preloadFocusHourRef = useRef({ identity: '', hour: forecastHour, started: false });
  if (preloadFocusHourRef.current.identity !== preloadSeriesIdentity) {
    preloadFocusHourRef.current = {
      identity: preloadSeriesIdentity,
      hour: forecastHour,
      started: false,
    };
  }
  const preloadFocusHour = preloadFocusHourRef.current.hour;
  const markActiveNwpFrameReady = (hour: number) => {
    if (!preloadFocusHourRef.current.started) {
      preloadFocusHourRef.current.hour = hour;
    }
    setPreloadActiveReadyIdentity(preloadSeriesIdentity);
  };
  const regionMinHour =
    (nwpModel === 'hrdps' &&
      activeNwpProduct &&
      isHrdpsMinHour1Product(activeNwpProduct, activeNwpSubMode)) ||
    (activeNwpProduct === 'slrQpf' && activeNwpSubMode === 'total')
      ? 1
      : 0;
  const regionForecastSlots = timelineSlots.filter((hour) => hour > 0 && hour >= regionMinHour);

  const buildRegionUrl = (spec: SnappedRegionSpec, hour: number): string => {
    const params = new URLSearchParams({
      model: nwpModel,
      product: activeNwpProduct || '',
      subMode: activeNwpSubMode,
      level: activeNwpLevel,
      hour: String(hour),
      south: String(spec.south),
      west: String(spec.west),
      north: String(spec.north),
      east: String(spec.east),
      width: String(spec.width),
      renderVersion: REGION_FRAME_RENDER_VERSION,
    });
    if (regionRequestedRun) params.set('run', regionRequestedRun);
    return `/api/frames/region.png?${params.toString()}`;
  };

  const staticActive = isRegionEligible;
  const staticActiveUrl =
    isRegionEligible && activeRegionSpec ? buildRegionUrl(activeRegionSpec, forecastHour) : null;
  activeStaticUrlRef.current = staticActiveUrl;
  const hasActiveStaticFrame = Boolean(
    staticActiveUrl && staticBitmapCacheRef.current.has(staticActiveUrl)
  );
  const staticManifestMatches = Boolean(isRegionEligible && activeRegionSpec);

  const hasActiveBinaryGrib = Boolean(
    hasActiveStaticFrame || (binaryGribKey && binaryGribRaster?.key === binaryGribKey),
  );

  const cacheStaticBitmap = (
    url: string,
    bitmap: StaticFrameBitmap,
    bounds?: StaticFrameBounds,
    meta?: { title: string; unit: string; legendStops: NwpGridResponse['legendStops'] } | null,
  ) => {
    const cache = staticBitmapCacheRef.current;
    const prev = cache.get(url);
    if (prev && prev !== bitmap) {
      cache.delete(url);
      if (url !== activeStaticUrlRef.current && typeof ImageBitmap !== 'undefined' && prev instanceof ImageBitmap) {
        try { prev.close(); } catch { /* ignore */ }
      }
    }
    cache.delete(url);
    cache.set(url, bitmap);
    if (bounds) regionBoundsCacheRef.current.set(url, bounds);
    if (meta) regionMetaCacheRef.current.set(url, meta);
    if (cache.size > MAX_STATIC_BITMAP_CACHE) {
      for (const [oldUrl, oldBmp] of Array.from(cache.entries())) {
        if (cache.size <= MAX_STATIC_BITMAP_CACHE) break;
        if (oldUrl === activeStaticUrlRef.current) continue;
        cache.delete(oldUrl);
        regionBoundsCacheRef.current.delete(oldUrl);
        regionMetaCacheRef.current.delete(oldUrl);
        if (typeof ImageBitmap !== 'undefined' && oldBmp instanceof ImageBitmap) {
          try { oldBmp.close(); } catch { /* ignore */ }
        }
      }
    }
  };

  const cacheNwpHourResult = (cacheKey: string, data: NwpGridResponse) => {
    const gridMap = nwpGridCacheRef.current;
    if (gridMap.size >= 260 && !gridMap.has(cacheKey)) {
      const oldestKey = gridMap.keys().next().value;
      if (oldestKey) gridMap.delete(oldestKey);
    }
    gridMap.delete(cacheKey);
    gridMap.set(cacheKey, data);
  };

  const cacheBinaryFrameResult = (cacheKey: string, raster: NwpRasterGrid) => {
    const cache = binaryGribCacheRef.current;
    const previous = cache.get(cacheKey);
    if (previous) {
      binaryGribCacheBytesRef.current -= previous.values.byteLength;
      cache.delete(cacheKey);
    }
    cache.set(cacheKey, raster);
    binaryGribCacheBytesRef.current += raster.values.byteLength;
    while (binaryGribCacheBytesRef.current > MAX_BINARY_FRAME_CACHE_BYTES && cache.size > 1) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest) binaryGribCacheBytesRef.current -= oldest.values.byteLength;
    }
  };

  const fetchBinaryFrameBuffer = (
    cacheKey: string,
    request: BinaryGribRequest,
    signal: AbortSignal,
    priority: 'high' | 'low',
  ) =>
    shareInFlightTask(binaryFrameFetchesRef.current, cacheKey, signal, async (sharedSignal) => {
      const cachedBuffer = await browserFrameCache.get(`grib:${cacheKey}`, NWP_IDB_TTL_MS);
      if (sharedSignal.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      if (cachedBuffer) {
        logNwpPreload(
          'cache',
          request.model,
          request.run,
          request.hour,
          request.variable
        );
        return cachedBuffer;
      }

      const params = new URLSearchParams({
        model: request.model,
        variable: request.variable,
        level: request.level,
        hour: String(request.hour),
        product: request.product,
        subMode: request.subMode,
        raster: '1m',
      });
      if (request.forecast) params.set('forecast', request.forecast);
      params.set('run', request.run);
      if (priority === 'low') params.set('prefetch', '1');

      const response = await fetchWithPriority(
        `/api/grib/grid?${params.toString()}`,
        { signal: sharedSignal },
        priority
      );
      if (!response.ok) {
        const error = (await response.json()) as {
          error?: string;
          unavailable?: boolean;
          reason?: string;
          classification?: string;
        };
        const requestError = new Error(
          error.reason || error.error || `Binary GRIB request failed (${response.status}).`
        ) as Error & { unavailable?: boolean; classification?: string };
        requestError.unavailable = Boolean(error.unavailable || response.status === 404);
        requestError.classification = error.classification;
        throw requestError;
      }

      const buffer = await response.arrayBuffer();
      if (sharedSignal.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      browserFrameCache.setBackground(`grib:${cacheKey}`, buffer);
      return buffer;
    });

  const getCachedBinaryFrame = (cacheKey: string): NwpRasterGrid | undefined => {
    const cache = binaryGribCacheRef.current;
    const raster = cache.get(cacheKey);
    if (raster) {
      cache.delete(cacheKey);
      cache.set(cacheKey, raster);
    }
    return raster;
  };

  const loadBinaryFrameRaster = (
    cacheKey: string,
    request: BinaryGribRequest,
    signal: AbortSignal,
    priority: 'high' | 'low',
  ): Promise<NwpRasterGrid> => {
    const alreadyLoading = binaryFrameRasterTasksRef.current.has(cacheKey);
    logNwpPreload(
      alreadyLoading ? 'in-flight' : 'start',
      request.model,
      request.run,
      request.hour,
      request.variable
    );
    return shareInFlightTask(
      binaryFrameRasterTasksRef.current,
      cacheKey,
      signal,
      async (sharedSignal) => {
        const buffer = await fetchBinaryFrameBuffer(cacheKey, request, sharedSignal, priority);
        const raster = await decodeBinaryGribRasterInWorker(
          cacheKey,
          buffer,
          getBinaryRasterStyle(request),
          request.variable
        );
        if (sharedSignal.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        if (!raster) throw new Error('Frame projection is not supported by the map renderer.');
        cacheBinaryFrameResult(cacheKey, raster);
        return raster;
      }
    ).then(
      (raster) => {
        logNwpPreload('complete', request.model, request.run, request.hour, request.variable);
        return raster;
      },
      (error: unknown) => {
        logNwpPreload(
          error instanceof DOMException && error.name === 'AbortError' ? 'abort' : 'fail',
          request.model,
          request.run,
          request.hour,
          request.variable
        );
        throw error;
      }
    );
  };

  const loadNwpGridFrame = (
    cacheKey: string,
    hour: number,
    signal: AbortSignal,
    priority: 'high' | 'low',
  ): Promise<NwpGridResponse> => {
    const init = formatGribRun(activeModelRunIso) || activeModelRunIso;
    const alreadyLoading = nwpGridFrameTasksRef.current.has(cacheKey);
    logNwpPreload(
      alreadyLoading ? 'in-flight' : 'start',
      nwpModel,
      init,
      hour,
      preloadVariable
    );
    return shareInFlightTask(
      nwpGridFrameTasksRef.current,
      cacheKey,
      signal,
      async (sharedSignal) => {
        const stored = await browserFrameCache.get(`nwp:${cacheKey}`, NWP_IDB_TTL_MS);
        if (sharedSignal.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }

        let data: NwpGridResponse;
        if (stored) {
          logNwpPreload('cache', nwpModel, init, hour, preloadVariable);
          data = decodeNwpGridBinary(stored);
        } else {
          const params = new URLSearchParams({
            model: nwpModel,
            product: activeNwpProduct || '',
            hour: String(hour),
            level: activeNwpLevel,
            subMode: activeNwpSubMode,
            format: 'bin',
          });
          if (isGribModelId(nwpModel)) {
            const run = formatGribRun(activeModelRunIso);
            if (run) params.set('run', run);
          }
          if (priority === 'low') params.set('prefetch', '1');
          const response = await fetchWithPriority(
            `/api/nwp/grid?${params.toString()}`,
            { signal: sharedSignal },
            priority
          );
          if (!response.ok) {
            const error = (await response.json()) as {
              error?: string;
              unavailable?: boolean;
              reason?: string;
              classification?: string;
            };
            const requestError = new Error(
              error.reason || error.error || `Frame prefetch failed (${response.status}).`
            ) as Error & { unavailable?: boolean; classification?: string };
            requestError.unavailable = Boolean(error.unavailable || response.status === 404);
            requestError.classification = error.classification;
            throw requestError;
          }

          const contentType = response.headers.get('content-type') || '';
          if (contentType.includes('application/vnd.fot.nwp-grid')) {
            const buffer = await response.arrayBuffer();
            if (sharedSignal.aborted) {
              throw new DOMException('The operation was aborted.', 'AbortError');
            }
            data = decodeNwpGridBinary(buffer);
            browserFrameCache.setBackground(`nwp:${cacheKey}`, buffer);
          } else {
            data = (await response.json()) as NwpGridResponse & {
              unavailable?: boolean;
              reason?: string;
            };
            if (data.unavailable) {
              const requestError = new Error(data.reason || 'NWP grid unavailable.') as Error & {
                unavailable?: boolean;
              };
              requestError.unavailable = true;
              throw requestError;
            }
          }
        }
        cacheNwpHourResult(cacheKey, data);
        return data;
      }
    ).then(
      (data) => {
        logNwpPreload('complete', nwpModel, init, hour, preloadVariable);
        return data;
      },
      (error: unknown) => {
        logNwpPreload(
          error instanceof DOMException && error.name === 'AbortError' ? 'abort' : 'fail',
          nwpModel,
          init,
          hour,
          preloadVariable
        );
        throw error;
      }
    );
  };

  const loadStaticRegionFrame = (
    url: string,
    fallbackBounds: StaticFrameBounds,
    signal: AbortSignal,
    priority: 'high' | 'low',
    hour: number,
  ): Promise<StaticRegionFrameResult> => {
    const init = regionRequestedRun || activeModelRunIso;
    const variable = `${activeNwpProduct || ''}:${activeNwpSubMode}:${activeNwpLevel}`;
    const alreadyLoading = staticRegionFrameTasksRef.current.has(url);
    logNwpPreload(alreadyLoading ? 'in-flight' : 'start', nwpModel, init, hour, variable);
    return shareInFlightTask(
      staticRegionFrameTasksRef.current,
      url,
      signal,
      async (sharedSignal) => {
        const response = await fetchWithPriority(url, { signal: sharedSignal }, priority);
        if (response.status === 404) {
          const payload = (await response.json().catch(() => ({}))) as {
            reason?: string;
            classification?: string;
          };
          const error = new Error(payload.reason || `Frame F${String(hour).padStart(3, '0')} is unavailable.`) as StaticRegionFrameError;
          error.status = 404;
          error.reason = payload.reason;
          error.classification = payload.classification;
          throw error;
        }
        if (!response.ok) {
          throw new Error(`Region frame request failed (${response.status}).`);
        }
        const bounds = parseStaticFrameBounds(response, fallbackBounds);
        const meta = parseStaticFrameMeta(response);
        const bitmap = await decodeStaticBitmapBlob(await response.blob());
        if (sharedSignal.aborted) {
          if (typeof ImageBitmap !== 'undefined' && bitmap instanceof ImageBitmap) {
            bitmap.close();
          }
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        cacheStaticBitmap(url, bitmap, bounds, meta);
        return { bitmap, bounds, meta };
      }
    ).then(
      (frame) => {
        logNwpPreload('complete', nwpModel, init, hour, variable);
        return frame;
      },
      (error: unknown) => {
        logNwpPreload(
          error instanceof DOMException && error.name === 'AbortError' ? 'abort' : 'fail',
          nwpModel,
          init,
          hour,
          variable
        );
        throw error;
      }
    );
  };

  // Immediate active-hour fetch / cache read
  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;

    if (!activeNwpProduct) {
      if (groups.nwpShadeOverlay && map.hasLayer(groups.nwpShadeOverlay)) {
        map.removeLayer(groups.nwpShadeOverlay);
      }
      groups.nwpVectorGroup.clearLayers();
      nwpVectorRenderRef.current = { grid: null, product: null, model: null };
      setNwpGrid(null);
      setNwpUnavailableInfo(null);
      setNwpPreloadProgress(null);
      return;
    }

    if (binaryGribRequest || staticActive) {
      setNwpGrid(null);
      setNwpUnavailableInfo(null);
      if (!staticActive) setNwpLoading(false);
      return;
    }

    const cacheKey = makeNwpFrameCacheKey(
      nwpModel,
      activeModelRunIso,
      activeNwpProduct,
      forecastHour,
      activeNwpLevel,
      activeNwpSubMode
    );
    const cached = nwpGridCacheRef.current.get(cacheKey);
    if (cached) {
      nwpGridCacheRef.current.delete(cacheKey);
      nwpGridCacheRef.current.set(cacheKey, cached);
      logNwpPreload(
        'cache',
        nwpModel,
        formatGribRun(activeModelRunIso) || activeModelRunIso,
        forecastHour,
        preloadVariable
      );
      setNwpGrid(cached);
      setNwpStatus(cached.source);
      setNwpError('');
      setNwpUnavailableInfo(null);
      setNwpLoading(false);
      markActiveNwpFrameReady(forecastHour);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setNwpLoading(true);
    setNwpError('');
    setNwpUnavailableInfo(null);

    (async () => {
      try {
        const data = await loadNwpGridFrame(cacheKey, forecastHour, controller.signal, 'high');
        if (cancelled || controller.signal.aborted) return;
        setNwpGrid(data);
        setNwpStatus(data.source || 'Live');
        setNwpUnavailableInfo(null);
        markActiveNwpFrameReady(forecastHour);
      } catch (error: unknown) {
        if (!cancelled && !(error instanceof DOMException && error.name === 'AbortError')) {
          setNwpGrid(null);
          setNwpStatus('Unavailable');
          const msg = error instanceof Error ? error.message : String(error);
          setNwpError(msg);
          const typed = error as { unavailable?: boolean; classification?: string } | null;
          if (typed?.unavailable) {
            setNwpUnavailableInfo({ reason: msg, classification: typed.classification });
          } else {
            setNwpUnavailableInfo(null);
            console.error('NWP grid request failed:', error);
          }
        }
      } finally {
        if (!cancelled) setNwpLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    nwpModel,
    activeNwpProduct,
    forecastHour,
    activeNwpLevel,
    activeNwpSubMode,
    activeModelRunIso,
    binaryGribRequest,
    staticActive,
    preloadSeriesIdentity,
  ]);

  // Cropped viewport smooth PNG overlay + bounded adjacent-hour [+1,+2,+3,-1] ImageBitmap LRU prefetcher
  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;

    if (!isRegionEligible || !activeNwpProduct) {
      if (groups.staticFrameLayer) {
        groups.staticFrameLayer.setFrame(null, null);
        if (map.hasLayer(groups.staticFrameLayer)) {
          map.removeLayer(groups.staticFrameLayer);
        }
      }
      if (!activeNwpProduct) setRegionMeta(null);
      return;
    }

    const region = activeRegionSpec || computeSnappedRegion(map);
    const activeUrl = buildRegionUrl(region, forecastHour);
    const minHour = regionMinHour;
    const frameOpacity = activeNwpProduct === 'ptypeComposite' ? 1 : nwpOpacity;

    const showBitmap = (bitmap: StaticFrameBitmap, bounds: StaticFrameBounds) => {
      if (!groups.staticFrameLayer) {
        groups.staticFrameLayer = new StaticFrameBitmapLayer('nwpShadePane', frameOpacity);
      }
      if (!map.hasLayer(groups.staticFrameLayer)) {
        groups.staticFrameLayer.addTo(map);
      }
      groups.staticFrameLayer.setOpacity(frameOpacity);
      groups.staticFrameLayer.setFrame(bitmap, bounds);
      groups.nwpShaderLayer?.setGrid(null);
      if (groups.nwpShadeOverlay && map.hasLayer(groups.nwpShadeOverlay)) {
        map.removeLayer(groups.nwpShadeOverlay);
      }
      if (groups.nwpWmsLayer && map.hasLayer(groups.nwpWmsLayer)) {
        map.removeLayer(groups.nwpWmsLayer);
      }
      groups.nwpVectorGroup.clearLayers();
      nwpVectorRenderRef.current = { grid: null, product: null, model: null };
    };

    const controller = new AbortController();
    let cancelled = false;

    const cached = staticBitmapCacheRef.current.get(activeUrl);
    if (cached) {
      staticBitmapCacheRef.current.delete(activeUrl);
      staticBitmapCacheRef.current.set(activeUrl, cached);
      const cachedBounds = regionBoundsCacheRef.current.get(activeUrl) || region.bounds;
      const cachedMeta = regionMetaCacheRef.current.get(activeUrl) || null;
      if (cachedMeta) setRegionMeta(cachedMeta);
      showBitmap(cached, cachedBounds);
      setNwpLoading(false);
      setNwpStatus('Live');
      setNwpError('');
      setNwpUnavailableInfo(null);
      logNwpPreload(
        'cache',
        nwpModel,
        regionRequestedRun || activeModelRunIso,
        forecastHour,
        `${activeNwpProduct}:${activeNwpSubMode}:${activeNwpLevel}`
      );
      markActiveNwpFrameReady(forecastHour);
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    if (forecastHour < minHour) {
      setNwpLoading(false);
      setNwpStatus('Unavailable');
      setNwpUnavailableInfo({ reason: `This product begins at F${String(minHour).padStart(3, '0')}.` });
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    setNwpLoading(true);
    setNwpError('');

    (async () => {
      try {
        const frame = await loadStaticRegionFrame(
          activeUrl,
          region.bounds,
          controller.signal,
          'high',
          forecastHour
        );
        if (cancelled || controller.signal.aborted) return;
        if (frame.meta) setRegionMeta(frame.meta);
        showBitmap(frame.bitmap, frame.bounds);
        setStaticBitmapTick((t) => t + 1);
        setNwpLoading(false);
        setNwpStatus('Live');
        setNwpError('');
        setNwpUnavailableInfo(null);
        markActiveNwpFrameReady(forecastHour);
      } catch (err) {
        const frameError = err as StaticRegionFrameError;
        if (
          !cancelled &&
          frameError.status === 404 &&
          frameError.classification === 'REGION_UNSUPPORTED'
        ) {
          setRegionFallbackKey(regionIdentityKey);
        } else if (!cancelled && frameError.status === 404) {
          setNwpLoading(false);
          setNwpStatus('Unavailable');
          setNwpUnavailableInfo({
            reason:
              frameError.reason ||
              `Frame F${String(forecastHour).padStart(3, '0')} is unavailable for this run.`,
            classification: frameError.classification,
          });
        } else if (!cancelled && !(err instanceof DOMException && err.name === 'AbortError')) {
          setNwpLoading(false);
          setNwpStatus('Unavailable');
          setNwpError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    isRegionEligible,
    nwpModel,
    activeNwpProduct,
    activeNwpSubMode,
    activeNwpLevel,
    regionIdentityKey,
    regionRequestedRun,
    activeRegionSpec?.key,
    regionMinHour,
    forecastHour,
    activeModelRunIso,
  ]);

  useEffect(() => {
    if (!binaryGribRequest || !binaryGribKey || staticActive) {
      setBinaryGribRaster(null);
      return;
    }

    const cached = getCachedBinaryFrame(binaryGribKey);
    if (cached) {
      setBinaryGribRaster({
        key: binaryGribKey,
        seriesKey: makeBinaryFrameSeriesKey(binaryGribRequest),
        raster: cached,
      });
      logNwpPreload(
        'cache',
        binaryGribRequest.model,
        binaryGribRequest.run,
        binaryGribRequest.hour,
        binaryGribRequest.variable
      );
      setNwpStatus('Live');
      setNwpError('');
      setNwpLoading(false);
      markActiveNwpFrameReady(binaryGribRequest.hour);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setNwpLoading(true);
    setNwpError('');

    (async () => {
      try {
        const raster = await loadBinaryFrameRaster(
          binaryGribKey,
          binaryGribRequest,
          controller.signal,
          'high'
        );
        if (cancelled || controller.signal.aborted) return;
        setBinaryGribRaster({
          key: binaryGribKey,
          seriesKey: makeBinaryFrameSeriesKey(binaryGribRequest),
          raster,
        });
        setNwpStatus('Live');
        setNwpError('');
        setNwpUnavailableInfo(null);
        markActiveNwpFrameReady(binaryGribRequest.hour);
      } catch (error: unknown) {
        if (!cancelled && !(error instanceof DOMException && error.name === 'AbortError')) {
          setNwpStatus('Unavailable');
          const msg = error instanceof Error ? error.message : String(error);
          setNwpError(msg);
          const typed = error as { unavailable?: boolean; classification?: string } | null;
          if (typed?.unavailable) {
            setNwpUnavailableInfo({ reason: msg, classification: typed.classification });
          }
        }
      } finally {
        if (!cancelled) setNwpLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [binaryGribKey, binaryGribRequest, staticActive, preloadSeriesIdentity]);

  // Start one bounded series queue after the active frame is rendered.
  useEffect(() => {
    if (!activeNwpProduct) {
      setNwpPreloadProgress(null);
      return;
    }

    const forecastSlots = timelineSlots.filter((hour) => hour > 0 && hour >= regionMinHour);
    if (preloadActiveReadyIdentity !== preloadSeriesIdentity) {
      setNwpPreloadProgress({ ready: 0, total: forecastSlots.length, failed: 0 });
      return;
    }

    let cancelled = false;
    let nextPreloadIndex = 0;
    const controller = new AbortController();
    const region = staticActive
      ? activeRegionSpec || (mapRef.current ? computeSnappedRegion(mapRef.current) : null)
      : null;
    const activeHour = preloadFocusHour;
    const preloadHours = getNwpPreloadHours(forecastSlots, activeHour);
    const failedHours = new Set<number>();
    const readyHours = new Set<number>();
    const requestForHour = (hour: number) =>
      getBinaryGribRequest(
        nwpModel,
        activeNwpProduct,
        activeNwpSubMode,
        hour,
        formatGribRun(activeModelRunIso)
      );
    const keyForHour = (hour: number) => {
      const request = requestForHour(hour);
      return request
        ? makeBinaryFrameCacheKey(request)
        : makeNwpFrameCacheKey(
            nwpModel,
            activeModelRunIso,
            activeNwpProduct,
            hour,
            activeNwpLevel,
            activeNwpSubMode
          );
    };
    const urlForHour = (hour: number) =>
      region ? buildRegionUrl(region, hour) : '';
    const isCached = (hour: number) => {
      if (staticActive) return Boolean(urlForHour(hour) && staticBitmapCacheRef.current.has(urlForHour(hour)));
      const request = requestForHour(hour);
      return request
        ? Boolean(getCachedBinaryFrame(keyForHour(hour)))
        : nwpGridCacheRef.current.has(keyForHour(hour));
    };
    const countReady = () => {
      forecastSlots.forEach((hour) => {
        if (isCached(hour)) readyHours.add(hour);
      });
      return readyHours.size;
    };
    const updateProgress = () => {
      if (!cancelled) {
        setNwpPreloadProgress({
          ready: countReady(),
          total: forecastSlots.length,
          failed: failedHours.size,
        });
      }
    };

    preloadFocusHourRef.current.started = true;
    setNwpPreloadProgress({
      ready: countReady(),
      total: forecastSlots.length,
      failed: failedHours.size,
    });

    const preloadFrame = async (hour: number) => {
      const request = requestForHour(hour);
      const key = keyForHour(hour);
      try {
        if (staticActive) {
          if (!region) throw new Error('Map region is unavailable for frame prefetch.');
          await loadStaticRegionFrame(
            urlForHour(hour),
            region.bounds,
            controller.signal,
            'low',
            hour
          );
        } else if (request) {
          await loadBinaryFrameRaster(key, request, controller.signal, 'low');
        } else {
          await loadNwpGridFrame(key, hour, controller.signal, 'low');
        }
        if (cancelled) return;
        readyHours.add(hour);
        failedHours.delete(hour);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          logNwpPreload(
            'abort',
            nwpModel,
            regionRequestedRun || activeModelRunIso,
            hour,
            request?.variable || preloadVariable
          );
        } else {
          failedHours.add(hour);
          const failure = error as StaticRegionFrameError;
          if (failure.classification === 'REGION_UNSUPPORTED') {
            setRegionFallbackKey(regionIdentityKey);
          }
          if (import.meta.env.DEV) {
            console.debug(`Model frame F${String(hour).padStart(3, '0')} preload failed:`, error);
          }
        }
      } finally {
        updateProgress();
      }
    };

    const runWorker = async () => {
      while (!cancelled) {
        const hour = preloadHours[nextPreloadIndex++];
        if (hour === undefined) return;
        if (isCached(hour)) {
          logNwpPreload(
            'cache',
            nwpModel,
            regionRequestedRun || activeModelRunIso,
            hour,
            requestForHour(hour)?.variable || preloadVariable
          );
          readyHours.add(hour);
          updateProgress();
          continue;
        }
        await preloadFrame(hour);
      }
    };

    void Promise.all(
      Array.from(
        { length: Math.min(MAX_BACKGROUND_NWP_PREFETCHES, preloadHours.length) },
        runWorker
      )
    );

    return () => {
      cancelled = true;
      controller.abort();
      preloadHours.slice(nextPreloadIndex).forEach((hour) => {
        logNwpPreload(
          'abort',
          nwpModel,
          regionRequestedRun || activeModelRunIso,
          hour,
          requestForHour(hour)?.variable || preloadVariable
        );
      });
    };
  }, [preloadSeriesIdentity, preloadActiveReadyIdentity]);

  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;

    const clearWmsOverlay = () => {
      if (groups.nwpWmsLayer && map.hasLayer(groups.nwpWmsLayer)) {
        map.removeLayer(groups.nwpWmsLayer);
      }
      groups.nwpWmsLayer = null;
      groups.nwpWmsKey = '';
    };

    if (staticManifestMatches && staticActiveUrl && staticBitmapCacheRef.current.has(staticActiveUrl)) {
      if (groups.nwpShadeOverlay && map.hasLayer(groups.nwpShadeOverlay)) {
        map.removeLayer(groups.nwpShadeOverlay);
      }
      groups.nwpShaderLayer?.setGrid(null);
      clearWmsOverlay();
      groups.nwpVectorGroup.clearLayers();
      nwpVectorRenderRef.current = { grid: null, product: null, model: null };
      return;
    }

    const activeBinaryRaster = displayedBinaryGribRaster;
    if (!activeNwpProduct || (!nwpGrid && !activeBinaryRaster)) {
      if (groups.nwpShadeOverlay && map.hasLayer(groups.nwpShadeOverlay)) {
        map.removeLayer(groups.nwpShadeOverlay);
      }
      groups.nwpShaderLayer?.setGrid(null);
      clearWmsOverlay();
      groups.nwpVectorGroup.clearLayers();
      nwpVectorRenderRef.current = { grid: null, product: null, model: null };
      return;
    }

    // Live WMS / XYZ Tile overlay for GOES Satellite, MRMS Composite, or NOHRSC Snowfall
    const wmsSpec =
      nwpGrid?.wmsOverlay ||
      (nwpModel === 'nohrsc' && activeNwpProduct === 'snowDepth'
        ? { url: '/api/satellite/wms?provider=nohrsc', layers: '0', opacity: 0.8 }
        : undefined);

    if (wmsSpec) {
      const targetKey = wmsSpec.tileUrlTemplate || `${wmsSpec.url}|${wmsSpec.layers}`;
      if (groups.nwpWmsKey !== targetKey) {
        clearWmsOverlay();
        if (wmsSpec.tileUrlTemplate) {
          groups.nwpWmsLayer = L.tileLayer(wmsSpec.tileUrlTemplate, {
            pane: 'nwpShadePane',
            opacity: (wmsSpec.opacity ?? 0.8) * nwpOpacity,
            maxNativeZoom: 9,
            maxZoom: 19,
          });
        } else {
          groups.nwpWmsLayer = L.tileLayer.wms(wmsSpec.url, {
            layers: wmsSpec.layers,
            format: 'image/png',
            transparent: true,
            version: '1.1.1',
            pane: 'nwpShadePane',
            opacity: (wmsSpec.opacity ?? 0.8) * nwpOpacity,
            maxZoom: 19,
          });
        }
        groups.nwpWmsKey = targetKey;
      }
      if (groups.nwpWmsLayer && !map.hasLayer(groups.nwpWmsLayer)) {
        groups.nwpWmsLayer.addTo(map);
      }
    } else {
      clearWmsOverlay();
    }

    const shadeAlpha =
      activeNwpProduct === 'ptypeComposite'
        ? 1
        : wmsSpec
          ? nwpOpacity * 0.25
          : nwpOpacity;
    let raster = activeBinaryRaster;
    if (!raster && nwpGrid) {
      raster = nwpRasterCacheRef.current.get(nwpGrid) || nwpResponseToRaster(nwpGrid);
      nwpRasterCacheRef.current.set(nwpGrid, raster);
    }
    if (!raster) return;

    if (!groups.nwpShaderLayer) {
      groups.nwpShaderLayer = new WebGlNwpGridLayer('nwpShadePane', shadeAlpha);
    }
    groups.nwpShaderLayer.setGrid(raster);
    groups.nwpShaderLayer.setOpacity(shadeAlpha);
    if (!map.hasLayer(groups.nwpShaderLayer)) groups.nwpShaderLayer.addTo(map);

    if (groups.nwpShaderLayer.isSupported()) {
      if (groups.nwpShadeOverlay && map.hasLayer(groups.nwpShadeOverlay)) {
        map.removeLayer(groups.nwpShadeOverlay);
      }
    } else if (nwpGrid) {
      const viewBounds = map.getBounds();
      const mapSize = map.getSize();
      const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
      const renderKey = [
        mapSize.x,
        mapSize.y,
        pixelRatio,
        viewBounds.getSouth(),
        viewBounds.getWest(),
        viewBounds.getNorth(),
        viewBounds.getEast(),
      ].join('|');
      let rendered = nwpCanvasCacheRef.current.get(nwpGrid);
      if (!rendered || rendered.key !== renderKey) {
        rendered = { key: renderKey, ...buildNwpCanvasDataUrl(nwpGrid, map) };
        nwpCanvasCacheRef.current.set(nwpGrid, rendered);
      }
      const { dataUrl, bounds } = rendered;
      if (dataUrl) {
        const llBounds = L.latLngBounds(bounds[0], bounds[1]);
        if (!groups.nwpShadeOverlay) {
          groups.nwpShadeOverlay = L.imageOverlay(dataUrl, llBounds, {
            pane: 'nwpShadePane',
            opacity: shadeAlpha,
            interactive: false,
          });
        } else {
          groups.nwpShadeOverlay.setBounds(llBounds);
          groups.nwpShadeOverlay.setUrl(dataUrl);
          groups.nwpShadeOverlay.setOpacity(shadeAlpha);
        }
        if (!map.hasLayer(groups.nwpShadeOverlay)) groups.nwpShadeOverlay.addTo(map);
      }
    } else if (groups.nwpShadeOverlay && map.hasLayer(groups.nwpShadeOverlay)) {
      map.removeLayer(groups.nwpShadeOverlay);
    }

    if (nwpGrid) {
      const vectorRender = nwpVectorRenderRef.current;
      if (
        vectorRender.grid !== nwpGrid ||
        vectorRender.product !== activeNwpProduct ||
        vectorRender.model !== nwpModel
      ) {
        renderNwpVectorFeatures(nwpGrid, groups.nwpVectorGroup, 'nwpVectorPane');
        nwpVectorRenderRef.current = {
          grid: nwpGrid,
          product: activeNwpProduct,
          model: nwpModel,
        };
      }
    } else {
      groups.nwpVectorGroup.clearLayers();
      nwpVectorRenderRef.current = { grid: null, product: null, model: null };
    }
  }, [
    activeNwpProduct,
    binaryGribKey,
    binaryGribRaster,
    displayedBinaryGribRaster,
    nwpGrid,
    nwpModel,
    mapViewportTick,
    nwpOpacity,
    staticManifestMatches,
    staticActiveUrl,
    staticBitmapTick,
  ]);

  // Adjust shading opacity without rebuilding the viewport-resolution raster
  useEffect(() => {
    const shadeAlpha =
      activeNwpProduct === 'ptypeComposite'
        ? 1
        : nwpGrid?.wmsOverlay || (nwpModel === 'nohrsc' && activeNwpProduct === 'snowDepth')
          ? nwpOpacity * 0.25
          : nwpOpacity;
    layersRef.current?.nwpShadeOverlay?.setOpacity(shadeAlpha);
    layersRef.current?.nwpShaderLayer?.setOpacity(shadeAlpha);
    layersRef.current?.staticFrameLayer?.setOpacity(shadeAlpha);
    const wms = layersRef.current?.nwpWmsLayer as L.TileLayer | null;
    wms?.setOpacity?.(nwpOpacity);
  }, [nwpOpacity, nwpGrid, nwpModel, activeNwpProduct]);

  // Render Live Customizable Surface Observations (Mesonet) Plots with Interactive Station Density & Auto-Declutter
  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;
    groups.mesonetGroup.clearLayers();
    if (!activeOverlays.surfaceObs || surfaceStations.length === 0) {
      setMesonetVisibleCount(0);
      return;
    }

    const MAJOR_ICAO_HUBS = new Set([
      'CYYZ', 'CYOW', 'CYUL', 'CYVR', 'CYYC', 'CYWG', 'CYHZ', 'CYYT', 'CYXU', 'CYHM',
      'KBUF', 'KDTW', 'KORD', 'KJFK', 'KLGA', 'KEWR', 'KATL', 'KDFW', 'KDEN', 'KSEA',
      'KMSP', 'KBOS', 'KCLE', 'KPIT', 'KIAD', 'KROC', 'KSYR', 'KGRB', 'KDLH',
    ]);

    const bounds = map.getBounds().pad(0.2);
    const zoom = map.getZoom();
    // Scale spacing from density (20% Sparse -> 100% All) and zoom when Auto-Declutter is enabled
    const densityFactor = Math.max(0.25, 1.48 - ((mesonetDensity - 20) / 80) * 1.18);
    const baseDx = mesonetAutoDeclutter
      ? zoom <= 5
        ? 82
        : zoom <= 7
        ? 66
        : zoom <= 9
        ? 48
        : 28
      : 38;
    const baseDy = mesonetAutoDeclutter
      ? zoom <= 5
        ? 46
        : zoom <= 7
        ? 38
        : zoom <= 9
        ? 29
        : 18
      : 22;

    const minDx = mesonetDensity >= 98 && !mesonetAutoDeclutter ? 8 : Math.round(baseDx * densityFactor);
    const minDy = mesonetDensity >= 98 && !mesonetAutoDeclutter ? 6 : Math.round(baseDy * densityFactor);

    const scoreStation = (st: MesonetStationObs): number => {
      let score = 0;
      if (MAJOR_ICAO_HUBS.has(st.id)) score += 60;
      else if (/^[KC][A-Z0-9]{3}$/.test(st.id)) score += 36;
      if (st.network === 'ECCC') score += 18;
      else if (st.network === 'NWS') score += 14;
      else if (st.network === 'RWIS') score += 6;

      const wx = (st.presentWx || '').toLowerCase();
      if (/snow|freezing|ice|squall|blizzard|thunder|fog/.test(wx)) score += 28;
      else if (/rain|mist|drizzle|haze/.test(wx)) score += 12;
      if (typeof st.windKmh === 'number') score += Math.min(10, st.windKmh / 10);
      return score;
    };

    const candidates = surfaceStations
      .filter(
        (st) =>
          (mesonetNetworkFilter === 'ALL' || st.network === mesonetNetworkFilter) &&
          bounds.contains([st.lat, st.lng])
      )
      .sort((a, b) => scoreStation(b) - scoreStation(a));

    const placedPts: Array<{ x: number; y: number }> = [];
    const visibleStations: MesonetStationObs[] = [];

    for (const st of candidates) {
      const pt = map.latLngToContainerPoint([st.lat, st.lng]);
      let overlaps = false;
      for (let i = 0; i < placedPts.length; i++) {
        if (Math.abs(pt.x - placedPts[i].x) < minDx && Math.abs(pt.y - placedPts[i].y) < minDy) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        placedPts.push({ x: pt.x, y: pt.y });
        visibleStations.push(st);
      }
    }

    setMesonetVisibleCount(visibleStations.length);

    visibleStations.forEach((st) => {
      const html = buildMesonetPlotHtml(st, mesonetFields);
      const icon = L.divIcon({
        className: 'fot-mesonet-plot',
        html,
        iconSize: [72, 44],
        iconAnchor: [36, 22],
      });
      const m = L.marker([st.lat, st.lng], { icon });
      m.bindTooltip(
        `${st.id} · ${st.name} (${st.network}) — ${
          st.tempC !== null ? `${st.tempC.toFixed(1)}°C` : '—'
        } · Click for trends`,
        { direction: 'top', offset: [0, -14] }
      );
      m.on('click', () => {
        setSelectedMesonetStation(st);
      });
      m.addTo(groups.mesonetGroup);
    });
  }, [
    activeOverlays.surfaceObs,
    surfaceStations,
    mesonetFields,
    mesonetNetworkFilter,
    mesonetDensity,
    mesonetAutoDeclutter,
    mapViewportTick,
  ]);

  // Render Active Single-Station Radar: Prefer 250 m WebGL Polar Sweep, with honest 1 km WMS/PNG Fallback when offline
  useEffect(() => {
    const map = mapRef.current;
    const groups = layersRef.current;
    if (!map || !groups) return;

    groups.polarRadarLayer?.setOpacity(stationRadarOpacity);

    const clearFallbackLayers = () => {
      if (groups.ecccStationOverlay && map.hasLayer(groups.ecccStationOverlay)) {
        map.removeLayer(groups.ecccStationOverlay);
      }
      if (groups.nexradStationWms && map.hasLayer(groups.nexradStationWms)) {
        map.removeLayer(groups.nexradStationWms);
      }
    };

    if (!needStationScans) {
      clearFallbackLayers();
      groups.polarRadarLayer?.setSweep(null);
      return;
    }

    if (activePolarSweep?.available && activePolarSweep.stationId === resolvedStationId) {
      // 250 m WebGL polar sweep is rendered by polarRadarLayer — keep 1 km PNG/WMS fallback hidden
      clearFallbackLayers();
      return;
    }

    const stMeta =
      activeStationMeta ||
      effectiveStations.find((s) => s.id === resolvedStationId);
    if (!stMeta) return;

    const isNexrad = stMeta.network === 'NEXRAD' || resolvedStationId.startsWith('K');
    const useDirectOverlayPng = Boolean(activeStationScan?.overlayUrl);

    if (isNexrad && !useDirectOverlayPng) {
      if (groups.ecccStationOverlay && map.hasLayer(groups.ecccStationOverlay)) {
        map.removeLayer(groups.ecccStationOverlay);
      }
      const lowerStn = resolvedStationId.toLowerCase();
      const layerFallback =
        effectiveStationProduct === 'NEXRAD_BVEL'
          ? `${lowerStn}_sr_bvel`
          : `${lowerStn}_sr_bref`;
      const targetLayer = activeStationScan?.wmsLayer || layerFallback;
      const targetTime = activeStationScan?.iso || '';
      const nextKey = `${lowerStn}|${targetLayer}|${targetTime}`;

      if (!groups.nexradStationWms || groups.nexradWmsKey !== nextKey) {
        if (groups.nexradStationWms && map.hasLayer(groups.nexradStationWms)) {
          map.removeLayer(groups.nexradStationWms);
        }
        const wmsParams: L.WMSOptions & { time?: string } = {
          layers: targetLayer,
          styles: '',
          format: 'image/png',
          transparent: true,
          version: '1.1.1',
          pane: 'radarPane',
          className: 'fot-radar-tiles',
          opacity: stationRadarOpacity,
          maxZoom: 19,
        };
        if (targetTime) wmsParams.time = targetTime;
        groups.nexradStationWms = L.tileLayer.wms(
          `/api/radar/nexrad/wms?station=${encodeURIComponent(lowerStn)}`,
          wmsParams
        );
        groups.nexradWmsKey = nextKey;
      }
      groups.nexradStationWms.setOpacity(stationRadarOpacity);
      if (!map.hasLayer(groups.nexradStationWms)) {
        groups.nexradStationWms.addTo(map);
      }
    } else {
      if (groups.nexradStationWms && map.hasLayer(groups.nexradStationWms)) {
        map.removeLayer(groups.nexradStationWms);
      }
      const overlayUrl = activeStationScan?.overlayUrl;
      const boundsTuple: [[number, number], [number, number]] =
        Array.isArray(stMeta.bounds)
          ? (stMeta.bounds as [[number, number], [number, number]])
          : [
              [
                stMeta.lat - 240 / 111.132,
                stMeta.lng - 240 / (111.32 * Math.cos((stMeta.lat * Math.PI) / 180)),
              ],
              [
                stMeta.lat + 240 / 111.132,
                stMeta.lng + 240 / (111.32 * Math.cos((stMeta.lat * Math.PI) / 180)),
              ],
            ];
      const latLngBounds = L.latLngBounds(boundsTuple[0], boundsTuple[1]);

      if (!overlayUrl) {
        if (groups.ecccStationOverlay && map.hasLayer(groups.ecccStationOverlay)) {
          map.removeLayer(groups.ecccStationOverlay);
        }
        return;
      }

      if (!groups.ecccStationOverlay) {
        groups.ecccStationOverlay = L.imageOverlay(overlayUrl, latLngBounds, {
          pane: 'radarPane',
          opacity: stationRadarOpacity,
          className: 'fot-radar-tiles',
        });
      } else {
        groups.ecccStationOverlay.setBounds(latLngBounds);
        groups.ecccStationOverlay.setUrl(overlayUrl);
        groups.ecccStationOverlay.setOpacity(stationRadarOpacity);
      }
      if (!map.hasLayer(groups.ecccStationOverlay)) {
        groups.ecccStationOverlay.addTo(map);
      }
    }
  }, [
    needStationScans,
    activePolarSweep,
    resolvedStationId,
    activeStationMeta,
    effectiveStations,
    activeStationScan,
    effectiveStationProduct,
    stationRadarOpacity,
  ]);

  useEffect(() => {
    if (!activeOverlays.roadConditions && !activeOverlays.roadClosureProbability) {
      setInternalRoadSegments([]);
      setInternalRoadError('');
      setInternalRoadLoading(false);
      setInternalRoadLimited(false);
      internalRoadFrameKeyRef.current = '';
      return;
    }
    if (timelineStep !== 0 && !isGribModelId(nwpModel)) {
      setInternalRoadSegments([]);
      setInternalRoadError(`${nwpModel.toUpperCase()} has no direct road-weather field mapping`);
      setInternalRoadLoading(false);
      setInternalRoadLimited(false);
      internalRoadFrameKeyRef.current = '';
      return;
    }
    const map = mapRef.current;
    if (!map) {
      setInternalRoadSegments([]);
      setInternalRoadError('Map view is not ready for regional roads');
      setInternalRoadLoading(false);
      setInternalRoadLimited(false);
      internalRoadFrameKeyRef.current = '';
      return;
    }

    const controller = new AbortController();
    const frameSeriesKey = `${nwpModel}|${formatGribRun(activeModelRunIso)}`;
    const previousSeriesKey = internalRoadFrameKeyRef.current.split('|').slice(0, 2).join('|');
    const seriesChanged = previousSeriesKey !== frameSeriesKey;
    internalRoadFrameKeyRef.current = `${frameSeriesKey}|${forecastHour}`;
    const bounds = map.getBounds().pad(0.08);
    const boundsStr = [
      bounds.getWest(),
      bounds.getSouth(),
      bounds.getEast(),
      bounds.getNorth(),
    ].map((value) => value.toFixed(5)).join(',');
    const sampleSpacingKm = activeOverlays.roadClosureProbability ? 1 : 4;
    const liveStep = timelineStep === 0;
    const roadCacheKey = `${frameSeriesKey}|${liveStep ? `live-${liveRoadRefreshTick}` : forecastHour}|${boundsStr}|${map.getZoom() >= 7 ? 'local' : 'collector'}|${sampleSpacingKm}`;
    const cachedRoadFrame = internalRoadClientCacheRef.current.get(roadCacheKey);
    if (cachedRoadFrame) {
      internalRoadClientCacheRef.current.delete(roadCacheKey);
      internalRoadClientCacheRef.current.set(roadCacheKey, cachedRoadFrame);
      setInternalRoadSegments(cachedRoadFrame.roads);
      setInternalRoadLimited(cachedRoadFrame.limited);
      setInternalRoadError('');
      setInternalRoadLoading(false);
      return;
    }

    setInternalRoadError('');
    setInternalRoadLoading(true);
    if (seriesChanged) {
      setInternalRoadSegments([]);
      setInternalRoadLimited(false);
    }
    const params = new URLSearchParams(
      liveStep
        ? { bounds: boundsStr, zoom: String(map.getZoom()), sampleKm: String(sampleSpacingKm) }
        : {
            model: nwpModel,
            hour: String(forecastHour),
            run: formatGribRun(activeModelRunIso),
            bounds: boundsStr,
            zoom: String(map.getZoom()),
            sampleKm: String(sampleSpacingKm),
          }
    );
    const roadEndpoint = liveStep ? '/api/roads/live' : '/api/roads/internal';
    const requestTimer = window.setTimeout(() => {
      fetch(`${roadEndpoint}?${params.toString()}`, { signal: controller.signal })
        .then(async (response) => {
          const data = (await response.json()) as {
            roads?: RoadConditionSegment[];
            error?: string;
            limited?: boolean;
          };
          if (!response.ok) throw new Error(data.error || `Regional road forecast failed (${response.status}).`);
          return data;
        })
        .then((data) => {
          if (!controller.signal.aborted) {
            const roads = Array.isArray(data.roads) ? data.roads : [];
            const limited = data.limited === true;
            if (internalRoadClientCacheRef.current.size >= 64) {
              const oldest = internalRoadClientCacheRef.current.keys().next().value;
              if (oldest) internalRoadClientCacheRef.current.delete(oldest);
            }
            internalRoadClientCacheRef.current.set(roadCacheKey, { roads, limited });
            setInternalRoadSegments(roads);
            setInternalRoadError('');
            setInternalRoadLimited(limited);
            setInternalRoadLoading(false);
          }
        })
        .catch((error: unknown) => {
          if (!(error instanceof DOMException && error.name === 'AbortError')) {
            if (seriesChanged) setInternalRoadSegments([]);
            setInternalRoadError(error instanceof Error ? error.message : String(error));
            setInternalRoadLimited(false);
            setInternalRoadLoading(false);
            console.warn('Regional road forecast is unavailable:', error);
          }
        });
    }, 80);

    return () => {
      window.clearTimeout(requestTimer);
      controller.abort();
    };
  }, [
    activeOverlays.roadConditions,
    activeOverlays.roadClosureProbability,
    nwpModel,
    forecastHour,
    timelineStep,
    liveRoadRefreshTick,
    activeModelRunIso,
    mapViewportTick,
  ]);

  // Render severity and optional model-estimated closure probability on the shared road geometry.
  useEffect(() => {
    const groups = layersRef.current;
    if (!groups) return;
    groups.roadSegmentsGroup.clearLayers();
    const showSeverity = activeOverlays.roadConditions;
    const showClosureRisk = activeOverlays.roadClosureProbability;
    if (!showSeverity && !showClosureRisk) return;

    const sortedInternal = [...internalRoadSegments]
      .filter(
        (seg) =>
          Array.isArray(seg.coords) &&
          seg.coords.length >= 2 &&
          isModelRoadVisibleAtDensity(seg, roadDensity)
      )
      .sort((a, b) => (a.intensity ?? 0) - (b.intensity ?? 0));
    const sorted511 = showSeverity ? [...roadSegments]
      .filter((seg) => Array.isArray(seg.coords) && seg.coords.length >= 2)
      .sort((a, b) => (a.intensity ?? 0) - (b.intensity ?? 0)) : [];
    const allSegments = [...sortedInternal, ...sorted511];

    // Pass 1: Dark outer casing so junctions merge seamlessly
    allSegments.forEach((seg) => {
      L.polyline(seg.coords, {
        renderer: groups.roadCanvas,
        pane: 'roadConditionsPane',
        color: '#04070c',
        weight: 7.5,
        opacity: 0.94,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(groups.roadSegmentsGroup);
    });

    // Severity uses the shared closure palette; Level 1 remains Good with a thin yellow dashed cap.
    allSegments.forEach((seg) => {
      const level = (seg.intensity ?? 0) as RoadIntensityLevel;
      const stop = ROAD_INTENSITY_STOPS[level] || ROAD_INTENSITY_STOPS[0];
      const sourceLabel =
        seg.source === 'model'
          ? 'MODEL FORECAST'
          : seg.source === 'live'
            ? 'LIVE STATION ESTIMATE'
          : seg.source === '511' || roadConditionsStatus === 'Live'
            ? 'LIVE 511 REPORT'
            : '511 FALLBACK DATA';
      const closureRiskProbability = showClosureRisk
        ? closureRiskWithIncidents(seg, incidents)
        : seg.closureProbability ?? 0;
      const line = L.polyline(seg.coords, {
        renderer: groups.roadCanvas,
        pane: 'roadConditionsPane',
        color: level === 1 ? ROAD_INTENSITY_STOPS[0]!.color : stop.color,
        weight: level === 1 ? 4 : 4.2,
        opacity: 0.98,
        lineCap: 'round',
        lineJoin: 'round',
      });
      if (showSeverity && level === 1) {
        L.polyline(seg.coords, {
          renderer: groups.roadCanvas,
          pane: 'roadConditionsPane',
          color: '#facc15',
          weight: 1.6,
          opacity: 1,
          dashArray: '4 5',
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(groups.roadSegmentsGroup);
      }
      if (showClosureRisk && (seg.source === 'model' || seg.source === 'live')) {
        line.setStyle({
          color: roadClosureColor(closureRiskProbability),
          weight: showSeverity ? 2.4 : 4.2,
          dashArray: showSeverity ? '2 5' : undefined,
        });
      }

      const closureRisk = seg.closureProbability;
      line.bindTooltip(
        `${sourceLabel} · ${seg.corridor}: ${showClosureRisk && closureRisk !== undefined ? `${closureRiskProbability}% closure risk · ` : ''}${seg.condition}`,
        { sticky: true }
      );

      const popupCard = document.createElement('div');
      popupCard.className = 'p-3 bg-[#0c1219] text-slate-100 space-y-2 min-w-[230px]';

      const topRow = document.createElement('div');
      topRow.className = 'flex items-center justify-between gap-2 pr-4';
      const titleEl = document.createElement('div');
      titleEl.className = 'text-xs font-semibold text-slate-100';
      titleEl.textContent = seg.corridor;
      const sourceEl = document.createElement('span');
      sourceEl.className =
        'px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-[#131d29] border border-[#243447] shrink-0';
      sourceEl.style.color =
        seg.source === 'model'
          ? '#38bdf8'
          : seg.source === 'live' || sourceLabel === 'LIVE 511 REPORT'
            ? '#34d399'
            : '#ffb32c';
      sourceEl.textContent = sourceLabel;
      const badgeEl = document.createElement('span');
      badgeEl.className =
        'px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-[#131d29] border border-[#243447] shrink-0';
      badgeEl.style.color = showClosureRisk && (seg.source === 'model' || seg.source === 'live')
        ? roadClosureColor(closureRiskProbability)
        : stop.color;
      badgeEl.textContent = showClosureRisk && (seg.source === 'model' || seg.source === 'live')
        ? `${closureRiskProbability}% closure risk · ${stop.label}`
        : stop.label;
      topRow.appendChild(titleEl);
      topRow.appendChild(sourceEl);
      topRow.appendChild(badgeEl);
      popupCard.appendChild(topRow);

      if (seg.locationDescription) {
        const locEl = document.createElement('div');
        locEl.className = 'text-[11px] text-slate-400 leading-snug';
        locEl.textContent = seg.locationDescription;
        popupCard.appendChild(locEl);
      }

      const condEl = document.createElement('div');
      condEl.className =
        'text-xs font-medium text-slate-200 bg-[#070b10] border border-[#1a2432] rounded px-2 py-1.5';
      condEl.textContent = seg.condition;
      popupCard.appendChild(condEl);

      if (seg.weatherSummary) {
        const weatherEl = document.createElement('div');
        weatherEl.className = 'text-[10px] font-mono tabular-nums text-sky-200';
        weatherEl.textContent = seg.weatherSummary;
        popupCard.appendChild(weatherEl);
      }

      if (seg.hazards && seg.hazards.length > 0) {
        const hazardsEl = document.createElement('div');
        hazardsEl.className = 'text-[10px] font-mono text-amber-100 leading-relaxed';
        hazardsEl.textContent = `Active hazards: ${seg.hazards.map((hazard) =>
          `${hazard.type.replace(/([A-Z])/g, ' $1')} ${hazard.value === null ? '' : `${hazard.value.toFixed(1)} ${hazard.unit}`} · L${hazard.level}`
        ).join(' | ')}`;
        popupCard.appendChild(hazardsEl);
      }

      const tempEl = document.createElement('div');
      tempEl.className = 'text-[10px] font-mono text-slate-300';
      tempEl.textContent = `2 m temperature: ${seg.temperatureC === undefined ? 'Unavailable' : `${seg.temperatureC.toFixed(1)}°C`}`;
      popupCard.appendChild(tempEl);

      const timelineByHour = new Map<number, RoadIntensityLevel>();
      (seg.hourlyTimeline || []).forEach((point) => timelineByHour.set(point.hour, point.intensity));
      const runKey = `${nwpModel}|${formatGribRun(activeModelRunIso)}|`;
      internalRoadClientCacheRef.current.forEach((frame, key) => {
        if (!key.startsWith(runKey)) return;
        const hour = Number(key.slice(runKey.length).split('|', 1)[0]);
        const cachedSegment = frame.roads.find((item) => item.id === seg.id);
        if (Number.isInteger(hour) && cachedSegment) {
          timelineByHour.set(hour, cachedSegment.intensity);
        }
      });
      if (!timelineByHour.has(forecastHour)) timelineByHour.set(forecastHour, seg.intensity);
      const timeline = [...timelineByHour.entries()]
        .sort(([hourA], [hourB]) => hourA - hourB)
        .map(([hour, intensity]) => ({ hour, intensity }));
      const timelineEl = document.createElement('div');
      timelineEl.className = 'text-[10px] font-mono text-sky-200';
      timelineEl.textContent = `Hourly severity (loaded forecast frames): ${timeline.map((point) => `F${String(point.hour).padStart(2, '0')} L${point.intensity}`).join(' → ')}`;
      popupCard.appendChild(timelineEl);

      const metaEl = document.createElement('div');
      metaEl.className = 'flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-slate-400';
      metaEl.textContent = `Visibility: ${seg.visibility || 'Good'}${
        seg.drifting === 'Yes' ? ' · Drifting Snow' : ''
      }${seg.region ? ` · ${seg.region}` : ''}`;
      popupCard.appendChild(metaEl);

      const nearbyCameras = camerasNearRoad(seg, cameras);
      if (nearbyCameras.length > 0) {
        const cameraList = document.createElement('div');
        cameraList.className = 'space-y-1 border-t border-[#243447] pt-2';
        const cameraTitle = document.createElement('div');
        cameraTitle.className = 'text-[9px] font-mono uppercase tracking-wider text-slate-400';
        cameraTitle.textContent = 'Nearby Ontario 511 cameras';
        cameraList.appendChild(cameraTitle);
        const cameraImages: Array<{ anchor: HTMLAnchorElement; image: HTMLImageElement; url: string }> = [];
        nearbyCameras.forEach((camera) => {
          const anchor = document.createElement('a');
          anchor.className = 'block text-[10px] text-sky-300 underline underline-offset-2';
          anchor.href = camera.imageUrl;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.textContent = `${camera.highway} · ${camera.location}`;
          if (/^https?:\/\//i.test(camera.imageUrl)) {
            const image = document.createElement('img');
            image.className = 'mt-1 mb-2 w-full rounded border border-[#243447]';
            image.alt = `${camera.location} live camera`;
            image.src = `${camera.imageUrl}${camera.imageUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
            anchor.appendChild(image);
            cameraImages.push({ anchor, image, url: camera.imageUrl });
          }
          cameraList.appendChild(anchor);
        });
        popupCard.appendChild(cameraList);
        let cameraRefreshTimer: number | undefined;
        line.on('popupopen', () => {
          cameraRefreshTimer = window.setInterval(() => {
            const cacheBust = Date.now();
            cameraImages.forEach(({ anchor, image, url }) => {
              const refreshedUrl = `${url}${url.includes('?') ? '&' : '?'}t=${cacheBust}`;
              image.src = refreshedUrl;
              anchor.href = refreshedUrl;
            });
          }, 60_000);
        });
        line.on('popupclose', () => {
          if (cameraRefreshTimer !== undefined) window.clearInterval(cameraRefreshTimer);
          cameraRefreshTimer = undefined;
        });
      }

      const disclaimer = document.createElement('div');
      disclaimer.className = 'border-t border-[#243447] pt-2 text-[9px] leading-relaxed text-slate-500';
      disclaimer.textContent =
        'Forecast and observations are informational, not official road advice. ECCC and Ontario 511 are independent sources; no Municipal511 data is redistributed.';
      popupCard.appendChild(disclaimer);

      line.bindPopup(popupCard, { className: 'fot-cam-popup', maxWidth: 280 });
      line.addTo(groups.roadSegmentsGroup);
    });
  }, [
    activeOverlays.roadConditions,
    activeOverlays.roadClosureProbability,
    roadSegments,
    internalRoadSegments,
    roadConditionsStatus,
    roadDensity,
    cameras,
    incidents,
    forecastHour,
    nwpModel,
    activeModelRunIso,
  ]);

  useEffect(() => {
    try {
      window.localStorage.setItem('fot_map_favorites_v1', JSON.stringify(favoriteKeys));
    } catch {
      // Ignore storage errors
    }
  }, [favoriteKeys]);

  useEffect(() => {
    try {
      window.localStorage.setItem('fot_map_bundles_v1', JSON.stringify(savedBundles));
    } catch {
      // Ignore storage errors
    }
  }, [savedBundles]);

  const toggleFavorite = (key: string) => {
    setFavoriteKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const applySavedBundle = (bundle: SavedOverlayBundle) => {
    setActiveBundleId(bundle.id);
    const model = bundle.model || nwpModel;
    if (bundle.model) setNwpModel(model);
    const product =
      bundle.nwpProduct && isModelProductAvailable(model, bundle.nwpProduct) ? bundle.nwpProduct : null;
    setActiveNwpProduct(product);
    if (bundle.nwpProduct && bundle.level) {
      setNwpLevelOverrides((prev) => ({ ...prev, [bundle.nwpProduct!]: bundle.level! }));
    }
    if (bundle.nwpProduct && bundle.subMode) {
      setNwpSubModeOverrides((prev) => ({ ...prev, [bundle.nwpProduct!]: bundle.subMode! }));
    }
    const overlaySet = new Set(bundle.overlays);
    setActiveOverlays(() => {
      const next: Record<string, boolean> = {};
      OVERLAY_CATALOG.forEach((o) => {
        if (o.isNwpGrid) {
          next[o.key] = product === o.key;
        } else {
          next[o.key] = overlaySet.has(o.key);
        }
      });
      return next;
    });
    if (product) {
      const meta = OVERLAY_CATALOG.find((o) => o.key === product);
      if (meta) {
        setExpandedGroups((prev) => ({ ...prev, [meta.groupId]: true }));
      }
      setLegendFocus('nwp');
      const rawSm = bundle.subMode || meta?.defaultWindow || meta?.defaultSubMode || 'default';
      const rawLv = bundle.level || meta?.defaultLevel || '850';
      const effSm =
        model === 'hrdps' ? normalizeHrdpsSelection(product, rawLv, rawSm).subMode : rawSm;
      if (model === 'hrdps' && timelineStep < 1 && isHrdpsMinHour1Product(product, effSm)) {
        setTimelineStep(1);
      }
    }
  };

  const handleCreateBundle = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = bundleDraftName.trim();
    if (!trimmed) return;
    const nonNwpActive = OVERLAY_CATALOG.filter((o) => !o.isNwpGrid && activeOverlays[o.key]).map((o) => o.key);
    const created: SavedOverlayBundle = {
      id: `bundle-${Date.now()}`,
      name: trimmed,
      description: `${activeNwpItem ? `${activeNwpItem.shortLabel} (${formatLevelDisplay(activeNwpLevel)})` : 'Ops Only'}${
        nonNwpActive.length > 0 ? ` + ${nonNwpActive.length} overlay${nonNwpActive.length > 1 ? 's' : ''}` : ''
      }`,
      model: nwpModel,
      nwpProduct: activeNwpProduct,
      level: activeNwpProduct ? activeNwpLevel : undefined,
      subMode: activeNwpProduct && activeNwpSubMode !== 'default' ? activeNwpSubMode : undefined,
      overlays: nonNwpActive,
      isDefault: false,
      createdAt: new Date().toISOString(),
    };
    setSavedBundles((prev) => [created, ...prev]);
    setActiveBundleId(created.id);
    setBundleDraftName('');
    setIsSavingBundle(false);
  };

  const deleteSavedBundle = (id: string) => {
    setSavedBundles((prev) => prev.filter((b) => b.id !== id));
    if (activeBundleId === id) setActiveBundleId(null);
  };

  const switchRadarMode = (mode: RadarViewMode) => {
    setRadarViewMode(mode);
    setLegendFocus('dbz');
    if (mode === 'mosaic') {
      setActiveOverlays((prev) => ({ ...prev, liveRadar: true, stationRadar: false }));
    } else {
      setActiveOverlays((prev) => ({ ...prev, stationRadar: true }));
    }
  };

  const handleSaveDecoderUrl = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleaned = decoderUrlDraft.trim();
    try {
      if (cleaned) window.localStorage.setItem('fot_radar_decoder_url', cleaned);
      else window.localStorage.removeItem('fot_radar_decoder_url');
    } catch {
      // Ignore storage errors
    }
    polarPayloadCacheRef.current.clear();
    polarDecodedCacheRef.current.clear();
    setDecoderUrlOverride(cleaned);
    setDecoderConfigOpen(false);
  };

  const handleResetDecoderUrl = () => {
    try {
      window.localStorage.removeItem('fot_radar_decoder_url');
    } catch {
      // Ignore storage errors
    }
    polarPayloadCacheRef.current.clear();
    polarDecodedCacheRef.current.clear();
    setDecoderUrlDraft('');
    setDecoderUrlOverride('');
    setDecoderConfigOpen(false);
  };

  const handleSelectModel = (modelId: NwpModelId) => {
    setNwpModel(modelId);
    const entry = getModelEntry(modelId);
    const targetKey =
      (entry.defaultProductOverride && isModelProductAvailable(modelId, entry.defaultProductOverride)
        ? entry.defaultProductOverride
        : null) ||
      (activeNwpProduct && isModelProductAvailable(modelId, activeNwpProduct)
        ? activeNwpProduct
        : OVERLAY_CATALOG.find((item) => item.isNwpGrid && isModelProductAvailable(modelId, item.key))?.key ||
          null);
    if (activeNwpProduct && !isModelProductAvailable(modelId, activeNwpProduct)) {
      setModelSwitchNotice(
        `${activeNwpProduct} is unavailable on ${entry.badge}; switched to ${
          targetKey ? OVERLAY_CATALOG.find((item) => item.key === targetKey)?.shortLabel || targetKey : 'no available NWP parameter'
        }.`
      );
    } else if (activeNwpProduct && targetKey !== activeNwpProduct) {
      setModelSwitchNotice(`Model changed to ${entry.badge}; selected the nearest available parameter.`);
    } else {
      setModelSwitchNotice(null);
    }
    setActiveNwpProduct(targetKey);
    setActiveOverlays((prev) => {
      const next = { ...prev };
      OVERLAY_CATALOG.filter((o) => o.isNwpGrid).forEach((o) => {
        next[o.key] = o.key === targetKey;
      });
      return next;
    });
    if (targetKey) {
      setLegendFocus('nwp');
    }
    const forecast = MODEL_CAPABILITIES[modelId].forecast;
    const targetItem = targetKey ? OVERLAY_CATALOG.find((o) => o.key === targetKey) : undefined;
    const targetRawSm = targetItem
      ? nwpSubModeOverrides[targetItem.key] ||
        targetItem.defaultWindow ||
        targetItem.defaultSubMode ||
        'default'
      : 'default';
    const targetRawLv = targetItem
      ? nwpLevelOverrides[targetItem.key] || targetItem.defaultLevel || '850'
      : '850';
    const targetEffSm =
      modelId === 'hrdps' && targetKey
        ? normalizeHrdpsSelection(targetKey, targetRawLv, targetRawSm).subMode
        : targetRawSm;

    if (forecast.maxHour === forecast.minHour) {
      setTimelineStep(0);
    } else if (
      modelId === 'hrdps' &&
      targetKey &&
      timelineStep < 1 &&
      isHrdpsMinHour1Product(targetKey, targetEffSm)
    ) {
      setTimelineStep(1);
    } else if (timelineStep >= 0 && !isForecastHourSupported(modelId, timelineStep)) {
      const bounded = Math.max(forecast.minHour, Math.min(forecast.maxHour, timelineStep));
      const snapped =
        forecast.minHour + Math.round((bounded - forecast.minHour) / forecast.stepHours) * forecast.stepHours;
      setTimelineStep(Math.min(forecast.maxHour, snapped));
    }
  };

  const toggleOverlay = (key: OverlayKey) => {
    setActiveBundleId(null);
    const meta = OVERLAY_CATALOG.find((o) => o.key === key);
    if (meta?.isNwpGrid) {
      if (!isModelProductAvailable(nwpModel, key)) return;
      const willActivate = activeNwpProduct !== key;
      setActiveNwpProduct(willActivate ? key : null);
      setActiveOverlays((prev) => {
        const next = { ...prev };
        OVERLAY_CATALOG.filter((o) => o.isNwpGrid).forEach((o) => {
          next[o.key] = willActivate && o.key === key;
        });
        return next;
      });
      if (willActivate) {
        setLegendFocus('nwp');
        setFloatingLevelHudOpen(true);
        const rawLv = nwpLevelOverrides[key] || meta.defaultLevel || '850';
        const rawSm = nwpSubModeOverrides[key] || meta.defaultWindow || meta.defaultSubMode || 'default';
        const effSm = nwpModel === 'hrdps' ? normalizeHrdpsSelection(key, rawLv, rawSm).subMode : rawSm;
        if (nwpModel === 'hrdps' && forecastHour < 1 && isHrdpsMinHour1Product(key, effSm)) {
          setTimelineStep(1);
        }
      }
      return;
    }
    setActiveOverlays((prev) => {
      const nextVal = !prev[key];
      if (key === 'stationRadar' && nextVal) {
        setRadarViewMode('single');
        setLegendFocus('dbz');
      } else if (key === 'liveRadar' && nextVal && !prev.stationRadar) {
        setRadarViewMode('mosaic');
        setLegendFocus('dbz');
      }
      return { ...prev, [key]: nextVal };
    });
  };

  const toggleGroup = (id: GroupId) => {
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const getOverlayFeedStatus = (item: OverlayMeta): FeedStatus => {
    if (item.key === 'ecccAlerts') return ecccAlertsStatus;
    if (item.feedKind === 'nwp') {
      return hasActiveBinaryGrib && item.key === activeNwpProduct ? 'Live' : nwpStatus;
    }
    if (item.feedKind === 'mesonet') return surfaceStatus;
    if (item.feedKind === 'plows') return plowStatus;
    if (item.feedKind === 'outages') return outageStatus;
    if (item.feedKind === 'geomet') return geometStatus;
    if (item.feedKind === 'ontario511') return ontario511Status;
    return baseTileStatus;
  };

  const getLayerDotClass = (item: OverlayMeta, checked: boolean) => {
    if (!checked) return 'bg-slate-600/70';
    const feedStatus = getOverlayFeedStatus(item);
    if (feedStatus === 'Live') return 'bg-emerald-400';
    if (feedStatus === 'Fallback/Cached') return 'bg-[#ffb32c]';
    return 'bg-rose-500';
  };

  const currentProbeHour: HourlyPoint | null = useMemo(() => {
    if (!pointProbe || !pointProbe.hourly?.length) return null;
    const idx = Math.min(pointProbe.hourly.length - 1, Math.max(0, forecastHour));
    return pointProbe.hourly[idx];
  }, [pointProbe, forecastHour]);

  const activeLayerLabels = useMemo(
    () => OVERLAY_CATALOG.filter((o) => activeOverlays[o.key]).map((o) => o.shortLabel),
    [activeOverlays]
  );

  const modelRunIso = useMemo(() => {
    const meta = modelRunMetaMap[nwpModel];
    const fallbackCycle = computeCycleInfo(activeModelEntry);
    const runIso = binaryGribRequest
      ? activeModelRunIso
      : meta?.modelRunIso || fallbackCycle.modelRunIso;
    const runDate = new Date(runIso);
    const validDate = new Date(runDate.getTime() + forecastHour * 3600_000);
    const cycleLabel = `${String(runDate.getUTCHours()).padStart(2, '0')}Z`;
    return {
      cycleLabel,
      initLabel: `${cycleLabel} ${runDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`,
      validLabel: `${String(validDate.getUTCHours()).padStart(2, '0')}Z ${validDate.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}`,
    };
  }, [forecastHour, nwpModel, activeModelEntry, modelRunMetaMap, binaryGribRequest, activeModelRunIso]);

  const hudMeta = useMemo(() => {
    const fallbackNow = new Date();
    const fallbackCycle = Math.floor(fallbackNow.getUTCHours() / 6) * 6;
    const fallbackInit = binaryGribRequest
      ? new Date(activeModelRunIso)
      : new Date(
          Date.UTC(fallbackNow.getUTCFullYear(), fallbackNow.getUTCMonth(), fallbackNow.getUTCDate(), fallbackCycle)
        );
    const parsedInit =
      nwpGrid?.modelRunIso && !Number.isNaN(Date.parse(nwpGrid.modelRunIso))
        ? new Date(nwpGrid.modelRunIso)
        : fallbackInit;
    const parsedValid =
      nwpGrid?.validIso && !Number.isNaN(Date.parse(nwpGrid.validIso))
        ? new Date(nwpGrid.validIso)
        : new Date(parsedInit.getTime() + forecastHour * 3600_000);

    const fmtUtcInit = (d: Date) => {
      const wd = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
      const ymd = d.toISOString().slice(0, 10);
      const hh = String(d.getUTCHours()).padStart(2, '0');
      return `${wd} ${ymd} ${hh}Z`;
    };

    const fmtLocalValid = (d: Date) => {
      const wd = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Toronto' });
      const ymdParts = new Intl.DateTimeFormat('en-CA', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone: 'America/Toronto',
      }).format(d);
      const timeStr = d
        .toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
          timeZone: 'America/Toronto',
        })
        .replace(/\s+/g, '');
      const tzPart =
        new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Toronto',
          timeZoneName: 'short',
        })
          .formatToParts(d)
          .find((p) => p.type === 'timeZoneName')?.value || 'EST';
      return `${wd} ${ymdParts} ${timeStr} ${tzPart}`;
    };

    const radarObsMs =
      activeOverlays.stationRadar && activePolarSweep?.iso && !Number.isNaN(Date.parse(activePolarSweep.iso))
        ? Date.parse(activePolarSweep.iso)
        : activeStationScan?.iso && !Number.isNaN(Date.parse(activeStationScan.iso))
        ? Date.parse(activeStationScan.iso)
        : matchedRadarTimeline.targetMs;

    const mosaicMeta = MOSAIC_PRODUCTS.find((m) => m.id === mosaicProduct) || MOSAIC_PRODUCTS[0];
    const singleScopeMeta = RADARSCOPE_META_BY_ID[singleRadarProduct];
    const singleResTag = activePolarSweep?.available ? '250m Polar' : '1km WMS/MRMS';

    const fhr =
      timelineStep < 0
        ? `OBS ${timelineStep * 10}m`
        : timelineStep === 0
        ? 'LIVE · F00'
        : `F${String(nwpGrid?.forecastHour ?? forecastHour).padStart(2, '0')}`;
    const modelCode = activeNwpProduct
      ? nwpGrid?.modelLabel || nwpModel.toUpperCase()
      : activeOverlays.stationRadar
      ? `${resolvedStationId} ${singleResTag.toUpperCase()}`
      : activeOverlays.liveRadar
      ? 'RADAR MOSAIC'
      : 'OBS / 511';

    const title =
      activeNwpProduct && nwpGrid
        ? nwpGrid.title
        : activeOverlays.stationRadar
        ? `${resolvedStationId} · ${singleScopeMeta.fullName} (${radarTiltDeg.toFixed(1)}° Tilt)`
        : activeOverlays.liveRadar
        ? `${mosaicMeta.title} [1 km]`
        : activeOverlays.roadConditions || activeOverlays.roadClosureProbability
        ? 'Ontario 511 + ONNWX Road Risk'
        : 'North America Operations Basemap';

    const validDateForHud =
      !activeNwpProduct && (activeOverlays.liveRadar || activeOverlays.stationRadar)
        ? new Date(radarObsMs)
        : parsedValid;

    const sourceBadge =
      activeNwpProduct && nwpGrid
        ? `${nwpGrid.modelLabel} · ${nwpGrid.sourceKind || activeModelEntry.defaultSourceKind}`
        : activeOverlays.stationRadar
        ? activePolarSweep?.available
          ? 'Live 250m Polar · L2'
          : '1km WMS/MRMS'
        : activeOverlays.liveRadar
        ? 'NOAA MRMS · ECCC GeoMet'
        : activeOverlays.roadConditions || activeOverlays.roadClosureProbability
        ? `${timelineStep === 0 ? 'Live station estimate' : roadConditionsStatus === 'Live' ? 'Live 511' : '511 fallback'} · ${
            internalRoadError
              ? 'regional roads unavailable'
              : internalRoadLimited
                ? `${internalRoadSegments.length} scored roads · zoom in for more`
                : `${internalRoadSegments.length} scored roads`
          }`
        : 'ECCC · NOAA';

    return {
      title,
      initLine: `${modelCode} Init: ${fmtUtcInit(parsedInit)}`,
      validLine: `Valid: ${fmtLocalValid(validDateForHud)} ${fhr}`,
      sourceBadge,
    };
  }, [
    activeNwpProduct,
    activeNwpSubMode,
    nwpGrid,
    forecastHour,
    timelineStep,
    nwpModel,
    activeModelEntry,
    activeOverlays.liveRadar,
    activeOverlays.stationRadar,
    activeOverlays.roadConditions,
    activeOverlays.roadClosureProbability,
    roadConditionsStatus,
    internalRoadSegments.length,
    internalRoadError,
    internalRoadLimited,
    resolvedStationId,
    singleRadarProduct,
    radarTiltDeg,
    activePolarSweep,
    binaryGribRequest,
    activeModelRunIso,
    mosaicProduct,
    activeStationScan,
    matchedRadarTimeline.targetMs,
  ]);

  const topColorbarSpec = useMemo(() => {
    const activeLegendSource = nwpGrid || (isRegionEligible && regionMeta ? regionMeta : null);
    if (activeNwpProduct && activeLegendSource && legendFocus !== 'roads' && legendFocus !== 'dbz') {
      const stops = activeLegendSource.legendStops;
      if (activeNwpProduct === 'ptypeComposite' && activeNwpSubMode === 'default') {
        const categoryStops = stops.filter((stop) => stop.value !== 'Dry' && stop.value !== 'None');
        const hasIntensityRamp = categoryStops.some((stop) => stop.subLabel === 'converted dBZ');
        if (!hasIntensityRamp) {
          const fallbackGradientStops = categoryStops.flatMap((stop, index) => {
            const startPct = (index / categoryStops.length) * 100;
            const endPct = ((index + 1) / categoryStops.length) * 100;
            return [`${stop.color} ${startPct}%`, `${stop.color} ${endPct}%`];
          });
          return {
            title: `${activeLegendSource.title} · 1h rate unavailable; mask transparent`,
            gradient: `linear-gradient(to right, ${fallbackGradientStops.join(', ')})`,
            ticks: categoryStops.map((stop, index) => ({
              label: stop.value,
              highlight: Boolean(stop.highlight),
              pct: ((index + 0.5) / categoryStops.length) * 100,
            })),
          };
        }
        const hexColor = (category: number, rate: number) =>
          `#${ptypeIntensityColor(category, rate)
            .slice(0, 3)
            .map((channel) => channel.toString(16).padStart(2, '0'))
            .join('')}`;
        const gradientStops = Array.from({ length: 4 }, (_, index) => {
          const category = index + 1;
          const startPct = index * 25;
          return [
            `${hexColor(category, 0.1)} ${startPct}%`,
            `${hexColor(category, 1)} ${startPct + 12.5}%`,
            `${hexColor(category, 8)} ${(index + 1) * 25}%`,
          ];
        }).flat();
        return {
          title: `${activeLegendSource.title} · 1h rate mapped to effective dBZ`,
          gradient: `linear-gradient(to right, ${gradientStops.join(', ')})`,
          ticks: stops
            .filter((stop) => stop.value !== 'Dry' && stop.value !== 'None')
            .map((stop, index) => ({
              label: stop.value,
              subLabel: stop.subLabel,
              highlight: Boolean(stop.highlight),
              pct: 12.5 + index * 25,
            })),
        };
      }
      const hasPct = stops.some((s) => typeof s.pct === 'number');
      const gradient = hasPct
        ? `linear-gradient(to right, ${stops.map((s) => `${s.color} ${s.pct ?? 0}%`).join(', ')})`
        : `linear-gradient(to right, ${stops
            .map((s, i) => `${s.color} ${stops.length > 1 ? Math.round((i / (stops.length - 1)) * 100) : 0}%`)
            .join(', ')})`;
      const ticks = stops.map((s, i) => ({
        label: s.value,
        subLabel: s.subLabel,
        highlight: Boolean(s.highlight),
        pct: hasPct
          ? s.pct ?? 0
          : stops.length > 1
          ? (i / (stops.length - 1)) * 100
          : 50,
      }));
      return {
        title: `${activeLegendSource.title} [${activeLegendSource.unit}]`,
        gradient,
        ticks,
      };
    }

    if ((activeOverlays.liveRadar || activeOverlays.stationRadar) && legendFocus !== 'roads') {
      let palette = DBZ_COLORBAR_STOPS;
      let title = 'US & Canada Radar Reflectivity [dBZ]';

      if (activeOverlays.stationRadar) {
        const meta = RADARSCOPE_META_BY_ID[singleRadarProduct];
        const actualEl = activePolarSweep?.available ? activePolarSweep.actualElevDeg : radarTiltDeg;
        const resLabel = activePolarSweep?.available ? '250m Polar' : '1km Fallback';
        title = `${resolvedStationId} ${meta.fullName} · ${actualEl.toFixed(1)}° [${meta.unit}] (${resLabel})`;
        switch (singleRadarProduct) {
          case 'BVEL':
          case 'SRV':
            palette = VEL_COLORBAR_STOPS;
            break;
          case 'AZSHEAR':
            palette = AZSHEAR_COLORBAR_STOPS;
            break;
          case 'SW':
            palette = SW_COLORBAR_STOPS;
            break;
          case 'CC':
            palette = CC_COLORBAR_STOPS;
            break;
          case 'ZDR':
            palette = ZDR_COLORBAR_STOPS;
            break;
          case 'KDP':
            palette = KDP_COLORBAR_STOPS;
            break;
          case 'HCA':
            palette = HCA_COLORBAR_STOPS;
            break;
          case 'RSNO':
            palette = RSNO_COLORBAR_STOPS;
            break;
          case 'RRAI':
            palette = RRAI_COLORBAR_STOPS;
            break;
          case 'VIL':
            palette = VIL_COLORBAR_STOPS;
            break;
          case 'EET':
            palette = EET_COLORBAR_STOPS;
            break;
          case 'OHP':
            palette = OHP_COLORBAR_STOPS;
            break;
          case 'BREF':
          case 'CREF':
          default:
            palette = DBZ_COLORBAR_STOPS;
            break;
        }
      } else {
        const mMeta = MOSAIC_PRODUCTS.find((m) => m.id === mosaicProduct) || MOSAIC_PRODUCTS[0];
        title = `${mMeta.title} [${mMeta.unit}]`;
        if (mosaicProduct === 'PTYPE') palette = PTYPE_COLORBAR_STOPS;
        else if (mosaicProduct === 'RSNO') palette = RSNO_COLORBAR_STOPS;
        else if (mosaicProduct === 'RRAI') palette = RRAI_COLORBAR_STOPS;
        else if (mosaicProduct === 'EET') palette = EET_COLORBAR_STOPS;
        else palette = DBZ_COLORBAR_STOPS;
      }

      const n = palette.length;
      const gradient = `linear-gradient(to right, ${palette
        .map((s, i) => `${s.color} ${Math.round((i / (n - 1)) * 100)}%`)
        .join(', ')})`;
      const stepEvery = n > 10 ? 2 : 1;
      const ticks = palette
        .filter((_, i) => i % stepEvery === 0 || i === n - 1)
        .map((s) => {
          const idx = palette.indexOf(s);
          return {
            label: s.label,
            subLabel: undefined,
            highlight: false,
            pct: (idx / (n - 1)) * 100,
          };
        });
      return {
        title,
        gradient,
        ticks,
      };
    }

    if (activeOverlays.roadClosureProbability) {
      const stops = [
        { label: '0%', color: '#16a34a' },
        { label: '20%', color: '#facc15' },
        { label: '40%', color: '#f97316' },
        { label: '60%', color: '#dc2626' },
        { label: '80–100%', color: '#9333ea' },
      ];
      return {
        title: 'Estimated Road Closure Risk · Model heuristic',
        gradient: `linear-gradient(to right, ${stops.map((stop, index) =>
          `${stop.color} ${(index / (stops.length - 1)) * 100}%`
        ).join(', ')})`,
        ticks: stops.map((stop, index) => ({
          label: stop.label,
          subLabel: undefined,
          highlight: false,
          pct: (index / (stops.length - 1)) * 100,
        })),
      };
    }

    if (activeOverlays.roadConditions) {
      const n = ROAD_INTENSITY_STOPS.length;
      const gradient = `linear-gradient(to right, ${ROAD_INTENSITY_STOPS.map(
        (s, i) => `${s.color} ${Math.round((i / (n - 1)) * 100)}%`
      ).join(', ')})`;
      const ticks = ROAD_INTENSITY_STOPS.map((s, i) => ({
        label: String(s.level),
        subLabel: s.label.split('·')[1]?.trim().split(' ')[0],
        highlight: false,
        pct: (i / (n - 1)) * 100,
      }));
      return {
        title: 'Road Conditions [0–5] · Level 1 = Good fill + yellow dashes',
        gradient,
        ticks,
      };
    }

    return null;
  }, [
    activeNwpProduct,
    nwpGrid,
    isRegionEligible,
    regionMeta,
    legendFocus,
    activeOverlays.liveRadar,
    activeOverlays.stationRadar,
    activeOverlays.roadConditions,
    activeOverlays.roadClosureProbability,
    resolvedStationId,
    singleRadarProduct,
    radarTiltDeg,
    activePolarSweep,
    mosaicProduct,
  ]);

  const handleSaveMapImage = async () => {
    const mapRoot = mapDivRef.current;
    if (!mapRoot || !mapRef.current) {
      setMapExportNotice('The map is not ready to export yet.');
      return;
    }

    setIsExportingMapImage(true);
    setMapExportNotice('');
    let skippedTiles = 0;
    let skippedLayers = 0;

    try {
      const mapBounds = mapRoot.getBoundingClientRect();
      const width = Math.round(mapBounds.width);
      const height = Math.round(mapBounds.height);
      const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      if (width < 1 || height < 1) throw new Error('The map has no visible area to export.');

      const snapshots: MapExportSnapshot[] = [];
      const delayedSnapshots: Promise<MapExportSnapshot | null>[] = [];
      const candidates = Array.from(
        mapRoot.querySelectorAll('img, canvas, svg, .leaflet-marker-icon')
      ).filter((element) => {
        let parent = element.parentElement;
        while (parent && parent !== mapRoot) {
          if (parent.matches('img, canvas, svg, .leaflet-marker-icon')) return false;
          parent = parent.parentElement;
        }
        return true;
      });

      const skipped = (element: Element) => {
        if (element instanceof HTMLImageElement && element.classList.contains('leaflet-tile')) {
          skippedTiles += 1;
        } else {
          skippedLayers += 1;
        }
      };

      candidates.forEach((element, order) => {
        const bounds = element.getBoundingClientRect();
        if (
          bounds.width <= 0 ||
          bounds.height <= 0 ||
          bounds.right <= mapBounds.left ||
          bounds.bottom <= mapBounds.top ||
          bounds.left >= mapBounds.right ||
          bounds.top >= mapBounds.bottom
        ) {
          return;
        }
        if (element instanceof HTMLImageElement && (!element.complete || element.naturalWidth === 0)) {
          return;
        }

        let opacity = 1;
        let current: Element | null = element;
        while (current && current !== mapRoot) {
          const style = window.getComputedStyle(current);
          if (style.display === 'none' || style.visibility === 'hidden') {
            opacity = 0;
            break;
          }
          const nodeOpacity = Number.parseFloat(style.opacity);
          if (Number.isFinite(nodeOpacity)) opacity *= nodeOpacity;
          current = current.parentElement;
        }
        if (opacity <= 0.001) return;

        const pane = element.closest('.leaflet-pane');
        const paneZIndex = pane ? Number.parseInt(window.getComputedStyle(pane).zIndex, 10) || 0 : 0;
        const snapshotBase = {
          x: bounds.left - mapBounds.left,
          y: bounds.top - mapBounds.top,
          width: bounds.width,
          height: bounds.height,
          opacity,
          zIndex: paneZIndex,
          order,
        };
        const needsDomRasterization =
          element instanceof SVGElement ||
          (element.classList.contains('leaflet-marker-icon') &&
            !(element instanceof HTMLImageElement));

        if (needsDomRasterization) {
          delayedSnapshots.push(
            (async () => {
              try {
                const svg = mapElementToSvg(element, bounds.width, bounds.height);
                const image = new Image();
                image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
                await image.decode();
                return {
                  ...snapshotBase,
                  canvas: snapshotCanvasSource(image, bounds.width, bounds.height, scale),
                };
              } catch {
                skipped(element);
                return null;
              }
            })()
          );
          return;
        }

        try {
          const canvas = snapshotCanvasSource(
            element as HTMLImageElement | HTMLCanvasElement,
            bounds.width,
            bounds.height,
            scale
          );
          snapshots.push({ ...snapshotBase, canvas });
        } catch {
          skipped(element);
        }
      });

      const delayed = await Promise.all(delayedSnapshots);
      delayed.forEach((snapshot) => {
        if (snapshot) snapshots.push(snapshot);
      });
      snapshots.sort((a, b) => a.zIndex - b.zIndex || a.order - b.order);

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, width * scale);
      canvas.height = Math.max(1, height * scale);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create the map export canvas.');
      context.scale(scale, scale);
      context.fillStyle = '#0a1017';
      context.fillRect(0, 0, width, height);
      snapshots.forEach((snapshot) => {
        context.globalAlpha = snapshot.opacity;
        context.drawImage(
          snapshot.canvas,
          snapshot.x,
          snapshot.y,
          snapshot.width,
          snapshot.height
        );
      });
      context.globalAlpha = 1;

      if (topColorbarSpec) {
        const colorbarGradient = context.createLinearGradient(0, 0, width, 0);
        const stopPattern = /(#[0-9a-f]{3,8}|rgba?\([^)]*\)|[a-z]+)\s+([\d.]+)%/gi;
        let stopMatch: RegExpExecArray | null;
        let colorStopCount = 0;
        while ((stopMatch = stopPattern.exec(topColorbarSpec.gradient))) {
          colorbarGradient.addColorStop(
            Math.max(0, Math.min(1, Number(stopMatch[2]) / 100)),
            stopMatch[1]!
          );
          colorStopCount += 1;
        }
        context.fillStyle = colorStopCount > 0 ? colorbarGradient : '#172332';
        context.fillRect(0, 0, width, 11);

        context.font = 'bold 11px Arial, sans-serif';
        context.textBaseline = 'top';
        topColorbarSpec.ticks.forEach((tick) => {
          const pct = Math.max(0, Math.min(100, tick.pct));
          const x = (width * pct) / 100;
          context.textAlign = pct <= 2 ? 'left' : pct >= 98 ? 'right' : 'center';
          context.lineWidth = 3;
          context.strokeStyle = 'rgba(0, 0, 0, 0.92)';
          context.strokeText(tick.label, x, 13);
          context.fillStyle = tick.highlight ? '#ffb32c' : '#ffffff';
          context.fillText(tick.label, x, 13);
        });

        const titleWidth = Math.min(width - 24, context.measureText(topColorbarSpec.title).width + 20);
        context.fillStyle = 'rgba(17, 17, 17, 0.92)';
        context.fillRect((width - titleWidth) / 2, 31, titleWidth, 20);
        context.font = 'bold 12px Arial, sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillStyle = '#ffffff';
        context.fillText(topColorbarSpec.title, width / 2, 41, Math.max(1, width - 32));
      }

      const footerHeight = 42;
      const footerY = height - footerHeight;
      context.fillStyle = 'rgba(7, 11, 16, 0.9)';
      context.fillRect(0, footerY, width, footerHeight);
      context.textAlign = 'left';
      context.textBaseline = 'middle';
      context.font = '600 11px Arial, sans-serif';
      context.fillStyle = '#f1f5f9';
      const parameterLabel =
        activeNwpProduct ||
        (activeOverlays.stationRadar
          ? singleRadarProduct
          : activeOverlays.liveRadar
            ? mosaicProduct
            : 'Operations Map');
      const metadataLine = `${nwpModel.toUpperCase()} · ${parameterLabel} · Init ${modelRunIso.initLabel} · Valid ${modelRunIso.validLabel} · F${String(forecastHour).padStart(3, '0')}`;
      context.fillText(metadataLine, 12, footerY + 13, Math.max(1, width - 24));
      context.font = '10px Arial, sans-serif';
      context.fillStyle = '#cbd5e1';
      context.fillText(
        'FOT Meteorological Services (@natlforecast) — ECCC/511 disclaimer',
        12,
        footerY + 31,
        Math.max(1, width - 24)
      );

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error('The browser could not encode the map as a PNG.'));
        }, 'image/png');
      });
      const modelSlug = nwpModel.replace(/[^a-z0-9_-]/gi, '_');
      const parameterSlug = parameterLabel.replace(/[^a-z0-9_-]/gi, '_');
      const initSlug = formatGribRun(activeModelRunIso) || 'unknown-run';
      const fileName = `fot-met_${modelSlug}_${parameterSlug}_${initSlug}_f${String(forecastHour).padStart(3, '0')}.png`;
      const objectUrl = URL.createObjectURL(blob);
      const download = document.createElement('a');
      download.href = objectUrl;
      download.download = fileName;
      document.body.appendChild(download);
      download.click();
      download.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

      const skippedSummary = [
        skippedTiles ? `${skippedTiles} CORS-blocked basemap tile${skippedTiles === 1 ? '' : 's'}` : '',
        skippedLayers ? `${skippedLayers} tainted/unsupported overlay${skippedLayers === 1 ? '' : 's'}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      if (skippedSummary) {
        const notice = `PNG saved; skipped ${skippedSummary}.`;
        console.warn(`Map PNG export: ${notice}`);
        setMapExportNotice(notice);
      } else {
        setMapExportNotice('PNG image saved.');
      }
      window.setTimeout(() => setMapExportNotice(''), 6000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Map PNG export failed:', error);
      setMapExportNotice(`PNG export failed: ${message}`);
      window.setTimeout(() => setMapExportNotice(''), 6000);
    } finally {
      setIsExportingMapImage(false);
    }
  };

  const handleSelectRegion = (region: RegionPreset) => {
    setActiveRegionId(region.id);
    mapRef.current?.setView([region.lat, region.lng], region.zoom, { animate: true });
  };

  return (
    <div className="flex flex-col lg:h-[calc(100vh-56px)] bg-[#070b10] overflow-hidden">
      {/* Top WeatherBell-Style Model Transport & Scrubber Toolbar */}
      <div className="bg-[#0d151f] border-b border-[#1c2838] px-3 py-1.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        {/* Left: Panel Toggles & Playback Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLeftRailOpen((v) => !v)}
            title="Toggle Parameter Selection"
            className={`p-1.5 rounded border transition-colors cursor-pointer ${
              leftRailOpen
                ? 'bg-[#172332] border-[#2c3f56] text-slate-100'
                : 'bg-[#090e14] border-[#1a2432] text-slate-400 hover:text-slate-100'
            }`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setRightRailOpen((v) => !v)}
            title="Toggle Region & Site Selection"
            className={`p-1.5 rounded border transition-colors cursor-pointer ${
              rightRailOpen
                ? 'bg-[#172332] border-[#2c3f56] text-slate-100'
                : 'bg-[#090e14] border-[#1a2432] text-slate-400 hover:text-slate-100'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>

          <span className="h-4 w-px bg-[#1e2c3d] mx-1" />

          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            title={isPlaying ? 'Pause forecast animation' : 'Play forecast animation'}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
              isPlaying
                ? 'bg-[#ffb32c] text-[#070b10]'
                : 'bg-[#172332] hover:bg-[#1f2e42] text-slate-100 border border-[#2a3b50]'
            }`}
          >
            {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            <span className="hidden sm:inline">{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setTimelineStep(0);
            }}
            title="Reset to Live / +0h"
            className="p-1.5 rounded bg-[#090e14] hover:bg-[#172332] border border-[#1a2432] text-slate-300 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Center: Unified Single Top Timeline Scrubber (-120m Obs Radar .. Live/+0h .. Dynamic Model Horizon) */}
        <div className="flex-1 min-w-[220px] max-w-2xl flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTimelineStep(timelineSlots[0] ?? -12)}
            aria-label="Jump to -120m observed radar"
            title="Jump to -120m"
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <ChevronsLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setTimelineStep(timelineSlots[Math.max(0, activeSlotIndex - 1)] ?? -12)}
            aria-label="Step back 1 timeline frame"
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <input
            type="range"
            aria-label="Unified radar and model timeline scrubber"
            min={0}
            max={Math.max(0, timelineSlots.length - 1)}
            step={1}
            value={activeSlotIndex}
            onChange={(e) => {
              const idx = Number(e.target.value);
              setTimelineStep(timelineSlots[idx] ?? 0);
            }}
            className="flex-1 accent-[#ffb32c] cursor-pointer h-1.5"
          />

          <button
            type="button"
            onClick={() =>
              setTimelineStep(
                timelineSlots[Math.min(timelineSlots.length - 1, activeSlotIndex + 1)] ?? 0
              )
            }
            aria-label="Step forward 1 timeline frame"
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setTimelineStep(timelineSlots[timelineSlots.length - 1] ?? 0)}
            aria-label={`Jump to +${activeModelEntry.maxHour}h horizon`}
            title={`Jump to +${activeModelEntry.maxHour}h`}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <ChevronsRight className="w-4 h-4" />
          </button>

          <span
            className={`font-mono text-xs font-semibold tabular-nums w-24 text-right shrink-0 ${
              snappedTimelineStep < 0 ? 'text-sky-300' : 'text-[#ffb32c]'
            }`}
          >
            {snappedTimelineStep < 0
              ? `${snappedTimelineStep * 10}m OBS`
              : snappedTimelineStep === 0
              ? 'LIVE · +0h'
              : `+${snappedTimelineStep}h FCST`}
          </span>
        </div>

        {/* Right: Basemap Style + Admin Add Site */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleSaveMapImage()}
            disabled={isExportingMapImage}
            aria-label="Save map image as PNG"
            title={mapExportNotice || 'Save the current Operations Map as a PNG image'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold bg-[#172332] hover:bg-[#1f2e42] disabled:opacity-60 border border-[#2a3b50] text-slate-100 rounded transition-colors cursor-pointer disabled:cursor-wait whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isExportingMapImage ? 'Exporting…' : 'Save PNG'}</span>
          </button>
          {mapExportNotice && (
            <span
              role="status"
              aria-live="polite"
              className="hidden xl:inline max-w-48 truncate text-[10px] text-slate-300"
              title={mapExportNotice}
            >
              {mapExportNotice}
            </span>
          )}
          <select
            aria-label="Basemap style"
            value={basemapStyle}
            onChange={(e) => setBasemapStyle(e.target.value as BasemapStyle)}
            className="bg-[#090e14] border border-[#1f2c3d] text-slate-200 text-xs rounded px-2.5 py-1 focus:outline-none focus:border-[#ffb32c] cursor-pointer"
          >
            <option value="dark-terrain">Dark Terrain + Borders</option>
            <option value="esri-satellite">Satellite + Borders (Ref)</option>
            <option value="esri-dark">ESRI Dark Gray + Borders</option>
            <option value="esri-light">ESRI Light Gray + Borders</option>
            <option value="esri-topo">ESRI Topographic</option>
            <option value="esri-streets">ESRI Street Map</option>
            <option value="osm">OpenStreetMap</option>
            <option value="vector">Vector Offline Base</option>
          </select>

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setEditingSite(null);
                setManageOpen(true);
                setRightRailOpen(true);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Site</span>
            </button>
          )}
        </div>
      </div>

      {/* Main 3-Column Workbench */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* LEFT RAIL: Parameter Selection */}
        {leftRailOpen && (
          <aside className="w-full lg:w-[280px] xl:w-[295px] shrink-0 bg-[#0b1118] border-b lg:border-b-0 lg:border-r border-[#1a2432] flex flex-col max-h-[380px] lg:max-h-none">
            <div className="px-3.5 py-2.5 bg-[#15202d] border-b border-[#1f2e40] flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-100">Parameter Selection</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setHrdpsAuditOpen(true)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0a1017] border border-[#243447] hover:border-[#ffb32c] text-[10px] font-mono text-sky-300 hover:text-[#ffb32c] cursor-pointer transition-colors"
                  title="Inspect Continental HRDPS 2.5 km & WEonG 4.1–4.3 GRIB2 availability audit"
                >
                  <ClipboardCheck className="w-3 h-3" />
                  <span>HRDPS Audit</span>
                </button>
                <span className="text-[10px] font-mono tabular-nums text-slate-400">
                  {activeLayerLabels.length} active
                </span>
              </div>
            </div>

            {/* Active Model & Run Summary Block + Categorized Model Selector */}
            <div className="px-3.5 py-3 border-b border-[#16202c] space-y-2.5 bg-[#090e14]">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] text-slate-400 truncate">
                  {activeLayerLabels.length > 0
                    ? activeLayerLabels.slice(0, 2).join(' + ')
                    : 'Base Map Only'}
                </div>
                <span
                  className={`text-[10px] font-mono shrink-0 ${
                    (hasActiveBinaryGrib || nwpStatus === 'Live')
                      ? 'text-emerald-400'
                      : nwpStatus === 'Fallback/Cached'
                      ? 'text-[#ffb32c]'
                      : 'text-rose-400'
                  }`}
                  title={hasActiveBinaryGrib ? undefined : nwpError || undefined}
                >
                  {nwpLoading && !hasActiveBinaryGrib
                    ? 'Updating…'
                    : hasActiveBinaryGrib || nwpStatus === 'Live'
                    ? '● Live'
                    : nwpStatus === 'Fallback/Cached'
                    ? '▲ Cached'
                    : 'Unavailable'}
                </span>
              </div>

              <ModelSelectorDrawer
                activeModelId={nwpModel}
                activeForecastHour={forecastHour}
                modelRunMetaMap={modelRunMetaMap}
                onSelectModel={handleSelectModel}
              />

              {modelSwitchNotice && (
                <div className="flex items-start justify-between gap-2 rounded border border-amber-500/30 bg-amber-500/[0.08] px-2 py-1.5 text-[10px] leading-snug text-amber-100">
                  <span>{modelSwitchNotice}</span>
                  <button
                    type="button"
                    onClick={() => setModelSwitchNotice(null)}
                    aria-label="Dismiss model switch notice"
                    className="shrink-0 text-amber-300/70 hover:text-amber-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between gap-1.5 text-[11px] font-mono text-slate-300 border-b border-[#1b2736] pb-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Clock className="w-3 h-3 text-[#ffb32c] shrink-0" />
                  <span className="truncate">Init: {modelRunIso.initLabel}</span>
                  <span className="text-slate-600">·</span>
                  <span className="text-[#ffb32c] shrink-0">
                    {snappedTimelineStep < 0 ? `${snappedTimelineStep * 10}m` : `+${forecastHour}h`}
                  </span>
                </div>
                {(nwpPreloadProgress || radarPreloadProgress) && (
                  <span
                    className={`text-[10px] tabular-nums shrink-0 ${
                      (nwpPreloadProgress && nwpPreloadProgress.ready >= nwpPreloadProgress.total) ||
                      (!nwpPreloadProgress && radarPreloadProgress && radarPreloadProgress.ready >= radarPreloadProgress.total)
                        ? 'text-emerald-400'
                        : nwpPreloadProgress && nwpPreloadProgress.ready + nwpPreloadProgress.failed >= nwpPreloadProgress.total
                        ? 'text-amber-400'
                        : 'text-sky-300'
                    }`}
                  >
                    {nwpPreloadProgress
                      ? `Model Frames ${nwpPreloadProgress.ready}/${nwpPreloadProgress.total}${
                          nwpPreloadProgress.failed ? ` · ${nwpPreloadProgress.failed} unavailable` : ''
                        }`
                      : radarPreloadProgress!.ready >= radarPreloadProgress!.total
                      ? `Cached ${radarPreloadProgress!.ready}/${radarPreloadProgress!.total}`
                      : `Caching ${radarPreloadProgress!.ready}/${radarPreloadProgress!.total}`}
                  </span>
                )}
              </div>

              {/* Filter: All | SPC Meso | Act | ★ | Bundles + Search */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1.5 text-[10.5px]">
                  <div className="grid grid-cols-5 flex-1 rounded bg-[#070b10] border border-[#1a2432] p-0.5 gap-0.5">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'spc', label: 'SPC' },
                        { id: 'active', label: `Act(${activeLayerLabels.length})` },
                        { id: 'favorites', label: `★(${favoriteKeys.length})` },
                        { id: 'bundles', label: `Bnd(${savedBundles.length})` },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setParamFilterTab(tab.id)}
                        className={`px-1 py-0.5 rounded text-[9.5px] font-medium cursor-pointer transition-colors whitespace-nowrap truncate ${
                          paramFilterTab === tab.id
                            ? 'bg-[#ffb32c]/20 text-[#ffb32c] font-semibold'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-[9.5px] font-mono text-slate-500 shrink-0 tabular-nums">
                    {getCatalogParameterCount(nwpModel)}
                  </span>
                </div>

                {paramFilterTab === 'spc' && (
                  <div className="grid grid-cols-4 gap-1 pt-0.5">
                    {SPC_MESO_TABS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setActiveSpcTab(t.id)}
                        title={t.label}
                        className={`px-1.5 py-1 rounded text-[9.5px] font-mono border truncate cursor-pointer transition-colors ${
                          activeSpcTab === t.id
                            ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                            : 'bg-[#070b10] border-[#1a2432] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {t.shortLabel}
                      </button>
                    ))}
                  </div>
                )}

                <div className="relative">
                  <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={paramSearch}
                    onChange={(e) => setParamSearch(e.target.value)}
                    placeholder={
                      paramFilterTab === 'spc'
                        ? 'Filter SPC meso parameters...'
                        : 'Search products or bundles...'
                    }
                    className="w-full bg-[#070b10] border border-[#1a2432] rounded pl-7 pr-6 py-1 text-[11px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#ffb32c]"
                  />
                  {paramSearch && (
                    <button
                      type="button"
                      onClick={() => setParamSearch('')}
                      aria-label="Clear parameter search"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Scrollable Parameter Accordion List / Saved Bundles Drawer */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#15202c]">
              {/* Saved Bundles View (when Bundles tab is active or search matches bundles) */}
              {(paramFilterTab === 'bundles' ||
                (paramSearch.trim().length > 0 &&
                  savedBundles.some(
                    (b) =>
                      b.name.toLowerCase().includes(paramSearch.trim().toLowerCase()) ||
                      b.description?.toLowerCase().includes(paramSearch.trim().toLowerCase())
                  ))) && (
                <div className="p-3 bg-[#090e14] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-slate-300 flex items-center gap-1.5">
                      <Bookmark className="w-3 h-3 text-[#ffb32c]" />
                      <span>Saved Bundles</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsSavingBundle((v) => !v)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141f2d] hover:bg-[#1c2b3d] border border-[#26384e] text-[10px] font-mono text-[#ffb32c] cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Save Current</span>
                    </button>
                  </div>

                  {isSavingBundle && (
                    <form onSubmit={handleCreateBundle} className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={bundleDraftName}
                        onChange={(e) => setBundleDraftName(e.target.value)}
                        placeholder="Bundle name (e.g. Lake-Effect Setup)"
                        className="flex-1 bg-[#070b10] border border-[#243447] rounded px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ffb32c]"
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="px-2 py-1 rounded bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] text-[10px] font-semibold cursor-pointer"
                      >
                        Save
                      </button>
                    </form>
                  )}

                  <div className="space-y-1.5">
                    {savedBundles
                      .filter((b) => {
                        const pq = paramSearch.trim().toLowerCase();
                        if (!pq) return true;
                        return (
                          b.name.toLowerCase().includes(pq) ||
                          (b.description || '').toLowerCase().includes(pq)
                        );
                      })
                      .map((bundle) => {
                        const isApplied = activeBundleId === bundle.id;
                        return (
                          <div
                            key={bundle.id}
                            className={`rounded-md border p-2 transition-colors ${
                              isApplied
                                ? 'bg-[#162333] border-[#ffb32c]/70'
                                : 'bg-[#0b1118] border-[#1a2432] hover:border-[#2a3b50]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => applySavedBundle(bundle)}
                                className="flex-1 text-left cursor-pointer min-w-0"
                              >
                                <div className="text-[11.5px] font-semibold text-slate-100 leading-snug">
                                  {bundle.name}
                                </div>
                                {bundle.description && (
                                  <div className="text-[10px] text-slate-400 leading-snug mt-0.5">
                                    {bundle.description}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[9.5px] font-mono text-slate-400">
                                  {bundle.model && (
                                    <span className="text-[#ffb32c] uppercase">{bundle.model}</span>
                                  )}
                                  {bundle.level && (
                                    <span>· {formatLevelDisplay(bundle.level)}</span>
                                  )}
                                  {bundle.overlays.length > 0 && (
                                    <span>· +{bundle.overlays.length} ops</span>
                                  )}
                                </div>
                              </button>
                              {!bundle.isDefault && (
                                <button
                                  type="button"
                                  onClick={() => deleteSavedBundle(bundle.id)}
                                  aria-label={`Delete bundle ${bundle.name}`}
                                  className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer shrink-0"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Client Site Pins Toggle Row */}
              {paramFilterTab !== 'bundles' && paramFilterTab !== 'spc' && (
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-[#0b1118] hover:bg-[#101822]">
                <label className="flex items-center gap-2.5 cursor-pointer select-none">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={showSitePins}
                    onClick={() => setShowSitePins((v) => !v)}
                    className={`w-4 h-4 rounded-[3px] flex items-center justify-center border transition-colors cursor-pointer ${
                      showSitePins
                        ? 'bg-[#ffb32c] border-[#ffb32c] text-[#070b10]'
                        : 'bg-[#070b10] border-[#243244] text-transparent'
                    }`}
                  >
                    <Check className="w-3 h-3 stroke-[3]" />
                  </button>
                  <span className="text-xs font-medium text-slate-100">
                    Client Site Pins ({filteredSites.length})
                  </span>
                </label>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              </div>
              )}

              {/* SPC Mesoanalysis Category View */}
              {paramFilterTab === 'spc' && (() => {
                const pq = paramSearch.trim().toLowerCase();
                const tabInfo = SPC_MESO_TABS.find((t) => t.id === activeSpcTab);
                const spcItems = OVERLAY_CATALOG.filter((o) => {
                  if (o.isNwpGrid && !isModelProductAvailable(nwpModel, o.key)) return false;
                  if (!o.spcTabs?.includes(activeSpcTab)) return false;
                  if (!pq) return true;
                  return (
                    o.label.toLowerCase().includes(pq) ||
                    o.shortLabel.toLowerCase().includes(pq) ||
                    o.tooltip.toLowerCase().includes(pq) ||
                    o.searchTags?.some((t) => t.toLowerCase().includes(pq))
                  );
                });
                return (
                  <div className="pb-2">
                    <div className="px-3.5 py-2 bg-[#090e14] border-b border-[#16202c] flex items-center justify-between">
                      <span className="text-[10.5px] font-mono uppercase tracking-[0.08em] text-sky-300 font-semibold">
                        SPC · {tabInfo?.label}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {spcItems.length} fields
                      </span>
                    </div>
                    {spcItems.map((item) => {
                      const checked = Boolean(activeOverlays[item.key]);
                      const isFav = favoriteKeys.includes(item.key);
                      const dotClass = getLayerDotClass(item, checked);
                      const statusText = getOverlayFeedStatus(item);
                      const rawLv = nwpLevelOverrides[item.key] || item.defaultLevel || '850';
                      const rawSm =
                        nwpSubModeOverrides[item.key] ||
                        item.defaultWindow ||
                        item.defaultSubMode ||
                        'default';
                      const norm =
                        nwpModel === 'hrdps'
                          ? normalizeHrdpsSelection(item.key, rawLv, rawSm)
                          : { level: rawLv, subMode: rawSm };
                      return (
                        <React.Fragment key={`spc-${item.key}`}>
                          <div
                            onClick={() => toggleOverlay(item.key)}
                            title={`${item.tooltip} · Feed: ${statusText}`}
                            className={`px-3.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer select-none transition-colors ${
                              checked
                                ? 'bg-[#131d29] text-slate-100'
                                : 'hover:bg-[#0f1720] text-slate-400'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-3.5 h-3.5 rounded-[3px] flex items-center justify-center border shrink-0 transition-colors ${
                                  checked
                                    ? 'bg-[#ffb32c] border-[#ffb32c] text-[#070b10]'
                                    : 'bg-[#070b10] border-[#263547] text-transparent'
                                }`}
                              >
                                <Check className="w-2.5 h-2.5 stroke-[3]" />
                              </span>
                              <span className="text-xs truncate">{item.label}</span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleFavorite(item.key);
                                }}
                                aria-label={isFav ? `Unfavorite ${item.label}` : `Favorite ${item.label}`}
                                className={`p-0.5 cursor-pointer transition-colors ${
                                  isFav ? 'text-[#ffb32c]' : 'text-slate-600 hover:text-slate-300'
                                }`}
                              >
                                <Star className={`w-3 h-3 ${isFav ? 'fill-[#ffb32c]' : ''}`} />
                              </button>
                              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                            </div>
                          </div>

                          {item.isNwpGrid && checked && (
                            <VerticalLevelControls
                              item={item}
                              nwpModel={nwpModel}
                              currentLevel={norm.level}
                              currentSubMode={norm.subMode}
                              onChangeLevel={(lv) =>
                                setNwpLevelOverrides((prev) => ({ ...prev, [item.key]: lv }))
                              }
                              onChangeSubMode={(sm) => {
                                setNwpSubModeOverrides((prev) => ({ ...prev, [item.key]: sm }));
                                if (nwpModel === 'hrdps' && forecastHour < 1 && isHrdpsMinHour1Product(item.key, sm)) {
                                  setTimelineStep(1);
                                }
                              }}
                            />
                          )}
                        </React.Fragment>
                      );
                    })}
                    {activeSpcTab === 'beta' && (
                      <div className="px-3.5 pt-2">
                        <div className="text-[10px] font-mono text-slate-400 bg-[#070b10] border border-[#1a2432] rounded p-2">
                          Click anywhere on the map to inspect the live interactive Hodograph &amp; Bunkers RM/LM in the Probe panel.
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {paramFilterTab !== 'bundles' && paramFilterTab !== 'spc' && OVERLAY_GROUPS.map((group) => {
                const pq = paramSearch.trim().toLowerCase();
                const allItems = OVERLAY_CATALOG.filter(
                  (o) =>
                    o.groupId === group.id &&
                    (!o.isNwpGrid || isModelProductAvailable(nwpModel, o.key))
                );
                const matchesSearch = (item: OverlayMeta) => {
                  if (!pq) return true;
                  return (
                    item.label.toLowerCase().includes(pq) ||
                    item.shortLabel.toLowerCase().includes(pq) ||
                    item.tooltip.toLowerCase().includes(pq) ||
                    (item.subGroup && item.subGroup.toLowerCase().includes(pq)) ||
                    item.searchTags?.some((t) => t.toLowerCase().includes(pq))
                  );
                };
                const items = allItems.filter((i) => {
                  if (paramFilterTab === 'active' && !activeOverlays[i.key]) return false;
                  if (paramFilterTab === 'favorites' && !favoriteKeys.includes(i.key)) return false;
                  return matchesSearch(i);
                });
                if (items.length === 0) return null;

                const isOpen =
                  Boolean(pq) ||
                  paramFilterTab === 'active' ||
                  paramFilterTab === 'favorites' ||
                  expandedGroups[group.id];
                const activeCount = allItems.filter((i) => activeOverlays[i.key]).length;
                const uniqueSubGroups = new Set(items.map((i) => i.subGroup).filter(Boolean));
                const showSubGroups = uniqueSubGroups.size > 1;

                return (
                  <div key={group.id}>
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.id)}
                      className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#101822] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-slate-200 truncate">
                          {group.title}
                        </span>
                        {activeCount > 0 && (
                          <span className="text-[10px] font-mono text-[#ffb32c]">
                            ({activeCount})
                          </span>
                        )}
                      </div>
                      {isOpen ? (
                        <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      )}
                    </button>

                    {isOpen && (
                      <div className="pb-1.5">
                        {items.map((item, idx) => {
                          const prevSub = idx > 0 ? items[idx - 1].subGroup : undefined;
                          const renderSubHeader = showSubGroups && item.subGroup && item.subGroup !== prevSub;
                          const checked = Boolean(activeOverlays[item.key]);
                          const isFav = favoriteKeys.includes(item.key);
                          const dotClass = getLayerDotClass(item, checked);
                          const statusText = getOverlayFeedStatus(item);
                          const labelSuffix =
                            item.key === 'ecccAlerts'
                              ? ` (${ecccAlerts.length})`
                              : item.key === 'surfaceObs'
                              ? ` (${surfaceStations.length})`
                              : item.key === 'plowActivity'
                              ? ` (${plowVehicles.length})`
                              : item.key === 'powerOutages'
                              ? ` (${outageClusters.length})`
                              : '';
                          const rawLv = nwpLevelOverrides[item.key] || item.defaultLevel || '850';
                          const rawSm =
                            nwpSubModeOverrides[item.key] ||
                            item.defaultWindow ||
                            item.defaultSubMode ||
                            'default';
                          const norm =
                            nwpModel === 'hrdps'
                              ? normalizeHrdpsSelection(item.key, rawLv, rawSm)
                              : { level: rawLv, subMode: rawSm };
                          return (
                            <React.Fragment key={item.key}>
                              {renderSubHeader && (
                                <div className="px-3.5 pt-2 pb-0.5 text-[9.5px] font-mono uppercase tracking-[0.08em] text-slate-500">
                                  {item.subGroup}
                                </div>
                              )}
                              <div
                                onClick={() => toggleOverlay(item.key)}
                                title={`${item.tooltip} · Feed: ${statusText}`}
                                className={`px-3.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer select-none transition-colors ${
                                  checked
                                    ? 'bg-[#131d29] text-slate-100'
                                    : 'hover:bg-[#0f1720] text-slate-400'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`w-3.5 h-3.5 rounded-[3px] flex items-center justify-center border shrink-0 transition-colors ${
                                      checked
                                        ? 'bg-[#ffb32c] border-[#ffb32c] text-[#070b10]'
                                        : 'bg-[#070b10] border-[#263547] text-transparent'
                                    }`}
                                  >
                                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                                  </span>
                                  <span className="text-xs truncate">
                                    {item.label}
                                    {labelSuffix}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {checked && (
                                    <span
                                      className={`text-[9px] font-mono ${
                                        statusText === 'Live'
                                          ? 'text-emerald-400'
                                          : statusText === 'Fallback/Cached'
                                          ? 'text-[#ffb32c]'
                                          : 'text-rose-400'
                                      }`}
                                    >
                                      {statusText === 'Live' ? 'LIVE' : statusText === 'Fallback/Cached' ? 'FBK' : 'ERR'}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleFavorite(item.key);
                                    }}
                                    aria-label={isFav ? `Unfavorite ${item.label}` : `Favorite ${item.label}`}
                                    className={`p-0.5 cursor-pointer transition-colors ${
                                      isFav ? 'text-[#ffb32c]' : 'text-slate-600 hover:text-slate-300'
                                    }`}
                                  >
                                    <Star className={`w-3 h-3 ${isFav ? 'fill-[#ffb32c]' : ''}`} />
                                  </button>
                                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                                </div>
                              </div>

                              {item.isNwpGrid && checked && (
                                <VerticalLevelControls
                                  item={item}
                                  nwpModel={nwpModel}
                                  currentLevel={norm.level}
                                  currentSubMode={norm.subMode}
                                  onChangeLevel={(lv) =>
                                    setNwpLevelOverrides((prev) => ({ ...prev, [item.key]: lv }))
                                  }
                                  onChangeSubMode={(sm) => {
                                    setNwpSubModeOverrides((prev) => ({ ...prev, [item.key]: sm }));
                                    if (nwpModel === 'hrdps' && forecastHour < 1 && isHrdpsMinHour1Product(item.key, sm)) {
                                      setTimelineStep(1);
                                    }
                                  }}
                                />
                              )}

                              {item.key === 'surfaceObs' && checked && (
                                <div className="px-3.5 py-2.5 bg-[#090e14] border-y border-[#16202c] space-y-2">
                                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                                    <span>PLOT FIELDS · CLICK STATION FOR GRAPHS</span>
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {(
                                      [
                                        { id: 'temp', label: 'Temp' },
                                        { id: 'dewPoint', label: 'Dew Pt' },
                                        { id: 'windBarb', label: 'Wind Barb' },
                                        { id: 'mslp', label: 'MSLP' },
                                        { id: 'wx', label: 'Vis/Wx' },
                                      ] as const
                                    ).map((fld) => (
                                      <button
                                        key={fld.id}
                                        type="button"
                                        onClick={() =>
                                          setMesonetFields((prev) => ({ ...prev, [fld.id]: !prev[fld.id] }))
                                        }
                                        className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer transition-colors ${
                                          mesonetFields[fld.id]
                                            ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                                            : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                                        }`}
                                      >
                                        {fld.label}
                                      </button>
                                    ))}
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {(['ALL', 'ECCC', 'NWS', 'RWIS', 'TEMPEST'] as const).map((net) => (
                                      <button
                                        key={net}
                                        type="button"
                                        onClick={() => setMesonetNetworkFilter(net)}
                                        className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border cursor-pointer ${
                                          mesonetNetworkFilter === net
                                            ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c]'
                                            : 'bg-[#070b10] border-[#1a2432] text-slate-500 hover:text-slate-300'
                                        }`}
                                      >
                                        {net}
                                      </button>
                                    ))}
                                  </div>

                                  {/* Interactive Mesonet Station Density & Auto-Declutter Control */}
                                  <div className="pt-1.5 border-t border-[#16202c] space-y-1.5">
                                    <div className="flex items-center justify-between text-[9.5px] font-mono">
                                      <span className="text-slate-400">
                                        DENSITY:{' '}
                                        <b className="text-slate-100">
                                          {mesonetDensity <= 35
                                            ? 'Sparse'
                                            : mesonetDensity <= 70
                                            ? 'Balanced'
                                            : mesonetDensity < 95
                                            ? 'Dense'
                                            : 'All Stations'}
                                        </b>{' '}
                                        ({mesonetDensity}%)
                                      </span>
                                      <span className="text-cyan-300 tabular-nums">
                                        {mesonetVisibleCount}/{surfaceStations.length}
                                      </span>
                                    </div>
                                    <input
                                      type="range"
                                      aria-label="Mesonet station density"
                                      min={20}
                                      max={100}
                                      step={5}
                                      value={mesonetDensity}
                                      onChange={(e) => setMesonetDensity(Number(e.target.value))}
                                      className="w-full accent-[#ffb32c] cursor-pointer h-1.5"
                                    />
                                    <div className="flex items-center justify-between gap-2">
                                      <label className="inline-flex items-center gap-1.5 text-[9.5px] font-mono text-slate-300 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={mesonetAutoDeclutter}
                                          onChange={(e) => setMesonetAutoDeclutter(e.target.checked)}
                                          className="accent-[#ffb32c] cursor-pointer"
                                        />
                                        <span>Zoom Auto-Declutter</span>
                                      </label>
                                      <div className="flex items-center gap-1 text-[9px] font-mono">
                                        {[30, 60, 100].map((val) => (
                                          <button
                                            key={val}
                                            type="button"
                                            onClick={() => setMesonetDensity(val)}
                                            className={`px-1.5 py-px rounded border cursor-pointer ${
                                              mesonetDensity === val
                                                ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c]'
                                                : 'bg-[#070b10] border-[#1a2432] text-slate-500 hover:text-slate-200'
                                            }`}
                                          >
                                            {val === 30 ? 'Sparse' : val === 60 ? 'Bal' : 'All'}
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {item.key === 'roadConditions' && checked && (
                                <div className="px-3.5 py-2.5 bg-[#090e14] border-y border-[#16202c] space-y-1.5">
                                  <div className="flex items-center justify-between text-[9.5px] font-mono">
                                    <span className="text-slate-400">MODEL ROAD DENSITY ({roadDensity}%)</span>
                                    <span className="text-cyan-300 tabular-nums">
                                      {internalRoadLoading ? 'Loading…' : `${visibleModelRoadCount}/${internalRoadSegments.length}`}
                                    </span>
                                  </div>
                                  <input
                                    type="range"
                                    aria-label="Model-assigned road density"
                                    min={20}
                                    max={100}
                                    step={5}
                                    value={roadDensity}
                                    onChange={(e) => setRoadDensity(Number(e.target.value))}
                                    className="w-full accent-[#ffb32c] cursor-pointer h-1.5"
                                  />
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[9px] font-mono text-slate-500">
                                      Collector roads and live 511 always show.
                                    </span>
                                    <div className="flex items-center gap-1 text-[9px] font-mono">
                                      {[30, 60, 100].map((value) => (
                                        <button
                                          key={value}
                                          type="button"
                                          onClick={() => setRoadDensity(value)}
                                          className={`px-1.5 py-px rounded border cursor-pointer ${
                                            roadDensity === value
                                              ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c]'
                                              : 'bg-[#070b10] border-[#1a2432] text-slate-500 hover:text-slate-200'
                                          }`}
                                        >
                                          {value === 30 ? 'Sparse' : value === 60 ? 'Bal' : 'All'}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              )}

                              {item.key === 'liveRadar' && checked && (
                                <div className="px-3.5 py-2.5 bg-[#090e14] border-y border-[#16202c] space-y-2">
                                  <div className="grid grid-cols-2 gap-1 bg-[#070b10] border border-[#1a2432] rounded p-0.5">
                                    <button
                                      type="button"
                                      onClick={() => switchRadarMode('mosaic')}
                                      className={`py-1 rounded text-[10px] font-mono cursor-pointer transition-colors ${
                                        radarViewMode === 'mosaic' || !activeOverlays.stationRadar
                                          ? 'bg-emerald-500/20 text-emerald-300 font-semibold'
                                          : 'text-slate-400 hover:text-slate-200'
                                      }`}
                                    >
                                      Regional Mosaic
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => switchRadarMode('single')}
                                      className={`py-1 rounded text-[10px] font-mono cursor-pointer transition-colors ${
                                        radarViewMode === 'single' && activeOverlays.stationRadar
                                          ? 'bg-[#ffb32c]/20 text-[#ffb32c] font-semibold'
                                          : 'text-slate-400 hover:text-slate-200'
                                      }`}
                                    >
                                      Single-Site 250m
                                    </button>
                                  </div>

                                  <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-[0.08em] text-slate-400">
                                    <span>1km Mosaic · MRMS + GeoMet</span>
                                    {radarPreloadProgress && (
                                      <span className="text-sky-300 tabular-nums">
                                        {radarPreloadProgress.ready >= radarPreloadProgress.total
                                          ? `Cached ${radarPreloadProgress.ready}/${radarPreloadProgress.total}`
                                          : `${radarPreloadProgress.ready}/${radarPreloadProgress.total}`}
                                      </span>
                                    )}
                                  </div>

                                  <div className="grid grid-cols-3 gap-1">
                                    {MOSAIC_PRODUCTS.map((mp) => (
                                      <button
                                        key={mp.id}
                                        type="button"
                                        onClick={() => setMosaicProduct(mp.id)}
                                        className={`py-1 px-1.5 rounded text-[10px] font-mono border transition-colors cursor-pointer whitespace-nowrap truncate ${
                                          mosaicProduct === mp.id
                                            ? 'bg-blue-600/30 border-blue-400 text-blue-200 font-semibold'
                                            : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                                        }`}
                                      >
                                        {mp.label}
                                      </button>
                                    ))}
                                  </div>

                                  <div className="flex items-center justify-between gap-2 pt-0.5 text-[9.5px] font-mono text-slate-400">
                                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                                      <input
                                        type="checkbox"
                                        checked={showGeometCoverage}
                                        onChange={(e) => setShowGeometCoverage(e.target.checked)}
                                        className="accent-sky-400 cursor-pointer"
                                      />
                                      <span>ECCC Coverage Mask</span>
                                    </label>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span>
                                        MRMS:{' '}
                                        <b className={radarTimeline?.providers.mrms === 'Live' ? 'text-emerald-400' : 'text-[#ffb32c]'}>
                                          {radarTimeline?.providers.mrms || 'Live'}
                                        </b>
                                      </span>
                                      <span className="text-slate-600">·</span>
                                      <span>
                                        GeoMet:{' '}
                                        <b className={radarTimeline?.providers.geomet === 'Live' ? 'text-emerald-400' : 'text-[#ffb32c]'}>
                                          {radarTimeline?.providers.geomet || 'Live'}
                                        </b>
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {item.key === 'stationRadar' && checked && (() => {
                                const isEccc = activeStationMeta?.network === 'ECCC';
                                const polarAvailable =
                                  activePolarSweep?.available === true ||
                                  (!isEccc && activePolarSweep?.available !== false) ||
                                  decoderStatusInfo.status === 'Live 250m Polar';
                                const isLive250 =
                                  activePolarSweep?.stationId === resolvedStationId && activePolarSweep?.available
                                    ? true
                                    : !isEccc && decoderStatusInfo.status === 'Live 250m Polar';
                                const statusBadgeText: RadarDecoderBadge = isLive250
                                  ? 'Live 250m Polar'
                                  : decoderStatusInfo.status;

                                return (
                                  <div className="px-3.5 py-2.5 bg-[#090e14] border-y border-[#16202c] space-y-2.5">
                                    <div className="grid grid-cols-2 gap-1 bg-[#070b10] border border-[#1a2432] rounded p-0.5">
                                      <button
                                        type="button"
                                        onClick={() => switchRadarMode('mosaic')}
                                        className={`py-1 rounded text-[10px] font-mono cursor-pointer transition-colors ${
                                          radarViewMode === 'mosaic' && !activeOverlays.stationRadar
                                            ? 'bg-emerald-500/20 text-emerald-300 font-semibold'
                                            : 'text-slate-400 hover:text-slate-200'
                                        }`}
                                      >
                                        Regional Mosaic
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => switchRadarMode('single')}
                                        className={`py-1 rounded text-[10px] font-mono cursor-pointer transition-colors ${
                                          radarViewMode === 'single' || activeOverlays.stationRadar
                                            ? 'bg-[#ffb32c]/20 text-[#ffb32c] font-semibold'
                                            : 'text-slate-400 hover:text-slate-200'
                                        }`}
                                      >
                                        Single-Site 250m
                                      </button>
                                    </div>

                                    {/* Honest Decoder Mode Badge + Config Toggle */}
                                    <div className="flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-[#070b10] border border-[#1a2432]">
                                      <span
                                        className={`text-[10px] font-mono font-semibold truncate ${
                                          statusBadgeText === 'Live 250m Polar'
                                            ? 'text-emerald-400'
                                            : 'text-[#ffb32c]'
                                        }`}
                                        title={decoderStatusInfo.urlSummary || statusBadgeText}
                                      >
                                        {statusBadgeText === 'Live 250m Polar' ? '● ' : '▲ '}
                                        {statusBadgeText}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setDecoderConfigOpen((v) => !v)}
                                        className="text-[9.5px] font-mono text-sky-300 hover:text-sky-200 shrink-0 cursor-pointer underline"
                                      >
                                        {decoderConfigOpen ? 'Close' : 'Decoder URL'}
                                      </button>
                                    </div>

                                    {decoderConfigOpen && (
                                      <form onSubmit={handleSaveDecoderUrl} className="p-2 rounded bg-[#070b10] border border-[#243447] space-y-1.5">
                                        <div className="text-[9.5px] font-mono text-slate-400">
                                          RADAR_DECODER_URL (for ECCC ODIM_H5 &amp; external Level 2)
                                        </div>
                                        <input
                                          type="url"
                                          value={decoderUrlDraft}
                                          onChange={(e) => setDecoderUrlDraft(e.target.value)}
                                          placeholder="https://radar-decoder.example.com"
                                          className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded px-2 py-1 text-[10.5px] font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-[#ffb32c]"
                                        />
                                        <div className="flex items-center gap-1.5">
                                          <button
                                            type="submit"
                                            className="flex-1 py-1 rounded bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] text-[10px] font-semibold cursor-pointer"
                                          >
                                            Save &amp; Connect
                                          </button>
                                          <button
                                            type="button"
                                            onClick={handleResetDecoderUrl}
                                            className="px-2 py-1 rounded bg-[#141f2d] hover:bg-[#1e2d40] border border-[#243447] text-[10px] font-mono text-slate-300 cursor-pointer"
                                          >
                                            Reset
                                          </button>
                                        </div>
                                      </form>
                                    )}

                                    <div className="flex items-center justify-between">
                                      <span className="text-[10px] font-mono uppercase tracking-[0.08em] text-slate-400">
                                        Radar Site ({effectiveStations.length})
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const st = effectiveStations.find((s) => s.id === activeRadarStationId);
                                          if (st) mapRef.current?.setView([st.lat, st.lng], 8, { animate: true });
                                        }}
                                        className="text-[10px] font-mono text-[#ffb32c] hover:underline cursor-pointer"
                                      >
                                        Center
                                      </button>
                                    </div>

                                    <select
                                      aria-label="Select radar station overlay"
                                      value={activeRadarStationId}
                                      onChange={(e) => setActiveRadarStationId(e.target.value)}
                                      className="w-full bg-[#070b10] border border-[#1f2c3d] rounded px-2 py-1 text-[11px] font-mono text-slate-100 focus:outline-none focus:border-[#ffb32c] cursor-pointer"
                                    >
                                      <optgroup label="Canada ECCC S-Band">
                                        {effectiveStations
                                          .filter((s) => s.network === 'ECCC')
                                          .map((st) => (
                                            <option key={st.id} value={st.id}>
                                              {st.id} · {st.name}
                                            </option>
                                          ))}
                                      </optgroup>
                                      <optgroup label="US WSR-88D NEXRAD (250m AWS L2)">
                                        {effectiveStations
                                          .filter((s) => s.network === 'NEXRAD')
                                          .map((st) => (
                                            <option key={st.id} value={st.id}>
                                              {st.id} · {st.name}
                                            </option>
                                          ))}
                                      </optgroup>
                                    </select>

                                    <div className="grid grid-cols-3 gap-1">
                                      {['CASKR', 'CASET', 'KBUF', 'KDTX', 'KCLE', 'KTYX'].map((id) => (
                                        <button
                                          key={id}
                                          type="button"
                                          onClick={() => setActiveRadarStationId(id)}
                                          className={`py-1 rounded text-[10px] font-mono border transition-colors cursor-pointer ${
                                            activeRadarStationId === id
                                              ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                                              : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                                          }`}
                                        >
                                          {id}
                                        </button>
                                      ))}
                                    </div>

                                    {/* Elevation Tilt Segmented Buttons (Zero Sliders) */}
                                    <div className="space-y-1">
                                      <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-400">
                                        <span>ELEVATION TILT</span>
                                        <span className="text-slate-200 tabular-nums">
                                          {activePolarSweep?.available
                                            ? `${activePolarSweep.actualElevDeg.toFixed(1)}° VCP`
                                            : isEccc && !decoderStatusInfo.reachable
                                            ? '1.5 km CAPPI'
                                            : `${radarTiltDeg.toFixed(1)}°`}
                                        </span>
                                      </div>
                                      <div className="grid grid-cols-7 gap-0.5">
                                        {RADAR_TILTS.map((tilt) => {
                                          const disabled = isEccc && !decoderStatusInfo.reachable && tilt !== 0.5;
                                          return (
                                            <button
                                              key={tilt}
                                              type="button"
                                              disabled={disabled}
                                              title={
                                                disabled
                                                  ? 'Multi-tilt ECCC sweeps require RADAR_DECODER_URL'
                                                  : `Switch to ${tilt.toFixed(1)}° elevation sweep`
                                              }
                                              onClick={() => setRadarTiltDeg(tilt)}
                                              className={`py-1 rounded text-[9.5px] font-mono tabular-nums border transition-colors ${
                                                disabled
                                                  ? 'bg-[#070b10] border-[#141e2b] text-slate-600 cursor-not-allowed'
                                                  : radarTiltDeg === tilt
                                                  ? 'bg-sky-500/25 border-sky-400 text-sky-200 font-semibold cursor-pointer'
                                                  : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200 cursor-pointer'
                                              }`}
                                            >
                                              {tilt.toFixed(1)}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>

                                    {/* Categorized 15-Product RadarScope Suite */}
                                    <div className="space-y-1.5">
                                      {RADARSCOPE_PRODUCT_GROUPS.map((grp) => (
                                        <div key={grp.title} className="space-y-1">
                                          <div className="text-[9px] font-mono uppercase tracking-[0.08em] text-slate-500">
                                            {grp.title}
                                          </div>
                                          <div className="grid grid-cols-2 gap-1">
                                            {grp.items.map((prod) => {
                                              const unavailableOnOfflineEccc =
                                                isEccc && !polarAvailable && Boolean(prod.nexradOnly);
                                              const isSelected = singleRadarProduct === prod.id;
                                              return (
                                                <button
                                                  key={prod.id}
                                                  type="button"
                                                  disabled={unavailableOnOfflineEccc}
                                                  title={
                                                    unavailableOnOfflineEccc
                                                      ? `${prod.fullName} requires RADAR_DECODER_URL for ECCC ODIM_H5 (or select a US NEXRAD site)`
                                                      : `${prod.fullName} [${prod.unit}]`
                                                  }
                                                  onClick={() => setSingleRadarProduct(prod.id)}
                                                  className={`px-2 py-1 rounded text-[10px] font-mono border text-left truncate transition-colors ${
                                                    unavailableOnOfflineEccc
                                                      ? 'bg-[#070b10] border-[#141e2b] text-slate-600 cursor-not-allowed'
                                                      : isSelected
                                                      ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold cursor-pointer'
                                                      : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200 cursor-pointer'
                                                  }`}
                                                >
                                                  {prod.label}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      ))}
                                    </div>

                                    <div className="flex items-center justify-between pt-0.5 text-[10px] font-mono text-slate-400">
                                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={showStationRangeRing}
                                          onChange={(e) => setShowStationRangeRing(e.target.checked)}
                                          className="accent-[#ffb32c] cursor-pointer"
                                        />
                                        <span>240 km Ring</span>
                                      </label>
                                      <span className="truncate text-slate-300 tabular-nums">
                                        {polarSweepLoading || stationScanLoading
                                          ? 'Decoding…'
                                          : activePolarSweep?.available
                                          ? `250m · ${activePolarSweep.iso.slice(11, 16)}Z`
                                          : activeStationScan
                                          ? `${activeStationScan.displayUtc} (${stationScans.length})`
                                          : 'No scans'}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setStationRadarOpacity((o) => (o >= 0.95 ? 0.7 : o >= 0.85 ? 1 : 0.88))
                                        }
                                        className="text-slate-300 hover:text-white cursor-pointer tabular-nums"
                                      >
                                        {Math.round(stationRadarOpacity * 100)}%
                                      </button>
                                    </div>
                                  </div>
                                );
                              })()}
                            </React.Fragment>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        {/* CENTER WORKSPACE: Model Title Strip + Interactive Map + Colorbar Legend */}
        <section className="flex-1 flex flex-col min-w-0 bg-[#070b10]">
          {/* Model Parameter & Valid Time Readout Strip */}
          <div className="px-4 py-1.5 bg-[#0b1118] border-b border-[#182230] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex items-center gap-2 min-w-0 truncate">
              <span className="font-semibold text-slate-100">
                {activeNwpProduct
                  ? `${activeModelEntry.badge} (${activeModelEntry.resolutionLabel})`
                  : activeOverlays.roadClosureProbability
                  ? 'FOT Ontario Road Closure Risk'
                  : activeOverlays.roadConditions
                  ? 'FOT Ontario 511 Road Conditions'
                  : `FOT ${activeModelEntry.badge}`}
              </span>
              <span className="text-slate-600">·</span>
              <span className="font-mono text-[11px] text-slate-400">
                {activeNwpProduct
                  ? `Init ${modelRunIso.initLabel}`
                  : activeOverlays.roadConditions
                  ? `${roadSegments.length} Live Highway Segments`
                  : `Init ${modelRunIso.initLabel}`}
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-300 truncate">
                {activeLayerLabels.slice(0, 3).join(', ') || 'Basemap View'}
              </span>
            </div>

            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums shrink-0">
              <button
                type="button"
                onClick={() => toggleOverlay('surfaceObs')}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeOverlays.surfaceObs
                    ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                    : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${activeOverlays.surfaceObs ? 'bg-cyan-400' : 'bg-slate-600'}`} />
                <span>Mesonet ({surfaceStations.length})</span>
              </button>
              <button
                type="button"
                onClick={() => switchRadarMode('mosaic')}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeOverlays.liveRadar && !activeOverlays.stationRadar
                    ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300'
                    : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${activeOverlays.liveRadar ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                <span>Regional Mosaic</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  activeOverlays.stationRadar
                    ? toggleOverlay('stationRadar')
                    : switchRadarMode('single')
                }
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeOverlays.stationRadar
                    ? 'border-[#ffb32c]/60 bg-[#ffb32c]/15 text-[#ffb32c]'
                    : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
                title="Toggle 250 m Single-Site RadarScope view"
              >
                <Radio className="w-3 h-3" />
                <span>250m Radar · {activeRadarStationId}</span>
              </button>
              <button
                type="button"
                onClick={() => toggleOverlay('cameras511')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeOverlays.cameras511
                    ? 'bg-sky-500/20 border-sky-400/60 text-sky-300'
                    : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                <Camera className="w-3 h-3" />
                <span>511 Cams ({cameras.length})</span>
              </button>
              <span className="text-slate-600">·</span>
              <span className="text-slate-400">Timeline:</span>
              <span className={`font-semibold ${timelineStep < 0 ? 'text-sky-300' : 'text-[#ffb32c]'}`}>
                {timelineStep < 0
                  ? `${timelineStep * 10}m Obs`
                  : timelineStep === 0
                  ? 'Live (+0h)'
                  : `+${forecastHour}h`}
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-200">
                {!activeNwpProduct && (activeOverlays.liveRadar || activeOverlays.stationRadar) && activeStationScan
                  ? `${activeStationScan.displayLocal} (${activeStationScan.displayUtc})`
                  : modelRunIso.validLabel}
              </span>
            </div>
          </div>

          {/* Map Canvas */}
          <div
            className={`flex-1 relative min-h-[400px] bg-[#0a1017] ${
              topColorbarSpec ? 'fot-map-has-colorbar' : ''
            }`}
          >
            {/* Top Full-Width Meteorological Colorbar + Numeric Ticks + Centered Bold Unit Title */}
            {topColorbarSpec && (
              <div className="absolute top-0 left-0 right-0 z-[415] pointer-events-none select-none">
                <div
                  className="h-[11px] w-full shadow-[0_2px_6px_rgba(0,0,0,0.7)] border-b border-black/40"
                  style={{ background: topColorbarSpec.gradient }}
                />
                <div className="relative w-full h-[18px] px-1">
                  {topColorbarSpec.ticks.map((tick) => {
                    const alignClass =
                      tick.pct <= 2
                        ? 'translate-x-0 text-left pl-1'
                        : tick.pct >= 98
                        ? '-translate-x-full text-right pr-1'
                        : '-translate-x-1/2 text-center';
                    return (
                      <div
                        key={`${tick.label}-${tick.pct}`}
                        style={{ left: `${tick.pct}%` }}
                        className={`absolute top-0 leading-none whitespace-nowrap ${alignClass}`}
                      >
                        <span
                          className={`fot-map-tick-halo text-[11px] font-bold ${
                            tick.highlight ? 'text-[#ffb32c]' : 'text-[#FFFFFF]'
                          }`}
                        >
                          {tick.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-center px-3 -mt-0.5">
                  <div className="bg-[#111111]/88 border border-white/15 backdrop-blur-sm rounded-[5px] px-3 py-0.5 shadow-[0_4px_14px_rgba(0,0,0,0.72)] text-[12px] sm:text-[13px] font-bold tracking-[-0.01em] text-[#FFFFFF] whitespace-nowrap max-w-[92%] truncate">
                    {topColorbarSpec.title}
                  </div>
                </div>
              </div>
            )}

            {isPickingLocation && (
              <div className="absolute top-12 left-14 right-3 z-[420] bg-[#0c1219]/95 border border-[#ffb32c] rounded-lg px-3.5 py-2 flex items-center justify-between text-xs text-[#ffb32c] shadow-lg">
                <span className="flex items-center gap-2 font-medium">
                  <Crosshair className="w-4 h-4" />
                  Pick Location Mode Active — Click anywhere on the map to set coordinates.
                </span>
                <button
                  type="button"
                  onClick={() => setIsPickingLocation(false)}
                  className="underline hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}

            {nwpUnavailableInfo && activeNwpProduct && !isPickingLocation && (() => {
              const isMinHour1F00 =
                nwpModel === 'hrdps' &&
                forecastHour === 0 &&
                isHrdpsMinHour1Product(activeNwpProduct, activeNwpSubMode);
              return (
                <div
                  className={`absolute top-[56px] left-14 z-[418] max-w-[min(460px,calc(100%-340px))] bg-[#0c1219]/92 backdrop-blur-md border ${
                    isMinHour1F00 ? 'border-amber-400/50' : 'border-rose-400/50'
                  } rounded-md px-3 py-2 shadow-xl flex items-start gap-2.5 text-xs`}
                >
                  <AlertTriangle
                    className={`w-4 h-4 ${isMinHour1F00 ? 'text-amber-400' : 'text-rose-400'} shrink-0 mt-0.5`}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono font-semibold uppercase tracking-[0.06em] ${
                          isMinHour1F00
                            ? 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                            : 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                        }`}
                      >
                        {isMinHour1F00 ? 'Starts at +1h (PT001H)' : `Unavailable on ${nwpModel.toUpperCase()}`}
                      </span>
                      {nwpUnavailableInfo.classification && (
                        <span className="text-[9.5px] font-mono text-slate-400">
                          {nwpUnavailableInfo.classification}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-200 leading-snug">
                      {nwpUnavailableInfo.reason}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[10px] font-mono">
                      {nwpModel === 'hrdps' && forecastHour === 0 && (
                        <button
                          type="button"
                          onClick={() => setTimelineStep(1)}
                          className="px-2 py-0.5 rounded bg-[#ffb32c]/20 border border-[#ffb32c] text-[#ffb32c] hover:bg-[#ffb32c]/30 cursor-pointer"
                        >
                          Jump to +1h (PT001H)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setHrdpsAuditOpen(true)}
                        className="px-2 py-0.5 rounded bg-[#101822] border border-[#243447] text-sky-300 hover:border-sky-400 cursor-pointer"
                      >
                        Inspect HRDPS 4.1–4.3 Audit
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div
              ref={mapDivRef}
              className={`w-full h-full min-h-[400px] ${isPickingLocation ? 'cursor-crosshair' : ''}`}
            />

            {/* Floating Map Vertical Level & Window HUD Dock (for quick slider scrubbing even when left rail is collapsed) */}
            {activeNwpItem &&
              (activeNwpItem.controlMode === 'single' ||
                activeNwpItem.controlMode === 'layer' ||
                Boolean(activeNwpItem.aglPresets?.length) ||
                Boolean(activeNwpItem.windowOptions?.length) ||
                Boolean(activeNwpItem.subModeOptions?.length)) && (
                <div className="hidden md:block absolute top-[54px] right-3 z-[412] max-w-[280px]">
                  {floatingLevelHudOpen ? (
                    <div className="w-[274px] bg-[#0c1219]/90 backdrop-blur-md border border-[#1f2e40] rounded-lg px-3 py-2 shadow-2xl space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] font-semibold text-slate-100 truncate flex items-center gap-1.5">
                          <Layers className="w-3 h-3 text-[#ffb32c] shrink-0" />
                          <span className="truncate">{activeNwpItem.shortLabel}</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => setFloatingLevelHudOpen(false)}
                          aria-label="Collapse vertical level HUD"
                          className="text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
                        >
                          <ChevronUp className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <VerticalLevelControls
                        compact
                        item={activeNwpItem}
                        nwpModel={nwpModel}
                        currentLevel={activeNwpLevel}
                        currentSubMode={activeNwpSubMode}
                        onChangeLevel={(lv) =>
                          setNwpLevelOverrides((prev) => ({ ...prev, [activeNwpItem.key]: lv }))
                        }
                        onChangeSubMode={(sm) => {
                          setNwpSubModeOverrides((prev) => ({ ...prev, [activeNwpItem.key]: sm }));
                          if (nwpModel === 'hrdps' && forecastHour < 1 && isHrdpsMinHour1Product(activeNwpItem.key, sm)) {
                            setTimelineStep(1);
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setFloatingLevelHudOpen(true)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0c1219]/90 backdrop-blur-md border border-[#1f2e40] text-[10.5px] font-mono text-slate-100 hover:border-[#ffb32c] shadow-lg cursor-pointer"
                    >
                      <Layers className="w-3 h-3 text-[#ffb32c]" />
                      <span>{formatLevelDisplay(activeNwpLevel)}</span>
                      <ChevronDown className="w-3 h-3 text-slate-400" />
                    </button>
                  )}
                </div>
              )}

            {/* Floating Radar Cursor / Click Inspector HUD */}
            {(activeOverlays.liveRadar || activeOverlays.stationRadar) && cursorInspect && (
              <div className="absolute bottom-[78px] left-3 z-[415] w-[264px] bg-[#0b1118]/92 backdrop-blur-md border border-[#1f2e40] rounded-lg px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.72)] space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-[0.08em] text-slate-400 truncate">
                    {cursorInspect.stationId} · {cursorInspect.product}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setInspectPinMode((v) => {
                          const next = !v;
                          if (!next) inspectPinnedRef.current = false;
                          return next;
                        });
                      }}
                      className={`px-1.5 py-0.5 rounded border text-[9px] font-mono cursor-pointer transition-colors ${
                        inspectPinMode
                          ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                          : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {cursorInspect.isPinned ? 'Pinned' : inspectPinMode ? 'Pin Click: On' : 'Pin Click'}
                    </button>
                    {cursorInspect.isPinned && (
                      <button
                        type="button"
                        onClick={() => {
                          inspectPinnedRef.current = false;
                          setCursorInspect((prev) => (prev ? { ...prev, isPinned: false } : null));
                        }}
                        className="text-[9px] font-mono text-slate-400 hover:text-white cursor-pointer"
                      >
                        Unpin
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-mono font-bold tabular-nums text-slate-100">
                    {cursorInspect.valueDisplay}
                    {cursorInspect.rawValue !== null && cursorInspect.unit ? ` ${cursorInspect.unit}` : ''}
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-sky-300">
                    Tilt {cursorInspect.actualElevDeg.toFixed(1)}°
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] font-mono tabular-nums text-slate-300 border-t border-[#182230] pt-1">
                  <div>
                    Beam AGL:{' '}
                    <span className="text-slate-100">
                      {cursorInspect.beamHeightAglM}m ({cursorInspect.beamHeightAglFt}ft)
                    </span>
                  </div>
                  <div className="text-right">
                    Rng/Az:{' '}
                    <span className="text-slate-100">
                      {cursorInspect.rangeKm}km @ {cursorInspect.azimuthDeg}°
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-400">
                  <span
                    className={
                      cursorInspect.sourceLabel === 'Live 250m Polar'
                        ? 'text-emerald-400'
                        : 'text-[#ffb32c]'
                    }
                  >
                    {cursorInspect.sourceLabel}
                  </span>
                  <span className="tabular-nums">
                    {cursorInspect.lat.toFixed(3)}, {cursorInspect.lng.toFixed(3)}
                  </span>
                </div>
              </div>
            )}

            {/* Bottom-Left Compact Forecast Metadata HUD */}
            <div className="absolute bottom-3 left-3 z-[415] pointer-events-none max-w-[min(470px,calc(100%-156px))]">
              <div className="bg-[#111111]/84 backdrop-blur-sm border border-white/10 rounded-[6px] px-3 py-2 shadow-[0_6px_20px_rgba(0,0,0,0.68)]">
                <div className="text-[12.5px] sm:text-[13px] font-bold text-[#FFFFFF] leading-tight truncate">
                  {hudMeta.title}
                </div>
                <div className="text-[11px] font-mono tabular-nums font-semibold text-[#E5E7EB] leading-snug mt-0.5 whitespace-nowrap truncate">
                  {hudMeta.initLine}
                </div>
                <div className="text-[11px] font-mono tabular-nums font-semibold text-[#F4F4F4] leading-snug whitespace-nowrap truncate">
                  {hudMeta.validLine}
                </div>
              </div>
            </div>

            {/* Bottom-Right Subtle Data/Map Source Wordmark */}
            <div className="absolute bottom-3 right-3 z-[415] pointer-events-none select-none">
              <div className="bg-[#111111]/82 backdrop-blur-sm border border-white/10 rounded-[6px] px-2.5 py-1.5 shadow-[0_6px_18px_rgba(0,0,0,0.62)] flex items-center gap-2">
                <svg
                  width="20"
                  height="18"
                  viewBox="0 0 24 22"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                  className="text-[#F4F4F4] shrink-0"
                >
                  <path
                    d="M2 16C6 16 7.5 11.5 12 11.5C16.5 11.5 18 16 22 16"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                  <path
                    d="M3 11.5C7 11.5 8.5 7 12 7C15.5 7 17 11.5 21 11.5"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeOpacity="0.82"
                    strokeLinecap="round"
                  />
                  <path
                    d="M5 7C8 7 9.5 3.5 12 3.5C14.5 3.5 16 7 19 7"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeOpacity="0.6"
                    strokeLinecap="round"
                  />
                </svg>
                <div className="leading-none">
                  <div className="text-[10.5px] font-bold tracking-[0.08em] text-[#F4F4F4] uppercase">
                    FOT MET
                  </div>
                  <div
                    className="text-[9px] font-mono tabular-nums text-slate-300 mt-0.5 whitespace-nowrap"
                    title={internalRoadError || hudMeta.sourceBadge}
                  >
                    {hudMeta.sourceBadge}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Compact Operational Footer & Legend Focus Strip (Primary colorbar now renders across map top) */}
          <div className="px-4 py-1.5 bg-[#0b1118] border-t border-[#182230] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300 min-w-0">
              {activeNwpProduct && nwpGrid && (
                <>
                  <button
                    type="button"
                    onClick={() => setLegendFocus('nwp')}
                    className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors ${
                      legendFocus !== 'dbz' && legendFocus !== 'roads'
                        ? 'bg-[#ffb32c]/15 border-[#ffb32c] text-[#ffb32c] font-semibold'
                        : 'bg-[#141f2d] border-[#243447] text-slate-300 hover:text-white'
                    }`}
                    title={nwpGrid.description}
                  >
                    Model Scale ({nwpGrid.unit})
                  </button>
                  <button
                    type="button"
                    onClick={() => setNwpOpacity((o) => (o >= 0.85 ? 0.55 : o >= 0.7 ? 0.9 : 0.76))}
                    className="px-2 py-0.5 rounded bg-[#070b10] border border-[#1f2c3d] text-[10px] font-mono tabular-nums text-slate-300 hover:text-white cursor-pointer"
                  >
                    {activeNwpProduct === 'ptypeComposite'
                      ? 'Shade 100% · fixed for PTYPE'
                      : `Shade ${Math.round(nwpOpacity * 100)}%`}
                  </button>
                </>
              )}
              {(activeOverlays.liveRadar || activeOverlays.stationRadar) && (
                <button
                  type="button"
                  onClick={() => setLegendFocus('dbz')}
                  className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors ${
                    legendFocus === 'dbz' || (!activeNwpProduct && legendFocus !== 'roads')
                      ? 'bg-sky-500/15 border-sky-400 text-sky-200 font-semibold'
                      : 'bg-[#141f2d] border-[#243447] text-slate-300 hover:text-white'
                  }`}
                >
                  Radar dBZ
                </button>
              )}
              {(activeOverlays.roadConditions || activeOverlays.roadClosureProbability) && (
                <button
                  type="button"
                  onClick={() => setLegendFocus('roads')}
                  className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors ${
                    legendFocus === 'roads' ||
                    (!activeNwpProduct && !activeOverlays.liveRadar && !activeOverlays.stationRadar)
                      ? 'bg-amber-500/15 border-amber-400 text-amber-200 font-semibold'
                      : 'bg-[#141f2d] border-[#243447] text-slate-300 hover:text-white'
                  }`}
                >
                  {activeOverlays.roadClosureProbability ? 'Closure Risk %' : 'Roads 0–5'}
                </button>
              )}
              {activeNwpProduct && nwpGrid && (
                <span className="hidden xl:inline-flex items-center gap-1.5 text-[10.5px] text-slate-400 truncate max-w-lg" title={nwpGrid.description}>
                  <Info className="w-3 h-3 text-slate-500 shrink-0" />
                  {nwpGrid.provenance && (
                    <span className="px-1.5 py-0.5 rounded bg-[#070b10] border border-[#1f2c3d] text-[9.5px] font-mono text-sky-300 shrink-0">
                      {nwpGrid.provenance.stream}
                      {nwpGrid.provenance.rawVariables.length > 0
                        ? ` · ${nwpGrid.provenance.rawVariables.slice(0, 2).join('+')}`
                        : ''}
                    </span>
                  )}
                  <span className="truncate">{nwpGrid.description}</span>
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono tabular-nums text-slate-400 shrink-0">
              <span>
                511 segments: <b className={ontario511Status === 'Live' ? 'text-emerald-400' : 'text-[#ffb32c]'}>{roadSegments.length}</b>
              </span>
              {activeOverlays.roadConditions && (
                <>
                  <span className="text-slate-600">·</span>
                  <span title={internalRoadError || (internalRoadLimited ? 'Showing a partial regional view; zoom in for more roads.' : 'Weather-assigned Ontario Road Network segments, not 511 reports.')}>
                    Scored roads: <b className={internalRoadError ? 'text-[#ffb32c]' : 'text-sky-300'}>
                      {internalRoadError
                        ? internalRoadError.startsWith('Loading')
                          ? 'Loading'
                          : 'Unavailable'
                        : `${internalRoadSegments.length}${internalRoadLimited ? '+' : ''}`}
                    </b>
                  </span>
                </>
              )}
              {activeOverlays.closuresIncidents && (
                <>
                  <span className="text-slate-600">·</span>
                  <span>
                    511 incidents: <b className={incidentsSource === 'Live' ? 'text-rose-300' : 'text-[#ffb32c]'}>
                      {incidentsSource === 'Live' ? `${incidents.length} live` : 'Unavailable'}
                    </b>
                  </span>
                </>
              )}
              <span className="text-slate-600">·</span>
              <span>
                Mesonet: <b className={surfaceStatus === 'Live' ? 'text-emerald-400' : 'text-[#ffb32c]'}>{surfaceStations.length} ({surfaceStatus === 'Live' ? 'Live' : 'Fbk'})</b>
              </span>
              <span className="text-slate-600">·</span>
              <span>
                Plows: <b className={plowStatus === 'Live' ? 'text-emerald-400' : 'text-[#ffb32c]'}>{plowStatus === 'Live' ? 'Live' : 'Fallback'}</b>
              </span>
              <span className="text-slate-600">·</span>
              <span>
                Outages: <b className={outageStatus === 'Live' ? 'text-emerald-400' : 'text-[#ffb32c]'}>{outageStatus === 'Live' ? 'Live' : 'Fallback'}</b>
              </span>
              <span className="hidden md:inline text-slate-600">·</span>
              <span className="hidden md:inline text-slate-500">
                {basemapStyle === 'dark-terrain' ? 'Base: Esri Dark Terrain' : 'Base: Esri'}
              </span>
            </div>
          </div>
        </section>

        {/* RIGHT RAIL: Region & Site Selection / Inspector / Admin Editor */}
        {rightRailOpen && (
          <aside className="w-full lg:w-[300px] xl:w-[320px] shrink-0 bg-[#0b1118] border-t lg:border-t-0 lg:border-l border-[#1a2432] flex flex-col max-h-[460px] lg:max-h-none">
            <div className="px-3.5 py-2.5 bg-[#15202d] border-b border-[#1f2e40] flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-100">
                {manageOpen && isAdmin ? 'Manage Client Site' : 'Region & Site Selection'}
              </span>
              {!manageOpen && (
                <span className="text-[10px] font-mono text-slate-400">
                  {cameras.length} cams · {sites.length} sites
                </span>
              )}
            </div>

            {manageOpen && isAdmin ? (
              <div className="flex-1 overflow-y-auto p-3">
                <SiteEditorDrawer
                  open={manageOpen}
                  editingSite={editingSite}
                  pickedCoords={pickedCoords}
                  isPickingLocation={isPickingLocation}
                  onTogglePickLocation={setIsPickingLocation}
                  onClose={() => setManageOpen(false)}
                  onSave={onSaveSite}
                  onDelete={onDeleteSite}
                />
              </div>
            ) : (
              <>
                {/* Right Rail Sub-Tabs (Regions | Sites | Cameras | Probe) */}
                <div className="px-3 py-2 border-b border-[#16202c] bg-[#090e14] flex items-center gap-1.5">
                  {(
                    [
                      { id: 'regions', label: 'Regions' },
                      { id: 'sites', label: `Sites (${filteredSites.length})` },
                      { id: 'cameras', label: 'Cameras' },
                      { id: 'probe', label: 'Probe' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setRightTab(tab.id)}
                      className={`px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        rightTab === tab.id
                          ? 'bg-[#1a2636] text-[#ffb32c]'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-[#101822]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Scrollable Right Rail Body */}
                <div className="flex-1 overflow-y-auto p-3 space-y-3">
                  {rightTab === 'regions' && (
                    <>
                      {/* Continental CONUS & Canada Views */}
                      <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            setRegionGroupsOpen((g) => ({ ...g, continental: !g.continental }))
                          }
                          className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-slate-200 hover:bg-[#101822] cursor-pointer"
                        >
                          <span>CONUS & Canada</span>
                          {regionGroupsOpen.continental ? (
                            <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                          )}
                        </button>
                        {regionGroupsOpen.continental && (
                          <div className="border-t border-[#16202c] divide-y divide-[#131c27]">
                            {REGION_PRESETS.filter((r) => r.group === 'Continental').map((reg) => (
                              <button
                                key={reg.id}
                                type="button"
                                onClick={() => handleSelectRegion(reg)}
                                className={`w-full text-left px-3 py-1.5 text-xs transition-colors cursor-pointer ${
                                  activeRegionId === reg.id
                                    ? 'bg-[#162231] text-[#ffb32c] font-medium'
                                    : 'text-slate-300 hover:bg-[#101822]'
                                }`}
                              >
                                {reg.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Collapsible Corridor Regions matching WeatherBell right rail */}
                      <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            setRegionGroupsOpen((g) => ({ ...g, corridors: !g.corridors }))
                          }
                          className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-slate-200 hover:bg-[#101822] cursor-pointer"
                        >
                          <span>Ontario Corridors</span>
                          {regionGroupsOpen.corridors ? (
                            <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                          )}
                        </button>
                        {regionGroupsOpen.corridors && (
                          <div className="border-t border-[#16202c] divide-y divide-[#131c27]">
                            {REGION_PRESETS.filter((r) => r.group === 'Ontario Corridors').map(
                              (reg) => (
                                <button
                                  key={reg.id}
                                  type="button"
                                  onClick={() => handleSelectRegion(reg)}
                                  className={`w-full text-left px-3 py-1.5 text-xs transition-colors cursor-pointer ${
                                    activeRegionId === reg.id
                                      ? 'bg-[#162231] text-[#ffb32c] font-medium'
                                      : 'text-slate-300 hover:bg-[#101822]'
                                  }`}
                                >
                                  {reg.label}
                                </button>
                              )
                            )}
                          </div>
                        )}
                      </div>

                      <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setRegionGroupsOpen((g) => ({ ...g, gta: !g.gta }))}
                          className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-slate-200 hover:bg-[#101822] cursor-pointer"
                        >
                          <span>GTA Municipal Sectors</span>
                          {regionGroupsOpen.gta ? (
                            <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                          )}
                        </button>
                        {regionGroupsOpen.gta && (
                          <div className="border-t border-[#16202c] divide-y divide-[#131c27]">
                            {REGION_PRESETS.filter((r) => r.group === 'GTA Sectors').map((reg) => (
                              <button
                                key={reg.id}
                                type="button"
                                onClick={() => handleSelectRegion(reg)}
                                className={`w-full text-left px-3 py-1.5 text-xs transition-colors cursor-pointer ${
                                  activeRegionId === reg.id
                                    ? 'bg-[#162231] text-[#ffb32c] font-medium'
                                    : 'text-slate-300 hover:bg-[#101822]'
                                }`}
                              >
                                {reg.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {rightTab === 'sites' && (
                    <div className="space-y-2.5">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Search site, postal, municipality..."
                          className="w-full bg-[#070b10] border border-[#1a2432] rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ffb32c]"
                        />
                      </div>

                      <div className="flex items-center gap-1">
                        {(['ALL', 'RED', 'YELLOW', 'GREEN'] as const).map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => setThreatFilter(lvl)}
                            className={`flex-1 py-1 text-[10px] font-mono rounded cursor-pointer border transition-colors ${
                              threatFilter === lvl
                                ? 'bg-[#ffb32c]/15 text-[#ffb32c] border-[#ffb32c]/50'
                                : 'bg-[#070b10] text-slate-400 border-[#1a2432] hover:text-slate-200'
                            }`}
                          >
                            {lvl}
                          </button>
                        ))}
                      </div>

                      <div className="max-h-64 overflow-y-auto divide-y divide-[#16202c] border border-[#17202b] rounded-lg bg-[#070b10]">
                        {filteredSites.length === 0 ? (
                          <div className="p-3 text-xs text-slate-500 text-center">No matching sites</div>
                        ) : (
                          filteredSites.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => {
                                setSelectedSite(s);
                                mapRef.current?.setView([s.lat, s.lng], 12, { animate: true });
                              }}
                              className={`w-full text-left px-2.5 py-2 hover:bg-[#101822] transition-colors cursor-pointer ${
                                selectedSite?.id === s.id ? 'bg-[#121c28]' : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-slate-100 truncate">
                                  {s.siteName}
                                </span>
                                <ThreatBadge level={s.threatLevel} compact />
                              </div>
                              <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                                {s.clientName} · {s.municipality} · {s.postalCode}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {rightTab === 'cameras' && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                          <Camera className="w-3.5 h-3.5 text-sky-400" />
                          <span>Ontario 511 Cameras</span>
                        </span>
                        <span className="text-[10px] font-mono text-emerald-400">
                          {cameras.length} live
                        </span>
                      </div>
                      <input
                        type="text"
                        value={cameraFilter}
                        onChange={(e) => setCameraFilter(e.target.value)}
                        placeholder="Filter corridor (401, QEW, 400, Barrie)..."
                        className="w-full bg-[#070b10] border border-[#1a2432] rounded-lg px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ffb32c]"
                      />
                      <div className="space-y-1.5 max-h-[380px] overflow-y-auto">
                        {cameras
                          .filter((cam) => {
                            const q = cameraFilter.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              cam.highway.toLowerCase().includes(q) ||
                              cam.location.toLowerCase().includes(q)
                            );
                          })
                          .slice(0, 40)
                          .map((cam) => (
                            <button
                              key={cam.id}
                              type="button"
                              onClick={() => {
                                setActiveOverlays((prev) => ({ ...prev, cameras511: true }));
                                mapRef.current?.setView([cam.lat, cam.lng], 13, { animate: true });
                                setActiveCamera(cam);
                              }}
                              className="w-full text-left p-2 bg-[#070b10] hover:bg-[#111923] border border-[#17202b] rounded-lg transition-colors cursor-pointer"
                            >
                              <div className="flex items-center justify-between text-xs font-medium text-slate-200">
                                <span className="truncate">{cam.highway}</span>
                                <span className="text-[10px] font-mono text-[#ffb32c] shrink-0">
                                  View
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                {cam.location}
                              </div>
                            </button>
                          ))}
                      </div>
                    </div>
                  )}

                  {rightTab === 'probe' && (
                    <div className="space-y-3">
                      <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-200">
                            Point-Click Column Probe
                          </span>
                          <span className="text-[10px] font-mono text-[#ffb32c]">
                            +{forecastHour}h
                          </span>
                        </div>

                        {probeLoading ? (
                          <div className="text-xs font-mono text-[#ffb32c] py-3">
                            Fetching Open-Meteo column...
                          </div>
                        ) : currentProbeHour && pointProbe ? (
                          <div className="space-y-2 text-xs">
                            <div className="font-mono text-[10px] text-slate-400">
                              {pointProbe.lat.toFixed(4)}, {pointProbe.lng.toFixed(4)} ·{' '}
                              {pointProbe.source}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] bg-[#070b10] border border-[#17202b] rounded-lg p-2.5">
                              <div>Temp: <span className="text-slate-100">{currentProbeHour.tempC}°C</span></div>
                              <div>Wet-Bulb: <span className="text-[#2dd4bf]">{currentProbeHour.wetBulbC}°C</span></div>
                              <div>Dew Pt: <span className="text-slate-100">{currentProbeHour.dewPointC}°C</span></div>
                              <div>850mb: <span className="text-slate-100">{currentProbeHour.temp850C}°C</span></div>
                              <div>Precip: <span className="text-[#ffb32c]">{currentProbeHour.precipType}</span></div>
                              <div>SLR: <span className="text-[#2dd4bf]">{currentProbeHour.slr}:1</span></div>
                              <div>Wind: <span className="text-slate-100">{currentProbeHour.windKmh} {windDegToCompass(currentProbeHour.windDirDeg)}</span></div>
                              <div>Gust: <span className="text-slate-100">{currentProbeHour.windGustKmh} km/h</span></div>
                            </div>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-400 leading-relaxed">
                            Click anywhere on the map to sample live 2m temp, wet-bulb, 850 hPa warm
                            nose, SLR, wind gusts, and vertical hodograph.
                          </p>
                        )}
                      </div>

                      <HodographPanel data={hodographData} loading={hodographLoading} />
                    </div>
                  )}

                  {/* Selected Client Site Quick Card (always accessible on Regions & Sites tabs) */}
                  {(rightTab === 'regions' || rightTab === 'sites') && selectedSite && (
                    <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400">
                            <MapPin className="w-3 h-3 text-[#ffb32c]" />
                            <span>
                              {selectedSite.municipality} · {selectedSite.postalCode}
                            </span>
                          </div>
                          <h3 className="text-sm font-display font-semibold text-slate-100 truncate mt-0.5">
                            {selectedSite.siteName}
                          </h3>
                          <div className="text-[11px] text-slate-400">{selectedSite.clientName}</div>
                        </div>
                        <ThreatBadge level={selectedSite.threatLevel} compact />
                      </div>

                      <div className="grid grid-cols-3 gap-1.5 text-center bg-[#070b10] border border-[#17202b] rounded p-2">
                        <div>
                          <div className="text-[9px] font-mono text-slate-500">TEMP / TD</div>
                          <div className="text-xs font-mono text-slate-100 tabular-nums mt-0.5">
                            {selectedSite.tempC.toFixed(1)}°/{selectedSite.dewPointC.toFixed(1)}°
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] font-mono text-slate-500">WIND / G</div>
                          <div className="text-xs font-mono text-slate-100 tabular-nums mt-0.5">
                            {selectedSite.windKmh}/{selectedSite.windGustKmh}
                          </div>
                        </div>
                        <div>
                          <div className="text-[9px] font-mono text-slate-500">SLR</div>
                          <div className="text-xs font-mono text-[#ffb32c] tabular-nums mt-0.5">
                            {selectedSite.slrBaseline}:1
                          </div>
                        </div>
                      </div>

                      <div className="text-xs text-slate-300 bg-[#070b10] border border-[#17202b] rounded p-2 leading-relaxed">
                        <span className="text-[9px] font-mono text-slate-500 block mb-0.5">
                          ACTIVE DIRECTIVE
                        </span>
                        {selectedSite.activeDirective}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenMeteogram(selectedSite.id)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded transition-colors cursor-pointer"
                        >
                          <BarChart3 className="w-3.5 h-3.5" />
                          <span>Open Meteogram</span>
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSite(selectedSite);
                              setManageOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#121a24] hover:bg-[#1a2534] text-slate-200 border border-[#1f2c3d] rounded cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        )}
      </div>

      <CameraFullscreenModal
        camera={activeCamera}
        onClose={() => setActiveCamera(null)}
        onRefresh={() => loadFeeds(true)}
      />

      <MesonetStationModal
        station={selectedMesonetStation}
        onClose={() => setSelectedMesonetStation(null)}
      />

      <HrdpsAuditModal
        isOpen={hrdpsAuditOpen}
        onClose={() => setHrdpsAuditOpen(false)}
        activeModelId={nwpModel}
        activeForecastHour={forecastHour}
        activeFrameProduct={activeNwpProduct}
        activeFrameStatus={
          !activeNwpProduct
            ? 'idle'
            : nwpLoading
              ? 'checking'
              : nwpUnavailableInfo || nwpError || nwpStatus === 'Unavailable'
                ? 'unavailable'
                : nwpStatus === 'Fallback/Cached'
                  ? 'fallback'
                  : 'available'
        }
        activeFrameReason={nwpUnavailableInfo?.reason || nwpError || undefined}
        activeOverlayKey={activeNwpProduct}
        preloadProgress={
          nwpModel === 'hrdps'
            ? nwpPreloadProgress || {
                ready: 0,
                total: regionForecastSlots.length,
                failed: 0,
              }
            : null
        }
        onLoadOverlay={(overlayKey, subMode, requiresMinHour1) => {
          if (nwpModel !== 'hrdps') {
            setNwpModel('hrdps');
          }
          const meta = OVERLAY_CATALOG.find((o) => o.key === overlayKey);
          if (meta) {
            setExpandedGroups((prev) => ({ ...prev, [meta.groupId]: true }));
          }
          if (subMode) {
            setNwpSubModeOverrides((prev) => ({ ...prev, [overlayKey]: subMode }));
          }
          setActiveNwpProduct(overlayKey);
          setActiveOverlays((prev) => {
            const next = { ...prev };
            OVERLAY_CATALOG.filter((o) => o.isNwpGrid).forEach((o) => {
              next[o.key] = o.key === overlayKey;
            });
            return next;
          });
          setLegendFocus('nwp');
          setFloatingLevelHudOpen(true);
          if (requiresMinHour1 && forecastHour < 1) {
            setTimelineStep(1);
          }
        }}
      />
    </div>
  );
};
