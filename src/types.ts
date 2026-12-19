export type ThreatLevel = 'GREEN' | 'YELLOW' | 'RED';

export type ConfidenceLevel = 'Low' | 'Medium' | 'High';

export type TeleconnectionCode = 'AO' | 'EPO' | 'WPO' | 'NAO' | 'PNA' | 'EAMT';

export type TeleconnectionPhase =
  | 'Strongly Negative'
  | 'Negative'
  | 'Slightly Negative'
  | 'Neutral'
  | 'Slightly Positive'
  | 'Positive'
  | 'Strongly Positive';

export type PolarVortexState = 'Normal' | 'Stretched' | 'Displaced' | 'Split' | 'SSW Watch';

export type StormStatus = 'Monitoring' | 'Watch' | 'Advisory' | 'Active' | 'Archived';

export type FeedStatus = 'Live' | 'Fallback/Cached' | 'Unavailable';

export interface HourlyPoint {
  time: string;
  tempC: number;
  dewPointC: number;
  apparentTempC: number;
  wetBulbC: number;
  rh: number;
  precipProb: number;
  precipMmHr: number;
  snowCmHr: number;
  iceMmHr: number;
  precipType: string;
  slr: number;
  windKmh: number;
  windGustKmh: number;
  windDirDeg: number;
  temp850C: number;
  temp925C: number;
  visibilityKm: number;
}

export interface ClientSite {
  id: string;
  siteName: string;
  clientName: string;
  municipality: string;
  postalCode: string;
  address?: string;
  lat: number;
  lng: number;
  elevationM?: number;
  threatLevel: ThreatLevel;
  activeDirective: string;
  surfaceType?: string;
  slrBaseline: number;
  tempC: number;
  dewPointC: number;
  windKmh: number;
  windGustKmh: number;
  precipType: string;
  precipRateMmHr: number;
  snowAccum24hCm: number;
  iceAccum24hMm: number;
  hourlyForecast?: HourlyPoint[];
  updatedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  isDefaultBaseline?: boolean;
}

export interface SiteLog {
  id: string;
  siteId: string;
  action: string;
  threatLevel: ThreatLevel;
  directiveText: string;
  complianceNote?: string;
  operatorName: string;
  createdBy: string;
  createdAt?: unknown;
  timestampDisplay?: string;
}

