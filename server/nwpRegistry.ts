import type { FeedStatus, ModelSourceKind, NwpGridResponse, NwpLevelOption, NwpModelId } from '../src/types';
import { isNwpProductSupported } from '../src/data/nwpCapabilities';
import { registerSpcMesoProducts } from './spcMesoRegistry';
import { TEMP_COLORTABLE_MAX, TEMP_COLORTABLE_MIN } from '../src/data/temperatureColortable';

export {
  GRIB_MODEL_CAPABILITIES,
  getProductGribFields,
  isForecastHourSupported,
  isNwpProductSupported,
} from '../src/data/nwpCapabilities';

export interface RawGridHour {
  source: FeedStatus;
  sourceKind?: ModelSourceKind;
  modelRunIso: string;
  validIso: string;
  temp2m: number[];
  dew2m: number[];
  rh2m: number[];
  mslp: number[];
  precip1h: number[];
  precip3h: number[];
  precipTotal: number[];
  snow1h: number[];
  snowTotal: number[];
  freezingRainTotalMm: number[];
  icePelletsTotalMm: number[];
  snowDepthCm: number[];
  fzlM: number[];
  cape: number[];
  cin?: number[];
  cloudCover?: number[];
  cloudCoverLow?: number[];
  cloudCoverMid?: number[];
  cloudCoverHigh?: number[];
  pblHeight?: number[];
  liftedIndex?: number[];
  sstC?: number[];
  visKm: number[];
  u10: number[];
  v10: number[];
  gust10: number[];

  h1000: number[];
  h925: number[];
  h850: number[];
  h700: number[];
  h500: number[];
  h400: number[];
  h300: number[];
  h250: number[];
  h100: number[];

  t925: number[];
  t850: number[];
  t700: number[];
  t500: number[];
  t400: number[];
  t300: number[];
  t250: number[];
  t100: number[];

  rh850: number[];
  rh700: number[];
  rh500: number[];

  u925: number[];
  v925: number[];
  u850: number[];
  v850: number[];
  u700: number[];
  v700: number[];
  u500: number[];
  v500: number[];
  u400: number[];
  v400: number[];
  u300: number[];
  v300: number[];
  u250: number[];
  v250: number[];
  u100: number[];
  v100: number[];

  omega700: number[];
  omega500: number[];
  absVort850: number[];
  absVort700: number[];
  absVort500: number[];
  absVort250: number[];
  absVort100: number[];
}

export interface GeometTimeMeta {
  ts: number;
  runStartIso: string;
  defaultIso: string;
  times: string[];
}

export interface LevelFieldSlice {
  t: number[];
  h: number[];
  u: number[];
  v: number[];
  pHpa: number;
  label: string;
}

export interface IsobaricFullSlice extends LevelFieldSlice {
  rh: number[];
  omega: number[];
  absVort: number[];
}

export interface LayerEndpoints {
  bot: IsobaricFullSlice;
  top: IsobaricFullSlice;
  mid: IsobaricFullSlice;
  label: string;
  isAgl: boolean;
  dzKm?: number;
}

export interface NwpCalcHelpers {
  rows: number;
  cols: number;
  nPts: number;
  lats: number[];
  lngs: number[];
  getLevelFields: (hr: RawGridHour, level: NwpLevelOption) => LevelFieldSlice;
  getIsobaricSlice: (hr: RawGridHour, pHpa: number) => IsobaricFullSlice;
  getLayerEndpoints: (hr: RawGridHour, level: NwpLevelOption) => LayerEndpoints;
  gradX: (field: number[], r: number, c: number) => number;
  gradY: (field: number[], r: number, c: number) => number;
  smoothField: (field: number[], passes?: number) => number[];
  computeRelVorticity: (uKmh: number[], vKmh: number[]) => number[];
  computeDivergence: (uKmh: number[], vKmh: number[]) => number[];
  computeAdvection: (scalar: number[], uKmh: number[], vKmh: number[], scale?: number) => number[];
  computeFrontogenesis: (tempC: number[], pHpa: number, uKmh: number[], vKmh: number[]) => number[];
  computeQVecDivergence: (
    t850: number[],
    t500: number[],
    u500: number[],
    v500: number[],
    u850: number[],
    v850: number[]
  ) => number[];
  thetaEStar: (tempC: number, pHpa: number) => number;
  thetaEActual: (tempC: number, rh: number, pHpa: number) => number;
  computeWetBulbPoint: (tempC: number, rh: number) => number;
  computeKucheraSlrPoint: (tempC: number, t925: number, t850: number, t700: number, windKmh: number) => number;
  percentileSorted: (sorted: number[], p: number) => number;
  findClosestTimeIndex: (times: string[], targetMs: number) => number;
  fetchWcsCoverage: (coverageId: string, validIso: string) => Promise<number[] | null>;
  getRunHour: (forecastHour: number) => Promise<RawGridHour>;
}

export interface NwpBuildContext {
  model: NwpModelId;
  geometPrefix: 'RDPS_10km_' | 'GDPS_15km_';
  productId: string;
  hourIdx: number;
  level: NwpLevelOption;
  subMode: string;
  hr: RawGridHour;
  timeMeta: GeometTimeMeta;
  validIdx: number;
  calc: NwpCalcHelpers;
  makeResponse: (
    cfg: Omit<
      NwpGridResponse,
      'model' | 'modelLabel' | 'resolutionLabel' | 'source' | 'modelRunIso' | 'validIso' | 'forecastHour' | 'productId' | 'level' | 'rows' | 'cols' | 'lats' | 'lngs' | 'minVal' | 'maxVal'
    > & { minVal?: number; maxVal?: number }
  ) => NwpGridResponse;
}

export type NwpProductHandler = (ctx: NwpBuildContext) => Promise<NwpGridResponse> | NwpGridResponse;

const registry = new Map<string, NwpProductHandler>();

export function registerNwpProduct(id: string, handler: NwpProductHandler): void {
  registry.set(id, handler);
}

export function getRegisteredNwpProductIds(): string[] {
  return Array.from(registry.keys());
}

export function isRegisteredNwpProduct(id: string): boolean {
  registerSpcMesoProducts();
  return registry.has(id);
}

export async function dispatchNwpProduct(ctx: NwpBuildContext): Promise<NwpGridResponse> {
  registerSpcMesoProducts();
  if (!isNwpProductSupported(ctx.model, ctx.productId)) {
    throw new Error(`${ctx.productId} is not available for ${ctx.model.toUpperCase()}`);
  }
  const handler = registry.get(ctx.productId);
  if (!handler) throw new Error(`Unknown NWP product "${ctx.productId}"`);
  return handler(ctx);
}

export const DETAILED_THERMAL_LEGEND: NwpGridResponse['legendStops'] = [
  { value: '-51°', subLabel: '-60°F', color: '#280a64', pct: 0 },
  { value: '-40°', subLabel: '-40°F', color: '#785aa0', pct: 11.1 },
  { value: '-29°', subLabel: '-20°F', color: '#c8aadc', pct: 22.2 },
  { value: '-18°', subLabel: '0°F', color: '#a0328c', pct: 33.3 },
  { value: '-7°', subLabel: '20°F', color: '#aae1fa', pct: 44.4 },
  { value: '0°C', subLabel: '32°F', color: '#5063b4', pct: 51.4, highlight: true },
  { value: '+4°', subLabel: '40°F', color: '#141496', pct: 55.6 },
  { value: '+16°', subLabel: '60°F', color: '#d7d732', pct: 66.7 },
  { value: '+27°', subLabel: '80°F', color: '#dc2800', pct: 77.8 },
  { value: '+38°', subLabel: '100°F', color: '#f57dc8', pct: 88.9 },
  { value: '+49°', subLabel: '120°F', color: '#f0f0af', pct: 100 },
];

function buildFgenScaleConfig(
  fgen: number[],
  percentileSorted: NwpCalcHelpers['percentileSorted']
): { minVal: number; maxVal: number; legendStops: NwpGridResponse['legendStops'] } {
  const sorted = [...fgen].sort((a, b) => a - b);
  const p99 = percentileSorted(sorted, 0.99);
  const p995 = percentileSorted(sorted, 0.995);
  const maxVal = Number(Math.max(5.0, Math.min(8.0, Math.ceil(Math.max(p99 * 1.4, p995 * 1.1)))).toFixed(1));
  return {
    minVal: 0,
    maxVal,
    legendStops: [
      { value: '0', subLabel: 'Bgnd', color: '#0b121c', pct: 0 },
      { value: (maxVal * 0.08).toFixed(2), subLabel: 'Trace', color: '#0d9488', pct: 8 },
      { value: (maxVal * 0.18).toFixed(1), subLabel: 'Weak', color: '#38bdf8', pct: 18 },
      { value: (maxVal * 0.38).toFixed(1), subLabel: 'Mod', color: '#facc15', pct: 38 },
      { value: (maxVal * 0.6).toFixed(1), subLabel: 'Strong', color: '#f97316', pct: 60 },
      { value: (maxVal * 0.8).toFixed(1), subLabel: 'Intense', color: '#ef4444', pct: 80 },
      { value: `${maxVal.toFixed(1)}+`, subLabel: 'Extreme', color: '#d946ef', pct: 100 },
    ],
  };
}

function parseWindowHours(subMode: string | undefined, defaultH: number): { hours: number; label: string; isTotal: boolean } {
  const m = (subMode || '').toLowerCase();
  if (m === 'total') return { hours: 12, label: 'Run Total', isTotal: true };
  const match = /(\d+)\s*h/.exec(m) || /^(\d+)$/.exec(m);
  if (match) {
    const h = Math.max(1, Math.min(120, Number(match[1])));
    return { hours: h, label: `${h}-Hr`, isTotal: false };
  }
  return { hours: defaultH, label: `${defaultH}-Hr`, isTotal: false };
}

function computeDewPointPoint(tempC: number, rh: number): number {
  const es = 6.112 * Math.exp((17.67 * tempC) / (tempC + 243.5));
  const e = Math.max(0.05, es * Math.max(5, Math.min(100, rh)) / 100);
  const ln = Math.log(e / 6.112);
  return Number(((243.5 * ln) / (17.67 - ln)).toFixed(1));
}

function computeMixingRatioGkg(dewC: number, pHpa: number): number {
  const e = 6.112 * Math.exp((17.67 * dewC) / (dewC + 243.5));
  return Number(((622 * e) / Math.max(50, pHpa - e)).toFixed(2));
}

function resolvePressureNumber(level: NwpLevelOption, fallbackP: number): number {
  const m = /^(\d{3,4})$/.exec(level || '');
  if (m) return Math.max(100, Math.min(1000, Number(m[1])));
  return fallbackP;
}

// ============================================================================
// 1. WINTER ACCUMULATIONS & RATIOS
// ============================================================================
registerNwpProduct('snow1h', ({ hr, subMode, makeResponse }) => {
  const win = parseWindowHours(subMode, 1);
  const mult = win.hours === 1 ? 1 : Math.min(6, 1 + (win.hours - 1) * 0.65);
  const vals = hr.snow1h.map((sn, i) => {
    const base = sn > 0 ? sn : hr.temp2m[i] <= 0.5 ? hr.precip1h[i] : 0;
    return Number((base * mult).toFixed(2));
  });
  const maxVal = win.hours === 1 ? 5 : Math.min(25, 5 * win.hours * 0.65);
  return makeResponse({
    title: `${win.label} Snowfall Accumulation`,
    description: `${win.label} snow accumulation from surface thermal profile and precipitation intensity with MSLP isobars.`,
    unit: win.hours === 1 ? 'cm/hr' : 'cm',
    values: vals,
    minVal: 0,
    maxVal,
    contourValues: hr.mslp,
    contourLabel: 'MSLP (hPa)',
    contourUnit: 'hPa',
    contourStep: 4,
    contourSmoothPasses: 2,
    colorScale: 'snow',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: (maxVal * 0.1).toFixed(1), color: '#38bdf8' },
      { value: (maxVal * 0.3).toFixed(1), color: '#2563eb' },
      { value: (maxVal * 0.5).toFixed(1), color: '#7c3aed' },
      { value: (maxVal * 0.8).toFixed(1), color: '#db2777' },
      { value: `${Math.round(maxVal)}+`, color: '#ffb32c' },
    ],
  });
});

for (const prodId of ['snowTotals', 'kucheraSlr'] as const) {
  registerNwpProduct(prodId, ({ hr, subMode, calc, makeResponse }) => {
    const isKuchera = prodId === 'kucheraSlr';
    const win = parseWindowHours(subMode || 'total', 12);
    const scaleFactor = win.isTotal ? 1 : Math.max(0.35, Math.min(3.5, win.hours / 12));
    const values = hr.snowTotal.map((baseSnow, i) => {
      const snow10 = Math.max(baseSnow, hr.temp2m[i] <= 0.5 ? hr.precipTotal[i] * 0.7 : 0) * scaleFactor;
      if (!isKuchera) return Number(snow10.toFixed(1));
      const slr = calc.computeKucheraSlrPoint(
        hr.temp2m[i],
        hr.t925[i],
        hr.t850[i],
        hr.t700[i],
        Math.hypot(hr.u10[i], hr.v10[i])
      );
      return Number((snow10 * (slr / 10)).toFixed(1));
    });
    const maxSnow = win.isTotal ? 45 : Math.min(90, Math.round(45 * Math.max(0.6, scaleFactor)));
    return makeResponse({
      title: `${win.isTotal ? 'Total' : win.label} ${isKuchera ? 'Kuchera / Variable-SLR Snowfall' : 'Snowfall (10:1 Ratio)'}`,
      description: isKuchera
        ? `${win.label} snowfall weighted by column max-temperature Kuchera SLR (4:1–20:1) minus wind compaction.`
        : `Cumulative ${win.label.toLowerCase()} snowfall at standard 10:1 liquid-to-snow ratio.`,
      unit: 'cm',
      values,
      minVal: 0,
      maxVal: maxSnow,
      contourValues: hr.temp2m,
      contourLabel: '2m 0°C Line',
      contourUnit: '°C',
      contourSmoothPasses: 4,
      highlightContour: 0,
      highlightContourLabel: '0°C',
      colorScale: 'snow',
      legendStops: [
        { value: '0', color: '#1e293b' },
        { value: String(Math.round(maxSnow * 0.12)), color: '#0284c7' },
        { value: String(Math.round(maxSnow * 0.28)), color: '#4f46e5' },
        { value: String(Math.round(maxSnow * 0.45)), color: '#9333ea' },
        { value: String(Math.round(maxSnow * 0.68)), color: '#db2777' },
        { value: `${maxSnow}+`, color: '#ffb32c' },
      ],
    });
  });
}

