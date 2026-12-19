import React, { useEffect, useMemo, useState } from 'react';
import { X, RefreshCw, Wind, Thermometer, Gauge, Eye } from 'lucide-react';
import type { FeedStatus, MesonetHistoryPoint, MesonetPlotFields, MesonetStationObs } from '../types';
import { windDegToCompass } from '../utils/weatherMath';
import { buildWindBarbSvg } from './NwpMapOverlay';

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shortWxCode(wx: string, visKm: number | null): string {
  const low = (wx || '').toLowerCase();
  if (low.includes('freezing rain')) return 'FZRA';
  if (low.includes('ice pellet') || low.includes('sleet')) return 'PL';
  if (low.includes('blowing snow')) return 'BLSN';
  if (low.includes('snow')) return 'SN';
  if (low.includes('rain') || low.includes('drizzle')) return 'RA';
  if (low.includes('fog') || low.includes('mist')) return 'FG';
  if (visKm !== null && visKm < 10) return `${visKm.toFixed(0)}k`;
  return '';
}

export function buildMesonetPlotHtml(station: MesonetStationObs, fields: MesonetPlotFields): string {
  const t = station.tempC;
  const dotColor =
    t === null
      ? '#94a3b8'
      : t <= -5
      ? '#818cf8'
      : t <= 0
      ? '#38bdf8'
      : t <= 2
      ? '#ffb32c'
      : '#f87171';

  const netStroke =
    station.network === 'ECCC'
      ? '#38bdf8'
      : station.network === 'NWS'
      ? '#a78bfa'
      : station.network === 'RWIS'
      ? '#ffb32c'
      : '#2dd4bf';

  const barb =
    fields.windBarb && station.windDirDeg !== null && station.windKmh !== null
      ? buildWindBarbSvg(station.windDirDeg, station.windKmh, '#e2e8f0', 38)
      : '';

  const tempStr =
    fields.temp && station.tempC !== null ? `${station.tempC.toFixed(1)}` : '';
  const tdStr =
    fields.dewPoint && station.dewPointC !== null ? `${station.dewPointC.toFixed(1)}` : '';
  const mslpStr =
    fields.mslp && station.mslpHpa !== null ? `${Math.round(station.mslpHpa)}` : '';
  const wxStr = fields.wx ? shortWxCode(station.presentWx, station.visibilityKm) : '';

  return `
    <div style="position:relative;width:72px;height:44px;pointer-events:auto;cursor:pointer;font-family:'IBM Plex Mono',monospace;font-variant-numeric:tabular-nums;">
      <div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:38px;height:38px;display:flex;align-items:center;justify-content:center;">
        ${barb}
        <div style="position:absolute;width:9px;height:9px;border-radius:50%;background:${dotColor};border:1.5px solid ${netStroke};box-shadow:0 0 6px rgba(0,0,0,0.85);"></div>
      </div>
      ${
        tempStr
          ? `<div style="position:absolute;left:2px;top:3px;font-size:10px;font-weight:700;color:${dotColor};text-shadow:0 1px 3px #000,0 0 4px #000;line-height:1;">${escHtml(tempStr)}</div>`
          : ''
      }
      ${
        tdStr
          ? `<div style="position:absolute;left:2px;bottom:3px;font-size:9.5px;font-weight:600;color:#2dd4bf;text-shadow:0 1px 3px #000,0 0 4px #000;line-height:1;">${escHtml(tdStr)}</div>`
          : ''
      }
      ${
        mslpStr
          ? `<div style="position:absolute;right:1px;top:3px;font-size:9px;font-weight:500;color:#cbd5e1;text-shadow:0 1px 3px #000,0 0 4px #000;line-height:1;">${escHtml(mslpStr)}</div>`
          : ''
      }
      ${
        wxStr
          ? `<div style="position:absolute;right:1px;bottom:3px;font-size:8.5px;font-weight:600;color:#ffb32c;text-shadow:0 1px 3px #000,0 0 4px #000;line-height:1;">${escHtml(wxStr)}</div>`
          : ''
      }
    </div>
  `;
}

interface MesonetStationModalProps {
  station: MesonetStationObs | null;
  onClose: () => void;
}