export interface StormWatch {
  id: string;
  stormName: string;
  stormCode: string;
  dateWindow: string;
  peakImpactTime: string;
  confidence: ConfidenceLevel;
  expectedTrack: string;
  affectedRegions: string;
  status: StormStatus;
  threatLevel: ThreatLevel;
  createdBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TeleconnectionItem {
  code: TeleconnectionCode;
  name: string;
  observedValue: number;
  observedStatus: string;
  phase: TeleconnectionPhase;
  confidence: ConfidenceLevel;
  impactNote: string;
  customCommentary?: string;
  isManualOverride: boolean;
  feedSource: string;
  lastSyncedAt: string;
  updatedBy: string;
  updatedAt?: unknown;
}

export interface ZonalWindPoint {
  dayOffset: number;
  label: string;
  windMs: number;
  isForecast: boolean;
}

export interface OutlookState {
  pvState: PolarVortexState;
  pvCouplingNote: string;
  pvIsManualOverride: boolean;
  pvLastSyncedAt: string;
  pvZonalWindSeries: ZonalWindPoint[];
  mjoPhase: number;
  mjoAmplitude: number;
  mjoTrajectory: string;
  mjoPatternNote: string;
  mjoIsManualOverride: boolean;
  mjoLastSyncedAt: string;
  feedNotes: string;
  lastGlobalSyncAt: string;
  updatedBy: string;
  updatedAt?: unknown;
}

export interface HighwayCamera {
  id: string;
  highway: string;
  location: string;
  direction: string;
  lat: number;
  lng: number;
  imageUrl: string;
  status: string;
  roadCondition: string;
  updatedAt: string;
}

export type RoadIntensityLevel = 0 | 1 | 2 | 3 | 4 | 5;

export interface RoadHazardAssessment {
  type: string;
  level: RoadIntensityLevel;
  value: number | null;
  unit: string;
  treatedLevel?: RoadIntensityLevel;
}

export interface RoadHourlyForecastPoint {
  hour: number;
  intensity: RoadIntensityLevel;
}

export interface RoadConditionSegment {
  id: string;
  source?: '511' | 'model' | 'live' | 'fallback';
  corridor: string;
  roadClass?: string;
  locationDescription?: string;
  condition: string;
  conditions?: string[];
  intensity: RoadIntensityLevel;
  intensityLabel: string;
  severity: ThreatLevel;
  visibility: string;
  drifting?: string | null;
  region?: string;
  lastUpdated?: string;
  weatherSummary?: string;
  temperatureC?: number;
  hazards?: RoadHazardAssessment[];
  closureProbability?: number;
  hourlyTimeline?: RoadHourlyForecastPoint[];
  coords: [number, number][];
}

export interface RoadIncident {
  id: string;
  title: string;
  roadway: string;
  description: string;
  severity: ThreatLevel;
  isFullClosure: boolean;
  lat: number;
  lng: number;
}

export type AppView = 'home' | 'map' | 'meteogram' | 'outlook';

export type RadarNetwork = 'ECCC' | 'NEXRAD';

export type RadarViewMode = 'mosaic' | 'single';

export type RadarTiltDeg = 0.5 | 0.9 | 1.3 | 1.8 | 2.4 | 3.1 | 4.0;

export type RadarScopeProductId =
  | 'BREF'
  | 'CREF'
  | 'RSNO'
  | 'RRAI'
  | 'BVEL'
  | 'SRV'
  | 'AZSHEAR'
  | 'SW'
  | 'CC'
  | 'ZDR'
  | 'KDP'
  | 'HCA'
  | 'VIL'
  | 'EET'
  | 'OHP';

export type RadarMosaicProduct =
  | 'REFLECTIVITY'
  | 'CREF'
  | 'RSNO'
  | 'RRAI'
  | 'PTYPE'
  | 'EET';

export type RadarCompositeProduct =
  | 'REFLECTIVITY'
  | 'VELOCITY'
  | 'CC'
  | 'ZDR'
  | 'PTYPE';

export type RadarProductKey =
  | 'CAPPI_SNOW'
  | 'CAPPI_RAIN'
  | 'DPQPE_SNOW'
  | 'DPQPE_RAIN'
  | 'DPQPE_ACCUM24'
  | 'NEXRAD_BREF'
  | 'NEXRAD_BVEL'
  | 'NEXRAD_CC'
  | 'NEXRAD_ZDR'
  | 'NEXRAD_BDHC'
  | 'RIDGE_BREF';

export type RadarDecoderBadge =
  | 'Live 250m Polar'
  | 'Decoder Offline — Using 1km WMS/MRMS';

export interface PolarSweepPayload {
  available: boolean;
  stationId: string;
  network: RadarNetwork;
  product: RadarScopeProductId;
  tiltDeg: number;
  actualElevDeg: number;
  iso: string;
  unit: string;
  source: FeedStatus;
  decoderMode: RadarDecoderBadge;
  radarLat: number;
  radarLng: number;
  elevationM: number;
  firstGateM: number;
  gateSizeM: number;
  numGates: number;
  numAzimuths: number;
  azimuthStepDeg: number;
  minVal: number;
  maxVal: number;
  dataB64: string;
  paletteRgba: number[];
  hcaLabels?: string[];
  reason?: string;
}

export interface RadarCursorInspection {
  lat: number;
  lng: number;
  stationId: string;
  stationName: string;
  product: RadarScopeProductId | RadarMosaicProduct;
  productLabel: string;
  valueDisplay: string;
  rawValue: number | null;
  unit: string;
  tiltDeg: number;
  actualElevDeg: number;
  rangeKm: number;
  azimuthDeg: number;
  beamHeightAglM: number;
  beamHeightAglFt: number;
  sourceLabel: string;
  isPinned: boolean;
}

export interface RadarProductMeta {
  key: RadarProductKey;
  label: string;
  shortLabel: string;
  description: string;
}

export interface RadarStationInfo {
  id: string;
  legacyId?: string;
  name: string;
  region: string;
  network: RadarNetwork;
  band: string;
  lat: number;
  lng: number;
  elevationM?: number;
  bounds?: [[number, number], [number, number]];
  products: RadarProductKey[];
  status?: FeedStatus;
  latestVolumeKey?: string;
  latestVolumeIso?: string;
}

export interface RadarScanFrame {
  id: string;
  iso: string;
  displayLocal: string;
  displayUtc: string;
  archive: 'today' | 'yesterday' | 'ridge' | 'opengeo' | 'aws-l2';
  imageUrl: string;
  overlayUrl?: string;
  wmsLayer?: string;
  volumeKey?: string;
}

export interface RadarTimelineInfo {
  status: FeedStatus;
  anchorIso: string;
  providers: {
    geomet: FeedStatus;
    mrms: FeedStatus;
    iem: FeedStatus;
    nexradAws: FeedStatus;
  };
  decoder: {
    configured: boolean;
    hasExternalUrl: boolean;
    status: RadarDecoderBadge;
    urlSummary: string;
  };
  geometTimes: string[];
  mrmsTimes: string[];
  mrmsPtypeTimes: string[];
}

export interface EcccWeatherAlert {
  id: string;
  code: string;
  type: 'warning' | 'watch' | 'advisory' | 'statement';
  title: string;
  shortTitle: string;
  area: string;
  province: string;
  riskColour: string;
  issuedAt: string;
  expiresAt: string;
  description: string;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: unknown;
  };
}

