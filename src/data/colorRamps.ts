import type { NwpGridResponse } from '../types';
import { NYS_MESONET_THERMAL_RAMP } from './temperatureColortable';

export type ColorRampRgb = [number, number, number];
export type ColorRampStop = { t: number; rgb: ColorRampRgb; a?: number };

export const COLOR_RAMPS: Record<NwpGridResponse['colorScale'], ColorRampStop[]> = {
  // NYS Mesonet Temperatures ramp (-51.11°C .. +48.89°C).
  thermal: NYS_MESONET_THERMAL_RAMP,
  thermalUpper: [
    { t: 0.0, rgb: [76, 29, 149], a: 205 },
    { t: 0.25, rgb: [37, 99, 235], a: 195 },
    { t: 0.5, rgb: [14, 165, 233], a: 180 },
    { t: 0.75, rgb: [245, 158, 11], a: 195 },
    { t: 1.0, rgb: [220, 38, 38], a: 215 },
  ],
  // Calibrated Frontogenesis (FGEN) ramp: background noise (<0.3-0.4) stays transparent; distinct weak/mod/strong/extreme steps
  fgen: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.06, rgb: [15, 23, 42], a: 0 },
    { t: 0.1, rgb: [13, 148, 136], a: 108 },
    { t: 0.18, rgb: [56, 189, 248], a: 155 },
    { t: 0.38, rgb: [250, 204, 21], a: 190 },
    { t: 0.6, rgb: [249, 115, 22], a: 215 },
    { t: 0.8, rgb: [239, 68, 68], a: 230 },
    { t: 1.0, rgb: [217, 70, 239], a: 242 },
  ],
  snow: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.05, rgb: [14, 165, 233], a: 150 },
    { t: 0.22, rgb: [37, 99, 235], a: 190 },
    { t: 0.48, rgb: [124, 58, 237], a: 210 },
    { t: 0.76, rgb: [219, 39, 119], a: 230 },
    { t: 1.0, rgb: [255, 179, 44], a: 242 },
  ],
  ice: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.06, rgb: [244, 114, 182], a: 165 },
    { t: 0.32, rgb: [236, 72, 153], a: 205 },
    { t: 0.68, rgb: [147, 51, 234], a: 225 },
    { t: 1.0, rgb: [239, 68, 68], a: 242 },
  ],
  divergence: [
    { t: 0.0, rgb: [37, 99, 235], a: 210 },
    { t: 0.22, rgb: [56, 189, 248], a: 175 },
    { t: 0.4, rgb: [125, 211, 252], a: 115 },
    { t: 0.48, rgb: [148, 163, 184], a: 20 },
    { t: 0.52, rgb: [148, 163, 184], a: 20 },
    { t: 0.6, rgb: [252, 211, 77], a: 120 },
    { t: 0.78, rgb: [249, 115, 22], a: 185 },
    { t: 1.0, rgb: [220, 38, 38], a: 220 },
  ],
  wind: [
    { t: 0.0, rgb: [15, 23, 42], a: 35 },
    { t: 0.22, rgb: [2, 132, 199], a: 150 },
    { t: 0.48, rgb: [16, 185, 129], a: 180 },
    { t: 0.74, rgb: [245, 158, 11], a: 200 },
    { t: 1.0, rgb: [239, 68, 68], a: 225 },
  ],
  vorticity: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.16, rgb: [20, 184, 166], a: 125 },
    { t: 0.42, rgb: [250, 204, 21], a: 175 },
    { t: 0.72, rgb: [249, 115, 22], a: 205 },
    { t: 1.0, rgb: [236, 72, 153], a: 228 },
  ],
  moisture: [
    { t: 0.0, rgb: [120, 53, 15], a: 110 },
    { t: 0.3, rgb: [15, 23, 42], a: 25 },
    { t: 0.52, rgb: [14, 165, 233], a: 165 },
    { t: 0.78, rgb: [16, 185, 129], a: 195 },
    { t: 1.0, rgb: [45, 212, 191], a: 215 },
  ],
  visibility: [
    { t: 0.0, rgb: [239, 68, 68], a: 215 },
    { t: 0.18, rgb: [249, 115, 22], a: 190 },
    { t: 0.4, rgb: [234, 179, 8], a: 150 },
    { t: 0.65, rgb: [56, 189, 248], a: 85 },
    { t: 1.0, rgb: [15, 23, 42], a: 0 },
  ],
  cape: [
    { t: 0.0, rgb: [15, 23, 42], a: 15 },
    { t: 0.32, rgb: [14, 165, 233], a: 145 },
    { t: 0.62, rgb: [234, 179, 8], a: 185 },
    { t: 0.84, rgb: [249, 115, 22], a: 205 },
    { t: 1.0, rgb: [239, 68, 68], a: 225 },
  ],
  epv: [
    { t: 0.0, rgb: [158, 27, 92], a: 220 },
    { t: 0.18, rgb: [239, 68, 68], a: 200 },
    { t: 0.28, rgb: [245, 158, 11], a: 185 },
    { t: 0.333, rgb: [241, 245, 249], a: 35 },
    { t: 0.45, rgb: [186, 230, 253], a: 80 },
    { t: 0.6, rgb: [96, 165, 250], a: 145 },
    { t: 0.8, rgb: [59, 130, 246], a: 180 },
    { t: 1.0, rgb: [29, 78, 216], a: 210 },
  ],
  omega: [
    { t: 0.0, rgb: [88, 28, 135], a: 230 },
    { t: 0.22, rgb: [220, 38, 38], a: 215 },
    { t: 0.36, rgb: [249, 115, 22], a: 195 },
    { t: 0.45, rgb: [250, 204, 21], a: 145 },
    { t: 0.5, rgb: [226, 232, 240], a: 18 },
    { t: 0.6, rgb: [147, 197, 253], a: 145 },
    { t: 0.78, rgb: [59, 130, 246], a: 185 },
    { t: 1.0, rgb: [30, 58, 138], a: 215 },
  ],
  banding: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.14, rgb: [186, 230, 253], a: 155 },
    { t: 0.34, rgb: [56, 189, 248], a: 175 },
    { t: 0.54, rgb: [74, 222, 128], a: 185 },
    { t: 0.72, rgb: [250, 204, 21], a: 200 },
    { t: 0.86, rgb: [249, 115, 22], a: 215 },
    { t: 1.0, rgb: [192, 38, 211], a: 230 },
  ],
  fzl: [
    { t: 0.0, rgb: [30, 64, 175], a: 210 },
    { t: 0.1, rgb: [37, 99, 235], a: 205 },
    { t: 0.22, rgb: [14, 165, 233], a: 200 },
    { t: 0.4, rgb: [16, 185, 129], a: 200 },
    { t: 0.75, rgb: [22, 163, 74], a: 195 },
    { t: 1.0, rgb: [6, 182, 212], a: 200 },
  ],
  cloud: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.12, rgb: [100, 116, 139], a: 38 },
    { t: 0.35, rgb: [148, 163, 184], a: 95 },
    { t: 0.65, rgb: [203, 213, 225], a: 155 },
    { t: 0.88, rgb: [241, 245, 249], a: 205 },
    { t: 1.0, rgb: [255, 255, 255], a: 230 },
  ],
  ptype: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.24, rgb: [128, 255, 128], a: 255 },
    { t: 0.48, rgb: [163, 114, 251], a: 255 },
    { t: 0.72, rgb: [254, 189, 246], a: 255 },
    { t: 0.94, rgb: [255, 255, 255], a: 255 },
    { t: 1.0, rgb: [255, 255, 255], a: 255 },
  ],
  spcCape: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.06, rgb: [15, 23, 42], a: 0 },
    { t: 0.18, rgb: [2, 132, 199], a: 145 },
    { t: 0.36, rgb: [16, 185, 129], a: 175 },
    { t: 0.56, rgb: [234, 179, 8], a: 195 },
    { t: 0.76, rgb: [249, 115, 22], a: 215 },
    { t: 0.92, rgb: [239, 68, 68], a: 228 },
    { t: 1.0, rgb: [236, 72, 153], a: 238 },
  ],
  spcHelicity: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.08, rgb: [15, 23, 42], a: 0 },
    { t: 0.24, rgb: [20, 184, 166], a: 150 },
    { t: 0.48, rgb: [250, 204, 21], a: 185 },
    { t: 0.74, rgb: [249, 115, 22], a: 210 },
    { t: 1.0, rgb: [236, 72, 153], a: 232 },
  ],
  spcComposite: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.08, rgb: [15, 23, 42], a: 0 },
    { t: 0.22, rgb: [14, 165, 233], a: 150 },
    { t: 0.45, rgb: [250, 204, 21], a: 185 },
    { t: 0.72, rgb: [249, 115, 22], a: 210 },
    { t: 1.0, rgb: [217, 70, 239], a: 235 },
  ],
  flightCat: [
    { t: 0.0, rgb: [236, 72, 153], a: 195 }, // LIFR (0)
    { t: 0.33, rgb: [239, 68, 68], a: 185 }, // IFR (1)
    { t: 0.66, rgb: [59, 130, 246], a: 155 }, // MVFR (2)
    { t: 0.9, rgb: [34, 197, 94], a: 45 }, // VFR (3)
    { t: 1.0, rgb: [34, 197, 94], a: 25 },
  ],
  sst: [
    { t: 0.0, rgb: [124, 58, 237], a: 210 }, // -2°C / Ice
    { t: 0.14, rgb: [30, 64, 175], a: 205 }, // 2°C
    { t: 0.3, rgb: [14, 165, 233], a: 195 }, // 7°C
    { t: 0.48, rgb: [20, 184, 166], a: 195 }, // 12°C
    { t: 0.68, rgb: [250, 204, 21], a: 200 }, // 18°C
    { t: 0.85, rgb: [249, 115, 22], a: 210 }, // 24°C
    { t: 1.0, rgb: [220, 38, 38], a: 220 }, // 30°C
  ],
  goesIr: [
    { t: 0.0, rgb: [15, 23, 42], a: 0 },
    { t: 0.25, rgb: [51, 65, 85], a: 40 },
    { t: 0.55, rgb: [148, 163, 184], a: 105 },
    { t: 0.82, rgb: [226, 232, 240], a: 165 },
    { t: 1.0, rgb: [248, 250, 252], a: 210 },
  ],
};

