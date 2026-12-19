import type { HrdpsAuditClassification, HrdpsParameterAuditEntry, NwpLevelOption } from '../types';

export const HRDPS_DATAMART_BASE_URL = 'https://dd.weather.gc.ca/today/model_hrdps/continental/2.5km';

/**
 * Exact 28 isobaric levels published on continental HRDPS 2.5 km (MSC_HRDPS_*_ISBL_xxxx).
 * Levels outside this set (e.g. 825, 775, 725, 675, 625, 575, 525, 475, 425, 375, 325, 125, 30, 20, 10 mb)
 * are explicitly 'unavailable' rather than extrapolated.
 */
export const HRDPS_ISBL_LEVELS: readonly number[] = [
  1015, 1000, 985, 970, 950, 925, 900, 875, 850, 800, 750, 700,
  650, 600, 550, 500, 450, 400, 350, 300, 275, 250, 225, 200, 175, 150, 100, 50,
] as const;

/**
 * Dynamic upper-air fields (ABSV, VVEL) are only published on 5 mandatory isobaric levels on HRDPS.
 */
export const HRDPS_DYN_ISBL_LEVELS: readonly number[] = [1000, 850, 700, 500, 250] as const;

export const HRDPS_ACCUM_WINDOWS = ['1h', '2h', '3h', '6h', '12h', '24h', '48h', 'total'] as const;
export const HRDPS_UNAVAILABLE_ACCUM_WINDOWS = ['120h', '240h', '1w'] as const;

