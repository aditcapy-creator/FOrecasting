import L from 'leaflet';
import type { NwpGridResponse } from '../types';
import { COLOR_RAMPS, samplePtypeColor } from '../data/colorRamps';
import { getScalarContourStyle } from '../data/scalarContourStyle';

type Rgb = [number, number, number];
type LatLngPt = [number, number];

function buildRampLut(scale: NwpGridResponse['colorScale']): Uint8Array {
  const stops = COLOR_RAMPS[scale] || COLOR_RAMPS.thermal;
  const lut = new Uint8Array(256 * 4);
  for (let idx = 0; idx < 256; idx++) {
    const t = idx / 255;
    let r = stops[stops.length - 1].rgb[0];
    let g = stops[stops.length - 1].rgb[1];
    let b = stops[stops.length - 1].rgb[2];
    let a = stops[stops.length - 1].a ?? 190;
    for (let i = 0; i < stops.length - 1; i++) {
      const s0 = stops[i];
      const s1 = stops[i + 1];
      if (t >= s0.t && t <= s1.t) {
        const f = (t - s0.t) / Math.max(1e-6, s1.t - s0.t);
        r = Math.round(s0.rgb[0] + (s1.rgb[0] - s0.rgb[0]) * f);
        g = Math.round(s0.rgb[1] + (s1.rgb[1] - s0.rgb[1]) * f);
        b = Math.round(s0.rgb[2] + (s1.rgb[2] - s0.rgb[2]) * f);
        const a0 = s0.a ?? 180;
        const a1 = s1.a ?? 180;
        a = Math.round(a0 + (a1 - a0) * f);
        break;
      }
    }
    lut[idx * 4] = r;
    lut[idx * 4 + 1] = g;
    lut[idx * 4 + 2] = b;
    lut[idx * 4 + 3] = a;
  }
  return lut;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function bicubicSample(values: ArrayLike<number>, rows: number, cols: number, rf: number, cf: number): number {
  const r1 = Math.max(0, Math.min(rows - 1, Math.floor(rf)));
  const c1 = Math.max(0, Math.min(cols - 1, Math.floor(cf)));
  const fr = Math.max(0, Math.min(1, rf - r1));
  const fc = Math.max(0, Math.min(1, cf - c1));

  const r0 = Math.max(0, r1 - 1);
  const r2 = Math.min(rows - 1, r1 + 1);
  const r3 = Math.min(rows - 1, r1 + 2);
  const c0 = Math.max(0, c1 - 1);
  const c2 = Math.min(cols - 1, c1 + 1);
  const c3 = Math.min(cols - 1, c1 + 2);

  const rowVals = [0, 0, 0, 0];
  const rIndices = [r0, r1, r2, r3];
  for (let k = 0; k < 4; k++) {
    const base = rIndices[k] * cols;
    rowVals[k] = catmullRom(values[base + c0], values[base + c1], values[base + c2], values[base + c3], fc);
  }
  const interp = catmullRom(rowVals[0], rowVals[1], rowVals[2], rowVals[3], fr);

  // Clamp against ringing/overshoot beyond local 2x2 cell extrema
  const v00 = values[r1 * cols + c1];
  const v01 = values[r1 * cols + c2];
  const v10 = values[r2 * cols + c1];
  const v11 = values[r2 * cols + c2];
  const lo = Math.min(v00, v01, v10, v11);
  const hi = Math.max(v00, v01, v10, v11);
  return Math.max(lo, Math.min(hi, interp));
}

function antiAliasedBandValue(
  value: number,
  left: number,
  right: number,
  above: number,
  below: number,
  step: number,
): number {
  const scaled = value / step;
  const nearestEdge = Math.round(scaled);
  const distanceToEdge = scaled - nearestEdge;
  const horizontal = Number.isFinite(left) && Number.isFinite(right) ? (right - left) * 0.5 : 0;
  const vertical = Number.isFinite(above) && Number.isFinite(below) ? (below - above) * 0.5 : 0;
  const edgeWidth = Math.max(0.001, ((Math.abs(horizontal) + Math.abs(vertical)) / step) * 0.65);
  if (Math.abs(distanceToEdge) >= edgeWidth) return Math.floor(scaled) * step;

  const t = Math.max(0, Math.min(1, (distanceToEdge + edgeWidth) / (2 * edgeWidth)));
  const blend = t * t * (3 - 2 * t);
  return (nearestEdge - 1 + blend) * step;
}

/** Separable 3x3 Gaussian smoothing pass before contour extraction to remove grid-cell sawtooth jitter */
function smoothScalarForContours(
  values: ArrayLike<number>,
  rows: number,
  cols: number,
  passes = 2,
  missingValue?: number,
): Float32Array {
  const n = rows * cols;
  let cur = Float32Array.from(values);
  const horiz = new Float32Array(n);
  const vert = new Float32Array(n);
  const missingTol =
    missingValue !== undefined ? Math.max(0.001, Math.abs(missingValue) * 0.000001) : 0;
  const isMissing = (value: number) =>
    !Number.isFinite(value) || (missingValue !== undefined && Math.abs(value - missingValue) <= missingTol);
  for (let p = 0; p < passes; p++) {
    for (let r = 0; r < rows; r++) {
      const off = r * cols;
      for (let c = 0; c < cols; c++) {
        const cm = c > 0 ? c - 1 : 0;
        const cp = c < cols - 1 ? c + 1 : cols - 1;
        const v0 = cur[off + cm]!;
        const v1 = cur[off + c]!;
        const v2 = cur[off + cp]!;
        let weighted = 0;
        let weight = 0;
        if (!isMissing(v0)) { weighted += v0 * 0.25; weight += 0.25; }
        if (!isMissing(v1)) { weighted += v1 * 0.5; weight += 0.5; }
        if (!isMissing(v2)) { weighted += v2 * 0.25; weight += 0.25; }
        horiz[off + c] = weight > 0 ? weighted / weight : missingValue ?? Number.NaN;
      }
    }
    for (let r = 0; r < rows; r++) {
      const rm = r > 0 ? r - 1 : 0;
      const rp = r < rows - 1 ? r + 1 : rows - 1;
      for (let c = 0; c < cols; c++) {
        const v0 = horiz[rm * cols + c]!;
        const v1 = horiz[r * cols + c]!;
        const v2 = horiz[rp * cols + c]!;
        let weighted = 0;
        let weight = 0;
        if (!isMissing(v0)) { weighted += v0 * 0.25; weight += 0.25; }
        if (!isMissing(v1)) { weighted += v1 * 0.5; weight += 0.5; }
        if (!isMissing(v2)) { weighted += v2 * 0.25; weight += 0.25; }
        vert[r * cols + c] = weight > 0 ? weighted / weight : missingValue ?? Number.NaN;
      }
    }
    cur.set(vert);
  }
  return cur;
}

function latToMercY(latDeg: number): number {
  const rad = (Math.max(-85, Math.min(85, latDeg)) * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function mercYToLat(y: number): number {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

export function buildNwpCanvasDataUrl(grid: NwpGridResponse, map: L.Map): {
  dataUrl: string;
  bounds: [[number, number], [number, number]];
} {
  const mapBounds = map.getBounds();
  const southLat = grid.lats[0];
  const northLat = grid.lats[grid.rows - 1];
  const westLng = grid.lngs[0];
  const eastLng = grid.lngs[grid.cols - 1];
  const viewSouth = mapBounds.getSouth();
  const viewNorth = mapBounds.getNorth();
  const viewWest = mapBounds.getWest();
  const viewEast = mapBounds.getEast();
  const viewWidth = Math.max(1e-4, viewEast - viewWest);
  const viewHeight = Math.max(1e-4, latToMercY(viewNorth) - latToMercY(viewSouth));
  const mercTop = latToMercY(viewNorth);
  const pixelRatio = Math.max(1, window.devicePixelRatio || 1);
  const mapSize = map.getSize();
  const w = Math.max(1, Math.ceil(mapSize.x * pixelRatio));
  const h = Math.max(1, Math.ceil(mapSize.y * pixelRatio));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      dataUrl: '',
      bounds: [[viewSouth, viewWest], [viewNorth, viewEast]],
    };
  }

  const img = ctx.createImageData(w, h);
  const data = img.data;
  const span = Math.max(1e-4, grid.maxVal - grid.minVal);
  const invSpan = 255 / span;
  const lut = buildRampLut(grid.colorScale);
  const contourStyle = getScalarContourStyle(grid.productId, grid.colorScale, grid.unit);
  const latSpan = Math.max(1e-4, northLat - southLat);
  const values = contourStyle ? new Float32Array(w * h).fill(Number.NaN) : null;

  const cfArr = new Float32Array(w);
  for (let px = 0; px < w; px++) {
    const lng = viewWest + (px / Math.max(1, w - 1)) * viewWidth;
    cfArr[px] = ((lng - westLng) / Math.max(1e-4, eastLng - westLng)) * (grid.cols - 1);
  }
  const pixelCols =
    ((grid.cols - 1) * viewWidth) / (Math.max(1, w - 1) * Math.max(1e-4, eastLng - westLng));

  for (let py = 0; py < h; py++) {
    const mercY = mercTop - (py / Math.max(1, h - 1)) * viewHeight;
    const lat = mercYToLat(mercY);
    if (lat < southLat || lat > northLat) continue;
    const rf = Math.max(0, Math.min(grid.rows - 1, ((lat - southLat) / latSpan) * (grid.rows - 1)));
    const adjacentY = py + 1 < h ? py + 1 : Math.max(0, py - 1);
    const adjacentMercY = mercTop - (adjacentY / Math.max(1, h - 1)) * viewHeight;
    const adjacentLat = mercYToLat(adjacentMercY);
    const pixelRows = Math.abs(((adjacentLat - lat) / latSpan) * (grid.rows - 1));
    for (let px = 0; px < w; px++) {
      if (cfArr[px] < 0 || cfArr[px] > grid.cols - 1) continue;
      const cf = Math.max(0, Math.min(grid.cols - 1, cfArr[px]));
      const pixel = py * w + px;
      if (grid.colorScale === 'ptype') {
        const rgba = samplePtypeColor(
          grid.values,
          grid.rows,
          grid.cols,
          rf,
          cf,
          pixelRows,
          pixelCols,
          grid.missingValue,
          grid.intensityValues,
        );
        const pOff = pixel * 4;
        data[pOff] = rgba[0];
        data[pOff + 1] = rgba[1];
        data[pOff + 2] = rgba[2];
        data[pOff + 3] = rgba[3];
        continue;
      }
      const nearestValue = grid.values[Math.round(rf) * grid.cols + Math.round(cf)];
      if (
        grid.missingValue !== undefined &&
        Math.abs(nearestValue - grid.missingValue) <= Math.max(0.001, Math.abs(grid.missingValue) * 0.000001)
      ) continue;
      const val = bicubicSample(grid.values, grid.rows, grid.cols, rf, cf);
      if (
        !Number.isFinite(val) ||
        grid.missingValue !== undefined &&
        Math.abs(val - grid.missingValue) <= Math.max(0.001, Math.abs(grid.missingValue) * 0.000001)
      ) continue;
      if (values) {
        values[pixel] = val;
        continue;
      }
      const colorValue = val;
      let lutIdx = Math.round((colorValue - grid.minVal) * invSpan);
      if (lutIdx < 0) lutIdx = 0;
      else if (lutIdx > 255) lutIdx = 255;
      const lOff = lutIdx * 4;
      const pOff = pixel * 4;
      data[pOff] = lut[lOff];
      data[pOff + 1] = lut[lOff + 1];
      data[pOff + 2] = lut[lOff + 2];
      data[pOff + 3] = lut[lOff + 3];
    }
  }
  if (contourStyle && values) {
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const pixel = py * w + px;
        const value = values[pixel]!;
        if (!Number.isFinite(value)) continue;
        const colorValue = antiAliasedBandValue(
          value,
          px > 0 ? values[pixel - 1]! : Number.NaN,
          px + 1 < w ? values[pixel + 1]! : Number.NaN,
          py > 0 ? values[pixel - w]! : Number.NaN,
          py + 1 < h ? values[pixel + w]! : Number.NaN,
          contourStyle.interval,
        );
        let lutIdx = Math.round((colorValue - grid.minVal) * invSpan);
        if (lutIdx < 0) lutIdx = 0;
        else if (lutIdx > 255) lutIdx = 255;
        const lOff = lutIdx * 4;
        const pOff = pixel * 4;
        data[pOff] = lut[lOff];
        data[pOff + 1] = lut[lOff + 1];
        data[pOff + 2] = lut[lOff + 2];
        data[pOff + 3] = lut[lOff + 3];
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    bounds: [[viewSouth, viewWest], [viewNorth, viewEast]],
  };
}

function stitchSegmentsToPolylines(segments: Array<[LatLngPt, LatLngPt]>): LatLngPt[][] {
  if (segments.length === 0) return [];
  // Quantize to ~0.001 deg so shared marching-squares cell vertices merge reliably despite float drift
  const keyOf = (pt: LatLngPt) => `${Math.round(pt[0] * 1000)},${Math.round(pt[1] * 1000)}`;

  const adj = new Map<string, Array<{ segIdx: number; end: 0 | 1 }>>();
  const addEdge = (k: string, segIdx: number, end: 0 | 1) => {
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push({ segIdx, end });
  };

  segments.forEach((seg, segIdx) => {
    addEdge(keyOf(seg[0]), segIdx, 0);
    addEdge(keyOf(seg[1]), segIdx, 1);
  });

  const used = new Uint8Array(segments.length);
  const chains: LatLngPt[][] = [];

  const traceFrom = (startSegIdx: number, startEnd: 0 | 1) => {
    used[startSegIdx] = 1;
    const first = segments[startSegIdx];
    const chain: LatLngPt[] = startEnd === 0 ? [first[0], first[1]] : [first[1], first[0]];

    let guard = 0;
    while (guard++ < segments.length + 2) {
      const tip = chain[chain.length - 1];
      const tipKey = keyOf(tip);
      const candidates = adj.get(tipKey);
      if (!candidates) break;
      let moved = false;
      for (const c of candidates) {
        if (used[c.segIdx]) continue;
        used[c.segIdx] = 1;
        const s = segments[c.segIdx];
        chain.push(c.end === 0 ? s[1] : s[0]);
        moved = true;
        break;
      }
      if (!moved) break;
    }
    chains.push(chain);
  };

  // Pass 1: start from open endpoints (degree === 1) so open contours don't split
  for (const [, edges] of adj.entries()) {
    if (edges.length === 1 && !used[edges[0].segIdx]) {
      traceFrom(edges[0].segIdx, edges[0].end);
    }
  }

  // Pass 2: closed loops
  for (let i = 0; i < segments.length; i++) {
    if (!used[i]) {
      traceFrom(i, 0);
    }
  }

  return chains;
}

function chaikinSmoothChain(pts: LatLngPt[], passes = 2): LatLngPt[] {
  let current = pts;
  for (let p = 0; p < passes; p++) {
    if (current.length < 4) return current;
    const first = current[0];
    const last = current[current.length - 1];
    const isClosed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.025;
    const out: LatLngPt[] = [];

    if (!isClosed) {
      out.push(first);
      for (let i = 0; i < current.length - 1; i++) {
        const p0 = current[i];
        const p1 = current[i + 1];
        out.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
        out.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
      out.push(last);
    } else {
      const n = current.length - 1;
      for (let i = 0; i < n; i++) {
        const p0 = current[i];
        const p1 = current[(i + 1) % n];
        out.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
        out.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
      if (out.length > 0) out.push(out[0]);
    }
    current = out;
  }
  return current;
}

/** Upsamples pre-smoothed grid via Catmull-Rom spline, runs marching squares, stitches chains, filters noisy pockets, and applies Chaikin smoothing */
function extractIsolineChains(
  smoothedValues: ArrayLike<number>,
  lats: number[],
  lngs: number[],
  rows: number,
  cols: number,
  level: number,
  isHighlight: boolean,
  missingValue?: number,
): LatLngPt[][] {
  const subFactor = rows >= 60 ? 2 : 3;
  const fineR = (rows - 1) * subFactor + 1;
  const fineC = (cols - 1) * subFactor + 1;
  const minLat = lats[0];
  const maxLat = lats[rows - 1];
  const minLng = lngs[0];
  const maxLng = lngs[cols - 1];

  const fineGrid = new Float32Array(fineR * fineC);
  for (let fr = 0; fr < fineR; fr++) {
    const rf = (fr / (fineR - 1)) * (rows - 1);
    for (let fc = 0; fc < fineC; fc++) {
      const cf = (fc / (fineC - 1)) * (cols - 1);
      const r0 = Math.max(0, Math.min(rows - 1, Math.floor(rf)));
      const c0 = Math.max(0, Math.min(cols - 1, Math.floor(cf)));
      const r1 = Math.min(rows - 1, r0 + 1);
      const c1 = Math.min(cols - 1, c0 + 1);
      const corners = [
        smoothedValues[r0 * cols + c0]!,
        smoothedValues[r0 * cols + c1]!,
        smoothedValues[r1 * cols + c0]!,
        smoothedValues[r1 * cols + c1]!,
      ];
      const hasMissing = corners.some(
        (value) =>
          !Number.isFinite(value) ||
          (missingValue !== undefined &&
            Math.abs(value - missingValue) <= Math.max(0.001, Math.abs(missingValue) * 0.000001)),
      );
      fineGrid[fr * fineC + fc] = hasMissing
        ? missingValue ?? Number.NaN
        : bicubicSample(smoothedValues, rows, cols, rf, cf);
    }
  }

  const ptCoord = (fr: number, fc: number): LatLngPt => [
    minLat + (fr / (fineR - 1)) * (maxLat - minLat),
    minLng + (fc / (fineC - 1)) * (maxLng - minLng),
  ];

  const interp = (p1: LatLngPt, p2: LatLngPt, v1: number, v2: number): LatLngPt => {
    const dv = v2 - v1;
    const t = Math.abs(dv) < 1e-6 ? 0.5 : (level - v1) / dv;
    const ct = Math.max(0, Math.min(1, t));
    return [p1[0] + (p2[0] - p1[0]) * ct, p1[1] + (p2[1] - p1[1]) * ct];
  };

  const segments: Array<[LatLngPt, LatLngPt]> = [];

  for (let r = 0; r < fineR - 1; r++) {
    for (let c = 0; c < fineC - 1; c++) {
      const v0 = fineGrid[r * fineC + c]; // SW
      const v1 = fineGrid[r * fineC + c + 1]; // SE
      const v2 = fineGrid[(r + 1) * fineC + c + 1]; // NE
      const v3 = fineGrid[(r + 1) * fineC + c]; // NW
      if ([v0, v1, v2, v3].some(
        (value) =>
          !Number.isFinite(value) ||
          (missingValue !== undefined &&
            Math.abs(value - missingValue) <= Math.max(0.001, Math.abs(missingValue) * 0.000001)),
      )) continue;

      const b0 = v0 >= level ? 1 : 0;
      const b1 = v1 >= level ? 2 : 0;
      const b2 = v2 >= level ? 4 : 0;
      const b3 = v3 >= level ? 8 : 0;
      const code = b0 | b1 | b2 | b3;
      if (code === 0 || code === 15) continue;

      const p0 = ptCoord(r, c);
      const p1 = ptCoord(r, c + 1);
      const p2 = ptCoord(r + 1, c + 1);
      const p3 = ptCoord(r + 1, c);

      const eBot = () => interp(p0, p1, v0, v1);
      const eRight = () => interp(p1, p2, v1, v2);
      const eTop = () => interp(p3, p2, v3, v2);
      const eLeft = () => interp(p0, p3, v0, v3);

      switch (code) {
        case 1:
        case 14:
          segments.push([eLeft(), eBot()]);
          break;
        case 2:
        case 13:
          segments.push([eBot(), eRight()]);
          break;
        case 3:
        case 12:
          segments.push([eLeft(), eRight()]);
          break;
        case 4:
        case 11:
          segments.push([eRight(), eTop()]);
          break;
        case 5:
          segments.push([eLeft(), eTop()], [eBot(), eRight()]);
          break;
        case 6:
        case 9:
          segments.push([eBot(), eTop()]);
          break;
        case 7:
        case 8:
          segments.push([eLeft(), eTop()]);
          break;
        case 10:
          segments.push([eLeft(), eBot()], [eRight(), eTop()]);
          break;
      }
    }
  }

  const rawChains = stitchSegmentsToPolylines(segments);
  const minVertices = isHighlight ? 7 : 12;
  const minDiagDeg = isHighlight ? 0.8 : 1.75;

  const cleanChains: LatLngPt[][] = [];
  for (const chain of rawChains) {
    if (chain.length < minVertices) continue;
    let minLa = Infinity;
    let maxLa = -Infinity;
    let minLn = Infinity;
    let maxLn = -Infinity;
    for (const [la, ln] of chain) {
      if (la < minLa) minLa = la;
      if (la > maxLa) maxLa = la;
      if (ln < minLn) minLn = ln;
      if (ln > maxLn) maxLn = ln;
    }
    const diag = Math.hypot(maxLa - minLa, (maxLn - minLn) * 0.7);
    if (diag < minDiagDeg) continue;
    cleanChains.push(chaikinSmoothChain(chain, 2));
  }

  return cleanChains.sort((a, b) => b.length - a.length);
}

export function buildWindBarbSvg(
  dirDeg: number,
  speedKmh: number,
  strokeColor = '#f8fafc',
  sizePx = 32
): string {
  const knots = Math.max(0, Math.round(speedKmh * 0.539957));
  const half = sizePx / 2;
  if (knots < 3) {
    return `<svg width="${sizePx}" height="${sizePx}" viewBox="0 0 ${sizePx} ${sizePx}" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 0 1.2px rgba(0,0,0,0.95));"><circle cx="${half}" cy="${half}" r="3" fill="none" stroke="${strokeColor}" stroke-width="1.4"/></svg>`;
  }

  let rem = Math.round(knots / 5) * 5;
  const elems: string[] = [];
  const tipY = 4;
  const baseY = half;
  elems.push(
    `<line x1="${half}" y1="${baseY}" x2="${half}" y2="${tipY}" stroke="${strokeColor}" stroke-width="1.5" stroke-linecap="round"/>`
  );

  let y = tipY;
  while (rem >= 50 && y < baseY - 4) {
    elems.push(
      `<polygon points="${half},${y} ${half + 8},${y + 2.2} ${half},${y + 4.4}" fill="${strokeColor}"/>`
    );
    y += 5.5;
    rem -= 50;
  }
  while (rem >= 10 && y < baseY - 2) {
    elems.push(
      `<line x1="${half}" y1="${y}" x2="${half + 7.5}" y2="${y - 2.6}" stroke="${strokeColor}" stroke-width="1.4" stroke-linecap="round"/>`
    );
    y += 3.2;
    rem -= 10;
  }
  if (rem >= 5 && y < baseY - 1) {
    elems.push(
      `<line x1="${half}" y1="${y}" x2="${half + 4.2}" y2="${y - 1.5}" stroke="${strokeColor}" stroke-width="1.3" stroke-linecap="round"/>`
    );
  }

  return `<svg width="${sizePx}" height="${sizePx}" viewBox="0 0 ${sizePx} ${sizePx}" xmlns="http://www.w3.org/2000/svg" style="overflow:visible;filter:drop-shadow(0 0 1.2px rgba(0,0,0,0.95));"><g transform="rotate(${dirDeg} ${half} ${half})">${elems.join('')}</g></svg>`;
}

export function renderNwpVectorFeatures(
  grid: NwpGridResponse,
  vectorGroup: L.LayerGroup,
  paneName: string
): void {
  vectorGroup.clearLayers();

  const drawContourSet = (
    vals: ArrayLike<number>,
    options: {
      step?: number;
      explicitLevels?: number[];
      minLevel?: number;
      maxLevel?: number;
      smoothPasses: number;
      highlightVal?: number;
      regularColor: string;
      highlightColor: string;
      dashedHighlight?: boolean;
      solidRegular?: boolean;
      regularWeight?: number;
      highlightWeight?: number;
    }
  ) => {
    const smoothed = smoothScalarForContours(vals, grid.rows, grid.cols, options.smoothPasses, grid.missingValue);
    let minV = Infinity;
    let maxV = -Infinity;
    const missingTol =
      grid.missingValue !== undefined ? Math.max(0.001, Math.abs(grid.missingValue) * 0.000001) : 0;
    for (let i = 0; i < smoothed.length; i++) {
      const value = smoothed[i]!;
      if (
        !Number.isFinite(value) ||
        (grid.missingValue !== undefined && Math.abs(value - grid.missingValue) <= missingTol)
      ) {
        continue;
      }
      if (value < minV) minV = value;
      if (value > maxV) maxV = value;
    }
    if (!Number.isFinite(minV) || !Number.isFinite(maxV)) return;
    const levels: number[] = [];

    if (options.explicitLevels && options.explicitLevels.length > 0) {
      for (const lv of options.explicitLevels) {
        if (lv >= minV - 0.5 && lv <= maxV + 0.5) {
          levels.push(lv);
        }
      }
    } else if (options.step && options.step > 0) {
      const loBound = typeof options.minLevel === 'number' ? Math.max(minV, options.minLevel) : minV;
      const hiBound = typeof options.maxLevel === 'number' ? Math.min(maxV, options.maxLevel) : maxV;
      const start = Math.ceil(loBound / options.step) * options.step;
      for (let lv = start; lv <= hiBound && levels.length < 14; lv += options.step) {
        levels.push(Number(lv.toFixed(2)));
      }
    }

    if (
      typeof options.highlightVal === 'number' &&
      !levels.some((l) => Math.abs(l - options.highlightVal!) < 1e-4)
    ) {
      levels.push(options.highlightVal);
    }

    levels.forEach((lv) => {
      const isHighlight =
        typeof options.highlightVal === 'number' && Math.abs(lv - options.highlightVal) < 1e-4;
      const chains = extractIsolineChains(
        smoothed,
        grid.lats,
        grid.lngs,
        grid.rows,
        grid.cols,
        lv,
        isHighlight,
        grid.missingValue,
      );
      if (chains.length === 0) return;

      L.polyline(chains, {
        pane: paneName,
        color: isHighlight ? options.highlightColor : options.regularColor,
        weight: isHighlight
          ? options.highlightWeight ?? 2.6
          : options.regularWeight ?? (options.solidRegular ? 1.5 : 1.35),
        opacity: isHighlight ? 0.96 : options.solidRegular ? 0.88 : 0.78,
        smoothFactor: 1.0,
        dashArray:
          isHighlight && options.dashedHighlight
            ? '6 4'
            : isHighlight || options.solidRegular
            ? undefined
            : '4 3',
        interactive: false,
      }).addTo(vectorGroup);
    });
  };

  if (grid.contourValues && grid.contourValues.length === grid.rows * grid.cols) {
    const regColor = grid.contourColor ?? 'rgba(241, 245, 249, 0.82)';
    const hiColor = grid.highlightContourColor ?? '#ffffff';
    const isSolid = Boolean(grid.contourSolid);
    const defaultSmooth =
      grid.contourUnit === 'dam' || grid.contourUnit === 'hPa' ? 2 : 4;
    drawContourSet(grid.contourValues, {
      step: grid.contourStep,
      explicitLevels: grid.contourLevels,
      minLevel: grid.contourMin,
      maxLevel: grid.contourMax,
      smoothPasses: Math.min(grid.contourSmoothPasses ?? defaultSmooth, 2),
      highlightVal: grid.highlightContour,
      regularColor: regColor,
      highlightColor: hiColor,
      dashedHighlight: !isSolid,
      solidRegular: isSolid,
      regularWeight: Math.max(1.35, grid.contourWeight ?? 1.35),
      highlightWeight: Math.max(2.6, (grid.contourWeight ?? 1.8) + 0.8),
    });
  }

  if (
    grid.auxContourValues &&
    grid.auxContourValues.length === grid.rows * grid.cols &&
    typeof grid.auxHighlightValue === 'number'
  ) {
    const auxColor = grid.auxHighlightColor ?? '#2dd4bf';
    const auxWeight = grid.auxHighlightWeight ?? 2.6;
    drawContourSet(grid.auxContourValues, {
      smoothPasses: 2,
      highlightVal: grid.auxHighlightValue,
      regularColor: auxColor,
      highlightColor: auxColor,
      dashedHighlight: !grid.auxHighlightColor,
      solidRegular: true,
      highlightWeight: auxWeight,
    });
  }

  // Adaptive non-overlapping wind vectors: barbs, streamlines, or storm/Corfidi motion arrows
  if (grid.windU && grid.windV && grid.windU.length === grid.rows * grid.cols) {
    const mode = grid.vectorMode || 'barbs';

    if (mode === 'streamlines') {
      const southLat = grid.lats[0];
      const northLat = grid.lats[grid.rows - 1];
      const westLng = grid.lngs[0];
      const eastLng = grid.lngs[grid.cols - 1];
      const latSpan = Math.max(1e-4, northLat - southLat);
      const lngSpan = Math.max(1e-4, eastLng - westLng);

      const sampleVec = (la: number, ln: number): [number, number] | null => {
        if (la < southLat || la > northLat || ln < westLng || ln > eastLng) return null;
        const rf = ((la - southLat) / latSpan) * (grid.rows - 1);
        const cf = ((ln - westLng) / lngSpan) * (grid.cols - 1);
        const r0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(rf)));
        const c0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(cf)));
        const fr = rf - r0;
        const fc = cf - c0;
        const i00 = r0 * grid.cols + c0;
        const i01 = i00 + 1;
        const i10 = (r0 + 1) * grid.cols + c0;
        const i11 = i10 + 1;
        const vectorSamples = [i00, i01, i10, i11].flatMap((index) => [
          grid.windU![index]!,
          grid.windV![index]!,
        ]);
        if (
          vectorSamples.some(
            (value) =>
              !Number.isFinite(value) ||
              (grid.missingValue !== undefined &&
                Math.abs(value - grid.missingValue) <= Math.max(0.001, Math.abs(grid.missingValue) * 0.000001)),
          )
        ) return null;
        const u =
          (1 - fr) * ((1 - fc) * grid.windU![i00] + fc * grid.windU![i01]) +
          fr * ((1 - fc) * grid.windU![i10] + fc * grid.windU![i11]);
        const v =
          (1 - fr) * ((1 - fc) * grid.windV![i00] + fc * grid.windV![i01]) +
          fr * ((1 - fc) * grid.windV![i10] + fc * grid.windV![i11]);
        return [u, v];
      };

      const strideR = Math.max(2, Math.round(grid.rows / 11));
      const strideC = Math.max(2, Math.round(grid.cols / 15));
      for (let r = Math.floor(strideR / 2); r < grid.rows - 1; r += strideR) {
        for (let c = Math.floor(strideC / 2); c < grid.cols - 1; c += strideC) {
          let curLat = grid.lats[r];
          let curLng = grid.lngs[c];
          const pts: LatLngPt[] = [[curLat, curLng]];
          let lastAngle = 0;
          let avgSpd = 0;
          for (let step = 0; step < 5; step++) {
            const vec = sampleVec(curLat, curLng);
            if (!vec) break;
            const [u, v] = vec;
            const spd = Math.hypot(u, v);
            if (spd < 3) break;
            avgSpd = spd;
            const dtDeg = 0.72;
            const dLat = (v / spd) * dtDeg;
            const dLng = ((u / spd) * dtDeg) / Math.max(0.45, Math.cos((curLat * Math.PI) / 180));
            curLat += dLat;
            curLng += dLng;
            pts.push([curLat, curLng]);
            lastAngle = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
          }
          if (pts.length >= 2) {
            L.polyline(pts, {
              pane: paneName,
              color: 'rgba(226, 232, 240, 0.72)',
              weight: 1.35,
              smoothFactor: 1.2,
              interactive: false,
            }).addTo(vectorGroup);

            const tip = pts[pts.length - 1];
            const arrowSvg = `<svg width="14" height="14" viewBox="0 0 14 14" xmlns="http://www.w3.org/2000/svg"><g transform="rotate(${lastAngle} 7 7)"><path d="M7 2 L10.2 8.5 L7 6.8 L3.8 8.5 Z" fill="${
              avgSpd > 38 ? '#ffb32c' : '#e2e8f0'
            }" fill-opacity="0.88"/></g></svg>`;
            L.marker(tip, {
              pane: paneName,
              interactive: false,
              icon: L.divIcon({
                className: 'fot-wind-barb-wrap',
                html: arrowSvg,
                iconSize: [14, 14],
                iconAnchor: [7, 7],
              }),
            }).addTo(vectorGroup);
          }
        }
      }
    } else if (mode === 'stormMotion' || mode === 'corfidi') {
      const arrowColor = mode === 'corfidi' ? '#2dd4bf' : '#ffb32c';
      const strideR = Math.max(1, Math.round(grid.rows / 9));
      const strideC = Math.max(1, Math.round(grid.cols / 13));
      for (let r = 0; r < grid.rows; r += strideR) {
        for (let c = 0; c < grid.cols; c += strideC) {
          const i = r * grid.cols + c;
          const u = grid.windU[i];
          const v = grid.windV[i];
          if (!Number.isFinite(u) || !Number.isFinite(v) || u === grid.missingValue || v === grid.missingValue) continue;
          const spdKt = Math.hypot(u, v) * 0.539957;
          if (spdKt < 4) continue;
          const dirToDeg = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
          const len = Math.min(20, Math.max(10, 8 + spdKt * 0.22));
          const yTop = 14 - len * 0.6;
          const yBot = 14 + len * 0.4;
          const arrowSvg = `<svg width="28" height="28" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg" style="overflow:visible;filter:drop-shadow(0 0 1.5px rgba(0,0,0,0.95));"><g transform="rotate(${dirToDeg} 14 14)"><line x1="14" y1="${yBot}" x2="14" y2="${yTop}" stroke="${arrowColor}" stroke-width="1.9" stroke-linecap="round"/><path d="M14 ${yTop - 3} L17.6 ${yTop + 3.5} L14 ${yTop + 1.8} L10.4 ${yTop + 3.5} Z" fill="${arrowColor}"/></g></svg>`;
          L.marker([grid.lats[r], grid.lngs[c]], {
            pane: paneName,
            interactive: false,
            icon: L.divIcon({
              className: 'fot-wind-barb-wrap',
              html: arrowSvg,
              iconSize: [28, 28],
              iconAnchor: [14, 14],
            }),
          }).addTo(vectorGroup);
        }
      }
    } else {
      const strideR = Math.max(1, Math.round(grid.rows / 10));
      const strideC = Math.max(1, Math.round(grid.cols / 14));
      for (let r = 0; r < grid.rows; r += strideR) {
        for (let c = 0; c < grid.cols; c += strideC) {
          const i = r * grid.cols + c;
          const u = grid.windU[i];
          const v = grid.windV[i];
          if (!Number.isFinite(u) || !Number.isFinite(v) || u === grid.missingValue || v === grid.missingValue) continue;
          const spdKmh = Math.hypot(u, v);
          const dirDeg = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
          const barbSvg = buildWindBarbSvg(dirDeg, spdKmh, '#f8fafc', 28);
          L.marker([grid.lats[r], grid.lngs[c]], {
            pane: paneName,
            interactive: false,
            icon: L.divIcon({
              className: 'fot-wind-barb-wrap',
              html: barbSvg,
              iconSize: [28, 28],
              iconAnchor: [14, 14],
            }),
          }).addTo(vectorGroup);
        }
      }
    }
  }
}
