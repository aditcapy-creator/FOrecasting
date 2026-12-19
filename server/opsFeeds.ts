import type {
  FeedStatus,
  MesonetHistoryPoint,
  MesonetStationObs,
  PlowVehicle,
  PowerOutageCluster,
} from '../src/types';

interface CachedData<T> {
  ts: number;
  data: T;
}

const surfaceCache: { entry: CachedData<{ source: FeedStatus; stations: MesonetStationObs[]; networks: string[] }> | null } = {
  entry: null,
};
const SURFACE_TTL_MS = 2 * 60 * 1000;

const stationHistoryCache = new Map<string, CachedData<{ source: FeedStatus; points: MesonetHistoryPoint[] }>>();

const ICAO_METAR_STATIONS: Array<{
  id: string;
  name: string;
  network: 'ECCC' | 'NWS';
  region: string;
  lat: number;
  lng: number;
  elevM: number;
}> = [
  { id: 'CYYZ', name: 'Toronto Pearson Intl', network: 'ECCC', region: 'GTA West', lat: 43.6777, lng: -79.6248, elevM: 173 },
  { id: 'CYTZ', name: 'Billy Bishop Toronto Island', network: 'ECCC', region: 'Toronto Waterfront', lat: 43.6275, lng: -79.3962, elevM: 76 },
  { id: 'CYHM', name: 'Hamilton Munro Intl', network: 'ECCC', region: 'Golden Horseshoe', lat: 43.1736, lng: -79.935, elevM: 238 },
  { id: 'CYKF', name: 'Region of Waterloo Intl', network: 'ECCC', region: 'Kitchener-Waterloo', lat: 43.4608, lng: -80.3786, elevM: 322 },
  { id: 'CYXU', name: 'London Intl Airport', network: 'ECCC', region: 'Southwestern ON', lat: 43.0356, lng: -81.1539, elevM: 278 },
  { id: 'CYQG', name: 'Windsor Intl Airport', network: 'ECCC', region: 'Essex / SW ON', lat: 42.2756, lng: -82.9556, elevM: 190 },
  { id: 'CYQA', name: 'Muskoka Airport', network: 'ECCC', region: 'Muskoka Snowbelt', lat: 44.9747, lng: -79.3033, elevM: 282 },
  { id: 'CYVV', name: 'Wiarton Airport', network: 'ECCC', region: 'Bruce Peninsula', lat: 44.7458, lng: -81.1072, elevM: 222 },
  { id: 'CYGK', name: 'Kingston Norman Rogers', network: 'ECCC', region: 'Eastern ON', lat: 44.2253, lng: -76.5969, elevM: 93 },
  { id: 'CYOW', name: 'Ottawa Macdonald-Cartier', network: 'ECCC', region: 'Ottawa Valley', lat: 45.3225, lng: -75.6692, elevM: 114 },
  { id: 'KBUF', name: 'Buffalo Niagara Intl, NY', network: 'NWS', region: 'WNY / Niagara', lat: 42.9405, lng: -78.7322, elevM: 221 },
  { id: 'KROC', name: 'Greater Rochester, NY', network: 'NWS', region: 'Lake Ontario S', lat: 43.1189, lng: -77.6724, elevM: 170 },
  { id: 'KART', name: 'Watertown Intl, NY', network: 'NWS', region: 'Tug Hill / E Lake ON', lat: 43.9919, lng: -76.0217, elevM: 99 },
  { id: 'KDTW', name: 'Detroit Metro Wayne, MI', network: 'NWS', region: 'SE Michigan', lat: 42.2124, lng: -83.3534, elevM: 197 },
  { id: 'KPTK', name: 'Oakland County Pontiac, MI', network: 'NWS', region: 'SE Michigan N', lat: 42.6655, lng: -83.4185, elevM: 299 },
  { id: 'KERI', name: 'Erie Intl Tom Ridge, PA', network: 'NWS', region: 'Lake Erie S', lat: 42.0831, lng: -80.1739, elevM: 223 },
  { id: 'KCLE', name: 'Cleveland Hopkins, OH', network: 'NWS', region: 'NE Ohio', lat: 41.4117, lng: -81.8498, elevM: 241 },
  { id: 'KAPN', name: 'Alpena County Regional, MI', network: 'NWS', region: 'Lake Huron W', lat: 45.0781, lng: -83.5603, elevM: 210 },
];

function stnPresToMslp(stnPresHpa: number, elevM: number, tempC: number | null): number {
  const tk = (tempC ?? 0) + 273.15;
  const clampedElev = Math.max(0, Math.min(1500, elevM));
  const mslp = stnPresHpa * Math.pow(1 - (0.0065 * clampedElev) / (tk + 0.0065 * clampedElev), -5.257);
  return Number(mslp.toFixed(1));
}

function calcDewPointC(tempC: number, rh: number): number {
  const a = 17.625;
  const b = 243.04;
  const alpha = Math.log(Math.max(5, Math.min(100, rh)) / 100) + (a * tempC) / (b + tempC);
  return Number(((b * alpha) / (a - alpha)).toFixed(1));
}