export type NwpModelId =
  // Global Deterministic
  | 'ecmwf'
  | 'ecmwf_aifs'
  | 'gfs'
  | 'gdps'
  | 'icon'
  | 'ukmet'
  | 'jma'
  | 'arpege'
  // Regional
  | 'rdps'
  | 'nbm'
  // Convection-Allowing (CAMs)
  | 'hrdps'
  | 'hrrr'
  | 'rrfs'
  // Ensembles
  | 'eps'
  | 'gefs'
  | 'cmce'
  | 'icon_eps'
  | 'mogreps_g'
  // Realtime Analysis & Satellite
  | 'rtma'
  | 'mrms'
  | 'goes_sat'
  | 'nohrsc'
  | 'ims_ice'
  | 'ostia_sst';

export type ModelCategoryId = 'global' | 'regional' | 'cam' | 'ensemble' | 'realtime';

export type ModelSourceKind = 'Live API' | 'Derived' | 'Fallback';

export type SpcMesoTabId =
  | 'surface'
  | 'upperAir'
  | 'thermo'
  | 'shear'
  | 'composite'
  | 'heavyRainWinter'
  | 'beta';

export interface ModelCatalogEntry {
  id: NwpModelId;
  badge: string;
  name: string;
  subtitle: string;
  category: ModelCategoryId;
  resolutionLabel: string;
  cyclePattern: '6h' | '12h' | '1h' | 'realtime' | 'daily';
  maxHour: number;
  stepHours: number;
  providerLabel: string;
  defaultSourceKind: ModelSourceKind;
  openMeteoModel?: string;
  openMeteoEnsembleModel?: string;
  geometPrefix?: 'HRDPS_2.5km_' | 'RDPS_10km_' | 'GDPS_15km_';
  defaultProductOverride?: string;
}

export interface ModelRunMeta {
  id: NwpModelId;
  badge: string;
  name: string;
  category: ModelCategoryId;
  resolutionLabel: string;
  cycleLabel: string;
  modelRunIso: string;
  gribRunIso?: string;
  maxHour: number;
  stepHours: number;
  sourceKind: ModelSourceKind;
  providerLabel: string;
}

export interface HodographLevel {
  pressureMb: number;
  heightAglM: number;
  tempC: number;
  dewPointC: number;
  windDirDeg: number;
  windKt: number;
  uKt: number;
  vKt: number;
}