export const HRDPS_AUDIT_CATALOG: readonly HrdpsParameterAuditEntry[] = [
  // =========================================================================
  // 4.1 PRECIPITATION, RADAR/P-TYPE, SNOW & WINTER WEATHER
  // =========================================================================
  // 4.1.1 QPF & Convective Precip
  {
    id: '4.1.1-week-precip',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: '1 Week Precipitation',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: '168h (1 week) exceeds continental HRDPS 48h horizon -> unavailable on HRDPS; use GDPS/ECMWF/GFS.',
  },
  {
    id: '4.1.1-qpf-windows',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: 'Precipitation across accumulation windows (3h, 6h, 12h, 24h, 48h, Total; 120h/240h unavailable)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'APCP',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'slrQpf',
    subMode: 'total',
    wiredToMap: true,
    caveat: 'Raw cumulative APCP_Sfc starts at PT001H (PT000H = 0); 1h/3h/6h buckets + P(t2)-P(t1) delta up to 48h. 120h & 240h are unavailable on HRDPS.',
  },
  {
    id: '4.1.1-convective-precip',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: 'Convective Precipitation across accumulation windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'ACPCP',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'convectivePrecip',
    wiredToMap: true,
    caveat: 'Raw cumulative convective ACPCP_Sfc (PT001H–PT048H) with P(t2)-P(t1) period deltas; 120h/240h unavailable on HRDPS.',
  },
  {
    id: '4.1.1-period-accum-math',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: 'Period accumulation math A(t1, t2) = P(t2) - P(t1) / bucket verification',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'APCP / ACPCP / WEARN / WEAFR / WEAPE / WEASN',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'slrQpf',
    wiredToMap: true,
    caveat: 'HRDPS cumulative Sfc fields never reset across 00–48h; P(0) = 0 mm. Native -Accum1h/-Accum3h/-Accum6h buckets verified at t2.',
  },
  {
    id: '4.1.1-warm-cloud-depth',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: 'Warm Cloud Depth',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, HGT',
    levelToken: 'AGL-2m + ISBL_1015..0300',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    wiredToMap: false,
    caveat: 'Not raw on HRDPS; computable from LCL height to 0°C freezing level height using HRDPS 2m + 28-level ISBL TMP/HGT.',
  },
  {
    id: '4.1.1-pwat',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: 'PWAT (Precipitable Water)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'SPFH',
    levelToken: 'ISBL_1015..0100',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'pwatMoisture',
    wiredToMap: true,
    caveat: 'CWAT_EATM is cloud water only (not vapor PWAT); total-column PWAT integrates HRDPS SPFH across ISBL_1000..0100.',
  },
  {
    id: '4.1.1-pwat-anomaly',
    section: '4.1',
    subSection: '4.1.1',
    subSectionTitle: 'QPF & Convective Precip',
    name: 'PWAT Anomaly',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Requires NAEFS/ERA5/CFSR climatology baseline absent from HRDPS GRIB2.',
  },

  // 4.1.2 Rain, Freezing Rain, Sleet & Snow Depth
  {
    id: '4.1.2-rain',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'RAIN across windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'WEARN',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'rainAccum',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_WEARN_Sfc (also mirrored in WEonG); supports 1h/3h/6h buckets and cumulative P(t2)-P(t1) across 3h–48h/Total.',
  },
  {
    id: '4.1.2-fzra-fram',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'FREEZING RAIN [FRAM] across windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'WEAFR, TMP, UGRD, VGRD, PRATE',
    levelToken: 'Sfc + AGL-2m + AGL-10m',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'iceAccum',
    wiredToMap: true,
    caveat: 'FRAM radial ice accretion derived from raw HRDPS WEAFR_Sfc freezing rain liquid equivalent + 2m wet-bulb & 10m wind.',
  },
  {
    id: '4.1.2-fzra-qpf',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'FREEZING RAIN [QPF] across windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'WEAFR',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'iceAccum',
    subMode: 'qpf',
    wiredToMap: true,
    caveat: 'Raw liquid-equivalent freezing rain accumulation MSC_HRDPS_WEAFR_Sfc (mm) across PT001H–PT048H.',
  },
  {
    id: '4.1.2-sleet',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'SLEET across windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'WEAPE',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'icePelletsAccum',
    wiredToMap: true,
    caveat: 'Raw ice pellets / sleet liquid-equivalent accumulation MSC_HRDPS_WEAPE_Sfc (mm) across PT001H–PT048H.',
  },
  {
    id: '4.1.2-snow-depth',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'SNOW DEPTH',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'SNOD',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'snowDepth',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_SNOD_Sfc in meters (converted to cm * 100); valid PT000H–PT048H. SDEN_Sfc & SDWE_Sfc also raw.',
  },
  {
    id: '4.1.2-snow-depth-change',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'Snow Depth Change across windows (3h, 6h, 12h, 24h, 48h)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'SNOD',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'snowDepth',
    subMode: 'change6h',
    wiredToMap: true,
    caveat: 'Computable as SNOD(t2) - SNOD(t1) over 3h/6h/12h/24h/48h.',
  },
  {
    id: '4.1.2-snow-total-depth-change',
    section: '4.1',
    subSection: '4.1.2',
    subSectionTitle: 'Rain, Freezing Rain, Sleet & Snow Depth',
    name: 'Snowfall Total [Depth Change]',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'SNOD',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'snowDepth',
    subMode: 'positiveChange',
    wiredToMap: true,
    caveat: 'Sum of positive hourly/interval snow depth increases SNOD(t) - SNOD(0) (or positive increments) to filter compaction/melt.',
  },

  // 4.1.3 Snowfall & Snow Anomalies (Cobb strictly omitted)
  {
    id: '4.1.3-snow-kuchera',
    section: '4.1',
    subSection: '4.1.3',
    subSectionTitle: 'Snowfall & Snow Anomalies',
    name: 'SNOW [KUCHERA] across windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'WEASN, TMP, UGRD, VGRD',
    levelToken: 'Sfc + AGL-2m + ISBL_0925/0850/0700/0500',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'kucheraSlr',
    wiredToMap: true,
    caveat: 'Derived from raw HRDPS WEASN_Sfc snow water equivalent weighted by vertical max-T Kuchera SLR profile (Cobb SLR strictly omitted).',
  },
  {
    id: '4.1.3-snow-10-1',
    section: '4.1',
    subSection: '4.1.3',
    subSectionTitle: 'Snowfall & Snow Anomalies',
    name: 'SNOW [10:1] across windows (3h, 6h, 12h, 24h, 48h, Total)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'WEASN',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'snowTotals',
    wiredToMap: true,
    caveat: 'Fixed 10:1 ratio (1 cm per 1 mm) applied directly to raw HRDPS WEASN_Sfc snow liquid-equivalent delta P(t2)-P(t1).',
  },
  {
    id: '4.1.3-snow-density-swe',
    section: '4.1',
    subSection: '4.1.3',
    subSectionTitle: 'Snowfall & Snow Anomalies',
    name: 'Snow Liquid Equivalent (WEASN) & Snowpack Density / SWE (SDEN / SDWE)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'WEASN / SDEN / SDWE',
    levelToken: 'Sfc',
    accumulationRule: 'cumulative_delta',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'snowSweAccum',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_WEASN_Sfc (PT001H–PT048H), MSC_HRDPS_SDEN_Sfc (kg/m³), and MSC_HRDPS_SDWE_Sfc (mm SWE).',
  },
  {
    id: '4.1.3-snow-anomalies',
    section: '4.1',
    subSection: '4.1.3',
    subSectionTitle: 'Snowfall & Snow Anomalies',
    name: 'Snow Anomaly Suite (Subseasonal, Seasonal, Ensemble MME, Clustered Scenarios A–E)',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Deterministic 48h HRDPS lacks ensemble members, seasonal hindcasts, and 1991–2020 snow climatologies -> unavailable on HRDPS.',
  },

  // 4.1.4 Radar & Precipitation Type
  {
    id: '4.1.4-reflectivity',
    section: '4.1',
    subSection: '4.1.4',
    subSectionTitle: 'Radar & Precipitation Type',
    name: 'Reflectivity (Composite, 1km, 4km) & Composite Reflectivity',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Simulated radar reflectivity (REFC/REFD) is not published in continental MSC_HRDPS or WEonG GRIB2; use NOAA HRRR/MRMS or ECCC GeoMet radar.',
  },
  {
    id: '4.1.4-uh-tracks',
    section: '4.1',
    subSection: '4.1.4',
    subSectionTitle: 'Radar & Precipitation Type',
    name: '0–3 km UH Tracks (Updraft Helicity)',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Hourly max Updraft Helicity (MXUPHL) is a NOAA HRRR/RRFS CAM field not published on ECCC HRDPS GRIB2.',
  },
  {
    id: '4.1.4-categorical-ptype',
    section: '4.1',
    subSection: '4.1.4',
    subSectionTitle: 'Radar & Precipitation Type',
    name: 'Categorical Precipitation Type (PTYPE & WEonG Dominant / Secondary P-Type)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'PTYPE',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'ptypeComposite',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_PTYPE_Sfc plus WEonG PCPNTYPE_Sfc / DMNTPCPNTYPE_Sfc / SCNDPCPNTYPE_Sfc & PROBRA/PROBSN/PROBFZRA/PROBPL (PT001H–PT048H).',
  },
  {
    id: '4.1.4-ptype-composite-weong',
    section: '4.1',
    subSection: '4.1.4',
    subSectionTitle: 'Radar & Precipitation Type',
    name: 'P-Type Rain/Snow/Ice Pellets/Freezing Rain Probabilities & Intensity (WEonG)',
    classification: 'WEONG_RAW',
    stream: 'MSC_HRDPS-WEonG',
    gribVariable: 'DMNTPCPNTYPE / PROBPCPN / PROBRA / PROBSN / PROBFZRA / PROBPL / TPCPNINTSTI',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'ptypeComposite',
    subMode: 'weong',
    wiredToMap: true,
    caveat: 'MSC_HRDPS-WEonG starts at PT001H (PT000H explicitly unavailable).',
  },

  // 4.1.5 Freezing Levels, Banding, DGZ, Snow Squall, Lake Effect & Temp Layers
  {
    id: '4.1.5-zero-isotherms',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: '0°C Isotherms: 2m, 925 mb, 850 mb, 700 mb',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'TMP',
    levelToken: 'AGL-2m / ISBL_0925 / ISBL_0850 / ISBL_0700',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'sfcZeroIsotherm',
    wiredToMap: true,
    caveat: 'All 4 levels directly available on MSC_HRDPS PT000H–PT048H.',
  },
  {
    id: '4.1.5-highest-freezing-level',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: 'Highest Freezing Level / Snow-Level Height (WEonG HGTSNLVL)',
    classification: 'WEONG_RAW',
    stream: 'MSC_HRDPS-WEonG',
    gribVariable: 'HGTSNLVL',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'warmNoseFzl',
    wiredToMap: true,
    caveat: 'WEonG HGTSNLVL_Sfc provides snow-level height (PT001H–PT048H); full-column highest freezing level derived from ISBL TMP/HGT.',
  },
  {
    id: '4.1.5-wetbulb-layers',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: 'Max Wet-Bulb 2–9 kft AGL & Min Wet-Bulb 0–1 km AGL',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, RH, HGT',
    levelToken: 'ISBL_1015..0600 + HGT_Sfc',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    wiredToMap: false,
    caveat: 'Computable across HRDPS isobaric profile using Stull wet-bulb above HGT_Sfc terrain.',
  },
  {
    id: '4.1.5-epv-sepv',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: 'EPV & SEPV on layers (900–850, 850–800, 850–700, 800–750, 700–500, 600–550 mb)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, RH, UGRD, VGRD, HGT',
    levelToken: 'ISBL_0900..0500',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'epvFgen',
    wiredToMap: true,
    caveat: 'All layer endpoints (900, 850, 800, 750, 700, 600, 550, 500 mb) exist natively in HRDPS 28-level ISBL set.',
  },
  {
    id: '4.1.5-dgz-metrics',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: 'Dendritic Growth Zone (-12°C to -18°C / -20°C): RH, RH(Ice), Omega, OPRH, Depth',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, RH, HGT, VVEL',
    levelToken: 'ISBL_1000..0250',
    supportedPressureLevels: HRDPS_DYN_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'oprhDgz',
    wiredToMap: true,
    caveat: 'TMP/RH/HGT span 28 ISBL levels; VVEL (omega) exists only at 1000, 850, 700, 500, 250 mb on HRDPS.',
  },
  {
    id: '4.1.5-snow-squall-weong',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: 'Snow Squall Probability (PROBSNSQ) & Blowing Snow (BLSN / PROBBLSN)',
    classification: 'WEONG_RAW',
    stream: 'MSC_HRDPS-WEonG',
    gribVariable: 'PROBSNSQ / BLSN / PROBBLSN',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'snowSquallProb',
    wiredToMap: true,
    caveat: 'Native ECCC WEonG snow squall & blowing snow probability fields (PT001H–PT048H; PT000H unavailable).',
  },
  {
    id: '4.1.5-squall-lake-diagnostics',
    section: '4.1',
    subSection: '4.1.5',
    subSectionTitle: 'Freezing Levels, Banding, DGZ & Squall Diagnostics',
    name: 'Snow-Squall Lapse Rates, 0–2 km Wind, Lake-Effect ΔT (850/700 mb) & Temp-Layer Omega/RH',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, RH, UGRD, VGRD, WTMP, VVEL',
    levelToken: 'Sfc + AGL-2m/10m/40m/80m/120m + ISBL',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'snowSquallFgen',
    wiredToMap: true,
    caveat: 'Computable from HRDPS 2m/AGL & ISBL profiles; VVEL restricted to 5 ISBL levels.',
  },

  // 4.1.6 High-Resolution Southern Ontario Downscaling, Bourgouin & Lake-Effect Engine
  {
    id: '4.1.6-downscaling-bourgouin-lake',
    section: '4.1',
    subSection: '4.1.6',
    subSectionTitle: 'Southern Ontario 0.01° Downscaling, Bourgouin & Lake-Effect Engine',
    name: '0.01° Copernicus GLO-90 Downscaling, Bourgouin (2000) 20 m P-Type & Great Lakes Squall Band Engine',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, RH, UGRD, VGRD, HGT, WTMP, PRMSL',
    levelToken: 'AGL-2m/10m + ISBL_0925/0850/0700/0500',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    wiredToMap: false,
    caveat: 'Downstream physics engine consuming raw HRDPS inputs + external Copernicus GLO-90 DEM / Natural Earth 1:10m shorelines.',
  },

  // =========================================================================
  // 4.2 SURFACE, BOUNDARY LAYER, UPPER-AIR, ISENTROPIC & ANOMALIES
  // =========================================================================
  // 4.2.1 Surface & Boundary Layer Fields
  {
    id: '4.2.1-temp-2m',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '2m Temperature & 2m Dewpoint',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'TMP / DPT',
    levelToken: 'AGL-2m',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'tempDew2m',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_TMP_AGL-2m & DPT_AGL-2m (Kelvin -> °C) PT000H–PT048H.',
  },
  {
    id: '4.2.1-apparent-wchil',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '2m Apparent Temperature / Wind Chill (WCHIL_Sfc)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'WCHIL / Humidex',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'apparentTemp2m',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_WCHIL_Sfc (K -> °C) and Humidex_Sfc, plus Steadman apparent temperature fallback.',
  },
  {
    id: '4.2.1-temp-change-max-min',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '2m Temp Change (3h/6h/12h/24h) & 2m Tmax/Tmin (6h/12h/24h)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP',
    levelToken: 'AGL-2m',
    accumulationRule: 'cumulative_delta',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'tempChange2m',
    wiredToMap: true,
    caveat: '2m Temp Change computable from hourly MSC_HRDPS_TMP_AGL-2m snapshots across [t1, t2] where t1 >= 0.',
  },
  {
    id: '4.2.1-lowest-30mb-mean-t',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Lowest 30 mb Mean Temperature / Dewpoint / RH / Wind & Lowest 100 hPa Mixing Ratio',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, DEPR, RH, SPFH, UGRD, VGRD, PRMSL',
    levelToken: 'AGL-2m/10m + ISBL_0970',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'lowest30Temp',
    wiredToMap: true,
    caveat: 'Derived across surface (AGL-2m/10m) and ISBL_0970 boundary layer for 0–30 mb mean T, Td/RH, and Wind.',
  },
  {
    id: '4.2.1-wbgt',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Wet Bulb Globe Temperature (WBGT)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'WetBulbGlobeTemp',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'wbgt2m',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_WetBulbGlobeTemp_Sfc (K -> °C) published PT000H–PT048H.',
  },
  {
    id: '4.2.1-wind-10m-gusts',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '10m Wind, 10m Wind Gusts & Accumulated/Max 10m Gusts',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'UGRD / VGRD / WIND / GUST / GUST-Max',
    levelToken: 'AGL-10m',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'windSynoptic',
    wiredToMap: true,
    caveat: 'Raw UGRD/VGRD/GUST/GUST-Max/GUST-Min at AGL-10m (m/s -> km/h), plus WEonG GUST_Sfc (PT001H+).',
  },
  {
    id: '4.2.1-wind-40-80-120',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '40m / 80m / 120m AGL Wind Speed (Boundary Layer Hub Heights)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'UGRD / VGRD / WIND',
    levelToken: 'AGL-40m / AGL-80m / AGL-120m',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'wind80m',
    wiredToMap: true,
    caveat: 'Directly published raw on MSC_HRDPS at AGL-40m, AGL-80m, and AGL-120m (PT000H–PT048H).',
  },
  {
    id: '4.2.1-wind-100m',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '100m AGL Exact Wind Speed (Unavailable Raw on HRDPS)',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    gribVariable: 'UGRD / VGRD',
    levelToken: 'AGL-100m (absent)',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'HRDPS publishes raw 40m, 80m, and 120m AGL winds, NOT exact 100m AGL. Select 80m or 120m on HRDPS; exact 100m returns unavailable.',
  },
  {
    id: '4.2.1-mslp',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'MSLP (Mean Sea Level Pressure), MSLP Change (3h/6h/12h) & Run Minimum MSLP',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'PRMSL',
    levelToken: 'MSL',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'mslpWind',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_PRMSL_MSL (Pa -> hPa) PT000H–PT048H; change and run-min derived across forecast hours.',
  },
  {
    id: '4.2.1-2m-thermo',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: '2m Dewpoint Depression (DEPR), RH, Wet-Bulb, Theta-E, Mixing Ratio (SPFH)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'DEPR / RH / SPFH',
    levelToken: 'AGL-2m (SPFH also Sfc)',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'rhMulti',
    wiredToMap: true,
    caveat: 'DEPR_AGL-2m, RH_AGL-2m, and SPFH_AGL-2m/Sfc are raw; Wet-Bulb, Theta-E, Theta-E advection & RH(Ice) derived from raw fields.',
  },
  {
    id: '4.2.1-soil-moisture',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Near-Surface & Subsurface Soil Moisture (0–1 cm, 0–10 cm)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'SOILW / SOILVIC',
    levelToken: 'DBS-0-1cm / DBS-0-10cm / Sfc',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'soilMoisture',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_SOILW_DBS-0-1cm, SOILW_DBS-0-10cm, SOILVIC_Sfc, plus TSOIL_Sfc / TSOIL_DBS-0-10cm.',
  },
  {
    id: '4.2.1-visibility',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Visibility (WEonG VISIFG / VISLFG)',
    classification: 'WEONG_RAW',
    stream: 'MSC_HRDPS-WEonG',
    gribVariable: 'VISIFG / VISLFG',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 1,
    maxHour: 48,
    overlayKey: 'visBlowingSnow',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS-WEonG_VISIFG_Sfc / VISLFG_Sfc (meters -> km); starts at PT001H (PT000H unavailable).',
  },
  {
    id: '4.2.1-pbl-height',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Planetary Boundary Layer (PBL) Height',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'HPBL',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'pblHeight',
    wiredToMap: true,
    caveat: 'Raw MSC_HRDPS_HPBL_Sfc (m AGL) published PT000H–PT048H.',
  },
  {
    id: '4.2.1-bulk-ri-kinematics',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Bulk Richardson Number, Moisture Convergence, Sfc Frontogenesis & Surface Divergence',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, SPFH, UGRD, VGRD, HGT',
    levelToken: 'AGL-2m/10m + ISBL_0925 / 0850',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'bulkRichardson',
    wiredToMap: true,
    caveat: 'Bulk Ri (0–500 m / 0–1 km), Moisture Convergence, Sfc Frontogenesis & Surface Divergence derived directly on HRDPS native grid.',
  },
  {
    id: '4.2.1-radiation-fluxes',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Surface Heat & Radiation Fluxes (LHTFL, SHTFL, DLWRF, DSWRF, NLWRS, NSWRS) & TOA (ULWRF, USWRF, DSWRF)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'LHTFL / SHTFL / DLWRF / DSWRF / NLWRS / NSWRS / ULWRF / USWRF',
    levelToken: 'Sfc (Surface) & NTAT (TOA)',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'radiationFlux',
    wiredToMap: true,
    caveat: 'Surface upward LW/SW computable from DLWRF-NLWRS and DSWRF-NSWRS; TOA OLR (ULWRF_NTAT) & OSR (USWRF_NTAT) are raw.',
  },
  {
    id: '4.2.1-ir-brightness',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Simulated IR-Brightness Temperature',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'SBRTMP synthetic IR channel is not published on HRDPS GRIB2 (available on HRRR/GOES ABI Band 13); ULWRF_NTAT is radiative flux W/m².',
  },
  {
    id: '4.2.1-cloud-cover',
    section: '4.2',
    subSection: '4.2.1',
    subSectionTitle: 'Surface & Boundary Layer Fields',
    name: 'Cloud Cover: Total (TCDC_Sfc raw; High/Mid/Low unavailable raw)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'TCDC',
    levelToken: 'Sfc',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'cloudCover',
    wiredToMap: true,
    caveat: 'Total Cloud Cover TCDC_Sfc (%) is raw PT000H–PT048H; separate HCDC/MCDC/LCDC files are NOT published on HRDPS -> unavailable raw.',
  },

  // 4.2.2 Upper-Air, Dynamics, Layer Means, Tropopause, Isentropes & Anomalies
  {
    id: '4.2.2-isobaric-heights-t-wind-rh-td',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: 'Isobaric Heights, Temps, Winds, RH, Dewpoint & DEPR (1015–50 mb; 28 levels)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'HGT / TMP / UGRD / VGRD / WIND / WDIR / RH / DEPR / SPFH',
    levelToken: 'ISBL_1015..0050',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'upperAirAnalysis',
    wiredToMap: true,
    caveat: 'Available on 28 exact HRDPS ISBL levels (50–1015 mb). Missing levels (e.g. 10 mb, 125 mb, 325 mb, 425 mb) return unavailable.',
  },
  {
    id: '4.2.2-10mb-heights-wind',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: '10 mb Stratospheric Heights, Temps & Winds',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    levelToken: 'ISBL_0010 (absent)',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Continental HRDPS model top stops at 50 hPa (ISBL_0050); 10 mb is explicitly unavailable on HRDPS (use GFS/ECMWF/GDPS).',
  },
  {
    id: '4.2.2-height-tendency-500',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: '12 Hour 500 mb Height Tendency (ΔH)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'HGT',
    levelToken: 'ISBL_0500',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'cumulative_delta',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'heightChange500',
    wiredToMap: true,
    caveat: 'Computable as HGT(t) - HGT(t - Δh) across HRDPS 28 ISBL levels.',
  },
  {
    id: '4.2.2-abs-vorticity',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: 'Absolute Vorticity (1000, 850, 700, 500, 250 mb raw)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'ABSV',
    levelToken: 'ISBL_1000 / 0850 / 0700 / 0500 / 0250',
    supportedPressureLevels: HRDPS_DYN_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'absVortMulti',
    wiredToMap: true,
    caveat: 'Raw ABSV only published at 1000, 850, 700, 500, 250 mb on HRDPS; 200 mb or intermediate levels return unavailable.',
  },
  {
    id: '4.2.2-omega-vvel',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: 'Omega / Vertical Velocity (1000, 850, 700, 500, 250 mb raw)',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'VVEL',
    levelToken: 'ISBL_1000 / 0850 / 0700 / 0500 / 0250',
    supportedPressureLevels: HRDPS_DYN_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'omegaMulti',
    wiredToMap: true,
    caveat: 'Raw VVEL only published at 1000, 850, 700, 500, 250 mb on HRDPS; other levels return unavailable.',
  },
  {
    id: '4.2.2-thickness-isby',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: 'Critical Thicknesses: 1000–850, 1000–500, 850–700 mb',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'HGT',
    levelToken: 'ISBY-1000-850 / ISBY-1000-500 / ISBY-850-700',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'criticalThickness',
    wiredToMap: true,
    caveat: 'Directly published on MSC_HRDPS via ISBY layer tokens PT000H–PT048H.',
  },
  {
    id: '4.2.2-dynamics-derived',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: 'IVT, Rel Vorticity, Temp Advection, Frontogenesis, Divergence, Q-Vectors, DPVA, Okubo-Weiss, Layer Means & PV',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'HGT, TMP, UGRD, VGRD, SPFH, ABSV',
    levelToken: 'ISBL_1000..0100',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'qvecDpva',
    wiredToMap: true,
    caveat: 'Computable via horizontal/vertical operators on HRDPS native 28-level ISBL grids.',
  },
  {
    id: '4.2.2-tropopause-isentropic',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: 'Dynamic Tropopause (1.5 / 2.0 PVU) & Isentropic Levels (280K–330K)',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'PVU surfaces and 280K–330K isentropic GRIB2 levels are NOT published on continental HRDPS -> explicitly unavailable as raw HRDPS fields.',
  },
  {
    id: '4.2.2-anomalies',
    section: '4.2',
    subSection: '4.2.2',
    subSectionTitle: 'Upper-Air, Dynamics, Tropopause & Isentropes',
    name: '2m/Upper-Air Temp, Height, MSLP, Wind, 5d–16d Precip, Lapse Rate & HDW Anomalies',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: '48h deterministic HRDPS has no 5–16 day horizon or climatology baseline -> unavailable on HRDPS.',
  },

  // =========================================================================
  // 4.3 SEVERE CONVECTIVE, DIAGNOSTICS, TRENDS, RADAR, SATELLITE & PROFILES
  // =========================================================================
  // 4.3.1 Severe Convective Suite
  {
    id: '4.3.1-sbcape',
    section: '4.3',
    subSection: '4.3.1',
    subSectionTitle: 'Severe Convective Suite',
    name: 'Surface-Based CAPE (CAPE_Sfc), 500 mb Lifted Index (LFTX / MU-VT-LI), Showalter (SHWINX), SWEAT',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'CAPE / LFTX / MU-VT-LI / SHWINX / SWEAT',
    levelToken: 'Sfc / ISBL_0500',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'capeLapse',
    wiredToMap: true,
    caveat: 'CAPE_Sfc, LFTX_ISBL_0500, MU-VT-LI_ISBL_0500, SHWINX_ISBL_0500, and SWEAT_Sfc are raw PT000H–PT048H; MLCAPE/MUCAPE/DCAPE/CIN are derived.',
  },
  {
    id: '4.3.1-srh-shear',
    section: '4.3',
    subSection: '4.3.1',
    subSectionTitle: 'Severe Convective Suite',
    name: 'Storm-Relative Helicity (HLCY_Sfc), Vertical Wind Shear (VWSH_ETAL_6500) & WEonG TSTM Prob',
    classification: 'HRDPS_RAW',
    stream: 'MSC_HRDPS',
    gribVariable: 'HLCY / VWSH / PROBTSOCRNC',
    levelToken: 'Sfc / ETAL_6500',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    overlayKey: 'srhHelicity',
    wiredToMap: true,
    caveat: 'HLCY_Sfc (0–3 km SRH) and VWSH_ETAL_6500 are raw PT000H–PT048H; WEonG PROBTSOCRNC_Sfc starts PT001H.',
  },
  {
    id: '4.3.1-convective-derived',
    section: '4.3',
    subSection: '4.3.1',
    subSectionTitle: 'Severe Convective Suite',
    name: 'MLCAPE/MUCAPE/DCAPE, CIN, LCL/LFC/EL, Bunkers/Corfidi, EHI, SCP/STP, SHERBE & ERA5 Calibrated Severe Index',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, SPFH, UGRD, VGRD, HGT, CAPE, HLCY',
    levelToken: 'AGL-2m/10m + ISBL',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    wiredToMap: false,
    caveat: 'Derived sounding/composite engine from HRDPS 28-level vertical profiles; ERA5 logistic calibration uses external climatology coefficients.',
  },
  {
    id: '4.3.1-cam-uh',
    section: '4.3',
    subSection: '4.3.1',
    subSectionTitle: 'Severe Convective Suite',
    name: 'Explicit CAM Reflectivity & Updraft Helicity (2–5 km, 0–3 km, 0–2 km UH)',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Simulated reflectivity & UH swaths are NOAA HRRR/RRFS CAM products unavailable in ECCC HRDPS GRIB2.',
  },

  // 4.3.2 QG Forcing, Run-to-Run Model Trends & Heat Flux Maps
  {
    id: '4.3.2-qg-forcing-trends',
    section: '4.3',
    subSection: '4.3.2',
    subSectionTitle: 'QG Forcing, Run Trends & Stratospheric Heat Flux',
    name: 'QG Omega (Q-Vectors, Traditional, Sutcliffe-Trenberth) & Run-to-Run Model Trend Maps (500/850/MSLP/2m)',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'HGT, TMP, DPT, UGRD, VGRD, PRMSL, ABSV',
    levelToken: 'AGL-2m/10m + MSL + ISBL',
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    wiredToMap: false,
    caveat: 'QG forcing computable from HRDPS ISBL fields; run-to-run trends require comparing consecutive 6h cycles.',
  },
  {
    id: '4.3.2-strat-heat-flux',
    section: '4.3',
    subSection: '4.3.2',
    subSectionTitle: 'QG Forcing, Run Trends & Stratospheric Heat Flux',
    name: 'Stratospheric Heat Flux Maps: 100 hPa (HRDPS raw levels) vs 50/10 hPa (10 hPa unavailable)',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    levelToken: 'ISBL_0100 / 0050 available; ISBL_0010 absent',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Zonal-mean eddy heat flux requires global 100/50/10 hPa hemispheric domain; HRDPS is limited-area continental and lacks 10 hPa.',
  },

  // 4.3.3 Radar & Satellite Products
  {
    id: '4.3.3-radar-satellite-glm',
    section: '4.3',
    subSection: '4.3.3',
    subSectionTitle: 'Radar & Satellite Products',
    name: 'NEXRAD/ECCC Dual-Pol Radar (BR, BV, ZDR, CC, KDP, HCA), GOES ABI Bands 01–16 & GLM Lightning Blending',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Live sensor/observation feeds backed by existing NEXRAD AWS L2, ECCC GeoMet, MRMS, and GOES WMS adapters — not HRDPS GRIB2.',
  },

  // 4.3.4 Cross Sections, 3D Volumetric, Profiles, Meteograms & Hovmöller
  {
    id: '4.3.4-cross-sections-profiles',
    section: '4.3',
    subSection: '4.3.4',
    subSectionTitle: 'Cross Sections, Volumetric, Profiles & Hovmöller',
    name: 'A–B Cross Sections, Time-Height, Model Soundings/Hodographs & Meteograms',
    classification: 'DERIVED_OR_ENGINE',
    stream: 'Derived',
    gribVariable: 'TMP, DPT, RH, UGRD, VGRD, HGT, VVEL',
    levelToken: 'ISBL_1015..0050',
    supportedPressureLevels: HRDPS_ISBL_LEVELS,
    accumulationRule: 'instant',
    minHour: 0,
    maxHour: 48,
    wiredToMap: false,
    caveat: 'Computable from HRDPS 28-level ISBL profiles; existing point Hodograph & Meteogram views operational.',
  },
  {
    id: '4.3.4-tropical-hovmoller-sst',
    section: '4.3',
    subSection: '4.3.4',
    subSectionTitle: 'Cross Sections, Volumetric, Profiles & Hovmöller',
    name: '200/850 Zonal Wind Anomaly, 200 mb Velocity Potential, OLR Anomaly, Equatorial Waves & SST Anomaly',
    classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
    stream: 'External',
    accumulationRule: 'none',
    wiredToMap: false,
    caveat: 'Global tropical/subseasonal diagnostics unavailable on regional 48h HRDPS (note raw HRDPS WTMP_Sfc gives lake/coastal surface water temp).',
  },
];

