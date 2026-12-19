import type { ModelCatalogEntry, ModelCategoryId, NwpModelId, SpcMesoTabId } from '../types';

export const MODEL_CATEGORIES: Array<{ id: ModelCategoryId; title: string; shortTitle: string }> = [
  { id: 'cam', title: 'Convection-Allowing (CAMs)', shortTitle: 'CAMs' },
  { id: 'regional', title: 'Regional', shortTitle: 'Regional' },
  { id: 'global', title: 'Global Deterministic', shortTitle: 'Global' },
  { id: 'ensemble', title: 'Ensembles & Long-Range / Climate', shortTitle: 'Ensembles' },
  { id: 'realtime', title: 'Realtime Analysis & Satellite', shortTitle: 'Realtime' },
];

export const MODEL_CATALOG: ModelCatalogEntry[] = [
  // =========================================================================
  // GLOBAL DETERMINISTIC
  // =========================================================================
  {
    id: 'ecmwf',
    badge: 'ECMWF',
    name: 'ECMWF IFS HRES',
    subtitle: 'IFS 9 km / 0.25° Global Deterministic',
    category: 'global',
    resolutionLabel: '9 km · 0.25°',
    cyclePattern: '6h',
    maxHour: 240,
    stepHours: 3,
    providerLabel: 'ECMWF Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'ecmwf_ifs025',
  },
  {
    id: 'ecmwf_aifs',
    badge: 'ECMWF-AIFS',
    name: 'ECMWF AIFS (AI Single)',
    subtitle: 'Graph Neural Weather Model 0.25°',
    category: 'global',
    resolutionLabel: '28 km · 0.25°',
    cyclePattern: '6h',
    maxHour: 240,
    stepHours: 6,
    providerLabel: 'ECMWF AIFS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'ecmwf_aifs025_single',
  },
  {
    id: 'gfs',
    badge: 'GFS',
    name: 'NOAA GFS (0.25°)',
    subtitle: 'NCEP Global Forecast System',
    category: 'global',
    resolutionLabel: '25 km · 0.25°',
    cyclePattern: '6h',
    maxHour: 384,
    stepHours: 3,
    providerLabel: 'NOAA GFS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'gfs_global',
  },
  {
    id: 'gdps',
    badge: 'GDPS',
    name: 'ECCC GDPS (15 km)',
    subtitle: 'Canadian Global Deterministic',
    category: 'global',
    resolutionLabel: '15 km',
    cyclePattern: '12h',
    maxHour: 240,
    stepHours: 3,
    providerLabel: 'ECCC GeoMet WCS',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'gem_global',
    geometPrefix: 'GDPS_15km_',
  },
  {
    id: 'icon',
    badge: 'ICON',
    name: 'DWD ICON Global',
    subtitle: 'German Weather Service Global 13 km',
    category: 'global',
    resolutionLabel: '13 km',
    cyclePattern: '6h',
    maxHour: 180,
    stepHours: 6,
    providerLabel: 'DWD Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'icon_global',
  },
  {
    id: 'ukmet',
    badge: 'UKMET',
    name: 'UK Met Office Global',
    subtitle: 'UM Global Deterministic 10 km',
    category: 'global',
    resolutionLabel: '10 km',
    cyclePattern: '12h',
    maxHour: 144,
    stepHours: 6,
    providerLabel: 'UKMO Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'ukmo_global_deterministic_10km',
  },
  {
    id: 'jma',
    badge: 'JMA',
    name: 'JMA Global GSM',
    subtitle: 'Japan Meteorological Agency GSM',
    category: 'global',
    resolutionLabel: '20 km',
    cyclePattern: '6h',
    maxHour: 132,
    stepHours: 6,
    providerLabel: 'JMA Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'jma_gsm',
  },
  {
    id: 'arpege',
    badge: 'ARPEGE',
    name: 'Météo-France ARPEGE',
    subtitle: 'ARPEGE Global Deterministic 0.25°',
    category: 'global',
    resolutionLabel: '25 km · 0.25°',
    cyclePattern: '6h',
    maxHour: 102,
    stepHours: 6,
    providerLabel: 'Météo-France Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'meteofrance_arpege_world',
  },

  // =========================================================================
  // REGIONAL
  // =========================================================================
  {
    id: 'rdps',
    badge: 'RDPS',
    name: 'ECCC RDPS (10 km)',
    subtitle: 'Canadian Regional Deterministic',
    category: 'regional',
    resolutionLabel: '10 km',
    cyclePattern: '6h',
    maxHour: 84,
    stepHours: 3,
    providerLabel: 'ECCC GeoMet WCS',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'gem_regional',
    geometPrefix: 'RDPS_10km_',
  },
  {
    id: 'nbm',
    badge: 'NBM',
    name: 'NWS National Blend (NBM)',
    subtitle: 'CONUS Statistical Multi-Model Blend',
    category: 'regional',
    resolutionLabel: '2.5 km',
    cyclePattern: '1h',
    maxHour: 48,
    stepHours: 3,
    providerLabel: 'NOAA NBM Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'ncep_nbm_conus',
  },

  // =========================================================================
  // CONVECTION-ALLOWING (CAMS)
  // =========================================================================
  {
    id: 'hrdps',
    badge: 'HRDPS',
    name: 'ECCC HRDPS (2.5 km)',
    subtitle: 'Canadian High-Res Continental CAM',
    category: 'cam',
    resolutionLabel: '2.5 km',
    cyclePattern: '6h',
    maxHour: 48,
    stepHours: 1,
    providerLabel: 'ECCC HRDPS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'gem_hrdps_continental',
  },
  {
    id: 'hrrr',
    badge: 'HRRR',
    name: 'NOAA HRRR (3 km)',
    subtitle: 'High-Resolution Rapid Refresh (CONUS)',
    category: 'cam',
    resolutionLabel: '3 km · Hourly',
    cyclePattern: '1h',
    maxHour: 48,
    stepHours: 1,
    providerLabel: 'NOAA HRRR Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'gfs_hrrr',
  },
  {
    id: 'rrfs',
    badge: 'RRFS',
    name: 'NOAA RRFS (2.5 km)',
    subtitle: 'Rapid Refresh Forecast System · 1-hour output',
    category: 'cam',
    resolutionLabel: '2.5 km · Hourly',
    cyclePattern: '6h',
    maxHour: 60,
    stepHours: 1,
    providerLabel: 'NOAA NOMADS RRFS GRIB2',
    defaultSourceKind: 'Live API',
    defaultProductOverride: 'tempDew2m',
  },

  // =========================================================================
  // ENSEMBLES
  // =========================================================================
  {
    id: 'eps',
    badge: 'EPS',
    name: 'ECMWF Ensemble (ENS)',
    subtitle: '50-Member Global Ensemble Mean',
    category: 'ensemble',
    resolutionLabel: '18 km · 0.25°',
    cyclePattern: '12h',
    maxHour: 240,
    stepHours: 6,
    providerLabel: 'ECMWF ENS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoEnsembleModel: 'ecmwf_ifs025',
  },
  {
    id: 'gefs',
    badge: 'GEFS',
    name: 'NOAA GEFS (0.25°)',
    subtitle: '31-Member NCEP Global Ensemble Mean',
    category: 'ensemble',
    resolutionLabel: '25 km · 0.25°',
    cyclePattern: '6h',
    maxHour: 240,
    stepHours: 6,
    providerLabel: 'NOAA GEFS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoEnsembleModel: 'ncep_gefs025',
  },
  {
    id: 'cmce',
    badge: 'CMCE',
    name: 'ECCC CMCE / GEPS',
    subtitle: 'Canadian Global Ensemble Mean',
    category: 'ensemble',
    resolutionLabel: '39 km · 0.5°',
    cyclePattern: '12h',
    maxHour: 240,
    stepHours: 6,
    providerLabel: 'ECCC GEPS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoEnsembleModel: 'gem_global',
  },
  {
    id: 'icon_eps',
    badge: 'ICON-EPS',
    name: 'DWD ICON-EPS',
    subtitle: 'German Global Ensemble Mean',
    category: 'ensemble',
    resolutionLabel: '26 km',
    cyclePattern: '12h',
    maxHour: 180,
    stepHours: 6,
    providerLabel: 'DWD ENS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoEnsembleModel: 'icon_seamless',
  },
  {
    id: 'mogreps_g',
    badge: 'MOGREPS-G',
    name: 'UKMET MOGREPS-G',
    subtitle: 'Met Office Global Ensemble Mean',
    category: 'ensemble',
    resolutionLabel: '20 km',
    cyclePattern: '12h',
    maxHour: 144,
    stepHours: 6,
    providerLabel: 'UKMO ENS Open-Meteo',
    defaultSourceKind: 'Live API',
    openMeteoEnsembleModel: 'ukmo_global_ensemble_20km',
  },

  // =========================================================================
  // REALTIME ANALYSIS & SATELLITE
  // =========================================================================
  {
    id: 'rtma',
    badge: 'RTMA',
    name: 'NOAA RTMA / Seamless Analysis',
    subtitle: 'Best-Match Mesoscale Surface Analysis',
    category: 'realtime',
    resolutionLabel: '2.5 km · OBS',
    cyclePattern: 'realtime',
    maxHour: 6,
    stepHours: 1,
    providerLabel: 'Live API · Best Match',
    defaultSourceKind: 'Live API',
    openMeteoModel: 'best_match',
  },
  {
    id: 'mrms',
    badge: 'MRMS',
    name: 'NOAA MRMS Analysis',
    subtitle: '1 km Multi-Radar Multi-Sensor Mosaic',
    category: 'realtime',
    resolutionLabel: '1 km · OBS',
    cyclePattern: 'realtime',
    maxHour: 0,
    stepHours: 1,
    providerLabel: 'NOAA MRMS WMS',
    defaultSourceKind: 'Live API',
    defaultProductOverride: 'mrmsPrecip',
  },
  {
    id: 'goes_sat',
    badge: 'GOES Satellite',
    name: 'GOES-East Satellite',
    subtitle: 'Visible, Clean IR (10.3 µm) & Water Vapor',
    category: 'realtime',
    resolutionLabel: '1–2 km · OBS',
    cyclePattern: 'realtime',
    maxHour: 0,
    stepHours: 1,
    providerLabel: 'NOAA nowCOAST GOES WMS',
    defaultSourceKind: 'Live API',
    defaultProductOverride: 'goesSatellite',
  },
  {
    id: 'nohrsc',
    badge: 'NOHRSC Snowfall',
    name: 'NOHRSC Snow Analysis',
    subtitle: 'NOAA National Snow Depth & SWE Analysis',
    category: 'realtime',
    resolutionLabel: '1 km · OBS',
    cyclePattern: 'realtime',
    maxHour: 0,
    stepHours: 1,
    providerLabel: 'NOAA NOHRSC WMS',
    defaultSourceKind: 'Live API',
    defaultProductOverride: 'snowDepth',
  },
  {
    id: 'ims_ice',
    badge: 'IMS Ice & Snow',
    name: 'IMS Ice and Snow Cover',
    subtitle: 'Derived Snowpack & Sub-Freezing Ice Mask',
    category: 'realtime',
    resolutionLabel: '4 km · Daily',
    cyclePattern: 'daily',
    maxHour: 0,
    stepHours: 1,
    providerLabel: 'Derived · Snow/Ice Mask',
    defaultSourceKind: 'Derived',
    defaultProductOverride: 'imsIceSnow',
  },
  {
    id: 'ostia_sst',
    badge: 'MUR / OSTIA SST',
    name: 'MUR / OSTIA Sea & Lake SST',
    subtitle: 'Great Lakes & Coastal Sea Surface Temp',
    category: 'realtime',
    resolutionLabel: '1 km · Daily',
    cyclePattern: 'daily',
    maxHour: 0,
    stepHours: 1,
    providerLabel: 'NOAA CoastWatch MUR SST',
    defaultSourceKind: 'Live API',
    defaultProductOverride: 'ostiaSst',
  },
];

