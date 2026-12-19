import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Edit3,
  FileText,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  ConfidenceLevel,
  OutlookState,
  PolarVortexState,
  StormStatus,
  StormWatch,
  TeleconnectionCode,
  TeleconnectionItem,
  TeleconnectionPhase,
  ThreatLevel,
} from '../types';
import { formatShortTimestamp } from '../utils/weatherMath';
import { ThreatBadge } from './ThreatBadge';

interface LongRangeOutlookViewProps {
  teleconnections: TeleconnectionItem[];
  outlookState: OutlookState;
  storms: StormWatch[];
  isAdmin: boolean;
  onSaveTeleconnection: (item: TeleconnectionItem) => Promise<void>;
  onSaveOutlookState: (state: OutlookState) => Promise<void>;
  onSaveStorm: (
    stormData: Omit<StormWatch, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'>,
    existingId?: string
  ) => Promise<void>;
  onDeleteStorm: (stormId: string) => Promise<void>;
  onTriggerOutlookSync: () => Promise<string>;
}

const PHASES: TeleconnectionPhase[] = [
  'Strongly Negative',
  'Negative',
  'Slightly Negative',
  'Neutral',
  'Slightly Positive',
  'Positive',
  'Strongly Positive',
];

const CONFIDENCES: ConfidenceLevel[] = ['Low', 'Medium', 'High'];
const PV_STATES: PolarVortexState[] = ['Normal', 'Stretched', 'Displaced', 'Split', 'SSW Watch'];
const STORM_STATUSES: StormStatus[] = ['Monitoring', 'Watch', 'Advisory', 'Active', 'Archived'];

interface DriverDraft {
  phase: TeleconnectionPhase;
  confidence: ConfidenceLevel;
  customCommentary: string;
  impactNote: string;
  observedValue: string;
  isManualOverride: boolean;
}

function formatQuickDate(iso?: string): string {
  if (!iso) return 'NOT SET';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'NOT SET';
  return d
    .toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    .toUpperCase();
}