export const CATEGORICAL_COLOR_SCALES = new Set<NwpGridResponse['colorScale']>([
  'ptype',
  'flightCat',
]);

export const PTYPE_CATEGORY_COLORS: readonly ColorRampRgb[] = [
  [15, 23, 42],
  [128, 255, 128],
  [163, 114, 251],
  [254, 189, 246],
  [255, 255, 255],
];

export const PTYPE_INTENSITY_MIN_MM_H = 0.05;
export const PTYPE_INTENSITY_LUT_ROWS = PTYPE_CATEGORY_COLORS.length;

type PtypeRampStop = {
  rawDbz: number;
  rgba: [number, number, number, 255];
};

type PtypeRamp = {
  offset: number;
  stops: readonly PtypeRampStop[];
};

const ptypeStop = (rawDbz: number, red: number, green: number, blue: number): PtypeRampStop => ({
  rawDbz,
  rgba: [red, green, blue, 255],
});

const PTYPE_INTENSITY_RAMPS: ReadonlyMap<number, PtypeRamp> = new Map([
  [1, {
    offset: 0,
    stops: [
      ptypeStop(1, 128, 255, 128),
      ptypeStop(5, 104, 208, 88),
      ptypeStop(10, 77, 163, 62),
      ptypeStop(15, 57, 134, 40),
      ptypeStop(20, 41, 106, 22),
      ptypeStop(25, 0, 65, 0),
      ptypeStop(30, 255, 255, 0),
      ptypeStop(35, 255, 127, 0),
      ptypeStop(40, 255, 0, 0),
      ptypeStop(50, 79, 0, 0),
      ptypeStop(55, 108, 41, 117),
      ptypeStop(60, 255, 0, 255),
      ptypeStop(65, 255, 85, 255),
      ptypeStop(70, 255, 170, 255),
      ptypeStop(75, 255, 255, 255),
    ],
  }],
  [2, {
    offset: 305,
    stops: [
      ptypeStop(305, 163, 114, 251),
      ptypeStop(330, 147, 48, 253),
      ptypeStop(340, 59, 5, 158),
      ptypeStop(370, 200, 5, 41),
    ],
  }],
  [3, {
    offset: 205,
    stops: [
      ptypeStop(205, 254, 189, 246),
      ptypeStop(230, 254, 126, 218),
      ptypeStop(240, 255, 42, 181),
      ptypeStop(270, 255, 1, 162),
    ],
  }],
  [4, {
    offset: 105,
    stops: [
      ptypeStop(105, 255, 255, 255),
      ptypeStop(106, 247, 248, 252),
      ptypeStop(107, 238, 240, 249),
      ptypeStop(108, 230, 232, 246),
      ptypeStop(109, 222, 225, 244),
      ptypeStop(110, 213, 217, 241),
      ptypeStop(120, 128, 140, 212),
      ptypeStop(135, 0, 25, 168),
      ptypeStop(155, 0, 0, 0),
    ],
  }],
]);

