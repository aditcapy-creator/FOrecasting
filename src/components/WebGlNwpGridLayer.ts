import L from 'leaflet';
import type { NwpGridResponse } from '../types';
import { NYS_MESONET_TEMP_HEX_STOPS } from '../data/temperatureColortable';
import { getScalarContourStyle } from '../data/scalarContourStyle';
import {
  PTYPE_CATEGORY_COLORS,
  PTYPE_INTENSITY_MIN_MM_H,
  PTYPE_INTENSITY_LUT_ROWS,
  buildPtypeIntensityLut,
  ptypeCategoryIndex,
} from '../data/colorRamps';
import type { NwpRasterGrid, NwpRasterStyle } from './nwpRasterDecoder';

export { decodeBinaryGribRaster } from './nwpRasterDecoder';
export type { NwpRasterGrid, NwpRasterStyle } from './nwpRasterDecoder';

type ColorStop = { value: number; color: string; alpha?: number };
type PaletteName = 'snowfall' | 'qpf' | 'temperature' | 'radar' | 'freezingRain' | 'ptype' | 'legend';

const COLOR_LUT_SIZE = 1024;

const PALETTE_STEPS: Record<Exclude<PaletteName, 'temperature' | 'ptype' | 'legend'>, ColorStop[]> = {
  snowfall: [
    { value: 0, color: '#0f172a', alpha: 0 },
    { value: 0.1, color: '#a5e8ff' },
    { value: 0.5, color: '#38bdf8' },
    { value: 1, color: '#1685ed' },
    { value: 2, color: '#3048c7' },
    { value: 4, color: '#7139ca' },
    { value: 8, color: '#bd36bc' },
    { value: 14, color: '#ef559b' },
    { value: 22, color: '#ff9d3c' },
    { value: 35, color: '#ffdf62' },
  ],
  qpf: [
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
  ],
  radar: [
    { value: 0, color: '#0f172a', alpha: 0 },
    { value: 5, color: '#9bd7ff' },
    { value: 10, color: '#1789ff' },
    { value: 15, color: '#00da62' },
    { value: 20, color: '#00a33c' },
    { value: 25, color: '#f4ed28' },
    { value: 30, color: '#ffad1f' },
    { value: 35, color: '#f15b24' },
    { value: 40, color: '#e21b2d' },
    { value: 45, color: '#d52a9b' },
    { value: 55, color: '#8416c2' },
    { value: 65, color: '#ffffff' },
  ],
  freezingRain: [
    { value: 0, color: '#0f172a', alpha: 0 },
    { value: 0.1, color: '#f7b7e9' },
    { value: 0.25, color: '#ec6ac7' },
    { value: 0.5, color: '#ce3ab5' },
    { value: 1, color: '#9b35bf' },
    { value: 2, color: '#6238c5' },
    { value: 4, color: '#b53382' },
    { value: 8, color: '#e55342' },
    { value: 16, color: '#ffc34c' },
  ],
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

const PTYPE_STEPS: ColorStop[] = PTYPE_CATEGORY_COLORS.map((rgb, value) => ({
  value,
  color: `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`,
  alpha: value === 0 ? 0 : 255,
}));

const VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_position.x * 0.5 + 0.5, 0.5 - a_position.y * 0.5);
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_grid;
uniform sampler2D u_lut;
uniform sampler2D u_intensityGrid;
uniform vec4 u_view;
uniform vec4 u_gridBounds;
uniform vec2 u_gridSize;
uniform vec2 u_rotatedPole;
uniform float u_isRotated;
uniform vec4 u_lambertParams;
uniform vec4 u_lambertGrid;
uniform vec2 u_lambertScan;
uniform float u_lambertEarthRadius;
uniform float u_isLambert;
uniform float u_minValue;
uniform float u_maxValue;
uniform float u_missingValue;
uniform float u_hasMissingValue;
uniform float u_zeroBreak;
uniform float u_categorical;
uniform float u_lutSize;
uniform float u_opacity;
uniform float u_isPtype;
uniform float u_contourStep;
uniform float u_hasIntensity;
uniform float u_ptypeRateThreshold;

float cellValue(float x, float y) {
  vec2 uv = (vec2(x, y) + 0.5) / u_gridSize;
  return texture2D(u_grid, uv).r;
}

bool validValue(float value) {
  return value == value && abs(value) < 1.0e30 &&
    (u_hasMissingValue < 0.5 ||
      abs(value - u_missingValue) > max(0.001, abs(u_missingValue) * 0.000001));
}

float ptypeCategoryForValue(float value) {
  if (!validValue(value)) return 0.0;
  float typeCode = floor(value + 0.5);
  if (typeCode == 0.0) return 0.0;
  if (typeCode == 1.0 || typeCode == 2.0 || typeCode == 11.0) return 1.0;
  if (typeCode == 3.0 || typeCode == 12.0) return 2.0;
  if (typeCode == 4.0 || typeCode == 7.0 || typeCode == 8.0 ||
      typeCode == 10.0 || typeCode == 13.0 || typeCode == 14.0) return 3.0;
  if (typeCode == 5.0 || typeCode == 6.0 || typeCode == 9.0) return 4.0;
  return 3.0;
}

