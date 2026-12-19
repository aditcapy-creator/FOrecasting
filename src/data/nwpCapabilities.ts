import type { NwpModelId } from '../types';

export interface ForecastHourCapability {
  minHour: number;
  maxHour: number;
  stepHours: number;
}

export interface GribFieldDefinition {
  variable: string;
  level: string;
  forecast?: string;
  stream?: 'hrdps' | 'weong';
}

export interface ModelCapability {
  forecast: ForecastHourCapability;
  products: readonly string[];
  fields: Readonly<Record<string, readonly GribFieldDefinition[]>>;
}

export type ParameterAvailabilityStatus = 'live_raw' | 'derived' | 'weong_only' | 'unavailable';

export function getNwpParameterAvailability(model: NwpModelId, productId: string): ParameterAvailabilityStatus {
  const capability = MODEL_CAPABILITIES[model];
  if (!capability?.products.includes(productId)) return 'unavailable';

  const fields = capability.fields[productId];
  if (fields?.length) {
    const streams = new Set(fields.map((field) => field.stream || 'default'));
    if (streams.size === 1 && streams.has('weong')) return 'weong_only';
  }

  if (model === 'hrdps' || model === 'gfs' || model === 'hrrr' || model === 'gdps' || model === 'ecmwf' || model === 'rrfs') {
    return fields?.length ? 'live_raw' : 'derived';
  }
  return 'derived';
}

const SURFACE_THERMAL_FIELDS = [
  { variable: 'TMP', level: '2 m above ground' },
  { variable: 'DPT', level: '2 m above ground' },
] as const;
const SURFACE_WIND_FIELDS = [
  { variable: 'UGRD', level: '10 m above ground' },
  { variable: 'VGRD', level: '10 m above ground' },
] as const;
const PRESSURE_WIND_FIELDS = [
  { variable: 'UGRD', level: '850 mb' },
  { variable: 'VGRD', level: '850 mb' },
] as const;
const SLR_FIELDS = [
  { variable: 'TMP', level: '2 m above ground' },
  ...SURFACE_WIND_FIELDS,
  { variable: 'TMP', level: '925 mb' },
  { variable: 'TMP', level: '850 mb' },
  { variable: 'TMP', level: '700 mb' },
] as const;

const OPEN_METEO_PRODUCTS = [
  'tempDew2m',
  'apparentTemp2m',
  'dewpointDep2m',
  'wetBulb2m',
  'windSynoptic',
  'mslpWind',
  'slrQpf',
  'snowDepth',
] as const;

