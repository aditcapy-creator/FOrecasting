import React from 'react';
import type { HodographPayload } from '../types';

interface HodographPanelProps {
  data: HodographPayload | null;
  loading: boolean;
}

export const HodographPanel: React.FC<HodographPanelProps> = ({ data, loading }) => {
  if (loading) {
    return (
      <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg p-3 text-xs font-mono text-[#ffb32c]">
        Computing vertical wind profile &amp; Bunkers hodograph...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg p-3 text-[11px] text-slate-400 leading-relaxed">
        Click anywhere on the map to generate an interactive SPC-style Hodograph (0–1/0–3/Eff SRH, Bunkers RM/LM &amp; Corfidi MCS vectors).
      </div>
    );
  }

  const size = 240;
  const cx = size / 2;
  const cy = size / 2;
  const maxKt = 85;
  const scale = (size * 0.44) / maxKt;

  const toXY = (uKt: number, vKt: number): [number, number] => [
    cx + uKt * scale,
    cy - vKt * scale,
  ];

  const colorForHeight = (hM: number): string => {
    if (hM <= 1200) return '#38bdf8'; // 0-1 km cyan
    if (hM <= 3200) return '#34d399'; // 1-3 km green
    if (hM <= 6200) return '#fbbf24'; // 3-6 km amber
    return '#c084fc'; // 6+ km violet
  };

  const rmXY = toXY(data.bunkersRight.uKt, data.bunkersRight.vKt);
  const lmXY = toXY(data.bunkersLeft.uKt, data.bunkersLeft.vKt);
  const cuXY = toXY(data.corfidiUp.uKt, data.corfidiUp.vKt);
  const cdXY = toXY(data.corfidiDown.uKt, data.corfidiDown.vKt);

  const sfcPt = data.levels[0];
  const sfcXY = sfcPt ? toXY(sfcPt.uKt, sfcPt.vKt) : [cx, cy];

  return (
    <div className="bg-[#0c1219] border border-[#1a2432] rounded-lg p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-slate-100">
            Interactive Hodograph · {data.modelLabel}
          </div>
          <div className="text-[10px] font-mono text-slate-400 tabular-nums">
            {data.lat.toFixed(3)}, {data.lng.toFixed(3)} · F{String(data.forecastHour).padStart(2, '0')} · {data.sourceKind}
          </div>
        </div>
        <span className="text-[9.5px] font-mono text-sky-300 border border-sky-500/40 bg-sky-500/10 rounded px-1.5 py-0.5">
          kt rings
        </span>
      </div>

      {/* SVG Hodograph Canvas */}
      <div className="flex justify-center bg-[#070b10] border border-[#17202b] rounded-lg p-2">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible">
          {/* Speed Rings 20, 40, 60, 80 kt */}
          {[20, 40, 60, 80].map((ringKt) => (
            <g key={ringKt}>
              <circle
                cx={cx}
                cy={cy}
                r={ringKt * scale}
                fill="none"
                stroke="#1c2938"
                strokeWidth="1"
                strokeDasharray={ringKt === 40 || ringKt === 80 ? undefined : '2 3'}
              />
              <text
                x={cx + 2}
                y={cy - ringKt * scale + 9}
                fill="#64748b"
                fontSize="8.5"
                fontFamily="IBM Plex Mono, monospace"
              >
                {ringKt}
              </text>
            </g>
          ))}

          {/* Crosshairs */}
          <line x1={8} y1={cy} x2={size - 8} y2={cy} stroke="#1c2938" strokeWidth="1" />
          <line x1={cx} y1={8} x2={cx} y2={size - 8} stroke="#1c2938" strokeWidth="1" />

          {/* Shaded 0-3 km SRH Inflow Polygon */}
          {data.levels.length >= 2 && (
            <polygon
              points={[
                `${rmXY[0].toFixed(1)},${rmXY[1].toFixed(1)}`,
                ...data.levels
                  .filter((lv) => lv.heightAglM <= 3500)
                  .map((lv) => {
                    const [x, y] = toXY(lv.uKt, lv.vKt);
                    return `${x.toFixed(1)},${y.toFixed(1)}`;
                  }),
              ].join(' ')}
              fill="#38bdf8"
              fillOpacity="0.11"
            />
          )}

          {/* Height-Colored Wind Trace Segments */}
          {data.levels.slice(0, -1).map((lv, idx) => {
            const next = data.levels[idx + 1];
            const [x1, y1] = toXY(lv.uKt, lv.vKt);
            const [x2, y2] = toXY(next.uKt, next.vKt);
            return (
              <line
                key={lv.pressureMb}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={colorForHeight(next.heightAglM)}
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            );
          })}

          {/* Storm-Relative Critical Angle Line (Sfc to RM) */}
          <line
            x1={sfcXY[0]}
            y1={sfcXY[1]}
            x2={rmXY[0]}
            y2={rmXY[1]}
            stroke="#94a3b8"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Isobaric Level Nodes */}
          {data.levels.map((lv) => {
            const [x, y] = toXY(lv.uKt, lv.vKt);
            const showLbl = [1000, 850, 700, 500, 300].includes(lv.pressureMb);
            return (
              <g key={`pt-${lv.pressureMb}`}>
                <circle cx={x} cy={y} r="2.6" fill={colorForHeight(lv.heightAglM)} stroke="#070b10" strokeWidth="0.9" />
                {showLbl && (
                  <text
                    x={x + 4}
                    y={y - 3}
                    fill="#cbd5e1"
                    fontSize="8"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {lv.pressureMb === 1000 ? 'Sfc' : lv.pressureMb}
                  </text>
                )}
              </g>
            );
          })}

          {/* Bunkers Right (RM) & Left (LM) */}
          <circle cx={rmXY[0]} cy={rmXY[1]} r="4" fill="#ffb32c" stroke="#070b10" strokeWidth="1.2" />
          <text x={rmXY[0] + 6} y={rmXY[1] + 3} fill="#ffb32c" fontSize="9" fontWeight="700" fontFamily="IBM Plex Mono, monospace">
            RM
          </text>
          <circle cx={lmXY[0]} cy={lmXY[1]} r="3.5" fill="#94a3b8" stroke="#070b10" strokeWidth="1.2" />
          <text x={lmXY[0] + 5} y={lmXY[1] + 3} fill="#94a3b8" fontSize="8.5" fontFamily="IBM Plex Mono, monospace">
            LM
          </text>

          {/* Corfidi Up/Down Markers */}
          <rect x={cuXY[0] - 2.5} y={cuXY[1] - 2.5} width="5" height="5" fill="#2dd4bf" />
          <text x={cuXY[0] + 5} y={cuXY[1] + 3} fill="#2dd4bf" fontSize="8" fontFamily="IBM Plex Mono, monospace">
            CU
          </text>
          <rect x={cdXY[0] - 2.5} y={cdXY[1] - 2.5} width="5" height="5" fill="#f472b6" />
          <text x={cdXY[0] + 5} y={cdXY[1] + 3} fill="#f472b6" fontSize="8" fontFamily="IBM Plex Mono, monospace">
            CD
          </text>
        </svg>
      </div>

      {/* Height Color Legend */}
      <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 px-1">
        <span className="text-[#38bdf8]">■ 0–1km</span>
        <span className="text-[#34d399]">■ 1–3km</span>
        <span className="text-[#fbbf24]">■ 3–6km</span>
        <span className="text-[#c084fc]">■ 6+km</span>
      </div>

      {/* Tabular Shear / SRH / Composite Readouts */}
      <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums bg-[#070b10] border border-[#17202b] rounded-lg p-2">
        <div>
          <div className="text-slate-500">0–1 SRH</div>
          <div className="text-slate-100 font-semibold">{data.srh01} m²/s²</div>
        </div>
        <div>
          <div className="text-slate-500">0–3 SRH</div>
          <div className="text-slate-100 font-semibold">{data.srh03} m²/s²</div>
        </div>
        <div>
          <div className="text-slate-500">Eff SRH</div>
          <div className="text-sky-300 font-semibold">{data.effSrh} m²/s²</div>
        </div>
        <div>
          <div className="text-slate-500">0–1 Shear</div>
          <div className="text-slate-100">{data.shear01Kt} kt</div>
        </div>
        <div>
          <div className="text-slate-500">0–6 Shear</div>
          <div className="text-slate-100">{data.shear06Kt} kt</div>
        </div>
        <div>
          <div className="text-slate-500">Eff Shear</div>
          <div className="text-sky-300">{data.effShearKt} kt</div>
        </div>
        <div>
          <div className="text-slate-500">SBCAPE</div>
          <div className="text-[#ffb32c]">{data.sbcape} J/kg</div>
        </div>
        <div>
          <div className="text-slate-500">STP(Eff)</div>
          <div className="text-emerald-300 font-semibold">{data.stpEff}</div>
        </div>
        <div>
          <div className="text-slate-500">SCP</div>
          <div className="text-amber-300 font-semibold">{data.scp}</div>
        </div>
      </div>

      <div className="text-[9.5px] font-mono text-slate-400 flex items-center justify-between px-0.5 tabular-nums">
        <span>
          Bunkers RM: <b className="text-[#ffb32c]">{data.bunkersRight.dirDeg}°/{data.bunkersRight.spdKt}kt</b>
        </span>
        <span>
          Inflow: <b className="text-slate-200">{data.effInflowBaseM}–{data.effInflowTopM}m</b>
        </span>
      </div>
    </div>
  );
};
