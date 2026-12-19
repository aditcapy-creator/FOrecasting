import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Grid } from '@azohra/meteo.grib';
import type { NwpGridResponse, NwpLevelOption } from '../src/types';
import { getProductGribFields, isGribForecastHourSupported, type GribModelId } from '../src/data/nwpCapabilities';
import { buildColorRampLut, CATEGORICAL_COLOR_SCALES, samplePtypeColor } from '../src/data/colorRamps';
import {
  NYS_MESONET_TEMP_HEX_STOPS,
  TEMP_COLORTABLE_MAX,
  TEMP_COLORTABLE_MIN,
} from '../src/data/temperatureColortable';
import { getScalarContourStyle } from '../src/data/scalarContourStyle';
import {
  getCurrentGribRun,
  getDecodedGribGridWithTiming,
  HrdpsUnavailableError,
  isEccodesWasmSupported,
  isValidGribRunForModel,
  type DecodedGribGrid,
} from './grib2';
import { lambertCone, mercY, sampleBilinear } from './gridSample';
import { buildGribNwpGridProductRegion } from './nwpGrid';
import { DETAILED_THERMAL_LEGEND } from './nwpRegistry';

export type RegionGribModel = Exclude<GribModelId, 'nam-nest'>;

export interface RegionFrameRequest {
  model: string;
  run?: string;
  product: string;
  subMode: string;
  level?: string;
  hour: number;
  south: number;
  west: number;
  north: number;
  east: number;
  width: number;
  height?: number;
}

export interface RegionFrameMeta {
  title: string;
  unit: string;
  colorScale: NwpGridResponse['colorScale'];
  minVal: number;
  maxVal: number;
  legendStops: NwpGridResponse['legendStops'];
}

export interface RegionFrameTimings {
  cache: 'hit-ram' | 'hit-disk' | 'coalesced' | 'miss';
  gribCache: 'hit-ram' | 'hit-disk' | 'coalesced' | 'miss' | 'none';
  fetchMs: number;
  decodeMs: number;
  queueWaitMs: number;
  renderMs: number;
  encodeMs: number;
  totalMs: number;
}

export interface RegionFrameResult {
  buf: Buffer;
  etag: string;
  model: RegionGribModel;
  run: string;
  product: string;
  subMode: string;
  level: string;
  hour: number;
  bounds: [number, number, number, number]; // [south, west, north, east]
  width: number;
  height: number;
  meta: RegionFrameMeta;
  timings: RegionFrameTimings;
}

interface ColorStop {
  value: number;
  color: string;
  alpha?: number;
}

interface SmoothLutSpec {
  lut: Uint8Array; // 1024 * 4 RGBA bytes
  minVal: number;
  maxVal: number;
}

const REGION_MODELS: RegionGribModel[] = ['hrdps', 'hrrr', 'rrfs', 'gfs', 'gdps', 'ecmwf'];
const REGION_ROOT_DIR = path.join(os.tmpdir(), 'fot-region-frames-v3');
const MAX_RAM_BYTES = 128 * 1024 * 1024;
const MAX_DISK_BYTES = 512 * 1024 * 1024;
const LUT_SIZE = 1024;

const TEMPERATURE_STEPS: ColorStop[] = NYS_MESONET_TEMP_HEX_STOPS;

const QPF_STEPS: ColorStop[] = [
  { value: 0, color: '#0f172a', alpha: 0 },
  { value: 0.08, color: '#0f172a', alpha: 0 },
  { value: 0.15, color: '#c4ddf8', alpha: 185 },
  { value: 0.5, color: '#72b7e8', alpha: 210 },
  { value: 1, color: '#2589d2', alpha: 225 },
  { value: 2.5, color: '#21894f', alpha: 235 },
  { value: 5, color: '#73b84a', alpha: 240 },
  { value: 10, color: '#e5da38', alpha: 245 },
  { value: 20, color: '#f1a42d', alpha: 250 },
  { value: 40, color: '#e74b34', alpha: 255 },
  { value: 70, color: '#b52c99', alpha: 255 },
];

const QPF_LEGEND_STOPS: NwpGridResponse['legendStops'] = [
  { value: '0', color: '#0f172a' },
  { value: '0.5', color: '#72b7e8' },
  { value: '2.5', color: '#21894f' },
  { value: '10', color: '#e5da38' },
  { value: '20', color: '#f1a42d' },
  { value: '40', color: '#e74b34' },
  { value: '70+', color: '#b52c99' },
];

