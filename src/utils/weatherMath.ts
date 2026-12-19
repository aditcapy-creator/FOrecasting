import { ClientSite, HourlyPoint } from '../types';

export function computeWetBulb(tempC: number, rh: number): number {
  const clampedRh = Math.max(5, Math.min(100, rh));
  const tw =
    tempC * Math.atan(0.151977 * Math.sqrt(clampedRh + 8.313659)) +
    Math.atan(tempC + clampedRh) -
    Math.atan(clampedRh - 1.676331) +
    0.00391838 * Math.pow(clampedRh, 1.5) * Math.atan(0.023101 * clampedRh) -
    4.686035;
  return Number(tw.toFixed(1));
}

export function ensureSiteHourlySeries(site: ClientSite): HourlyPoint[] {
  if (Array.isArray(site.hourlyForecast) && site.hourlyForecast.length >= 12) {
    return site.hourlyForecast.map((pt) => ({
      time: pt.time || new Date().toISOString(),
      tempC: Number.isFinite(pt.tempC) ? pt.tempC : site.tempC ?? -2,
      dewPointC: Number.isFinite(pt.dewPointC) ? pt.dewPointC : site.dewPointC ?? -4,
      apparentTempC: Number.isFinite(pt.apparentTempC) ? pt.apparentTempC : (site.tempC ?? -2) - 4,
      wetBulbC: Number.isFinite(pt.wetBulbC) ? pt.wetBulbC : (site.tempC ?? -2) - 1.1,
      rh: Number.isFinite(pt.rh) ? pt.rh : 82,
      precipProb: Number.isFinite(pt.precipProb) ? pt.precipProb : 40,
      precipMmHr: Number.isFinite(pt.precipMmHr) ? pt.precipMmHr : 0,
      snowCmHr: Number.isFinite(pt.snowCmHr) ? pt.snowCmHr : 0,
      iceMmHr: Number.isFinite(pt.iceMmHr) ? pt.iceMmHr : 0,
      precipType: pt.precipType || 'None',
      slr: Number.isFinite(pt.slr) ? pt.slr : site.slrBaseline ?? 12,
      windKmh: Number.isFinite(pt.windKmh) ? pt.windKmh : site.windKmh ?? 20,
      windGustKmh: Number.isFinite(pt.windGustKmh) ? pt.windGustKmh : site.windGustKmh ?? 35,
      windDirDeg: Number.isFinite(pt.windDirDeg) ? pt.windDirDeg : 265,
      temp850C: Number.isFinite(pt.temp850C) ? pt.temp850C : (site.tempC ?? -2) - 5,
      temp925C: Number.isFinite(pt.temp925C) ? pt.temp925C : (site.tempC ?? -2) - 2.5,
      visibilityKm: Number.isFinite(pt.visibilityKm) ? pt.visibilityKm : 10,
    }));
  }

  // Synthesize a clean, physically coherent 36-hour series from stored site metrics
  const baseTemp = Number.isFinite(site.tempC) ? site.tempC : -2.4;
  const baseDew = Number.isFinite(site.dewPointC) ? site.dewPointC : baseTemp - 2.2;
  const baseWind = Number.isFinite(site.windKmh) ? site.windKmh : 22;
  const baseGust = Number.isFinite(site.windGustKmh) ? site.windGustKmh : Math.round(baseWind * 1.45);
  const baseSlr = Number.isFinite(site.slrBaseline) ? site.slrBaseline : 12;
  const basePrecip = Number.isFinite(site.precipRateMmHr) ? site.precipRateMmHr : 0.8;
  const isFreezingRainSite = (site.precipType || '').toLowerCase().includes('freezing');
  const now = new Date();
  now.setMinutes(0, 0, 0);

  const series: HourlyPoint[] = [];
  for (let i = 0; i < 36; i++) {
    const t = new Date(now.getTime() + i * 3600_000);
    const diurnal = Math.sin(((t.getHours() - 5) / 24) * Math.PI * 2) * 1.8;
    const frontalDip = i >= 10 && i <= 22 ? -2.2 * Math.sin(((i - 10) / 12) * Math.PI) : 0;
    const tempC = Number((baseTemp + diurnal + frontalDip).toFixed(1));
    const spread = Math.max(0.6, Math.abs(baseTemp - baseDew) * (i >= 6 && i <= 20 ? 0.55 : 1.1));
    const dewPointC = Number((tempC - spread).toFixed(1));
    const rh = Math.min(99, Math.max(58, Math.round(100 - spread * 5)));
    const wetBulbC = computeWetBulb(tempC, rh);
    const windKmh = Math.max(8, Math.round(baseWind + Math.sin(i * 0.35) * 9 + (i >= 10 && i <= 18 ? 8 : 0)));
    const windGustKmh = Math.max(windKmh + 6, Math.round(baseGust + Math.sin(i * 0.35) * 12));
    const windDirDeg = (240 + Math.round(Math.sin(i * 0.22) * 45) + 360) % 360;
    const apparentTempC = Number((tempC - windKmh * 0.16).toFixed(1));

    const stormEnvelope = i >= 4 && i <= 21 ? Math.sin(((i - 4) / 17) * Math.PI) : 0;
    const precipProb = Math.min(96, Math.max(10, Math.round(18 + stormEnvelope * 78)));
    const precipMmHr = stormEnvelope > 0.2 ? Number((basePrecip * (0.4 + stormEnvelope * 1.25)).toFixed(2)) : 0;

    let precipType = 'None';
    let snowCmHr = 0;
    let iceMmHr = 0;
    const slr = Number(Math.max(6, Math.min(20, baseSlr + (tempC < -5 ? 3 : tempC > -1 ? -3 : 0))).toFixed(1));

    if (precipMmHr > 0.05) {
      if (isFreezingRainSite && i >= 6 && i <= 11 && tempC <= 0.4) {
        precipType = i === 11 ? 'Ice Pellets' : 'Freezing Rain';
        iceMmHr = Number((precipMmHr * 0.72).toFixed(2));
      } else if (wetBulbC <= 0.4) {
        precipType = tempC > -1.4 ? 'Wet Snow' : 'Dry Snow';
        snowCmHr = Number(((precipMmHr * slr) / 10).toFixed(2));
      } else if (wetBulbC <= 1.6) {
        precipType = 'Mixed';
        snowCmHr = Number((precipMmHr * 0.35).toFixed(2));
      } else {
        precipType = 'Rain';
      }
    }

    series.push({
      time: t.toISOString(),
      tempC,
      dewPointC,
      apparentTempC,
      wetBulbC,
      rh,
      precipProb,
      precipMmHr,
      snowCmHr,
      iceMmHr,
      precipType,
      slr,
      windKmh,
      windGustKmh,
      windDirDeg,
      temp850C: Number((tempC - 4.2 + (isFreezingRainSite && i >= 6 && i <= 11 ? 5.6 : 0)).toFixed(1)),
      temp925C: Number((tempC - 2.1).toFixed(1)),
      visibilityKm: snowCmHr > 1.3 ? 1.1 : precipMmHr > 0 ? 4.2 : 16,
    });
  }
  return series;
}

export function windDegToCompass(deg: number): string {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return dirs[Math.round(((deg % 360) / 22.5)) % 16];
}

export function formatShortTimestamp(iso?: string): string {
  if (!iso) return 'Just now';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-CA', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