export const HRDPS_AUDIT_SUMMARY: Record<HrdpsAuditClassification, number> = HRDPS_AUDIT_CATALOG.reduce(
  (acc, item) => {
    acc[item.classification] += 1;
    return acc;
  },
  {
    HRDPS_RAW: 0,
    WEONG_RAW: 0,
    DERIVED_OR_ENGINE: 0,
    EXTERNAL_OR_UNAVAILABLE_ON_HRDPS: 0,
  } as Record<HrdpsAuditClassification, number>
);

export interface HrdpsAvailabilityCheck {
  available: boolean;
  status: 'available' | 'unavailable';
  classification: HrdpsAuditClassification;
  reason?: string;
}

const WEONG_PRODUCTS = new Set([
  'visBlowingSnow',
  'blsnProb',
  'snowSquallProb',
  'warmNoseFzl',
  'spcFlightCat',
]);

const WEONG_PTYPE_SUBMODES = new Set(['weong', 'probSn', 'probFzra', 'probPl']);

const ACCUM_PRODUCTS = new Set([
  'slrQpf',
  'convectivePrecip',
  'rainAccum',
  'iceAccum',
  'icePelletsAccum',
  'snowSweAccum',
  'snowTotals',
  'kucheraSlr',
  'snow1h',
]);