function formatSavedTime(iso?: string): string {
  if (!iso) return 'NOT SAVED';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'NOT SAVED';
  const datePart = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase();
  const timePart = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${datePart}, ${timePart}`;
}

function phaseBadgeTone(phase: TeleconnectionPhase, isManualRequired: boolean): string {
  if (isManualRequired) return 'text-slate-400';
  if (phase.includes('Strongly Positive')) return 'text-[#ffb32c]';
  if (phase.includes('Positive')) return 'text-sky-400';
  if (phase.includes('Strongly Negative')) return 'text-rose-400';
  if (phase.includes('Negative')) return 'text-[#2dd4bf]';
  return 'text-slate-400';
}

export const LongRangeOutlookView: React.FC<LongRangeOutlookViewProps> = ({
  teleconnections,
  outlookState,
  storms,
  isAdmin,
  onSaveTeleconnection,
  onSaveOutlookState,
  onSaveStorm,
  onDeleteStorm,
  onTriggerOutlookSync,
}) => {
  const [focusedCode, setFocusedCode] = useState<TeleconnectionCode>('AO');
  const [overrideEditCode, setOverrideEditCode] = useState<TeleconnectionCode | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [feedNotesOpen, setFeedNotesOpen] = useState(false);

  const cardRefs = useRef<Partial<Record<TeleconnectionCode, HTMLDivElement | null>>>({});

  // Per-driver draft state map so every stacked card can be edited independently
  const [drafts, setDrafts] = useState<Record<string, DriverDraft>>({});
  const [savingCode, setSavingCode] = useState<string | null>(null);

  useEffect(() => {
    const next: Record<string, DriverDraft> = {};
    teleconnections.forEach((t) => {
      next[t.code] = {
        phase: t.phase,
        confidence: t.confidence,
        customCommentary: t.customCommentary || '',
        impactNote: t.impactNote,
        observedValue: String(t.observedValue),
        isManualOverride: t.isManualOverride,
      };
    });
    setDrafts(next);
  }, [teleconnections]);

  // PV & MJO edit toggles
  const [editingPv, setEditingPv] = useState(false);
  const [pvStateDraft, setPvStateDraft] = useState<PolarVortexState>(outlookState.pvState);
  const [pvNoteDraft, setPvNoteDraft] = useState(outlookState.pvCouplingNote);
  const [pvManualDraft, setPvManualDraft] = useState(outlookState.pvIsManualOverride);

  const [editingMjo, setEditingMjo] = useState(false);
  const [mjoPhaseDraft, setMjoPhaseDraft] = useState(String(outlookState.mjoPhase));
  const [mjoAmpDraft, setMjoAmpDraft] = useState(String(outlookState.mjoAmplitude));
  const [mjoTrajDraft, setMjoTrajDraft] = useState(outlookState.mjoTrajectory);
  const [mjoNoteDraft, setMjoNoteDraft] = useState(outlookState.mjoPatternNote);
  const [mjoManualDraft, setMjoManualDraft] = useState(outlookState.mjoIsManualOverride);

  const [feedNotesDraft, setFeedNotesDraft] = useState(outlookState.feedNotes);

  // Storms to Watch filter & CRUD modal
  const [stormFilterStatus, setStormFilterStatus] = useState<'ALL' | StormStatus>('ALL');
  const [stormSearch, setStormSearch] = useState('');
  const [stormFormOpen, setStormFormOpen] = useState(false);
  const [editingStorm, setEditingStorm] = useState<StormWatch | null>(null);
  const [stormDraft, setStormDraft] = useState({
    stormName: '',
    stormCode: 'FOT-26W07',
    dateWindow: '',
    peakImpactTime: '',
    confidence: 'Medium' as ConfidenceLevel,
    expectedTrack: '',
    affectedRegions: '',
    status: 'Watch' as StormStatus,
    threatLevel: 'YELLOW' as ThreatLevel,
  });
  const [confirmDeleteStormId, setConfirmDeleteStormId] = useState<string | null>(null);

  const filteredStorms = useMemo(() => {
    const q = stormSearch.trim().toLowerCase();
    return storms.filter((s) => {
      if (stormFilterStatus !== 'ALL' && s.status !== stormFilterStatus) return false;
      if (!q) return true;
      return (
        s.stormName.toLowerCase().includes(q) ||
        s.stormCode.toLowerCase().includes(q) ||
        s.affectedRegions.toLowerCase().includes(q)
      );
    });
  }, [storms, stormFilterStatus, stormSearch]);

  const handleGlobalSync = async () => {
    setSyncing(true);
    setSyncMessage('');
    try {
      const msg = await onTriggerOutlookSync();
      setSyncMessage(msg);
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const updateDraft = (code: TeleconnectionCode, patch: Partial<DriverDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [code]: {
        ...(prev[code] || {
          phase: 'Neutral',
          confidence: 'Medium',
          customCommentary: '',
          impactNote: '',
          observedValue: '0',
          isManualOverride: false,
        }),
        ...patch,
      },
    }));
  };

  const handleSaveDriver = async (item: TeleconnectionItem) => {
    if (!isAdmin) return;
    const d = drafts[item.code];
    if (!d) return;
    setSavingCode(item.code);
    try {
      const numVal = Number(d.observedValue) || 0;
      await onSaveTeleconnection({
        ...item,
        observedValue: numVal,
        observedStatus: `${numVal >= 0 ? '+' : ''}${numVal.toFixed(2)} SD (${d.phase})`,
        phase: d.phase,
        confidence: d.confidence,
        impactNote: d.impactNote.trim(),
        customCommentary: d.customCommentary.trim(),
        isManualOverride: d.isManualOverride,
        lastSyncedAt: new Date().toISOString(),
      });
      setSyncMessage(`Saved ${item.code} projection.`);
      setOverrideEditCode(null);
    } finally {
      setSavingCode(null);
    }
  };

  const handleClearDriver = async (item: TeleconnectionItem) => {
    if (!isAdmin) return;
    setSavingCode(item.code);
    try {
      await onSaveTeleconnection({
        ...item,
        customCommentary: '',
        isManualOverride: false,
      });
      updateDraft(item.code, { customCommentary: '', isManualOverride: false });
      setSyncMessage(`Cleared manual override and projection commentary for ${item.code}.`);
    } finally {
      setSavingCode(null);
    }
  };

  const focusDriver = (code: TeleconnectionCode, openOverride = false) => {
    setFocusedCode(code);
    if (openOverride && isAdmin) {
      setOverrideEditCode(code);
    }
    const el = cardRefs.current[code];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const handleSavePv = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveOutlookState({
      ...outlookState,
      pvState: pvStateDraft,
      pvCouplingNote: pvNoteDraft.trim(),
      pvIsManualOverride: pvManualDraft,
      pvLastSyncedAt: new Date().toISOString(),
    });
    setEditingPv(false);
  };

  const handleSaveMjo = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveOutlookState({
      ...outlookState,
      mjoPhase: Math.max(0, Math.min(8, Number(mjoPhaseDraft) || 0)),
      mjoAmplitude: Math.max(0, Math.min(6, Number(mjoAmpDraft) || 0)),
      mjoTrajectory: mjoTrajDraft.trim(),
      mjoPatternNote: mjoNoteDraft.trim(),
      mjoIsManualOverride: mjoManualDraft,
      mjoLastSyncedAt: new Date().toISOString(),
    });
    setEditingMjo(false);
  };

  const openNewStormForm = () => {
    setEditingStorm(null);
    setStormDraft({
      stormName: '',
      stormCode: `FOT-26W0${storms.length + 4}`,
      dateWindow: 'Dec 21 – Dec 22',
      peakImpactTime: 'Dec 21 · 18:00 – 03:00 EST',
      confidence: 'Medium',
      expectedTrack: '',
      affectedRegions: 'GTA, Golden Horseshoe, Hwy 401 Corridor',
      status: 'Monitoring',
      threatLevel: 'YELLOW',
    });
    setStormFormOpen(true);
  };

  const openEditStormForm = (st: StormWatch) => {
    setEditingStorm(st);
    setStormDraft({
      stormName: st.stormName,
      stormCode: st.stormCode,
      dateWindow: st.dateWindow,
      peakImpactTime: st.peakImpactTime,
      confidence: st.confidence,
      expectedTrack: st.expectedTrack,
      affectedRegions: st.affectedRegions,
      status: st.status,
      threatLevel: st.threatLevel,
    });
    setStormFormOpen(true);
  };

  const handleSaveStormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveStorm(stormDraft, editingStorm?.id);
    setStormFormOpen(false);
  };

  // Polar Vortex 10 hPa Zonal Wind SVG geometry
  const pvSeries = outlookState.pvZonalWindSeries || [];
  const pvW = 860;
  const pvH = 150;
  const pvPadL = 44;
  const pvPadR = 20;
  const pvPadT = 18;
  const pvPadB = 26;
  const minW = Math.min(-6, ...pvSeries.map((p) => p.windMs));
  const maxW = Math.max(35, ...pvSeries.map((p) => p.windMs));
  const mapPvX = (idx: number) =>
    pvPadL + (idx / Math.max(1, pvSeries.length - 1)) * (pvW - pvPadL - pvPadR);
  const mapPvY = (w: number) =>
    pvH - pvPadB - ((w - minW) / Math.max(1, maxW - minW)) * (pvH - pvPadT - pvPadB);
  const zeroY = mapPvY(0);
  const todayIdx = pvSeries.findIndex((p) => p.dayOffset === 0);

  return (
    <div className="bg-ops-grid min-h-[calc(100vh-56px)]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-10 py-8 space-y-8">
        {/* Top Editorial Header matching reference Screenshot 3 */}
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <div className="text-[11px] font-mono tracking-[0.18em] text-slate-400 uppercase">
              LONG-RANGE OUTLOOK
            </div>
            <h1 className="text-3xl sm:text-4xl font-display font-bold tracking-tight text-slate-100">
              Teleconnections &amp; polar vortex
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
              The quick look at the top carries the current index status. Below it, each pattern
              driver holds the projected phase, confidence and forecast commentary for the coming
              window, with the standing Southern Ontario impact note. Manual overrides stay active
              until an administrator clears or replaces them.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 lg:pt-2 shrink-0">
            <span className="text-[11px] font-mono tracking-[0.1em] text-slate-400 uppercase mr-1">
              SYNCED {formatSavedTime(outlookState.lastGlobalSyncAt)}
            </span>

            {isAdmin && (
              <button
                type="button"
                onClick={handleGlobalSync}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono tracking-[0.1em] uppercase bg-[#0c1219] hover:bg-[#141d29] text-slate-200 border border-[#1f2c3d] rounded-lg cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? 'SYNCING...' : 'SYNC FEEDS'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setFeedNotesDraft(outlookState.feedNotes);
                setFeedNotesOpen((o) => !o);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono tracking-[0.1em] uppercase bg-[#0c1219] hover:bg-[#141d29] text-slate-300 border border-[#1f2c3d] rounded-lg cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#ffb32c]" />
              <span>FEED NOTES</span>
            </button>
          </div>
        </div>

        {syncMessage && (
          <div className="bg-[#0c1219] border border-[#ffb32c]/45 text-[#ffb32c] text-xs font-mono px-4 py-2.5 rounded-lg">
            {syncMessage}
          </div>
        )}

        {/* Feed Notes Drawer */}
        {feedNotesOpen && (
          <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-display font-semibold text-slate-100">
                Feed Notes, Data Sources &amp; Override Behavior
              </h2>
              <button
                type="button"
                onClick={() => setFeedNotesOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono text-slate-300 bg-[#070b10] border border-[#17202b] rounded-lg p-3">
              <div>NOAA CPC Teleconnections: AO, NAO, PNA (Daily ASCII)</div>
              <div>MSC GeoMet / Open-Meteo: Radar WMS &amp; Hourly NWP</div>
              <div>Last Global Sync: {formatShortTimestamp(outlookState.lastGlobalSyncAt)}</div>
            </div>
            {isAdmin ? (
              <div className="space-y-2">
                <textarea
                  rows={3}
                  value={feedNotesDraft}
                  onChange={(e) => setFeedNotesDraft(e.target.value)}
                  className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg p-2.5 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                />
                <button
                  type="button"
                  onClick={async () => {
                    await onSaveOutlookState({ ...outlookState, feedNotes: feedNotesDraft.trim() });
                    setFeedNotesOpen(false);
                  }}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded-lg cursor-pointer"
                >
                  Save Feed Notes
                </button>
              </div>
            ) : (
              <p className="text-xs text-slate-300 leading-relaxed">{outlookState.feedNotes}</p>
            )}
          </div>
        )}

        {/* Section A: CURRENT STATUS · QUICK LOOK (6-cell segmented strip) */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tracking-[0.14em] uppercase text-slate-400">
            <span>CURRENT STATUS · QUICK LOOK</span>
            <span>{isAdmin ? 'CLICK A CELL TO OVERRIDE' : 'CLICK A CELL TO INSPECT'}</span>
          </div>

          <div className="bg-[#0c1219] border border-[#1a2432] rounded-xl grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-[#1a2432] overflow-hidden">
            {teleconnections.map((t) => {
              const isManualReq = t.feedSource.toLowerCase().includes('manual') && !t.isManualOverride;
              const valStr = isManualReq
                ? '—'
                : t.observedValue >= 0
                ? `+${t.observedValue.toFixed(2)}`
                : t.observedValue.toFixed(2);
              const tagStr = isManualReq ? 'MANUAL' : t.phase.toUpperCase();
              const selected = t.code === focusedCode;

              return (
                <button
                  key={t.code}
                  type="button"
                  onClick={() => focusDriver(t.code, true)}
                  className={`text-left p-4 transition-colors cursor-pointer space-y-2 ${
                    selected ? 'bg-[#111924]' : 'hover:bg-[#101720]'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono tracking-[0.12em] text-slate-400">
                    <span>{t.code}</span>
                    <Pencil className="w-3 h-3 text-slate-500" />
                  </div>
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-xl font-mono font-bold text-slate-100 tabular-nums">
                      {valStr}
                    </span>
                    <span
                      className={`text-[10px] font-mono tracking-[0.08em] uppercase ${phaseBadgeTone(
                        t.phase,
                        isManualReq
                      )}`}
                    >
                      {tagStr}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono tracking-[0.08em] text-slate-500 uppercase">
                    {isManualReq ? 'NOT SET' : formatQuickDate(t.lastSyncedAt)}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section B: PATTERN DRIVERS & FORECAST SETUP (Stacked Horizontal Cards) */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center justify-between gap-2 text-[10px] font-mono tracking-[0.14em] uppercase text-slate-400">
                <span>PATTERN DRIVERS &amp; FORECAST SETUP</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                {isAdmin
                  ? 'Set the projected phase and confidence for each driver, then add the forecast reasoning that the client board should read. The Southern Ontario impact note is reference material and always stays visible.'
                  : 'Projected teleconnection phases, duty meteorologist confidence, and standing Southern Ontario winter impact guidance.'}
              </p>
            </div>
            <span className="text-[10px] font-mono tracking-[0.14em] uppercase text-slate-500">
              {isAdmin ? 'ADMIN · PROJECTIONS & COMMENTARY' : 'CLIENT BRIEFING'}
            </span>
          </div>

          <div className="space-y-4">
            {teleconnections.map((item) => {
              const d = drafts[item.code] || {
                phase: item.phase,
                confidence: item.confidence,
                customCommentary: item.customCommentary || '',
                impactNote: item.impactNote,
                observedValue: String(item.observedValue),
                isManualOverride: item.isManualOverride,
              };
              const isManualReq =
                item.feedSource.toLowerCase().includes('manual') && !item.isManualOverride;
              const hasProjectionSaved =
                item.isManualOverride || Boolean((item.customCommentary || '').trim());
              const isFocused = focusedCode === item.code;
              const showOverrideInputs = isAdmin && overrideEditCode === item.code;

              return (
                <div
                  key={item.code}
                  ref={(el) => {
                    cardRefs.current[item.code] = el;
                  }}
                  className={`bg-[#0c1219] border rounded-xl p-5 transition-colors ${
                    isFocused ? 'border-[#2b3b50]' : 'border-[#1a2432]'
                  }`}
                >
                  {/* Card Top Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#16202c]">
                    <div className="flex items-baseline gap-2.5">
                      <span className="font-mono text-sm font-bold text-slate-100">{item.code}</span>
                      <span className="text-xs text-slate-400">{item.name}</span>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span className="text-[11px] font-mono text-slate-300 tabular-nums">
                        {isManualReq
                          ? '—  MANUAL ENTRY REQUIRED'
                          : `${item.observedValue >= 0 ? '+' : ''}${item.observedValue.toFixed(2)}  ${item.phase.toUpperCase()}`}
                      </span>
                      <span
                        className={`px-2 py-0.5 text-[10px] font-mono tracking-[0.08em] uppercase rounded border ${
                          hasProjectionSaved
                            ? 'bg-[#ffb32c]/10 text-[#ffb32c] border-[#ffb32c]/45'
                            : 'bg-[#070b10] text-slate-400 border-[#243244]'
                        }`}
                      >
                        {hasProjectionSaved ? 'PROJECTION SAVED' : 'NO PROJECTION'}
                      </span>
                    </div>
                  </div>

                  {/* Two-Column Body */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4 items-start">
                    {/* Left: Southern Ontario Impact Reference + Optional Observed Override */}
                    <div className="lg:col-span-5 space-y-3">
                      <p className="text-xs text-slate-300 leading-relaxed">
                        <span className="font-mono text-[10px] tracking-[0.1em] uppercase text-slate-400 mr-1.5">
                          SOUTHERN ONTARIO IMPACT ·
                        </span>
                        {item.impactNote}
                      </p>

                      {isAdmin && (
                        <div>
                          <button
                            type="button"
                            onClick={() =>
                              setOverrideEditCode(showOverrideInputs ? null : item.code)
                            }
                            className="inline-flex items-center gap-1.5 text-[10px] font-mono tracking-[0.1em] uppercase text-slate-400 hover:text-[#ffb32c] cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>
                              {showOverrideInputs
                                ? 'Hide Observed / Impact Override'
                                : 'Edit Observed SD / Impact Note'}
                            </span>
                          </button>

                          {showOverrideInputs && (
                            <div className="mt-2.5 p-3 bg-[#070b10] border border-[#1a2432] rounded-lg space-y-2 text-xs">
                              <div className="grid grid-cols-2 gap-2 items-center">
                                <div>
                                  <label className="block text-[10px] font-mono text-slate-400 mb-1">
                                    Observed SD
                                  </label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={d.observedValue}
                                    onChange={(e) =>
                                      updateDraft(item.code, {
                                        observedValue: e.target.value,
                                        isManualOverride: true,
                                      })
                                    }
                                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded px-2 py-1 font-mono text-slate-100"
                                  />
                                </div>
                                <label className="inline-flex items-center gap-2 text-slate-300 pt-4 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={d.isManualOverride}
                                    onChange={(e) =>
                                      updateDraft(item.code, {
                                        isManualOverride: e.target.checked,
                                      })
                                    }
                                    className="accent-[#ffb32c]"
                                  />
                                  <span className="text-[11px]">Lock manual override</span>
                                </label>
                              </div>
                              <div>
                                <label className="block text-[10px] font-mono text-slate-400 mb-1">
                                  Southern Ontario Impact Note
                                </label>
                                <textarea
                                  rows={2}
                                  value={d.impactNote}
                                  onChange={(e) =>
                                    updateDraft(item.code, { impactNote: e.target.value })
                                  }
                                  className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded px-2 py-1.5 text-xs text-slate-100"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right: Projected Phase, Confidence & Forecast Commentary */}
                    <div className="lg:col-span-7 space-y-3">
                      {isAdmin ? (
                        <>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[10px] font-mono tracking-[0.12em] uppercase text-slate-400 mb-1.5">
                                PROJECTED PHASE
                              </label>
                              <select
                                value={d.phase}
                                onChange={(e) =>
                                  updateDraft(item.code, {
                                    phase: e.target.value as TeleconnectionPhase,
                                    isManualOverride: true,
                                  })
                                }
                                className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                              >
                                {PHASES.map((p) => (
                                  <option key={p} value={p}>
                                    {p}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[10px] font-mono tracking-[0.12em] uppercase text-slate-400 mb-1.5">
                                CONFIDENCE
                              </label>
                              <select
                                value={d.confidence}
                                onChange={(e) =>
                                  updateDraft(item.code, {
                                    confidence: e.target.value as ConfidenceLevel,
                                  })
                                }
                                className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
                              >
                                {CONFIDENCES.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div>
                            <label className="block text-[10px] font-mono tracking-[0.12em] uppercase text-slate-400 mb-1.5">
                              FORECAST COMMENTARY
                            </label>
                            <textarea
                              rows={2}
                              value={d.customCommentary}
                              onChange={(e) =>
                                updateDraft(item.code, { customCommentary: e.target.value })
                              }
                              placeholder="Forecast-specific reasoning for Southern Ontario, e.g. ridge retrogression timing and the storm window it opens."
                              className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-[#ffb32c]"
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={savingCode === item.code}
                                onClick={() => handleSaveDriver(item)}
                                className="px-3.5 py-2 bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] text-[11px] font-mono font-bold tracking-[0.08em] uppercase rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {savingCode === item.code ? 'SAVING...' : 'SAVE PROJECTION'}
                              </button>
                              <button
                                type="button"
                                disabled={savingCode === item.code}
                                onClick={() => handleClearDriver(item)}
                                className="px-3 py-2 bg-[#070b10] hover:bg-[#141d29] text-slate-300 border border-[#1f2c3d] text-[11px] font-mono tracking-[0.08em] uppercase rounded-lg transition-colors cursor-pointer"
                              >
                                CLEAR
                              </button>
                            </div>

                            <span className="text-[10px] font-mono tracking-[0.08em] text-slate-500 uppercase">
                              SAVED {formatSavedTime(item.lastSyncedAt)}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="space-y-3">
                          <div className="grid grid-cols-2 gap-3 bg-[#070b10] border border-[#17202b] rounded-lg p-3 text-xs">
                            <div>
                              <div className="text-[10px] font-mono text-slate-500 uppercase">
                                Projected Phase
                              </div>
                              <div className="font-semibold text-slate-100 mt-0.5">{item.phase}</div>
                            </div>
                            <div>
                              <div className="text-[10px] font-mono text-slate-500 uppercase">
                                Confidence
                              </div>
                              <div className="font-semibold text-[#ffb32c] mt-0.5">
                                {item.confidence}
                              </div>
                            </div>
                          </div>
                          {item.customCommentary && (
                            <div className="text-xs text-slate-300 bg-[#070b10] border border-[#17202b] rounded-lg p-3 leading-relaxed">
                              <span className="text-[10px] font-mono text-slate-500 uppercase block mb-1">
                                Forecast Commentary
                              </span>
                              {item.customCommentary}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Section C: MJO & Polar Vortex Status */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* MJO Card */}
          <div className="lg:col-span-4 bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#16202c]">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-100">
                  Madden-Julian Oscillation (MJO)
                </h2>
                <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                  SYNCED {formatSavedTime(outlookState.mjoLastSyncedAt)}
                </p>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setMjoPhaseDraft(String(outlookState.mjoPhase));
                    setMjoAmpDraft(String(outlookState.mjoAmplitude));
                    setMjoTrajDraft(outlookState.mjoTrajectory);
                    setMjoNoteDraft(outlookState.mjoPatternNote);
                    setMjoManualDraft(outlookState.mjoIsManualOverride);
                    setEditingMjo((e) => !e);
                  }}
                  className="p-1.5 bg-[#070b10] hover:bg-[#141d29] border border-[#1f2c3d] text-slate-200 rounded-lg cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {editingMjo && isAdmin ? (
              <form onSubmit={handleSaveMjo} className="space-y-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">Phase (0–8)</label>
                    <input
                      type="number"
                      min={0}
                      max={8}
                      value={mjoPhaseDraft}
                      onChange={(e) => {
                        setMjoPhaseDraft(e.target.value);
                        setMjoManualDraft(true);
                      }}
                      className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Amplitude (RMM)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      max={6}
                      value={mjoAmpDraft}
                      onChange={(e) => {
                        setMjoAmpDraft(e.target.value);
                        setMjoManualDraft(true);
                      }}
                      className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 font-mono text-slate-100"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Propagation Trajectory</label>
                  <input
                    type="text"
                    value={mjoTrajDraft}
                    onChange={(e) => setMjoTrajDraft(e.target.value)}
                    className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Ontario Pattern Note</label>
                  <textarea
                    rows={2}
                    value={mjoNoteDraft}
                    onChange={(e) => setMjoNoteDraft(e.target.value)}
                    className="w-full bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={mjoManualDraft}
                    onChange={(e) => setMjoManualDraft(e.target.checked)}
                    className="accent-[#ffb32c]"
                  />
                  <span>Lock as Manual Override</span>
                </label>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] font-semibold rounded-lg cursor-pointer"
                  >
                    Save MJO
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingMjo(false)}
                    className="px-3 py-1.5 bg-[#070b10] border border-[#1f2c3d] text-slate-300 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 bg-[#070b10] border border-[#17202b] rounded-lg p-3">
                  <div>
                    <div className="text-[10px] font-mono text-slate-500 uppercase">Current Phase</div>
                    <div className="text-xl font-mono font-bold text-[#ffb32c] tabular-nums mt-0.5">
                      {outlookState.mjoPhase === 0 ? 'Inactive' : `Phase ${outlookState.mjoPhase}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-mono text-slate-500 uppercase">RMM Amplitude</div>
                    <div className="text-xl font-mono font-bold text-slate-100 tabular-nums mt-0.5">
                      {outlookState.mjoAmplitude.toFixed(2)}
                    </div>
                  </div>
                </div>
                <div className="text-xs">
                  <span className="text-[10px] font-mono text-slate-500 uppercase block mb-0.5">
                    Propagation Trajectory
                  </span>
                  <span className="text-slate-200">{outlookState.mjoTrajectory}</span>
                </div>
                <div className="text-xs">
                  <span className="text-[10px] font-mono text-slate-500 uppercase block mb-0.5">
                    Ontario Pattern Implications
                  </span>
                  <p className="text-slate-300 leading-relaxed">{outlookState.mjoPatternNote}</p>
                </div>
              </div>
            )}
          </div>

          {/* Polar Vortex 10 hPa Zonal Wind Card */}
          <div className="lg:col-span-8 bg-[#0c1219] border border-[#1a2432] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#16202c]">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-base font-display font-semibold text-slate-100">
                  Polar Vortex Status — 60°N 10 hPa Zonal Mean Zonal Wind
                </h2>
                <span className="px-2.5 py-0.5 text-[10px] font-mono font-semibold uppercase bg-[#ffb32c]/12 text-[#ffb32c] border border-[#ffb32c]/45 rounded">
                  State: {outlookState.pvState}
                </span>
              </div>

              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setPvStateDraft(outlookState.pvState);
                    setPvNoteDraft(outlookState.pvCouplingNote);
                    setPvManualDraft(outlookState.pvIsManualOverride);
                    setEditingPv((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-[#070b10] hover:bg-[#141d29] text-slate-200 border border-[#1f2c3d] rounded-lg cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Override PV Status</span>
                </button>
              )}
            </div>

            {editingPv && isAdmin && (
              <form
                onSubmit={handleSavePv}
                className="bg-[#070b10] border border-[#1a2432] rounded-lg p-3.5 space-y-2.5 text-xs"
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Polar Vortex State</label>
                    <select
                      value={pvStateDraft}
                      onChange={(e) => {
                        setPvStateDraft(e.target.value as PolarVortexState);
                        setPvManualDraft(true);
                      }}
                      className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                    >
                      {PV_STATES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-slate-400 mb-1">
                      Tropospheric Coupling / Lag Note
                    </label>
                    <input
                      type="text"
                      value={pvNoteDraft}
                      onChange={(e) => setPvNoteDraft(e.target.value)}
                      className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-slate-300">
                    <input
                      type="checkbox"
                      checked={pvManualDraft}
                      onChange={(e) => setPvManualDraft(e.target.checked)}
                      className="accent-[#ffb32c]"
                    />
                    <span>Lock as Manual Override</span>
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 bg-[#ffb32c] text-[#070b10] font-semibold rounded-lg cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingPv(false)}
                      className="px-3 py-1.5 bg-[#0c1219] border border-[#1f2c3d] text-slate-300 rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </form>
            )}

            <p className="text-xs text-slate-300 leading-relaxed">{outlookState.pvCouplingNote}</p>

            <div className="overflow-x-auto bg-[#070b10] border border-[#17202b] rounded-lg p-2.5">
              <svg viewBox={`0 0 ${pvW} ${pvH}`} className="w-full min-w-[560px] h-[150px] block tabular-nums">
                <line
                  x1={pvPadL}
                  y1={zeroY}
                  x2={pvW - pvPadR}
                  y2={zeroY}
                  stroke="#f43f5e"
                  strokeWidth={1.6}
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="5 4"
                />
                <text x={8} y={zeroY + 3} fill="#fda4af" fontSize={10} fontFamily="JetBrains Mono">
                  0 m/s
                </text>

                <line
                  x1={pvPadL}
                  y1={mapPvY(20)}
                  x2={pvW - pvPadR}
                  y2={mapPvY(20)}
                  stroke="#1a2432"
                  strokeDasharray="3 3"
                />
                <text
                  x={8}
                  y={mapPvY(20) + 3}
                  fill="#64748b"
                  fontSize={10}
                  fontFamily="JetBrains Mono"
                >
                  +20
                </text>

                {todayIdx >= 0 && (
                  <line
                    x1={mapPvX(todayIdx)}
                    y1={pvPadT}
                    x2={mapPvX(todayIdx)}
                    y2={pvH - pvPadB}
                    stroke="#475569"
                    strokeDasharray="2 2"
                  />
                )}

                <polyline
                  fill="none"
                  stroke="#2dd4bf"
                  strokeWidth={2.6}
                  vectorEffect="non-scaling-stroke"
                  points={pvSeries
                    .filter((p) => !p.isForecast)
                    .map((p, i) => `${mapPvX(i).toFixed(1)},${mapPvY(p.windMs).toFixed(1)}`)
                    .join(' ')}
                />

                {todayIdx >= 0 && (
                  <polyline
                    fill="none"
                    stroke="#ffb32c"
                    strokeWidth={2.4}
                    strokeDasharray="5 3"
                    vectorEffect="non-scaling-stroke"
                    points={pvSeries
                      .slice(todayIdx)
                      .map(
                        (p, i) =>
                          `${mapPvX(todayIdx + i).toFixed(1)},${mapPvY(p.windMs).toFixed(1)}`
                      )
                      .join(' ')}
                  />
                )}

                {pvSeries.map((p, idx) => (
                  <g key={p.label}>
                    <circle
                      cx={mapPvX(idx)}
                      cy={mapPvY(p.windMs)}
                      r={2.5}
                      fill={p.isForecast ? '#ffb32c' : '#2dd4bf'}
                    />
                    {(idx % 3 === 0 || p.dayOffset === 0) && (
                      <text
                        x={mapPvX(idx)}
                        y={pvH - 8}
                        textAnchor="middle"
                        fill={p.dayOffset === 0 ? '#ffb32c' : '#94a3b8'}
                        fontSize={9}
                        fontFamily="JetBrains Mono"
                      >
                        {p.label}
                      </text>
                    )}
                  </g>
                ))}
              </svg>
            </div>
            <div className="font-mono text-[10px] text-slate-500">
              Solid cyan: Observed · Dashed amber: GEFS Forecast · Red dashed: 0 m/s SSW Reversal Threshold
            </div>
          </div>
        </section>

        {/* Section D: Storms to Watch Tracker */}
        <section className="bg-[#0c1219] border border-[#1a2432] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#16202c] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-display font-semibold text-slate-100">
                Storms to Watch Tracker ({filteredStorms.length})
              </h2>
              <p className="text-xs text-slate-400">
                Medium- to extended-range winter storm threats monitored for Southern Ontario &amp; GTA portfolios.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={stormSearch}
                onChange={(e) => setStormSearch(e.target.value)}
                placeholder="Filter storms or regions..."
                className="bg-[#070b10] border border-[#1f2c3d] rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
              />
              <select
                value={stormFilterStatus}
                onChange={(e) => setStormFilterStatus(e.target.value as 'ALL' | StormStatus)}
                className="bg-[#070b10] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-[#ffb32c]"
              >
                <option value="ALL">All Statuses</option>
                {STORM_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>

              {isAdmin && (
                <button
                  type="button"
                  onClick={openNewStormForm}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Storm</span>
                </button>
              )}
            </div>
          </div>

          {stormFormOpen && isAdmin && (
            <form
              onSubmit={handleSaveStormSubmit}
              className="p-5 bg-[#070b10] border-b border-[#1a2432] space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">
                  {editingStorm ? 'Edit Tracked Storm' : 'Add Storm to Watch'}
                </h3>
                <button
                  type="button"
                  onClick={() => setStormFormOpen(false)}
                  className="text-slate-400 hover:text-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-slate-400 mb-1">Storm Name *</label>
                  <input
                    type="text"
                    required
                    value={stormDraft.stormName}
                    onChange={(e) => setStormDraft({ ...stormDraft, stormName: e.target.value })}
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Storm ID *</label>
                  <input
                    type="text"
                    required
                    value={stormDraft.stormCode}
                    onChange={(e) => setStormDraft({ ...stormDraft, stormCode: e.target.value })}
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Threat Level</label>
                  <select
                    value={stormDraft.threatLevel}
                    onChange={(e) =>
                      setStormDraft({ ...stormDraft, threatLevel: e.target.value as ThreatLevel })
                    }
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="GREEN">GREEN</option>
                    <option value="YELLOW">YELLOW</option>
                    <option value="RED">RED</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Date Window *</label>
                  <input
                    type="text"
                    required
                    value={stormDraft.dateWindow}
                    onChange={(e) => setStormDraft({ ...stormDraft, dateWindow: e.target.value })}
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Peak Impact Time *</label>
                  <input
                    type="text"
                    required
                    value={stormDraft.peakImpactTime}
                    onChange={(e) =>
                      setStormDraft({ ...stormDraft, peakImpactTime: e.target.value })
                    }
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Confidence</label>
                  <select
                    value={stormDraft.confidence}
                    onChange={(e) =>
                      setStormDraft({
                        ...stormDraft,
                        confidence: e.target.value as ConfidenceLevel,
                      })
                    }
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  >
                    {CONFIDENCES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Status</label>
                  <select
                    value={stormDraft.status}
                    onChange={(e) =>
                      setStormDraft({ ...stormDraft, status: e.target.value as StormStatus })
                    }
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  >
                    {STORM_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Expected Track &amp; Evolution *</label>
                  <textarea
                    rows={2}
                    required
                    value={stormDraft.expectedTrack}
                    onChange={(e) =>
                      setStormDraft({ ...stormDraft, expectedTrack: e.target.value })
                    }
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Affected Regions / Impacts *</label>
                  <textarea
                    rows={2}
                    required
                    value={stormDraft.affectedRegions}
                    onChange={(e) =>
                      setStormDraft({ ...stormDraft, affectedRegions: e.target.value })
                    }
                    className="w-full bg-[#0c1219] border border-[#1f2c3d] rounded-lg px-2.5 py-1.5 text-slate-100"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setStormFormOpen(false)}
                  className="px-3 py-1.5 bg-[#0c1219] border border-[#1f2c3d] text-slate-300 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] font-semibold rounded-lg cursor-pointer"
                >
                  {editingStorm ? 'Update Storm' : 'Save Storm'}
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#16202c] bg-[#070b10]/70 text-[10px] font-mono tracking-[0.12em] uppercase text-slate-400">
                  <th className="py-3 px-4">Threat</th>
                  <th className="py-3 px-4">Storm / ID</th>
                  <th className="py-3 px-4">Window &amp; Peak Impact</th>
                  <th className="py-3 px-4">Confidence</th>
                  <th className="py-3 px-4">Expected Track &amp; Evolution</th>
                  <th className="py-3 px-4">Affected Regions</th>
                  <th className="py-3 px-4">Status</th>
                  {isAdmin && <th className="py-3 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#16202c] text-xs">
                {filteredStorms.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 8 : 7} className="py-8 text-center text-slate-500">
                      No tracked storms match the current filter.
                    </td>
                  </tr>
                ) : (
                  filteredStorms.map((storm) => (
                    <tr key={storm.id} className="hover:bg-[#101822] transition-colors">
                      <td className="py-3 px-4 align-top">
                        <ThreatBadge level={storm.threatLevel} compact />
                      </td>
                      <td className="py-3 px-4 align-top">
                        <div className="font-medium text-slate-100">{storm.stormName}</div>
                        <div className="font-mono text-[11px] text-[#ffb32c]">{storm.stormCode}</div>
                      </td>
                      <td className="py-3 px-4 align-top font-mono">
                        <div className="text-slate-200">{storm.dateWindow}</div>
                        <div className="text-[11px] text-slate-400">{storm.peakImpactTime}</div>
                      </td>
                      <td className="py-3 px-4 align-top font-medium text-slate-200">
                        {storm.confidence}
                      </td>
                      <td className="py-3 px-4 align-top text-slate-300 max-w-sm leading-relaxed">
                        {storm.expectedTrack}
                      </td>
                      <td className="py-3 px-4 align-top text-slate-300 max-w-xs">
                        {storm.affectedRegions}
                      </td>
                      <td className="py-3 px-4 align-top font-mono text-slate-200">{storm.status}</td>
                      {isAdmin && (
                        <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                          {confirmDeleteStormId === storm.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDeleteStorm(storm.id);
                                  setConfirmDeleteStormId(null);
                                }}
                                className="px-2 py-1 bg-rose-600 text-white rounded cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteStormId(null)}
                                className="px-2 py-1 bg-[#070b10] border border-[#1f2c3d] text-slate-300 rounded cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditStormForm(storm)}
                                className="p-1.5 bg-[#070b10] hover:bg-[#141d29] border border-[#1f2c3d] text-slate-200 rounded cursor-pointer"
                                aria-label="Edit storm"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteStormId(storm.id)}
                                className="p-1.5 bg-[#070b10] hover:bg-rose-950 border border-[#1f2c3d] text-rose-400 rounded cursor-pointer"
                                aria-label="Delete storm"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