registerNwpProduct('snowDepth', ({ hr, model, subMode, makeResponse }) =>
  makeResponse({
    title:
      model === 'nohrsc' && subMode === 'swe'
        ? 'NOHRSC Snow Water Equivalent (SWE)'
        : 'Positive Snow Depth on Ground',
    description:
      model === 'nohrsc'
        ? 'Live NOAA NOHRSC Snow Depth & SWE analysis over modeled thermal freezing line.'
        : 'Model snowpack depth across CONUS & Canada.',
    unit: 'cm',
    values: hr.snowDepthCm,
    minVal: 0,
    maxVal: 60,
    contourValues: hr.temp2m,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    wmsOverlay:
      model === 'nohrsc'
        ? {
            url: '/api/satellite/wms?provider=nohrsc',
            layers: subMode === 'swe' ? '4' : '0',
            opacity: 0.8,
          }
        : undefined,
    colorScale: 'snow',
    legendStops: [
      { value: '0', color: '#1e293b' },
      { value: '10', color: '#38bdf8' },
      { value: '25', color: '#2563eb' },
      { value: '40', color: '#7c3aed' },
      { value: '60+', color: '#ffb32c' },
    ],
  })
);

registerNwpProduct('snowSquallFgen', ({ hr, calc, makeResponse }) => {
  const conv925 = calc.computeDivergence(hr.u925, hr.v925).map((d) => -d * 1e5);
  const sqIdx = hr.t850.map((t850, i) => {
    const deltaT = Math.max(0, 4.5 - t850);
    const lakeBoost = deltaT >= 13 ? (deltaT - 10) * 0.45 : deltaT >= 9 ? 0.8 : 0.1;
    const rhFactor = hr.rh850[i] / 100;
    return Number(
      Math.max(0, Math.min(10, lakeBoost * rhFactor + Math.max(0, conv925[i]) * 0.55 + hr.snow1h[i] * 0.8)).toFixed(1)
    );
  });
  return makeResponse({
    title: 'Snowsquall / Lake-Effect Parameter',
    description: 'Combines Great Lakes ΔT (Lake–850mb), 925mb boundary-layer convergence, and low-level RH.',
    unit: 'index',
    values: sqIdx,
    minVal: 0,
    maxVal: 10,
    contourValues: hr.t850,
    contourLabel: '850mb Temp',
    contourUnit: '°C',
    contourStep: 4,
    contourSmoothPasses: 4,
    windU: hr.u925,
    windV: hr.v925,
    windLevelLabel: '925 mb Fetch',
    colorScale: 'snow',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '2', color: '#0ea5e9' },
      { value: '4', color: '#2dd4bf' },
      { value: '6', color: '#8b5cf6' },
      { value: '8', color: '#ec4899' },
      { value: '10', color: '#ffb32c' },
    ],
  });
});