function parseHexRgb(hexStr: string): [number, number, number] {
  const hex = hexStr.replace(/^#/, '');
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function interpolateStops(value: number, steps: ColorStop[]): [number, number, number, number] {
  if (value <= steps[0]!.value) {
    const [r, g, b] = parseHexRgb(steps[0]!.color);
    return [r, g, b, steps[0]!.alpha ?? 255];
  }
  const last = steps[steps.length - 1]!;
  if (value >= last.value) {
    const [r, g, b] = parseHexRgb(last.color);
    return [r, g, b, last.alpha ?? 255];
  }
  for (let i = 0; i < steps.length - 1; i += 1) {
    const s0 = steps[i]!;
    const s1 = steps[i + 1]!;
    if (value >= s0.value && value <= s1.value) {
      const t = (value - s0.value) / Math.max(1e-6, s1.value - s0.value);
      const [r0, g0, b0] = parseHexRgb(s0.color);
      const [r1, g1, b1] = parseHexRgb(s1.color);
      const a0 = s0.alpha ?? 255;
      const a1 = s1.alpha ?? 255;
      return [
        Math.round(r0 + (r1 - r0) * t),
        Math.round(g0 + (g1 - g0) * t),
        Math.round(b0 + (b1 - b0) * t),
        Math.round(a0 + (a1 - a0) * t),
      ];
    }
  }
  const [r, g, b] = parseHexRgb(last.color);
  return [r, g, b, last.alpha ?? 255];
}

const LUT_CACHE = new Map<string, SmoothLutSpec>();
function getSmoothLut(variable: string): SmoothLutSpec {
  let spec = LUT_CACHE.get(variable);
  if (spec) return spec;

  const isTemp = variable === 'TMP' || variable === 'DPT';
  const steps = isTemp ? TEMPERATURE_STEPS : QPF_STEPS;
  const minVal = isTemp ? TEMP_COLORTABLE_MIN : 0;
  const maxVal = isTemp ? TEMP_COLORTABLE_MAX : 100;
  const lut = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i += 1) {
    const val = minVal + (i / (LUT_SIZE - 1)) * (maxVal - minVal);
    const rgba = interpolateStops(val, steps);
    lut[i * 4] = rgba[0];
    lut[i * 4 + 1] = rgba[1];
    lut[i * 4 + 2] = rgba[2];
    lut[i * 4 + 3] = rgba[3];
  }
  spec = { lut, minVal, maxVal };
  LUT_CACHE.set(variable, spec);
  return spec;
}

const SCALE_LUT_CACHE = new Map<NwpGridResponse['colorScale'], Uint8Array>();
function getScaleLut(colorScale: NwpGridResponse['colorScale']): Uint8Array {
  let lut = SCALE_LUT_CACHE.get(colorScale);
  if (!lut) {
    lut = buildColorRampLut(colorScale, LUT_SIZE, 220);
    SCALE_LUT_CACHE.set(colorScale, lut);
  }
  return lut;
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

function deflateAsync(buf: Buffer, level = 4): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.deflate(buf, { level }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}

async function encodeRgbaPngSub(width: number, height: number, rgba: Uint8Array): Promise<Buffer> {
  const rowBytes = width * 4;
  const stride = rowBytes + 1;
  const raw = Buffer.allocUnsafe(stride * height);

  for (let y = 0; y < height; y += 1) {
    const outRow = y * stride;
    raw[outRow] = 1; // Filter Sub: byte[x] - byte[x - 4]
    const srcRow = y * rowBytes;
    raw[outRow + 1] = rgba[srcRow]!;
    raw[outRow + 2] = rgba[srcRow + 1]!;
    raw[outRow + 3] = rgba[srcRow + 2]!;
    raw[outRow + 4] = rgba[srcRow + 3]!;
    for (let x = 4; x < rowBytes; x += 1) {
      raw[outRow + 1 + x] = (rgba[srcRow + x]! - rgba[srcRow + x - 4]!) & 0xff;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit per channel
  ihdr[9] = 6; // Color type 6: RGBA truecolor
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = await deflateAsync(raw, 4);
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeLutPixel(
  rgba: Uint8Array,
  dst: number,
  val: number,
  lut: Uint8Array,
  minVal: number,
  invSpan: number,
): void {
  const fIdx = (val - minVal) * invSpan;
  if (fIdx <= 0) {
    rgba[dst] = lut[0]!;
    rgba[dst + 1] = lut[1]!;
    rgba[dst + 2] = lut[2]!;
    rgba[dst + 3] = lut[3]!;
    return;
  }
  const maxIdx = LUT_SIZE - 1;
  if (fIdx >= maxIdx) {
    const off = maxIdx * 4;
    rgba[dst] = lut[off]!;
    rgba[dst + 1] = lut[off + 1]!;
    rgba[dst + 2] = lut[off + 2]!;
    rgba[dst + 3] = lut[off + 3]!;
    return;
  }
  const i0 = Math.floor(fIdx);
  const frac = fIdx - i0;
  const o0 = i0 * 4;
  const o1 = o0 + 4;
  rgba[dst] = (lut[o0]! + (lut[o1]! - lut[o0]!) * frac + 0.5) | 0;
  rgba[dst + 1] = (lut[o0 + 1]! + (lut[o1 + 1]! - lut[o0 + 1]!) * frac + 0.5) | 0;
  rgba[dst + 2] = (lut[o0 + 2]! + (lut[o1 + 2]! - lut[o0 + 2]!) * frac + 0.5) | 0;
  rgba[dst + 3] = (lut[o0 + 3]! + (lut[o1 + 3]! - lut[o0 + 3]!) * frac + 0.5) | 0;
}

function contourSmoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function antiAliasedBandValue(
  value: number,
  left: number,
  right: number,
  above: number,
  below: number,
  step: number,
): number {
  const scaled = value / step;
  const nearestEdge = Math.round(scaled);
  const distanceToEdge = scaled - nearestEdge;
  const horizontal = Number.isFinite(left) && Number.isFinite(right) ? (right - left) * 0.5 : 0;
  const vertical = Number.isFinite(above) && Number.isFinite(below) ? (below - above) * 0.5 : 0;
  const edgeWidth = Math.max(
    0.001,
    ((Math.abs(horizontal) + Math.abs(vertical)) / step) * 0.65,
  );
  if (Math.abs(distanceToEdge) >= edgeWidth) return Math.floor(scaled) * step;

  const edgeBlend = contourSmoothstep(-edgeWidth, edgeWidth, distanceToEdge);
  return (nearestEdge - 1 + edgeBlend) * step;
}

function colorizeScalarContours(
  rgba: Uint8Array,
  values: Float32Array,
  width: number,
  height: number,
  interval: number,
  lut: Uint8Array,
  minVal: number,
  invSpan: number,
): void {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const value = values[index]!;
      if (!Number.isFinite(value)) continue;
      const left = x > 0 ? values[index - 1]! : Number.NaN;
      const right = x + 1 < width ? values[index + 1]! : Number.NaN;
      const above = y > 0 ? values[index - width]! : Number.NaN;
      const below = y + 1 < height ? values[index + width]! : Number.NaN;
      const bandValue = antiAliasedBandValue(value, left, right, above, below, interval);
      writeLutPixel(rgba, index * 4, bandValue, lut, minVal, invSpan);
    }
  }
}

function renderCroppedRegionRgba(
  model: RegionGribModel,
  variable: string,
  decoded: DecodedGribGrid,
  bounds: [number, number, number, number],
  width: number,
  height: number,
): Uint8Array {
  const [south, west, north, east] = bounds;
  const grid: Grid = decoded.metadata.grid;
  const src = decoded.values;
  const ni = grid.ni;
  const nj = grid.nj;
  const missing = decoded.metadata.missingValue;
  const isTemp = variable === 'TMP' || variable === 'DPT';
  const isEcmwfPrecip = variable === 'APCP' && model === 'ecmwf';
  const contourStyle = isTemp ? getScalarContourStyle('tempDew2m', 'thermal', '°C') : null;

  const { lut, minVal, maxVal } = getSmoothLut(variable);
  const invSpan = (LUT_SIZE - 1) / Math.max(1e-6, maxVal - minVal);
  const rgba = new Uint8Array(width * height * 4);
  const contourValues = contourStyle
    ? new Float32Array(width * height).fill(Number.NaN)
    : null;

  const southMerc = mercY(south);
  const northMerc = mercY(north);
  const dMerc = northMerc - southMerc;
  const dLng = east - west;
  const deg2rad = Math.PI / 180;
  const rad2deg = 180 / Math.PI;

  const emit = (dst: number, rawVal: number | null) => {
    if (rawVal === null) return;
    let val = rawVal;
    if (isTemp) val -= 273.15;
    if (isEcmwfPrecip) val *= 1000;
    if (contourValues) {
      contourValues[dst >> 2] = val;
      return;
    }
    writeLutPixel(rgba, dst, val, lut, minVal, invSpan);
  };
  const finish = () => {
    if (contourStyle && contourValues) {
      colorizeScalarContours(
        rgba,
        contourValues,
        width,
        height,
        contourStyle.interval,
        lut,
        minVal,
        invSpan,
      );
    }
    return rgba;
  };

  if (grid.kind === 'rotated') {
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
    const invStepX = 1 / stepX;
    const invStepY = 1 / (grid.jScansPositively ? grid.jDirectionIncrement : -grid.jDirectionIncrement);
    const lngCenter = firstLng + stepX * (ni - 1) * 0.5;

    const cosLng = new Float64Array(width);
    const sinLng = new Float64Array(width);
    for (let px = 0; px < width; px += 1) {
      const lngRad = (west + ((px + 0.5) / width) * dLng) * deg2rad;
      cosLng[px] = Math.cos(lngRad);
      sinLng[px] = Math.sin(lngRad);
    }

    for (let py = 0; py < height; py += 1) {
      const mY = northMerc - ((py + 0.5) / height) * dMerc;
      const latRad = 2 * Math.atan(Math.exp(mY)) - Math.PI / 2;
      const cosLat = Math.cos(latRad);
      const gz = Math.sin(latRad);
      const rowDst = py * width * 4;
      for (let px = 0; px < width; px += 1) {
        const gx = cosLat * cosLng[px]!;
        const gy = cosLat * sinLng[px]!;
        const rx = gx * cosSpLng + gy * sinSpLng;
        const ry = -gx * sinSpLng + gy * cosSpLng;
        const rotX = rx * cosRot + gz * sinRot;
        const rotZRaw = -rx * sinRot + gz * cosRot;
        const rotZ = rotZRaw > 1 ? 1 : rotZRaw < -1 ? -1 : rotZRaw;
        const rLat = Math.asin(rotZ) * rad2deg;
        let rLng = Math.atan2(ry, rotX) * rad2deg;
        rLng += 360 * Math.floor((lngCenter - rLng + 180) / 360);
        const gridX = (rLng - firstLng) * invStepX;
        const gridY = (rLat - firstLat) * invStepY;
        const val = sampleBilinear(src, ni, nj, gridX, gridY, missing);
        if (val !== null) emit(rowDst + px * 4, val);
      }
    }
    return finish();
  }

  if (grid.kind === 'lambert') {
    const phi1 = grid.latin1 * deg2rad;
    const phi2 = grid.latin2 * deg2rad;
    const phiD = grid.laD * deg2rad;
    const loV = grid.loV * deg2rad;
    const n = lambertCone(phi1, phi2);
    const f = (Math.cos(phi1) * Math.pow(Math.tan(Math.PI / 4 + phi1 * 0.5), n)) / n;
    const earthF = grid.earthRadiusM * f;
    const rhoD = earthF / Math.pow(Math.tan(Math.PI / 4 + phiD * 0.5), n);

    const phi0 = grid.latitudeOfFirstGridPoint * deg2rad;
    const rho0 = earthF / Math.pow(Math.tan(Math.PI / 4 + phi0 * 0.5), n);
    const th0 = n * (grid.longitudeOfFirstGridPoint * deg2rad - loV);
    const x0 = rho0 * Math.sin(th0);
    const y0 = rhoD - rho0 * Math.cos(th0);
    const invDx = 1 / (grid.iScansNegatively ? -grid.dxM : grid.dxM);
    const invDy = 1 / (grid.jScansPositively ? grid.dyM : -grid.dyM);

    const sinTheta = new Float64Array(width);
    const cosTheta = new Float64Array(width);
    for (let px = 0; px < width; px += 1) {
      const lng = west + ((px + 0.5) / width) * dLng;
      const theta = n * (lng * deg2rad - loV);
      sinTheta[px] = Math.sin(theta);
      cosTheta[px] = Math.cos(theta);
    }

    for (let py = 0; py < height; py += 1) {
      const mY = northMerc - ((py + 0.5) / height) * dMerc;
      const latRad = 2 * Math.atan(Math.exp(mY)) - Math.PI / 2;
      const rho = earthF / Math.pow(Math.tan(Math.PI / 4 + latRad * 0.5), n);
      const rowDst = py * width * 4;
      for (let px = 0; px < width; px += 1) {
        const pxProj = rho * sinTheta[px]!;
        const pyProj = rhoD - rho * cosTheta[px]!;
        const gridX = (pxProj - x0) * invDx;
        const gridY = (pyProj - y0) * invDy;
        const val = sampleBilinear(src, ni, nj, gridX, gridY, missing);
        if (val !== null) emit(rowDst + px * 4, val);
      }
    }
    return finish();
  }

  // Regular lat-lon grid
  const firstLat = grid.latitudeOfFirstGridPoint;
  const firstLng = grid.longitudeOfFirstGridPoint;
  const stepX = grid.iScansNegatively ? -grid.iDirectionIncrement : grid.iDirectionIncrement;
  const stepY = grid.jScansPositively ? grid.jDirectionIncrement : -grid.jDirectionIncrement;
  const invStepX = 1 / stepX;
  const invStepY = 1 / stepY;
  const lngCenter = firstLng + stepX * (ni - 1) * 0.5;
  const gxTable = new Float64Array(width);
  for (let px = 0; px < width; px += 1) {
    let lng = west + ((px + 0.5) / width) * dLng;
    lng += 360 * Math.floor((lngCenter - lng + 180) / 360);
    gxTable[px] = (lng - firstLng) * invStepX;
  }

  for (let py = 0; py < height; py += 1) {
    const mY = northMerc - ((py + 0.5) / height) * dMerc;
    const lat = (2 * Math.atan(Math.exp(mY)) - Math.PI / 2) * rad2deg;
    const gridY = (lat - firstLat) * invStepY;
    if (gridY < 0 || gridY > nj - 1) continue;
    const rowDst = py * width * 4;
    for (let px = 0; px < width; px += 1) {
      const val = sampleBilinear(src, ni, nj, gxTable[px]!, gridY, missing);
      if (val !== null) emit(rowDst + px * 4, val);
    }
  }
  return finish();
}

/**
 * Renders a high-resolution cropped NwpGridResponse scalar field into a
 * Mercator-exact RGBA pixel buffer matching the requested viewport dimensions.
 * Antialiases PTYPE category edges, uses nearest-neighbor for other categorical
 * fields, and bilinear interpolation with a 1024-entry LUT for continuous fields.
 */
function renderProductGridToRgba(
  resp: NwpGridResponse,
  bounds: [number, number, number, number],
  width: number,
  height: number,
): Uint8Array {
  const [south, west, north, east] = bounds;
  const rows = resp.rows;
  const cols = resp.cols;
  const lats = resp.lats;
  const lngs = resp.lngs;
  const vals = resp.values;
  const missing = resp.missingValue ?? -99999;
  const missTol = Math.max(0.001, Math.abs(missing) * 1e-6);

  const src = new Float32Array(vals.length);
  for (let i = 0; i < vals.length; i += 1) {
    const v = vals[i]!;
    src[i] = Number.isFinite(v) && Math.abs(v - missing) > missTol ? v : missing;
  }

  const minLat = lats[0]!;
  const maxLat = lats[rows - 1]!;
  const minLng = lngs[0]!;
  const maxLng = lngs[cols - 1]!;
  const invDLat = (rows - 1) / Math.max(1e-6, maxLat - minLat);
  const invDLng = (cols - 1) / Math.max(1e-6, maxLng - minLng);

  const isCategorical = CATEGORICAL_COLOR_SCALES.has(resp.colorScale);
  const contourStyle = getScalarContourStyle(resp.productId, resp.colorScale, resp.unit);
  const lut = getScaleLut(resp.colorScale);
  const minVal = resp.minVal;
  const maxVal = resp.maxVal;
  const invSpan = (LUT_SIZE - 1) / Math.max(1e-6, maxVal - minVal);
  const rgba = new Uint8Array(width * height * 4);
  const contourValues = contourStyle
    ? new Float32Array(width * height).fill(Number.NaN)
    : null;

  const southMerc = mercY(south);
  const northMerc = mercY(north);
  const dMerc = northMerc - southMerc;
  const dLng = east - west;
  const rad2deg = 180 / Math.PI;

  const gxTable = new Float64Array(width);
  for (let px = 0; px < width; px += 1) {
    const lng = west + ((px + 0.5) / width) * dLng;
    gxTable[px] = (lng - minLng) * invDLng;
  }
  const pixelCols = ((cols - 1) * dLng) / (width * Math.max(1e-6, maxLng - minLng));

  for (let py = 0; py < height; py += 1) {
    const mY = northMerc - ((py + 0.5) / height) * dMerc;
    const lat = (2 * Math.atan(Math.exp(mY)) - Math.PI / 2) * rad2deg;
    const gy = (lat - minLat) * invDLat;
    if (gy < 0 || gy > rows - 1) continue;
    const rowDst = py * width * 4;
    const adjacentY = py + 1 < height ? py + 1 : Math.max(0, py - 1);
    const adjacentMercY = northMerc - ((adjacentY + 0.5) / height) * dMerc;
    const adjacentLat = (2 * Math.atan(Math.exp(adjacentMercY)) - Math.PI / 2) * rad2deg;
    const pixelRows = Math.abs((adjacentLat - lat) * invDLat);

    if (isCategorical) {
      if (resp.colorScale === 'ptype') {
        for (let px = 0; px < width; px += 1) {
          const gx = gxTable[px]!;
          if (gx < 0 || gx > cols - 1) continue;
          const color = samplePtypeColor(
            src,
            rows,
            cols,
            gy,
            gx,
            pixelRows,
            pixelCols,
            missing,
            resp.intensityValues,
          );
          const dst = rowDst + px * 4;
          rgba[dst] = color[0];
          rgba[dst + 1] = color[1];
          rgba[dst + 2] = color[2];
          rgba[dst + 3] = color[3];
        }
        continue;
      }

      const ry = Math.max(0, Math.min(rows - 1, Math.round(gy)));
      const rowOff = ry * cols;
      for (let px = 0; px < width; px += 1) {
        const gx = gxTable[px]!;
        if (gx < 0 || gx > cols - 1) continue;
        const rx = Math.max(0, Math.min(cols - 1, Math.round(gx)));
        const v = src[rowOff + rx]!;
        if (!Number.isFinite(v) || Math.abs(v - missing) <= missTol) continue;
        const t = Math.max(0, Math.min(1, (v - minVal) / Math.max(1e-6, maxVal - minVal)));
        const idx = Math.round(t * (LUT_SIZE - 1)) * 4;
        const dst = rowDst + px * 4;
        rgba[dst] = lut[idx]!;
        rgba[dst + 1] = lut[idx + 1]!;
        rgba[dst + 2] = lut[idx + 2]!;
        rgba[dst + 3] = lut[idx + 3]!;
      }
      continue;
    }

    for (let px = 0; px < width; px += 1) {
      const val = sampleBilinear(src, cols, rows, gxTable[px]!, gy, missing);
      if (val !== null) {
        const pixelIndex = rowDst / 4 + px;
        if (contourValues) {
          contourValues[pixelIndex] = val;
        } else {
          writeLutPixel(rgba, pixelIndex * 4, val, lut, minVal, invSpan);
        }
      }
    }
  }
  if (contourStyle && contourValues) {
    colorizeScalarContours(
      rgba,
      contourValues,
      width,
      height,
      contourStyle.interval,
      lut,
      minVal,
      invSpan,
    );
  }
  return rgba;
}

// Two-tier RAM LRU + persistent disk cache keyed by cycle + hour + product + level + region
interface RamRegionEntry {
  buf: Buffer;
  etag: string;
  bounds: [number, number, number, number];
  width: number;
  height: number;
  meta: RegionFrameMeta;
}
const regionRamCache = new Map<string, RamRegionEntry>();
let regionRamBytes = 0;
const regionInFlight = new Map<string, Promise<RegionFrameResult>>();

function rememberRegionRam(key: string, entry: RamRegionEntry): void {
  const existing = regionRamCache.get(key);
  if (existing) regionRamBytes -= existing.buf.byteLength;
  regionRamCache.delete(key);
  regionRamCache.set(key, entry);
  regionRamBytes += entry.buf.byteLength;
  while (regionRamBytes > MAX_RAM_BYTES && regionRamCache.size > 1) {
    const oldestKey = regionRamCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = regionRamCache.get(oldestKey);
    regionRamCache.delete(oldestKey);
    if (oldest) regionRamBytes -= oldest.buf.byteLength;
  }
}

function regionDiskPaths(key: string): { png: string; meta: string } {
  const hash = createHash('sha1').update(key).digest('hex');
  const base = path.join(REGION_ROOT_DIR, hash.slice(0, 2), hash);
  return { png: `${base}.png`, meta: `${base}.meta.json` };
}

let diskTrimRunning = false;
async function maybeTrimDiskCache(): Promise<void> {
  if (diskTrimRunning) return;
  diskTrimRunning = true;
  try {
    const buckets = await readdir(REGION_ROOT_DIR).catch(() => [] as string[]);
    const files: Array<{ file: string; size: number; mtime: number }> = [];
    let total = 0;
    for (const bucket of buckets) {
      const dir = path.join(REGION_ROOT_DIR, bucket);
      const names = await readdir(dir).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.endsWith('.png')) continue;
        const file = path.join(dir, name);
        const info = await stat(file).catch(() => null);
        if (!info) continue;
        total += info.size;
        files.push({ file, size: info.size, mtime: info.mtimeMs });
      }
    }
    if (total <= MAX_DISK_BYTES) return;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const f of files) {
      if (total <= MAX_DISK_BYTES * 0.85) break;
      await unlink(f.file).catch(() => undefined);
      await unlink(f.file.replace(/\.png$/, '.meta.json')).catch(() => undefined);
      total -= f.size;
    }
  } finally {
    diskTrimRunning = false;
  }
}