const DYN_LEVEL_PRODUCTS = new Set(['absVortMulti', 'omegaMulti', 'layerMeanOmega']);

const ISBL_PRODUCTS = new Set([
  'upperAirAnalysis',
  'windSynoptic',
  'rhMulti',
  'absVortMulti',
  'omegaMulti',
  'thetaEMulti',
  'isoWindStream',
  'isoDewpoint',
  'heightChange500',
  'jet300',
  'fluidTrapping',
  'tempAdvection',
  'divMulti',
  'baroclinicZone',
]);

const SLAB_PRODUCTS = new Set([
  'criticalThickness',
  'qvecDpva',
  'fgen850700Tadv',
  'epvFgen',
  'multiFgen',
  'diffVortAdv',
  'pvAdv400250',
  'deepMoistConv',
  'layerMeanRh',
  'layerMeanOmega',
  'bulkShearMulti',
  'lapseRateMulti',
]);

const AGL_SLAB_PRODUCTS = new Set(['bulkShearMulti', 'lapseRateMulti']);
const AGL_SLAB_IDS = new Set(['agl_500m', 'agl_1km', 'agl_1_5km', 'agl_3km', 'agl_6km']);
const SFC_BOTTOM_SLAB_PRODUCTS = new Set(['multiFgen', 'bulkShearMulti', 'lapseRateMulti']);