async function fetchNwsSingleStation(meta: (typeof ICAO_METAR_STATIONS)[number]): Promise<MesonetStationObs | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(`https://api.weather.gov/stations/${meta.id}/observations/latest`, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'FOT-Meteorological-Services/1.0 (ops@fotmeteo.ca)',
        Accept: 'application/geo+json',
      },
    });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      properties?: {
        timestamp?: string;
        textDescription?: string;
        temperature?: { value: number | null };
        dewpoint?: { value: number | null };
        relativeHumidity?: { value: number | null };
        windSpeed?: { value: number | null }; // km/h in NWS GeoJSON
        windGust?: { value: number | null };
        windDirection?: { value: number | null };
        barometricPressure?: { value: number | null }; // Pa
        seaLevelPressure?: { value: number | null }; // Pa
        visibility?: { value: number | null }; // m
        precipitationLastHour?: { value: number | null }; // m or mm depending on unitCode
      };
    };
    const p = json.properties;
    if (!p) return null;

    const tempC = typeof p.temperature?.value === 'number' ? Number(p.temperature.value.toFixed(1)) : null;
    const dewPointC = typeof p.dewpoint?.value === 'number' ? Number(p.dewpoint.value.toFixed(1)) : null;
    const rh = typeof p.relativeHumidity?.value === 'number' ? Math.round(p.relativeHumidity.value) : null;
    const windKmh = typeof p.windSpeed?.value === 'number' ? Math.round(p.windSpeed.value) : null;
    const windGustKmh = typeof p.windGust?.value === 'number' ? Math.round(p.windGust.value) : null;
    const windDirDeg = typeof p.windDirection?.value === 'number' ? Math.round(p.windDirection.value) : null;

    let mslpHpa: number | null = null;
    if (typeof p.seaLevelPressure?.value === 'number') {
      mslpHpa = Number((p.seaLevelPressure.value / 100).toFixed(1));
    } else if (typeof p.barometricPressure?.value === 'number') {
      mslpHpa = Number((p.barometricPressure.value / 100).toFixed(1));
    }

    const visibilityKm =
      typeof p.visibility?.value === 'number' ? Number((p.visibility.value / 1000).toFixed(1)) : null;

    return {
      id: meta.id,
      name: meta.name,
      network: meta.network,
      region: meta.region,
      lat: meta.lat,
      lng: meta.lng,
      elevationM: meta.elevM,
      tempC,
      dewPointC,
      rh,
      windKmh,
      windGustKmh,
      windDirDeg,
      mslpHpa,
      visibilityKm,
      presentWx: p.textDescription || 'Clear',
      precip1hMm:
        typeof p.precipitationLastHour?.value === 'number'
          ? Number((p.precipitationLastHour.value * 1000).toFixed(1))
          : 0,
      observedAt: p.timestamp || new Date().toISOString(),
      isLive: true,
    };
  } catch {
    return null;
  }
}

function decodeMetarWx(wxString?: string | null, cover?: string | null): string {
  const raw = (wxString || '').trim().toUpperCase();
  if (!raw) {
    if (cover === 'OVC') return 'Overcast';
    if (cover === 'BKN') return 'Mostly Cloudy';
    if (cover === 'SCT') return 'Partly Cloudy';
    return 'Clear';
  }
  if (raw.includes('FZRA') || raw.includes('FZDZ')) return 'Freezing Rain';
  if (raw.includes('PL') || raw.includes('PE')) return 'Ice Pellets';
  if (raw.includes('BLSN')) return 'Blowing Snow';
  if (raw.includes('+SN')) return 'Heavy Snow';
  if (raw.includes('-SN')) return 'Light Snow';
  if (raw.includes('SN')) return 'Snow';
  if (raw.includes('TS')) return 'Thunderstorm';
  if (raw.includes('+RA')) return 'Heavy Rain';
  if (raw.includes('-RA') || raw.includes('DZ')) return 'Light Rain';
  if (raw.includes('RA')) return 'Rain';
  if (raw.includes('FG') || raw.includes('BR')) return raw.includes('FG') ? 'Fog' : 'Mist / Haze';
  return raw;
}

interface AwcMetarRow {
  icaoId?: string;
  name?: string;
  lat?: number;
  lon?: number;
  elev?: number;
  temp?: number | null;
  dewp?: number | null;
  wdir?: number | string | null;
  wspd?: number | null;
  wgst?: number | null;
  visib?: number | string | null;
  slp?: number | null;
  altim?: number | null;
  wxString?: string | null;
  cover?: string | null;
  reportTime?: string;
  obsTime?: number;
}

async function fetchAwcMetarBbox(bbox: string): Promise<AwcMetarRow[]> {
  try {
    const resp = await fetch(
      `https://aviationweather.gov/api/data/metar?bbox=${encodeURIComponent(bbox)}&format=json&hours=2`,
      {
        signal: AbortSignal.timeout(7000),
        headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
      }
    );
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data) ? (data as AwcMetarRow[]) : [];
  } catch {
    return [];
  }
}