export const MODEL_BY_ID: Record<NwpModelId, ModelCatalogEntry> = MODEL_CATALOG.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<NwpModelId, ModelCatalogEntry>
);

export const LEGACY_MODEL_ALIASES: Record<string, NwpModelId> = {
  aigfs: 'gfs',
  rap: 'hrrr',
  nam: 'nbm',
  refsm1: 'hrrr',
  refsm2: 'hrrr',
  refsm3: 'hrrr',
  refsm4: 'hrrr',
  refsm5: 'hrrr',
  woof_nam: 'hrrr',
  gsl_mpas_rrfsa: 'hrrr',
  nssl_mpas_htpo: 'hrrr',
  nssl_mpas_rn: 'hrrr',
  eps_opendata: 'eps',
  eps_aifs: 'ecmwf_aifs',
  sref: 'gefs',
  cfs: 'gefs',
  eps_weeklies: 'eps',
  cansips: 'cmce',
};

export function getModelEntry(id: string | undefined | null): ModelCatalogEntry {
  const raw = (id || 'hrdps').toLowerCase();
  const clean = (LEGACY_MODEL_ALIASES[raw] || raw) as NwpModelId;
  return MODEL_BY_ID[clean] || MODEL_BY_ID.hrdps;
}

export function computeCycleInfo(entry: ModelCatalogEntry, refDate = new Date()): {
  cycleLabel: string;
  modelRunIso: string;
} {
  const y = refDate.getUTCFullYear();
  const m = refDate.getUTCMonth();
  const d = refDate.getUTCDate();
  const utcH = refDate.getUTCHours();

  if (entry.cyclePattern === 'realtime') {
    const runDate = new Date(Date.UTC(y, m, d, utcH));
    return {
      cycleLabel: `${String(utcH).padStart(2, '0')}Z OBS`,
      modelRunIso: runDate.toISOString(),
    };
  }
  if (entry.cyclePattern === 'daily') {
    const runDate = new Date(Date.UTC(y, m, d, 0));
    return {
      cycleLabel: '00Z',
      modelRunIso: runDate.toISOString(),
    };
  }
  if (entry.cyclePattern === '1h') {
    // Latest completed hourly cycle (~1h latency)
    const runDate = new Date(Date.UTC(y, m, d, utcH) - 3600_000);
    return {
      cycleLabel: `${String(runDate.getUTCHours()).padStart(2, '0')}Z`,
      modelRunIso: runDate.toISOString(),
    };
  }
  if (entry.cyclePattern === '12h') {
    const shifted = new Date(refDate.getTime() - 3 * 3600_000);
    const cyc = Math.floor(shifted.getUTCHours() / 12) * 12;
    const runDate = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), cyc));
    return {
      cycleLabel: `${String(cyc).padStart(2, '0')}Z`,
      modelRunIso: runDate.toISOString(),
    };
  }
  // 6h (00Z / 06Z / 12Z / 18Z) with ~2h operational latency
  const shifted = new Date(refDate.getTime() - 2 * 3600_000);
  const cyc = Math.floor(shifted.getUTCHours() / 6) * 6;
  const runDate = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), cyc));
  return {
    cycleLabel: `${String(cyc).padStart(2, '0')}Z`,
    modelRunIso: runDate.toISOString(),
  };
}

export const SPC_MESO_TABS: Array<{ id: SpcMesoTabId; label: string; shortLabel: string }> = [
  { id: 'surface', label: 'Surface Analysis', shortLabel: 'Surface' },
  { id: 'upperAir', label: 'Upper-Air Analysis', shortLabel: 'Upper-Air' },
  { id: 'thermo', label: 'Thermodynamics', shortLabel: 'Thermo' },
  { id: 'shear', label: 'Wind Shear', shortLabel: 'Shear' },
  { id: 'composite', label: 'Composite Indices', shortLabel: 'Composite' },
  { id: 'heavyRainWinter', label: 'Heavy Rain & Winter', shortLabel: 'Rain/Winter' },
  { id: 'beta', label: 'Beta / Experimental', shortLabel: 'Beta' },
];
