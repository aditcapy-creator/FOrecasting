import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Layers, Search, ShieldAlert, X } from 'lucide-react';
import type { HrdpsAuditClassification, HrdpsParameterAuditEntry, NwpModelId } from '../types';
import {
  HRDPS_AUDIT_CATALOG,
  HRDPS_AUDIT_SUMMARY,
  HRDPS_DYN_ISBL_LEVELS,
  HRDPS_ISBL_LEVELS,
} from '../data/hrdpsParameters';

interface HrdpsAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeModelId: NwpModelId;
  activeForecastHour: number;
  activeFrameProduct: string | null;
  activeFrameStatus: 'checking' | 'available' | 'unavailable' | 'fallback' | 'idle';
  activeFrameReason?: string;
  preloadProgress?: { ready: number; total: number; failed: number } | null;
  activeOverlayKey?: string | null;
  onLoadOverlay?: (overlayKey: string, subMode?: string, requiresMinHour1?: boolean) => void;
}

const CLASSIFICATION_META: Record<
  HrdpsAuditClassification,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  HRDPS_RAW: {
    label: 'Raw MSC_HRDPS',
    shortLabel: 'HRDPS_RAW',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/50 text-emerald-300',
  },
  WEONG_RAW: {
    label: 'Raw MSC_HRDPS-WEonG',
    shortLabel: 'WEONG_RAW',
    badgeClass: 'bg-sky-500/15 border-sky-400/50 text-sky-300',
  },
  DERIVED_OR_ENGINE: {
    label: 'Derived / Engine',
    shortLabel: 'DERIVED',
    badgeClass: 'bg-amber-500/15 border-amber-400/50 text-amber-300',
  },
  EXTERNAL_OR_UNAVAILABLE_ON_HRDPS: {
    label: 'Unavailable on HRDPS',
    shortLabel: 'UNAVAILABLE',
    badgeClass: 'bg-rose-500/15 border-rose-400/50 text-rose-300',
  },
};

const SECTION_LABELS: Record<'ALL' | '4.1' | '4.2' | '4.3', string> = {
  ALL: 'All Sections (4.1–4.3)',
  '4.1': '4.1 Precip, Snow & P-Type',
  '4.2': '4.2 Thermo, Wind, Upper-Air & Clouds',
  '4.3': '4.3 Severe, Tropical & Long-Range',
};