async function fetchAwcMetarStations(): Promise<MesonetStationObs[]> {
  // Split North America into East & West halves so AWC's 400-row cap yields ~700+ live stations
  const [eastRows, westRows] = await Promise.all([
    fetchAwcMetarBbox('34,-92,58,-54'),
    fetchAwcMetarBbox('34,-128,60,-92'),
  ]);

  const out: MesonetStationObs[] = [];
  const seen = new Set<string>();

  for (const row of [...eastRows, ...westRows]) {
    const id = String(row.icaoId || '').trim().toUpperCase();
    if (!id || seen.has(id)) continue;
    const lat = Number(row.lat);
    const lng = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const tempC = typeof row.temp === 'number' && Number.isFinite(row.temp) ? Number(row.temp.toFixed(1)) : null;
    const dewPointC =
      typeof row.dewp === 'number' && Number.isFinite(row.dewp) ? Number(row.dewp.toFixed(1)) : null;
    if (tempC === null && dewPointC === null) continue;

    let rh: number | null = null;
    if (tempC !== null && dewPointC !== null) {
      const es = Math.exp((17.625 * tempC) / (243.04 + tempC));
      const e = Math.exp((17.625 * dewPointC) / (243.04 + dewPointC));
      rh = Math.max(5, Math.min(100, Math.round((e / es) * 100)));
    }

    const wdirNum = typeof row.wdir === 'number' ? row.wdir : Number(row.wdir);
    const windDirDeg = Number.isFinite(wdirNum) ? Math.round(wdirNum) : null;
    const windKmh =
      typeof row.wspd === 'number' && Number.isFinite(row.wspd) ? Math.round(row.wspd * 1.852) : null;
    const windGustKmh =
      typeof row.wgst === 'number' && Number.isFinite(row.wgst) ? Math.round(row.wgst * 1.852) : null;

    const elevM = typeof row.elev === 'number' && Number.isFinite(row.elev) ? Math.round(row.elev) : 180;
    let mslpHpa: number | null = null;
    if (typeof row.slp === 'number' && Number.isFinite(row.slp) && row.slp > 850) {
      mslpHpa = Number(row.slp.toFixed(1));
    } else if (typeof row.altim === 'number' && Number.isFinite(row.altim) && row.altim > 850) {
      mslpHpa = Number(row.altim.toFixed(1));
    }

    let visibilityKm: number | null = null;
    if (typeof row.visib === 'number' && Number.isFinite(row.visib)) {
      visibilityKm = Number((row.visib * 1.60934).toFixed(1));
    } else if (typeof row.visib === 'string') {
      const cleaned = parseFloat(row.visib.replace('+', ''));
      if (Number.isFinite(cleaned)) {
        visibilityKm = Number((cleaned * 1.60934).toFixed(1));
      }
    }

    const name = String(row.name || id).trim();
    const isCanada = id.startsWith('C') || name.endsWith(', CA');
    const observedAt =
      row.reportTime ||
      (typeof row.obsTime === 'number' ? new Date(row.obsTime * 1000).toISOString() : new Date().toISOString());

    seen.add(id);
    out.push({
      id,
      name,
      network: isCanada ? 'ECCC' : 'NWS',
      region: isCanada ? 'Canada METAR' : 'US ASOS / AWOS',
      lat: Number(lat.toFixed(4)),
      lng: Number(lng.toFixed(4)),
      elevationM: elevM,
      tempC,
      dewPointC,
      rh,
      windKmh,
      windGustKmh,
      windDirDeg,
      mslpHpa,
      visibilityKm,
      presentWx: decodeMetarWx(row.wxString, row.cover),
      precip1hMm: 0,
      observedAt,
      isLive: true,
    });
  }

  return out;
}

async function fetchEcccSwobStations(): Promise<MesonetStationObs[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(
      'https://api.weather.gc.ca/collections/swob-realtime/items?bbox=-125.0,41.5,-56.0,60.0&limit=400&sortby=-date_tm-value&f=json',
      {
        signal: controller.signal,
        headers: { 'User-Agent': 'FOT-Meteorological-Services/1.0' },
      }
    );
    clearTimeout(timeout);
    if (!resp.ok) return [];

    const json = (await resp.json()) as {
      features?: Array<{
        id?: string;
        geometry?: { coordinates?: [number, number, number?] };
        properties?: Record<string, unknown>;
      }>;
    };

    const byId = new Map<string, MesonetStationObs>();
    for (const f of json.features || []) {
      const coords = f.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      const elevM = Math.round(Number(coords[2] ?? 180));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const p = f.properties || {};
      const idMatch = String(f.id || '').match(/-([A-Z0-9]{3,5})-/);
      const stnId = String(p['icao_stn_id-value'] || idMatch?.[1] || f.id || '').toUpperCase();
      if (!stnId || byId.has(stnId)) continue;

      const tempC = typeof p.air_temp === 'number' ? Number(p.air_temp.toFixed(1)) : null;
      const rh = typeof p.rel_hum === 'number' ? Math.round(p.rel_hum) : null;
      const dewPointC =
        typeof p.dwpt_temp === 'number'
          ? Number(p.dwpt_temp.toFixed(1))
          : tempC !== null && rh !== null
          ? calcDewPointC(tempC, rh)
          : null;

      if (tempC === null) continue;

      const windKmh =
        typeof p.avg_wnd_spd_10m_pst1mt === 'number'
          ? Math.round(p.avg_wnd_spd_10m_pst1mt)
          : typeof p.avg_wnd_spd_10m_pst10mt === 'number'
          ? Math.round(p.avg_wnd_spd_10m_pst10mt)
          : null;
      const windDirDeg =
        typeof p.avg_wnd_dir_10m_pst1mt === 'number'
          ? Math.round(p.avg_wnd_dir_10m_pst1mt)
          : typeof p.avg_wnd_dir_10m_pst10mt === 'number'
          ? Math.round(p.avg_wnd_dir_10m_pst10mt)
          : null;
      const windGustKmh =
        typeof p.max_wnd_spd_10m_pst1mt === 'number'
          ? Math.round(p.max_wnd_spd_10m_pst1mt)
          : null;

      let mslpHpa: number | null = null;
      if (typeof p.mslp === 'number') mslpHpa = Number(p.mslp.toFixed(1));
      else if (typeof p.stn_pres === 'number') mslpHpa = stnPresToMslp(p.stn_pres, elevM, tempC);

      const precip1hMm =
        typeof p.pcpn_amt_pst1hr === 'number' ? Number(p.pcpn_amt_pst1hr.toFixed(1)) : 0;

      const rawName = String(p['stn_nam-value'] || stnId);
      const niceName = rawName
        .toLowerCase()
        .replace(/\b\w/g, (ch) => ch.toUpperCase());

      byId.set(stnId, {
        id: stnId,
        name: niceName,
        network: 'ECCC',
        region: 'ECCC SWOB-ML Canada',
        lat: Number(lat.toFixed(4)),
        lng: Number(lng.toFixed(4)),
        elevationM: elevM,
        tempC,
        dewPointC,
        rh,
        windKmh,
        windGustKmh,
        windDirDeg,
        mslpHpa,
        visibilityKm: null,
        presentWx: precip1hMm > 0.2 ? (tempC <= 1 ? 'Light Snow' : 'Rain') : 'Observed',
        precip1hMm,
        observedAt: String(p['date_tm-value'] || new Date().toISOString()),
        isLive: true,
      });

      if (byId.size >= 240) break;
    }
    return Array.from(byId.values());
  } catch {
    return [];
  }
}