const DERIVED_HRDPS_MAP_PRODUCTS = new Set([
  'tempChange2m',
  'tempMax2m',
  'tempMin2m',
  'lowest30Temp',
  'lowest30Wind',
  'lowest30Thermo',
  'thetaEMulti',
  'thetaEAdv2m',
  'sfcTempAdv',
  'mixingRatioSfc',
  'sfcConvergence',
  'sfcFgen',
  'spcSurfaceStream',
  'spcMoistureConv',
  'spcFlightCat',
  'bulkRichardson',
  'mslpChange',
  'mslpRunMin',
  'sleetZone',
  'warmNoseEnergy',
  'snowSquallFgen',
  'oprhDgz',
  'bulkShearBanding',
  'isoWindStream',
  'isoDewpoint',
  'heightChange500',
  'jet300',
  'fluidTrapping',
  'qvecDpva',
  'fgen850700Tadv',
  'epvFgen',
  'multiFgen',
  'tempAdvection',
  'diffVortAdv',
  'pvAdv400250',
  'divMulti',
  'deepMoistConv',
  'layerMeanRh',
  'layerMeanOmega',
  'baroclinicZone',
  'convectiveCin',
  'bulkShearMulti',
  'lapseRateMulti',
  'kIndexTotalTotals',
  'pwatMoisture',
  'spcLapseRates',
]);

