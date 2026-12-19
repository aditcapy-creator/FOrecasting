import type { RoadIntensityLevel } from '../src/types';

export type RoadHazardType =
  | 'fog'
  | 'snowSquall'
  | 'heavySnow'
  | 'blowingSnow'
  | 'heavyRain'
  | 'freezingRain'
  | 'icePellets'
  | 'wetSnow'
  | 'blackIce'
  | 'strongWinds';

export type RoadPrecipitationType =
  | 'none'
  | 'rain'
  | 'freezingRain'
  | 'icePellets'
  | 'snow'
  | 'wetSnow'
  | 'drizzle'
  | 'unknown';

export interface RoadWeatherSample {
  temperatureC: number;
  dewPointC?: number;
  windKmh?: number;
  gustKmh?: number;
  visibilityKm?: number;
  precipitationRateMmHr?: number;
  rainRateMmHr?: number;
  freezingRainRateMmHr?: number;
  icePelletRateMmHr?: number;
  snowRateCmHr?: number;
  wetSnowRateMmHr?: number;
  snowSquallParameter?: number;
  blizzardParameter?: number;
  nativePrecipitationType?: number;
  precipitationType?: RoadPrecipitationType;
  temperature6hAgoC?: number;
  rainWithin6h?: boolean;
  wetSnowWithin6h?: boolean;
  treatedRoad?: boolean;
  hasSnowOrNewSnow?: boolean;
}

export interface RoadHazardScore {
  type: RoadHazardType;
  level: RoadIntensityLevel;
  value: number | null;
  unit: string;
  treatedLevel?: RoadIntensityLevel;
}

export interface RoadSeverityResult {
  intensity: RoadIntensityLevel;
  hazards: RoadHazardScore[];
  activeHazards: RoadHazardScore[];
  combinationAdjustment: 0 | 1;
  precipitationType: RoadPrecipitationType;
  temperatureC: number;
}

const TREATED_WEIGHTS: Partial<Record<RoadHazardType, number>> = {
  freezingRain: 0.425,
  icePellets: 0.75,
  blackIce: 0.5625,
  heavyRain: 0.5,
  strongWinds: 0.5,
};

