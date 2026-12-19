import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Pause,
  Play,
  Radio,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  RadarProductKey,
  RadarProductMeta,
  RadarScanFrame,
  RadarStationInfo,
} from '../types';

interface StationRadarModalProps {
  open: boolean;
  initialStationId?: string;
  onClose: () => void;
}

interface ScanIndexCacheEntry {
  scans: RadarScanFrame[];
  checkedAt: string;
}

export const StationRadarModal: React.FC<StationRadarModalProps> = ({
  open,
  initialStationId,
  onClose,
}) => {
  const [stations, setStations] = useState<RadarStationInfo[]>([]);
  const [products, setProducts] = useState<RadarProductMeta[]>([]);
  const [selectedStationId, setSelectedStationId] = useState<string>(initialStationId || 'CASKR');
  const [selectedProduct, setSelectedProduct] = useState<RadarProductKey>('CAPPI_SNOW');

  const [scans, setScans] = useState<RadarScanFrame[]>([]);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [imgError, setImgError] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [fastSpeed, setFastSpeed] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const indexCacheRef = useRef<Record<string, ScanIndexCacheEntry>>({});

  // Sync incoming station selection when modal opens
  useEffect(() => {
    if (!open || !initialStationId) return;
    setSelectedStationId(initialStationId);
  }, [open, initialStationId]);

  // Load station and product directory once on open
  useEffect(() => {
    if (!open || stations.length > 0) return;
    let cancelled = false;
    fetch('/api/radar/stations')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { stations?: RadarStationInfo[]; products?: RadarProductMeta[] } | null) => {
        if (cancelled || !data) return;
        if (Array.isArray(data.stations)) setStations(data.stations);
        if (Array.isArray(data.products)) setProducts(data.products);
      })
      .catch(() => {
        // Handled cleanly in UI state
      });
    return () => {
      cancelled = true;
    };
  }, [open, stations.length]);

  const activeStation = useMemo(
    () => stations.find((s) => s.id === selectedStationId) || null,
    [stations, selectedStationId]
  );

  // Ensure selectedProduct is always valid for activeStation
  useEffect(() => {
    if (!activeStation) return;
    if (!activeStation.products.includes(selectedProduct)) {
      setSelectedProduct(activeStation.products[0]);
    }
  }, [activeStation, selectedProduct]);

  const effectiveProduct: RadarProductKey = useMemo(() => {
    if (!activeStation) return selectedProduct;
    return activeStation.products.includes(selectedProduct)
      ? selectedProduct
      : activeStation.products[0];
  }, [activeStation, selectedProduct]);

  const loadStationScans = useCallback(
    async (stationId: string, product: RadarProductKey, forceRefresh = false) => {
      const cacheKey = `${stationId}:${product}`;
      if (!forceRefresh && indexCacheRef.current[cacheKey]) {
        const cached = indexCacheRef.current[cacheKey];
        setScans(cached.scans);
        setActiveIndex(Math.max(0, cached.scans.length - 1));
        setErrorMsg(null);
        setImgError(false);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      setImgError(false);
      setIsPlaying(false);

      try {
        const resp = await fetch(
          `/api/radar/station-scans?station=${encodeURIComponent(stationId)}&product=${encodeURIComponent(product)}${forceRefresh ? '&refresh=1' : ''}`
        );
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as {
          scans?: RadarScanFrame[];
          checkedAt?: string;
        };
        const list = Array.isArray(data.scans) ? data.scans : [];
        indexCacheRef.current[cacheKey] = {
          scans: list,
          checkedAt: data.checkedAt || new Date().toISOString(),
        };
        setScans(list);
        setActiveIndex(Math.max(0, list.length - 1));
      } catch {
        setScans([]);
        setErrorMsg('Unable to retrieve radar scans for this station and product.');
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!open) return;
    if (activeStation && !activeStation.products.includes(effectiveProduct)) return;
    loadStationScans(selectedStationId, effectiveProduct);
  }, [open, selectedStationId, effectiveProduct, activeStation, loadStationScans]);

  // Playback timer
  useEffect(() => {
    if (!open || !isPlaying || scans.length <= 1) return;
    const interval = window.setInterval(
      () => {
        setActiveIndex((prev) => (prev >= scans.length - 1 ? 0 : prev + 1));
      },
      fastSpeed ? 140 : 280
    );
    return () => window.clearInterval(interval);
  }, [open, isPlaying, fastSpeed, scans.length]);

  // Preload adjacent frames for flicker-free scrubbing
  useEffect(() => {
    if (!open || scans.length === 0) return;
    const offsets = [-2, -1, 1, 2];
    offsets.forEach((offset) => {
      const idx = activeIndex + offset;
      if (idx >= 0 && idx < scans.length) {
        const preload = new Image();
        preload.referrerPolicy = 'no-referrer';
        preload.src = scans[idx].overlayUrl || scans[idx].imageUrl;
      }
    });
  }, [open, activeIndex, scans]);

  // Keyboard navigation
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        setIsPlaying(false);
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        setIsPlaying(false);
        setActiveIndex((i) => Math.min(Math.max(0, scans.length - 1), i + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, scans.length, onClose]);

  const currentScan: RadarScanFrame | null = scans[activeIndex] || null;
  const activeProductMeta = products.find((p) => p.key === effectiveProduct) || null;

  const jumpHoursBack = (hoursBack: number) => {
    if (scans.length === 0) return;
    setIsPlaying(false);
    if (hoursBack === 0) {
      setActiveIndex(scans.length - 1);
      return;
    }
    const latestMs = new Date(scans[scans.length - 1].iso).getTime();
    const targetMs = latestMs - hoursBack * 3600_000;
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < scans.length; i++) {
      const diff = Math.abs(new Date(scans[i].iso).getTime() - targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    setActiveIndex(bestIdx);
  };

  if (!open) return null;

  const ecccStations = stations.filter((s) => s.network === 'ECCC');
  const nexradStations = stations.filter((s) => s.network === 'NEXRAD');

  return (
    <div
      className="fixed inset-0 z-[1200] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-6xl h-[92vh] bg-[#090e14] border border-[#1a2432] rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Top Console Bar */}
        <header className="px-4 py-3 bg-[#0c1219] border-b border-[#1a2432] flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0 flex items-center gap-3">
            <Radio className="w-4 h-4 text-[#ffb32c] shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h2 className="text-sm font-display font-semibold text-slate-100 whitespace-nowrap">
                  Single-Station Radar Archive
                </h2>
                {activeStation && (
                  <span className="text-xs font-mono text-slate-400 truncate">
                    {activeStation.id}
                    {activeStation.legacyId ? ` (${activeStation.legacyId})` : ''} · {activeStation.name} ·{' '}
                    {activeStation.band}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadStationScans(selectedStationId, effectiveProduct, true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111923] hover:bg-[#172332] border border-[#243244] text-xs font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close station radar viewer"
              className="p-1.5 rounded-lg bg-[#111923] hover:bg-[#1a2636] border border-[#243244] text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Body Split Console */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Left Rail: Ontario ECCC + Border NEXRAD Station Selector */}
          <aside className="w-full lg:w-[260px] shrink-0 bg-[#0b1118] border-b lg:border-b-0 lg:border-r border-[#1a2432] overflow-y-auto max-h-[190px] lg:max-h-none">
            <div className="p-3 space-y-4">
              <div>
                <div className="px-2 pb-1.5 text-[11px] font-mono uppercase tracking-[0.08em] text-slate-400">
                  Ontario ECCC ({ecccStations.length})
                </div>
                <div className="divide-y divide-[#141e2b] border border-[#1a2432] rounded-lg overflow-hidden bg-[#070b10]">
                  {ecccStations.map((st) => {
                    const active = st.id === selectedStationId;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          setIsPlaying(false);
                          setSelectedStationId(st.id);
                        }}
                        className={`w-full text-left px-3 py-2 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#152232] text-slate-100'
                            : 'hover:bg-[#0f1722] text-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-xs font-semibold ${
                              active ? 'text-[#ffb32c]' : 'text-slate-100'
                            }`}
                          >
                            {st.id}
                          </span>
                          <span className="text-[11px] text-slate-400 truncate">{st.name}</span>
                        </div>
                        <div className="text-[10px] text-slate-500 truncate mt-0.5">{st.region}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="px-2 pb-1.5 text-[11px] font-mono uppercase tracking-[0.08em] text-slate-400">
                  Border NEXRAD ({nexradStations.length})
                </div>
                <div className="divide-y divide-[#141e2b] border border-[#1a2432] rounded-lg overflow-hidden bg-[#070b10]">
                  {nexradStations.map((st) => {
                    const active = st.id === selectedStationId;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          setIsPlaying(false);
                          setSelectedStationId(st.id);
                        }}
                        className={`w-full text-left px-3 py-2 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#152232] text-slate-100'
                            : 'hover:bg-[#0f1722] text-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-xs font-semibold ${
                              active ? 'text-[#ffb32c]' : 'text-slate-100'
                            }`}
                          >
                            {st.id}
                          </span>
                          <span className="text-[11px] text-slate-400 truncate">{st.name}</span>
                        </div>
                        <div className="text-[10px] text-slate-500 truncate mt-0.5">{st.region}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </aside>

          {/* Main Stage & Deep Historical Scrubber */}
          <main className="flex-1 flex flex-col min-w-0 bg-[#070b10]">
            {/* Product Switcher Strip */}
            <div className="px-4 py-2.5 bg-[#0c1219] border-b border-[#182230] flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {products.map((prod) => {
                  const supported = activeStation ? activeStation.products.includes(prod.key) : true;
                  if (!supported) return null;
                  const active = effectiveProduct === prod.key;
                  return (
                    <button
                      key={prod.key}
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setSelectedProduct(prod.key);
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-[#ffb32c] text-[#070b10] font-semibold'
                          : 'bg-[#121b26] hover:bg-[#192636] text-slate-300 border border-[#1f2c3d]'
                      }`}
                    >
                      {prod.label}
                    </button>
                  );
                })}
              </div>

              {activeProductMeta && (
                <span className="text-[11px] text-slate-400 truncate">
                  {activeProductMeta.description}
                </span>
              )}
            </div>

            {/* Radar Image Stage */}
            <div className="flex-1 min-h-0 p-3 sm:p-4 flex flex-col items-center justify-center bg-[#06090e] overflow-hidden">
              {loading ? (
                <div className="w-full max-w-2xl aspect-[4/3] rounded-lg border border-[#1a2432] bg-[#0b1118] flex flex-col items-center justify-center gap-2 text-xs font-mono text-slate-400">
                  <span>Indexing {selectedStationId} historical scans...</span>
                </div>
              ) : errorMsg || scans.length === 0 || !currentScan ? (
                <div className="w-full max-w-xl rounded-lg border border-[#1a2432] bg-[#0b1118] p-6 text-center space-y-3">
                  <div className="text-sm font-medium text-slate-200">
                    {errorMsg || `No ${effectiveProduct} scans currently indexed for ${selectedStationId}.`}
                  </div>
                  <p className="text-xs text-slate-400">
                    The station may be in maintenance or awaiting the next 6-minute sweep.
                  </p>
                  <button
                    type="button"
                    onClick={() => loadStationScans(selectedStationId, effectiveProduct, true)}
                    className="px-4 py-2 rounded-lg bg-[#ffb32c] text-[#070b10] text-xs font-semibold cursor-pointer"
                  >
                    Retry Index
                  </button>
                </div>
              ) : imgError ? (
                <div className="w-full max-w-xl rounded-lg border border-[#1a2432] bg-[#0b1118] p-6 text-center space-y-3">
                  <div className="text-sm font-medium text-slate-200">
                    Scan image unavailable ({currentScan.displayLocal} · {currentScan.displayUtc})
                  </div>
                  <button
                    type="button"
                    onClick={() => setImgError(false)}
                    className="px-4 py-2 rounded-lg bg-[#ffb32c] text-[#070b10] text-xs font-semibold cursor-pointer"
                  >
                    Retry Scan
                  </button>
                </div>
              ) : (
                <div className="relative w-full h-full flex items-center justify-center">
                  <img
                    src={currentScan.overlayUrl || currentScan.imageUrl}
                    alt={`${selectedStationId} ${effectiveProduct} radar scan at ${currentScan.displayUtc}`}
                    referrerPolicy="no-referrer"
                    onError={() => setImgError(true)}
                    className="max-h-full max-w-full object-contain rounded-lg border border-[#1a2432] bg-black"
                  />
                </div>
              )}
            </div>

            {/* Bottom Scan Metadata + Deep History Scrubber */}
            <div className="px-4 py-3 bg-[#0c1219] border-t border-[#182230] space-y-2.5 shrink-0">
              {/* Unboxed Typography Metadata Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-slate-300">
                  {currentScan ? (
                    <>
                      <span className="font-semibold text-[#ffb32c]">
                        {currentScan.displayLocal} EST/EDT
                      </span>
                      <span className="text-slate-600">·</span>
                      <span>{currentScan.displayUtc}</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-slate-400">
                        {currentScan.archive === 'yesterday'
                          ? 'Yesterday Archive'
                          : currentScan.archive === 'today'
                            ? 'Today Archive'
                            : currentScan.archive === 'aws-l2'
                              ? 'AWS Level 2 (250m)'
                              : currentScan.archive === 'opengeo'
                                ? 'NOAA OpenGeo WMS'
                                : 'NOAA RIDGE'}
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="text-slate-400">
                        Scan {activeIndex + 1} / {scans.length}
                      </span>
                    </>
                  ) : (
                    <span className="text-slate-500">No scan loaded</span>
                  )}
                </div>

                {/* Quick Time Jump Presets */}
                {scans.length > 15 && (
                  <div className="flex items-center gap-1">
                    {[
                      { label: '-12h', h: 12 },
                      { label: '-6h', h: 6 },
                      { label: '-2h', h: 2 },
                      { label: '-1h', h: 1 },
                      { label: 'Latest', h: 0 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => jumpHoursBack(preset.h)}
                        className="px-2 py-0.5 rounded bg-[#070b10] hover:bg-[#172332] border border-[#1f2c3d] text-[11px] font-mono text-slate-300 transition-colors cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Slider & Playback Controls */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setActiveIndex(0);
                  }}
                  disabled={scans.length === 0}
                  title="Oldest scan"
                  className="p-1.5 rounded bg-[#070b10] hover:bg-[#172332] border border-[#1f2c3d] text-slate-300 cursor-pointer disabled:opacity-40"
                >
                  <ChevronsLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setActiveIndex((i) => Math.max(0, i - 1));
                  }}
                  disabled={scans.length === 0 || activeIndex <= 0}
                  title="Previous scan"
                  className="p-1.5 rounded bg-[#070b10] hover:bg-[#172332] border border-[#1f2c3d] text-slate-300 cursor-pointer disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  disabled={scans.length <= 1}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
                    isPlaying
                      ? 'bg-[#ffb32c] text-[#070b10]'
                      : 'bg-[#172332] hover:bg-[#203044] text-slate-100 border border-[#2a3b50]'
                  }`}
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isPlaying ? 'Pause' : 'Loop'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setActiveIndex((i) => Math.min(Math.max(0, scans.length - 1), i + 1));
                  }}
                  disabled={scans.length === 0 || activeIndex >= scans.length - 1}
                  title="Next scan"
                  className="p-1.5 rounded bg-[#070b10] hover:bg-[#172332] border border-[#1f2c3d] text-slate-300 cursor-pointer disabled:opacity-40"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setActiveIndex(Math.max(0, scans.length - 1));
                  }}
                  disabled={scans.length === 0}
                  title="Latest scan"
                  className="p-1.5 rounded bg-[#070b10] hover:bg-[#172332] border border-[#1f2c3d] text-slate-300 cursor-pointer disabled:opacity-40"
                >
                  <ChevronsRight className="w-4 h-4" />
                </button>

                <input
                  type="range"
                  aria-label="Historical radar scan scrubber"
                  min={0}
                  max={Math.max(0, scans.length - 1)}
                  step={1}
                  value={Math.min(activeIndex, Math.max(0, scans.length - 1))}
                  onChange={(e) => {
                    setIsPlaying(false);
                    setActiveIndex(Number(e.target.value));
                  }}
                  disabled={scans.length <= 1}
                  className="flex-1 accent-[#ffb32c] cursor-pointer h-1.5 mx-1"
                />

                <button
                  type="button"
                  onClick={() => setFastSpeed((f) => !f)}
                  className="px-2 py-1 rounded bg-[#070b10] hover:bg-[#172332] border border-[#1f2c3d] text-[11px] font-mono text-slate-300 cursor-pointer shrink-0"
                >
                  {fastSpeed ? '2x' : '1x'}
                </button>
              </div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
};