function ptypeRampColor(category: number, rawDbz: number): [number, number, number, number] {
  const ramp = PTYPE_INTENSITY_RAMPS.get(category);
  if (!ramp || !Number.isFinite(rawDbz)) return [0, 0, 0, 0];

  const effectiveDbz = rawDbz - ramp.offset;
  const first = ramp.stops[0]!;
  if (effectiveDbz <= first.rawDbz - ramp.offset) return [...first.rgba];

  for (let index = 0; index < ramp.stops.length - 1; index += 1) {
    const lower = ramp.stops[index]!;
    const upper = ramp.stops[index + 1]!;
    const lowerEffectiveDbz = lower.rawDbz - ramp.offset;
    const upperEffectiveDbz = upper.rawDbz - ramp.offset;
    if (effectiveDbz <= upperEffectiveDbz) {
      const fraction =
        (effectiveDbz - lowerEffectiveDbz) / (upperEffectiveDbz - lowerEffectiveDbz);
      return [
        Math.round(lower.rgba[0] + (upper.rgba[0] - lower.rgba[0]) * fraction),
        Math.round(lower.rgba[1] + (upper.rgba[1] - lower.rgba[1]) * fraction),
        Math.round(lower.rgba[2] + (upper.rgba[2] - lower.rgba[2]) * fraction),
        255,
      ];
    }
  }

  return [...ramp.stops[ramp.stops.length - 1]!.rgba];
}