export const MesonetStationModal: React.FC<MesonetStationModalProps> = ({ station, onClose }) => {
  const [history, setHistory] = useState<MesonetHistoryPoint[]>([]);
  const [historySource, setHistorySource] = useState<FeedStatus>('Live');
  const [loading, setLoading] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const loadHistory = async (st: MesonetStationObs) => {
    setLoading(true);
    try {
      const resp = await fetch(
        `/api/feeds/surface-obs/${encodeURIComponent(st.id)}?lat=${st.lat.toFixed(4)}&lng=${st.lng.toFixed(4)}`
      );
      if (resp.ok) {
        const j = (await resp.json()) as { source: FeedStatus; points: MesonetHistoryPoint[] };
        setHistorySource(j.source || 'Live');
        setHistory(Array.isArray(j.points) ? j.points : []);
      }
    } catch {
      setHistorySource('Unavailable');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!station) return;
    setHoverIdx(null);
    loadHistory(station);
  }, [station?.id]);

  useEffect(() => {
    if (!station) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [station, onClose]);

  const chartStats = useMemo(() => {
    if (history.length === 0) return null;
    const temps = history.map((p) => p.tempC).filter((v): v is number => v !== null);
    const dews = history.map((p) => p.dewPointC).filter((v): v is number => v !== null);
    const allThermal = [...temps, ...dews, 0];
    const minT = Math.floor(Math.min(...allThermal) - 1);
    const maxT = Math.ceil(Math.max(...allThermal) + 1);

    const winds = history.map((p) => p.windKmh ?? 0);
    const gusts = history.map((p) => p.windGustKmh ?? p.windKmh ?? 0);
    const maxW = Math.max(30, Math.ceil(Math.max(...winds, ...gusts) / 10) * 10);

    const pres = history.map((p) => p.mslpHpa).filter((v): v is number => v !== null);
    const minP = pres.length ? Math.floor(Math.min(...pres) - 1) : 995;
    const maxP = pres.length ? Math.ceil(Math.max(...pres) + 1) : 1025;

    return { minT, maxT, maxW, minP, maxP };
  }, [history]);

  if (!station) return null;

  const activePoint =
    hoverIdx !== null && history[hoverIdx] ? history[hoverIdx] : history[history.length - 1] || null;

  const W = 580;
  const H = 135;
  const PAD_L = 38;
  const PAD_R = 14;
  const PAD_T = 12;
  const PAD_B = 22;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const xFor = (i: number) =>
    history.length <= 1 ? PAD_L + plotW / 2 : PAD_L + (i / (history.length - 1)) * plotW;

  const buildPolyline = (vals: Array<number | null>, minV: number, maxV: number) => {
    const span = Math.max(0.5, maxV - minV);
    const pts: string[] = [];
    vals.forEach((v, i) => {
      if (v === null) return;
      const y = PAD_T + (1 - (v - minV) / span) * plotH;
      pts.push(`${xFor(i).toFixed(1)},${y.toFixed(1)}`);
    });
    return pts.join(' ');
  };

  return (
    <div
      className="fixed inset-0 z-[1200] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-[#0b1118] border border-[#1f2c3d] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#0f1722] border-b border-[#1a2432] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-display font-semibold text-slate-100 truncate">
              {station.name} ({station.id})
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
              <span className="text-sky-400 font-semibold">{station.network}</span>
              <span aria-hidden="true">·</span>
              <span>{station.region}</span>
              <span aria-hidden="true">·</span>
              <span>Elev {station.elevationM} m</span>
              <span aria-hidden="true">·</span>
              <span className={station.isLive ? 'text-emerald-400' : 'text-[#ffb32c]'}>
                {station.isLive ? '● Live' : '▲ Cached'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {new Date(station.observedAt).toLocaleTimeString('en-CA', {
                  timeZone: 'America/Toronto',
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                EST
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadHistory(station)}
              className="p-1.5 rounded border border-[#1f2c3d] bg-[#090e14] hover:bg-[#141f2d] text-slate-300 cursor-pointer"
              title="Refresh station observations"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded border border-[#1f2c3d] bg-[#090e14] hover:bg-[#141f2d] text-slate-300 cursor-pointer"
              aria-label="Close station modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Current Telemetry Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-[#16202c] border-b border-[#1a2432] bg-[#090e14]">
          <div className="px-4 py-2.5">
            <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400">
              <Thermometer className="w-3 h-3 text-sky-400" />
              <span>AIR / DEW PT</span>
            </div>
            <div className="text-lg font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
              {station.tempC !== null ? `${station.tempC.toFixed(1)}°` : '—'}
              <span className="text-xs text-[#2dd4bf] ml-1.5">
                / {station.dewPointC !== null ? `${station.dewPointC.toFixed(1)}°C` : '—'}
              </span>
            </div>
          </div>

          <div className="px-4 py-2.5">
            <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400">
              <Wind className="w-3 h-3 text-[#ffb32c]" />
              <span>WIND / GUST</span>
            </div>
            <div className="text-lg font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
              {station.windKmh !== null ? `${station.windKmh}` : '—'}
              <span className="text-xs text-slate-400 ml-1">
                {station.windGustKmh ? `G${station.windGustKmh}` : ''} km/h{' '}
                {station.windDirDeg !== null ? windDegToCompass(station.windDirDeg) : ''}
              </span>
            </div>
          </div>

          <div className="px-4 py-2.5">
            <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400">
              <Gauge className="w-3 h-3 text-slate-300" />
              <span>MSLP</span>
            </div>
            <div className="text-lg font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
              {station.mslpHpa !== null ? station.mslpHpa.toFixed(1) : '—'}
              <span className="text-xs text-slate-400 ml-1">hPa</span>
            </div>
          </div>

          <div className="px-4 py-2.5">
            <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400">
              <Eye className="w-3 h-3 text-slate-300" />
              <span>VISIBILITY / WX</span>
            </div>
            <div className="text-sm font-mono font-semibold text-slate-100 tabular-nums mt-1 truncate">
              {station.visibilityKm !== null ? `${station.visibilityKm.toFixed(1)} km` : '—'} ·{' '}
              <span className="text-[#ffb32c]">{station.presentWx}</span>
            </div>
          </div>

          <div className="px-4 py-2.5">
            <div className="text-[10px] font-mono text-slate-400">
              {typeof station.roadTempC === 'number' ? 'PAVEMENT TEMP' : '1H PRECIP / RH'}
            </div>
            <div className="text-lg font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
              {typeof station.roadTempC === 'number'
                ? `${station.roadTempC.toFixed(1)}°C`
                : `${station.precip1hMm ?? 0} mm`}
              {typeof station.roadTempC !== 'number' && station.rh !== null && (
                <span className="text-xs text-slate-400 ml-1.5">· {station.rh}%</span>
              )}
            </div>
          </div>
        </div>

        {/* Scrollable Trend Graphs */}
        <div className="p-5 overflow-y-auto space-y-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              Recent Hourly Station Trend ({history.length} obs)
            </span>
            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
              {activePoint
                ? `${new Date(activePoint.time).toLocaleTimeString('en-CA', {
                    timeZone: 'America/Toronto',
                    hour: '2-digit',
                    minute: '2-digit',
                  })} EST · T ${activePoint.tempC ?? '—'}°C · Td ${activePoint.dewPointC ?? '—'}°C · Wind ${
                    activePoint.windKmh ?? '—'
                  } km/h · ${activePoint.mslpHpa ?? '—'} hPa`
                : `History source: ${historySource}`}
            </span>
          </div>

          {loading ? (
            <div className="h-64 rounded-lg border border-[#1a2432] bg-[#070b10] flex items-center justify-center text-xs font-mono text-slate-400">
              Loading station observation time series...
            </div>
          ) : history.length > 0 && chartStats ? (
            <div className="space-y-4">
              {/* Chart 1: Temperature & Dew Point */}
              <div className="rounded-lg border border-[#1a2432] bg-[#070b10] p-3">
                <div className="flex items-center justify-between text-[11px] font-mono mb-1.5">
                  <span className="text-slate-300 font-semibold">Air Temperature &amp; Dew Point (°C)</span>
                  <span className="text-slate-400">
                    <span className="text-sky-400">━ Air Temp</span> ·{' '}
                    <span className="text-[#2dd4bf]">╌ Dew Point</span> ·{' '}
                    <span className="text-rose-400">╌ 0°C Line</span>
                  </span>
                </div>
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="w-full h-36 select-none"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relX = ((e.clientX - rect.left) / rect.width) * W - PAD_L;
                    const idx = Math.round((relX / plotW) * (history.length - 1));
                    if (idx >= 0 && idx < history.length) setHoverIdx(idx);
                  }}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  {/* 0C reference line */}
                  {chartStats.minT <= 0 && chartStats.maxT >= 0 && (
                    <line
                      x1={PAD_L}
                      x2={W - PAD_R}
                      y1={PAD_T + (1 - (0 - chartStats.minT) / (chartStats.maxT - chartStats.minT)) * plotH}
                      y2={PAD_T + (1 - (0 - chartStats.minT) / (chartStats.maxT - chartStats.minT)) * plotH}
                      stroke="#fb7185"
                      strokeDasharray="4 4"
                      strokeOpacity="0.6"
                      strokeWidth="1"
                    />
                  )}
                  <text x={4} y={PAD_T + 8} fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
                    {chartStats.maxT}°
                  </text>
                  <text x={4} y={H - PAD_B} fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
                    {chartStats.minT}°
                  </text>

                  <polyline
                    fill="none"
                    stroke="#2dd4bf"
                    strokeWidth="1.8"
                    strokeDasharray="4 3"
                    points={buildPolyline(history.map((p) => p.dewPointC), chartStats.minT, chartStats.maxT)}
                  />
                  <polyline
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="2.2"
                    points={buildPolyline(history.map((p) => p.tempC), chartStats.minT, chartStats.maxT)}
                  />

                  {hoverIdx !== null && (
                    <line
                      x1={xFor(hoverIdx)}
                      x2={xFor(hoverIdx)}
                      y1={PAD_T}
                      y2={H - PAD_B}
                      stroke="#ffb32c"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                  )}

                  {history.map((p, i) =>
                    i % Math.max(1, Math.floor(history.length / 6)) === 0 ? (
                      <text
                        key={p.time}
                        x={xFor(i)}
                        y={H - 5}
                        textAnchor="middle"
                        fill="#64748b"
                        fontSize="9"
                        fontFamily="JetBrains Mono"
                      >
                        {new Date(p.time).toLocaleTimeString('en-CA', {
                          timeZone: 'America/Toronto',
                          hour: '2-digit',
                          hour12: false,
                        })}
                        h
                      </text>
                    ) : null
                  )}
                </svg>
              </div>

              {/* Chart 2: Wind & MSLP */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-lg border border-[#1a2432] bg-[#070b10] p-3">
                  <div className="flex items-center justify-between text-[11px] font-mono mb-1">
                    <span className="text-slate-300 font-semibold">Wind &amp; Gusts (km/h)</span>
                    <span className="text-slate-400">
                      <span className="text-sky-400">━ Wind</span> ·{' '}
                      <span className="text-[#ffb32c]">╌ Gust</span>
                    </span>
                  </div>
                  <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-32">
                    <text x={4} y={PAD_T + 8} fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
                      {chartStats.maxW}
                    </text>
                    <text x={4} y={H - PAD_B} fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
                      0
                    </text>
                    <polyline
                      fill="none"
                      stroke="#ffb32c"
                      strokeWidth="1.6"
                      strokeDasharray="3 3"
                      points={buildPolyline(history.map((p) => p.windGustKmh), 0, chartStats.maxW)}
                    />
                    <polyline
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth="2.1"
                      points={buildPolyline(history.map((p) => p.windKmh), 0, chartStats.maxW)}
                    />
                  </svg>
                </div>

                <div className="rounded-lg border border-[#1a2432] bg-[#070b10] p-3">
                  <div className="flex items-center justify-between text-[11px] font-mono mb-1">
                    <span className="text-slate-300 font-semibold">MSLP (hPa) &amp; Precip</span>
                    <span className="text-slate-400">
                      {chartStats.minP}–{chartStats.maxP} hPa
                    </span>
                  </div>
                  <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-32">
                    <text x={4} y={PAD_T + 8} fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
                      {chartStats.maxP}
                    </text>
                    <text x={4} y={H - PAD_B} fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono">
                      {chartStats.minP}
                    </text>
                    {history.map((p, i) => {
                      const pr = p.precipMm ?? 0;
                      if (pr <= 0) return null;
                      const barH = Math.min(plotH * 0.65, pr * 18);
                      return (
                        <rect
                          key={`pr-${p.time}`}
                          x={xFor(i) - 4}
                          y={H - PAD_B - barH}
                          width={8}
                          height={barH}
                          fill="#2563eb"
                          opacity={0.55}
                          rx={1}
                        />
                      );
                    })}
                    <polyline
                      fill="none"
                      stroke="#a78bfa"
                      strokeWidth="2.1"
                      points={buildPolyline(history.map((p) => p.mslpHpa), chartStats.minP, chartStats.maxP)}
                    />
                  </svg>
                </div>
              </div>
            </div>
          ) : (
            <div className="h-32 rounded-lg border border-[#1a2432] bg-[#070b10] flex items-center justify-center text-xs text-slate-400">
              No historical station observations returned for this window.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