export interface HodographPayload {
  lat: number;
  lng: number;
  model: NwpModelId;
  modelLabel: string;
  validIso: string;
  forecastHour: number;
  sourceKind: ModelSourceKind;
  levels: HodographLevel[];
  bunkersRight: { uKt: number; vKt: number; dirDeg: number; spdKt: number };
  bunkersLeft: { uKt: number; vKt: number; dirDeg: number; spdKt: number };
  corfidiUp: { uKt: number; vKt: number; dirDeg: number; spdKt: number };
  corfidiDown: { uKt: number; vKt: number; dirDeg: number; spdKt: number };
  srh01: number;
  srh03: number;
  effSrh: number;
  shear01Kt: number;
  shear06Kt: number;
  effShearKt: number;
  effInflowBaseM: number;
  effInflowTopM: number;
  sbcape: number;
  mlcape: number;
  stpEff: number;
  scp: number;
}

export type NwpLevelOption = string;

export type NwpControlMode = 'none' | 'single' | 'layer';

export interface SavedOverlayBundle {
  id: string;
  name: string;
  description?: string;
  model?: NwpModelId;
  nwpProduct: string | null;
  level?: NwpLevelOption;
  subMode?: string;
  overlays: string[];
  isDefault?: boolean;
  createdAt: string;
}

export type VectorRenderMode = 'barbs' | 'streamlines' | 'stormMotion' | 'corfidi';

export type HrdpsAuditClassification =
  | 'HRDPS_RAW'
  | 'WEONG_RAW'
  | 'DERIVED_OR_ENGINE'
  | 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS';

export type HrdpsStreamKind = 'MSC_HRDPS' | 'MSC_HRDPS-WEonG' | 'Derived' | 'External';

export type HrdpsAccumulationRule = 'instant' | 'cumulative_delta' | 'interval_bucket' | 'none';

export interface HrdpsParameterAuditEntry {
  id: string;
  section: '4.1' | '4.2' | '4.3';
  subSection: string;
  subSectionTitle: string;
  name: string;
  classification: HrdpsAuditClassification;
  stream: HrdpsStreamKind;
  gribVariable?: string;
  levelToken?: string;
  supportedPressureLevels?: readonly number[];
  accumulationRule: HrdpsAccumulationRule;
  minHour?: number;
  maxHour?: number;
  overlayKey?: string;
  subMode?: string;
  wiredToMap: boolean;
  caveat: string;
}

export interface GridFieldProvenance {
  stream: HrdpsStreamKind;
  rawVariables: string[];
  rawLevels: string[];
  accumulationWindow?: string;
  accumulationRule?: HrdpsAccumulationRule;
  isDerived: boolean;
  classification: HrdpsAuditClassification;
  note?: string;
}

export interface GridField2D {
  width: number;
  height: number;
  lats: number[];
  lngs: number[];
  values: number[];
  unit: string;
  missingValue: number;
  provenance: GridFieldProvenance;
}

export type NwpNumericSeries = number[] | Float32Array<ArrayBuffer>;

