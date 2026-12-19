import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, RefreshCw, X } from 'lucide-react';
import { HighwayCamera } from '../types';

interface CameraFullscreenModalProps {
  camera: HighwayCamera | null;
  onClose: () => void;
  onRefresh: () => void;
}

export const CameraFullscreenModal: React.FC<CameraFullscreenModalProps> = ({
  camera,
  onClose,
  onRefresh,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isFullViewportFallback, setIsFullViewportFallback] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [cacheBust, setCacheBust] = useState(0);

  useEffect(() => {
    setImgError(false);
    setCacheBust(Date.now());
  }, [camera?.id, camera?.updatedAt]);

  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsNativeFullscreen(active);
      if (!active) {
        setIsFullViewportFallback(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else if (isFullViewportFallback) {
          setIsFullViewportFallback(false);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullViewportFallback, onClose]);

  if (!camera) return null;

  const isExpanded = isNativeFullscreen || isFullViewportFallback;

  const handleToggleFullscreen = async () => {
    if (isExpanded) {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setIsFullViewportFallback(false);
      return;
    }

    const el = containerRef.current;
    if (el && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        setIsNativeFullscreen(true);
        return;
      } catch {
        // Browser or iFrame blocked native fullscreen — fall back to full-viewport overlay
      }
    }
    setIsFullViewportFallback(true);
  };

  const handleRefresh = () => {
    setImgError(false);
    setCacheBust(Date.now());
    onRefresh();
  };

  const imageSrc = camera.imageUrl.startsWith('http')
    ? `${camera.imageUrl}${camera.imageUrl.includes('?') ? '&' : '?'}t=${cacheBust}`
    : camera.imageUrl;

  const capturedTime = (() => {
    const d = new Date(camera.updatedAt);
    if (Number.isNaN(d.getTime())) return 'LIVE';
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  })();

  return (
    <div className="fixed inset-0 z-[1000] bg-black/90 backdrop-blur-sm flex items-center justify-center p-0 sm:p-4">
      <div
        ref={containerRef}
        className={`bg-[#070b10] border border-[#1a2432] flex flex-col overflow-hidden ${
          isExpanded
            ? 'fixed inset-0 w-screen h-screen rounded-none z-[1000]'
            : 'w-full h-full sm:h-auto sm:max-h-[92vh] sm:max-w-5xl sm:rounded-xl shadow-2xl'
        }`}
      >
        {/* Top Bar matching reference Screenshot 2 */}
        <div className="px-4 sm:px-5 py-3 bg-[#090e14] border-b border-[#17202b] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-display font-semibold text-slate-100 truncate">
              {camera.location}
            </h3>
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] sm:text-[11px] font-mono tracking-[0.12em] uppercase text-slate-400 mt-0.5">
              <span>{camera.highway}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>{camera.direction || 'Unknown'}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>CAPTURED {capturedTime}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>511 ONTARIO</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefresh}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono tracking-[0.08em] uppercase bg-[#0c1219] hover:bg-[#141d29] text-slate-200 border border-[#1f2c3d] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              <span>REFRESH</span>
            </button>
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono tracking-[0.08em] uppercase bg-[#0c1219] hover:bg-[#141d29] text-slate-200 border border-[#1f2c3d] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {isExpanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              <span>{isExpanded ? 'EXIT FULL SCREEN' : 'FULL SCREEN'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (document.fullscreenElement) {
                  document.exitFullscreen().catch(() => {});
                }
                setIsFullViewportFallback(false);
                onClose();
              }}
              aria-label="Close camera viewer"
              className="p-1.5 bg-[#0c1219] hover:bg-[#141d29] border border-[#1f2c3d] text-slate-300 hover:text-white rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Camera Frame */}
        <div
          className={`relative bg-black flex items-center justify-center overflow-hidden ${
            isExpanded ? 'flex-1' : 'flex-1 sm:aspect-video'
          }`}
        >
          {!imgError ? (
            <img
              src={imageSrc}
              alt={`${camera.location} ${camera.direction}`}
              referrerPolicy="no-referrer"
              onError={() => setImgError(true)}
              className="w-full h-full object-contain"
            />
          ) : (
            <div className="p-8 text-center space-y-3">
              <div className="text-sm font-medium text-slate-200">
                Live MTO snapshot temporarily blocked or offline
              </div>
              <div className="text-xs font-mono text-slate-400">
                {camera.highway} · {camera.location}
              </div>
              <button
                type="button"
                onClick={handleRefresh}
                className="px-3.5 py-1.5 text-xs font-semibold bg-[#ffb32c] hover:bg-[#ffc24d] text-[#070b10] rounded-lg cursor-pointer"
              >
                Retry Camera Feed
              </button>
            </div>
          )}
        </div>

        {/* Bottom HUD Bar */}
        <div className="px-4 sm:px-5 py-2.5 bg-[#090e14] border-t border-[#17202b] flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tracking-[0.12em] uppercase text-slate-500">
          <span>
            ESC CLOSES · FULL SCREEN USES THE BROWSER FULLSCREEN API WITH A FULL-VIEWPORT FALLBACK
          </span>
          <span className="text-slate-400">{camera.roadCondition}</span>
        </div>
      </div>
    </div>
  );
};