function ptypeEffectiveDbzColor(category: number, effectiveDbz: number): [number, number, number, number] {
  const ramp = PTYPE_INTENSITY_RAMPS.get(category);
  if (!ramp) return [0, 0, 0, 0];
  return ptypeRampColor(category, effectiveDbz + ramp.offset);
}

export function ptypeRateToDbz(intensityMmH: number): number | null {
  if (!Number.isFinite(intensityMmH) || intensityMmH <= 0) return null;
  // Convert liquid-equivalent rate with the Marshall-Palmer Z-R relationship.
  return 10 * Math.log10(200 * intensityMmH ** 1.6);
}

export function ptypeIntensityColor(
  category: number,
  intensityMmH: number,
): [number, number, number, number] {
  const ramp = PTYPE_INTENSITY_RAMPS.get(category);
  if (!ramp) return [0, 0, 0, 0];
  const effectiveDbz = ptypeRateToDbz(intensityMmH);
  if (effectiveDbz === null || intensityMmH < PTYPE_INTENSITY_MIN_MM_H) {
    return [0, 0, 0, 0];
  }
  return ptypeRampColor(category, effectiveDbz + ramp.offset);
}

export function buildPtypeIntensityLut(size: number): Uint8Array {
  const lut = new Uint8Array(size * PTYPE_INTENSITY_LUT_ROWS * 4);
  for (let category = 0; category < PTYPE_CATEGORY_COLORS.length; category += 1) {
    const ramp = PTYPE_INTENSITY_RAMPS.get(category);
    for (let index = 0; index < size; index += 1) {
      const normalized = index / Math.max(1, size - 1);
      const color = ramp
        ? ptypeEffectiveDbzColor(
            category,
            ramp.stops[0]!.rawDbz - ramp.offset +
              normalized *
                (ramp.stops[ramp.stops.length - 1]!.rawDbz - ramp.stops[0]!.rawDbz),
          )
        : [0, 0, 0, 0];
      lut.set(color, (category * size + index) * 4);
    }
  }
  return lut;
}