function isDirectSingleFieldFastPath(product: string, subMode: string): boolean {
  if (product === 'tempDew2m' && (subMode === 'temp' || subMode === 'dew')) return true;
  if (product === 'slrQpf' && subMode === 'total') return true;
  return false;
}

export function isRegionFrameSupported(
  model: string,
  product: string,
  subMode: string,
  level = '850',
): boolean {
  if (!REGION_MODELS.includes(model as RegionGribModel)) return false;
  const gribModel = model as RegionGribModel;
  const fields = getProductGribFields(gribModel, product, subMode, level);
  return Boolean(fields && fields.length > 0);
}

export async function getRegionFramePng(req: RegionFrameRequest): Promise<RegionFrameResult> {
  const tStart = performance.now();
  const model = REGION_MODELS.find((m) => m === req.model);
  if (!model) throw new Error(`Unsupported model for region frame: ${req.model}`);
  if (model === 'ecmwf' && !isEccodesWasmSupported()) {
    throw new HrdpsUnavailableError(
      'ECMWF GRIB2 (DRT 5.42 CCSDS) decoding requires a WebAssembly runtime supporting table64/memory64, which is unavailable on this Node.js version.',
      'RUNTIME_UNSUPPORTED',
    );
  }
  const level = (req.level || '850').trim() || '850';
  if (!isRegionFrameSupported(model, req.product, req.subMode, level)) {
    throw new HrdpsUnavailableError(
      `Region frame rendering is unavailable for ${model.toUpperCase()} ${req.product}/${req.subMode} (${level}).`,
      'REGION_UNSUPPORTED',
    );
  }
  if (!Number.isInteger(req.hour) || !isGribForecastHourSupported(model, req.hour)) {
    throw new HrdpsUnavailableError(`Forecast hour F${String(req.hour).padStart(3, '0')} is unavailable for ${model.toUpperCase()}.`);
  }
  if (req.product === 'slrQpf' && req.subMode === 'total' && req.hour === 0) {
    throw new HrdpsUnavailableError('Accumulated QPF begins at F001.');
  }

  const run = req.run && isValidGribRunForModel(req.run, model) ? req.run : getCurrentGribRun(model);

  // Clamp & normalize bounds to 3 decimals (~100m) for maximum cache hit rate
  const south = Number(Math.max(-82, Math.min(82, req.south)).toFixed(3));
  const north = Number(Math.max(-82, Math.min(82, req.north)).toFixed(3));
  const west = Number(Math.max(-180, Math.min(180, req.west)).toFixed(3));
  const east = Number(Math.max(-180, Math.min(180, req.east)).toFixed(3));
  if (!(north > south + 0.05) || !(east > west + 0.05)) {
    throw new Error('Invalid region bounds: north must exceed south and east must exceed west.');
  }

  // Clamp width & compute Mercator aspect-matched height rounded to multiples of 32
  const width = Math.max(256, Math.min(1600, Math.round(req.width / 32) * 32));
  const dLngRad = ((east - west) * Math.PI) / 180;
  const dMercY = mercY(north) - mercY(south);
  const idealHeight = Math.round((width * dMercY) / Math.max(1e-5, dLngRad));
  const requestedH = req.height ? Math.round(req.height / 32) * 32 : idealHeight;
  const height = Math.max(256, Math.min(1200, requestedH > 0 ? Math.min(requestedH, Math.max(idealHeight, 256)) : idealHeight));
  const bounds: [number, number, number, number] = [south, west, north, east];

  const key = `region|v12|${model}|${run}|${req.product}|${req.subMode}|${level}|${req.hour}|${south},${west},${north},${east}|${width}x${height}`;

  // Tier 1: Hot RAM LRU
  const ramHit = regionRamCache.get(key);
  if (ramHit) {
    regionRamCache.delete(key);
    regionRamCache.set(key, ramHit);
    const totalMs = performance.now() - tStart;
    return {
      buf: ramHit.buf,
      etag: ramHit.etag,
      model,
      run,
      product: req.product,
      subMode: req.subMode,
      level,
      hour: req.hour,
      bounds: ramHit.bounds,
      width: ramHit.width,
      height: ramHit.height,
      meta: ramHit.meta,
      timings: { cache: 'hit-ram', gribCache: 'none', fetchMs: 0, decodeMs: 0, queueWaitMs: 0, renderMs: 0, encodeMs: 0, totalMs },
    };
  }

  // Single-flight coalescing
  const existing = regionInFlight.get(key);
  if (existing) {
    const res = await existing;
    const totalMs = performance.now() - tStart;
    return {
      ...res,
      timings: { ...res.timings, cache: 'coalesced', totalMs },
    };
  }

  const task = (async (): Promise<RegionFrameResult> => {
    const paths = regionDiskPaths(key);
    try {
      const [buf, metaRaw] = await Promise.all([
        readFile(paths.png),
        readFile(paths.meta, 'utf8').catch(() => ''),
      ]);
      if (buf.byteLength > 0 && metaRaw) {
        const meta = JSON.parse(metaRaw) as RegionFrameMeta;
        const etag = `"${createHash('sha1').update(buf).digest('base64url').slice(0, 16)}"`;
        rememberRegionRam(key, { buf, etag, bounds, width, height, meta });
        const totalMs = performance.now() - tStart;
        return {
          buf,
          etag,
          model,
          run,
          product: req.product,
          subMode: req.subMode,
          level,
          hour: req.hour,
          bounds,
          width,
          height,
          meta,
          timings: { cache: 'hit-disk', gribCache: 'none', fetchMs: 0, decodeMs: 0, queueWaitMs: 0, renderMs: 0, encodeMs: 0, totalMs },
        };
      }
    } catch {
      // Cache miss -> render fresh from native GRIB2 grid(s)
    }

    let rgba: Uint8Array;
    let meta: RegionFrameMeta;
    let gribCache: RegionFrameTimings['gribCache'] = 'none';
    let fetchMs = 0;
    let decodeMs = 0;
    let queueWaitMs = 0;
    let renderMs = 0;

    if (isDirectSingleFieldFastPath(req.product, req.subMode)) {
      const field = getProductGribFields(model, req.product, req.subMode, level)?.[0];
      if (!field) throw new Error(`No GRIB field definition for ${model}/${req.product}/${req.subMode}`);
      const forecast =
        req.hour === 0 && (model === 'gfs' || model === 'hrrr' || model === 'rrfs')
          ? 'anl'
          : field.variable === 'APCP' && (model === 'gfs' || model === 'hrrr' || model === 'rrfs')
            ? `0-${req.hour} hour acc fcst`
            : `${req.hour} hour fcst`;

      const { grid, timing: gribTiming } = await getDecodedGribGridWithTiming({
        model,
        variable: field.variable,
        level: field.level,
        forecast,
        hour: req.hour,
        run,
        priority: 'high',
      });
      gribCache = gribTiming.cache;
      fetchMs = gribTiming.fetchMs;
      decodeMs = gribTiming.decodeMs;
      queueWaitMs = gribTiming.queueWaitMs;

      const tRender0 = performance.now();
      rgba = renderCroppedRegionRgba(model, field.variable, grid, bounds, width, height);
      renderMs = performance.now() - tRender0;

      const isTemp = field.variable === 'TMP' || field.variable === 'DPT';
      meta = isTemp
        ? {
            title: field.variable === 'DPT' ? '2m Dew Point Temperature' : '2m Temperature',
            unit: '°C',
            colorScale: 'thermal',
            minVal: TEMP_COLORTABLE_MIN,
            maxVal: TEMP_COLORTABLE_MAX,
            legendStops: DETAILED_THERMAL_LEGEND,
          }
        : {
            title: `Total QPF (F00–F${String(req.hour).padStart(2, '0')})`,
            unit: 'mm',
            colorScale: 'snow',
            minVal: 0,
            maxVal: 100,
            legendStops: QPF_LEGEND_STOPS,
          };
    } else {
      const { response, timing } = await buildGribNwpGridProductRegion({
        model,
        productId: req.product,
        hour: req.hour,
        level: level as NwpLevelOption,
        subMode: req.subMode,
        run,
        bounds,
        priority: 'high',
      });
      if (response.unavailable) {
        throw new HrdpsUnavailableError(response.reason || `${req.product} is unavailable.`);
      }
      gribCache = timing.gribCache;
      fetchMs = timing.fetchMs;
      decodeMs = timing.decodeMs;
      queueWaitMs = timing.queueWaitMs;

      const tRender0 = performance.now();
      rgba = renderProductGridToRgba(response, bounds, width, height);
      renderMs = performance.now() - tRender0;

      meta = {
        title: response.title,
        unit: response.unit,
        colorScale: response.colorScale,
        minVal: response.minVal,
        maxVal: response.maxVal,
        legendStops: response.legendStops,
      };
    }

    const tEnc0 = performance.now();
    const buf = await encodeRgbaPngSub(width, height, rgba);
    const encodeMs = performance.now() - tEnc0;

    const etag = `"${createHash('sha1').update(buf).digest('base64url').slice(0, 16)}"`;
    rememberRegionRam(key, { buf, etag, bounds, width, height, meta });

    void (async () => {
      try {
        await mkdir(path.dirname(paths.png), { recursive: true });
        const tmpPng = `${paths.png}.${process.pid}.${Date.now()}.tmp`;
        const tmpMeta = `${paths.meta}.${process.pid}.${Date.now()}.tmp`;
        await Promise.all([
          writeFile(tmpPng, buf),
          writeFile(tmpMeta, JSON.stringify(meta)),
        ]);
        await Promise.all([
          rename(tmpPng, paths.png).catch(() => unlink(tmpPng).catch(() => undefined)),
          rename(tmpMeta, paths.meta).catch(() => unlink(tmpMeta).catch(() => undefined)),
        ]);
        void maybeTrimDiskCache();
      } catch {
        // Non-fatal disk cache write error
      }
    })();

    const totalMs = performance.now() - tStart;
    console.log(
      `[region-frame] ${model} ${run} F${String(req.hour).padStart(3, '0')} ${req.product}/${req.subMode}@${level} ` +
      `[${south},${west},${north},${east}] ${width}x${height} | ` +
      `cache=miss(grib:${gribCache}) fetch=${fetchMs.toFixed(0)}ms ` +
      `decode=${decodeMs.toFixed(0)}ms queue=${queueWaitMs.toFixed(0)}ms ` +
      `render=${renderMs.toFixed(0)}ms encode=${encodeMs.toFixed(0)}ms total=${totalMs.toFixed(0)}ms ` +
      `bytes=${buf.byteLength}`
    );

    return {
      buf,
      etag,
      model,
      run,
      product: req.product,
      subMode: req.subMode,
      level,
      hour: req.hour,
      bounds,
      width,
      height,
      meta,
      timings: {
        cache: 'miss',
        gribCache,
        fetchMs,
        decodeMs,
        queueWaitMs,
        renderMs,
        encodeMs,
        totalMs,
      },
    };
  })().finally(() => {
    regionInFlight.delete(key);
  });

  regionInFlight.set(key, task);
  return task;
}

export function formatServerTimingHeader(t: RegionFrameTimings): string {
  return [
    `fetch;dur=${t.fetchMs.toFixed(1)}`,
    `decode;dur=${t.decodeMs.toFixed(1)}`,
    `queue;dur=${t.queueWaitMs.toFixed(1)}`,
    `render;dur=${(t.renderMs + t.encodeMs).toFixed(1)}`,
    `total;dur=${t.totalMs.toFixed(1)};desc="${t.cache}"`,
  ].join(', ');
}
