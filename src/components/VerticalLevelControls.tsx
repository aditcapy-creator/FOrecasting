import React from 'react';
import { Layers } from 'lucide-react';
import type { NwpLevelOption, NwpModelId } from '../types';
import {
  AGL_DEPTH_PRESETS,
  PRESSURE_LEVELS_37,
  QUICK_PRESSURE_PRESETS,
  SLAB_PRESETS,
  formatLevelDisplay,
  pressureToApproxAltitudeLabel,
  type OverlayCatalogItem,
} from '../data/nwpProducts';
import {
  getHrdpsAllowedPressureLevels,
  isHrdpsOptionAllowed,
} from '../data/hrdpsParameters';

interface VerticalLevelControlsProps {
  item: OverlayCatalogItem;
  nwpModel?: NwpModelId;
  currentLevel: NwpLevelOption;
  currentSubMode: string;
  onChangeLevel: (level: NwpLevelOption) => void;
  onChangeSubMode: (subMode: string) => void;
  compact?: boolean;
}

const SLAB_TOP_MIN_GAP_STEPS = 1;

function parseLayerToIndices(level: string, pressureLevels: readonly number[]): {
  isSurfaceBottom: boolean;
  isAgl: boolean;
  botIdx: number;
  topIdx: number;
} {
  if (level.startsWith('agl_')) {
    return {
      isSurfaceBottom: true,
      isAgl: true,
      botIdx: 0,
      topIdx: Math.min(pressureLevels.length - 1, Math.max(1, Math.floor(pressureLevels.length / 2))),
    };
  }
  if (level === 'sfc') {
    return { isSurfaceBottom: true, isAgl: false, botIdx: 0, topIdx: Math.min(pressureLevels.length - 1, 2) };
  }
  if (level.includes('_')) {
    const [bStr, tStr] = level.split('_');
    const isSurfaceBottom = bStr === 'sfc';
    const bNum = isSurfaceBottom ? pressureLevels[0] ?? 1000 : Number(bStr);
    const tNum = Number(tStr);
    const botIdx = findClosestPressureIndex(Number.isFinite(bNum) ? bNum : 850, pressureLevels);
    let topIdx = findClosestPressureIndex(Number.isFinite(tNum) ? tNum : 500, pressureLevels);
    if (topIdx <= botIdx) topIdx = Math.min(pressureLevels.length - 1, botIdx + 1);
    return { isSurfaceBottom, isAgl: false, botIdx, topIdx };
  }
  const singleNum = Number(level);
  const idx = findClosestPressureIndex(Number.isFinite(singleNum) ? singleNum : 850, pressureLevels);
  return {
    isSurfaceBottom: false,
    isAgl: false,
    botIdx: Math.max(0, Math.min(Math.max(0, pressureLevels.length - 2), idx)),
    topIdx: Math.min(pressureLevels.length - 1, idx + 1),
  };
}