float interpolatePtypeRate(float category, vec4 ptypeValues, vec4 rates, vec2 fraction) {
  float w00 = (1.0 - fraction.x) * (1.0 - fraction.y);
  float w10 = fraction.x * (1.0 - fraction.y);
  float w01 = (1.0 - fraction.x) * fraction.y;
  float w11 = fraction.x * fraction.y;
  float totalWeight = 0.0;
  float weightedRate = 0.0;
  if (ptypeCategoryForValue(ptypeValues.x) == category &&
      validValue(rates.x) && rates.x >= u_ptypeRateThreshold) {
    weightedRate += rates.x * w00;
    totalWeight += w00;
  }
  if (ptypeCategoryForValue(ptypeValues.y) == category &&
      validValue(rates.y) && rates.y >= u_ptypeRateThreshold) {
    weightedRate += rates.y * w10;
    totalWeight += w10;
  }
  if (ptypeCategoryForValue(ptypeValues.z) == category &&
      validValue(rates.z) && rates.z >= u_ptypeRateThreshold) {
    weightedRate += rates.z * w01;
    totalWeight += w01;
  }
  if (ptypeCategoryForValue(ptypeValues.w) == category &&
      validValue(rates.w) && rates.w >= u_ptypeRateThreshold) {
    weightedRate += rates.w * w11;
    totalWeight += w11;
  }
  return totalWeight > 0.0001 ? weightedRate / totalWeight : -1.0;
}

float ptypeRateForCategory(float category, float rainRate, float freezingRainRate,
                           float sleetRate, float snowRate) {
  if (category == 1.0) return rainRate;
  if (category == 2.0) return freezingRainRate;
  if (category == 3.0) return sleetRate;
  if (category == 4.0) return snowRate;
  return -1.0;
}

float lambertCone(float phi1, float phi2) {
  if (abs(phi1 - phi2) < 0.000001) return sin(phi1);
  return log(cos(phi1) / cos(phi2)) /
    log(tan(0.7853981633974483 + phi2 * 0.5) / tan(0.7853981633974483 + phi1 * 0.5));
}

vec2 projectLambert(float latitude, float longitude) {
  float phi1 = radians(u_lambertParams.x);
  float phi2 = radians(u_lambertParams.y);
  float phi = radians(latitude);
  float n = lambertCone(phi1, phi2);
  float f = cos(phi1) * pow(tan(0.7853981633974483 + phi1 * 0.5), n) / n;
  float rho = u_lambertEarthRadius * f / pow(tan(0.7853981633974483 + phi * 0.5), n);
  float phiD = radians(u_lambertParams.z);
  float rhoD = u_lambertEarthRadius * f / pow(tan(0.7853981633974483 + phiD * 0.5), n);
  float theta = n * (radians(longitude) - radians(u_lambertParams.w));
  return vec2(rho * sin(theta), rhoD - rho * cos(theta));
}

void addCategorySample(
  float value,
  float cellRate,
  float intensity,
  float weight,
  inout float totalWeight,
  inout float totalAlpha,
  inout vec3 premultipliedColor
) {
  if (weight <= 0.0 || !validValue(value)) return;
  vec4 color;
  if (u_isPtype > 0.5) {
    float category = ptypeCategoryForValue(value);
    if (u_hasIntensity < 0.5 || category <= 0.0 ||
        !validValue(cellRate) || cellRate < u_ptypeRateThreshold ||
        intensity < u_ptypeRateThreshold) return;
    float effectiveDbz = 10.0 * log(200.0 * pow(intensity, 1.6)) / log(10.0);
    float minimumDbz = category == 1.0 ? 1.0 : 0.0;
    float maximumDbz = category == 1.0 ? 75.0 : category == 4.0 ? 50.0 : 65.0;
    float intensityNorm = clamp(
      (effectiveDbz - minimumDbz) / (maximumDbz - minimumDbz),
      0.0,
      1.0
    );
    color = texture2D(
      u_lut,
      vec2(
        (intensityNorm * (u_lutSize - 1.0) + 0.5) / u_lutSize,
        (category + 0.5) / 5.0
      )
    );
  } else {
    float span = max(0.000001, u_maxValue - u_minValue);
    float lutIndex = floor(clamp((value - u_minValue) / span, 0.0, 1.0) * (u_lutSize - 1.0) + 0.5);
    color = texture2D(u_lut, vec2((lutIndex + 0.5) / u_lutSize, 0.5));
  }
  totalWeight += weight;
  totalAlpha += color.a * weight;
  premultipliedColor += color.rgb * color.a * weight;
}