const NOAA_FIELDS: Readonly<Record<string, readonly GribFieldDefinition[]>> = {
  tempDew2m: SURFACE_THERMAL_FIELDS,
  apparentTemp2m: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  dewpointDep2m: SURFACE_THERMAL_FIELDS,
  wetBulb2m: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
  ],
  windSynoptic: [...PRESSURE_WIND_FIELDS, { variable: 'HGT', level: '850 mb' }],
  mslpWind: [
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  slrQpf: [{ variable: 'APCP', level: 'surface' }],
  snowDepth: [{ variable: 'SNOD', level: 'surface' }],
  cloudCover: [{ variable: 'TCDC', level: 'entire atmosphere (considered as a single layer)' }],
  rhMulti: [
    { variable: 'RH', level: '850 mb' },
    { variable: 'TMP', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
  upperAirAnalysis: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
};

const HRDPS_FIELDS: Readonly<Record<string, readonly GribFieldDefinition[]>> = {
  tempDew2m: SURFACE_THERMAL_FIELDS,
  apparentTemp2m: [
    { variable: 'WCHIL', level: 'surface' },
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  tempChange2m: [{ variable: 'TMP', level: '2 m above ground' }],
  tempMax2m: [{ variable: 'TMP', level: '2 m above ground' }],
  tempMin2m: [{ variable: 'TMP', level: '2 m above ground' }],
  lowest30Temp: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'TMP', level: '970 mb' },
  ],
  lowest30Wind: [
    ...SURFACE_WIND_FIELDS,
    { variable: 'UGRD', level: '970 mb' },
    { variable: 'VGRD', level: '970 mb' },
    { variable: 'PRMSL', level: 'surface' },
  ],
  lowest30Thermo: [
    { variable: 'DPT', level: '2 m above ground' },
    { variable: 'TMP', level: '970 mb' },
    { variable: 'DEPR', level: '970 mb' },
  ],
  dewpointDep2m: [{ variable: 'DEPR', level: '2 m above ground' }],
  wetBulb2m: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
  ],
  wbgt2m: [{ variable: 'WetBulbGlobeTemp', level: 'surface' }],
  thetaEMulti: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  thetaEAdv2m: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  sfcTempAdv: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  mixingRatioSfc: [{ variable: 'SPFH', level: '2 m above ground' }],
  sfcConvergence: [...SURFACE_WIND_FIELDS],
  sfcFgen: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  spcSurfaceStream: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'DPT', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  spcMoistureConv: [
    { variable: 'SPFH', level: '2 m above ground' },
    { variable: 'DPT', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  spcFlightCat: [
    { variable: 'VISIFG', level: 'surface', stream: 'weong' },
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'DPT', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  bulkRichardson: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'TMP', level: '925 mb' },
    { variable: 'HGT', level: 'surface' },
    { variable: 'HGT', level: '925 mb' },
    ...SURFACE_WIND_FIELDS,
    { variable: 'UGRD', level: '925 mb' },
    { variable: 'VGRD', level: '925 mb' },
  ],
  windSynoptic: [...PRESSURE_WIND_FIELDS, { variable: 'HGT', level: '850 mb' }],
  wind80m: [
    { variable: 'UGRD', level: '80 m above ground' },
    { variable: 'VGRD', level: '80 m above ground' },
  ],
  gustAccum10m: [{ variable: 'GUST-Max', level: '10 m above ground' }],
  mslpWind: [
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  mslpChange: [{ variable: 'PRMSL', level: 'surface' }],
  mslpRunMin: [{ variable: 'PRMSL', level: 'surface' }],
  slrQpf: [{ variable: 'APCP', level: 'surface' }],
  convectivePrecip: [{ variable: 'ACPCP', level: 'surface' }],
  rainAccum: [{ variable: 'WEARN', level: 'surface' }],
  iceAccum: [
    { variable: 'WEAFR', level: 'surface' },
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  icePelletsAccum: [{ variable: 'WEAPE', level: 'surface' }],
  snowSweAccum: [{ variable: 'WEASN', level: 'surface' }],
  snowDensity: [
    { variable: 'SDEN', level: 'surface' },
    { variable: 'SDWE', level: 'surface' },
  ],
  snow1h: [
    { variable: 'WEASN', level: 'surface' },
    { variable: 'PRMSL', level: 'surface' },
  ],
  snowTotals: [{ variable: 'WEASN', level: 'surface' }],
  kucheraSlr: [
    { variable: 'WEASN', level: 'surface' },
    ...SLR_FIELDS,
  ],
  snowDepth: [{ variable: 'SNOD', level: 'surface' }],
  ptypeComposite: [
    { variable: 'PTYPE', level: 'surface' },
    { variable: 'WEARN', level: 'surface' },
    { variable: 'WEAFR', level: 'surface' },
    { variable: 'WEAPE', level: 'surface' },
    { variable: 'WEASN', level: 'surface' },
    { variable: 'PRMSL', level: 'surface' },
    { variable: 'TMP', level: '2 m above ground' },
  ],
  sleetZone: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'TMP', level: '925 mb' },
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
  ],
  sfcZeroIsotherm: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'PRMSL', level: 'surface' },
  ],
  warmNoseFzl: [
    { variable: 'HGTSNLVL', level: 'surface', stream: 'weong' },
    { variable: 'TMP', level: '925 mb' },
    { variable: 'TMP', level: '850 mb' },
  ],
  warmNoseEnergy: [
    { variable: 'TMP', level: '925 mb' },
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
    { variable: 'TMP', level: '2 m above ground' },
  ],
  visBlowingSnow: [
    { variable: 'VISIFG', level: 'surface', stream: 'weong' },
    { variable: 'GUST', level: '10 m above ground' },
  ],
  blsnProb: [
    { variable: 'PROBBLSN', level: 'surface', stream: 'weong' },
    { variable: 'BLSN', level: 'surface', stream: 'weong' },
  ],
  snowSquallProb: [
    { variable: 'PROBSNSQ', level: 'surface', stream: 'weong' },
    ...SURFACE_WIND_FIELDS,
  ],
  snowSquallFgen: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'TMP', level: '850 mb' },
    { variable: 'RH', level: '850 mb' },
    ...SURFACE_WIND_FIELDS,
  ],
  oprhDgz: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
    { variable: 'TMP', level: '500 mb' },
    { variable: 'RH', level: '850 mb' },
    { variable: 'RH', level: '700 mb' },
    { variable: 'RH', level: '500 mb' },
    { variable: 'VVEL', level: '700 mb' },
    { variable: 'VVEL', level: '500 mb' },
  ],
  bulkShearBanding: [
    ...SURFACE_WIND_FIELDS,
    ...PRESSURE_WIND_FIELDS,
    { variable: 'UGRD', level: '700 mb' },
    { variable: 'VGRD', level: '700 mb' },
    { variable: 'TMP', level: '2 m above ground' },
  ],
  pblHeight: [{ variable: 'HPBL', level: 'surface' }],
  cloudCover: [{ variable: 'TCDC', level: 'surface' }],
  radiationFlux: [
    { variable: 'DSWRF', level: 'surface' },
    { variable: 'DLWRF', level: 'surface' },
    { variable: 'ULWRF', level: 'NTAT' },
    { variable: 'SHTFL', level: 'surface' },
    { variable: 'LHTFL', level: 'surface' },
  ],
  soilMoisture: [
    { variable: 'SOILW', level: 'DBS-0-10cm' },
    { variable: 'SOILW', level: 'DBS-0-1cm' },
    { variable: 'SOILVIC', level: 'surface' },
  ],
  rhMulti: [
    { variable: 'RH', level: '850 mb' },
    { variable: 'TMP', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
  upperAirAnalysis: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
  isoWindStream: [
    { variable: 'UGRD', level: '300 mb' },
    { variable: 'VGRD', level: '300 mb' },
    { variable: 'HGT', level: '300 mb' },
  ],
  isoDewpoint: [
    { variable: 'TMP', level: '700 mb' },
    { variable: 'DEPR', level: '700 mb' },
  ],
  absVortMulti: [
    { variable: 'ABSV', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
  ],
  omegaMulti: [
    { variable: 'VVEL', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
  ],
  heightChange500: [{ variable: 'HGT', level: '500 mb' }],
  jet300: [
    { variable: 'UGRD', level: '300 mb' },
    { variable: 'VGRD', level: '300 mb' },
    { variable: 'HGT', level: '300 mb' },
  ],
  fluidTrapping: [
    { variable: 'HGT', level: '500 mb' },
    { variable: 'UGRD', level: '500 mb' },
    { variable: 'VGRD', level: '500 mb' },
  ],
  qvecDpva: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '500 mb' },
    ...PRESSURE_WIND_FIELDS,
    { variable: 'UGRD', level: '500 mb' },
    { variable: 'VGRD', level: '500 mb' },
    { variable: 'ABSV', level: '500 mb' },
    { variable: 'HGT', level: '500 mb' },
  ],
  fgen850700Tadv: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
    ...PRESSURE_WIND_FIELDS,
    { variable: 'UGRD', level: '700 mb' },
    { variable: 'VGRD', level: '700 mb' },
    { variable: 'HGT', level: '700 mb' },
  ],
  epvFgen: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
    { variable: 'RH', level: '850 mb' },
    { variable: 'RH', level: '700 mb' },
    ...PRESSURE_WIND_FIELDS,
    { variable: 'UGRD', level: '700 mb' },
    { variable: 'VGRD', level: '700 mb' },
    { variable: 'HGT', level: '850 mb' },
    { variable: 'HGT', level: '700 mb' },
  ],
  multiFgen: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
    ...PRESSURE_WIND_FIELDS,
    { variable: 'UGRD', level: '700 mb' },
    { variable: 'VGRD', level: '700 mb' },
    { variable: 'HGT', level: '700 mb' },
  ],
  tempAdvection: [
    { variable: 'TMP', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
    { variable: 'HGT', level: '850 mb' },
  ],
  diffVortAdv: [
    { variable: 'UGRD', level: '700 mb' },
    { variable: 'VGRD', level: '700 mb' },
    { variable: 'UGRD', level: '400 mb' },
    { variable: 'VGRD', level: '400 mb' },
    { variable: 'HGT', level: '500 mb' },
  ],
  pvAdv400250: [
    { variable: 'TMP', level: '400 mb' },
    { variable: 'TMP', level: '250 mb' },
    { variable: 'UGRD', level: '400 mb' },
    { variable: 'VGRD', level: '400 mb' },
    { variable: 'UGRD', level: '250 mb' },
    { variable: 'VGRD', level: '250 mb' },
    { variable: 'ABSV', level: '250 mb' },
    { variable: 'HGT', level: '250 mb' },
  ],
  divMulti: [
    { variable: 'UGRD', level: '250 mb' },
    { variable: 'VGRD', level: '250 mb' },
    { variable: 'HGT', level: '250 mb' },
  ],
  deepMoistConv: [
    { variable: 'UGRD', level: '850 mb' },
    { variable: 'VGRD', level: '850 mb' },
    { variable: 'RH', level: '850 mb' },
    { variable: 'UGRD', level: '250 mb' },
    { variable: 'VGRD', level: '250 mb' },
    { variable: 'HGT', level: '250 mb' },
  ],
  criticalThickness: [{ variable: 'HGT', level: 'ISBY-1000-500' }],
  layerMeanRh: [
    { variable: 'RH', level: '850 mb' },
    { variable: 'RH', level: '500 mb' },
    { variable: 'HGT', level: '700 mb' },
  ],
  layerMeanOmega: [
    { variable: 'VVEL', level: '700 mb' },
    { variable: 'VVEL', level: '500 mb' },
    { variable: 'HGT', level: '500 mb' },
  ],
  baroclinicZone: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
  ],
  capeLapse: [
    { variable: 'CAPE', level: 'surface' },
    { variable: 'LFTX', level: '500 mb' },
    { variable: 'SHWINX', level: '500 mb' },
  ],
  convectiveCin: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'DPT', level: '2 m above ground' },
    { variable: 'CAPE', level: 'surface' },
  ],
  bulkShearMulti: [
    ...SURFACE_WIND_FIELDS,
    { variable: 'UGRD', level: '500 mb' },
    { variable: 'VGRD', level: '500 mb' },
  ],
  srhHelicity: [
    { variable: 'HLCY', level: 'surface' },
    { variable: 'VWSH', level: 'ETAL_6500' },
  ],
  lapseRateMulti: [
    { variable: 'TMP', level: '700 mb' },
    { variable: 'TMP', level: '500 mb' },
    { variable: 'HGT', level: '700 mb' },
    { variable: 'HGT', level: '500 mb' },
  ],
  kIndexTotalTotals: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'TMP', level: '700 mb' },
    { variable: 'TMP', level: '500 mb' },
    { variable: 'DEPR', level: '850 mb' },
    { variable: 'DEPR', level: '700 mb' },
    { variable: 'SHWINX', level: '500 mb' },
  ],
  pwatMoisture: [
    { variable: 'SPFH', level: '1000 mb' },
    { variable: 'SPFH', level: '925 mb' },
    { variable: 'SPFH', level: '850 mb' },
    { variable: 'SPFH', level: '700 mb' },
    { variable: 'SPFH', level: '500 mb' },
    { variable: 'SPFH', level: '300 mb' },
    { variable: 'SPFH', level: '200 mb' },
    { variable: 'SPFH', level: '100 mb' },
  ],
  spcLapseRates: [
    { variable: 'TMP', level: '700 mb' },
    { variable: 'TMP', level: '500 mb' },
    { variable: 'HGT', level: '700 mb' },
    { variable: 'HGT', level: '500 mb' },
  ],
};