const SUPPORTED_HRDPS_MAP_PRODUCTS = new Set([
  'tempDew2m',
  'apparentTemp2m',
  'dewpointDep2m',
  'wetBulb2m',
  'wbgt2m',
  'windSynoptic',
  'wind80m',
  'gustAccum10m',
  'mslpWind',
  'rhMulti',
  'slrQpf',
  'convectivePrecip',
  'rainAccum',
  'iceAccum',
  'icePelletsAccum',
  'snowSweAccum',
  'snowDensity',
  'snow1h',
  'snowTotals',
  'kucheraSlr',
  'snowDepth',
  'ptypeComposite',
  'sfcZeroIsotherm',
  'warmNoseFzl',
  'visBlowingSnow',
  'blsnProb',
  'snowSquallProb',
  'pblHeight',
  'cloudCover',
  'radiationFlux',
  'soilMoisture',
  'upperAirAnalysis',
  'absVortMulti',
  'omegaMulti',
  'criticalThickness',
  'capeLapse',
  'srhHelicity',
  ...DERIVED_HRDPS_MAP_PRODUCTS,
]);

export function isHrdpsMinHour1Product(
  productId: string | null | undefined,
  subMode = 'default',
): boolean {
  if (!productId) return false;
  if (WEONG_PRODUCTS.has(productId)) return true;
  if (productId === 'ptypeComposite') return true;
  if (ACCUM_PRODUCTS.has(productId) && subMode !== 'slr') return true;
  return false;
}