void main() {
  float longitude = u_view.x + v_uv.x * (u_view.y - u_view.x);
  float mercatorY = u_view.z - v_uv.y * (u_view.z - u_view.w);
  float latitude = degrees(2.0 * atan(exp(mercatorY)) - 1.5707963267948966);
  if (u_isRotated > 0.5) {
    float latitudeRadians = radians(latitude);
    float longitudeRadians = radians(longitude);
    float southPoleLongitude = radians(u_rotatedPole.y);
    float rotationAngle = radians(90.0 + u_rotatedPole.x);
    vec3 geographic = vec3(
      cos(latitudeRadians) * cos(longitudeRadians),
      cos(latitudeRadians) * sin(longitudeRadians),
      sin(latitudeRadians)
    );
    float x = geographic.x * cos(southPoleLongitude) + geographic.y * sin(southPoleLongitude);
    float y = -geographic.x * sin(southPoleLongitude) + geographic.y * cos(southPoleLongitude);
    float rotatedX = x * cos(rotationAngle) + geographic.z * sin(rotationAngle);
    float rotatedZ = -x * sin(rotationAngle) + geographic.z * cos(rotationAngle);
    latitude = degrees(asin(clamp(rotatedZ, -1.0, 1.0)));
    longitude = degrees(atan(y, rotatedX));
  }
  vec2 point;
  if (u_isLambert > 0.5) {
    vec2 projected = projectLambert(latitude, longitude);
    vec2 first = projectLambert(u_lambertGrid.x, u_lambertGrid.y);
    float dx = u_lambertScan.x > 0.5 ? -u_lambertGrid.z : u_lambertGrid.z;
    float dy = u_lambertScan.y > 0.5 ? u_lambertGrid.w : -u_lambertGrid.w;
    point = vec2((projected.x - first.x) / dx, (projected.y - first.y) / dy);
    if (point.x < 0.0 || point.y < 0.0 ||
        point.x > u_gridSize.x - 1.0 || point.y > u_gridSize.y - 1.0) {
      gl_FragColor = vec4(0.0);
      return;
    }
  } else {
    float longitudeCenter = (u_gridBounds.x + u_gridBounds.y) * 0.5;
    longitude += 360.0 * floor((longitudeCenter - longitude + 180.0) / 360.0);
    if (longitude < u_gridBounds.x || longitude > u_gridBounds.y ||
        latitude < u_gridBounds.z || latitude > u_gridBounds.w) {
      gl_FragColor = vec4(0.0);
      return;
    }
    point = vec2(
      (longitude - u_gridBounds.x) / max(0.000001, u_gridBounds.y - u_gridBounds.x) * (u_gridSize.x - 1.0),
      (latitude - u_gridBounds.z) / max(0.000001, u_gridBounds.w - u_gridBounds.z) * (u_gridSize.y - 1.0)
    );
  }
  vec2 lower = floor(point);
  vec2 upper = min(lower + 1.0, u_gridSize - 1.0);
  if (u_categorical > 0.5) {
    vec2 interpolationFraction = point - lower;
    vec2 fraction = interpolationFraction;
#if HAS_STANDARD_DERIVATIVES
    float widthX = min(0.49, max(fwidth(point.x) * 0.5, 0.001));
    float widthY = min(0.49, max(fwidth(point.y) * 0.5, 0.001));
#else
    float widthX = 0.001;
    float widthY = 0.001;
#endif
    fraction.x = smoothstep(0.5 - widthX, 0.5 + widthX, fraction.x);
    fraction.y = smoothstep(0.5 - widthY, 0.5 + widthY, fraction.y);

    float totalWeight = 0.0;
    float totalAlpha = 0.0;
    vec3 premultipliedColor = vec3(0.0);
    vec4 ptypeValues = vec4(
      cellValue(lower.x, lower.y),
      cellValue(upper.x, lower.y),
      cellValue(lower.x, upper.y),
      cellValue(upper.x, upper.y)
    );
    vec4 rateGrid = vec4(-1.0);
    float rainRate = -1.0;
    float freezingRainRate = -1.0;
    float sleetRate = -1.0;
    float snowRate = -1.0;
    if (u_isPtype > 0.5) {
      if (u_hasIntensity < 0.5) {
        gl_FragColor = vec4(0.0);
        return;
      }
      rateGrid = vec4(
        texture2D(u_intensityGrid, (vec2(lower.x, lower.y) + 0.5) / u_gridSize).r,
        texture2D(u_intensityGrid, (vec2(upper.x, lower.y) + 0.5) / u_gridSize).r,
        texture2D(u_intensityGrid, (vec2(lower.x, upper.y) + 0.5) / u_gridSize).r,
        texture2D(u_intensityGrid, (vec2(upper.x, upper.y) + 0.5) / u_gridSize).r
      );
      rainRate = interpolatePtypeRate(1.0, ptypeValues, rateGrid, interpolationFraction);
      freezingRainRate = interpolatePtypeRate(2.0, ptypeValues, rateGrid, interpolationFraction);
      sleetRate = interpolatePtypeRate(3.0, ptypeValues, rateGrid, interpolationFraction);
      snowRate = interpolatePtypeRate(4.0, ptypeValues, rateGrid, interpolationFraction);
    }
    float ptypeValue00 = ptypeCategoryForValue(ptypeValues.x);
    float ptypeValue10 = ptypeCategoryForValue(ptypeValues.y);
    float ptypeValue01 = ptypeCategoryForValue(ptypeValues.z);
    float ptypeValue11 = ptypeCategoryForValue(ptypeValues.w);
    addCategorySample(
      ptypeValues.x, rateGrid.x,
      ptypeRateForCategory(ptypeValue00, rainRate, freezingRainRate, sleetRate, snowRate),
      (1.0 - fraction.x) * (1.0 - fraction.y),
      totalWeight, totalAlpha, premultipliedColor
    );
    addCategorySample(
      ptypeValues.y, rateGrid.y,
      ptypeRateForCategory(ptypeValue10, rainRate, freezingRainRate, sleetRate, snowRate),
      fraction.x * (1.0 - fraction.y),
      totalWeight, totalAlpha, premultipliedColor
    );
    addCategorySample(
      ptypeValues.z, rateGrid.z,
      ptypeRateForCategory(ptypeValue01, rainRate, freezingRainRate, sleetRate, snowRate),
      (1.0 - fraction.x) * fraction.y,
      totalWeight, totalAlpha, premultipliedColor
    );
    addCategorySample(
      ptypeValues.w, rateGrid.w,
      ptypeRateForCategory(ptypeValue11, rainRate, freezingRainRate, sleetRate, snowRate),
      fraction.x * fraction.y,
      totalWeight, totalAlpha, premultipliedColor
    );
    if (totalWeight <= 0.0001) {
      gl_FragColor = vec4(0.0);
      return;
    }
    vec3 categoryColor = totalAlpha > 0.0001 ? premultipliedColor / totalAlpha : vec3(0.0);
    gl_FragColor = vec4(categoryColor, totalAlpha * u_opacity);
    return;
  }

  vec2 fraction = point - lower;
  float v00 = cellValue(lower.x, lower.y);
  float v10 = cellValue(upper.x, lower.y);
  float v01 = cellValue(lower.x, upper.y);
  float v11 = cellValue(upper.x, upper.y);
  float w00 = (1.0 - fraction.x) * (1.0 - fraction.y);
  float w10 = fraction.x * (1.0 - fraction.y);
  float w01 = (1.0 - fraction.x) * fraction.y;
  float w11 = fraction.x * fraction.y;
  float totalWeight = 0.0;
  float value = 0.0;
  if (validValue(v00)) { value += v00 * w00; totalWeight += w00; }
  if (validValue(v10)) { value += v10 * w10; totalWeight += w10; }
  if (validValue(v01)) { value += v01 * w01; totalWeight += w01; }
  if (validValue(v11)) { value += v11 * w11; totalWeight += w11; }
  if (totalWeight <= 0.0001) {
    gl_FragColor = vec4(0.0);
    return;
  }
  value /= totalWeight;

  float bandValue = value;
  if (u_contourStep > 0.0) {
    float scaledValue = value / u_contourStep;
    bandValue = floor(scaledValue) * u_contourStep;
    float nearestEdge = floor(scaledValue + 0.5);
    float distanceToEdge = scaledValue - nearestEdge;
#if HAS_STANDARD_DERIVATIVES
    float edgeWidth = max(fwidth(scaledValue) * 0.65, 0.001);
#else
    float edgeWidth = 0.08;
#endif
    if (abs(distanceToEdge) < edgeWidth) {
      float edgeBlend = smoothstep(-edgeWidth, edgeWidth, distanceToEdge);
      bandValue = mix(
        (nearestEdge - 1.0) * u_contourStep,
        nearestEdge * u_contourStep,
        edgeBlend
      );
    }
  }

  float lutU;
  if (u_zeroBreak > 0.5) {
    float t;
    if (bandValue < 0.0) {
      t = clamp(1.0 + bandValue / 40.0, 0.0, 1.0) * 0.499;
    } else {
      t = 0.501 + clamp(bandValue / 40.0, 0.0, 1.0) * 0.499;
    }
    lutU = (t * (u_lutSize - 1.0) + 0.5) / u_lutSize;
  } else {
    float span = max(0.000001, u_maxValue - u_minValue);
    float t = clamp((bandValue - u_minValue) / span, 0.0, 1.0);
    lutU = (t * (u_lutSize - 1.0) + 0.5) / u_lutSize;
  }
  vec4 color = texture2D(u_lut, vec2(lutU, 0.5));
  gl_FragColor = vec4(color.rgb, color.a * u_opacity);
}
`;

function parseHexColor(value: string): [number, number, number] {
  const hex = value.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    return hex.split('').map((part) => parseInt(part + part, 16)) as [number, number, number];
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return [255, 255, 255];
}

function legendSteps(grid: NwpRasterGrid): ColorStop[] {
  const span = Math.max(0.000001, grid.maxVal - grid.minVal);
  const stops = grid.legendStops
    .map((stop) => {
      const parsed = Number.parseFloat(stop.value.replace(/,/g, ''));
      const value =
        Number.isFinite(parsed)
          ? parsed
          : typeof stop.pct === 'number'
            ? grid.minVal + (stop.pct / 100) * span
            : Number.NaN;
      return Number.isFinite(value) ? { value, color: stop.color } : null;
    })
    .filter((stop): stop is ColorStop => stop !== null)
    .sort((a, b) => a.value - b.value);
  return stops.length > 0 ? stops : [{ value: grid.minVal, color: '#38bdf8' }];
}

function getPalette(grid: NwpRasterGrid): {
  name: PaletteName;
  steps: ColorStop[];
  zeroBreak: boolean;
  categorical: boolean;
} {
  const product = grid.productId.toLowerCase();
  if (product === 'tempdew2m') {
    return {
      name: 'temperature',
      steps: TEMPERATURE_STEPS,
      zeroBreak: false,
      categorical: false,
    };
  }
  if (product === 'snow1h' || product === 'snowtotals' || product === 'kucheraslr' || product === 'snowdepth') {
    return { name: 'snowfall', steps: PALETTE_STEPS.snowfall, zeroBreak: false, categorical: false };
  }
  if (product === 'slrqpf' && /mm/i.test(grid.unit)) {
    return { name: 'qpf', steps: PALETTE_STEPS.qpf, zeroBreak: false, categorical: false };
  }
  if (product === 'iceaccum') {
    return {
      name: 'freezingRain',
      steps: PALETTE_STEPS.freezingRain,
      zeroBreak: false,
      categorical: false,
    };
  }
  if (product === 'ptypecomposite') {
    return { name: 'ptype', steps: PTYPE_STEPS, zeroBreak: false, categorical: true };
  }
  if (product.includes('radar') || /dbz/i.test(grid.unit)) {
    return { name: 'radar', steps: PALETTE_STEPS.radar, zeroBreak: false, categorical: false };
  }
  if (grid.colorScale === 'thermal') {
    return { name: 'temperature', steps: TEMPERATURE_STEPS, zeroBreak: false, categorical: false };
  }
  return { name: 'legend', steps: legendSteps(grid), zeroBreak: false, categorical: false };
}

function colorAt(value: number, steps: ColorStop[]): [number, number, number, number] {
  let selected = steps[0];
  for (const step of steps) {
    if (value < step.value) break;
    selected = step;
  }
  const [r, g, b] = parseHexColor(selected.color);
  return [r, g, b, selected.alpha ?? 255];
}

function interpolatedColorAt(value: number, steps: ColorStop[]): [number, number, number, number] {
  if (steps.length === 0) return [255, 255, 255, 255];
  if (value <= steps[0].value) {
    const [r, g, b] = parseHexColor(steps[0].color);
    return [r, g, b, steps[0].alpha ?? 255];
  }
  const last = steps[steps.length - 1];
  if (value >= last.value) {
    const [r, g, b] = parseHexColor(last.color);
    return [r, g, b, last.alpha ?? 255];
  }
  for (let i = 0; i < steps.length - 1; i++) {
    const s0 = steps[i];
    const s1 = steps[i + 1];
    if (value >= s0.value && value <= s1.value) {
      const span = Math.max(1e-6, s1.value - s0.value);
      const t = (value - s0.value) / span;
      const [r0, g0, b0] = parseHexColor(s0.color);
      const [r1, g1, b1] = parseHexColor(s1.color);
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
  const [r, g, b] = parseHexColor(last.color);
  return [r, g, b, last.alpha ?? 255];
}

function buildColorLut(grid: NwpRasterGrid, palette: ReturnType<typeof getPalette>): Uint8Array {
  const lut = new Uint8Array(COLOR_LUT_SIZE * 4);
  if (palette.zeroBreak) {
    const half = COLOR_LUT_SIZE >> 1;
    for (let index = 0; index < COLOR_LUT_SIZE; index++) {
      const value =
        index < half
          ? -40 + (index / (half - 1)) * 40
          : ((index - half) / (COLOR_LUT_SIZE - half - 1)) * 40;
      lut.set(
        interpolatedColorAt(value, index < half ? TEMPERATURE_COLD_STEPS : TEMPERATURE_WARM_STEPS),
        index * 4
      );
    }
    return lut;
  }
  const span = Math.max(0.000001, grid.maxVal - grid.minVal);
  for (let index = 0; index < COLOR_LUT_SIZE; index++) {
    const value = grid.minVal + (index / (COLOR_LUT_SIZE - 1)) * span;
    const color = palette.categorical
      ? colorAt(ptypeCategoryIndex(value), palette.steps)
      : interpolatedColorAt(value, palette.steps);
    lut.set(color, index * 4);
  }
  return lut;
}

export function nwpResponseToRaster(grid: NwpGridResponse): NwpRasterGrid {
  const contourStyle = getScalarContourStyle(grid.productId, grid.colorScale, grid.unit);
  return {
    values: grid.values instanceof Float32Array ? grid.values : Float32Array.from(grid.values),
    ...(grid.intensityValues
      ? {
          intensityValues:
            grid.intensityValues instanceof Float32Array
              ? grid.intensityValues
              : Float32Array.from(grid.intensityValues),
        }
      : {}),
    width: grid.cols,
    height: grid.rows,
    west: grid.lngs[0],
    east: grid.lngs[grid.lngs.length - 1],
    south: grid.lats[0],
    north: grid.lats[grid.lats.length - 1],
    minVal: grid.minVal,
    maxVal: grid.maxVal,
    missingValue: grid.missingValue,
    colorScale: grid.colorScale,
    productId: grid.productId,
    model: grid.model,
    title: grid.title,
    unit: grid.unit,
    legendStops: grid.legendStops,
    ...(contourStyle
      ? {
          contourStep: contourStyle.interval,
        }
      : {}),
  };
}

export class WebGlNwpGridLayer extends L.Layer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  private gridTexture: WebGLTexture | null = null;
  private colorTexture: WebGLTexture | null = null;
  private intensityTexture: WebGLTexture | null = null;
  private gridTextureWidth = 0;
  private gridTextureHeight = 0;
  private gridTextureValues: Float32Array | null = null;
  private intensityTextureWidth = 0;
  private intensityTextureHeight = 0;
  private intensityTextureValues: Float32Array | null = null;
  private colorTextureAllocated = false;
  private colorTextureHeight = 0;
  private colorTextureKey = '';
  private grid: NwpRasterGrid | null = null;
  private opacity = 0.76;
  private paneName: string;
  private rafId: number | null = null;
  private supported = false;
  private zoomAnimationEnabled = false;
  private zoomAnimationInProgress = false;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  constructor(paneName = 'nwpShadePane', opacity = 0.76) {
    super();
    this.paneName = paneName;
    this.opacity = opacity;
  }

  isSupported(): boolean {
    return this.supported;
  }

  setGrid(grid: NwpRasterGrid | null): void {
    this.grid = grid;
    if (grid && this.gl) {
      try {
        this.uploadGrid(grid);
      } catch (error) {
        console.error('Could not upload the NWP raster to WebGL:', error);
        this.supported = false;
        if (this.canvas) this.canvas.style.display = 'none';
      }
    }
    this.scheduleRender();
  }

  setOpacity(opacity: number): void {
    this.opacity = opacity;
    this.scheduleRender();
  }

  onAdd(map: L.Map): this {
    this._map = map;
    this.zoomAnimationEnabled = Boolean(map.options.zoomAnimation && L.Browser.any3d);
    const zoomClass = this.zoomAnimationEnabled ? ' leaflet-zoom-animated' : '';
    const canvas = L.DomUtil.create(
      'canvas',
      `leaflet-layer fot-nwp-webgl-canvas${zoomClass}`
    ) as HTMLCanvasElement;
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.pointerEvents = 'none';
    canvas.style.transformOrigin = '0 0';
    const pane = map.getPane(this.paneName) || map.getPanes().overlayPane;
    pane.appendChild(canvas);
    this.canvas = canvas;
    this.initWebGl(canvas);
    if (this.grid && this.gl) this.uploadGrid(this.grid);

    map.on('move', this.handleMapMove, this);
    map.on('moveend', this.handleMapMove, this);
    map.on('zoom', this.handleMapMove, this);
    map.on('zoomanim', this.handleZoomAnim, this);
    map.on('zoomend', this.handleZoomEnd, this);
    map.on('viewreset', this.handleMapMove, this);
    map.on('resize', this.handleMapMove, this);
    window.addEventListener('resize', this.handleMapMove);
    this.handleMapMove();
    return this;
  }

  onRemove(map: L.Map): this {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    map.off('move', this.handleMapMove, this);
    map.off('moveend', this.handleMapMove, this);
    map.off('zoom', this.handleMapMove, this);
    map.off('zoomanim', this.handleZoomAnim, this);
    map.off('zoomend', this.handleZoomEnd, this);
    map.off('viewreset', this.handleMapMove, this);
    map.off('resize', this.handleMapMove, this);
    window.removeEventListener('resize', this.handleMapMove);
    if (this.gl) {
      if (this.gridTexture) this.gl.deleteTexture(this.gridTexture);
      if (this.colorTexture) this.gl.deleteTexture(this.colorTexture);
      if (this.intensityTexture) this.gl.deleteTexture(this.intensityTexture);
      if (this.vertexBuffer) this.gl.deleteBuffer(this.vertexBuffer);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.canvas?.remove();
    this.canvas = null;
    this.zoomAnimationInProgress = false;
    this.zoomAnimationEnabled = false;
    this.gl = null;
    this.program = null;
    this.vertexBuffer = null;
    this.gridTexture = null;
    this.colorTexture = null;
    this.intensityTexture = null;
    this.gridTextureWidth = 0;
    this.gridTextureHeight = 0;
    this.gridTextureValues = null;
    this.intensityTextureWidth = 0;
    this.intensityTextureHeight = 0;
    this.intensityTextureValues = null;
    this.colorTextureAllocated = false;
    this.colorTextureHeight = 0;
    this.colorTextureKey = '';
    this.supported = false;
    return this;
  }

  private initWebGl(canvas: HTMLCanvasElement): void {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (!gl || !gl.getExtension('OES_texture_float')) {
      canvas.style.display = 'none';
      this.supported = false;
      return;
    }
    const vertexShader = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const hasStandardDerivatives = Boolean(gl.getExtension('OES_standard_derivatives'));
    const derivativePreamble = hasStandardDerivatives
      ? '#extension GL_OES_standard_derivatives : enable\n#define HAS_STANDARD_DERIVATIVES 1\n'
      : '#define HAS_STANDARD_DERIVATIVES 0\n';
    const fragmentShader = this.compileShader(
      gl,
      gl.FRAGMENT_SHADER,
      derivativePreamble + FRAGMENT_SHADER
    );
    if (!vertexShader || !fragmentShader) {
      canvas.style.display = 'none';
      this.supported = false;
      return;
    }
    const program = gl.createProgram();
    if (!program) {
      console.error('Could not create the NWP WebGL shader program');
      canvas.style.display = 'none';
      return;
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('Could not link the NWP WebGL shader program:', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      canvas.style.display = 'none';
      return;
    }
    this.gl = gl;
    this.program = program;
    this.vertexBuffer = gl.createBuffer();
    this.gridTexture = gl.createTexture();
    this.colorTexture = gl.createTexture();
    this.intensityTexture = gl.createTexture();
    if (!this.vertexBuffer || !this.gridTexture || !this.colorTexture || !this.intensityTexture) {
      console.error('Could not allocate NWP WebGL buffers or textures');
      this.supported = false;
      return;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.uniforms = Object.fromEntries(
      [
        'u_grid',
        'u_lut',
        'u_intensityGrid',
        'u_view',
        'u_gridBounds',
        'u_gridSize',
        'u_rotatedPole',
        'u_isRotated',
        'u_lambertParams',
        'u_lambertGrid',
        'u_lambertScan',
        'u_lambertEarthRadius',
        'u_isLambert',
        'u_minValue',
        'u_maxValue',
        'u_missingValue',
        'u_hasMissingValue',
        'u_zeroBreak',
        'u_categorical',
        'u_lutSize',
        'u_opacity',
        'u_isPtype',
        'u_contourStep',
        'u_hasIntensity',
        'u_ptypeRateThreshold',
      ].map((name) => [name, gl.getUniformLocation(program, name)])
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    this.supported = true;
  }

  private compileShader(
    gl: WebGLRenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) {
      console.error('Could not allocate an NWP WebGL shader');
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('Could not compile an NWP WebGL shader:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private uploadGrid(grid: NwpRasterGrid): void {
    const gl = this.gl;
    if (!gl || !this.gridTexture || !this.colorTexture || !this.intensityTexture) return;
    if (grid.values.length !== grid.width * grid.height) {
      throw new Error(`NWP raster has ${grid.values.length} values, expected ${grid.width * grid.height}`);
    }
    if (grid.intensityValues && grid.intensityValues.length !== grid.width * grid.height) {
      throw new Error(
        `NWP intensity raster has ${grid.intensityValues.length} values, expected ${grid.width * grid.height}`,
      );
    }
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    let texWidth = grid.width;
    let texHeight = grid.height;
    let stride = 1;
    let texValues: Float32Array = grid.values;
    if (grid.width > maxTextureSize || grid.height > maxTextureSize) {
      stride = Math.max(
        Math.ceil(grid.width / maxTextureSize),
        Math.ceil(grid.height / maxTextureSize),
      );
      texWidth = Math.ceil(grid.width / stride);
      texHeight = Math.ceil(grid.height / stride);
      const down = new Float32Array(texWidth * texHeight);
      for (let y = 0; y < texHeight; y += 1) {
        const sy = Math.min(grid.height - 1, y * stride) * grid.width;
        const dy = y * texWidth;
        for (let x = 0; x < texWidth; x += 1) {
          down[dy + x] = grid.values[sy + Math.min(grid.width - 1, x * stride)]!;
        }
      }
      texValues = down;
    }
    const hasIntensity = grid.colorScale === 'ptype' && Boolean(grid.intensityValues);
    let texIntensity = hasIntensity ? grid.intensityValues! : null;
    if (hasIntensity && (grid.width > maxTextureSize || grid.height > maxTextureSize)) {
      const down = new Float32Array(texWidth * texHeight);
      for (let y = 0; y < texHeight; y += 1) {
        const sy = Math.min(grid.height - 1, y * stride) * grid.width;
        const dy = y * texWidth;
        for (let x = 0; x < texWidth; x += 1) {
          down[dy + x] = grid.intensityValues![sy + Math.min(grid.width - 1, x * stride)]!;
        }
      }
      texIntensity = down;
    }
    const palette = getPalette(grid);
    const paletteKey = JSON.stringify([
      palette.name,
      palette.categorical,
      hasIntensity,
      palette.zeroBreak,
      grid.productId,
      grid.title,
      grid.unit,
      grid.minVal,
      grid.maxVal,
      grid.colorScale,
      grid.legendStops,
    ]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.gridTextureWidth !== texWidth || this.gridTextureHeight !== texHeight) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.LUMINANCE,
        texWidth,
        texHeight,
        0,
        gl.LUMINANCE,
        gl.FLOAT,
        texValues,
      );
      this.gridTextureWidth = texWidth;
      this.gridTextureHeight = texHeight;
      this.gridTextureValues = grid.values;
    } else if (this.gridTextureValues !== grid.values) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texWidth, texHeight, gl.LUMINANCE, gl.FLOAT, texValues);
      this.gridTextureValues = grid.values;
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.intensityTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (texIntensity) {
      if (this.intensityTextureWidth !== texWidth || this.intensityTextureHeight !== texHeight) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.LUMINANCE,
          texWidth,
          texHeight,
          0,
          gl.LUMINANCE,
          gl.FLOAT,
          texIntensity,
        );
        this.intensityTextureWidth = texWidth;
        this.intensityTextureHeight = texHeight;
        this.intensityTextureValues = grid.intensityValues!;
      } else if (this.intensityTextureValues !== grid.intensityValues) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texWidth, texHeight, gl.LUMINANCE, gl.FLOAT, texIntensity);
        this.intensityTextureValues = grid.intensityValues!;
      }
    } else if (this.intensityTextureWidth === 0) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 1, 1, 0, gl.LUMINANCE, gl.FLOAT, new Float32Array([0]));
      this.intensityTextureWidth = 1;
      this.intensityTextureHeight = 1;
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.colorTexture);
    const lutFilter = palette.categorical && !hasIntensity ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, lutFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, lutFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.colorTextureKey !== paletteKey || this.colorTextureHeight !== (hasIntensity ? PTYPE_INTENSITY_LUT_ROWS : 1)) {
      const lut = hasIntensity ? buildPtypeIntensityLut(COLOR_LUT_SIZE) : buildColorLut(grid, palette);
      const lutHeight = hasIntensity ? PTYPE_INTENSITY_LUT_ROWS : 1;
      if (this.colorTextureAllocated && this.colorTextureHeight === lutHeight) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, COLOR_LUT_SIZE, lutHeight, gl.RGBA, gl.UNSIGNED_BYTE, lut);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, COLOR_LUT_SIZE, lutHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
        this.colorTextureAllocated = true;
        this.colorTextureHeight = lutHeight;
      }
      this.colorTextureKey = paletteKey;
    }
  }

  private handleMapMove = (): void => {
    if (this.zoomAnimationInProgress) return;
    this.scheduleRender();
  };

  private handleZoomAnim = (event: L.ZoomAnimEvent): void => {
    const map = this._map;
    const canvas = this.canvas;
    if (!this.zoomAnimationEnabled || !map || !canvas) return;

    this.zoomAnimationInProgress = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    const scale = map.getZoomScale(event.zoom);
    const topLeft = map.containerPointToLayerPoint(L.point(0, 0));
    const currentCenter = map.latLngToLayerPoint(event.center);
    const targetCenter = map.containerPointToLayerPoint(map.getSize().divideBy(2));
    const offset = targetCenter.add(topLeft.subtract(currentCenter).multiplyBy(scale));
    L.DomUtil.setTransform(canvas, offset, scale);
  };

  private handleZoomEnd = (): void => {
    this.zoomAnimationInProgress = false;
    this.scheduleRender();
  };

  private scheduleRender(): void {
    if (this.zoomAnimationInProgress) return;
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  }

  private render(): void {
    const map = this._map;
    const canvas = this.canvas;
    const gl = this.gl;
    const program = this.program;
    const grid = this.grid;
    if (!map || !canvas || this.zoomAnimationInProgress) return;
    const size = map.getSize();
    try {
      const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(size.x * pixelRatio));
      const height = Math.max(1, Math.round(size.y * pixelRatio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      if (!gl || !program || !this.vertexBuffer || !this.gridTexture || !this.colorTexture || !this.intensityTexture) return;
      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!grid) return;

      const nw = map.containerPointToLatLng(L.point(0, 0));
      const se = map.containerPointToLatLng(L.point(size.x, size.y));
      const southMerc = Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, se.lat) * Math.PI) / 360));
      const northMerc = Math.log(Math.tan(Math.PI / 4 + (Math.min(85, nw.lat) * Math.PI) / 360));
      const palette = getPalette(grid);
      const texWidth = this.gridTextureWidth || grid.width;
      const texHeight = this.gridTextureHeight || grid.height;
      const strideX = grid.width / Math.max(1, texWidth);
      const strideY = grid.height / Math.max(1, texHeight);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      const position = gl.getAttribLocation(program, 'a_position');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.gridTexture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.colorTexture);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.intensityTexture);
      gl.uniform1i(this.uniforms.u_grid, 0);
      gl.uniform1i(this.uniforms.u_lut, 1);
      gl.uniform1i(this.uniforms.u_intensityGrid, 2);
      gl.uniform4f(this.uniforms.u_view, nw.lng, se.lng, northMerc, southMerc);
      gl.uniform4f(this.uniforms.u_gridBounds, grid.west, grid.east, grid.south, grid.north);
      gl.uniform2f(this.uniforms.u_gridSize, texWidth, texHeight);
      gl.uniform2f(this.uniforms.u_rotatedPole, grid.rotatedPole?.latitude ?? 0, grid.rotatedPole?.longitude ?? 0);
      gl.uniform1f(this.uniforms.u_isRotated, grid.rotatedPole ? 1 : 0);
      gl.uniform4f(
        this.uniforms.u_lambertParams,
        grid.lambert?.latin1 ?? 0,
        grid.lambert?.latin2 ?? 0,
        grid.lambert?.laD ?? 0,
        grid.lambert?.loV ?? 0
      );
      gl.uniform4f(
        this.uniforms.u_lambertGrid,
        grid.lambert?.latitudeOfFirstGridPoint ?? 0,
        grid.lambert?.longitudeOfFirstGridPoint ?? 0,
        (grid.lambert?.dxM ?? 1) * strideX,
        (grid.lambert?.dyM ?? 1) * strideY
      );
      gl.uniform2f(
        this.uniforms.u_lambertScan,
        grid.lambert?.iScansNegatively ? 1 : 0,
        grid.lambert?.jScansPositively ? 1 : 0
      );
      gl.uniform1f(this.uniforms.u_lambertEarthRadius, grid.lambert?.earthRadiusM ?? 6371229);
      gl.uniform1f(this.uniforms.u_isLambert, grid.lambert ? 1 : 0);
      gl.uniform1f(this.uniforms.u_minValue, grid.minVal);
      gl.uniform1f(this.uniforms.u_maxValue, grid.maxVal);
      gl.uniform1f(this.uniforms.u_missingValue, grid.missingValue ?? 0);
      gl.uniform1f(this.uniforms.u_hasMissingValue, grid.missingValue === undefined ? 0 : 1);
      gl.uniform1f(this.uniforms.u_zeroBreak, palette.zeroBreak ? 1 : 0);
      gl.uniform1f(this.uniforms.u_categorical, palette.categorical ? 1 : 0);
      gl.uniform1f(this.uniforms.u_lutSize, COLOR_LUT_SIZE);
      gl.uniform1f(this.uniforms.u_opacity, this.opacity);
      gl.uniform1f(this.uniforms.u_isPtype, grid.colorScale === 'ptype' ? 1 : 0);
      gl.uniform1f(this.uniforms.u_contourStep, grid.contourStep ?? 0);
      gl.uniform1f(this.uniforms.u_hasIntensity, grid.colorScale === 'ptype' && grid.intensityValues ? 1 : 0);
      gl.uniform1f(this.uniforms.u_ptypeRateThreshold, PTYPE_INTENSITY_MIN_MM_H);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } finally {
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint(L.point(0, 0)));
    }
  }
}