function isFiniteNumber(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function thresholdLevel(value: number | undefined, thresholds: readonly number[]): RoadIntensityLevel {
  if (!isFiniteNumber(value)) return 0;
  let level: RoadIntensityLevel = 0;
  thresholds.forEach((threshold, index) => {
    if (value >= threshold) level = (index + 1) as RoadIntensityLevel;
  });
  return level;
}

function visibilityLevel(sample: RoadWeatherSample): RoadIntensityLevel {
  if (isFiniteNumber(sample.visibilityKm)) {
    const isLowVisibilityPrecip = (sample.precipitationRateMmHr ?? 0) >= 0.5;
    const inferredFog =
      isFiniteNumber(sample.dewPointC) &&
      sample.temperatureC - sample.dewPointC <= 0.5 &&
      (sample.windKmh ?? Infinity) <= 12;
    if (!isLowVisibilityPrecip && !inferredFog) return 0;
    if (sample.visibilityKm <= 0.17) return 5;
    if (sample.visibilityKm <= 0.42) return 4;
    if (sample.visibilityKm <= 0.83) return 3;
    if (sample.visibilityKm <= 1.67) return 2;
    return 0;
  }
  const dry = (sample.precipitationRateMmHr ?? 0) < 0.1;
  const spread = isFiniteNumber(sample.dewPointC)
    ? sample.temperatureC - sample.dewPointC
    : Infinity;
  return dry && spread <= 0.5 && (sample.windKmh ?? Infinity) <= 10 ? 1 : 0;
}

export function resolveRoadPrecipitationType(sample: RoadWeatherSample): RoadPrecipitationType {
  if (isFiniteNumber(sample.nativePrecipitationType)) {
    switch (Math.round(sample.nativePrecipitationType)) {
      case 0:
        return 'none';
      case 1:
      case 2:
      case 11:
        return 'rain';
      case 3:
      case 12:
        return 'freezingRain';
      case 4:
      case 7:
      case 8:
      case 10:
      case 13:
      case 14:
        return 'icePellets';
      case 5:
      case 6:
      case 9:
        return 'snow';
      default:
        break;
    }
  }
  if ((sample.freezingRainRateMmHr ?? 0) >= 0.05) return 'freezingRain';
  if (
    sample.temperatureC > 0.5 &&
    (sample.icePelletRateMmHr ?? 0) > 0 &&
    sample.precipitationType === 'unknown'
  ) {
    return 'icePellets';
  }
  if (sample.precipitationType && sample.precipitationType !== 'unknown') {
    return sample.precipitationType;
  }
  if ((sample.icePelletRateMmHr ?? 0) > 0) return 'icePellets';
  if ((sample.snowRateCmHr ?? 0) > 0) return 'snow';
  if ((sample.rainRateMmHr ?? 0) > 0) return 'rain';
  if ((sample.precipitationRateMmHr ?? 0) > 0) return 'unknown';
  return 'none';
}

function treatedLevel(type: RoadHazardType, level: RoadIntensityLevel, treated: boolean): RoadIntensityLevel {
  const weight = treated && TREATED_WEIGHTS[type] ? TREATED_WEIGHTS[type]! : 1;
  if (level === 0) return 0;
  return Math.max(1, Math.floor(level * weight + 0.5)) as RoadIntensityLevel;
}

function scoreHazard(
  type: RoadHazardType,
  level: RoadIntensityLevel,
  value: number | undefined,
  unit: string,
  treated: boolean,
): RoadHazardScore {
  const weighted = treatedLevel(type, level, treated);
  return {
    type,
    level: weighted,
    value: isFiniteNumber(value) ? value : null,
    unit,
    ...(weighted !== level ? { treatedLevel: weighted } : {}),
  };
}

export function scoreRoadWeather(sample: RoadWeatherSample): RoadSeverityResult {
  const precipType = resolveRoadPrecipitationType(sample);
  const precipRate = sample.precipitationRateMmHr ?? 0;
  const rainRate = sample.rainRateMmHr ?? (precipType === 'rain' ? precipRate : 0);
  const snowRate = sample.snowRateCmHr ?? (precipType === 'snow' ? precipRate / 10 : 0);
  const freezingRainRate = sample.freezingRainRateMmHr ?? (precipType === 'freezingRain' ? precipRate : 0);
  const icePelletRate = sample.icePelletRateMmHr ?? (precipType === 'icePellets' ? precipRate : 0);
  const wetSnowRate = sample.wetSnowRateMmHr ?? (precipType === 'wetSnow' ? precipRate : 0);
  const wind = sample.windKmh ?? 0;
  const gust = sample.gustKmh ?? wind * 1.4;
  const treated = sample.treatedRoad === true;

  const hazards: RoadHazardScore[] = [
    scoreHazard('fog', visibilityLevel(sample), sample.visibilityKm, 'km', false),
    scoreHazard(
      'snowSquall',
      thresholdLevel(sample.snowSquallParameter, [2.4, 3.6, 6, 8.4]),
      sample.snowSquallParameter,
      'ON/NL',
      false,
    ),
    scoreHazard('heavySnow', thresholdLevel(snowRate, [0.6, 1.2, 2.4, 3.6, 6]), snowRate, 'cm/h', false),
    scoreHazard(
      'blowingSnow',
      Math.max(
        thresholdLevel(sample.blizzardParameter, [3.6, 4.8, 6.6, 8.4]),
        sample.temperatureC <= -1 && sample.hasSnowOrNewSnow
          ? thresholdLevel(gust, [42, 54, 66, 84, 102])
          : 0,
      ) as RoadIntensityLevel,
      sample.blizzardParameter ?? (sample.temperatureC <= -1 && sample.hasSnowOrNewSnow ? gust : undefined),
      sample.blizzardParameter !== undefined ? 'Blizzard Param' : 'gust km/h',
      false,
    ),
    scoreHazard('heavyRain', thresholdLevel(rainRate, [3, 9, 18, 30, 48]), rainRate, 'mm/h', treated),
    scoreHazard(
      'freezingRain',
      freezingRainRate > 0
        ? thresholdLevel(freezingRainRate, [0.000001, 0.06, 0.36, 1.2, 3])
        : 0,
      freezingRainRate,
      'mm/h',
      treated,
    ),
    scoreHazard(
      'icePellets',
      Math.min(4, icePelletRate > 0 ? thresholdLevel(icePelletRate, [0.000001, 0.36, 1.2, 3]) : 0) as RoadIntensityLevel,
      icePelletRate,
      'mm/h',
      treated,
    ),
    scoreHazard('wetSnow', thresholdLevel(wetSnowRate, [0.6, 2.4, 6]), wetSnowRate, 'mm/h', false),
    scoreHazard(
      'blackIce',
      Math.max(
        sample.temperatureC >= -6 &&
          sample.temperatureC <= 0.5 &&
          isFiniteNumber(sample.dewPointC) &&
          isFiniteNumber(sample.windKmh) &&
          Math.abs(sample.temperatureC - sample.dewPointC) <= 0.5 &&
          sample.windKmh <= 12
          ? 1
          : 0,
        sample.temperatureC <= 0 && (sample.rainWithin6h || sample.wetSnowWithin6h) ? 2 : 0,
        isFiniteNumber(sample.temperature6hAgoC) &&
          sample.temperature6hAgoC > 0.5 &&
          sample.temperatureC <= -2 &&
          sample.rainWithin6h
          ? 3
          : 0,
      ) as RoadIntensityLevel,
      sample.temperatureC,
      '°C',
      treated,
    ),
    scoreHazard('strongWinds', thresholdLevel(gust, [72, 84, 96, 114, 132]), gust, 'km/h', treated),
  ];

  const activeHazards = hazards.filter((hazard) => hazard.level > 0);
  const highest = activeHazards.reduce((max, hazard) => Math.max(max, hazard.level), 0);
  const severeHazardCount = activeHazards.filter((hazard) => hazard.level >= 3).length;
  const combinationAdjustment = severeHazardCount >= 2 ? 1 : 0;
  const intensity = Math.min(5, highest + combinationAdjustment) as RoadIntensityLevel;

  return {
    intensity,
    hazards,
    activeHazards,
    combinationAdjustment,
    precipitationType: precipType,
    temperatureC: sample.temperatureC,
  };
}

export function aggregateRoadWeatherScores(
  results: readonly RoadSeverityResult[],
): RoadSeverityResult | null {
  if (results.length === 0) return null;
  const hazards: RoadHazardScore[] = results[0]!.hazards.map((initial) => {
    const worst = results.reduce((selected, result) => {
      const current = result.hazards.find((hazard) => hazard.type === initial.type);
      if (!current || current.level < selected.level) return selected;
      if (current.level > selected.level) return current;
      if (current.value === null || selected.value === null) return selected;
      const lowerIsWorse = current.type === 'fog' || current.type === 'blackIce';
      return (lowerIsWorse ? current.value < selected.value : current.value > selected.value)
        ? current
        : selected;
    }, initial);
    return worst;
  });
  const activeHazards = hazards.filter((hazard) => hazard.level > 0);
  const highest = activeHazards.reduce((max, hazard) => Math.max(max, hazard.level), 0);
  const severeHazardCount = activeHazards.filter((hazard) => hazard.level >= 3).length;
  const combinationAdjustment = severeHazardCount >= 2 ? 1 : 0;
  const intensity = Math.min(5, highest + combinationAdjustment) as RoadIntensityLevel;
  const worstSample = results.reduce(
    (selected, result) => (result.intensity > selected.intensity ? result : selected),
    results[0]!,
  );
  return {
    intensity,
    hazards,
    activeHazards,
    combinationAdjustment,
    precipitationType: worstSample.precipitationType,
    temperatureC: worstSample.temperatureC,
  };
}

export function estimateClosureProbability(
  severity: RoadIntensityLevel,
  corridor: string,
  coordinates: readonly [number, number][],
  activeIncident = false,
  fullClosure = false,
): number {
  if (fullClosure) return 100;
  const baseByLevel = [0, 2, 7, 20, 45, 70] as const;
  let probability: number = baseByLevel[severity]!;
  if (activeIncident) probability = Math.max(probability, 25);

  const route = corridor.toLowerCase().replace(/[^a-z0-9]/g, '');
  let oddsMultiplier = 1;
  if (route.includes('402')) oddsMultiplier *= 1.3;
  if (route.includes('21')) oddsMultiplier *= 1.2;
  const northOfBarrie = coordinates.some(
    ([lat, lng]) => lat >= 44.35 && lng >= -80.2 && lng <= -78.9,
  );
  if ((route.includes('26') || route.includes('400')) && northOfBarrie) oddsMultiplier *= 1.2;
  const tilburyToLondon = coordinates.some(
    ([lat, lng]) => lat >= 42.8 && lat <= 43.4 && lng >= -82.6 && lng <= -81,
  );
  if (route.includes('401') && tilburyToLondon) oddsMultiplier *= 1.25;
  const inDundalkHighlands = coordinates.some(
    ([lat, lng]) => lat >= 44.05 && lat <= 44.25 && lng >= -80.55 && lng <= -80.15,
  );
  if (inDundalkHighlands) oddsMultiplier *= 1.2;
  const inGta = coordinates.some(
    ([lat, lng]) => lat >= 43.45 && lat <= 44.1 && lng >= -79.9 && lng <= -78.8,
  );
  const inHamilton = coordinates.some(
    ([lat, lng]) => lat >= 43.1 && lat <= 43.4 && lng >= -80.1 && lng <= -79.6,
  );
  const inOttawa = coordinates.some(
    ([lat, lng]) => lat >= 45.1 && lat <= 45.5 && lng >= -76.2 && lng <= -75.4,
  );
  if (
    inGta ||
    inHamilton ||
    inOttawa ||
    /gta|toronto|mississauga|brampton|hamilton|ottawa/.test(corridor.toLowerCase())
  ) {
    oddsMultiplier *= 0.7;
  }

  const odds = probability >= 100 ? Infinity : probability / Math.max(1, 100 - probability);
  return Math.round((100 * (odds * oddsMultiplier)) / (1 + odds * oddsMultiplier));
}

function distanceKm(a: readonly [number, number], b: readonly [number, number]): number {
  const radians = Math.PI / 180;
  const lat1 = a[0] * radians;
  const lat2 = b[0] * radians;
  const dLat = (b[0] - a[0]) * radians;
  const dLng = (b[1] - a[1]) * radians;
  const haversine =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function distanceBetweenCoordinatesKm(
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  return distanceKm(a, b);
}

export function sampleRoadPolyline(
  coordinates: readonly [number, number][],
  spacingKm = 4,
): [number, number][] {
  if (coordinates.length < 2) return coordinates.map(([lat, lng]) => [lat, lng]);
  const samples: [number, number][] = [[coordinates[0]![0], coordinates[0]![1]]];
  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1]!;
    const end = coordinates[index]!;
    const distance = distanceKm(start, end);
    const intervals = Math.max(1, Math.ceil(distance / Math.max(0.1, spacingKm)));
    for (let step = 1; step <= intervals; step += 1) {
      const ratio = step / intervals;
      samples.push([
        start[0] + (end[0] - start[0]) * ratio,
        start[1] + (end[1] - start[1]) * ratio,
      ]);
    }
  }
  return samples;
}