export function getHrdpsAllowedPressureLevels(productId: string): readonly number[] {
  return DYN_LEVEL_PRODUCTS.has(productId) ? HRDPS_DYN_ISBL_LEVELS : HRDPS_ISBL_LEVELS;
}

export function isHrdpsOptionAllowed(
  productId: string,
  kind: 'window' | 'subMode',
  optionId: string,
): boolean {
  if (kind === 'window' && (HRDPS_UNAVAILABLE_ACCUM_WINDOWS as readonly string[]).includes(optionId)) {
    return false;
  }
  if (kind === 'subMode') {
    if (productId === 'cloudCover' && optionId !== 'total') return false;
    if (productId === 'capeLapse' && optionId !== 'sb') return false;
    if (productId === 'convectiveCin' && optionId !== 'lcl') return false;
  }
  return true;
}

function snapToClosestNumber(target: number, allowed: readonly number[]): number {
  let best = allowed[0] ?? 850;
  let bestDiff = Infinity;
  for (const val of allowed) {
    const diff = Math.abs(val - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = val;
    }
  }
  return best;
}

export function normalizeHrdpsSelection(
  productId: string,
  level: NwpLevelOption,
  subMode: string,
): { level: NwpLevelOption; subMode: string } {
  let nextSubMode = subMode || 'default';
  if ((HRDPS_UNAVAILABLE_ACCUM_WINDOWS as readonly string[]).includes(nextSubMode)) {
    nextSubMode =
      productId === 'tempChange2m' || productId === 'tempMax2m' || productId === 'tempMin2m'
        ? '24h'
        : 'total';
  }
  if (productId === 'cloudCover' && !['default', 'total'].includes(nextSubMode)) {
    nextSubMode = 'total';
  }
  if (productId === 'capeLapse' && !['default', 'sb'].includes(nextSubMode)) {
    nextSubMode = 'sb';
  }
  if (productId === 'convectiveCin' && nextSubMode !== 'lcl') {
    nextSubMode = 'lcl';
  }

  let nextLevel: NwpLevelOption = level;
  if (productId === 'wind80m') {
    if (!['40', '80', '120'].includes(nextLevel)) nextLevel = '80';
  } else if (productId === 'bulkRichardson') {
    if (nextLevel !== 'agl_500m' && nextLevel !== 'agl_1km') nextLevel = 'agl_500m';
  } else if (productId === 'srhHelicity') {
    if (!['agl_500m', 'agl_1km', 'agl_3km'].includes(nextLevel)) nextLevel = 'agl_1km';
  } else if (ISBL_PRODUCTS.has(productId) && nextLevel !== 'sfc') {
    const allowed = getHrdpsAllowedPressureLevels(productId);
    const num = Number(nextLevel);
    nextLevel = String(snapToClosestNumber(Number.isFinite(num) ? num : 500, allowed));
  } else if (SLAB_PRODUCTS.has(productId)) {
    if (!(AGL_SLAB_PRODUCTS.has(productId) && AGL_SLAB_IDS.has(nextLevel))) {
      const allowed = getHrdpsAllowedPressureLevels(productId);
      const parts = nextLevel.split('_');
      const rawBot = parts[0];
      const rawTop = parts[1];
      const keepSfc = rawBot === 'sfc' && SFC_BOTTOM_SLAB_PRODUCTS.has(productId);
      const botTarget = Number(rawBot);
      const topTarget = Number(rawTop);
      const snappedTop = snapToClosestNumber(Number.isFinite(topTarget) ? topTarget : 500, allowed);
      if (keepSfc) {
        const safeTop = snappedTop >= 1000 ? allowed[allowed.indexOf(1000) + 1] ?? 850 : snappedTop;
        nextLevel = `sfc_${safeTop}`;
      } else {
        let snappedBot = snapToClosestNumber(Number.isFinite(botTarget) ? botTarget : 850, allowed);
        let safeTop = snappedTop;
        if (snappedBot <= safeTop) {
          const topIdx = allowed.indexOf(safeTop);
          const botIdx = allowed.indexOf(snappedBot);
          if (botIdx >= 0 && topIdx >= botIdx) {
            safeTop = allowed[Math.min(allowed.length - 1, botIdx + 1)] ?? safeTop;
          }
          if (snappedBot <= safeTop) {
            snappedBot = allowed[0] ?? 1000;
            safeTop = allowed[Math.min(allowed.length - 1, 1)] ?? 500;
          }
        }
        nextLevel = `${snappedBot}_${safeTop}`;
      }
    }
  }

  return { level: nextLevel, subMode: nextSubMode };
}