// Simplify WMO GRIB2 Code Table 4.201 types into the five map legend classes.
export function ptypeCategoryIndex(value: number): number {
  switch (Math.round(value)) {
    case 0:
      return 0;
    case 1:
    case 2:
    case 11:
      return 1;
    case 3:
    case 12:
      return 2;
    case 4:
    case 7:
    case 8:
    case 10:
    case 13:
    case 14:
      return 3;
    case 5:
    case 6:
    case 9:
      return 4;
    default:
      return 3;
  }
}

export function samplePtypeColor(
  values: ArrayLike<number>,
  rows: number,
  cols: number,
  row: number,
  col: number,
  pixelRows: number,
  pixelCols: number,
  missingValue?: number,
  intensityValues?: ArrayLike<number>,
): [number, number, number, number] {
  if (!intensityValues) return [0, 0, 0, 0];

  const row0 = Math.max(0, Math.min(rows - 1, Math.floor(row)));
  const col0 = Math.max(0, Math.min(cols - 1, Math.floor(col)));
  const row1 = Math.min(rows - 1, row0 + 1);
  const col1 = Math.min(cols - 1, col0 + 1);
  const rowFraction = row - row0;
  const colFraction = col - col0;
  const edgeWidthY = Math.min(0.49, Math.max(0.001, pixelRows * 0.5));
  const edgeWidthX = Math.min(0.49, Math.max(0.001, pixelCols * 0.5));
  const yFraction = smoothCategoricalEdge(row - row0, edgeWidthY);
  const xFraction = smoothCategoricalEdge(col - col0, edgeWidthX);
  let activeWeight = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  const missingTolerance =
    missingValue !== undefined ? Math.max(0.001, Math.abs(missingValue) * 0.000001) : 0;
  let rainRateWeight = 0;
  let rainRateTotal = 0;
  let freezingRainRateWeight = 0;
  let freezingRainRateTotal = 0;
  let sleetRateWeight = 0;
  let sleetRateTotal = 0;
  let snowRateWeight = 0;
  let snowRateTotal = 0;

  for (let sample = 0; sample < 4; sample += 1) {
    const sampleRow = sample < 2 ? row0 : row1;
    const sampleCol = sample % 2 === 0 ? col0 : col1;
    const linearXWeight = sample % 2 === 0 ? 1 - colFraction : colFraction;
    const linearYWeight = sample < 2 ? 1 - rowFraction : rowFraction;
    const linearWeight = linearXWeight * linearYWeight;
    const value = values[sampleRow * cols + sampleCol]!;
    if (
      linearWeight <= 0 ||
      !Number.isFinite(value) ||
      (missingValue !== undefined && Math.abs(value - missingValue) <= missingTolerance)
    ) {
      continue;
    }

    const category = ptypeCategoryIndex(value);
    const sampleIndex = sampleRow * cols + sampleCol;
    const intensity = intensityValues?.[sampleIndex];
    if (
      category === 0 ||
      !Number.isFinite(intensity) ||
      intensity! < PTYPE_INTENSITY_MIN_MM_H ||
      (missingValue !== undefined && Math.abs(intensity! - missingValue) <= missingTolerance)
    ) {
      continue;
    }

    switch (category) {
      case 1:
        rainRateWeight += linearWeight;
        rainRateTotal += intensity! * linearWeight;
        break;
      case 2:
        freezingRainRateWeight += linearWeight;
        freezingRainRateTotal += intensity! * linearWeight;
        break;
      case 3:
        sleetRateWeight += linearWeight;
        sleetRateTotal += intensity! * linearWeight;
        break;
      case 4:
        snowRateWeight += linearWeight;
        snowRateTotal += intensity! * linearWeight;
        break;
    }
  }

  for (let sample = 0; sample < 4; sample += 1) {
    const sampleRow = sample < 2 ? row0 : row1;
    const sampleCol = sample % 2 === 0 ? col0 : col1;
    const xWeight = sample % 2 === 0 ? 1 - xFraction : xFraction;
    const yWeight = sample < 2 ? 1 - yFraction : yFraction;
    const weight = xWeight * yWeight;
    if (weight <= 0) continue;

    const sampleIndex = sampleRow * cols + sampleCol;
    const value = values[sampleIndex]!;
    const intensity = intensityValues[sampleIndex]!;
    if (
      !Number.isFinite(value) ||
      (missingValue !== undefined && Math.abs(value - missingValue) <= missingTolerance) ||
      !Number.isFinite(intensity) ||
      intensity < PTYPE_INTENSITY_MIN_MM_H ||
      (missingValue !== undefined && Math.abs(intensity - missingValue) <= missingTolerance)
    ) {
      continue;
    }

    const category = ptypeCategoryIndex(value);
    let rateWeight = 0;
    let rateTotal = 0;
    switch (category) {
      case 1:
        rateWeight = rainRateWeight;
        rateTotal = rainRateTotal;
        break;
      case 2:
        rateWeight = freezingRainRateWeight;
        rateTotal = freezingRainRateTotal;
        break;
      case 3:
        rateWeight = sleetRateWeight;
        rateTotal = sleetRateTotal;
        break;
      case 4:
        rateWeight = snowRateWeight;
        rateTotal = snowRateTotal;
        break;
      default:
        continue;
    }
    if (rateWeight <= 0) continue;

    const color = ptypeIntensityColor(category, rateTotal / rateWeight);
    if (color[3] === 0) continue;
    activeWeight += weight;
    red += color[0] * weight;
    green += color[1] * weight;
    blue += color[2] * weight;
  }

  if (activeWeight <= 0) return [0, 0, 0, 0];
  return [
    Math.round(red / activeWeight),
    Math.round(green / activeWeight),
    Math.round(blue / activeWeight),
    Math.round(Math.min(1, activeWeight) * 255),
  ];
}

