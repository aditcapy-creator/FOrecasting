import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Clock, Search, X } from 'lucide-react';
import type { ModelCategoryId, ModelRunMeta, NwpModelId } from '../types';
import { MODEL_CATEGORIES, MODEL_CATALOG, computeCycleInfo, getModelEntry } from '../data/modelCatalog';

interface ModelSelectorDrawerProps {
  activeModelId: NwpModelId;
  activeForecastHour: number;
  modelRunMetaMap: Record<string, ModelRunMeta>;
  onSelectModel: (modelId: NwpModelId) => void;
}

export const ModelSelectorDrawer: React.FC<ModelSelectorDrawerProps> = ({
  activeModelId,
  activeForecastHour,
  modelRunMetaMap,
  onSelectModel,
}) => {
  const [open, setOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<'all' | ModelCategoryId>('all');
  const [query, setQuery] = useState('');

  const activeEntry = useMemo(() => getModelEntry(activeModelId), [activeModelId]);
  const activeMeta = modelRunMetaMap[activeModelId];
  const fallbackCycle = useMemo(() => computeCycleInfo(activeEntry), [activeEntry]);
  const activeCycleLabel = activeMeta?.cycleLabel || fallbackCycle.cycleLabel;
  const activeSourceKind = activeMeta?.sourceKind || activeEntry.defaultSourceKind;
  const activePct =
    activeEntry.maxHour > 0
      ? Math.max(0, Math.min(100, Math.round((activeForecastHour / activeEntry.maxHour) * 100)))
      : 100;

  const filteredCategories = useMemo(() => {
    const q = query.trim().toLowerCase();
    return MODEL_CATEGORIES.map((cat) => {
      if (activeCategory !== 'all' && cat.id !== activeCategory) return { ...cat, models: [] };
      const models = MODEL_CATALOG.filter((m) => {
        if (m.category !== cat.id) return false;
        if (!q) return true;
        return (
          m.badge.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          m.subtitle.toLowerCase().includes(q) ||
          m.providerLabel.toLowerCase().includes(q)
        );
      });
      return { ...cat, models };
    }).filter((cat) => cat.models.length > 0);
  }, [activeCategory, query]);

  const sourceBadgeClass = (kind: string) =>
    kind === 'Live API'
      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
      : kind === 'Derived'
      ? 'bg-amber-500/15 border-amber-500/40 text-[#ffb32c]'
      : 'bg-rose-500/15 border-rose-500/40 text-rose-300';

  return (
    <div className="relative">
      {/* Compact Trigger Button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full rounded-md bg-[#070b10] hover:bg-[#0e1620] border border-[#1f2e40] hover:border-[#ffb32c]/60 px-2.5 py-2 text-left transition-colors cursor-pointer space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="px-1.5 py-0.5 rounded bg-[#ffb32c] text-[#070b10] font-mono text-[10px] font-bold tracking-[0.04em] shrink-0">
              {activeEntry.badge}
            </span>
            <span className="text-[11px] font-semibold text-slate-100 truncate">
              {activeEntry.name}
            </span>
          </div>
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
              open ? 'rotate-180 text-[#ffb32c]' : ''
            }`}
          />
        </div>

        <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400">
          <span className="flex items-center gap-1.5 truncate">
            <span className="text-slate-200">{activeCycleLabel}</span>
            <span className="text-slate-600">·</span>
            <span>{activeEntry.resolutionLabel}</span>
            <span className="text-slate-600">·</span>
            <span>{activeEntry.maxHour > 0 ? `0–${activeEntry.maxHour}h` : 'OBS'}</span>
          </span>
          <span className={`px-1.5 py-px rounded border text-[9px] shrink-0 ${sourceBadgeClass(activeSourceKind)}`}>
            {activeSourceKind}
          </span>
        </div>

        {/* Horizon Progress Indicator */}
        <div className="h-1 w-full rounded-full bg-[#131d29] overflow-hidden">
          <div
            className="h-full bg-[#ffb32c] transition-all duration-150"
            style={{ width: `${Math.max(4, activePct)}%` }}
          />
        </div>
      </button>

      {/* Categorized Multi-Model Selector Drawer / Popover */}
      {open && (
        <>
          <div
            className="fixed inset-0 z-[490] bg-black/40 lg:bg-transparent"
            onClick={() => setOpen(false)}
          />
          <div className="fixed lg:absolute left-2 right-2 lg:left-0 lg:right-auto top-14 lg:top-full lg:mt-1.5 z-[500] lg:w-[430px] max-h-[74vh] bg-[#0b1118] border border-[#26384e] rounded-lg shadow-[0_18px_48px_rgba(0,0,0,0.88)] flex flex-col overflow-hidden">
            {/* Drawer Header */}
            <div className="px-3 py-2.5 bg-[#121c28] border-b border-[#1f2e40] space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-100">
                    Forecast Models &amp; Realtime Feeds
                  </div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {MODEL_CATALOG.length} sources · Cycles, Horizons &amp; Live API Status
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close model selector"
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-[#1b293a] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Search */}
              <div className="relative">
                <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter ECMWF, HRRR, MPAS, GEFS, GOES..."
                  className="w-full bg-[#070b10] border border-[#1f2c3d] rounded pl-7 pr-6 py-1 text-[11px] text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-[#ffb32c]"
                  autoFocus
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {/* Category Filter Chips */}
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setActiveCategory('all')}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer transition-colors ${
                    activeCategory === 'all'
                      ? 'bg-[#ffb32c] border-[#ffb32c] text-[#070b10] font-semibold'
                      : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  All ({MODEL_CATALOG.length})
                </button>
                {MODEL_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategory(cat.id)}
                    className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer transition-colors ${
                      activeCategory === cat.id
                        ? 'bg-[#ffb32c] border-[#ffb32c] text-[#070b10] font-semibold'
                        : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {cat.shortTitle}
                  </button>
                ))}
              </div>
            </div>

            {/* Categorized List */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#15202c]">
              {filteredCategories.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 font-mono">
                  No models matched "{query}"
                </div>
              ) : (
                filteredCategories.map((cat) => (
                  <div key={cat.id} className="p-2.5 space-y-1.5">
                    <div className="px-1 text-[10px] font-mono uppercase tracking-[0.08em] text-slate-400 flex items-center justify-between">
                      <span>{cat.title}</span>
                      <span>{cat.models.length}</span>
                    </div>
                    <div className="grid grid-cols-1 gap-1">
                      {cat.models.map((m) => {
                        const isSelected = m.id === activeModelId;
                        const meta = modelRunMetaMap[m.id];
                        const cyc = meta?.cycleLabel || computeCycleInfo(m).cycleLabel;
                        const src = meta?.sourceKind || m.defaultSourceKind;
                        const horizonPct =
                          isSelected && m.maxHour > 0
                            ? Math.max(4, Math.min(100, Math.round((activeForecastHour / m.maxHour) * 100)))
                            : 100;

                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              onSelectModel(m.id);
                              setOpen(false);
                            }}
                            className={`w-full text-left rounded-md border px-2.5 py-2 transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-[#162333] border-[#ffb32c]'
                                : 'bg-[#070b10] border-[#182330] hover:border-[#2a3e55] hover:bg-[#0e1620]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold shrink-0 ${
                                    isSelected
                                      ? 'bg-[#ffb32c] text-[#070b10]'
                                      : 'bg-[#141f2d] text-slate-100 border border-[#26384e]'
                                  }`}
                                >
                                  {m.badge}
                                </span>
                                <span className="text-[11.5px] font-semibold text-slate-100 truncate">
                                  {m.name}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`px-1.5 py-px rounded border text-[9px] font-mono ${sourceBadgeClass(
                                    src
                                  )}`}
                                >
                                  {src}
                                </span>
                                {isSelected && <Check className="w-3.5 h-3.5 text-[#ffb32c]" />}
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 mt-1 text-[10px] font-mono text-slate-400">
                              <span className="truncate">{m.subtitle}</span>
                              <span className="inline-flex items-center gap-1 text-slate-300 shrink-0 tabular-nums">
                                <Clock className="w-2.5 h-2.5 text-[#ffb32c]" />
                                {cyc} · {m.maxHour > 0 ? `0–${m.maxHour}h (${m.stepHours}h)` : 'Realtime'}
                              </span>
                            </div>

                            {/* Horizon Progress Bar */}
                            <div className="mt-1.5 flex items-center gap-2">
                              <div className="flex-1 h-1 rounded-full bg-[#131d29] overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    isSelected ? 'bg-[#ffb32c]' : 'bg-slate-600/70'
                                  }`}
                                  style={{ width: `${horizonPct}%` }}
                                />
                              </div>
                              <span className="text-[9px] font-mono text-slate-500 shrink-0">
                                {m.resolutionLabel}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