function findClosestPressureIndex(pHpa: number, pressureLevels: readonly number[]): number {
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < pressureLevels.length; i++) {
    const diff = Math.abs(pressureLevels[i] - pHpa);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export const VerticalLevelControls: React.FC<VerticalLevelControlsProps> = ({
  item,
  nwpModel,
  currentLevel,
  currentSubMode,
  onChangeLevel,
  onChangeSubMode,
  compact = false,
}) => {
  const isHrdps = nwpModel === 'hrdps';
  const pressureLevels = isHrdps ? getHrdpsAllowedPressureLevels(item.key) : PRESSURE_LEVELS_37;
  const allowedLevelSet = new Set<number>(pressureLevels);

  const visibleQuickPresets = isHrdps
    ? QUICK_PRESSURE_PRESETS.filter((p) => allowedLevelSet.has(Number(p)))
    : QUICK_PRESSURE_PRESETS;
  const visibleSlabPresets = isHrdps
    ? SLAB_PRESETS.filter((preset) => {
        const [b, t] = preset.id.split('_');
        const botOk = b === 'sfc' || (Boolean(b) && allowedLevelSet.has(Number(b)));
        const topOk = Boolean(t) && allowedLevelSet.has(Number(t));
        return botOk && topOk;
      })
    : SLAB_PRESETS;
  const visibleWindows = isHrdps
    ? item.windowOptions?.filter((w) => isHrdpsOptionAllowed(item.key, 'window', w.id))
    : item.windowOptions;
  const visibleSubModes = isHrdps
    ? item.subModeOptions?.filter((sm) => isHrdpsOptionAllowed(item.key, 'subMode', sm.id))
    : item.subModeOptions;

  const hasSingleSlider = item.controlMode === 'single';
  const hasLayerSlider = item.controlMode === 'layer';
  const hasAglOnly = !hasSingleSlider && !hasLayerSlider && Boolean(item.aglPresets?.length);
  const hasWindows = Boolean(visibleWindows?.length);
  const hasSubModes = Boolean(visibleSubModes?.length);

  if (!hasSingleSlider && !hasLayerSlider && !hasAglOnly && !hasWindows && !hasSubModes) {
    return null;
  }

  const maxIdx = Math.max(1, pressureLevels.length - 1);
  const isSfcSingle = currentLevel === 'sfc';
  const singlePressure = isSfcSingle
    ? pressureLevels[0] ?? 1000
    : Number(currentLevel) || Number(item.defaultLevel) || 500;
  const singleIdx = findClosestPressureIndex(singlePressure, pressureLevels);

  const layerState = parseLayerToIndices(currentLevel || item.defaultLevel || '850_700', pressureLevels);
  const layerBotP = layerState.isSurfaceBottom ? pressureLevels[0] ?? 1000 : pressureLevels[layerState.botIdx];
  const layerTopP = pressureLevels[layerState.topIdx];

  const handleBotSliderChange = (nextBotIdx: number) => {
    const clampedBot = Math.max(0, Math.min(layerState.topIdx - SLAB_TOP_MIN_GAP_STEPS, nextBotIdx));
    const botLabel = clampedBot === 0 && layerState.isSurfaceBottom ? 'sfc' : String(pressureLevels[clampedBot]);
    onChangeLevel(`${botLabel}_${pressureLevels[layerState.topIdx]}`);
  };

  const handleTopSliderChange = (nextTopIdx: number) => {
    const clampedTop = Math.min(maxIdx, Math.max(layerState.botIdx + SLAB_TOP_MIN_GAP_STEPS, nextTopIdx));
    const botLabel = layerState.isSurfaceBottom ? 'sfc' : String(pressureLevels[layerState.botIdx]);
    onChangeLevel(`${botLabel}_${pressureLevels[clampedTop]}`);
  };

  const leftPct = (layerState.botIdx / maxIdx) * 100;
  const rightPct = (layerState.topIdx / maxIdx) * 100;

  return (
    <div
      className={`${
        compact ? 'space-y-2' : 'px-3.5 py-2.5 bg-[#090e14] border-y border-[#16202c] space-y-2.5'
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Single-Level Stepped Isobaric Slider (1000 mb -> 100 mb across 37 levels) */}
      {hasSingleSlider && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums">
            <span className="text-slate-400 uppercase tracking-[0.06em] flex items-center gap-1">
              <Layers className="w-3 h-3 text-[#ffb32c]" />
              <span>Level</span>
            </span>
            <span className="text-[#ffb32c] font-semibold">
              {isSfcSingle
                ? 'Sfc / 10m (~1000 hPa)'
                : `${pressureLevels[singleIdx]} mb/hPa · ${pressureToApproxAltitudeLabel(
                    pressureLevels[singleIdx]
                  )}`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {item.allowSurface && (
              <button
                type="button"
                onClick={() => onChangeLevel('sfc')}
                className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer shrink-0 transition-colors ${
                  isSfcSingle
                    ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                    : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                Sfc
              </button>
            )}
            <div className="flex-1 flex flex-col gap-0.5">
              <input
                type="range"
                aria-label="Isobaric pressure level slider"
                min={0}
                max={maxIdx}
                step={1}
                value={singleIdx}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  onChangeLevel(String(pressureLevels[idx]));
                }}
                className="w-full accent-[#ffb32c] cursor-pointer h-1.5"
              />
              <div className="flex justify-between text-[9px] font-mono tabular-nums text-slate-500">
                <span>{pressureLevels[0]}</span>
                <span>700</span>
                <span>500</span>
                <span>250 mb</span>
                {pressureLevels[maxIdx] < 250 && <span>{pressureLevels[maxIdx]} mb</span>}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1">
            {visibleQuickPresets.map((p) => {
              const active = !isSfcSingle && String(pressureLevels[singleIdx]) === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => onChangeLevel(p)}
                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono tabular-nums border cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                      : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Dual-Handle Layer / Slab Slider */}
      {hasLayerSlider && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums">
            <span className="text-slate-400 uppercase tracking-[0.06em] flex items-center gap-1">
              <Layers className="w-3 h-3 text-[#ffb32c]" />
              <span>Layer Slab</span>
            </span>
            <span className="text-[#ffb32c] font-semibold">
              {layerState.isAgl
                ? formatLevelDisplay(currentLevel)
                : `${layerState.isSurfaceBottom ? 'Sfc' : `${layerBotP}`}–${layerTopP} mb`}
            </span>
          </div>

          {/* Synchronized Dual-Handle Range Track */}
          <div className="space-y-1">
            <div className="relative h-5 flex items-center">
              <div className="absolute left-0 right-0 h-1.5 rounded-full bg-[#15202c]" />
              {!layerState.isAgl && (
                <div
                  className="absolute h-1.5 rounded-full bg-[#ffb32c]/70 pointer-events-none"
                  style={{
                    left: `${leftPct}%`,
                    width: `${Math.max(4, rightPct - leftPct)}%`,
                  }}
                />
              )}
              <input
                type="range"
                aria-label="Layer bottom pressure handle"
                min={0}
                max={maxIdx}
                step={1}
                value={layerState.botIdx}
                onChange={(e) => handleBotSliderChange(Number(e.target.value))}
                className="fot-dual-range absolute inset-0 w-full appearance-none bg-transparent pointer-events-none z-[2]"
              />
              <input
                type="range"
                aria-label="Layer top pressure handle"
                min={0}
                max={maxIdx}
                step={1}
                value={layerState.topIdx}
                onChange={(e) => handleTopSliderChange(Number(e.target.value))}
                className="fot-dual-range absolute inset-0 w-full appearance-none bg-transparent pointer-events-none z-[3]"
              />
            </div>

            <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-slate-500">
              <span>Bot: {layerState.isSurfaceBottom ? 'Sfc' : `${layerBotP} mb`}</span>
              <span>Top: {layerTopP} mb ({pressureToApproxAltitudeLabel(layerTopP).split('·')[0].trim()})</span>
            </div>
          </div>

          {/* Quick Slab Presets + Optional Sfc Bottom Anchor */}
          <div className="flex flex-wrap gap-1">
            {item.allowSurface && (
              <button
                type="button"
                onClick={() => {
                  const topP = pressureLevels[Math.min(pressureLevels.length - 1, Math.max(1, layerState.topIdx))];
                  const fallbackBot = pressureLevels.includes(1000) ? 1000 : pressureLevels[0];
                  onChangeLevel(layerState.isSurfaceBottom ? `${fallbackBot}_${topP}` : `sfc_${topP}`);
                }}
                className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border cursor-pointer transition-colors ${
                  layerState.isSurfaceBottom && !layerState.isAgl
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-semibold'
                    : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                Sfc Base
              </button>
            )}
            {visibleSlabPresets.slice(0, compact ? 6 : 8).map((preset) => {
              const active = currentLevel === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onChangeLevel(preset.id)}
                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono tabular-nums border cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                      : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {item.allowAglPresets && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <span className="text-[9px] font-mono uppercase text-slate-500 mr-0.5">AGL:</span>
              {AGL_DEPTH_PRESETS.map((agl) => {
                const active = currentLevel === agl.id;
                return (
                  <button
                    key={agl.id}
                    type="button"
                    onClick={() => onChangeLevel(agl.id)}
                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono tabular-nums border cursor-pointer transition-colors ${
                      active
                        ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                        : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {agl.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* AGL-Only Depth Presets (e.g., SRH 0-500m / 0-1km / 0-3km, Bulk Richardson) */}
      {hasAglOnly && item.aglPresets && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[9px] font-mono uppercase text-slate-500 mr-0.5">Depth:</span>
          {item.aglPresets.map((agl) => {
            const active = (currentLevel || item.defaultLevel) === agl.id;
            return (
              <button
                key={agl.id}
                type="button"
                onClick={() => onChangeLevel(agl.id)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono tabular-nums border cursor-pointer transition-colors ${
                  active
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                    : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                {agl.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Inline Time-Window Pills (1h, 2h, 3h, 6h, 12h, 24h, 48h, 120h, Total) */}
      {hasWindows && visibleWindows && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[9px] font-mono uppercase text-slate-500 mr-0.5">Window:</span>
          {visibleWindows.map((win) => {
            const activeVal = currentSubMode === 'default' ? item.defaultWindow : currentSubMode;
            const active = activeVal === win.id;
            return (
              <button
                key={win.id}
                type="button"
                onClick={() => onChangeSubMode(win.id)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono tabular-nums border cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                    : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                {win.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Inline Sub-Mode Pills */}
      {hasSubModes && visibleSubModes && (
        <div className="flex flex-wrap items-center gap-1">
          {visibleSubModes.map((sm) => {
            const activeVal = currentSubMode === 'default' ? item.defaultSubMode : currentSubMode;
            const active = activeVal === sm.id;
            return (
              <button
                key={sm.id}
                type="button"
                onClick={() => onChangeSubMode(sm.id)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer transition-colors ${
                  active
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                    : 'bg-[#0c1219] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                {sm.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
