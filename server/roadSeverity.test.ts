import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateRoadWeatherScores,
  estimateClosureProbability,
  resolveRoadPrecipitationType,
  sampleRoadPolyline,
  scoreRoadWeather,
} from './roadSeverity';

test('scores hazards independently and raises only for multiple level-3 hazards', () => {
  const oneHazard = scoreRoadWeather({ temperatureC: -8, snowRateCmHr: 6 });
  assert.equal(oneHazard.intensity, 5);
  assert.equal(oneHazard.activeHazards.length, 1);
  const combined = scoreRoadWeather({
    temperatureC: -8,
    snowRateCmHr: 2.4,
    gustKmh: 96,
  });
  assert.equal(combined.intensity, 4);
  assert.equal(combined.combinationAdjustment, 1);
  assert.deepEqual(combined.activeHazards.map((hazard) => hazard.level), [3, 3]);
});

test('applies treated-road weights with half-up rounding and keeps active hazards at level 1', () => {
  const result = scoreRoadWeather({
    temperatureC: -1,
    freezingRainRateMmHr: 0.06,
    treatedRoad: true,
  });
  const hazard = result.hazards.find((item) => item.type === 'freezingRain');
  assert.equal(hazard?.level, 1);
  assert.equal(hazard?.treatedLevel, 1);
});

test('applies the calibrated threshold ceilings and hazard-specific level caps', () => {
  const cases: Array<[string, Parameters<typeof scoreRoadWeather>[0], string, number]> = [
    ['fog', { temperatureC: 5, visibilityKm: 0.83, precipitationRateMmHr: 0.5 }, 'fog', 3],
    ['snow squall', { temperatureC: -5, snowSquallParameter: 8.4 }, 'snowSquall', 4],
    ['heavy snow', { temperatureC: -5, snowRateCmHr: 6 }, 'heavySnow', 5],
    ['blowing snow', { temperatureC: -5, blizzardParameter: 8.4 }, 'blowingSnow', 4],
    ['gust fallback', { temperatureC: -5, gustKmh: 102, hasSnowOrNewSnow: true }, 'blowingSnow', 5],
    ['heavy rain', { temperatureC: 10, rainRateMmHr: 48 }, 'heavyRain', 5],
    ['freezing rain', { temperatureC: -2, freezingRainRateMmHr: 3 }, 'freezingRain', 5],
    ['ice pellets', { temperatureC: -2, icePelletRateMmHr: 3 }, 'icePellets', 4],
    ['wet snow', { temperatureC: 0, wetSnowRateMmHr: 6 }, 'wetSnow', 3],
    ['strong winds', { temperatureC: 10, gustKmh: 132 }, 'strongWinds', 5],
  ];
  cases.forEach(([label, sample, type, expected]) => {
    const result = scoreRoadWeather(sample);
    assert.equal(result.hazards.find((hazard) => hazard.type === type)?.level, expected, label);
  });
});

test('scores black ice from treatment windows and flash-freeze temperature drops', () => {
  const level1 = scoreRoadWeather({
    temperatureC: -2,
    dewPointC: -2.2,
    windKmh: 12,
  });
  assert.equal(level1.hazards.find((hazard) => hazard.type === 'blackIce')?.level, 1);
  const level2 = scoreRoadWeather({
    temperatureC: 0,
    rainWithin6h: true,
  });
  assert.equal(level2.hazards.find((hazard) => hazard.type === 'blackIce')?.level, 2);
  const level3 = scoreRoadWeather({
    temperatureC: -2,
    temperature6hAgoC: 1,
    rainWithin6h: true,
  });
  assert.equal(level3.hazards.find((hazard) => hazard.type === 'blackIce')?.level, 3);
});

test('applies visibility precipitation gate and missing-visibility fog fallback', () => {
  const gated = scoreRoadWeather({
    temperatureC: 5,
    visibilityKm: 0.5,
    precipitationRateMmHr: 0.4,
  });
  assert.equal(gated.hazards.find((hazard) => hazard.type === 'fog')?.level, 0);

  const fogPossible = scoreRoadWeather({
    temperatureC: 1,
    dewPointC: 0.8,
    windKmh: 8,
    precipitationRateMmHr: 0,
  });
  assert.equal(fogPossible.hazards.find((hazard) => hazard.type === 'fog')?.level, 1);
});

test('uses native precipitation type before accretion and temperature fallbacks', () => {
  assert.equal(
    resolveRoadPrecipitationType({
      temperatureC: 2,
      nativePrecipitationType: 1,
      freezingRainRateMmHr: 0.1,
    }),
    'rain',
  );
  assert.equal(
    resolveRoadPrecipitationType({ temperatureC: -1, freezingRainRateMmHr: 0.05 }),
    'freezingRain',
  );
  assert.equal(
    resolveRoadPrecipitationType({
      temperatureC: 1,
      icePelletRateMmHr: 0.1,
      precipitationType: 'unknown',
    }),
    'icePellets',
  );
});

test('combines the worst hazard from each road sample rather than averaging', () => {
  const fog = scoreRoadWeather({ temperatureC: 4, visibilityKm: 0.7, precipitationRateMmHr: 1 });
  const snow = scoreRoadWeather({ temperatureC: -5, snowRateCmHr: 2.4 });
  const combined = aggregateRoadWeatherScores([fog, snow]);
  assert.equal(combined?.intensity, 4);
  assert.deepEqual(combined?.activeHazards.map((hazard) => hazard.level), [3, 3]);
});

test('resamples long road segments at approximately four-kilometre intervals', () => {
  const samples = sampleRoadPolyline([
    [43, -80],
    [43, -79.8],
  ]);
  assert.ok(samples.length > 4);
  assert.deepEqual(samples[0], [43, -80]);
  assert.deepEqual(samples[samples.length - 1], [43, -79.8]);
});

test('estimates closure risk in percent and handles confirmed closures', () => {
  const coords: [number, number][] = [[43.5, -81]];
  assert.equal(estimateClosureProbability(2, 'Highway 402', coords), 9);
  assert.equal(estimateClosureProbability(2, 'Highway 401', [[43.7, -79.4]]), 5);
  assert.equal(estimateClosureProbability(2, 'Highway 402', coords, false, true), 100);
});