async function fetchOptionalTempestOrRwis(): Promise<MesonetStationObs[]> {
  const extra: MesonetStationObs[] = [];
  const rwisUrl = (process.env.MTO_RWIS_FEED_URL || '').trim();
  const tempestToken = (process.env.TEMPEST_TOKEN || '').trim();
  const tempestStations = (process.env.TEMPEST_STATION_IDS || '').trim();

  if (rwisUrl) {
    try {
      const resp = await fetch(rwisUrl, { signal: AbortSignal.timeout(4500) });
      if (resp.ok) {
        const arr = (await resp.json()) as Array<Record<string, unknown>>;
        if (Array.isArray(arr)) {
          arr.slice(0, 30).forEach((s, idx) => {
            const lat = Number(s.lat ?? s.latitude);
            const lng = Number(s.lng ?? s.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
            extra.push({
              id: String(s.id || `RWIS-${idx}`),
              name: String(s.name || `MTO RWIS ${idx + 1}`),
              network: 'RWIS',
              region: 'MTO Highway RWIS',
              lat,
              lng,
              elevationM: Number(s.elevationM ?? 200),
              tempC: typeof s.tempC === 'number' ? s.tempC : null,
              dewPointC: typeof s.dewPointC === 'number' ? s.dewPointC : null,
              rh: typeof s.rh === 'number' ? s.rh : null,
              windKmh: typeof s.windKmh === 'number' ? s.windKmh : null,
              windGustKmh: typeof s.windGustKmh === 'number' ? s.windGustKmh : null,
              windDirDeg: typeof s.windDirDeg === 'number' ? s.windDirDeg : null,
              mslpHpa: typeof s.mslpHpa === 'number' ? s.mslpHpa : null,
              visibilityKm: typeof s.visibilityKm === 'number' ? s.visibilityKm : null,
              presentWx: String(s.presentWx || 'RWIS Sensor'),
              precip1hMm: typeof s.precip1hMm === 'number' ? s.precip1hMm : 0,
              roadTempC: typeof s.roadTempC === 'number' ? s.roadTempC : null,
              observedAt: String(s.observedAt || new Date().toISOString()),
              isLive: true,
            });
          });
        }
      }
    } catch {
      // Optional feed timeout ignored
    }
  }

  if (tempestToken && tempestStations) {
    const ids = tempestStations.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
    await Promise.all(
      ids.map(async (sid) => {
        try {
          const resp = await fetch(
            `https://swd.weatherflow.com/swd/rest/observations/station/${encodeURIComponent(sid)}?token=${encodeURIComponent(tempestToken)}`,
            { signal: AbortSignal.timeout(4500) }
          );
          if (!resp.ok) return;
          const j = (await resp.json()) as {
            station_name?: string;
            latitude?: number;
            longitude?: number;
            elevation?: number;
            obs?: Array<Record<string, number>>;
          };
          const ob = j.obs?.[0];
          if (!ob || typeof j.latitude !== 'number' || typeof j.longitude !== 'number') return;
          extra.push({
            id: `TMP-${sid}`,
            name: j.station_name || `Tempest ${sid}`,
            network: 'TEMPEST',
            region: 'Tempest Mesonet',
            lat: j.latitude,
            lng: j.longitude,
            elevationM: Math.round(j.elevation ?? 150),
            tempC: typeof ob.air_temperature === 'number' ? Number(ob.air_temperature.toFixed(1)) : null,
            dewPointC: typeof ob.dew_point === 'number' ? Number(ob.dew_point.toFixed(1)) : null,
            rh: typeof ob.relative_humidity === 'number' ? Math.round(ob.relative_humidity) : null,
            windKmh: typeof ob.wind_avg === 'number' ? Math.round(ob.wind_avg * 3.6) : null,
            windGustKmh: typeof ob.wind_gust === 'number' ? Math.round(ob.wind_gust * 3.6) : null,
            windDirDeg: typeof ob.wind_direction === 'number' ? Math.round(ob.wind_direction) : null,
            mslpHpa: typeof ob.sea_level_pressure === 'number' ? Number(ob.sea_level_pressure.toFixed(1)) : null,
            visibilityKm: null,
            presentWx: 'Tempest Personal',
            precip1hMm: typeof ob.precip_accum_last_1hr === 'number' ? Number(ob.precip_accum_last_1hr.toFixed(1)) : 0,
            observedAt: ob.timestamp ? new Date(ob.timestamp * 1000).toISOString() : new Date().toISOString(),
            isLive: true,
          });
        } catch {
          // Optional Tempest station failed
        }
      })
    );
  }

  return extra;
}

function getFallbackMesonetStations(): MesonetStationObs[] {
  const now = new Date().toISOString();
  return [
    { id: 'CYYZ', name: 'Toronto Pearson Intl', network: 'ECCC', region: 'GTA West', lat: 43.6777, lng: -79.6248, elevationM: 173, tempC: -1.4, dewPointC: -3.2, rh: 88, windKmh: 28, windGustKmh: 42, windDirDeg: 245, mslpHpa: 1011.8, visibilityKm: 4.8, presentWx: 'Light Snow', precip1hMm: 0.6, observedAt: now, isLive: false },
    { id: 'CYHM', name: 'Hamilton Munro Intl', network: 'ECCC', region: 'Golden Horseshoe', lat: 43.1736, lng: -79.935, elevationM: 238, tempC: -0.6, dewPointC: -2.1, rh: 90, windKmh: 31, windGustKmh: 46, windDirDeg: 250, mslpHpa: 1011.2, visibilityKm: 6.4, presentWx: 'Mixed / Flurries', precip1hMm: 0.4, observedAt: now, isLive: false },
    { id: 'CTUX', name: 'Uxbridge West', network: 'ECCC', region: 'York / Durham Ridge', lat: 44.0982, lng: -79.1636, elevationM: 322, tempC: -2.8, dewPointC: -4.1, rh: 91, windKmh: 24, windGustKmh: 38, windDirDeg: 280, mslpHpa: 1010.5, visibilityKm: 2.4, presentWx: 'Snow', precip1hMm: 1.1, observedAt: now, isLive: false },
    { id: 'KBUF', name: 'Buffalo Niagara Intl, NY', network: 'NWS', region: 'WNY / Niagara', lat: 42.9405, lng: -78.7322, elevationM: 221, tempC: 0.4, dewPointC: -1.8, rh: 85, windKmh: 35, windGustKmh: 52, windDirDeg: 240, mslpHpa: 1012.4, visibilityKm: 11.2, presentWx: 'Overcast', precip1hMm: 0.2, observedAt: now, isLive: false },
    { id: 'KDTW', name: 'Detroit Metro Wayne, MI', network: 'NWS', region: 'SE Michigan', lat: 42.2124, lng: -83.3534, elevationM: 197, tempC: -2.1, dewPointC: -4.6, rh: 83, windKmh: 29, windGustKmh: 41, windDirDeg: 290, mslpHpa: 1014.1, visibilityKm: 16.0, presentWx: 'Mostly Cloudy', precip1hMm: 0, observedAt: now, isLive: false },
    { id: 'RWIS-400', name: 'MTO Hwy 400 Barrie South', network: 'RWIS', region: 'Simcoe Snowbelt', lat: 44.342, lng: -79.685, elevationM: 256, tempC: -3.4, dewPointC: -4.5, rh: 92, windKmh: 34, windGustKmh: 50, windDirDeg: 305, mslpHpa: 1009.8, visibilityKm: 1.2, presentWx: 'Blowing Snow', precip1hMm: 1.8, roadTempC: -2.9, observedAt: now, isLive: false },
  ];
}

export async function getSurfaceObservations(forceRefresh = false): Promise<{
  source: FeedStatus;
  stations: MesonetStationObs[];
  networks: string[];
}> {
  if (!forceRefresh && surfaceCache.entry && Date.now() - surfaceCache.entry.ts < SURFACE_TTL_MS) {
    return surfaceCache.entry.data;
  }

  const [awcMetars, swobStations, extraStations] = await Promise.all([
    fetchAwcMetarStations(),
    fetchEcccSwobStations(),
    fetchOptionalTempestOrRwis(),
  ]);

  // Fall back to direct NWS API for core ICAO airports only if AWC bulk feed returned nothing
  const nwsFallbackResults =
    awcMetars.length === 0
      ? await Promise.all(ICAO_METAR_STATIONS.map((m) => fetchNwsSingleStation(m)))
      : [];

  const map = new Map<string, MesonetStationObs>();
  // Prefer ICAO METARs first (they include visibility & presentWx), then add SWOB-ML stations
  for (const st of awcMetars) {
    map.set(st.id, st);
  }
  for (const st of nwsFallbackResults) {
    if (st && !map.has(st.id)) map.set(st.id, st);
  }
  for (const st of swobStations) {
    if (!map.has(st.id)) {
      map.set(st.id, st);
    }
  }
  for (const st of extraStations) {
    map.set(st.id, st);
  }

  const liveStations = Array.from(map.values());
  if (liveStations.length > 0) {
    const networks = Array.from(new Set(liveStations.map((s) => s.network)));
    const payload = {
      source: 'Live' as FeedStatus,
      stations: liveStations,
      networks,
    };
    surfaceCache.entry = { ts: Date.now(), data: payload };
    return payload;
  }

  const fallback = getFallbackMesonetStations();
  return {
    source: 'Fallback/Cached',
    stations: fallback,
    networks: ['ECCC', 'NWS', 'RWIS'],
  };
}

export async function getStationHistory(
  stationId: string,
  lat: number,
  lng: number
): Promise<{ source: FeedStatus; points: MesonetHistoryPoint[] }> {
  const key = `${stationId}:${lat.toFixed(2)},${lng.toFixed(2)}`;
  const cached = stationHistoryCache.get(key);
  if (cached && Date.now() - cached.ts < 3 * 60 * 1000) {
    return cached.data;
  }

  // Try NWS/METAR observation history first for 4-letter ICAO IDs
  if (/^[CK][A-Z]{3}$/.test(stationId)) {
    try {
      const resp = await fetch(
        `https://api.weather.gov/stations/${encodeURIComponent(stationId)}/observations?limit=30`,
        {
          signal: AbortSignal.timeout(5500),
          headers: {
            'User-Agent': 'FOT-Meteorological-Services/1.0',
            Accept: 'application/geo+json',
          },
        }
      );
      if (resp.ok) {
        const j = (await resp.json()) as {
          features?: Array<{
            properties?: {
              timestamp?: string;
              temperature?: { value: number | null };
              dewpoint?: { value: number | null };
              windSpeed?: { value: number | null };
              windGust?: { value: number | null };
              barometricPressure?: { value: number | null };
              seaLevelPressure?: { value: number | null };
              visibility?: { value: number | null };
              precipitationLastHour?: { value: number | null };
            };
          }>;
        };
        const pts: MesonetHistoryPoint[] = (j.features || [])
          .map((f): MesonetHistoryPoint | null => {
            const p = f.properties;
            if (!p?.timestamp) return null;
            const presPa = p.seaLevelPressure?.value ?? p.barometricPressure?.value;
            return {
              time: p.timestamp,
              tempC: typeof p.temperature?.value === 'number' ? Number(p.temperature.value.toFixed(1)) : null,
              dewPointC: typeof p.dewpoint?.value === 'number' ? Number(p.dewpoint.value.toFixed(1)) : null,
              windKmh: typeof p.windSpeed?.value === 'number' ? Math.round(p.windSpeed.value) : null,
              windGustKmh: typeof p.windGust?.value === 'number' ? Math.round(p.windGust.value) : null,
              mslpHpa: typeof presPa === 'number' ? Number((presPa / 100).toFixed(1)) : null,
              precipMm:
                typeof p.precipitationLastHour?.value === 'number'
                  ? Number((p.precipitationLastHour.value * 1000).toFixed(1))
                  : 0,
              visibilityKm:
                typeof p.visibility?.value === 'number' ? Number((p.visibility.value / 1000).toFixed(1)) : null,
            };
          })
          .filter((x): x is MesonetHistoryPoint => x !== null && x.tempC !== null)
          .reverse();

        if (pts.length >= 3) {
          const out = { source: 'Live' as FeedStatus, points: pts };
          stationHistoryCache.set(key, { ts: Date.now(), data: out });
          return out;
        }
      }
    } catch {
      // Fallback to Open-Meteo past 24h
    }
  }

  // Fallback / SWOB-ML supplement using Open-Meteo past_hours=24 at the exact station lat/lng
  try {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', lat.toFixed(4));
    url.searchParams.set('longitude', lng.toFixed(4));
    url.searchParams.set('past_hours', '24');
    url.searchParams.set('forecast_hours', '1');
    url.searchParams.set('wind_speed_unit', 'kmh');
    url.searchParams.set(
      'hourly',
      'temperature_2m,dew_point_2m,wind_speed_10m,wind_gusts_10m,pressure_msl,precipitation,visibility'
    );
    const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(5000) });
    if (resp.ok) {
      const json = (await resp.json()) as {
        hourly?: {
          time: string[];
          temperature_2m: number[];
          dew_point_2m: number[];
          wind_speed_10m: number[];
          wind_gusts_10m: number[];
          pressure_msl: number[];
          precipitation: number[];
          visibility: number[];
        };
      };
      const h = json.hourly;
      if (h && Array.isArray(h.time)) {
        const pts: MesonetHistoryPoint[] = h.time.map((t, idx) => ({
          time: t.endsWith('Z') ? t : `${t}:00Z`,
          tempC: Number((h.temperature_2m?.[idx] ?? 0).toFixed(1)),
          dewPointC: Number((h.dew_point_2m?.[idx] ?? -2).toFixed(1)),
          windKmh: Math.round(h.wind_speed_10m?.[idx] ?? 15),
          windGustKmh: Math.round(h.wind_gusts_10m?.[idx] ?? 24),
          mslpHpa: Number((h.pressure_msl?.[idx] ?? 1013).toFixed(1)),
          precipMm: Number((h.precipitation?.[idx] ?? 0).toFixed(1)),
          visibilityKm: Number(((h.visibility?.[idx] ?? 16000) / 1000).toFixed(1)),
        }));
        const out = { source: 'Fallback/Cached' as FeedStatus, points: pts };
        stationHistoryCache.set(key, { ts: Date.now(), data: out });
        return out;
      }
    }
  } catch {
    // Deterministic fallback series below
  }

  const now = new Date();
  now.setMinutes(0, 0, 0);
  const pts: MesonetHistoryPoint[] = [];
  for (let i = 18; i >= 0; i--) {
    const t = new Date(now.getTime() - i * 3600_000);
    const wave = Math.sin(i * 0.35);
    pts.push({
      time: t.toISOString(),
      tempC: Number((-2.1 + wave * 1.4).toFixed(1)),
      dewPointC: Number((-4.2 + wave * 1.1).toFixed(1)),
      windKmh: Math.round(24 + Math.cos(i * 0.4) * 8),
      windGustKmh: Math.round(36 + Math.cos(i * 0.4) * 11),
      mslpHpa: Number((1014.5 - (18 - i) * 0.25).toFixed(1)),
      precipMm: i < 6 ? Number((0.4 + Math.max(0, wave) * 0.5).toFixed(1)) : 0,
      visibilityKm: i < 6 ? 4.2 : 14.0,
    });
  }
  return { source: 'Fallback/Cached', points: pts };
}

