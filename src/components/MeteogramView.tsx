import React, { useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  RefreshCw,
  Send,
  Snowflake,
} from 'lucide-react';
import { ClientSite, HourlyPoint, SiteLog, ThreatLevel } from '../types';
import { ensureSiteHourlySeries, formatShortTimestamp, windDegToCompass } from '../utils/weatherMath';
import { ThreatBadge } from './ThreatBadge';

interface MeteogramViewProps {
  sites: ClientSite[];
  selectedSiteId: string;
  onSelectSite: (siteId: string) => void;
  siteLogs: SiteLog[];
  isAdmin: boolean;
  onPublishDirective: (
    site: ClientSite,
    newThreat: ThreatLevel,
    directiveText: string,
    complianceNote: string,
    actionTitle: string
  ) => Promise<void>;
  onSaveHourlySeries: (site: ClientSite, hourly: HourlyPoint[]) => Promise<void>;
}

const PRECIP_COLOR: Record<string, string> = {
  'Dry Snow': '#38bdf8',
  'Wet Snow': '#2dd4bf',
  'Freezing Rain': '#f43f5e',
  'Ice Pellets': '#fb7185',
  Mixed: '#a855f7',
  Rain: '#10b981',
  None: '#475569',
};

function ConditionGlyph({ precipType, className = 'w-3.5 h-3.5' }: { precipType: string; className?: string }) {
  const t = (precipType || 'None').toLowerCase();
  if (t.includes('freezing') || t.includes('pellet')) return <CloudLightning className={`${className} text-rose-400`} />;
  if (t.includes('dry snow')) return <Snowflake className={`${className} text-sky-300`} />;
  if (t.includes('snow') || t.includes('mixed')) return <CloudSnow className={`${className} text-[#2dd4bf]`} />;
  if (t.includes('rain')) return <CloudRain className={`${className} text-emerald-400`} />;
  return <Cloud className={`${className} text-slate-400`} />;
}