const GDPS_FIELDS: Readonly<Record<string, readonly GribFieldDefinition[]>> = {
  tempDew2m: SURFACE_THERMAL_FIELDS,
  dewpointDep2m: SURFACE_THERMAL_FIELDS,
  windSynoptic: [...PRESSURE_WIND_FIELDS, { variable: 'HGT', level: '850 mb' }],
  mslpWind: [
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  slrQpf: [{ variable: 'APCP', level: 'surface' }],
  rhMulti: [
    { variable: 'RH', level: '850 mb' },
    { variable: 'TMP', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
  upperAirAnalysis: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
    { variable: 'RH', level: '850 mb' },
  ],
};

const ECMWF_FIELDS: Readonly<Record<string, readonly GribFieldDefinition[]>> = {
  tempDew2m: SURFACE_THERMAL_FIELDS,
  apparentTemp2m: [
    { variable: 'TMP', level: '2 m above ground' },
    { variable: 'RH', level: '2 m above ground' },
    ...SURFACE_WIND_FIELDS,
  ],
  dewpointDep2m: SURFACE_THERMAL_FIELDS,
  windSynoptic: [...PRESSURE_WIND_FIELDS, { variable: 'HGT', level: '850 mb' }],
  mslpWind: [
    { variable: 'PRMSL', level: 'surface' },
    ...SURFACE_WIND_FIELDS,
  ],
  slrQpf: [{ variable: 'APCP', level: 'surface' }],
  rhMulti: [
    { variable: 'RH', level: '850 mb' },
    { variable: 'TMP', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
  upperAirAnalysis: [
    { variable: 'TMP', level: '850 mb' },
    { variable: 'HGT', level: '850 mb' },
    ...PRESSURE_WIND_FIELDS,
  ],
};

const RRFS_FIELDS: Readonly<Record<string, readonly GribFieldDefinition[]>> = {
  tempDew2m: SURFACE_THERMAL_FIELDS,
  slrQpf: [{ variable: 'APCP', level: 'surface' }],
};

function capability(
  forecast: ForecastHourCapability,
  fields: Readonly<Record<string, readonly GribFieldDefinition[]>>,
  products: readonly string[] = Object.keys(fields),
): ModelCapability {
  return { forecast, products, fields };
}

export const MODEL_CAPABILITIES: Readonly<Record<NwpModelId, ModelCapability>> = {
  ecmwf: capability({ minHour: 0, maxHour: 240, stepHours: 3 }, ECMWF_FIELDS),
  ecmwf_aifs: capability({ minHour: 0, maxHour: 240, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  gfs: capability({ minHour: 0, maxHour: 384, stepHours: 3 }, NOAA_FIELDS),
  gdps: capability({ minHour: 0, maxHour: 240, stepHours: 3 }, GDPS_FIELDS),
  icon: capability({ minHour: 0, maxHour: 180, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  ukmet: capability({ minHour: 0, maxHour: 144, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  jma: capability({ minHour: 0, maxHour: 132, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  arpege: capability({ minHour: 0, maxHour: 102, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  rdps: capability({ minHour: 0, maxHour: 84, stepHours: 3 }, GDPS_FIELDS),
  nbm: capability({ minHour: 0, maxHour: 48, stepHours: 3 }, {}, OPEN_METEO_PRODUCTS),
  hrdps: capability({ minHour: 0, maxHour: 48, stepHours: 1 }, HRDPS_FIELDS),
  hrrr: capability({ minHour: 0, maxHour: 48, stepHours: 1 }, NOAA_FIELDS),
  rrfs: capability({ minHour: 0, maxHour: 60, stepHours: 1 }, RRFS_FIELDS),
  eps: capability({ minHour: 0, maxHour: 240, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  gefs: capability({ minHour: 0, maxHour: 240, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  cmce: capability({ minHour: 0, maxHour: 240, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  icon_eps: capability({ minHour: 0, maxHour: 180, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  mogreps_g: capability({ minHour: 0, maxHour: 144, stepHours: 6 }, {}, OPEN_METEO_PRODUCTS),
  rtma: capability({ minHour: 0, maxHour: 6, stepHours: 1 }, {}, OPEN_METEO_PRODUCTS),
  mrms: capability({ minHour: 0, maxHour: 0, stepHours: 1 }, {}, ['mrmsPrecip']),
  goes_sat: capability({ minHour: 0, maxHour: 0, stepHours: 1 }, {}, ['goesSatellite']),
  nohrsc: capability({ minHour: 0, maxHour: 0, stepHours: 1 }, {}, ['snowDepth']),
  ims_ice: capability({ minHour: 0, maxHour: 0, stepHours: 1 }, {}, ['imsIceSnow']),
  ostia_sst: capability({ minHour: 0, maxHour: 0, stepHours: 1 }, {}, ['ostiaSst']),
};

export const GRIB_MODEL_CAPABILITIES = {
  hrdps: MODEL_CAPABILITIES.hrdps,
  gdps: MODEL_CAPABILITIES.gdps,
  rrfs: MODEL_CAPABILITIES.rrfs,
  hrrr: MODEL_CAPABILITIES.hrrr,
  gfs: MODEL_CAPABILITIES.gfs,
  ecmwf: MODEL_CAPABILITIES.ecmwf,
  'nam-nest': {
    forecast: { minHour: 0, maxHour: 60, stepHours: 1 },
    products: Object.keys(NOAA_FIELDS),
    fields: NOAA_FIELDS,
  },
} as const;

export type GribModelId = keyof typeof GRIB_MODEL_CAPABILITIES;

export function isForecastHourSupported(model: NwpModelId, hour: number): boolean {
  const { minHour, maxHour, stepHours } = MODEL_CAPABILITIES[model].forecast;
  if ((model === 'gfs' && hour > 120) || (model === 'ecmwf' && hour > 144) || (model === 'gdps' && hour > 84)) {
    return Number.isInteger(hour) && hour <= maxHour && hour % 6 === 0;
  }
  return Number.isInteger(hour) && hour >= minHour && hour <= maxHour && (hour - minHour) % stepHours === 0;
}

export function isGribForecastHourSupported(model: GribModelId, hour: number): boolean {
  const { minHour, maxHour, stepHours } = GRIB_MODEL_CAPABILITIES[model].forecast;
  if ((model === 'gfs' && hour > 120) || (model === 'ecmwf' && hour > 144) || (model === 'gdps' && hour > 84)) {
    return Number.isInteger(hour) && hour <= maxHour && hour % 6 === 0;
  }
  return Number.isInteger(hour) && hour >= minHour && hour <= maxHour && (hour - minHour) % stepHours === 0;
}

export function isNwpProductSupported(model: NwpModelId, productId: string): boolean {
  const capability = MODEL_CAPABILITIES[model];
  return capability.products.includes(productId);
}

function dedupeGribFields(fields: readonly GribFieldDefinition[]): GribFieldDefinition[] {
  const seen = new Set<string>();
  const out: GribFieldDefinition[] = [];
  for (const field of fields) {
    const key = `${field.stream || 'default'}|${field.variable}|${field.level}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(field);
  }
  return out;
}

function parseSlabEndpoints(level: string, defaultBot = '850', defaultTop = '700'): { bot: string; top: string } {
  const parts = level.split('_');
  if (parts.length === 2 && (parts[0] === 'sfc' || /^\d{2,4}$/.test(parts[0]!)) && /^\d{2,4}$/.test(parts[1]!)) {
    return { bot: parts[0]!, top: parts[1]! };
  }
  return { bot: defaultBot, top: defaultTop };
}

export function getProductGribFields(
  model: GribModelId,
  productId: string,
  subMode = 'default',
  level = '850'
): readonly GribFieldDefinition[] | null {
  if (!GRIB_MODEL_CAPABILITIES[model].products.includes(productId)) return null;
  if (productId === 'tempDew2m') {
    return subMode === 'dew'
      ? [{ variable: 'DPT', level: '2 m above ground' }]
      : [{ variable: 'TMP', level: '2 m above ground' }];
  }
  if (productId === 'slrQpf') {
    if (
      model === 'hrdps' &&
      ['1h', '2h', '3h', '6h', '12h', '24h', '48h', 'total', 'qpfTotal', 'default'].includes(subMode)
    ) {
      return [{ variable: 'APCP', level: 'surface' }];
    }
    if (subMode === 'total' || subMode === 'qpfTotal' || subMode === 'default') {
      return [{ variable: 'APCP', level: 'surface' }];
    }
    if (subMode === 'slr' && model !== 'rrfs' && model !== 'nam-nest') return SLR_FIELDS;
    return null;
  }
  if (productId === 'windSynoptic' && level === 'sfc') {
    if (subMode === 'gusts') {
      if (model === 'hrdps') {
        return [
          { variable: 'GUST', level: '10 m above ground' },
          { variable: 'PRMSL', level: 'surface' },
        ];
      }
      return null;
    }
    return [
      ...SURFACE_WIND_FIELDS,
      { variable: 'PRMSL', level: 'surface' },
    ];
  }
  if (productId === 'rhMulti' && level === 'sfc') {
    return [
      { variable: 'RH', level: '2 m above ground' },
      { variable: 'TMP', level: '2 m above ground' },
      ...SURFACE_WIND_FIELDS,
    ];
  }
  if (productId === 'cloudCover' && !['default', 'total'].includes(subMode)) return null;

  if (model === 'hrdps') {
    const resolvedP = /^\d{3,4}$/.test(level) ? level : '850';
    if (productId === 'wind80m') {
      const normalized = level === '850' ? '80' : level;
      if (!['40', '80', '120'].includes(normalized)) return null;
      return [
        { variable: 'UGRD', level: `${normalized} m above ground` },
        { variable: 'VGRD', level: `${normalized} m above ground` },
      ];
    }
    if (productId === 'ptypeComposite') {
      if (subMode === 'weong' || subMode === 'probSn' || subMode === 'probFzra' || subMode === 'probPl') {
        return [
          { variable: 'DMNTPCPNTYPE', level: 'surface', stream: 'weong' },
          { variable: 'PROBSN', level: 'surface', stream: 'weong' },
          { variable: 'PROBFZRA', level: 'surface', stream: 'weong' },
          { variable: 'PROBPL', level: 'surface', stream: 'weong' },
          { variable: 'PROBRA', level: 'surface', stream: 'weong' },
          { variable: 'PRMSL', level: 'surface' },
        ];
      }
    }
    if (productId === 'radiationFlux') {
      if (subMode === 'dlwrf') return [{ variable: 'DLWRF', level: 'surface' }];
      if (subMode === 'olr') return [{ variable: 'ULWRF', level: 'NTAT' }];
      if (subMode === 'shtfl') return [{ variable: 'SHTFL', level: 'surface' }];
      if (subMode === 'lhtfl') return [{ variable: 'LHTFL', level: 'surface' }];
      return [{ variable: 'DSWRF', level: 'surface' }];
    }
    if (productId === 'soilMoisture') {
      if (subMode === '0-1cm') return [{ variable: 'SOILW', level: 'DBS-0-1cm' }];
      if (subMode === 'index') return [{ variable: 'SOILVIC', level: 'surface' }];
      return [{ variable: 'SOILW', level: 'DBS-0-10cm' }];
    }
    if (productId === 'snowDensity') {
      return subMode === 'sdwe'
        ? [{ variable: 'SDWE', level: 'surface' }]
        : [{ variable: 'SDEN', level: 'surface' }];
    }
    if (productId === 'blsnProb') {
      return subMode === 'severity'
        ? [{ variable: 'BLSN', level: 'surface', stream: 'weong' }]
        : [{ variable: 'PROBBLSN', level: 'surface', stream: 'weong' }];
    }
    if (productId === 'iceAccum' && subMode === 'qpf') {
      return [{ variable: 'WEAFR', level: 'surface' }];
    }
    if (productId === 'capeLapse') {
      if (subMode !== 'default' && subMode !== 'sb') return null;
      return [{ variable: 'CAPE', level: 'surface' }];
    }
    if (productId === 'convectiveCin') {
      if (subMode !== 'default' && subMode !== 'lcl') return null;
      return [
        { variable: 'TMP', level: '2 m above ground' },
        { variable: 'DPT', level: '2 m above ground' },
        { variable: 'CAPE', level: 'surface' },
      ];
    }
    if (productId === 'lowest30Thermo') {
      if (subMode === 'rh') {
        return [
          { variable: 'RH', level: '2 m above ground' },
          { variable: 'RH', level: '970 mb' },
        ];
      }
      return [
        { variable: 'DPT', level: '2 m above ground' },
        { variable: 'TMP', level: '970 mb' },
        { variable: 'DEPR', level: '970 mb' },
      ];
    }
    if (productId === 'bulkRichardson') {
      const topP = level === 'agl_1km' ? '850' : '925';
      return [
        { variable: 'TMP', level: '2 m above ground' },
        { variable: 'TMP', level: `${topP} mb` },
        { variable: 'HGT', level: 'surface' },
        { variable: 'HGT', level: `${topP} mb` },
        ...SURFACE_WIND_FIELDS,
        { variable: 'UGRD', level: `${topP} mb` },
        { variable: 'VGRD', level: `${topP} mb` },
      ];
    }
    if (productId === 'criticalThickness') {
      const nativeMap: Record<string, string> = {
        '1000_500': 'ISBY-1000-500',
        '1000_850': 'ISBY-1000-850',
        '850_700': 'ISBY-850-700',
      };
      if (nativeMap[level]) {
        return [{ variable: 'HGT', level: nativeMap[level] }];
      }
      const parts = level.split('_');
      if (parts.length === 2 && /^\d{3,4}$/.test(parts[0]!) && /^\d{3,4}$/.test(parts[1]!)) {
        return [
          { variable: 'HGT', level: `${parts[0]} mb` },
          { variable: 'HGT', level: `${parts[1]} mb` },
        ];
      }
      return null;
    }
    if (productId === 'thetaEMulti') {
      if (level === 'sfc') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'RH', level: '2 m above ground' },
          ...SURFACE_WIND_FIELDS,
        ];
      }
      return [
        { variable: 'TMP', level: `${resolvedP} mb` },
        { variable: 'RH', level: `${resolvedP} mb` },
        { variable: 'UGRD', level: `${resolvedP} mb` },
        { variable: 'VGRD', level: `${resolvedP} mb` },
      ];
    }
    if (productId === 'mixingRatioSfc') {
      if (subMode === 'lowest100') {
        return [
          { variable: 'SPFH', level: '1000 mb' },
          { variable: 'SPFH', level: '950 mb' },
          { variable: 'SPFH', level: '925 mb' },
          { variable: 'SPFH', level: '900 mb' },
        ];
      }
      return [{ variable: 'SPFH', level: '2 m above ground' }];
    }
    if (productId === 'sfcConvergence') {
      return subMode === 'moisture'
        ? [{ variable: 'SPFH', level: '2 m above ground' }, ...SURFACE_WIND_FIELDS]
        : [...SURFACE_WIND_FIELDS];
    }
    if (productId === 'spcSurfaceStream') {
      if (subMode === 'dew') {
        return [{ variable: 'DPT', level: '2 m above ground' }, { variable: 'PRMSL', level: 'surface' }, ...SURFACE_WIND_FIELDS];
      }
      if (subMode === 'wetbulb' || subMode === 'thetae') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'RH', level: '2 m above ground' },
          { variable: 'PRMSL', level: 'surface' },
          ...SURFACE_WIND_FIELDS,
        ];
      }
      return [
        { variable: 'TMP', level: '2 m above ground' },
        { variable: 'PRMSL', level: 'surface' },
        ...SURFACE_WIND_FIELDS,
      ];
    }
    if (productId === 'tempAdvection') {
      if (level === 'sfc') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'PRMSL', level: 'surface' },
          ...SURFACE_WIND_FIELDS,
        ];
      }
      return [
        { variable: 'TMP', level: `${resolvedP} mb` },
        { variable: 'UGRD', level: `${resolvedP} mb` },
        { variable: 'VGRD', level: `${resolvedP} mb` },
        { variable: 'HGT', level: `${resolvedP} mb` },
      ];
    }
    if (productId === 'baroclinicZone') {
      if (level === 'sfc') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'PRMSL', level: 'surface' },
        ];
      }
      return [
        { variable: 'TMP', level: `${resolvedP} mb` },
        { variable: 'HGT', level: `${resolvedP} mb` },
      ];
    }
    if (productId === 'divMulti') {
      if (level === 'sfc') {
        return [...SURFACE_WIND_FIELDS, { variable: 'PRMSL', level: 'surface' }];
      }
      return [
        { variable: 'UGRD', level: `${resolvedP} mb` },
        { variable: 'VGRD', level: `${resolvedP} mb` },
        { variable: 'HGT', level: `${resolvedP} mb` },
      ];
    }
    if (productId === 'isoWindStream' || productId === 'jet300' || productId === 'fluidTrapping') {
      const p = /^\d{3,4}$/.test(level) ? level : productId === 'fluidTrapping' ? '500' : '300';
      return [
        { variable: 'UGRD', level: `${p} mb` },
        { variable: 'VGRD', level: `${p} mb` },
        { variable: 'HGT', level: `${p} mb` },
      ];
    }
    if (productId === 'isoDewpoint') {
      const p = /^\d{3,4}$/.test(level) ? level : '700';
      return [
        { variable: 'TMP', level: `${p} mb` },
        { variable: 'DEPR', level: `${p} mb` },
      ];
    }
    if (productId === 'heightChange500') {
      const p = /^\d{3,4}$/.test(level) ? level : '500';
      return [{ variable: 'HGT', level: `${p} mb` }];
    }
    if (productId === 'fgen850700Tadv') {
      const { bot, top } = parseSlabEndpoints(level, '850', '700');
      const botP = bot === 'sfc' ? '850' : bot;
      return dedupeGribFields([
        { variable: 'TMP', level: `${botP} mb` },
        { variable: 'TMP', level: `${top} mb` },
        { variable: 'UGRD', level: `${botP} mb` },
        { variable: 'VGRD', level: `${botP} mb` },
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'TMP', level: '850 mb' },
        ...PRESSURE_WIND_FIELDS,
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'multiFgen') {
      const { bot, top } = parseSlabEndpoints(level, '850', '700');
      const isSfc = bot === 'sfc';
      return dedupeGribFields([
        { variable: 'TMP', level: isSfc ? '2 m above ground' : `${bot} mb` },
        { variable: 'TMP', level: `${top} mb` },
        ...(isSfc
          ? SURFACE_WIND_FIELDS
          : [
              { variable: 'UGRD', level: `${bot} mb` },
              { variable: 'VGRD', level: `${bot} mb` },
            ]),
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'epvFgen') {
      const { bot, top } = parseSlabEndpoints(level, '850', '700');
      const botP = bot === 'sfc' ? '1000' : bot;
      return dedupeGribFields([
        { variable: 'TMP', level: `${botP} mb` },
        { variable: 'TMP', level: `${top} mb` },
        { variable: 'RH', level: `${botP} mb` },
        { variable: 'RH', level: `${top} mb` },
        { variable: 'UGRD', level: `${botP} mb` },
        { variable: 'VGRD', level: `${botP} mb` },
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'HGT', level: `${botP} mb` },
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'qvecDpva') {
      const { bot, top } = parseSlabEndpoints(level, '850', '500');
      const botP = bot === 'sfc' ? '1000' : bot;
      const dynSet = new Set(['1000', '850', '700', '500', '250']);
      return dedupeGribFields([
        { variable: 'TMP', level: `${botP} mb` },
        { variable: 'TMP', level: `${top} mb` },
        { variable: 'UGRD', level: `${botP} mb` },
        { variable: 'VGRD', level: `${botP} mb` },
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
        ...(dynSet.has(botP) ? [{ variable: 'ABSV', level: `${botP} mb` }] : []),
        ...(dynSet.has(top) ? [{ variable: 'ABSV', level: `${top} mb` }] : []),
      ]);
    }
    if (productId === 'diffVortAdv') {
      const { bot, top } = parseSlabEndpoints(level, '700', '400');
      const botP = bot === 'sfc' ? '1000' : bot;
      const dynSet = new Set(['1000', '850', '700', '500', '250']);
      return dedupeGribFields([
        { variable: 'UGRD', level: `${botP} mb` },
        { variable: 'VGRD', level: `${botP} mb` },
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
        ...(dynSet.has(botP) && dynSet.has(top)
          ? [
              { variable: 'ABSV', level: `${botP} mb` },
              { variable: 'ABSV', level: `${top} mb` },
            ]
          : []),
      ]);
    }
    if (productId === 'pvAdv400250') {
      const { bot, top } = parseSlabEndpoints(level, '400', '250');
      const botP = bot === 'sfc' ? '1000' : bot;
      const dynSet = new Set(['1000', '850', '700', '500', '250']);
      return dedupeGribFields([
        { variable: 'TMP', level: `${botP} mb` },
        { variable: 'TMP', level: `${top} mb` },
        { variable: 'UGRD', level: `${botP} mb` },
        { variable: 'VGRD', level: `${botP} mb` },
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
        ...(dynSet.has(botP) ? [{ variable: 'ABSV', level: `${botP} mb` }] : []),
        ...(dynSet.has(top) ? [{ variable: 'ABSV', level: `${top} mb` }] : []),
      ]);
    }
    if (productId === 'deepMoistConv') {
      const { bot, top } = parseSlabEndpoints(level, '850', '250');
      const botP = bot === 'sfc' ? '1000' : bot;
      return dedupeGribFields([
        { variable: 'UGRD', level: `${botP} mb` },
        { variable: 'VGRD', level: `${botP} mb` },
        { variable: 'RH', level: `${botP} mb` },
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'layerMeanRh') {
      const { bot, top } = parseSlabEndpoints(level, '850', '500');
      const botP = bot === 'sfc' ? '1000' : bot;
      if (subMode === 'ivt') {
        return dedupeGribFields([
          { variable: 'SPFH', level: `${botP} mb` },
          { variable: 'SPFH', level: `${top} mb` },
          { variable: 'UGRD', level: `${botP} mb` },
          { variable: 'VGRD', level: `${botP} mb` },
          { variable: 'UGRD', level: `${top} mb` },
          { variable: 'VGRD', level: `${top} mb` },
        ]);
      }
      return dedupeGribFields([
        { variable: 'RH', level: `${botP} mb` },
        { variable: 'RH', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'layerMeanOmega') {
      const { bot, top } = parseSlabEndpoints(level, '700', '500');
      const botP = bot === 'sfc' ? '1000' : bot;
      return dedupeGribFields([
        { variable: 'VVEL', level: `${botP} mb` },
        { variable: 'VVEL', level: `${top} mb` },
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'bulkShearMulti') {
      if (level === 'agl_500m') {
        return [
          ...SURFACE_WIND_FIELDS,
          { variable: 'UGRD', level: '80 m above ground' },
          { variable: 'VGRD', level: '80 m above ground' },
        ];
      }
      if (level === 'agl_1km' || level === 'agl_1_5km') {
        return [...SURFACE_WIND_FIELDS, { variable: 'UGRD', level: '850 mb' }, { variable: 'VGRD', level: '850 mb' }];
      }
      if (level === 'agl_3km') {
        return [...SURFACE_WIND_FIELDS, { variable: 'UGRD', level: '700 mb' }, { variable: 'VGRD', level: '700 mb' }];
      }
      if (level === 'agl_6km') {
        return [...SURFACE_WIND_FIELDS, { variable: 'UGRD', level: '500 mb' }, { variable: 'VGRD', level: '500 mb' }];
      }
      const { bot, top } = parseSlabEndpoints(level, 'sfc', '500');
      return dedupeGribFields([
        ...(bot === 'sfc'
          ? SURFACE_WIND_FIELDS
          : [
              { variable: 'UGRD', level: `${bot} mb` },
              { variable: 'VGRD', level: `${bot} mb` },
            ]),
        { variable: 'UGRD', level: `${top} mb` },
        { variable: 'VGRD', level: `${top} mb` },
      ]);
    }
    if (productId === 'lapseRateMulti') {
      if (level === 'agl_500m') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'TMP', level: '120 m above ground' },
        ];
      }
      if (level === 'agl_1km' || level === 'agl_1_5km') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'TMP', level: '850 mb' },
          { variable: 'HGT', level: '850 mb' },
          { variable: 'HGT', level: 'surface' },
        ];
      }
      if (level === 'agl_3km') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'TMP', level: '700 mb' },
          { variable: 'HGT', level: '700 mb' },
          { variable: 'HGT', level: 'surface' },
        ];
      }
      if (level === 'agl_6km') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'TMP', level: '500 mb' },
          { variable: 'HGT', level: '500 mb' },
          { variable: 'HGT', level: 'surface' },
        ];
      }
      const { bot, top } = parseSlabEndpoints(level, '700', '500');
      return dedupeGribFields([
        { variable: 'TMP', level: bot === 'sfc' ? '2 m above ground' : `${bot} mb` },
        { variable: 'TMP', level: `${top} mb` },
        { variable: 'HGT', level: bot === 'sfc' ? 'surface' : `${bot} mb` },
        { variable: 'HGT', level: `${top} mb` },
      ]);
    }
    if (productId === 'spcLapseRates') {
      if (subMode === '0_3km') {
        return [
          { variable: 'TMP', level: '2 m above ground' },
          { variable: 'TMP', level: '700 mb' },
          { variable: 'HGT', level: 'surface' },
          { variable: 'HGT', level: '700 mb' },
        ];
      }
      const botP = subMode === '850_500' ? '850' : '700';
      return [
        { variable: 'TMP', level: `${botP} mb` },
        { variable: 'TMP', level: '500 mb' },
        { variable: 'HGT', level: `${botP} mb` },
        { variable: 'HGT', level: '500 mb' },
      ];
    }
    if (productId === 'kIndexTotalTotals') {
      if (subMode === 'showalter') return [{ variable: 'SHWINX', level: '500 mb' }];
      if (subMode === 'sweat') {
        return [
          { variable: 'TMP', level: '850 mb' },
          { variable: 'TMP', level: '500 mb' },
          { variable: 'DEPR', level: '850 mb' },
          ...PRESSURE_WIND_FIELDS,
          { variable: 'UGRD', level: '500 mb' },
          { variable: 'VGRD', level: '500 mb' },
        ];
      }
      return [
        { variable: 'TMP', level: '850 mb' },
        { variable: 'TMP', level: '700 mb' },
        { variable: 'TMP', level: '500 mb' },
        { variable: 'DEPR', level: '850 mb' },
        { variable: 'DEPR', level: '700 mb' },
      ];
    }
    if (productId === 'pwatMoisture') {
      if (subMode === 'ivt') {
        return [
          { variable: 'SPFH', level: '850 mb' },
          ...PRESSURE_WIND_FIELDS,
        ];
      }
      return [
        { variable: 'SPFH', level: '1000 mb' },
        { variable: 'SPFH', level: '925 mb' },
        { variable: 'SPFH', level: '850 mb' },
        { variable: 'SPFH', level: '700 mb' },
        { variable: 'SPFH', level: '500 mb' },
        { variable: 'SPFH', level: '300 mb' },
        { variable: 'SPFH', level: '200 mb' },
        { variable: 'SPFH', level: '100 mb' },
      ];
    }
  }

  const fields = GRIB_MODEL_CAPABILITIES[model].fields[productId];
  if (!fields) return null;
  const resolvedLevel = /^\d{3,4}$/.test(level) ? level : '850';
  return fields.map((field) => ({
    ...field,
    level: field.level === '850 mb' ? `${resolvedLevel} mb` : field.level,
  }));
}