export async function getPlowActivity(): Promise<{ source: FeedStatus; vehicles: PlowVehicle[] }> {
  const apiKey = (process.env.ONTARIO_511_API_KEY || '').trim();
  const plowToUrl = (process.env.PLOWTO_FEED_URL || '').trim();
  const checkedAt = new Date().toISOString();

  if (apiKey) {
    try {
      const resp = await fetch(
        `https://511on.ca/api/v2/get/trackmyplow?format=json&key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(6500), headers: { Accept: 'application/json' } }
      );
      if (resp.ok) {
        const raw = (await resp.json()) as Array<Record<string, unknown>>;
        if (Array.isArray(raw) && raw.length > 0) {
          const vehicles: PlowVehicle[] = [];
          raw.slice(0, 120).forEach((v, idx) => {
            const lat = Number(v.Latitude ?? v.lat);
            const lng = Number(v.Longitude ?? v.lng);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
            vehicles.push({
              id: String(v.Id ?? `mto-plow-${idx}`),
              unitCode: String(v.TruckName ?? v.VehicleId ?? `MTO-${100 + idx}`),
              sector: String(v.Area ?? v.Region ?? 'Ontario Corridor'),
              corridor: String(v.Highway ?? v.RoadwayName ?? 'Ontario Highway'),
              operator: 'MTO 511',
              vehicleType: 'Wing Plow + Salter',
              status: 'Active Route',
              recencyBucket: '<4h',
              minutesSincePass: 18,
              speedKmh: Math.round(Number(v.Speed ?? 52)),
              spreadRate: '130 kg/lane-km NaCl',
              lat,
              lng,
              routeCoords: [
                [lat - 0.03, lng - 0.04],
                [lat, lng],
                [lat + 0.03, lng + 0.04],
              ],
              updatedAt: checkedAt,
            });
          });
          if (vehicles.length > 0) return { source: 'Live', vehicles };
        }
      }
    } catch {
      // Fall through to PlowTO or operational fallback
    }
  }

  if (plowToUrl) {
    try {
      const resp = await fetch(plowToUrl, { signal: AbortSignal.timeout(5500) });
      if (resp.ok) {
        const json = (await resp.json()) as { features?: Array<{ geometry?: { coordinates?: [number, number] }; properties?: Record<string, unknown> }> };
        if (Array.isArray(json.features) && json.features.length > 0) {
          const vehicles: PlowVehicle[] = json.features.slice(0, 80).map((f, idx) => {
            const lng = f.geometry?.coordinates?.[0] ?? -79.38;
            const lat = f.geometry?.coordinates?.[1] ?? 43.65;
            const p = f.properties || {};
            return {
              id: `plowto-${idx}`,
              unitCode: String(p.vehicle_id || `TO-PLW-${idx + 1}`),
              sector: String(p.ward || 'Toronto Municipal'),
              corridor: String(p.road || 'Arterial Network'),
              operator: 'Toronto PlowTO',
              vehicleType: 'Municipal Plow',
              status: 'Active Route',
              recencyBucket: '<4h',
              minutesSincePass: 25,
              speedKmh: 38,
              spreadRate: 'Pre-wet Brine + Salt',
              lat,
              lng,
              routeCoords: [
                [lat - 0.012, lng - 0.015],
                [lat, lng],
                [lat + 0.012, lng + 0.015],
              ],
              updatedAt: checkedAt,
            };
          });
          return { source: 'Live', vehicles };
        }
      }
    } catch {
      // Use operational fallback below
    }
  }

  const fallbackVehicles: PlowVehicle[] = [
    {
      id: 'plw-401-echelon-1',
      unitCode: 'MTO-401-W04',
      sector: 'GTA West Express / Collectors',
      corridor: 'Hwy 401 (Hurontario to Hwy 427)',
      operator: 'MTO 511',
      vehicleType: 'Echelon Plow',
      status: 'Active Route',
      recencyBucket: '<4h',
      minutesSincePass: 14,
      speedKmh: 58,
      spreadRate: '125 kg/lane-km NaCl',
      lat: 43.635,
      lng: -79.642,
      routeCoords: [
        [43.602, -79.718],
        [43.635, -79.642],
        [43.668, -79.569],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'plw-401-east-2',
      unitCode: 'MTO-401-E11',
      sector: 'Toronto Core to Durham',
      corridor: 'Hwy 401 (Yonge St to Brock Rd)',
      operator: 'MTO 511',
      vehicleType: 'Wing Plow + Salter',
      status: 'Salting',
      recencyBucket: '<4h',
      minutesSincePass: 28,
      speedKmh: 54,
      spreadRate: '140 kg/lane-km Pre-Wet',
      lat: 43.782,
      lng: -79.275,
      routeCoords: [
        [43.757, -79.41],
        [43.782, -79.275],
        [43.829, -79.086],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'plw-400-snowbelt',
      unitCode: 'MTO-400-SB02',
      sector: 'Simcoe Snowbelt Patrol',
      corridor: 'Hwy 400 (King Rd to Barrie Essa)',
      operator: 'MTO 511',
      vehicleType: 'Echelon Plow',
      status: 'Active Route',
      recencyBucket: '<4h',
      minutesSincePass: 9,
      speedKmh: 50,
      spreadRate: '165 kg/lane-km Treated Salt',
      lat: 44.125,
      lng: -79.615,
      routeCoords: [
        [43.93, -79.555],
        [44.125, -79.615],
        [44.365, -79.701],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'plw-qew-skyway',
      unitCode: 'MTO-QEW-09',
      sector: 'Golden Horseshoe / Niagara',
      corridor: 'QEW (Bronte Rd to Burlington Skyway)',
      operator: 'MTO 511',
      vehicleType: 'Liquid Brine Anti-Icer',
      status: 'Salting',
      recencyBucket: '4-12h',
      minutesSincePass: 310,
      speedKmh: 60,
      spreadRate: '45 L/lane-km Direct Liquid',
      lat: 43.345,
      lng: -79.762,
      routeCoords: [
        [43.447, -79.687],
        [43.345, -79.762],
        [43.285, -79.798],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'plw-toronto-dvp',
      unitCode: 'PTO-DVP-214',
      sector: 'Toronto PlowTO Central',
      corridor: 'DVP & Gardiner Expressway',
      operator: 'Toronto PlowTO',
      vehicleType: 'Municipal Plow',
      status: 'Active Route',
      recencyBucket: '<4h',
      minutesSincePass: 42,
      speedKmh: 46,
      spreadRate: '110 kg/lane-km Brine-Salt',
      lat: 43.698,
      lng: -79.354,
      routeCoords: [
        [43.645, -79.38],
        [43.698, -79.354],
        [43.758, -79.338],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'plw-404-york',
      unitCode: 'YRK-404-11',
      sector: 'York North / Aurora',
      corridor: 'Hwy 404 (Major Mackenzie to Davis Dr)',
      operator: 'Regional Ops',
      vehicleType: 'Wing Plow + Salter',
      status: 'Patrol',
      recencyBucket: '12-24h',
      minutesSincePass: 785,
      speedKmh: 55,
      spreadRate: 'Re-treat Scheduled',
      lat: 43.965,
      lng: -79.385,
      routeCoords: [
        [43.882, -79.365],
        [43.965, -79.385],
        [44.055, -79.405],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'plw-kw-401',
      unitCode: 'MTO-401-KW07',
      sector: 'Waterloo / Wellington Corridor',
      corridor: 'Hwy 401 & Hwy 8 (Kitchener to Milton)',
      operator: 'MTO 511',
      vehicleType: 'Wing Plow + Salter',
      status: 'Active Route',
      recencyBucket: '4-12h',
      minutesSincePass: 265,
      speedKmh: 62,
      spreadRate: '135 kg/lane-km NaCl',
      lat: 43.44,
      lng: -80.24,
      routeCoords: [
        [43.41, -80.42],
        [43.44, -80.24],
        [43.519, -79.882],
      ],
      updatedAt: checkedAt,
    },
  ];

  return { source: 'Fallback/Cached', vehicles: fallbackVehicles };
}

export async function getPowerOutages(): Promise<{ source: FeedStatus; clusters: PowerOutageCluster[] }> {
  const hydroOneUrl = (process.env.HYDRO_ONE_FEED_URL || '').trim();
  const toHydroUrl = (process.env.TORONTO_HYDRO_FEED_URL || '').trim();
  const checkedAt = new Date().toISOString();

  const liveClusters: PowerOutageCluster[] = [];

  for (const [utility, url] of [
    ['Hydro One', hydroOneUrl],
    ['Toronto Hydro', toHydroUrl],
  ] as const) {
    if (!url) continue;
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(5500) });
      if (resp.ok) {
        const arr = (await resp.json()) as Array<Record<string, unknown>>;
        if (Array.isArray(arr)) {
          arr.slice(0, 50).forEach((item, idx) => {
            const lat = Number(item.lat ?? item.latitude);
            const lng = Number(item.lng ?? item.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
            const cust = Math.round(Number(item.customersAffected ?? item.customers ?? 50));
            liveClusters.push({
              id: `${utility.toLowerCase().replace(/\s+/g, '-')}-${idx}`,
              utility,
              municipality: String(item.municipality ?? 'Ontario'),
              area: String(item.area ?? item.description ?? 'Feeder Zone'),
              customersAffected: cust,
              crewStatus: 'Crew Dispatched',
              cause: String(item.cause ?? 'Weather / Ice Loading'),
              etr: String(item.etr ?? 'Pending Assessment'),
              severity: cust >= 1000 ? 'RED' : cust >= 250 ? 'YELLOW' : 'GREEN',
              lat,
              lng,
              polygon: [
                [lat - 0.03, lng - 0.04],
                [lat + 0.03, lng - 0.04],
                [lat + 0.03, lng + 0.04],
                [lat - 0.03, lng + 0.04],
              ],
              updatedAt: checkedAt,
            });
          });
        }
      }
    } catch {
      // Fall back to curated Southern Ontario outage clusters
    }
  }

  if (liveClusters.length > 0) {
    return { source: 'Live', clusters: liveClusters };
  }

  const fallbackClusters: PowerOutageCluster[] = [
    {
      id: 'out-h1-innisfil',
      utility: 'Hydro One',
      municipality: 'Innisfil / South Simcoe',
      area: 'Innisfil Beach Rd & Hwy 400 Feeder F4',
      customersAffected: 1420,
      crewStatus: 'Crew On Site',
      cause: 'Wet snow limb contact & galloping conductors',
      etr: '22:30 EST',
      severity: 'RED',
      lat: 44.28,
      lng: -79.62,
      polygon: [
        [44.245, -79.675],
        [44.315, -79.665],
        [44.312, -79.565],
        [44.242, -79.575],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'out-h1-halton',
      utility: 'Hydro One',
      municipality: 'Halton Hills / Escarpment',
      area: 'Acton–Georgetown Rural Overhead 27.6kV',
      customersAffected: 485,
      crewStatus: 'En Route',
      cause: 'Ice glaze buildup on tree canopy',
      etr: '20:45 EST',
      severity: 'YELLOW',
      lat: 43.64,
      lng: -79.96,
      polygon: [
        [43.612, -80.005],
        [43.668, -79.998],
        [43.665, -79.915],
        [43.61, -79.922],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'out-th-etobicoke',
      utility: 'Toronto Hydro',
      municipality: 'Toronto (Etobicoke North)',
      area: 'Rexdale Industrial & Hwy 27 Substation',
      customersAffected: 640,
      crewStatus: 'Crew Dispatched',
      cause: 'Underground lateral fault / salt brine ingress',
      etr: '21:15 EST',
      severity: 'YELLOW',
      lat: 43.725,
      lng: -79.585,
      polygon: [
        [43.705, -79.612],
        [43.745, -79.608],
        [43.742, -79.555],
        [43.702, -79.56],
      ],
      updatedAt: checkedAt,
    },
    {
      id: 'out-alectra-stoney',
      utility: 'Alectra Utilities',
      municipality: 'Hamilton / Stoney Creek',
      area: 'Niagara Escarpment Crest Feeder',
      customersAffected: 310,
      crewStatus: 'Assessing Damage',
      cause: 'Gust-driven line slap (68 km/h crosswind)',
      etr: '23:00 EST',
      severity: 'YELLOW',
      lat: 43.208,
      lng: -79.755,
      polygon: [
        [43.185, -79.79],
        [43.232, -79.785],
        [43.228, -79.718],
        [43.182, -79.725],
      ],
      updatedAt: checkedAt,
    },
  ];

  return { source: 'Fallback/Cached', clusters: fallbackClusters };
}