export interface NwpGridResponse {
  model: NwpModelId;
  modelLabel: string;
  resolutionLabel: string;
  source: FeedStatus;
  sourceKind?: ModelSourceKind;
  cycleLabel?: string;
  modelRunIso: string;
  validIso: string;
  forecastHour: number;
  productId: string;
  level: string;
  title: string;
  description: string;
  unit: string;
  rows: number;
  cols: number;
  lats: number[];
  lngs: number[];
  /** Flattened [row * cols + col] values, row 0 = southmost, row N-1 = northmost */
  values: NwpNumericSeries;
  /** Optional per-cell precipitation intensity used only to style categorical precipitation type. */
  intensityValues?: NwpNumericSeries;
  minVal: number;
  maxVal: number;
  missingValue?: number;
  unavailable?: boolean;
  reason?: string;
  provenance?: GridFieldProvenance;
  /** Optional secondary contour overlay (e.g. geopotential height dam or 0C isotherm) */
  contourValues?: NwpNumericSeries;
  contourLabel?: string;
  contourUnit?: string;
  contourStep?: number;
  contourLevels?: number[];
  contourMin?: number;
  contourMax?: number;
  contourSmoothPasses?: number;
  contourWeight?: number;
  contourColor?: string;
  contourSolid?: boolean;
  contourLabelColor?: string;
  highlightContour?: number;
  highlightContourLabel?: string;
  highlightContourColor?: string;
  /** Optional tertiary contour (e.g. 925mb 0C isotherm or 1300m thickness) */
  auxContourValues?: NwpNumericSeries;
  auxHighlightValue?: number;
  auxHighlightLabel?: string;
  auxHighlightColor?: string;
  auxHighlightWeight?: number;
  /** Wind vector components (km/h) for meteorological wind barbs / streamlines */
  windU?: NwpNumericSeries;
  windV?: NwpNumericSeries;
  windLevelLabel?: string;
  vectorMode?: VectorRenderMode;
  secondaryWindU?: NwpNumericSeries;
  secondaryWindV?: NwpNumericSeries;
  secondaryWindColor?: string;
  secondaryWindLabel?: string;
  wmsOverlay?: {
    url: string;
    layers: string;
    tileUrlTemplate?: string;
    opacity?: number;
  };
  colorScale:
    | 'thermal'
    | 'thermalUpper'
    | 'fgen'
    | 'snow'
    | 'ice'
    | 'divergence'
    | 'wind'
    | 'vorticity'
    | 'moisture'
    | 'visibility'
    | 'cape'
    | 'epv'
    | 'omega'
    | 'banding'
    | 'fzl'
    | 'cloud'
    | 'ptype'
    | 'spcCape'
    | 'spcHelicity'
    | 'spcComposite'
    | 'flightCat'
    | 'sst'
    | 'goesIr';
  legendStops: Array<{ value: string; subLabel?: string; color: string; pct?: number; highlight?: boolean }>;
}

export type MesonetNetwork = 'ECCC' | 'NWS' | 'RWIS' | 'TEMPEST';

export interface MesonetStationObs {
  id: string;
  name: string;
  network: MesonetNetwork;
  region: string;
  lat: number;
  lng: number;
  elevationM: number;
  tempC: number | null;
  dewPointC: number | null;
  rh: number | null;
  windKmh: number | null;
  windGustKmh: number | null;
  windDirDeg: number | null;
  mslpHpa: number | null;
  visibilityKm: number | null;
  presentWx: string;
  precip1hMm: number | null;
  roadTempC?: number | null;
  observedAt: string;
  isLive: boolean;
}

export interface MesonetHistoryPoint {
  time: string;
  tempC: number | null;
  dewPointC: number | null;
  windKmh: number | null;
  windGustKmh: number | null;
  mslpHpa: number | null;
  precipMm: number | null;
  visibilityKm: number | null;
}

export interface MesonetPlotFields {
  temp: boolean;
  dewPoint: boolean;
  windBarb: boolean;
  mslp: boolean;
  wx: boolean;
}

export type PlowRecencyBucket = '<4h' | '4-12h' | '12-24h';

export interface PlowVehicle {
  id: string;
  unitCode: string;
  sector: string;
  corridor: string;
  operator: 'MTO 511' | 'Toronto PlowTO' | 'Regional Ops';
  vehicleType: 'Echelon Plow' | 'Wing Plow + Salter' | 'Liquid Brine Anti-Icer' | 'Municipal Plow';
  status: 'Active Route' | 'Salting' | 'Patrol' | 'Deadhead';
  recencyBucket: PlowRecencyBucket;
  minutesSincePass: number;
  speedKmh: number;
  spreadRate: string;
  lat: number;
  lng: number;
  routeCoords: [number, number][];
  updatedAt: string;
}

export interface PowerOutageCluster {
  id: string;
  utility: 'Hydro One' | 'Toronto Hydro' | 'Alectra Utilities' | 'Hydro Ottawa';
  municipality: string;
  area: string;
  customersAffected: number;
  crewStatus: 'Crew On Site' | 'Crew Dispatched' | 'En Route' | 'Assessing Damage';
  cause: string;
  etr: string;
  severity: ThreatLevel;
  lat: number;
  lng: number;
  polygon: [number, number][];
  updatedAt: string;
}