export function checkHrdpsQueryAvailability(
  productId: string,
  subMode = 'default',
  level = '850',
  hour = 0,
): HrdpsAvailabilityCheck {
  if (!Number.isInteger(hour) || hour < 0 || hour > 48) {
    return {
      available: false,
      status: 'unavailable',
      classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
      reason: `Forecast hour F${String(hour).padStart(2, '0')} exceeds continental HRDPS 0–48h horizon.`,
    };
  }

  if (!SUPPORTED_HRDPS_MAP_PRODUCTS.has(productId)) {
    const auditMatch = HRDPS_AUDIT_CATALOG.find((entry) => entry.overlayKey === productId);
    return {
      available: false,
      status: 'unavailable',
      classification: auditMatch?.classification || 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
      reason:
        auditMatch?.caveat ||
        `${productId} is not available as a native continental HRDPS 2.5 km GRIB2 product.`,
    };
  }

  if (hour === 0 && (WEONG_PRODUCTS.has(productId) || (productId === 'ptypeComposite' && WEONG_PTYPE_SUBMODES.has(subMode)))) {
    return {
      available: false,
      status: 'unavailable',
      classification: 'WEONG_RAW',
      reason: 'MSC_HRDPS-WEonG fields start at PT001H (F01) and are unavailable at PT000H (F00).',
    };
  }

  if (hour === 0 && ACCUM_PRODUCTS.has(productId) && subMode !== 'slr') {
    return {
      available: false,
      status: 'unavailable',
      classification: 'HRDPS_RAW',
      reason: 'HRDPS forecast precipitation & winter accumulation fields begin at PT001H (F01); F00 analysis has no accumulation.',
    };
  }

  if (productId === 'ptypeComposite' && hour === 0) {
    return {
      available: false,
      status: 'unavailable',
      classification: 'HRDPS_RAW',
      reason: 'HRDPS PTYPE_Sfc & WEonG precipitation type begin at PT001H (F01).',
    };
  }

  if (
    (ACCUM_PRODUCTS.has(productId) ||
      productId === 'snowDepth' ||
      productId === 'tempChange2m' ||
      productId === 'tempMax2m' ||
      productId === 'tempMin2m' ||
      productId === 'mslpChange' ||
      productId === 'heightChange500') &&
    (HRDPS_UNAVAILABLE_ACCUM_WINDOWS as readonly string[]).includes(subMode)
  ) {
    return {
      available: false,
      status: 'unavailable',
      classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
      reason: `Accumulation/trend window ${subMode} exceeds continental HRDPS 48h horizon and is unavailable.`,
    };
  }

  if (productId === 'cloudCover' && !['default', 'total'].includes(subMode)) {
    return {
      available: false,
      status: 'unavailable',
      classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
      reason: `HRDPS publishes total cloud cover (TCDC_Sfc) only; "${subMode}" cloud layer is unavailable on HRDPS.`,
    };
  }

  if (productId === 'capeLapse' && subMode !== 'default' && subMode !== 'sb') {
    return {
      available: false,
      status: 'unavailable',
      classification: 'DERIVED_OR_ENGINE',
      reason: `HRDPS publishes raw Surface-Based CAPE (CAPE_Sfc) only; ${subMode.toUpperCase()}CAPE is not raw in HRDPS GRIB2 (select SBCAPE).`,
    };
  }

  if (productId === 'convectiveCin' && subMode !== 'default' && subMode !== 'lcl') {
    return {
      available: false,
      status: 'unavailable',
      classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
      reason: 'Continental HRDPS GRIB2 does not publish raw CIN; switch to LCL Height (derived from 2m T & Td).',
    };
  }

  if (productId === 'wind80m') {
    const normalizedAgl = level === '850' ? '80' : level;
    if (!['40', '80', '120'].includes(normalizedAgl)) {
      return {
        available: false,
        status: 'unavailable',
        classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
        reason: `${normalizedAgl} m AGL wind is not published on HRDPS (only 10m, 40m, 80m, and 120m AGL are raw).`,
      };
    }
  }

  if (ISBL_PRODUCTS.has(productId) && level !== 'sfc') {
    const pNum = Number(level);
    if (!Number.isFinite(pNum)) {
      return {
        available: false,
        status: 'unavailable',
        classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
        reason: `Level "${level}" is not a valid HRDPS isobaric level.`,
      };
    }
    if (DYN_LEVEL_PRODUCTS.has(productId)) {
      if (!HRDPS_DYN_ISBL_LEVELS.includes(pNum)) {
        return {
          available: false,
          status: 'unavailable',
          classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
          reason: `HRDPS ${productId === 'absVortMulti' ? 'ABSV' : 'VVEL'} is only published at 1000, 850, 700, 500, and 250 mb (${pNum} mb unavailable).`,
        };
      }
    } else if (!HRDPS_ISBL_LEVELS.includes(pNum)) {
      return {
        available: false,
        status: 'unavailable',
        classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
        reason: `${pNum} mb is not published on continental HRDPS 2.5 km ISBL levels.`,
      };
    }
  }

  if (SLAB_PRODUCTS.has(productId)) {
    if (AGL_SLAB_PRODUCTS.has(productId) && AGL_SLAB_IDS.has(level)) {
      // Valid AGL depth preset
    } else {
      const parts = level.split('_');
      if (parts.length !== 2) {
        return {
          available: false,
          status: 'unavailable',
          classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
          reason: `Layer slab "${level}" is invalid for ${productId} on HRDPS.`,
        };
      }
      const [botStr, topStr] = parts;
      const validBot =
        botStr === 'sfc' && SFC_BOTTOM_SLAB_PRODUCTS.has(productId)
          ? true
          : /^\d{2,4}$/.test(botStr!) &&
            (DYN_LEVEL_PRODUCTS.has(productId)
              ? HRDPS_DYN_ISBL_LEVELS.includes(Number(botStr))
              : HRDPS_ISBL_LEVELS.includes(Number(botStr)));
      const validTop =
        /^\d{2,4}$/.test(topStr!) &&
        (DYN_LEVEL_PRODUCTS.has(productId)
          ? HRDPS_DYN_ISBL_LEVELS.includes(Number(topStr))
          : HRDPS_ISBL_LEVELS.includes(Number(topStr)));
      if (!validBot || !validTop) {
        return {
          available: false,
          status: 'unavailable',
          classification: 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
          reason: DYN_LEVEL_PRODUCTS.has(productId)
            ? `HRDPS VVEL layer slab ${level} must use 1000, 850, 700, 500, or 250 mb endpoints.`
            : `Layer slab ${level} contains levels unavailable on continental HRDPS 2.5 km.`,
        };
      }
    }
  }

  return {
    available: true,
    status: 'available',
    classification:
      WEONG_PRODUCTS.has(productId) || (productId === 'ptypeComposite' && WEONG_PTYPE_SUBMODES.has(subMode))
        ? 'WEONG_RAW'
        : DERIVED_HRDPS_MAP_PRODUCTS.has(productId)
          ? 'DERIVED_OR_ENGINE'
          : 'HRDPS_RAW',
  };
}
