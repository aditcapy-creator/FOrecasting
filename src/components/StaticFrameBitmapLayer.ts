import L from 'leaflet';

export type StaticFrameBitmap = ImageBitmap | HTMLImageElement;
export type StaticFrameBounds = [number, number, number, number]; // [south, west, north, east]

/**
 * High-speed Leaflet overlay that blits pre-rendered, EPSG:3857-projected
 * paletted PNG frames directly onto a single canvas inside `nwpShadePane`.
 * Switching forecast hours performs a single GPU drawImage call (~0 ms).
 */
export class StaticFrameBitmapLayer extends L.Layer {
  private readonly paneName: string;
  private opacity: number;
  private mapInstance: L.Map | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private bitmap: StaticFrameBitmap | null = null;
  private bounds: StaticFrameBounds | null = null;
  private rafId: number | null = null;

  constructor(paneName = 'nwpShadePane', opacity = 0.93) {
    super();
    this.paneName = paneName;
    this.opacity = opacity;
  }

  override onAdd(map: L.Map): this {
    this.mapInstance = map;
    const pane = map.getPane(this.paneName) || map.getPane('overlayPane');
    if (!pane) return this;

    const canvas = document.createElement('canvas');
    canvas.className = 'leaflet-layer leaflet-zoom-animated';
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.pointerEvents = 'none';
    canvas.style.transformOrigin = '0 0';
    pane.appendChild(canvas);

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });

    map.on('move moveend zoom zoomend viewreset resize', this.scheduleDraw, this);
    this.scheduleDraw();
    return this;
  }

  override onRemove(map: L.Map): this {
    map.off('move moveend zoom zoomend viewreset resize', this.scheduleDraw, this);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }
    this.canvas = null;
    this.ctx = null;
    this.mapInstance = null;
    return this;
  }

  setFrame(bitmap: StaticFrameBitmap | null, bounds: StaticFrameBounds | null): void {
    if (this.bitmap === bitmap && this.bounds === bounds) return;
    this.bitmap = bitmap;
    this.bounds = bounds;
    this.drawNow();
  }

  setOpacity(opacity: number): void {
    const clamped = Math.max(0, Math.min(1, opacity));
    if (Math.abs(this.opacity - clamped) < 0.001) return;
    this.opacity = clamped;
    this.scheduleDraw();
  }

  private scheduleDraw = (): void => {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.drawNow();
    });
  };

  private drawNow(): void {
    const map = this.mapInstance;
    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!map || !canvas || !ctx) return;

    const size = map.getSize();
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const pixelW = Math.max(1, Math.round(size.x * dpr));
    const pixelH = Math.max(1, Math.round(size.y * dpr));

    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
    }

    // Align canvas top-left with the current map pane viewport origin
    const topLeft = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(canvas, topLeft);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);

    if (!this.bitmap || !this.bounds || this.opacity <= 0.001) return;

    const [south, west, north, east] = this.bounds;
    const nw = map.latLngToContainerPoint([north, west]);
    const se = map.latLngToContainerPoint([south, east]);
    const drawW = se.x - nw.x;
    const drawH = se.y - nw.y;
    if (drawW <= 0 || drawH <= 0) return;

    ctx.globalAlpha = this.opacity;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(this.bitmap, nw.x, nw.y, drawW, drawH);
    } catch {
      // Ignore closed/detached ImageBitmap during rapid model switches
    }
    ctx.globalAlpha = 1;
  }
}