// ============================================================================
// 2. ICE & FREEZING
// ============================================================================
registerNwpProduct('iceAccum', ({ hr, subMode, makeResponse }) => {
  const win = parseWindowHours(subMode || 'total', 12);
  const scaleFactor = win.isTotal ? 1 : Math.max(0.3, Math.min(2.2, win.hours / 12));
  const fram = hr.freezingRainTotalMm.map((fzMm, i) => {
    const warmAloft = Math.max(hr.t925[i], hr.t850[i]);
    let framInst = 0;
    if (warmAloft > 0.1 && hr.temp2m[i] <= 0.8 && hr.precipTotal[i] > 0) {
      const windFactor = 1 + Math.min(0.45, Math.hypot(hr.u10[i], hr.v10[i]) / 90);
      const coldFactor = Math.min(1.0, Math.max(0.25, (1.2 - hr.temp2m[i]) / 3.5));
      framInst = hr.precipTotal[i] * 0.35 * windFactor * coldFactor;
    }
    return Number((Math.max(fzMm, framInst) * scaleFactor).toFixed(1));
  });
  return makeResponse({
    title: `${win.isTotal ? 'Total' : win.label} Freezing Rain / Ice Accretion (FRAM)`,
    description: `${win.label} radial ice glaze from model freezing rain accumulation + FRAM warm-nose diagnostics.`,
    unit: 'mm',
    values: fram,
    minVal: 0,
    maxVal: 18,
    contourValues: hr.temp2m,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: 'Sfc 0°C',
    auxContourValues: hr.t850,
    auxHighlightValue: 0,
    auxHighlightLabel: '850mb 0°C',
    colorScale: 'ice',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '1', color: '#f472b6' },
      { value: '3', color: '#ec4899' },
      { value: '6', color: '#db2777' },
      { value: '12', color: '#9333ea' },
      { value: '18+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('ptypeComposite', ({ hr, calc, makeResponse }) => {
  // Categorical precip mask: 0=Dry, 1=Rain, 2=Freezing Rain, 3=Sleet/Mix, 4=Snow
  const mask = hr.temp2m.map((t2, i) => {
    const rate = Math.max(hr.precip1h[i], hr.snow1h[i]);
    if (rate < 0.05 && hr.freezingRainTotalMm[i] < 0.1 && hr.icePelletsTotalMm[i] < 0.1) return 0;
    const warmAloft = Math.max(hr.t925[i], hr.t850[i], hr.t700[i]);
    const tw = calc.computeWetBulbPoint(t2, hr.rh2m[i]);
    if (warmAloft > 0.3 && t2 <= 0.4) {
      return t2 <= -2.0 ? 3 : 2;
    }
    if (tw <= 0.5 || hr.snow1h[i] > 0.05) return 4;
    if (tw <= 1.8 && t2 <= 2.4) return 3;
    return 1;
  });
  return makeResponse({
    title: 'Dominant Precipitation Type Mask',
    description: 'Surface precipitation type mask (Rain, Freezing Rain, Sleet/Mix, Snow) with 0°C isotherm & MSLP isobars.',
    unit: 'P-Type',
    values: mask,
    minVal: 0,
    maxVal: 4,
    contourValues: hr.temp2m,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    auxContourValues: hr.mslp,
    auxHighlightValue: 1000,
    auxHighlightLabel: '1000 hPa',
    colorScale: 'ptype',
    legendStops: [
      { value: 'Dry', color: '#0f172a', pct: 0 },
      { value: 'Rain', color: '#22c55e', pct: 25 },
      { value: 'FZRA', color: '#ec4899', pct: 50 },
      { value: 'Sleet/Mix', color: '#a855f7', pct: 75 },
      { value: 'Snow', color: '#38bdf8', pct: 100 },
    ],
  });
});

registerNwpProduct('sleetZone', ({ hr, makeResponse }) => {
  const sleetProb = hr.temp2m.map((t2, i) => {
    const warmNose = Math.max(hr.t925[i], hr.t850[i], hr.t700[i]);
    const ipBoost = Math.min(45, hr.icePelletsTotalMm[i] * 8);
    if (warmNose > 0.1 && t2 <= -0.8) {
      const refreezeDepth = Math.min(1, Math.abs(t2 + 0.8) / 4.5);
      return Math.round(Math.min(100, (35 + refreezeDepth * 65) * (hr.precip1h[i] > 0 ? 1 : 0.45) + ipBoost));
    }
    return Math.round(Math.min(100, ipBoost));
  });
  return makeResponse({
    title: 'Ice Pellet / Sleet Potential Zone',
    description: 'Sub-freezing boundary layer deep enough to refreeze hydrometeors falling through an elevated warm nose.',
    unit: '%',
    values: sleetProb,
    minVal: 0,
    maxVal: 100,
    contourValues: hr.temp2m,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'ice',
    legendStops: [
      { value: '0%', color: '#0f172a' },
      { value: '25%', color: '#818cf8' },
      { value: '50%', color: '#a855f7' },
      { value: '75%', color: '#ec4899' },
      { value: '100%', color: '#f43f5e' },
    ],
  });
});

registerNwpProduct('sfcZeroIsotherm', ({ hr, makeResponse }) =>
  makeResponse({
    title: 'Surface 0°C Isotherm & 2m Temp',
    description: 'Detailed 2-meter air temperature (°C / °F) with sharp 0°C (32°F) snow-to-rain freezing demarcation.',
    unit: '°C',
    values: hr.temp2m,
    minVal: -25,
    maxVal: 20,
    contourValues: hr.temp2m,
    contourStep: 4,
    contourSmoothPasses: 4,
    contourWeight: 1.1,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'thermal',
    legendStops: DETAILED_THERMAL_LEGEND,
  })
);

registerNwpProduct('warmNoseFzl', ({ hr, makeResponse }) => {
  const maxAloft = hr.temp2m.map((t2, i) =>
    Number(Math.max(t2, hr.t925[i], hr.t850[i], hr.t700[i], hr.t500[i]).toFixed(1))
  );
  return makeResponse({
    title: 'Max Sfc–500 mb Temp + 925 mb 0°C + Highest Freezing Level',
    description:
      'Highest Freezing Level altitude (m, shaded) overlaid with clean Max Sfc–500 mb isotherms (°C) and bold 925 mb 0°C freezing line.',
    unit: 'm',
    values: hr.fzlM,
    minVal: 0,
    maxVal: 2600,
    contourValues: maxAloft,
    contourLabel: 'Max Sfc–500 Temp',
    contourUnit: '°C',
    contourLevels: [-12, -10, -8, -6, -4, -2, 0],
    contourSmoothPasses: 4,
    contourWeight: 0.9,
    contourColor: '#0f172a',
    contourSolid: true,
    auxContourValues: hr.t925,
    auxHighlightValue: 0,
    auxHighlightLabel: '925mb 0°C',
    auxHighlightColor: '#000000',
    auxHighlightWeight: 3.1,
    colorScale: 'fzl',
    legendStops: [
      { value: '0 m', color: '#1e40af' },
      { value: '260 m', color: '#2563eb' },
      { value: '570 m', color: '#0ea5e9' },
      { value: '1040 m', color: '#10b981' },
      { value: '1950 m', color: '#16a34a' },
      { value: '2600m+', color: '#06b6d4' },
    ],
  });
});

// ============================================================================
// 3. WINTER & MESOSCALE BANDING
// ============================================================================
registerNwpProduct('oprhDgz', ({ hr, calc, makeResponse }) => {
  const omegaUb = calc
    .smoothField(
      hr.omega700.map((w7, i) => 0.5 * (w7 + hr.omega500[i]) * 10),
      1
    )
    .map((v) => Number(v.toFixed(1)));
  const oprh = calc
    .smoothField(
      hr.omega700.map((w7, i) => {
        const wMid = Math.max(0, -(w7 + hr.omega500[i]) * 0.5);
        const dgzTemp = (hr.t700[i] + hr.t850[i]) * 0.5;
        const inDgz = dgzTemp <= -8 && dgzTemp >= -20 ? 1.35 : 0.75;
        const rhDgz = (hr.rh700[i] + hr.rh850[i]) * 0.5;
        return wMid * (rhDgz / 100) * inDgz * 10;
      }),
      1
    )
    .map((v) => Number(v.toFixed(1)));
  return makeResponse({
    title: '-3°C to -10°C Layer Omega + DGZ Omega/RH (OPRH + DGZ RH)',
    description:
      'Mid-level vertical velocity Omega (μb/s; negative purple/red = strong ascent) overlaid with peak DGZ OPRH loops (5, 7, 9).',
    unit: 'μb/s',
    values: omegaUb,
    minVal: -28,
    maxVal: 28,
    contourValues: oprh,
    contourLabel: 'DGZ OPRH',
    contourLevels: [5, 7, 9],
    contourSmoothPasses: 4,
    contourWeight: 1.6,
    highlightContour: 5,
    highlightContourLabel: '5',
    contourColor: '#000000',
    highlightContourColor: '#000000',
    contourSolid: true,
    colorScale: 'omega',
    legendStops: [
      { value: '-28', color: '#581c87' },
      { value: '-16', color: '#dc2626' },
      { value: '-8', color: '#f97316' },
      { value: '-3', color: '#facc15' },
      { value: '0', color: '#cbd5e1' },
      { value: '+8', color: '#93c5fd' },
      { value: '+18', color: '#3b82f6' },
      { value: '+28', color: '#1e3a8a' },
    ],
  });
});

registerNwpProduct('bulkShearBanding', ({ hr, calc, makeResponse }) => {
  const bandingMetric = calc
    .smoothField(
      hr.temp2m.map((t2, i) => Math.max(t2 - hr.t700[i], hr.snow1h[i] > 0.05 ? 16 + hr.snow1h[i] * 4 : 0)),
      1
    )
    .map((v) => Number(v.toFixed(1)));
  return makeResponse({
    title: 'Sfc–700 mb Bulk Shear + 850 mb Wind + 2m Temp + 1h Snow',
    description:
      'Low-to-mid thermal steepness & 1-hr snowfall banding intensity (shaded) with clean crimson 2m isotherms (°C) and 850 mb wind barbs.',
    unit: '°C ΔT',
    values: bandingMetric,
    minVal: 12,
    maxVal: 38,
    contourValues: hr.temp2m,
    contourLabel: '2m Temp',
    contourUnit: '°C',
    contourLevels: [-18, -14, -10, -6, -2, 0, 4, 8, 12, 16, 20],
    contourSmoothPasses: 4,
    contourWeight: 1.35,
    contourColor: '#dc2626',
    highlightContour: 0,
    highlightContourLabel: '0°C',
    highlightContourColor: '#ef4444',
    contourSolid: true,
    windU: hr.u850,
    windV: hr.v850,
    windLevelLabel: '850 mb',
    colorScale: 'banding',
    legendStops: [
      { value: '12', color: '#0f172a' },
      { value: '16', color: '#bae6fd' },
      { value: '21', color: '#38bdf8' },
      { value: '26', color: '#4ade80' },
      { value: '31', color: '#facc15' },
      { value: '35', color: '#f97316' },
      { value: '38+', color: '#c026d3' },
    ],
  });
});

// ============================================================================
// 4. UPPER AIR & DYNAMICS (Preserving qvecDpva & fgen850700Tadv colormaps)
// ============================================================================
registerNwpProduct('qvecDpva', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '850_500');
  const qdiv = calc.computeQVecDivergence(slab.bot.t, slab.top.t, slab.top.u, slab.top.v, slab.bot.u, slab.bot.v);
  const advBot = calc.computeAdvection(slab.bot.absVort, slab.bot.u, slab.bot.v, 1e9);
  const advTop = calc.computeAdvection(slab.top.absVort, slab.top.u, slab.top.v, 1e9);
  const dpva = calc.smoothField(advTop.map((a, i) => a - advBot[i]), 1).map((v) => Number(v.toFixed(2)));
  return makeResponse({
    title: `${slab.label} Q-Vector Divergence + DPVA`,
    description:
      `Quasi-geostrophic -2∇·Q forcing across ${slab.label} (shaded, 10⁻¹⁸ m kg⁻¹ s⁻¹) with differential positive vorticity advection loops.`,
    unit: '10⁻¹⁸',
    values: qdiv,
    minVal: -18,
    maxVal: 18,
    contourValues: dpva,
    contourLabel: `${slab.label} DPVA`,
    contourLevels: [4, 8, 12, 16],
    contourSmoothPasses: 4,
    contourWeight: 2.1,
    contourColor: '#000000',
    highlightContour: 8,
    highlightContourLabel: '8',
    highlightContourColor: '#000000',
    contourSolid: true,
    colorScale: 'divergence',
    legendStops: [
      { value: '-18', color: '#2563eb' },
      { value: '-6', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+6', color: '#f59e0b' },
      { value: '+18', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('fgen850700Tadv', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '850_700');
  const fgen = calc
    .smoothField(calc.computeFrontogenesis(slab.mid.t, slab.mid.pHpa, slab.mid.u, slab.mid.v), 1)
    .map((v) => Number(v.toFixed(2)));
  const fgenScale = buildFgenScaleConfig(fgen, calc.percentileSorted);
  const tadv = calc
    .smoothField(calc.computeAdvection(slab.bot.t, slab.bot.u, slab.bot.v, 3600), 1)
    .map((v) => Number(v.toFixed(2)));
  return makeResponse({
    title: `${slab.label} Frontogenesis + ${slab.bot.label} Temp Adv`,
    description:
      `Sloping ${slab.label} frontogenetic forcing (K / 100km·3hr) overlaid with smooth ${slab.bot.label} warm/cold advection contours (°C/hr) & barbs.`,
    unit: 'K/100km·3h',
    values: fgen,
    minVal: fgenScale.minVal,
    maxVal: fgenScale.maxVal,
    contourValues: tadv,
    contourLabel: `${slab.bot.label} T-Adv`,
    contourUnit: '°C/h',
    contourLevels: [-4, -2, -1, 1, 2, 4],
    contourSmoothPasses: 4,
    contourWeight: 1.4,
    contourSolid: true,
    highlightContour: 1,
    highlightContourLabel: '+1',
    windU: slab.bot.u,
    windV: slab.bot.v,
    windLevelLabel: slab.bot.label,
    colorScale: 'fgen',
    legendStops: fgenScale.legendStops,
  });
});

registerNwpProduct('epvFgen', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '850_700');
  const fgen = calc
    .smoothField(calc.computeFrontogenesis(slab.mid.t, slab.mid.pHpa, slab.mid.u, slab.mid.v), 1)
    .map((v) => Number(v.toFixed(2)));
  const thEBot = slab.bot.t.map((t) => calc.thetaEStar(t, slab.bot.pHpa));
  const thETop = slab.top.t.map((t) => calc.thetaEStar(t, slab.top.pHpa));
  const absVort = slab.bot.absVort.map((v, i) => 0.5 * (v + slab.top.absVort[i]));
  const epvRaw = new Array<number>(calc.nPts);
  const dp = Math.max(5000, (slab.bot.pHpa - slab.top.pHpa) * 100);
  for (let r = 0; r < calc.rows; r++) {
    for (let c = 0; c < calc.cols; c++) {
      const i = r * calc.cols + c;
      const duDp = (slab.top.u[i] - slab.bot.u[i]) / (3.6 * -dp);
      const dvDp = (slab.top.v[i] - slab.bot.v[i]) / (3.6 * -dp);
      const dthX = calc.gradX(thEBot, r, c);
      const dthY = calc.gradY(thEBot, r, c);
      const dthDp = (thETop[i] - thEBot[i]) / -dp;
      const rawEpv = 9.81 * (-dvDp * dthX + duDp * dthY - absVort[i] * dthDp);
      epvRaw[i] = rawEpv * 1e6;
    }
  }
  const epv = calc.smoothField(epvRaw, 1).map((v) => Number(v.toFixed(2)));
  return makeResponse({
    title: `${slab.label} EPV* + ${slab.label} Frontogenesis`,
    description:
      `Saturated Equivalent Potential Vorticity across ${slab.label} (PVU; negative = CSI instability) with solid green FGEN contours (1, 3, 5, 9).`,
    unit: 'PVU',
    values: epv,
    minVal: -1.8,
    maxVal: 3.6,
    contourValues: fgen,
    contourLabel: `${slab.label} FGEN`,
    contourUnit: 'K/100km·3h',
    contourLevels: [1, 3, 5, 9],
    contourSmoothPasses: 3,
    contourWeight: 1.8,
    highlightContour: 1,
    highlightContourLabel: '1',
    contourColor: '#22c55e',
    highlightContourColor: '#16a34a',
    contourSolid: true,
    colorScale: 'epv',
    legendStops: [
      { value: '-1.8', color: '#9e1b5c' },
      { value: '-0.8', color: '#ef4444' },
      { value: '-0.3', color: '#f59e0b' },
      { value: '0.0', color: '#e2e8f0' },
      { value: '+1.2', color: '#60a5fa' },
      { value: '+2.4', color: '#3b82f6' },
      { value: '+3.6', color: '#1d4ed8' },
    ],
  });
});

registerNwpProduct('upperAirAnalysis', ({ hr, level, calc, makeResponse }) => {
  const p = level === 'sfc' ? 1000 : resolvePressureNumber(level, 500);
  const lf = calc.getIsobaricSlice(hr, p);
  const heightsDam = lf.h.map((m) => Number((m / 10).toFixed(1)));
  const isColdUpper = p <= 550;
  const minT = p <= 225 ? -70 : p <= 325 ? -62 : p <= 450 ? -52 : p <= 550 ? -42 : -25;
  const maxT = p <= 225 ? -38 : p <= 325 ? -32 : p <= 450 ? -20 : p <= 550 ? -6 : 20;
  return makeResponse({
    title: `${lf.label} Heights, Temps & Wind Barbs`,
    description: `Geopotential heights (dam), detailed temperature field (°C / °F), and ${lf.label} meteorological wind barbs.`,
    unit: '°C',
    values: lf.t,
    minVal: minT,
    maxVal: maxT,
    contourValues: heightsDam,
    contourLabel: `${lf.label} Height`,
    contourUnit: 'dam',
    contourStep: p <= 550 ? 6 : 3,
    contourSmoothPasses: 2,
    auxContourValues: isColdUpper ? undefined : lf.t,
    auxHighlightValue: isColdUpper ? undefined : 0,
    auxHighlightLabel: isColdUpper ? undefined : '0°C',
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: isColdUpper ? 'thermalUpper' : 'thermal',
    legendStops: isColdUpper
      ? [0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
          const val = Math.round(minT + (maxT - minT) * f);
          const fDeg = Math.round((val * 9) / 5 + 32);
          const colors = ['#4c1d95', '#2563eb', '#0ea5e9', '#f59e0b', '#dc2626'];
          return { value: `${val}°`, subLabel: `${fDeg}°F`, color: colors[idx], pct: f * 100 };
        })
      : DETAILED_THERMAL_LEGEND,
  });
});

registerNwpProduct('tempAdvection', ({ hr, level, calc, makeResponse }) => {
  const lf = calc.getLevelFields(hr, level || '850');
  const tadv = calc.computeAdvection(lf.t, lf.u, lf.v, 3600).map((v) => Number(v.toFixed(2)));
  const absSorted = tadv.map((v) => Math.abs(v)).sort((a, b) => a - b);
  const symMax = Number(Math.max(1.2, Math.min(3.5, calc.percentileSorted(absSorted, 0.99) * 1.15)).toFixed(1));
  return makeResponse({
    title: `${lf.label} Temperature Advection`,
    description: `Horizontal thermal advection (-V·∇T in °C/hr) with ${lf.label} wind barbs and isotherms.`,
    unit: '°C/hr',
    values: tadv,
    minVal: -symMax,
    maxVal: symMax,
    contourValues: lf.t,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'divergence',
    legendStops: [
      { value: `${-symMax}`, color: '#2563eb' },
      { value: `${(-symMax * 0.45).toFixed(1)}`, color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: `+${(symMax * 0.45).toFixed(1)}`, color: '#f59e0b' },
      { value: `+${symMax}`, color: '#ef4444' },
    ],
  });
});

registerNwpProduct('multiFgen', ({ hr, level, calc, makeResponse }) => {
  const lf = calc.getLevelFields(hr, level || '850_700');
  const fgen = calc.smoothField(calc.computeFrontogenesis(lf.t, lf.pHpa, lf.u, lf.v), 1).map((v) =>
    Number(v.toFixed(2))
  );
  const fgenScale = buildFgenScaleConfig(fgen, calc.percentileSorted);
  return makeResponse({
    title: `${lf.label} Petterssen Frontogenesis`,
    description: `2D kinematic frontogenesis forcing across ${lf.label} (K / 100km·3hr) for mesoscale snow/rain banding.`,
    unit: 'K/100km·3h',
    values: fgen,
    minVal: fgenScale.minVal,
    maxVal: fgenScale.maxVal,
    contourValues: lf.h.map((m) => (level === 'sfc' ? m : Number((m / 10).toFixed(1)))),
    contourStep: level === 'sfc' ? 4 : 3,
    contourSmoothPasses: 2,
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'fgen',
    legendStops: fgenScale.legendStops,
  });
});

registerNwpProduct('diffVortAdv', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '700_400');
  const advBot = calc.computeAdvection(slab.bot.absVort, slab.bot.u, slab.bot.v, 1e9);
  const advTop = calc.computeAdvection(slab.top.absVort, slab.top.u, slab.top.v, 1e9);
  const diff = calc
    .smoothField(advTop.map((a, i) => a - advBot[i]), 1)
    .map((v) => Number(Math.max(-20, Math.min(20, v)).toFixed(2)));
  return makeResponse({
    title: `${slab.label} Differential Vorticity Advection`,
    description: `Vertical differential cyclonic vorticity advection across ${slab.label} driving synoptic ascent.`,
    unit: '10⁻⁹ s⁻²',
    values: diff,
    minVal: -16,
    maxVal: 16,
    contourValues: slab.mid.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: 6,
    contourSmoothPasses: 2,
    windU: slab.mid.u,
    windV: slab.mid.v,
    windLevelLabel: `${slab.mid.pHpa} mb`,
    colorScale: 'divergence',
    legendStops: [
      { value: '-16', color: '#2563eb' },
      { value: '-5', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+5', color: '#f59e0b' },
      { value: '+16', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('pvAdv400250', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '400_250');
  const dp = Math.max(5000, (slab.bot.pHpa - slab.top.pHpa) * 100);
  const staticStab = slab.top.t.map((tTop, i) => {
    const thTop = (tTop + 273.15) * Math.pow(1000 / slab.top.pHpa, 0.286);
    const thBot = (slab.bot.t[i] + 273.15) * Math.pow(1000 / slab.bot.pHpa, 0.286);
    return Math.max(0.5e-3, (thTop - thBot) / dp);
  });
  const pv = slab.mid.absVort.map((z, i) => 9.81 * z * staticStab[i] * 1e6);
  const pvAdv = calc.computeAdvection(pv, slab.mid.u, slab.mid.v, 3600).map((v) => Number(v.toFixed(2)));
  const absSorted = pvAdv.map((v) => Math.abs(v)).sort((a, b) => a - b);
  const symMax = Number(Math.max(0.8, Math.min(2.2, calc.percentileSorted(absSorted, 0.99) * 1.1)).toFixed(1));
  return makeResponse({
    title: `${slab.label} Potential Vorticity Advection`,
    description: `Dynamic tropopause PV advection across ${slab.label} (PVU/hr) with 1.5 PVU tropopause fold contour.`,
    unit: 'PVU/hr',
    values: pvAdv,
    minVal: -symMax,
    maxVal: symMax,
    contourValues: pv.map((v) => Number(v.toFixed(2))),
    contourLevels: [1.5, 3, 5],
    contourSmoothPasses: 3,
    highlightContour: 1.5,
    highlightContourLabel: '1.5 PVU',
    windU: slab.top.u,
    windV: slab.top.v,
    windLevelLabel: slab.top.label,
    colorScale: 'divergence',
    legendStops: [
      { value: `${-symMax}`, color: '#2563eb' },
      { value: `${(-symMax * 0.45).toFixed(1)}`, color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: `+${(symMax * 0.45).toFixed(1)}`, color: '#f59e0b' },
      { value: `+${symMax}`, color: '#ef4444' },
    ],
  });
});

registerNwpProduct('deepMoistConv', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '850_250');
  const divBot = calc.computeDivergence(slab.bot.u, slab.bot.v);
  const divTop = calc.computeDivergence(slab.top.u, slab.top.v);
  const diffDiv = divTop.map((dTop, i) => Number(((dTop - divBot[i]) * 1e5).toFixed(2)));
  const dmc = divBot.map((d, i) => Number((-d * 1e5 * (slab.bot.rh[i] / 100)).toFixed(2)));
  return makeResponse({
    title: `Moist Convergence & ${slab.label} Diff. Divergence`,
    description: `${slab.bot.label} moisture convergence (shaded, 10⁻⁵ s⁻¹) with ${slab.top.label}–${slab.bot.label} differential divergence contours.`,
    unit: '10⁻⁵ s⁻¹',
    values: dmc,
    minVal: -5,
    maxVal: 8,
    contourValues: diffDiv,
    contourLevels: [2, 4, 6],
    contourSmoothPasses: 4,
    colorScale: 'moisture',
    legendStops: [
      { value: '-5', color: '#78350f' },
      { value: '0', color: '#1e293b' },
      { value: '+2', color: '#0ea5e9' },
      { value: '+5', color: '#10b981' },
      { value: '+8+', color: '#2dd4bf' },
    ],
  });
});

registerNwpProduct('jet300', ({ hr, level, calc, makeResponse }) => {
  const p = resolvePressureNumber(level, 300);
  const lf = calc.getIsobaricSlice(hr, p);
  const spdKts = lf.u.map((u, i) => Math.round(Math.hypot(u, lf.v[i]) * 0.539957));
  const div = calc
    .smoothField(calc.computeDivergence(lf.u, lf.v), 1)
    .map((d) => Number((d * 1e5).toFixed(2)));
  return makeResponse({
    title: `${lf.label} Jet Streak & Upper Divergence`,
    description: `${lf.label} wind speed (knots) shaded with divergence contours showing coupled jet entrance/exit regions.`,
    unit: 'kt',
    values: spdKts,
    minVal: p >= 700 ? 10 : 30,
    maxVal: p >= 700 ? 85 : 150,
    contourValues: div,
    contourLevels: [2, 4, 6],
    contourSmoothPasses: 4,
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'wind',
    legendStops: [
      { value: p >= 700 ? '10' : '30', color: '#0f172a' },
      { value: p >= 700 ? '30' : '65', color: '#0284c7' },
      { value: p >= 700 ? '50' : '90', color: '#10b981' },
      { value: p >= 700 ? '70' : '115', color: '#f59e0b' },
      { value: p >= 700 ? '85+' : '150+', color: '#ec4899' },
    ],
  });
});

registerNwpProduct('heightChange500', async ({ hr, hourIdx, level, subMode, calc, makeResponse }) => {
  const p = resolvePressureNumber(level, 500);
  const win = parseWindowHours(subMode, 12);
  const lf = calc.getIsobaricSlice(hr, p);
  let dh: number[];
  let subtitleSuffix = '';

  if (hourIdx >= 1) {
    const pastHourIdx = Math.max(0, hourIdx - win.hours);
    const span = Math.max(1, hourIdx - pastHourIdx);
    const pastHr = await calc.getRunHour(pastHourIdx);
    const pastSlice = calc.getIsobaricSlice(pastHr, p);
    const scale = win.hours / span;
    dh = lf.h.map((hNow, i) => Number((((hNow - pastSlice.h[i]) / 10) * scale).toFixed(1)));
    subtitleSuffix = span >= win.hours ? '' : ` (Scaled ${span}h→${win.hours}h)`;
  } else {
    const fwdHourIdx = Math.min(12, win.hours);
    const fwdHr = await calc.getRunHour(fwdHourIdx);
    const fwdSlice = calc.getIsobaricSlice(fwdHr, p);
    const scale = win.hours / Math.max(1, fwdHourIdx);
    dh = fwdSlice.h.map((hNext, i) => Number((((hNext - lf.h[i]) / 10) * scale).toFixed(1)));
    subtitleSuffix = ` (+${fwdHourIdx}h Fwd)`;
  }

  return makeResponse({
    title: `${win.label} ${p} mb Height Change${subtitleSuffix}`,
    description: `${win.label} ${p} mb geopotential height falls (blue) and rises (amber/red) in decameters with height contours.`,
    unit: 'dam',
    values: dh,
    minVal: -18,
    maxVal: 18,
    contourValues: lf.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: p <= 550 ? 6 : 3,
    contourSmoothPasses: 2,
    colorScale: 'divergence',
    legendStops: [
      { value: '-18', color: '#2563eb' },
      { value: '-7', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+7', color: '#f59e0b' },
      { value: '+18', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('fluidTrapping', ({ hr, level, calc, makeResponse }) => {
  const p = resolvePressureNumber(level, 500);
  const lf = calc.getIsobaricSlice(hr, p);
  const vort = calc.computeRelVorticity(lf.u, lf.v);
  const trap = lf.u.map((ux, i) => {
    const spd = Math.max(5, Math.hypot(ux, lf.v[i]) / 3.6);
    return Number(((Math.abs(vort[i]) / spd) * 1e6).toFixed(1));
  });
  return makeResponse({
    title: `${lf.label} Fluid Trapping Diagnostic`,
    description: `Waveguide curvature-to-wind trapping index at ${lf.label} diagnosing persistent stationary trough/ridge blocking.`,
    unit: 'index',
    values: trap,
    minVal: 0,
    maxVal: 15,
    contourValues: lf.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: 6,
    contourSmoothPasses: 2,
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'vorticity',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '4', color: '#38bdf8' },
      { value: '8', color: '#eab308' },
      { value: '15+', color: '#ec4899' },
    ],
  });
});

// ============================================================================
// 5. ESSENTIAL THERMODYNAMICS & SURFACE/WIND
// ============================================================================
registerNwpProduct('tempDew2m', ({ hr, subMode, makeResponse }) => {
  const isDew = subMode === 'dew';
  return makeResponse({
    title: isDew ? '2m Dew Point Temperature' : '2m Temperature & 0°C Isotherm',
    description: 'Detailed 2-meter temperature/dew point (°C / °F) with sharp 0°C (32°F) freezing transition.',
    unit: '°C',
    values: isDew ? hr.dew2m : hr.temp2m,
    minVal: TEMP_COLORTABLE_MIN,
    maxVal: TEMP_COLORTABLE_MAX,
    contourValues: isDew ? hr.dew2m : hr.temp2m,
    contourStep: 4,
    contourSmoothPasses: 4,
    contourWeight: 1.15,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'thermal',
    legendStops: DETAILED_THERMAL_LEGEND,
  });
});

registerNwpProduct('wetBulb2m', ({ hr, calc, makeResponse }) => {
  const tw = hr.temp2m.map((t, i) => Number(calc.computeWetBulbPoint(t, hr.rh2m[i]).toFixed(1)));
  return makeResponse({
    title: '2m Wet-Bulb Temperature (Dynamic Cooling)',
    description: 'Wet-bulb temperature (°C / °F) diagnosing rain-to-snow evaporational cooling transition boundary (0°C / 32°F).',
    unit: '°C',
    values: tw,
    minVal: -25,
    maxVal: 20,
    contourValues: tw,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: 'Tw 0°C',
    colorScale: 'thermal',
    legendStops: DETAILED_THERMAL_LEGEND,
  });
});

registerNwpProduct('criticalThickness', ({ hr, level, calc, makeResponse }) => {
  const slab = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '1000_500');
  const thickDam = slab.top.h.map((hTop, i) => Number(((hTop - slab.bot.h[i]) / 10).toFixed(1)));
  const thick1000_850 = hr.h850.map((h85, i) => Math.round(h85 - hr.h1000[i]));
  const isDefault1000_500 = slab.bot.pHpa >= 975 && slab.top.pHpa <= 525 && slab.top.pHpa >= 475;
  const minD = isDefault1000_500 ? 500 : Math.floor(Math.min(...thickDam) / 4) * 4;
  const maxD = isDefault1000_500 ? 572 : Math.ceil(Math.max(...thickDam) / 4) * 4;
  const midD = Math.round((minD + maxD) * 0.5);
  return makeResponse({
    title: `${slab.label} Layer Thickness`,
    description: isDefault1000_500
      ? '1000–500 mb thickness (dam; 540 dam critical line) with 1000–850 mb 1300 m rain/snow contour.'
      : `Hypsometric geopotential thickness across ${slab.label} (dam).`,
    unit: 'dam',
    values: thickDam,
    minVal: minD,
    maxVal: Math.max(minD + 8, maxD),
    contourValues: thickDam,
    contourStep: isDefault1000_500 ? 6 : Math.max(2, Math.round((maxD - minD) / 8)),
    contourSmoothPasses: 2,
    highlightContour: isDefault1000_500 ? 540 : midD,
    highlightContourLabel: isDefault1000_500 ? '540 dam' : `${midD} dam`,
    auxContourValues: isDefault1000_500 ? thick1000_850 : undefined,
    auxHighlightValue: isDefault1000_500 ? 1300 : undefined,
    auxHighlightLabel: isDefault1000_500 ? '1300m' : undefined,
    colorScale: 'thermal',
    legendStops: isDefault1000_500
      ? [
          { value: '500', subLabel: 'Arctic', color: '#4c1d95', pct: 0 },
          { value: '512', color: '#4338ca', pct: 16.7 },
          { value: '524', color: '#2563eb', pct: 33.3 },
          { value: '534', color: '#67e8f9', pct: 47.2 },
          { value: '540', subLabel: 'Rain/Snow', color: '#ffffff', pct: 55.6, highlight: true },
          { value: '552', color: '#f59e0b', pct: 72.2 },
          { value: '564', color: '#dc2626', pct: 88.9 },
          { value: '572', subLabel: 'Warm', color: '#9f1239', pct: 100 },
        ]
      : [
          { value: String(minD), color: '#4c1d95' },
          { value: String(Math.round(minD + (maxD - minD) * 0.3)), color: '#2563eb' },
          { value: String(midD), color: '#ffffff' },
          { value: String(Math.round(minD + (maxD - minD) * 0.75)), color: '#f59e0b' },
          { value: String(maxD), color: '#dc2626' },
        ],
  });
});

registerNwpProduct('slrQpf', ({ hr, subMode, calc, makeResponse }) => {
  if (subMode && subMode !== 'slr' && subMode !== 'default') {
    const win = parseWindowHours(subMode, 3);
    const qpf =
      subMode === 'qpf1h' || win.hours === 1
        ? hr.precip1h
        : subMode === 'qpf3h' || win.hours === 3
        ? hr.precip3h
        : win.isTotal || subMode === 'qpfTotal'
        ? hr.precipTotal
        : hr.precip1h.map((p1, i) => Number((Math.max(p1 * win.hours * 0.6, hr.precipTotal[i] * (win.hours / 12))).toFixed(1)));
    const maxVal = win.hours <= 2 ? 10 : win.hours <= 6 ? 25 : win.hours <= 24 ? 50 : 90;
    return makeResponse({
      title: `${win.isTotal ? 'Total Run' : win.label} QPF`,
      description: `${win.label} liquid-equivalent quantitative precipitation forecast with MSLP isobars.`,
      unit: 'mm',
      values: qpf.map((v) => Number(v.toFixed(1))),
      minVal: 0,
      maxVal,
      contourValues: hr.mslp,
      contourStep: 4,
      contourSmoothPasses: 2,
      colorScale: 'moisture',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: String(Math.round(maxVal * 0.1)), color: '#38bdf8' },
        { value: String(Math.round(maxVal * 0.35)), color: '#10b981' },
        { value: String(Math.round(maxVal * 0.65)), color: '#f59e0b' },
        { value: `${maxVal}+`, color: '#2dd4bf' },
      ],
    });
  }
  const slr = hr.temp2m.map((t2, i) =>
    calc.computeKucheraSlrPoint(t2, hr.t925[i], hr.t850[i], hr.t700[i], Math.hypot(hr.u10[i], hr.v10[i]))
  );
  return makeResponse({
    title: 'Snow-to-Liquid Ratio (SLR)',
    description: 'Dynamic snow-to-liquid ratio factoring DGZ column temperature and boundary-layer wind compaction.',
    unit: ':1',
    values: slr,
    minVal: 4,
    maxVal: 20,
    contourValues: hr.temp2m,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'snow',
    legendStops: [
      { value: '5:1', color: '#0ea5e9' },
      { value: '10:1', color: '#2563eb' },
      { value: '15:1', color: '#7c3aed' },
      { value: '20:1', color: '#ffb32c' },
    ],
  });
});

registerNwpProduct('capeLapse', ({ hr, subMode, makeResponse }) => {
  const mode = subMode === 'ml' ? 'MLCAPE' : subMode === 'mu' ? 'MUCAPE' : 'SBCAPE';
  const mult = subMode === 'ml' ? 0.72 : subMode === 'mu' ? 1.18 : 1.0;
  const capeVals = hr.cape.map((c) => Math.round(c * mult));
  const lapse = hr.t700.map((t7, i) => {
    const dzKm = Math.max(1.5, (hr.h500[i] - hr.h700[i]) / 1000);
    return Number(((t7 - hr.t500[i]) / dzKm).toFixed(1));
  });
  return makeResponse({
    title: `${mode} & 700–500 mb Lapse Rates`,
    description: `${mode} (J/kg, shaded) overlaid with 700–500 mb mid-level lapse rates (°C/km) for thundersnow & convective squalls.`,
    unit: 'J/kg',
    values: capeVals,
    minVal: 0,
    maxVal: 1800,
    contourValues: lapse,
    contourLevels: [6.0, 7.0, 8.0],
    contourSmoothPasses: 3,
    highlightContour: 7.0,
    highlightContourLabel: '7.0 °C/km',
    colorScale: 'cape',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '250', color: '#0ea5e9' },
      { value: '750', color: '#eab308' },
      { value: '1250', color: '#f97316' },
      { value: '1800+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('visBlowingSnow', ({ hr, makeResponse }) =>
  makeResponse({
    title: 'Surface Visibility / Fog & Blowing Snow Potential',
    description: 'Reduced surface visibility (km) from snowfall intensity, boundary-layer humidity, and gust-driven blowing snow.',
    unit: 'km',
    values: hr.visKm,
    minVal: 0.4,
    maxVal: 16,
    contourValues: hr.gust10,
    contourLevels: [40, 50, 70, 90],
    contourSmoothPasses: 4,
    highlightContour: 50,
    highlightContourLabel: '50 km/h',
    windU: hr.u10,
    windV: hr.v10,
    windLevelLabel: '10m Wind',
    colorScale: 'visibility',
    legendStops: [
      { value: '<1 km', color: '#ef4444' },
      { value: '2 km', color: '#f97316' },
      { value: '5 km', color: '#eab308' },
      { value: '10 km', color: '#38bdf8' },
      { value: '16+ km', color: '#0f172a' },
    ],
  })
);

registerNwpProduct('windSynoptic', ({ hr, level, subMode, calc, makeResponse }) => {
  const windLevel = level || 'sfc';
  const lf = calc.getLevelFields(hr, windLevel);
  const isGusts = subMode === 'gusts' && windLevel === 'sfc';
  const spd = isGusts ? hr.gust10 : lf.u.map((u, i) => Math.round(Math.hypot(u, lf.v[i])));
  return makeResponse({
    title: isGusts ? '10m Wind Gusts & MSLP' : `${lf.label} Wind Speed & Barbs`,
    description: `${lf.label} wind field (km/h) shaded with meteorological wind barbs and MSLP/height contours.`,
    unit: 'km/h',
    values: spd,
    minVal: 0,
    maxVal: windLevel === 'sfc' ? 85 : lf.pHpa <= 400 ? 185 : 130,
    contourValues: windLevel === 'sfc' ? hr.mslp : lf.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: 4,
    contourSmoothPasses: 2,
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'wind',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '25', color: '#0284c7' },
      { value: '45', color: '#10b981' },
      { value: '65', color: '#f59e0b' },
      { value: lf.pHpa <= 400 ? '160+' : '90+', color: '#ef4444' },
    ],
  });
});

// ============================================================================
// 6. SCALABLE PARAMETER FAMILIES (Foundation for 100s of Model Parameters)
// ============================================================================
registerNwpProduct('mslpWind', ({ hr, makeResponse }) => {
  const mslpSmooth = hr.mslp;
  return makeResponse({
    title: 'MSLP Isobars & 10m Surface Wind Barbs',
    description: 'Mean sea-level pressure (hPa) with synoptic isobars (4 hPa interval) and 10m surface wind vectors.',
    unit: 'hPa',
    values: mslpSmooth,
    minVal: 976,
    maxVal: 1036,
    contourValues: mslpSmooth,
    contourUnit: 'hPa',
    contourStep: 4,
    contourSmoothPasses: 2,
    highlightContour: 1000,
    highlightContourLabel: '1000',
    windU: hr.u10,
    windV: hr.v10,
    windLevelLabel: '10m Wind',
    colorScale: 'divergence',
    legendStops: [
      { value: '976', color: '#2563eb' },
      { value: '992', color: '#38bdf8' },
      { value: '1008', color: '#94a3b8' },
      { value: '1020', color: '#f59e0b' },
      { value: '1036', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('rhMulti', ({ hr, level, subMode, calc, makeResponse }) => {
  const lvl = level || '700';
  const isIce = subMode === 'ice';
  const ep = calc.getLayerEndpoints(hr, lvl);
  const rhBase = lvl === 'sfc' ? hr.rh2m : ep.mid.rh;
  const rh = isIce
    ? rhBase.map((val, i) => {
        const t = ep.mid.t[i];
        if (t >= 0) return val;
        const eSatW = Math.exp((17.67 * t) / (t + 243.5));
        const eSatI = Math.exp((22.46 * t) / (t + 272.62));
        return Math.min(115, Math.round(val * (eSatW / eSatI)));
      })
    : rhBase;
  return makeResponse({
    title: `${ep.label} Relative Humidity${isIce ? ' (w.r.t. Ice)' : ''}`,
    description: `Layer moisture saturation (${ep.label}) highlighting dry-slot intrusion vs deep dendritic plumes (≥80% highlighted).`,
    unit: '%',
    values: rh,
    minVal: 15,
    maxVal: isIce ? 110 : 100,
    contourValues: rh,
    contourLevels: [50, 70, 80, 90, 100],
    contourSmoothPasses: 4,
    highlightContour: 80,
    highlightContourLabel: '80%',
    windU: ep.mid.u,
    windV: ep.mid.v,
    windLevelLabel: ep.label,
    colorScale: 'moisture',
    legendStops: [
      { value: '15%', color: '#78350f' },
      { value: '40%', color: '#0f172a' },
      { value: '65%', color: '#0ea5e9' },
      { value: '85%', color: '#10b981' },
      { value: isIce ? '110%' : '100%', color: '#2dd4bf' },
    ],
  });
});

registerNwpProduct('thetaEMulti', ({ hr, level, calc, makeResponse }) => {
  const lvl = level || '850';
  const ep = calc.getLayerEndpoints(hr, lvl);
  const thetaE = ep.mid.t.map((t, i) => Number((calc.thetaEActual(t, ep.mid.rh[i], ep.mid.pHpa) - 273.15).toFixed(1)));
  return makeResponse({
    title: `${ep.label} Equivalent Potential Temp (θe)`,
    description: `Total thermodynamic moist enthalpy θe (°C) mapping warm-conveyor belts, trowal axes, and frontal boundaries.`,
    unit: '°C',
    values: thetaE,
    minVal: -15,
    maxVal: 55,
    contourValues: thetaE,
    contourStep: 6,
    contourSmoothPasses: 4,
    windU: ep.mid.u,
    windV: ep.mid.v,
    windLevelLabel: ep.label,
    colorScale: 'thermal',
    legendStops: [
      { value: '-15°', color: '#4c1d95' },
      { value: '5°', color: '#2563eb' },
      { value: '20°', color: '#14b8a6' },
      { value: '35°', color: '#f59e0b' },
      { value: '55°', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('omegaMulti', ({ hr, level, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level || '700');
  const omegaUb = calc.smoothField(ep.mid.omega.map((w) => w * 10), 1).map((v) => Number(v.toFixed(1)));
  return makeResponse({
    title: `${ep.label} Vertical Velocity (ω)`,
    description: `Synoptic & mesoscale upward vertical motion across ${ep.label} (negative μb/s = strong rising air) with height contours.`,
    unit: 'μb/s',
    values: omegaUb,
    minVal: -28,
    maxVal: 28,
    contourValues: ep.mid.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: 6,
    contourSmoothPasses: 2,
    colorScale: 'omega',
    legendStops: [
      { value: '-28', color: '#581c87' },
      { value: '-12', color: '#dc2626' },
      { value: '-4', color: '#facc15' },
      { value: '0', color: '#cbd5e1' },
      { value: '+14', color: '#3b82f6' },
      { value: '+28', color: '#1e3a8a' },
    ],
  });
});

registerNwpProduct('absVortMulti', ({ hr, level, calc, makeResponse }) => {
  const p = resolvePressureNumber(level, 500);
  const sl = calc.getIsobaricSlice(hr, p);
  const scaled = calc.smoothField(sl.absVort.map((v) => v * 1e5), 1).map((v) => Number(v.toFixed(1)));
  return makeResponse({
    title: `${sl.label} Absolute Vorticity & Heights`,
    description: `Cyclonic spin maxima (10⁻⁵ s⁻¹) paired with ${sl.label} geopotential height contours (dam) and wind barbs.`,
    unit: '10⁻⁵ s⁻¹',
    values: scaled,
    minVal: 4,
    maxVal: 32,
    contourValues: sl.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: p >= 650 ? 3 : 6,
    contourSmoothPasses: 2,
    windU: sl.u,
    windV: sl.v,
    windLevelLabel: sl.label,
    colorScale: 'vorticity',
    legendStops: [
      { value: '4', color: '#0f172a' },
      { value: '10', color: '#14b8a6' },
      { value: '18', color: '#facc15' },
      { value: '24', color: '#f97316' },
      { value: '32+', color: '#ec4899' },
    ],
  });
});

registerNwpProduct('divMulti', ({ hr, level, calc, makeResponse }) => {
  const lvl = level || '250';
  const lf = calc.getLevelFields(hr, lvl);
  const div = calc
    .smoothField(calc.computeDivergence(lf.u, lf.v), 1)
    .map((d) => Number((d * 1e5).toFixed(2)));
  return makeResponse({
    title: `${lf.label} Horizontal Divergence / Convergence`,
    description: `Divergence (+ amber/red = upper exhaust) and Convergence (− blue = low-level inflow) in 10⁻⁵ s⁻¹.`,
    unit: '10⁻⁵ s⁻¹',
    values: div,
    minVal: -8,
    maxVal: 8,
    contourValues: lf.h.map((m) => (lvl === 'sfc' ? m : Number((m / 10).toFixed(1)))),
    contourStep: lvl === 'sfc' ? 4 : 6,
    contourSmoothPasses: 2,
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'divergence',
    legendStops: [
      { value: '-8', color: '#2563eb' },
      { value: '-3', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+3', color: '#f59e0b' },
      { value: '+8', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('bulkShearMulti', ({ hr, level, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : 'sfc_500');
  const shearKts = ep.bot.u.map((u0, i) =>
    Math.round(Math.hypot(ep.top.u[i] - u0, ep.top.v[i] - ep.bot.v[i]) * 0.539957)
  );
  return makeResponse({
    title: `${ep.label} Bulk Wind Shear`,
    description: `Vector bulk wind shear magnitude (${ep.label}, knots) supporting supercell/convective or mesoscale snowband organization.`,
    unit: 'kt',
    values: shearKts,
    minVal: 10,
    maxVal: 85,
    contourValues: shearKts,
    contourLevels: [30, 45, 60, 75],
    contourSmoothPasses: 4,
    windU: ep.top.u,
    windV: ep.top.v,
    windLevelLabel: ep.top.label,
    colorScale: 'wind',
    legendStops: [
      { value: '10', color: '#0f172a' },
      { value: '30', color: '#0284c7' },
      { value: '50', color: '#10b981' },
      { value: '70', color: '#f59e0b' },
      { value: '85+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('lapseRateMulti', ({ hr, level, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '700_500');
  const lapse = ep.bot.t.map((tBot, i) => {
    const hBot = ep.bot.h[i] < 400 ? 150 : ep.bot.h[i];
    const hTop = ep.top.h[i];
    const dzKm = ep.dzKm ?? Math.max(0.6, (hTop - hBot) / 1000);
    return Number(((tBot - ep.top.t[i]) / dzKm).toFixed(1));
  });
  return makeResponse({
    title: `${ep.label} Environmental Lapse Rate`,
    description: `Vertical temperature lapse rate across ${ep.label} (°C/km; ≥7.0°C/km steep/unstable favoring convective snow squalls or thunder).`,
    unit: '°C/km',
    values: lapse,
    minVal: 3.5,
    maxVal: 9.0,
    contourValues: lapse,
    contourLevels: [6.0, 7.0, 8.0],
    contourSmoothPasses: 4,
    highlightContour: 7.0,
    highlightContourLabel: '7.0',
    colorScale: 'cape',
    legendStops: [
      { value: '3.5', color: '#0f172a' },
      { value: '5.5', color: '#0ea5e9' },
      { value: '6.8', color: '#eab308' },
      { value: '7.8', color: '#f97316' },
      { value: '9.0+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('baroclinicZone', ({ hr, level, calc, makeResponse }) => {
  const lf = calc.getLevelFields(hr, level || '850');
  const gradMag = new Array<number>(calc.nPts);
  for (let r = 0; r < calc.rows; r++) {
    for (let c = 0; c < calc.cols; c++) {
      const gx = calc.gradX(lf.t, r, c) * 100_000;
      const gy = calc.gradY(lf.t, r, c) * 100_000;
      gradMag[r * calc.cols + c] = Number(Math.hypot(gx, gy).toFixed(2));
    }
  }
  const smoothed = calc.smoothField(gradMag, 1);
  return makeResponse({
    title: `${lf.label} Thermal Gradient (|∇T|)`,
    description: `Magnitude of horizontal temperature packing (°C / 100 km) pinpointing sharp arctic fronts & baroclinic zones.`,
    unit: '°C/100km',
    values: smoothed,
    minVal: 0,
    maxVal: 8,
    contourValues: lf.t,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'fgen',
    legendStops: [
      { value: '0', color: '#0b121c' },
      { value: '1.5', color: '#0d9488' },
      { value: '3.0', color: '#38bdf8' },
      { value: '5.0', color: '#facc15' },
      { value: '8.0+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('kIndexTotalTotals', ({ hr, subMode, makeResponse }) => {
  const mode = subMode || 'k';
  const vals = hr.t850.map((t85, i) => {
    const td85 = computeDewPointPoint(t85, hr.rh850[i]);
    const td70 = computeDewPointPoint(hr.t700[i], hr.rh700[i]);
    if (mode === 'tt') return Number((t85 + td85 - 2 * hr.t500[i]).toFixed(1));
    if (mode === 'showalter') {
      const t500Parcel = t85 - (t85 - td85) * 0.25 - 19.5;
      return Number((hr.t500[i] - t500Parcel).toFixed(1));
    }
    if (mode === 'sweat') {
      const tt = Math.max(0, t85 + td85 - 2 * hr.t500[i] - 49);
      const w850kt = Math.hypot(hr.u850[i], hr.v850[i]) * 0.539957;
      const w500kt = Math.hypot(hr.u500[i], hr.v500[i]) * 0.539957;
      return Math.round(Math.max(0, 12 * Math.max(0, td85) + 20 * tt + 2 * w850kt + w500kt));
    }
    return Number((t85 - hr.t500[i] + td85 - (hr.t700[i] - td70)).toFixed(1));
  });
  const cfgMap: Record<string, { title: string; desc: string; minVal: number; maxVal: number; levels: number[]; stops: NwpGridResponse['legendStops'] }> = {
    k: {
      title: 'K-Index Moisture & Convective Potential',
      desc: 'K-Index combining 850–500 mb lapse rate, 850 mb dew point, and 700 mb dew-point depression.',
      minVal: 0,
      maxVal: 40,
      levels: [20, 28, 34],
      stops: [
        { value: '0', color: '#0f172a' },
        { value: '15', color: '#0ea5e9' },
        { value: '25', color: '#eab308' },
        { value: '32', color: '#f97316' },
        { value: '40+', color: '#ef4444' },
      ],
    },
    tt: {
      title: 'Total Totals Instability Index',
      desc: 'Total Totals (T850 + Td850 − 2·T500; ≥44 favors elevated thunder/banding).',
      minVal: 25,
      maxVal: 56,
      levels: [40, 44, 48, 52],
      stops: [
        { value: '25', color: '#0f172a' },
        { value: '36', color: '#0ea5e9' },
        { value: '44', color: '#eab308' },
        { value: '50', color: '#f97316' },
        { value: '56+', color: '#ef4444' },
      ],
    },
    showalter: {
      title: 'Showalter Stability Index (SSI)',
      desc: 'Lifted 850 mb parcel vs 500 mb ambient temperature (≤0°C unstable elevated instability).',
      minVal: -6,
      maxVal: 14,
      levels: [-2, 0, 3, 6],
      stops: [
        { value: '-6', color: '#ef4444' },
        { value: '-1', color: '#f97316' },
        { value: '2', color: '#eab308' },
        { value: '7', color: '#0ea5e9' },
        { value: '14', color: '#0f172a' },
      ],
    },
    sweat: {
      title: 'SWEAT Severe Weather Threat Index',
      desc: 'Severe Weather Threat composite combining 850 mb moisture, Total Totals, and 850/500 mb jet winds.',
      minVal: 50,
      maxVal: 450,
      levels: [150, 250, 350],
      stops: [
        { value: '50', color: '#0f172a' },
        { value: '150', color: '#0ea5e9' },
        { value: '250', color: '#eab308' },
        { value: '350', color: '#f97316' },
        { value: '450+', color: '#ef4444' },
      ],
    },
  };
  const cfg = cfgMap[mode] || cfgMap.k;
  return makeResponse({
    title: cfg.title,
    description: cfg.desc,
    unit: mode === 'showalter' ? '°C' : 'index',
    values: vals,
    minVal: cfg.minVal,
    maxVal: cfg.maxVal,
    contourValues: vals,
    contourLevels: cfg.levels,
    contourSmoothPasses: 4,
    colorScale: mode === 'showalter' ? 'divergence' : 'cape',
    legendStops: cfg.stops,
  });
});

registerNwpProduct('warmNoseEnergy', ({ hr, makeResponse }) => {
  const maxAloft = hr.temp2m.map((t2, i) => {
    const aloftMax = Math.max(hr.t925[i], hr.t850[i], hr.t700[i]);
    if (aloftMax <= 0 && t2 <= 0) return Number(aloftMax.toFixed(1));
    return Number(Math.max(t2, aloftMax).toFixed(1));
  });
  return makeResponse({
    title: 'Warm-Nose Peak Temp Aloft (925–700 mb)',
    description: 'Peak elevated temperature across 925–700 mb (>0°C = melting layer supporting freezing rain / sleet when Sfc ≤ 0°C).',
    unit: '°C',
    values: maxAloft,
    minVal: -25,
    maxVal: 20,
    contourValues: maxAloft,
    contourLevels: [-12, -8, -4, 0, 4, 8],
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    auxContourValues: hr.temp2m,
    auxHighlightValue: 0,
    auxHighlightLabel: 'Sfc 0°C',
    auxHighlightColor: '#f43f5e',
    auxHighlightWeight: 2.2,
    colorScale: 'thermal',
    legendStops: DETAILED_THERMAL_LEGEND,
  });
});

// ============================================================================
// 7. COMPLETE SURFACE, UPPER-AIR, LAYER-MEAN & CONVECTIVE EXPANSION
// ============================================================================
registerNwpProduct('apparentTemp2m', ({ hr, makeResponse }) => {
  const appT = hr.temp2m.map((t, i) => {
    const wKmh = Math.hypot(hr.u10[i], hr.v10[i]);
    if (t <= 10 && wKmh >= 4.8) {
      const wc = 13.12 + 0.6215 * t - 11.37 * Math.pow(wKmh, 0.16) + 0.3965 * t * Math.pow(wKmh, 0.16);
      return Number(wc.toFixed(1));
    }
    const e = 6.112 * Math.exp((17.67 * t) / (t + 243.5)) * (hr.rh2m[i] / 100);
    const at = t + 0.33 * e - 0.7 * (wKmh / 3.6) - 4.0;
    return Number(at.toFixed(1));
  });
  return makeResponse({
    title: '2m Apparent Temperature (Wind Chill / Feels Like)',
    description: 'Surface wind-chill / Steadman apparent temperature (°C) combining 2m air temp, 10m wind, and humidity.',
    unit: '°C',
    values: appT,
    minVal: -25,
    maxVal: 20,
    contourValues: appT,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'thermal',
    legendStops: DETAILED_THERMAL_LEGEND,
  });
});

registerNwpProduct('tempChange2m', async ({ hr, hourIdx, subMode, calc, makeResponse }) => {
  const win = parseWindowHours(subMode, 6);
  let dt: number[];
  if (hourIdx >= 1) {
    const pastHourIdx = Math.max(0, hourIdx - win.hours);
    const span = Math.max(1, hourIdx - pastHourIdx);
    const pastHr = await calc.getRunHour(pastHourIdx);
    dt = hr.temp2m.map((tNow, i) => Number((((tNow - pastHr.temp2m[i]) * win.hours) / span).toFixed(1)));
  } else {
    const fwdHourIdx = Math.min(12, win.hours);
    const fwdHr = await calc.getRunHour(fwdHourIdx);
    const scale = win.hours / Math.max(1, fwdHourIdx);
    dt = fwdHr.temp2m.map((tNext, i) => Number(((tNext - hr.temp2m[i]) * scale).toFixed(1)));
  }
  return makeResponse({
    title: `${win.label} 2m Temperature Change`,
    description: `${win.label} surface 2m air temperature rise (red) or Arctic cold-front plunge (blue) in °C.`,
    unit: '°C',
    values: dt,
    minVal: -15,
    maxVal: 15,
    contourValues: dt,
    contourLevels: [-10, -5, -2, 2, 5, 10],
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'divergence',
    legendStops: [
      { value: '-15°', color: '#2563eb' },
      { value: '-6°', color: '#38bdf8' },
      { value: '0°', color: '#1e293b' },
      { value: '+6°', color: '#f59e0b' },
      { value: '+15°', color: '#dc2626' },
    ],
  });
});

for (const extMode of ['tempMax2m', 'tempMin2m'] as const) {
  registerNwpProduct(extMode, async ({ hr, hourIdx, subMode, calc, makeResponse }) => {
    const isMax = extMode === 'tempMax2m';
    const win = parseWindowHours(subMode, 12);
    const stepH = Math.max(1, Math.round(win.hours / 4));
    const sampleHours: number[] = [];
    if (hourIdx >= 1) {
      for (let h = Math.max(0, hourIdx - win.hours); h < hourIdx; h += stepH) {
        sampleHours.push(h);
      }
    } else {
      for (let h = stepH; h <= Math.min(24, win.hours); h += stepH) {
        sampleHours.push(h);
      }
    }
    const others = await Promise.all(sampleHours.map((h) => calc.getRunHour(h)));
    const ext = hr.temp2m.slice();
    for (const hOther of others) {
      for (let i = 0; i < calc.nPts; i++) {
        ext[i] = isMax ? Math.max(ext[i], hOther.temp2m[i]) : Math.min(ext[i], hOther.temp2m[i]);
      }
    }
    return makeResponse({
      title: `${win.label} 2m ${isMax ? 'Maximum' : 'Minimum'} Temperature`,
      description: `${win.label} window ${isMax ? 'peak daytime' : 'overnight minimum'} 2m temperature (°C) with 0°C freezing line.`,
      unit: '°C',
      values: ext.map((v) => Number(v.toFixed(1))),
      minVal: -25,
      maxVal: 20,
      contourValues: ext,
      contourStep: 4,
      contourSmoothPasses: 4,
      highlightContour: 0,
      highlightContourLabel: '0°C',
      colorScale: 'thermal',
      legendStops: DETAILED_THERMAL_LEGEND,
    });
  });
}

registerNwpProduct('tempAnomaly2m', ({ hr, calc, makeResponse }) => {
  const validDate = new Date(hr.validIso);
  const month = validDate.getUTCMonth();
  const seasonOffset = Math.cos(((month - 6) / 12) * Math.PI * 2) * 14.0;
  const anom = new Array<number>(calc.nPts);
  for (let r = 0; r < calc.rows; r++) {
    const lat = calc.lats[r];
    const climo = 14.0 - (lat - 35.0) * 0.85 + seasonOffset;
    for (let c = 0; c < calc.cols; c++) {
      const i = r * calc.cols + c;
      anom[i] = Number(Math.max(-20, Math.min(20, hr.temp2m[i] - climo)).toFixed(1));
    }
  }
  return makeResponse({
    title: '2m Temperature Anomaly (vs Zonal Climo)',
    description: 'Departure from seasonal latitudinal climatology (°C; blue = Arctic airmass, red = warm ridge).',
    unit: '°C',
    values: anom,
    minVal: -18,
    maxVal: 18,
    contourValues: anom,
    contourLevels: [-12, -6, 0, 6, 12],
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'divergence',
    legendStops: [
      { value: '-18°', color: '#2563eb' },
      { value: '-8°', color: '#38bdf8' },
      { value: '0°', color: '#1e293b' },
      { value: '+8°', color: '#f59e0b' },
      { value: '+18°', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('lowest30Temp', ({ hr, makeResponse }) => {
  const vals = hr.temp2m.map((t2, i) => Number((0.7 * t2 + 0.3 * hr.t925[i]).toFixed(1)));
  return makeResponse({
    title: 'Lowest 30 mb Mean Temperature',
    description: 'Mean boundary-layer temperature in the lowest 30 mb above ground (°C) with 0°C transition.',
    unit: '°C',
    values: vals,
    minVal: -25,
    maxVal: 20,
    contourValues: vals,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    colorScale: 'thermal',
    legendStops: DETAILED_THERMAL_LEGEND,
  });
});

registerNwpProduct('wind80m', ({ hr, makeResponse }) => {
  const u80 = hr.u10.map((u, i) => Number((0.76 * u + 0.24 * hr.u925[i]).toFixed(2)));
  const v80 = hr.v10.map((v, i) => Number((0.76 * v + 0.24 * hr.v925[i]).toFixed(2)));
  const spd = u80.map((u, i) => Math.round(Math.hypot(u, v80[i])));
  return makeResponse({
    title: '80m Hub-Height Wind Speed & Barbs',
    description: '80-meter boundary-layer wind speed (km/h) for wind-power ramp, bridge exposure, and low-level jet transport.',
    unit: 'km/h',
    values: spd,
    minVal: 0,
    maxVal: 100,
    contourValues: hr.mslp,
    contourStep: 4,
    contourSmoothPasses: 2,
    windU: u80,
    windV: v80,
    windLevelLabel: '80m Wind',
    colorScale: 'wind',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '25', color: '#0284c7' },
      { value: '50', color: '#10b981' },
      { value: '75', color: '#f59e0b' },
      { value: '100+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('gustAccum10m', async ({ hr, hourIdx, subMode, calc, makeResponse }) => {
  const win = parseWindowHours(subMode || 'total', 12);
  const peak = hr.gust10.slice();
  const startH = win.isTotal ? 0 : Math.max(0, hourIdx - win.hours);
  const stepH = Math.max(1, Math.round(Math.max(1, hourIdx - startH) / 4));
  const sampleHours: number[] = [];
  if (hourIdx >= 1) {
    for (let h = startH; h < hourIdx; h += stepH) sampleHours.push(h);
  } else {
    for (let h = 2; h <= Math.min(12, win.hours); h += 2) sampleHours.push(h);
  }
  const others = await Promise.all(sampleHours.map((h) => calc.getRunHour(h)));
  for (const hOther of others) {
    for (let i = 0; i < calc.nPts; i++) peak[i] = Math.max(peak[i], hOther.gust10[i]);
  }
  return makeResponse({
    title: `${win.isTotal ? 'Run Max' : win.label} Accumulated 10m Wind Gusts`,
    description: `Peak 10-meter wind gusts over ${win.label} window (km/h) highlighting damaging wind corridors.`,
    unit: 'km/h',
    values: peak,
    minVal: 20,
    maxVal: 120,
    contourValues: peak,
    contourLevels: [60, 75, 90, 110],
    contourSmoothPasses: 3,
    highlightContour: 75,
    highlightContourLabel: '75 km/h',
    colorScale: 'wind',
    legendStops: [
      { value: '20', color: '#0f172a' },
      { value: '45', color: '#0284c7' },
      { value: '70', color: '#10b981' },
      { value: '95', color: '#f59e0b' },
      { value: '120+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('lowest30Wind', ({ hr, makeResponse }) => {
  const u30 = hr.u10.map((u, i) => 0.72 * u + 0.28 * hr.u925[i]);
  const v30 = hr.v10.map((v, i) => 0.72 * v + 0.28 * hr.v925[i]);
  const spd = u30.map((u, i) => Math.round(Math.hypot(u, v30[i])));
  return makeResponse({
    title: 'Lowest 30 mb Mean Wind Speed',
    description: 'Boundary-layer mean wind speed across the lowest 30 mb above ground (km/h) with vectors.',
    unit: 'km/h',
    values: spd,
    minVal: 0,
    maxVal: 95,
    contourValues: hr.mslp,
    contourStep: 4,
    contourSmoothPasses: 2,
    windU: u30,
    windV: v30,
    windLevelLabel: '0–30 mb',
    colorScale: 'wind',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '25', color: '#0284c7' },
      { value: '45', color: '#10b981' },
      { value: '70', color: '#f59e0b' },
      { value: '95+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('dewpointDep2m', ({ hr, makeResponse }) => {
  const dep = hr.temp2m.map((t, i) => Number(Math.max(0, t - hr.dew2m[i]).toFixed(1)));
  return makeResponse({
    title: '2m Dewpoint Depression (T − Td)',
    description: 'Surface sub-cloud saturation deficit (°C; <2°C favors fog, freezing drizzle, or rapid evaporative cooling).',
    unit: '°C',
    values: dep,
    minVal: 0,
    maxVal: 14,
    contourValues: dep,
    contourLevels: [1, 2, 4, 8],
    contourSmoothPasses: 4,
    highlightContour: 2,
    highlightContourLabel: '2°C',
    colorScale: 'visibility',
    legendStops: [
      { value: '0°', color: '#ef4444' },
      { value: '2°', color: '#f97316' },
      { value: '5°', color: '#eab308' },
      { value: '9°', color: '#38bdf8' },
      { value: '14°+', color: '#0f172a' },
    ],
  });
});

registerNwpProduct('thetaEAdv2m', ({ hr, calc, makeResponse }) => {
  const thE = hr.temp2m.map((t, i) => calc.thetaEActual(t, hr.rh2m[i], 1000) - 273.15);
  const adv = calc.smoothField(calc.computeAdvection(thE, hr.u10, hr.v10, 3600), 1).map((v) => Number(v.toFixed(2)));
  return makeResponse({
    title: '2m Theta-E Advection',
    description: 'Surface horizontal advection of equivalent potential temperature (°C/hr) marking warm/moist nose surges.',
    unit: '°C/hr',
    values: adv,
    minVal: -4,
    maxVal: 4,
    contourValues: thE.map((v) => Number(v.toFixed(1))),
    contourStep: 6,
    contourSmoothPasses: 4,
    windU: hr.u10,
    windV: hr.v10,
    windLevelLabel: '10m Wind',
    colorScale: 'divergence',
    legendStops: [
      { value: '-4', color: '#2563eb' },
      { value: '-1.5', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+1.5', color: '#f59e0b' },
      { value: '+4', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('mixingRatioSfc', ({ hr, subMode, makeResponse }) => {
  const is100 = subMode === 'lowest100';
  const vals = hr.dew2m.map((td, i) => {
    const wSfc = computeMixingRatioGkg(td, hr.mslp[i]);
    if (!is100) return wSfc;
    const td850 = computeDewPointPoint(hr.t850[i], hr.rh850[i]);
    const w900 = computeMixingRatioGkg(0.5 * (td + td850), 925);
    return Number((0.6 * wSfc + 0.4 * w900).toFixed(2));
  });
  return makeResponse({
    title: is100 ? 'Lowest 100 hPa Mean Mixing Ratio' : 'Surface Water Vapor Mixing Ratio',
    description: 'Specific moisture mass available in boundary layer (g/kg) fueling heavy precipitation & lake-effect snow.',
    unit: 'g/kg',
    values: vals,
    minVal: 0.5,
    maxVal: 16,
    contourValues: vals,
    contourLevels: [3, 6, 9, 12],
    contourSmoothPasses: 4,
    colorScale: 'moisture',
    legendStops: [
      { value: '0.5', color: '#78350f' },
      { value: '3', color: '#0f172a' },
      { value: '7', color: '#0ea5e9' },
      { value: '11', color: '#10b981' },
      { value: '16+', color: '#2dd4bf' },
    ],
  });
});

registerNwpProduct('lowest30Thermo', ({ hr, subMode, makeResponse }) => {
  const isRh = subMode === 'rh';
  const vals = isRh
    ? hr.rh2m.map((r, i) => Math.round(0.7 * r + 0.3 * hr.rh850[i]))
    : hr.dew2m.map((td, i) => Number((0.72 * td + 0.28 * computeDewPointPoint(hr.t925[i], hr.rh2m[i])).toFixed(1)));
  return makeResponse({
    title: isRh ? 'Lowest 30 mb Mean Relative Humidity' : 'Lowest 30 mb Mean Dewpoint',
    description: isRh
      ? 'Boundary-layer mean RH (%) across lowest 30 mb above ground.'
      : 'Boundary-layer mean dewpoint (°C) across lowest 30 mb above ground.',
    unit: isRh ? '%' : '°C',
    values: vals,
    minVal: isRh ? 20 : -25,
    maxVal: isRh ? 100 : 20,
    contourValues: vals,
    contourStep: isRh ? 15 : 4,
    contourSmoothPasses: 4,
    highlightContour: isRh ? 80 : 0,
    highlightContourLabel: isRh ? '80%' : '0°C',
    colorScale: isRh ? 'moisture' : 'thermal',
    legendStops: isRh
      ? [
          { value: '20%', color: '#78350f' },
          { value: '50%', color: '#0ea5e9' },
          { value: '80%', color: '#10b981' },
          { value: '100%', color: '#2dd4bf' },
        ]
      : DETAILED_THERMAL_LEGEND,
  });
});

registerNwpProduct('sfcTempAdv', ({ hr, calc, makeResponse }) => {
  const tadv = calc.smoothField(calc.computeAdvection(hr.temp2m, hr.u10, hr.v10, 3600), 1).map((v) => Number(v.toFixed(2)));
  return makeResponse({
    title: 'Surface 2m Temperature Advection',
    description: 'Near-surface 10m wind thermal advection (-V₁₀·∇T₂m in °C/hr) across coastal, lake, and frontal boundaries.',
    unit: '°C/hr',
    values: tadv,
    minVal: -2.5,
    maxVal: 2.5,
    contourValues: hr.temp2m,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    windU: hr.u10,
    windV: hr.v10,
    windLevelLabel: '10m Wind',
    colorScale: 'divergence',
    legendStops: [
      { value: '-2.5', color: '#2563eb' },
      { value: '-1.0', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+1.0', color: '#f59e0b' },
      { value: '+2.5', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('mslpChange', async ({ hr, hourIdx, subMode, calc, makeResponse }) => {
  const win = parseWindowHours(subMode, 3);
  let dp: number[];
  if (hourIdx >= 1) {
    const pastHourIdx = Math.max(0, hourIdx - win.hours);
    const span = Math.max(1, hourIdx - pastHourIdx);
    const pastHr = await calc.getRunHour(pastHourIdx);
    dp = hr.mslp.map((p, i) => Number((((p - pastHr.mslp[i]) * win.hours) / span).toFixed(1)));
  } else {
    const fwdHourIdx = Math.min(12, win.hours);
    const fwdHr = await calc.getRunHour(fwdHourIdx);
    const scale = win.hours / Math.max(1, fwdHourIdx);
    dp = fwdHr.mslp.map((p, i) => Number(((p - hr.mslp[i]) * scale).toFixed(1)));
  }
  return makeResponse({
    title: `${win.label} MSLP Pressure Change (Isallobars)`,
    description: `${win.label} surface pressure falls (blue = deepening cyclone) and rises (red = cold high building).`,
    unit: 'hPa',
    values: dp,
    minVal: -14,
    maxVal: 14,
    contourValues: hr.mslp,
    contourStep: 4,
    contourSmoothPasses: 2,
    colorScale: 'divergence',
    legendStops: [
      { value: '-14', color: '#2563eb' },
      { value: '-5', color: '#38bdf8' },
      { value: '0', color: '#1e293b' },
      { value: '+5', color: '#f59e0b' },
      { value: '+14', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('mslpRunMin', async ({ hr, hourIdx, calc, makeResponse }) => {
  const minP = hr.mslp.slice();
  const sampleHours: number[] = [];
  const stepH = Math.max(1, Math.round(Math.max(1, hourIdx) / 6));
  if (hourIdx >= 1) {
    for (let h = 0; h < hourIdx; h += stepH) sampleHours.push(h);
  } else {
    for (let h = 3; h <= 12; h += 3) sampleHours.push(h);
  }
  const others = await Promise.all(sampleHours.map((h) => calc.getRunHour(h)));
  for (const hOther of others) {
    for (let i = 0; i < calc.nPts; i++) minP[i] = Math.min(minP[i], hOther.mslp[i]);
  }
  return makeResponse({
    title: 'Run Minimum MSLP (Cyclone Track)',
    description: 'Lowest mean sea-level pressure recorded through valid forecast hour tracing surface cyclone deepening corridor.',
    unit: 'hPa',
    values: minP.map((v) => Number(v.toFixed(1))),
    minVal: 970,
    maxVal: 1030,
    contourValues: minP,
    contourStep: 4,
    contourSmoothPasses: 2,
    highlightContour: 1000,
    highlightContourLabel: '1000 hPa',
    colorScale: 'divergence',
    legendStops: [
      { value: '970', color: '#2563eb' },
      { value: '990', color: '#38bdf8' },
      { value: '1005', color: '#94a3b8' },
      { value: '1018', color: '#f59e0b' },
      { value: '1030', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('cloudCover', ({ hr, subMode, makeResponse }) => {
  const mode = subMode || 'total';
  const vals = hr.temp2m.map((_, i) => {
    const totalLive = hr.cloudCover?.[i];
    const low =
      hr.cloudCoverLow?.[i] ?? Math.max(0, Math.min(100, Math.round((hr.rh850[i] - 42) * 1.8)));
    const mid =
      hr.cloudCoverMid?.[i] ?? Math.max(0, Math.min(100, Math.round((hr.rh700[i] - 38) * 1.7)));
    const high =
      hr.cloudCoverHigh?.[i] ?? Math.max(0, Math.min(100, Math.round((hr.rh500[i] - 32) * 1.6)));
    if (mode === 'low') return Math.round(low);
    if (mode === 'mid') return Math.round(mid);
    if (mode === 'high') return Math.round(high);
    if (mode === 'levels') return Math.round(0.45 * low + 0.35 * mid + 0.2 * high);
    return Math.round(totalLive !== undefined ? totalLive : Math.max(low, mid, high));
  });
  const labelMap: Record<string, string> = {
    total: 'Total Cloud Cover',
    high: 'High Cloud Cover (300–500 mb)',
    mid: 'Mid Cloud Cover (500–700 mb)',
    low: 'Low Cloud Cover (Sfc–850 mb)',
    levels: 'Multi-Level Weighted Cloud Cover',
  };
  return makeResponse({
    title: labelMap[mode] || 'Total Cloud Cover',
    description: 'Modeled fractional sky coverage (%) shaded white/slate over surface MSLP isobars.',
    unit: '%',
    values: vals,
    minVal: 0,
    maxVal: 100,
    contourValues: hr.mslp,
    contourStep: 4,
    contourSmoothPasses: 2,
    colorScale: 'cloud',
    legendStops: [
      { value: '0%', color: '#0f172a' },
      { value: '25%', color: '#64748b' },
      { value: '55%', color: '#94a3b8' },
      { value: '80%', color: '#cbd5e1' },
      { value: '100%', color: '#ffffff' },
    ],
  });
});

registerNwpProduct('pblHeight', ({ hr, calc, makeResponse }) => {
  const pbl = hr.pblHeight
    ? hr.pblHeight.map((h) => Math.round(Math.max(80, h)))
    : hr.u10.map((u, i) => {
        const w = Math.hypot(u, hr.v10[i]);
        const lapse = Math.max(2, (hr.temp2m[i] - hr.t850[i]) / Math.max(0.8, (hr.h850[i] - 150) / 1000));
        return Math.round(Math.max(150, Math.min(2400, 180 + w * 14 + Math.max(0, lapse - 4.5) * 210 + hr.cape[i] * 0.35)));
      });
  return makeResponse({
    title: 'Planetary Boundary Layer (PBL) Height',
    description: 'Mixed boundary-layer depth (m AGL) governing momentum mixing, wind gusts, and lake-effect cloud depth.',
    unit: 'm',
    values: calc.smoothField(pbl, 1).map((v) => Math.round(v)),
    minVal: 150,
    maxVal: 2200,
    contourValues: pbl,
    contourLevels: [500, 1000, 1500],
    contourSmoothPasses: 3,
    colorScale: 'fzl',
    legendStops: [
      { value: '150 m', color: '#1e40af' },
      { value: '600 m', color: '#0ea5e9' },
      { value: '1100 m', color: '#10b981' },
      { value: '1650 m', color: '#16a34a' },
      { value: '2200m+', color: '#06b6d4' },
    ],
  });
});

registerNwpProduct('bulkRichardson', ({ hr, level, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level === 'agl_1km' ? 'agl_1km' : 'agl_500m');
  const dz = ep.dzKm ? ep.dzKm * 1000 : 500;
  const brn = ep.top.t.map((tTop, i) => {
    const thBot = (hr.temp2m[i] + 273.15);
    const thTop = (tTop + 273.15) * Math.pow(1000 / ep.top.pHpa, 0.286);
    const dTh = thTop - thBot;
    const shear2 = Math.max(4, Math.pow((ep.top.u[i] - hr.u10[i]) / 3.6, 2) + Math.pow((ep.top.v[i] - hr.v10[i]) / 3.6, 2));
    return Number(Math.max(-1, Math.min(10, (9.81 / 280) * dTh * dz / shear2)).toFixed(2));
  });
  return makeResponse({
    title: `${ep.label} Bulk Richardson Number`,
    description: `Boundary-layer Ri_b stability/turbulence ratio across ${ep.label} (<0.25 = strong turbulent mixing & gust transport).`,
    unit: 'Ri_b',
    values: brn,
    minVal: -0.5,
    maxVal: 4.0,
    contourValues: brn,
    contourLevels: [0.25, 0.5, 1.0, 2.0],
    contourSmoothPasses: 4,
    highlightContour: 0.25,
    highlightContourLabel: '0.25',
    colorScale: 'divergence',
    legendStops: [
      { value: '-0.5', color: '#2563eb' },
      { value: '0.25', color: '#38bdf8' },
      { value: '1.0', color: '#94a3b8' },
      { value: '2.5', color: '#f59e0b' },
      { value: '4.0+', color: '#dc2626' },
    ],
  });
});

registerNwpProduct('sfcConvergence', ({ hr, subMode, calc, makeResponse }) => {
  const isMoist = subMode === 'moisture';
  const conv = calc.smoothField(calc.computeDivergence(hr.u10, hr.v10), 1).map((d, i) => {
    const cVal = -d * 1e5;
    if (!isMoist) return Number(cVal.toFixed(2));
    const q = computeMixingRatioGkg(hr.dew2m[i], hr.mslp[i]);
    return Number((cVal * Math.max(0.3, q / 5)).toFixed(2));
  });
  return makeResponse({
    title: isMoist ? 'Surface Moisture Convergence' : 'Surface 10m Wind Convergence',
    description: isMoist
      ? 'Boundary-layer moisture flux convergence (-∇·(qV₁₀)) focusing snowband & convective initiation corridors.'
      : 'Low-level 10m horizontal convergence (-∇·V₁₀ in 10⁻⁵ s⁻¹) along lake breezes & cold fronts.',
    unit: '10⁻⁵ s⁻¹',
    values: conv,
    minVal: -5,
    maxVal: 8,
    contourValues: hr.mslp,
    contourStep: 4,
    contourSmoothPasses: 2,
    windU: hr.u10,
    windV: hr.v10,
    windLevelLabel: '10m Wind',
    colorScale: 'moisture',
    legendStops: [
      { value: '-5', color: '#78350f' },
      { value: '0', color: '#1e293b' },
      { value: '+2', color: '#0ea5e9' },
      { value: '+5', color: '#10b981' },
      { value: '+8+', color: '#2dd4bf' },
    ],
  });
});

registerNwpProduct('sfcFgen', ({ hr, calc, makeResponse }) => {
  const fgen = calc
    .smoothField(calc.computeFrontogenesis(hr.temp2m, 1000, hr.u10, hr.v10), 1)
    .map((v) => Number(v.toFixed(2)));
  const fgenScale = buildFgenScaleConfig(fgen, calc.percentileSorted);
  return makeResponse({
    title: 'Surface Frontogenesis & Thermal Gradient',
    description: '2m/10m surface kinematic frontogenesis (K / 100km·3hr) with 2m isotherms & 10m wind barbs.',
    unit: 'K/100km·3h',
    values: fgen,
    minVal: fgenScale.minVal,
    maxVal: fgenScale.maxVal,
    contourValues: hr.temp2m,
    contourStep: 4,
    contourSmoothPasses: 4,
    highlightContour: 0,
    highlightContourLabel: '0°C',
    windU: hr.u10,
    windV: hr.v10,
    windLevelLabel: '10m Wind',
    colorScale: 'fgen',
    legendStops: fgenScale.legendStops,
  });
});

registerNwpProduct('isoWindStream', ({ hr, level, calc, makeResponse }) => {
  const p = resolvePressureNumber(level, 300);
  const lf = calc.getIsobaricSlice(hr, p);
  const spdKts = lf.u.map((u, i) => Math.round(Math.hypot(u, lf.v[i]) * 0.539957));
  return makeResponse({
    title: `${lf.label} Isotachs & Wind Barbs`,
    description: `${lf.label} wind speed isotachs (knots) overlaid with geopotential heights (dam) and wind barbs.`,
    unit: 'kt',
    values: spdKts,
    minVal: p >= 700 ? 10 : 25,
    maxVal: p >= 700 ? 85 : 155,
    contourValues: lf.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: p <= 550 ? 6 : 3,
    contourSmoothPasses: 2,
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: 'wind',
    legendStops: [
      { value: p >= 700 ? '10' : '25', color: '#0f172a' },
      { value: p >= 700 ? '30' : '60', color: '#0284c7' },
      { value: p >= 700 ? '50' : '95', color: '#10b981' },
      { value: p >= 700 ? '70' : '125', color: '#f59e0b' },
      { value: p >= 700 ? '85+' : '155+', color: '#ef4444' },
    ],
  });
});

registerNwpProduct('isoDewpoint', ({ hr, level, subMode, calc, makeResponse }) => {
  const p = resolvePressureNumber(level, 700);
  const lf = calc.getIsobaricSlice(hr, p);
  const isDep = subMode === 'dep';
  const vals = lf.t.map((t, i) => {
    const td = computeDewPointPoint(t, lf.rh[i]);
    return isDep ? Number(Math.max(0, t - td).toFixed(1)) : td;
  });
  return makeResponse({
    title: `${lf.label} ${isDep ? 'Dewpoint Depression (T − Td)' : 'Dewpoint Temperature'}`,
    description: isDep
      ? `${lf.label} sub-saturation spread (°C; <3°C indicates dendritic cloud saturation).`
      : `${lf.label} isobaric dewpoint temperature (°C) with wind barbs.`,
    unit: '°C',
    values: vals,
    minVal: isDep ? 0 : -45,
    maxVal: isDep ? 20 : 15,
    contourValues: vals,
    contourStep: isDep ? 4 : 5,
    contourSmoothPasses: 4,
    highlightContour: isDep ? 3 : 0,
    highlightContourLabel: isDep ? '3°C' : '0°C',
    windU: lf.u,
    windV: lf.v,
    windLevelLabel: lf.label,
    colorScale: isDep ? 'visibility' : 'moisture',
    legendStops: isDep
      ? [
          { value: '0°', color: '#ef4444' },
          { value: '3°', color: '#f97316' },
          { value: '8°', color: '#eab308' },
          { value: '14°', color: '#38bdf8' },
          { value: '20°+', color: '#0f172a' },
        ]
      : [
          { value: '-45°', color: '#78350f' },
          { value: '-25°', color: '#0f172a' },
          { value: '-10°', color: '#0ea5e9' },
          { value: '0°', color: '#10b981' },
          { value: '+15°', color: '#2dd4bf' },
        ],
  });
});

registerNwpProduct('layerMeanRh', ({ hr, level, subMode, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '850_500');
  const isIvt = subMode === 'ivt';
  const vals = ep.mid.rh.map((r, i) => {
    if (!isIvt) return r;
    const td = computeDewPointPoint(ep.mid.t[i], r);
    const q = computeMixingRatioGkg(td, ep.mid.pHpa) / 1000;
    const spdMs = Math.hypot(ep.mid.u[i], ep.mid.v[i]) / 3.6;
    const dpPa = Math.max(10_000, (ep.bot.pHpa - ep.top.pHpa) * 100);
    return Math.round((q * spdMs * dpPa) / 9.81);
  });
  return makeResponse({
    title: isIvt ? `${ep.label} Integrated Vapor Transport (IVT)` : `${ep.label} Layer-Mean Relative Humidity`,
    description: isIvt
      ? `Atmospheric river moisture flux across ${ep.label} (kg/m/s) with layer mean wind vectors.`
      : `Vertical slab average relative humidity across ${ep.label} (%).`,
    unit: isIvt ? 'kg/m/s' : '%',
    values: vals,
    minVal: isIvt ? 0 : 15,
    maxVal: isIvt ? 750 : 100,
    contourValues: vals,
    contourLevels: isIvt ? [250, 450, 650] : [50, 70, 80, 90],
    contourSmoothPasses: 4,
    highlightContour: isIvt ? 250 : 80,
    highlightContourLabel: isIvt ? '250' : '80%',
    windU: ep.mid.u,
    windV: ep.mid.v,
    windLevelLabel: ep.label,
    colorScale: 'moisture',
    legendStops: isIvt
      ? [
          { value: '0', color: '#0f172a' },
          { value: '200', color: '#0ea5e9' },
          { value: '450', color: '#10b981' },
          { value: '750+', color: '#2dd4bf' },
        ]
      : [
          { value: '15%', color: '#78350f' },
          { value: '45%', color: '#0ea5e9' },
          { value: '80%', color: '#10b981' },
          { value: '100%', color: '#2dd4bf' },
        ],
  });
});

registerNwpProduct('layerMeanOmega', ({ hr, level, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level && level.includes('_') ? level : '700_500');
  const omegaUb = calc.smoothField(ep.mid.omega.map((w) => w * 10), 1).map((v) => Number(v.toFixed(1)));
  return makeResponse({
    title: `${ep.label} Layer-Mean Vertical Velocity (ω)`,
    description: `Mean synoptic ascent/subsidence across ${ep.label} (μb/s; negative = upward vertical motion).`,
    unit: 'μb/s',
    values: omegaUb,
    minVal: -28,
    maxVal: 28,
    contourValues: ep.mid.h.map((m) => Number((m / 10).toFixed(1))),
    contourStep: 6,
    contourSmoothPasses: 2,
    colorScale: 'omega',
    legendStops: [
      { value: '-28', color: '#581c87' },
      { value: '-12', color: '#dc2626' },
      { value: '-4', color: '#facc15' },
      { value: '0', color: '#cbd5e1' },
      { value: '+14', color: '#3b82f6' },
      { value: '+28', color: '#1e3a8a' },
    ],
  });
});

registerNwpProduct('convectiveCin', ({ hr, subMode, makeResponse }) => {
  const isLcl = subMode === 'lcl';
  const vals = hr.temp2m.map((t2, i) => {
    const spread = Math.max(0.2, t2 - hr.dew2m[i]);
    if (isLcl) return Math.round(Math.min(3000, spread * 125));
    if (hr.cin && hr.cin[i] !== undefined) {
      return Math.round(Math.max(-350, Math.min(0, hr.cin[i])));
    }
    const cap = Math.max(0, hr.t850[i] - (t2 - 5.5)) * 18 + spread * 4;
    return Math.round(-Math.min(250, hr.cape[i] > 10 ? cap : cap * 1.4));
  });
  return makeResponse({
    title: isLcl ? 'Lifting Condensation Level (LCL) Height' : 'Convective Inhibition (CIN)',
    description: isLcl
      ? 'Cloud base height (m AGL; <800 m favors low-level tornadic / squall inflow).'
      : 'Boundary-layer cap strength (J/kg; negative values oppose parcel ascent).',
    unit: isLcl ? 'm' : 'J/kg',
    values: vals,
    minVal: isLcl ? 100 : -200,
    maxVal: isLcl ? 2500 : 0,
    contourValues: hr.cape,
    contourLevels: [100, 300, 600],
    contourSmoothPasses: 3,
    colorScale: isLcl ? 'fzl' : 'divergence',
    legendStops: isLcl
      ? [
          { value: '100m', color: '#1e40af' },
          { value: '600m', color: '#0ea5e9' },
          { value: '1200m', color: '#10b981' },
          { value: '2500m+', color: '#06b6d4' },
        ]
      : [
          { value: '-200', color: '#2563eb' },
          { value: '-100', color: '#38bdf8' },
          { value: '-25', color: '#94a3b8' },
          { value: '0', color: '#ef4444' },
        ],
  });
});

registerNwpProduct('srhHelicity', ({ hr, level, calc, makeResponse }) => {
  const ep = calc.getLayerEndpoints(hr, level && level.startsWith('agl_') ? level : 'agl_1km');
  const srh = hr.u10.map((u0, i) => {
    const du = (ep.top.u[i] - u0) / 3.6;
    const dv = (ep.top.v[i] - hr.v10[i]) / 3.6;
    const shearMag = Math.hypot(du, dv);
    const stormU = (ep.mid.u[i] / 3.6) * 0.75 + 2.5;
    const stormV = (ep.mid.v[i] / 3.6) * 0.75 - 1.5;
    const relU0 = u0 / 3.6 - stormU;
    const relV0 = hr.v10[i] / 3.6 - stormV;
    const helicity = Math.abs(relU0 * dv - relV0 * du) + shearMag * 4.5;
    return Math.round(Math.min(550, helicity * (ep.dzKm && ep.dzKm >= 2.5 ? 1.35 : ep.dzKm && ep.dzKm < 0.7 ? 0.65 : 1.0)));
  });
  return makeResponse({
    title: `${ep.label} Storm-Relative Helicity (SRH)`,
    description: `Low-level wind veering & streamwise vorticity across ${ep.label} (m²/s²) supporting mesocyclones and banded snow squalls.`,
    unit: 'm²/s²',
    values: calc.smoothField(srh, 1).map((v) => Math.round(v)),
    minVal: 0,
    maxVal: 450,
    contourValues: srh,
    contourLevels: [100, 200, 300, 400],
    contourSmoothPasses: 3,
    highlightContour: 150,
    highlightContourLabel: '150',
    windU: ep.top.u,
    windV: ep.top.v,
    windLevelLabel: ep.label,
    colorScale: 'vorticity',
    legendStops: [
      { value: '0', color: '#0f172a' },
      { value: '100', color: '#14b8a6' },
      { value: '220', color: '#facc15' },
      { value: '350', color: '#f97316' },
      { value: '450+', color: '#ec4899' },
    ],
  });
});

registerNwpProduct('supercellComposite', ({ hr, subMode, makeResponse }) => {
  const isStp = subMode === 'stp';
  const vals = hr.cape.map((c, i) => {
    const shear06 = Math.hypot(hr.u500[i] - hr.u10[i], hr.v500[i] - hr.v10[i]) / 3.6;
    const shearTerm = Math.min(1.5, shear06 / 20);
    const srh1 = Math.hypot(hr.u850[i] - hr.u10[i], hr.v850[i] - hr.v10[i]) * 3.5;
    if (isStp) {
      const lclM = Math.max(200, (hr.temp2m[i] - hr.dew2m[i]) * 125);
      const lclTerm = lclM <= 1000 ? 1 : Math.max(0, (2000 - lclM) / 1000);
      return Number(((c / 1500) * (srh1 / 150) * shearTerm * lclTerm).toFixed(2));
    }
    return Number(((c / 1000) * (srh1 / 50) * shearTerm).toFixed(2));
  });
  return makeResponse({
    title: isStp ? 'Significant Tornado Parameter (STP)' : 'Supercell Composite Parameter (SCP)',
    description: isStp
      ? 'Composite severe parameter combining SBCAPE, 0–1 km SRH, 0–6 km shear, and LCL height.'
      : 'Supercell organization composite combining MUCAPE, effective SRH, and 0–6 km bulk shear.',
    unit: 'index',
    values: vals,
    minVal: 0,
    maxVal: isStp ? 5 : 10,
    contourValues: vals,
    contourLevels: isStp ? [1, 2, 3, 4] : [1, 3, 6, 9],
    contourSmoothPasses: 3,
    highlightContour: 1,
    highlightContourLabel: '1.0',
    colorScale: 'cape',
    legendStops: isStp
      ? [
          { value: '0', color: '#0f172a' },
          { value: '1', color: '#0ea5e9' },
          { value: '2', color: '#eab308' },
          { value: '4', color: '#f97316' },
          { value: '5+', color: '#ef4444' },
        ]
      : [
          { value: '0', color: '#0f172a' },
          { value: '2', color: '#0ea5e9' },
          { value: '5', color: '#eab308' },
          { value: '8', color: '#f97316' },
          { value: '10+', color: '#ef4444' },
        ],
  });
});

registerNwpProduct('pwatMoisture', ({ hr, subMode, makeResponse }) => {
  const isIvt = subMode === 'ivt';
  const vals = hr.temp2m.map((t2, i) => {
    const qSfc = computeMixingRatioGkg(hr.dew2m[i], 1000);
    const q850 = computeMixingRatioGkg(computeDewPointPoint(hr.t850[i], hr.rh850[i]), 850);
    const q700 = computeMixingRatioGkg(computeDewPointPoint(hr.t700[i], hr.rh700[i]), 700);
    const pwatMm = Number(((0.35 * qSfc + 0.4 * q850 + 0.25 * q700) * 3.8).toFixed(1));
    if (!isIvt) return pwatMm;
    const spdMs = Math.hypot(hr.u850[i] + hr.u700[i], hr.v850[i] + hr.v700[i]) * 0.5 / 3.6;
    return Math.round(pwatMm * spdMs * 1.15);
  });
  return makeResponse({
    title: isIvt ? 'Atmospheric River IVT Moisture Transport' : 'Total Precipitable Water (PWAT)',
    description: isIvt
      ? 'Total-column Integrated Vapor Transport (kg/m/s) with 850 mb wind vectors.'
      : 'Total-column atmospheric water vapor content (mm) fueling heavy rain or high-QPF snow events.',
    unit: isIvt ? 'kg/m/s' : 'mm',
    values: vals,
    minVal: isIvt ? 0 : 4,
    maxVal: isIvt ? 800 : 48,
    contourValues: vals,
    contourLevels: isIvt ? [250, 500, 750] : [12, 20, 30, 40],
    contourSmoothPasses: 4,
    highlightContour: isIvt ? 250 : 20,
    highlightContourLabel: isIvt ? '250' : '20 mm',
    windU: hr.u850,
    windV: hr.v850,
    windLevelLabel: '850 mb',
    colorScale: 'moisture',
    legendStops: isIvt
      ? [
          { value: '0', color: '#0f172a' },
          { value: '250', color: '#0ea5e9' },
          { value: '500', color: '#10b981' },
          { value: '800+', color: '#2dd4bf' },
        ]
      : [
          { value: '4', color: '#78350f' },
          { value: '14', color: '#0ea5e9' },
          { value: '28', color: '#10b981' },
          { value: '48+', color: '#2dd4bf' },
        ],
  });
});