export const MeteogramView: React.FC<MeteogramViewProps> = ({
  sites,
  selectedSiteId,
  onSelectSite,
  siteLogs,
  isAdmin,
  onPublishDirective,
  onSaveHourlySeries,
}) => {
  const site = useMemo(
    () => sites.find((s) => s.id === selectedSiteId) || sites[0] || null,
    [sites, selectedSiteId]
  );

  const [liveSeries, setLiveSeries] = useState<HourlyPoint[] | null>(null);
  const [seriesSource, setSeriesSource] = useState<string>('Site Baseline');
  const [loadingLive, setLoadingLive] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const [newThreat, setNewThreat] = useState<ThreatLevel>('YELLOW');
  const [directiveText, setDirectiveText] = useState('');
  const [complianceNote, setComplianceNote] = useState('');
  const [actionTitle, setActionTitle] = useState('Operational Directive Issued');
  const [publishing, setPublishing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const [editHourIdx, setEditHourIdx] = useState(0);
  const [editTemp, setEditTemp] = useState('');
  const [editSlr, setEditSlr] = useState('');
  const [editPrecipType, setEditPrecipType] = useState('Wet Snow');

  useEffect(() => {
    if (!site) return;
    setNewThreat(site.threatLevel);
    setDirectiveText(site.activeDirective);
    setLiveSeries(null);
    setSeriesSource(site.hourlyForecast?.length ? 'Stored Site Series' : 'Synthesized Site Baseline');
  }, [site?.id]);

  const series: HourlyPoint[] = useMemo(() => {
    if (!site) return [];
    const raw = liveSeries && liveSeries.length >= 12 ? liveSeries : ensureSiteHourlySeries(site);
    return raw.slice(0, 36);
  }, [site, liveSeries]);

  const activeHoverIdx = hoverIdx !== null && series[hoverIdx] ? hoverIdx : 0;
  const activePoint = series[activeHoverIdx] || null;

  useEffect(() => {
    if (series[editHourIdx]) {
      setEditTemp(String(series[editHourIdx].tempC));
      setEditSlr(String(series[editHourIdx].slr));
      setEditPrecipType(series[editHourIdx].precipType);
    }
  }, [editHourIdx, series]);

  const handleSyncOpenMeteo = async () => {
    if (!site) return;
    setLoadingLive(true);
    setStatusMsg('');
    try {
      const resp = await fetch(`/api/weather/point?lat=${site.lat}&lng=${site.lng}`);
      if (resp.ok) {
        const data = (await resp.json()) as { source: string; hourly: HourlyPoint[] };
        if (Array.isArray(data.hourly) && data.hourly.length > 0) {
          setLiveSeries(data.hourly);
          setSeriesSource(`Open-Meteo (${data.source})`);
          if (isAdmin) {
            await onSaveHourlySeries(site, data.hourly.slice(0, 48));
            setStatusMsg('Synced live Open-Meteo series and persisted to site record.');
          } else {
            setStatusMsg(`Loaded live Open-Meteo series (${data.source}).`);
          }
        }
      }
    } catch {
      setStatusMsg('Unable to reach Open-Meteo; displaying resilient site baseline.');
    } finally {
      setLoadingLive(false);
    }
  };

  const handleSaveManualHour = async () => {
    if (!site || !isAdmin) return;
    const updated = [...series];
    const target = updated[editHourIdx];
    if (!target) return;
    updated[editHourIdx] = {
      ...target,
      tempC: Number(editTemp) || target.tempC,
      slr: Math.max(4, Math.min(30, Number(editSlr) || target.slr)),
      precipType: editPrecipType,
    };
    setLiveSeries(updated);
    await onSaveHourlySeries(site, updated);
    setStatusMsg(`Updated hour +${editHourIdx}h and saved to Firestore.`);
  };

  const handlePublishDirective = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!site || !isAdmin || !directiveText.trim()) return;
    setPublishing(true);
    setStatusMsg('');
    try {
      await onPublishDirective(site, newThreat, directiveText.trim(), complianceNote.trim(), actionTitle.trim());
      setComplianceNote('');
      setStatusMsg('Field directive & compliance log published.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to publish directive.');
    } finally {
      setPublishing(false);
    }
  };

  if (!site) {
    return (
      <div className="bg-ops-grid min-h-[calc(100vh-56px)]">
        <div className="max-w-[1440px] mx-auto px-6 py-12 text-center text-slate-400">
          No client sites available. Add a site from the Operations Map to view its meteogram.
        </div>
      </div>
    );
  }

  const colWidth = 34;
  const labelMargin = 68;
  const chartWidth = labelMargin + series.length * colWidth + 16;

  const allTemps = series.flatMap((p) => [p.tempC, p.dewPointC, p.apparentTempC, p.wetBulbC]);
  const minT = Math.floor(Math.min(-8, ...allTemps) - 2);
  const maxT = Math.ceil(Math.max(4, ...allTemps) + 2);
  const mapTempY = (val: number, height: number) => {
    const pad = 12;
    const span = Math.max(1, maxT - minT);
    return height - pad - ((val - minT) / span) * (height - pad * 2);
  };

  const maxWind = Math.max(60, ...series.map((p) => p.windGustKmh));
  const maxSlr = 22;

  const buildPolyline = (vals: number[], height: number, mapper: (v: number, h: number) => number) =>
    vals.map((v, i) => `${labelMargin + i * colWidth + colWidth / 2},${mapper(v, height).toFixed(1)}`).join(' ');

  const dayHeaders: Array<{ dayLabel: string; startIdx: number; count: number }> = [];
  series.forEach((pt, idx) => {
    const d = new Date(pt.time);
    const label = Number.isNaN(d.getTime())
      ? 'Forecast'
      : d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
    const last = dayHeaders[dayHeaders.length - 1];
    if (last && last.dayLabel === label) {
      last.count += 1;
    } else {
      dayHeaders.push({ dayLabel: label, startIdx: idx, count: 1 });
    }
  });

  return (
    <div className="bg-ops-grid min-h-[calc(100vh-56px)]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-7 space-y-6">
        {/* Top Control Header */}
        <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <div className="text-[11px] font-mono tracking-[0.14em] uppercase text-[#ffb32c]">
                {site.clientName} · {site.municipality} ({site.postalCode})
              </div>
              <h1 className="text-xl sm:text-2xl font-display font-bold text-slate-100 mt-0.5">
                {site.siteName} — Site Meteogram
              </h1>
            </div>
            <ThreatBadge level={site.threatLevel} />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={site.id}
              onChange={(e) => onSelectSite(e.target.value)}
              className="bg-[#070b10] border border-[#1f2c3d] text-slate-100 text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-[#ffb32c] cursor-pointer"
            >
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.siteName} ({s.municipality})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleSyncOpenMeteo}
              disabled={loadingLive}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLive ? 'animate-spin' : ''}`} />
              <span>{loadingLive ? 'Syncing...' : 'Sync Live Hourly Feed'}</span>
            </button>
          </div>
        </div>

        {statusMsg && (
          <div className="bg-[#0c1219] border border-[#ffb32c]/45 text-[#ffb32c] text-xs font-mono px-4 py-2.5 rounded-lg">
            {statusMsg}
          </div>
        )}

        {/* Synchronized Crosshair Readout Bar */}
        {activePoint && (
          <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-xs font-mono">
            <div className="flex items-center gap-2 text-slate-200">
              <ConditionGlyph precipType={activePoint.precipType} className="w-4 h-4" />
              <span className="font-semibold text-[#ffb32c]">{formatShortTimestamp(activePoint.time)}</span>
              <span className="text-slate-600">·</span>
              <span>{activePoint.precipType}</span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-400">Source: {seriesSource}</span>
            </div>
            <div className="flex flex-wrap items-center gap-4 tabular-nums">
              <span>Temp <b className="text-slate-100">{activePoint.tempC}°C</b></span>
              <span>Td <b className="text-emerald-300">{activePoint.dewPointC}°C</b></span>
              <span>Wet-Bulb <b className="text-[#2dd4bf]">{activePoint.wetBulbC}°C</b></span>
              <span>Feels <b className="text-[#ffb32c]">{activePoint.apparentTempC}°C</b></span>
              <span>PoP <b className="text-sky-300">{activePoint.precipProb}%</b></span>
              <span>Snow <b className="text-[#2dd4bf]">{activePoint.snowCmHr} cm/h</b></span>
              <span>SLR <b className="text-indigo-300">{activePoint.slr}:1</b></span>
              <span>
                Wind <b className="text-slate-100">{activePoint.windKmh}</b> / G{' '}
                <b className="text-rose-300">{activePoint.windGustKmh} km/h</b>{' '}
                {windDegToCompass(activePoint.windDirDeg)}
              </span>
            </div>
          </div>
        )}

        {/* Synchronized 5-Track Stacked Meteogram Canvas */}
        <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <div style={{ minWidth: `${chartWidth}px` }} className="select-none tabular-nums">
              <svg width={chartWidth} height={68} className="block border-b border-[#16202c] bg-[#070b10]">
                <text x={12} y={20} fill="#94a3b8" fontSize={10} fontFamily="JetBrains Mono">
                  DATE
                </text>
                <text x={12} y={40} fill="#94a3b8" fontSize={10} fontFamily="JetBrains Mono">
                  HOUR
                </text>
                <text x={12} y={58} fill="#94a3b8" fontSize={10} fontFamily="JetBrains Mono">
                  PHASE
                </text>

                {dayHeaders.map((dh) => {
                  const x = labelMargin + dh.startIdx * colWidth;
                  const w = dh.count * colWidth;
                  return (
                    <g key={`${dh.dayLabel}-${dh.startIdx}`}>
                      <rect x={x} y={0} width={w} height={24} fill="#0c1219" stroke="#1a2432" strokeWidth={1} />
                      <text x={x + 8} y={16} fill="#e2e8f0" fontSize={11} fontWeight={600} fontFamily="JetBrains Mono">
                        {dh.dayLabel}
                      </text>
                    </g>
                  );
                })}

                {series.map((pt, idx) => {
                  const x = labelMargin + idx * colWidth;
                  const d = new Date(pt.time);
                  const hr = Number.isNaN(d.getTime()) ? `${idx}h` : `${String(d.getHours()).padStart(2, '0')}h`;
                  const isSelected = idx === activeHoverIdx;
                  const color = PRECIP_COLOR[pt.precipType] || '#64748b';
                  return (
                    <g
                      key={`hdr-${idx}`}
                      onMouseEnter={() => setHoverIdx(idx)}
                      className="cursor-crosshair"
                    >
                      <rect
                        x={x}
                        y={24}
                        width={colWidth}
                        height={44}
                        fill={isSelected ? 'rgba(255, 179, 44, 0.12)' : 'transparent'}
                      />
                      <line x1={x} y1={24} x2={x} y2={68} stroke="#16202c" strokeWidth={1} />
                      <text
                        x={x + colWidth / 2}
                        y={40}
                        textAnchor="middle"
                        fill={isSelected ? '#ffb32c' : '#cbd5e1'}
                        fontSize={10}
                        fontFamily="JetBrains Mono"
                      >
                        {hr}
                      </text>
                      <circle cx={x + colWidth / 2} cy={55} r={5} fill={color} />
                    </g>
                  );
                })}
              </svg>

              {/* Track 1: Precipitation Probability & Phase */}
              <div className="border-b border-[#16202c] relative">
                <div className="px-3 pt-2 flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-200 font-semibold">
                    Track 1 · Precipitation Probability (%) &amp; Phase Accumulation (cm/hr Snow / mm/hr Ice &amp; Rain)
                  </span>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="text-[#2dd4bf]">Dry/Wet Snow</span>
                    <span className="text-rose-400">Freezing Rain / Ice</span>
                    <span className="text-purple-400">Mixed</span>
                    <span className="text-emerald-400">Rain</span>
                  </div>
                </div>
                <svg width={chartWidth} height={110} className="block">
                  <text x={12} y={24} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">100%</text>
                  <text x={12} y={62} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">50%</text>
                  <text x={12} y={98} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">0%</text>
                  <line x1={labelMargin} y1={20} x2={chartWidth} y2={20} stroke="#16202c" strokeDasharray="3 3" />
                  <line x1={labelMargin} y1={58} x2={chartWidth} y2={58} stroke="#16202c" strokeDasharray="3 3" />
                  {series.map((pt, idx) => {
                    const x = labelMargin + idx * colWidth;
                    const barH = (pt.precipProb / 100) * 76;
                    const color = PRECIP_COLOR[pt.precipType] || '#475569';
                    const rate = pt.snowCmHr > 0 ? `${pt.snowCmHr}cm` : pt.iceMmHr > 0 ? `${pt.iceMmHr}mm` : pt.precipMmHr > 0 ? `${pt.precipMmHr}mm` : '';
                    return (
                      <g key={`t1-${idx}`} onMouseEnter={() => setHoverIdx(idx)} className="cursor-crosshair">
                        <line x1={x} y1={0} x2={x} y2={110} stroke="#131c27" />
                        {idx === activeHoverIdx && (
                          <rect x={x} y={0} width={colWidth} height={110} fill="rgba(255, 179, 44, 0.08)" />
                        )}
                        <rect
                          x={x + 5}
                          y={96 - barH}
                          width={colWidth - 10}
                          height={Math.max(2, barH)}
                          rx={2}
                          fill={color}
                          opacity={0.84}
                        />
                        {rate && (
                          <text
                            x={x + colWidth / 2}
                            y={Math.max(12, 92 - barH)}
                            textAnchor="middle"
                            fill="#f8fafc"
                            fontSize={9}
                            fontFamily="JetBrains Mono"
                          >
                            {rate}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>

              {/* Track 2: Air Temp vs Dew Point */}
              <div className="border-b border-[#16202c] relative">
                <div className="px-3 pt-2 flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-200 font-semibold">
                    Track 2 · Air Temperature vs. Dew Point (°C) — Frost &amp; Black-Ice Crossover
                  </span>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="text-[#ffb32c]">Air Temp (°C)</span>
                    <span className="text-emerald-300">Dew Point (°C)</span>
                  </div>
                </div>
                <svg width={chartWidth} height={115} className="block">
                  <line
                    x1={labelMargin}
                    y1={mapTempY(0, 115)}
                    x2={chartWidth}
                    y2={mapTempY(0, 115)}
                    stroke="#ffb32c"
                    strokeOpacity={0.35}
                    strokeDasharray="4 4"
                  />
                  <text x={12} y={mapTempY(0, 115) + 3} fill="#ffb32c" fontSize={10} fontFamily="JetBrains Mono">
                    0°C
                  </text>
                  {series.map((_, idx) => (
                    <g key={`t2g-${idx}`} onMouseEnter={() => setHoverIdx(idx)} className="cursor-crosshair">
                      <line x1={labelMargin + idx * colWidth} y1={0} x2={labelMargin + idx * colWidth} y2={115} stroke="#131c27" />
                      {idx === activeHoverIdx && (
                        <rect x={labelMargin + idx * colWidth} y={0} width={colWidth} height={115} fill="rgba(255, 179, 44, 0.08)" />
                      )}
                    </g>
                  ))}
                  <polyline
                    fill="none"
                    stroke="#ffb32c"
                    strokeWidth={2.4}
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.tempC), 115, mapTempY)}
                  />
                  <polyline
                    fill="none"
                    stroke="#34d399"
                    strokeWidth={2.3}
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.dewPointC), 115, mapTempY)}
                  />
                  {series.map((pt, idx) => {
                    const cx = labelMargin + idx * colWidth + colWidth / 2;
                    return (
                      <g key={`t2p-${idx}`} onMouseEnter={() => setHoverIdx(idx)}>
                        <circle cx={cx} cy={mapTempY(pt.tempC, 115)} r={idx === activeHoverIdx ? 4 : 2.2} fill="#ffb32c" />
                        {idx % 3 === 0 && (
                          <text x={cx} y={mapTempY(pt.tempC, 115) - 6} textAnchor="middle" fill="#fde68a" fontSize={9} fontFamily="JetBrains Mono">
                            {pt.tempC.toFixed(0)}°
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>

              {/* Track 3: Apparent Temp vs Wet-Bulb */}
              <div className="border-b border-[#16202c] relative">
                <div className="px-3 pt-2 flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-200 font-semibold">
                    Track 3 · Apparent Temp vs. Wet-Bulb Temp (°C) — Dynamic Cooling &amp; Rain/Snow Line
                  </span>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="text-[#2dd4bf]">Wet-Bulb Tw (°C)</span>
                    <span className="text-rose-300">Apparent Temp (°C)</span>
                  </div>
                </div>
                <svg width={chartWidth} height={115} className="block">
                  <line
                    x1={labelMargin}
                    y1={mapTempY(0, 115)}
                    x2={chartWidth}
                    y2={mapTempY(0, 115)}
                    stroke="#2dd4bf"
                    strokeOpacity={0.35}
                    strokeDasharray="4 4"
                  />
                  <text x={12} y={mapTempY(0, 115) + 3} fill="#2dd4bf" fontSize={10} fontFamily="JetBrains Mono">
                    0°Tw
                  </text>
                  {series.map((_, idx) => (
                    <g key={`t3g-${idx}`} onMouseEnter={() => setHoverIdx(idx)} className="cursor-crosshair">
                      <line x1={labelMargin + idx * colWidth} y1={0} x2={labelMargin + idx * colWidth} y2={115} stroke="#131c27" />
                      {idx === activeHoverIdx && (
                        <rect x={labelMargin + idx * colWidth} y={0} width={colWidth} height={115} fill="rgba(255, 179, 44, 0.08)" />
                      )}
                    </g>
                  ))}
                  <polyline
                    fill="none"
                    stroke="#2dd4bf"
                    strokeWidth={2.4}
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.wetBulbC), 115, mapTempY)}
                  />
                  <polyline
                    fill="none"
                    stroke="#fb7185"
                    strokeWidth={2.1}
                    strokeDasharray="3 3"
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.apparentTempC), 115, mapTempY)}
                  />
                  {series.map((pt, idx) => {
                    const cx = labelMargin + idx * colWidth + colWidth / 2;
                    return (
                      <g key={`t3p-${idx}`} onMouseEnter={() => setHoverIdx(idx)}>
                        <circle cx={cx} cy={mapTempY(pt.wetBulbC, 115)} r={idx === activeHoverIdx ? 4 : 2.2} fill="#2dd4bf" />
                        {idx % 3 === 0 && (
                          <text x={cx} y={mapTempY(pt.wetBulbC, 115) - 6} textAnchor="middle" fill="#99f6e4" fontSize={9} fontFamily="JetBrains Mono">
                            {pt.wetBulbC.toFixed(1)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>

              {/* Track 4: SLR & Snowfall */}
              <div className="border-b border-[#16202c] relative">
                <div className="px-3 pt-2 flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-200 font-semibold">
                    Track 4 · Snow-to-Liquid Ratio (SLR) &amp; Snowfall Rate (cm/hr)
                  </span>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="text-indigo-300">SLR (7:1 Wet → 18:1 Dry)</span>
                    <span className="text-[#2dd4bf]">Snowfall (cm/h)</span>
                  </div>
                </div>
                <svg width={chartWidth} height={96} className="block">
                  <text x={12} y={20} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">20:1</text>
                  <text x={12} y={54} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">12:1</text>
                  <text x={12} y={84} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">6:1</text>
                  {series.map((pt, idx) => {
                    const x = labelMargin + idx * colWidth;
                    const snowBarH = Math.min(68, pt.snowCmHr * 18);
                    return (
                      <g key={`t4-${idx}`} onMouseEnter={() => setHoverIdx(idx)} className="cursor-crosshair">
                        <line x1={x} y1={0} x2={x} y2={96} stroke="#131c27" />
                        {idx === activeHoverIdx && (
                          <rect x={x} y={0} width={colWidth} height={96} fill="rgba(255, 179, 44, 0.08)" />
                        )}
                        {snowBarH > 0 && (
                          <rect
                            x={x + 8}
                            y={84 - snowBarH}
                            width={colWidth - 16}
                            height={snowBarH}
                            fill="#0d9488"
                            opacity={0.78}
                            rx={2}
                          />
                        )}
                      </g>
                    );
                  })}
                  <polyline
                    fill="none"
                    stroke="#a5b4fc"
                    strokeWidth={2.3}
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.slr), 96, (v, h) => h - 12 - (v / maxSlr) * (h - 24))}
                  />
                  {series.map((pt, idx) => {
                    const cx = labelMargin + idx * colWidth + colWidth / 2;
                    const cy = 96 - 12 - (pt.slr / maxSlr) * (96 - 24);
                    return idx % 3 === 0 ? (
                      <text key={`t4l-${idx}`} x={cx} y={cy - 5} textAnchor="middle" fill="#c7d2fe" fontSize={9} fontFamily="JetBrains Mono">
                        {pt.slr.toFixed(0)}:1
                      </text>
                    ) : null;
                  })}
                </svg>
              </div>

              {/* Track 5: Wind Speed, Gusts & Wind Direction */}
              <div className="relative">
                <div className="px-3 pt-2 flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-200 font-semibold">
                    Track 5 · Wind Speed, Gusts (km/h) &amp; Direction Arrows — Blowing Snow / Drifting Risk
                  </span>
                  <div className="flex items-center gap-3 text-[10px]">
                    <span className="text-sky-300">Sustained (km/h)</span>
                    <span className="text-rose-400">Gusts (km/h)</span>
                  </div>
                </div>
                <svg width={chartWidth} height={115} className="block">
                  <text x={12} y={24} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">{maxWind}</text>
                  <text x={12} y={62} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">{Math.round(maxWind / 2)}</text>
                  <text x={12} y={102} fill="#64748b" fontSize={10} fontFamily="JetBrains Mono">DIR</text>
                  {series.map((_, idx) => (
                    <g key={`t5g-${idx}`} onMouseEnter={() => setHoverIdx(idx)} className="cursor-crosshair">
                      <line x1={labelMargin + idx * colWidth} y1={0} x2={labelMargin + idx * colWidth} y2={115} stroke="#131c27" />
                      {idx === activeHoverIdx && (
                        <rect x={labelMargin + idx * colWidth} y={0} width={colWidth} height={115} fill="rgba(255, 179, 44, 0.08)" />
                      )}
                    </g>
                  ))}
                  <polyline
                    fill="none"
                    stroke="#fb7185"
                    strokeWidth={2.1}
                    strokeDasharray="3 3"
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.windGustKmh), 88, (v, h) => h - 10 - (v / maxWind) * (h - 20))}
                  />
                  <polyline
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={2.4}
                    vectorEffect="non-scaling-stroke"
                    points={buildPolyline(series.map((p) => p.windKmh), 88, (v, h) => h - 10 - (v / maxWind) * (h - 20))}
                  />
                  {series.map((pt, idx) => {
                    const cx = labelMargin + idx * colWidth + colWidth / 2;
                    const rot = (pt.windDirDeg + 180) % 360;
                    return (
                      <g key={`t5a-${idx}`} transform={`translate(${cx}, 102) rotate(${rot})`}>
                        <line x1={0} y1={6} x2={0} y2={-6} stroke="#94a3b8" strokeWidth={1.5} />
                        <polygon points="0,-7 -3,-2 3,-2" fill="#ffb32c" />
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Split: Active Field Directive + Admin Hourly Editor + Compliance Log History */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-display font-semibold text-slate-100">
                  Active Field Directive
                </h2>
                <ThreatBadge level={site.threatLevel} />
              </div>
              <p className="text-sm text-slate-200 leading-relaxed bg-[#070b10] border border-[#17202b] rounded-lg p-3.5">
                {site.activeDirective}
              </p>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono text-slate-400 pt-1">
                <div>24h Snow: <span className="text-slate-100">{site.snowAccum24hCm} cm</span></div>
                <div>24h Ice: <span className="text-rose-300">{site.iceAccum24hMm} mm</span></div>
                <div>Base SLR: <span className="text-[#ffb32c]">{site.slrBaseline}:1</span></div>
              </div>
            </div>

            {isAdmin && (
              <>
                <form
                  onSubmit={handlePublishDirective}
                  className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-3 text-xs"
                >
                  <h3 className="text-sm font-display font-semibold text-slate-100">
                    Publish Directive &amp; Compliance Log
                  </h3>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-slate-400 mb-1">Threat Posture</label>
                      <select
                        value={newThreat}
                        onChange={(e) => setNewThreat(e.target.value as ThreatLevel)}
                        className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                      >
                        <option value="GREEN">GREEN (Nominal)</option>
                        <option value="YELLOW">YELLOW (Watch)</option>
                        <option value="RED">RED (Action)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Log Action Title</label>
                      <input
                        type="text"
                        required
                        value={actionTitle}
                        onChange={(e) => setActionTitle(e.target.value)}
                        className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Directive Text</label>
                    <textarea
                      rows={3}
                      required
                      value={directiveText}
                      onChange={(e) => setDirectiveText(e.target.value)}
                      className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Compliance / Verification Note (Optional)</label>
                    <input
                      type="text"
                      value={complianceNote}
                      onChange={(e) => setComplianceNote(e.target.value)}
                      placeholder="e.g., Crew dispatch verified, brine applied at 18:30 EST"
                      className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={publishing}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] font-semibold rounded-lg transition-colors cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{publishing ? 'Publishing...' : 'Publish Directive'}</span>
                  </button>
                </form>

                <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">Adjust Hourly Point</span>
                    <span className="font-mono text-[#ffb32c]">Hour +{editHourIdx}h</span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    <div>
                      <label className="block text-slate-400 mb-1">Hour</label>
                      <select
                        value={editHourIdx}
                        onChange={(e) => setEditHourIdx(Number(e.target.value))}
                        className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2 py-1.5 font-mono text-slate-100"
                      >
                        {series.map((_, idx) => (
                          <option key={idx} value={idx}>
                            +{idx}h
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Temp °C</label>
                      <input
                        type="number"
                        step="0.1"
                        value={editTemp}
                        onChange={(e) => setEditTemp(e.target.value)}
                        className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2 py-1.5 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">SLR</label>
                      <input
                        type="number"
                        value={editSlr}
                        onChange={(e) => setEditSlr(e.target.value)}
                        className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2 py-1.5 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Phase</label>
                      <select
                        value={editPrecipType}
                        onChange={(e) => setEditPrecipType(e.target.value)}
                        className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2 py-1.5 text-slate-100"
                      >
                        <option>None</option>
                        <option>Dry Snow</option>
                        <option>Wet Snow</option>
                        <option>Freezing Rain</option>
                        <option>Ice Pellets</option>
                        <option>Mixed</option>
                        <option>Rain</option>
                      </select>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveManualHour}
                    className="px-3.5 py-1.5 bg-[#070b10] hover:bg-[#141d29] text-[#ffb32c] border border-[#1f2c3d] rounded-lg font-medium cursor-pointer"
                  >
                    Save Hourly Point
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="lg:col-span-7 bg-[#0c1219] border border-[#1a2432] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#16202c] flex items-center justify-between">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-100">
                  Site Event &amp; Compliance Log History
                </h2>
                <p className="text-xs text-slate-400">
                  Auditable directive record and contractor verification log for {site.siteName}.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-400">{siteLogs.length} entries</span>
            </div>

            {siteLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No directive logs recorded yet for this site.
              </div>
            ) : (
              <div className="divide-y divide-[#16202c]">
                {siteLogs.map((log) => (
                  <div key={log.id} className="p-4 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ThreatBadge level={log.threatLevel} compact />
                        <span className="text-sm font-medium text-slate-100">{log.action}</span>
                      </div>
                      <span className="text-xs font-mono text-slate-400">
                        {log.timestampDisplay || 'Synced'} · {log.operatorName}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">{log.directiveText}</p>
                    {log.complianceNote && (
                      <div className="text-[11px] font-mono text-emerald-300/90">
                        Compliance: {log.complianceNote}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