export const HrdpsAuditModal: React.FC<HrdpsAuditModalProps> = ({
  isOpen,
  onClose,
  activeModelId,
  activeForecastHour,
  activeFrameProduct,
  activeFrameStatus,
  activeFrameReason,
  preloadProgress,
  activeOverlayKey,
  onLoadOverlay,
}) => {
  const [sectionFilter, setSectionFilter] = useState<'ALL' | '4.1' | '4.2' | '4.3'>('ALL');
  const [classFilter, setClassFilter] = useState<'ALL' | HrdpsAuditClassification>('ALL');
  const [wiredOnly, setWiredOnly] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HRDPS_AUDIT_CATALOG.filter((entry) => {
      if (sectionFilter !== 'ALL' && entry.section !== sectionFilter) return false;
      if (classFilter !== 'ALL' && entry.classification !== classFilter) return false;
      if (wiredOnly && !entry.wiredToMap) return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.subSection.toLowerCase().includes(q) ||
        entry.subSectionTitle.toLowerCase().includes(q) ||
        (entry.gribVariable || '').toLowerCase().includes(q) ||
        (entry.levelToken || '').toLowerCase().includes(q) ||
        (entry.overlayKey || '').toLowerCase().includes(q) ||
        entry.caveat.toLowerCase().includes(q)
      );
    });
  }, [sectionFilter, classFilter, wiredOnly, query]);

  if (!isOpen) return null;

  const formatHorizon = (entry: HrdpsParameterAuditEntry) => {
    if (entry.minHour === undefined && entry.maxHour === undefined) return '—';
    const lo = entry.minHour ?? 0;
    const hi = entry.maxHour ?? 48;
    return `F${String(lo).padStart(2, '0')}–F${String(hi).padStart(2, '0')}`;
  };
  const frameStatusLabel = {
    checking: 'CHECKING',
    available: 'AVAILABLE',
    unavailable: 'UNAVAILABLE',
    fallback: 'FALLBACK',
    idle: 'NO ACTIVE PRODUCT',
  }[activeFrameStatus];
  const frameStatusClass = {
    checking: 'border-sky-400/40 bg-sky-500/10 text-sky-200',
    available: 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200',
    unavailable: 'border-rose-400/40 bg-rose-500/10 text-rose-200',
    fallback: 'border-amber-400/40 bg-amber-500/10 text-amber-200',
    idle: 'border-slate-500/40 bg-slate-500/10 text-slate-300',
  }[activeFrameStatus];

  return (
    <div
      className="fixed inset-0 z-[1200] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="hrdps-audit-modal-title"
    >
      <div
        className="w-full max-w-6xl max-h-[90vh] bg-[#090e14] border border-[#1f2e40] rounded-lg shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 bg-[#101822] border-b border-[#1d2b3c] flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#ffb32c] shrink-0" />
              <h2
                id="hrdps-audit-modal-title"
                className="text-sm sm:text-base font-semibold text-slate-100 truncate"
              >
                Continental HRDPS 2.5 km &amp; WEonG Parameter Audit (Sections 4.1–4.3)
              </h2>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Verified ECCC MSC Datamart GRIB2 coverage (`RLatLon0.0225`, PT000H–PT048H). Missing levels and out-of-horizon fields fail closed as{' '}
              <span className="font-mono text-rose-300">unavailable</span> without extrapolation.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              <span className="text-slate-400">
                FRAME {activeModelId.toUpperCase()} F{String(activeForecastHour).padStart(3, '0')}
                {activeFrameProduct ? ` · ${activeFrameProduct}` : ''}
              </span>
              <span className={`rounded border px-1.5 py-0.5 ${frameStatusClass}`}>
                {frameStatusLabel}
              </span>
              {preloadProgress && (
                <span
                  className={`rounded border px-1.5 py-0.5 ${
                    preloadProgress.ready >= preloadProgress.total
                      ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-sky-400/40 bg-sky-500/10 text-sky-200'
                  }`}
                  title="Decoded or rendered forecast frames currently cached in memory"
                >
                  PRELOADED {preloadProgress.ready}/{preloadProgress.total}
                  {preloadProgress.failed ? ` · ${preloadProgress.failed} failed` : ''}
                </span>
              )}
              {activeFrameReason && (
                <span className="basis-full text-slate-400 break-words">{activeFrameReason}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close HRDPS audit modal"
            className="p-1.5 rounded bg-[#0a1017] border border-[#1f2c3d] text-slate-400 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary Counters & Empirical Level Matrix */}
        <div className="px-4 py-2.5 bg-[#070b10] border-b border-[#182230] space-y-2 shrink-0">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono tabular-nums">
            <button
              type="button"
              onClick={() => setClassFilter('ALL')}
              className={`px-2.5 py-1.5 rounded border text-left cursor-pointer transition-colors ${
                classFilter === 'ALL'
                  ? 'bg-[#ffb32c]/15 border-[#ffb32c] text-[#ffb32c]'
                  : 'bg-[#0b1118] border-[#1b2736] text-slate-300 hover:border-slate-500'
              }`}
            >
              <div className="text-[9.5px] uppercase text-slate-400">Total Audited</div>
              <div className="text-sm font-bold">{HRDPS_AUDIT_CATALOG.length}</div>
            </button>
            {(
              [
                'HRDPS_RAW',
                'WEONG_RAW',
                'DERIVED_OR_ENGINE',
                'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS',
              ] as const
            ).map((cls) => {
              const meta = CLASSIFICATION_META[cls];
              const active = classFilter === cls;
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => setClassFilter(active ? 'ALL' : cls)}
                  className={`px-2.5 py-1.5 rounded border text-left cursor-pointer transition-colors ${
                    active
                      ? meta.badgeClass
                      : 'bg-[#0b1118] border-[#1b2736] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="text-[9.5px] uppercase text-slate-400 truncate">{meta.label}</div>
                  <div className="text-sm font-bold">{HRDPS_AUDIT_SUMMARY[cls]}</div>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
            <div className="truncate">
              <span className="text-slate-300">28 ISBL Levels:</span>{' '}
              <span className="text-slate-400 tabular-nums">{HRDPS_ISBL_LEVELS.join(', ')} mb</span>
            </div>
            <div className="truncate">
              <span className="text-slate-300">5 Dynamic ISBL (ABSV / VVEL):</span>{' '}
              <span className="text-amber-300 tabular-nums">{HRDPS_DYN_ISBL_LEVELS.join(', ')} mb</span>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="px-4 py-2 bg-[#0b1118] border-b border-[#182230] flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-1">
            {(['ALL', '4.1', '4.2', '4.3'] as const).map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => setSectionFilter(sec)}
                className={`px-2.5 py-1 rounded text-[10.5px] font-mono border cursor-pointer transition-colors ${
                  sectionFilter === sec
                    ? 'bg-sky-500/20 border-sky-400 text-sky-200 font-semibold'
                    : 'bg-[#070b10] border-[#1f2c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                {SECTION_LABELS[sec]}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-300 px-2 py-1 rounded bg-[#070b10] border border-[#1f2c3d] cursor-pointer">
            <input
              type="checkbox"
              checked={wiredOnly}
              onChange={(e) => setWiredOnly(e.target.checked)}
              className="accent-[#ffb32c] cursor-pointer"
            />
            <span>Map Layers Only</span>
          </label>

          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search parameter, GRIB variable (WEASN, PROBSNSQ), level, or caveat…"
              className="w-full bg-[#070b10] border border-[#1f2c3d] rounded pl-8 pr-7 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ffb32c]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <span className="text-[10.5px] font-mono tabular-nums text-slate-400">
            {filteredEntries.length} / {HRDPS_AUDIT_CATALOG.length}
          </span>
        </div>

        {/* Table Body */}
        <div className="flex-1 overflow-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-[#101822] border-b border-[#1f2e40] text-[10px] font-mono uppercase tracking-[0.06em] text-slate-400">
              <tr>
                <th className="py-2 px-3 w-[86px]">Sec</th>
                <th className="py-2 px-3 min-w-[210px]">Parameter</th>
                <th className="py-2 px-3 w-[140px]">Classification</th>
                <th className="py-2 px-3 min-w-[170px]">GRIB Variable / Level</th>
                <th className="py-2 px-3 w-[116px]">Rule / Horizon</th>
                <th className="py-2 px-3 min-w-[230px]">Operational Note / Caveat</th>
                <th className="py-2 px-3 w-[108px] text-right">Map Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#141e2b]">
              {filteredEntries.map((entry) => {
                const clsMeta = CLASSIFICATION_META[entry.classification];
                const isActive = Boolean(entry.overlayKey && activeOverlayKey === entry.overlayKey);
                return (
                  <tr
                    key={entry.id}
                    className={`hover:bg-[#0e1620] transition-colors ${
                      isActive ? 'bg-[#ffb32c]/5' : ''
                    }`}
                  >
                    <td className="py-2 px-3 align-top font-mono tabular-nums text-[10.5px] text-slate-400">
                      <div className="text-slate-200 font-semibold">{entry.subSection}</div>
                      <div className="text-[9.5px] text-slate-500 leading-tight mt-0.5">
                        {entry.subSectionTitle}
                      </div>
                    </td>
                    <td className="py-2 px-3 align-top text-slate-100 font-medium leading-snug">
                      <div>{entry.name}</div>
                      {entry.overlayKey && (
                        <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                          overlay: {entry.overlayKey}
                          {entry.subMode ? ` (${entry.subMode})` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 align-top">
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9.5px] font-mono font-semibold ${clsMeta.badgeClass}`}
                      >
                        {clsMeta.shortLabel}
                      </span>
                      <div className="text-[10px] font-mono text-slate-400 mt-1">{entry.stream}</div>
                    </td>
                    <td className="py-2 px-3 align-top font-mono text-[10.5px] text-slate-200">
                      <div className="break-words">{entry.gribVariable || '—'}</div>
                      {entry.levelToken && (
                        <div className="text-[10px] text-sky-300 mt-0.5 break-words">
                          {entry.levelToken}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 align-top font-mono tabular-nums text-[10.5px] text-slate-300">
                      <div>{entry.accumulationRule}</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">{formatHorizon(entry)}</div>
                    </td>
                    <td className="py-2 px-3 align-top text-[11px] text-slate-300 leading-relaxed">
                      {entry.caveat}
                    </td>
                    <td className="py-2 px-3 align-top text-right">
                      {entry.wiredToMap && entry.overlayKey && onLoadOverlay ? (
                        <button
                          type="button"
                          onClick={() => {
                            onLoadOverlay(
                              entry.overlayKey!,
                              entry.subMode,
                              (entry.minHour ?? 0) >= 1,
                            );
                            onClose();
                          }}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono border cursor-pointer transition-colors whitespace-nowrap ${
                            isActive
                              ? 'bg-[#ffb32c]/20 border-[#ffb32c] text-[#ffb32c] font-semibold'
                              : 'bg-[#101924] border-[#26384d] text-slate-200 hover:border-[#ffb32c] hover:text-[#ffb32c]'
                          }`}
                        >
                          {isActive ? (
                            <>
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Active</span>
                            </>
                          ) : (
                            <span>Load Layer</span>
                          )}
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
                          {entry.classification === 'EXTERNAL_OR_UNAVAILABLE_ON_HRDPS' ? (
                            <>
                              <ShieldAlert className="w-3 h-3 text-rose-400/70" />
                              <span>N/A</span>
                            </>
                          ) : (
                            <span>Catalog</span>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filteredEntries.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-xs text-slate-400">
                    No audited HRDPS parameters match your filter criteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