function smoothCategoricalEdge(fraction: number, halfWidth: number): number {
  const t = Math.max(0, Math.min(1, (fraction - 0.5 + halfWidth) / (2 * halfWidth)));
  return t * t * (3 - 2 * t);
}

export function buildColorRampLut(
  scale: NwpGridResponse['colorScale'],
  size = 1024,
  defaultAlpha = 180
): Uint8Array {
  const stops = COLOR_RAMPS[scale] || COLOR_RAMPS.thermal;
  const lut = new Uint8Array(size * 4);
  for (let idx = 0; idx < size; idx += 1) {
    const t = size > 1 ? idx / (size - 1) : 0;
    const last = stops[stops.length - 1]!;
    let r = last.rgb[0];
    let g = last.rgb[1];
    let b = last.rgb[2];
    let a = last.a ?? defaultAlpha;
    for (let i = 0; i < stops.length - 1; i += 1) {
      const s0 = stops[i]!;
      const s1 = stops[i + 1]!;
      if (t >= s0.t && t <= s1.t) {
        const f = (t - s0.t) / Math.max(1e-6, s1.t - s0.t);
        r = Math.round(s0.rgb[0] + (s1.rgb[0] - s0.rgb[0]) * f);
        g = Math.round(s0.rgb[1] + (s1.rgb[1] - s0.rgb[1]) * f);
        b = Math.round(s0.rgb[2] + (s1.rgb[2] - s0.rgb[2]) * f);
        const a0 = s0.a ?? defaultAlpha;
        const a1 = s1.a ?? defaultAlpha;
        a = Math.round(a0 + (a1 - a0) * f);
        break;
      }
    }
    const off = idx * 4;
    lut[off] = r;
    lut[off + 1] = g;
    lut[off + 2] = b;
    lut[off + 3] = a;
  }
  return lut;
}
