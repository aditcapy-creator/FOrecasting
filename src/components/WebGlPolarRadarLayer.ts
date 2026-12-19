import L from 'leaflet';
import type { PolarSweepPayload } from '../types';

export interface DecodedSweepClient {
  payload: PolarSweepPayload;
  gates: Uint8Array;
  paletteLut: Uint8Array; // 256 * 4 RGBA
}

export function decodePolarSweepBuffers(payload: PolarSweepPayload): DecodedSweepClient | null {
  if (!payload.available || !payload.dataB64 || payload.numAzimuths <= 0 || payload.numGates <= 0) {
    return null;
  }
  const binStr = window.atob(payload.dataB64);
  const gates = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    gates[i] = binStr.charCodeAt(i);
  }
  const paletteLut = new Uint8Array(256 * 4);
  const src = payload.paletteRgba || [];
  for (let i = 0; i < Math.min(paletteLut.length, src.length); i++) {
    paletteLut[i] = src[i] & 0xff;
  }
  return { payload, gates, paletteLut };
}

export function computeClientBeamHeightAglMeters(
  rangeKm: number,
  elevDeg: number
): number {
  const Re = 6371.0 * (4 / 3);
  const elevRad = (elevDeg * Math.PI) / 180;
  const hKm =
    Math.sqrt(rangeKm * rangeKm + Re * Re + 2 * rangeKm * Re * Math.sin(elevRad)) - Re;
  return Math.max(0, Math.round(hKm * 1000));
}

export function sampleClientSweepAtLatLng(
  decoded: DecodedSweepClient,
  lat: number,
  lng: number
): {
  rawValue: number | null;
  valueDisplay: string;
  rangeKm: number;
  azimuthDeg: number;
  beamHeightAglM: number;
  beamHeightAglFt: number;
  isRangeFolded: boolean;
} {
  const { payload, gates } = decoded;
  const cosLat = Math.cos((payload.radarLat * Math.PI) / 180);
  const dyM = (lat - payload.radarLat) * 111132.0;
  const dxM = (lng - payload.radarLng) * 111320.0 * cosLat;
  const distM = Math.hypot(dxM, dyM);
  const rangeKm = Number((distM / 1000).toFixed(1));

  let azDeg = (Math.atan2(dxM, dyM) * 180) / Math.PI;
  if (azDeg < 0) azDeg += 360;

  const beamHeightAglM = computeClientBeamHeightAglMeters(rangeKm, payload.actualElevDeg);
  const beamHeightAglFt = Math.round(beamHeightAglM * 3.28084);

  const azIdx = Math.floor(azDeg / payload.azimuthStepDeg) % payload.numAzimuths;
  const gateIdx = Math.floor((distM - payload.firstGateM) / payload.gateSizeM);

  if (gateIdx < 0 || gateIdx >= payload.numGates) {
    const maxKm = Math.round((payload.firstGateM + payload.numGates * payload.gateSizeM) / 1000);
    return {
      rawValue: null,
      valueDisplay: rangeKm > maxKm ? `Out of ${maxKm} km Range` : 'No Echo',
      rangeKm,
      azimuthDeg: Math.round(azDeg),
      beamHeightAglM,
      beamHeightAglFt,
      isRangeFolded: false,
    };
  }

  const q = gates[azIdx * payload.numGates + gateIdx];
  if (q === 0) {
    return {
      rawValue: null,
      valueDisplay: 'No Echo',
      rangeKm,
      azimuthDeg: Math.round(azDeg),
      beamHeightAglM,
      beamHeightAglFt,
      isRangeFolded: false,
    };
  }
  if (q === 254) {
    return {
      rawValue: null,
      valueDisplay: 'Range Folded (RF)',
      rangeKm,
      azimuthDeg: Math.round(azDeg),
      beamHeightAglM,
      beamHeightAglFt,
      isRangeFolded: true,
    };
  }

  const frac = (q - 1) / 252;
  const rawValue = payload.minVal + frac * (payload.maxVal - payload.minVal);
  let valueDisplay: string;
  if (payload.product === 'HCA' && payload.hcaLabels) {
    valueDisplay = payload.hcaLabels[Math.round(rawValue)] || `Class ${Math.round(rawValue)}`;
  } else if (payload.product === 'CC') {
    valueDisplay = rawValue.toFixed(3);
  } else {
    valueDisplay = `${rawValue.toFixed(1)} ${payload.unit}`;
  }

  return {
    rawValue,
    valueDisplay,
    rangeKm,
    azimuthDeg: Math.round(azDeg),
    beamHeightAglM,
    beamHeightAglFt,
    isRangeFolded: false,
  };
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
varying vec2 v_uv;

uniform sampler2D u_gates;
uniform sampler2D u_lut;
uniform float u_westDLng;
uniform float u_spanLng;
uniform float u_northMercRad;
uniform float u_spanMercRad;
uniform float u_radarLat;
uniform float u_mPerDegLng;
uniform float u_firstGateM;
uniform float u_gateSizeM;
uniform float u_numGates;
uniform float u_numAzimuths;
uniform float u_opacity;

void main() {
  float dLng = u_westDLng + v_uv.x * u_spanLng;
  float mercRad = u_northMercRad - v_uv.y * u_spanMercRad;
  float lat = (2.0 * atan(exp(mercRad)) - 1.5707963267948966) * 57.29577951308232;

  float dyM = (lat - u_radarLat) * 111132.0;
  float dxM = dLng * u_mPerDegLng;
  float distM = length(vec2(dxM, dyM));

  float maxRangeM = u_firstGateM + u_numGates * u_gateSizeM;
  if (distM < u_firstGateM || distM >= maxRangeM) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float azDeg = degrees(atan(dxM, dyM));
  if (azDeg < 0.0) azDeg += 360.0;

  float gateIdx = floor((distM - u_firstGateM) / u_gateSizeM);
  float azIdx = mod(floor((azDeg / 360.0) * u_numAzimuths), u_numAzimuths);
  float gateU = (gateIdx + 0.5) / u_numGates;
  float azV = (azIdx + 0.5) / u_numAzimuths;

  float qNorm = texture2D(u_gates, vec2(gateU, azV)).r;
  if (qNorm <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec4 rgba = texture2D(u_lut, vec2(qNorm, 0.5));
  gl_FragColor = vec4(rgba.rgb, rgba.a * u_opacity);
}
`;

export class WebGlPolarRadarLayer extends L.Layer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private gateTex: WebGLTexture | null = null;
  private lutTex: WebGLTexture | null = null;
  private decoded: DecodedSweepClient | null = null;
  private opacity = 0.88;
  private paneName: string;
  private rafId: number | null = null;
  private zoomAnimationEnabled = false;
  private zoomAnimationInProgress = false;
  private uniformLocs: Record<string, WebGLUniformLocation | null> = {};

  constructor(paneName = 'radarPane', opacity = 0.88) {
    super();
    this.paneName = paneName;
    this.opacity = opacity;
  }

  setSweep(decoded: DecodedSweepClient | null): void {
    this.decoded = decoded;
    if (decoded && this.gl) {
      this.uploadSweepTextures(decoded);
    }
    this.scheduleRender();
  }

  setOpacity(opacity: number): void {
    this.opacity = opacity;
    this.scheduleRender();
  }

  getDecodedSweep(): DecodedSweepClient | null {
    return this.decoded;
  }

  onAdd(map: L.Map): this {
    this._map = map;
    this.zoomAnimationEnabled = Boolean(map.options.zoomAnimation && L.Browser.any3d);
    const zoomClass = this.zoomAnimationEnabled ? ' leaflet-zoom-animated' : '';
    const canvas = L.DomUtil.create(
      'canvas',
      `leaflet-layer fot-polar-canvas${zoomClass}`
    ) as HTMLCanvasElement;
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.pointerEvents = 'none';
    canvas.style.transformOrigin = '0 0';
    const pane = map.getPane(this.paneName) || map.getPanes().overlayPane;
    pane.appendChild(canvas);
    this.canvas = canvas;

    this.initWebGl(canvas);
    if (this.decoded && this.gl) {
      this.uploadSweepTextures(this.decoded);
    }

    map.on('move', this.handleMapMove, this);
    map.on('moveend', this.handleMapMove, this);
    map.on('zoom', this.handleMapMove, this);
    map.on('zoomanim', this.handleZoomAnim, this);
    map.on('zoomend', this.handleZoomEnd, this);
    map.on('resize', this.handleMapMove, this);
    this.handleMapMove();
    return this;
  }

  onRemove(map: L.Map): this {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    map.off('move', this.handleMapMove, this);
    map.off('moveend', this.handleMapMove, this);
    map.off('zoom', this.handleMapMove, this);
    map.off('zoomanim', this.handleZoomAnim, this);
    map.off('zoomend', this.handleZoomEnd, this);
    map.off('resize', this.handleMapMove, this);

    if (this.gl) {
      if (this.gateTex) this.gl.deleteTexture(this.gateTex);
      if (this.lutTex) this.gl.deleteTexture(this.lutTex);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.program = null;
    this.gateTex = null;
    this.lutTex = null;

    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }
    this.canvas = null;
    this.zoomAnimationInProgress = false;
    this.zoomAnimationEnabled = false;
    return this;
  }

  private handleMapMove = (): void => {
    if (this.zoomAnimationInProgress) return;
    this.scheduleRender();
  };

  private handleZoomAnim = (event: L.ZoomAnimEvent): void => {
    const map = this._map;
    const canvas = this.canvas;
    if (!this.zoomAnimationEnabled || !map || !canvas) return;

    this.zoomAnimationInProgress = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    const scale = map.getZoomScale(event.zoom);
    const topLeft = map.containerPointToLayerPoint(L.point(0, 0));
    const currentCenter = map.latLngToLayerPoint(event.center);
    const targetCenter = map.containerPointToLayerPoint(map.getSize().divideBy(2));
    const offset = targetCenter.add(topLeft.subtract(currentCenter).multiplyBy(scale));
    L.DomUtil.setTransform(canvas, offset, scale);
  };

  private handleZoomEnd = (): void => {
    this.zoomAnimationInProgress = false;
    this.scheduleRender();
  };

  private scheduleRender(): void {
    if (this.zoomAnimationInProgress) return;
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.renderFrame();
    });
  }

  private initWebGl(canvas: HTMLCanvasElement): void {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;
    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    gl.useProgram(prog);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const names = [
      'u_gates',
      'u_lut',
      'u_westDLng',
      'u_spanLng',
      'u_northMercRad',
      'u_spanMercRad',
      'u_radarLat',
      'u_mPerDegLng',
      'u_firstGateM',
      'u_gateSizeM',
      'u_numGates',
      'u_numAzimuths',
      'u_opacity',
    ];
    names.forEach((n) => {
      this.uniformLocs[n] = gl.getUniformLocation(prog, n);
    });

    const createNearestTex = () => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    };

    this.gateTex = createNearestTex();
    this.lutTex = createNearestTex();
    this.program = prog;
    this.gl = gl;
  }

  private uploadSweepTextures(decoded: DecodedSweepClient): void {
    const gl = this.gl;
    if (!gl || !this.gateTex || !this.lutTex) return;
    const { payload, gates, paletteLut } = decoded;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gateTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.LUMINANCE,
      payload.numGates,
      payload.numAzimuths,
      0,
      gl.LUMINANCE,
      gl.UNSIGNED_BYTE,
      gates
    );

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      256,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      paletteLut
    );
  }

  private renderFrame(): void {
    const map = this._map;
    const canvas = this.canvas;
    if (!map || !canvas || this.zoomAnimationInProgress) return;

    const size = map.getSize();
    try {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(size.x * dpr));
      const h = Math.max(1, Math.round(size.y * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;

      const decoded = this.decoded;
      if (!decoded) {
        if (this.gl) {
          this.gl.viewport(0, 0, w, h);
          this.gl.clearColor(0, 0, 0, 0);
          this.gl.clear(this.gl.COLOR_BUFFER_BIT);
        } else {
          const ctx = canvas.getContext('2d');
          ctx?.clearRect(0, 0, w, h);
        }
        return;
      }

      const tl = map.containerPointToLatLng([0, 0]);
      const br = map.containerPointToLatLng([size.x, size.y]);
      const mercRad = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
      const northMerc = mercRad(tl.lat);
      const southMerc = mercRad(br.lat);
      const p = decoded.payload;

      if (this.gl && this.program && this.gateTex && this.lutTex) {
        const gl = this.gl;
        gl.viewport(0, 0, w, h);
        gl.useProgram(this.program);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.gateTex);
        gl.uniform1i(this.uniformLocs.u_gates, 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
        gl.uniform1i(this.uniformLocs.u_lut, 1);

        gl.uniform1f(this.uniformLocs.u_westDLng, tl.lng - p.radarLng);
        gl.uniform1f(this.uniformLocs.u_spanLng, br.lng - tl.lng);
        gl.uniform1f(this.uniformLocs.u_northMercRad, northMerc);
        gl.uniform1f(this.uniformLocs.u_spanMercRad, northMerc - southMerc);
        gl.uniform1f(this.uniformLocs.u_radarLat, p.radarLat);
        gl.uniform1f(
          this.uniformLocs.u_mPerDegLng,
          111320.0 * Math.cos((p.radarLat * Math.PI) / 180)
        );
        gl.uniform1f(this.uniformLocs.u_firstGateM, p.firstGateM);
        gl.uniform1f(this.uniformLocs.u_gateSizeM, p.gateSizeM);
        gl.uniform1f(this.uniformLocs.u_numGates, p.numGates);
        gl.uniform1f(this.uniformLocs.u_numAzimuths, p.numAzimuths);
        gl.uniform1f(this.uniformLocs.u_opacity, this.opacity);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
        return;
      }

      // Crisp Canvas 2D Nearest-Neighbor Fallback (if WebGL is unavailable)
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      const cw = Math.max(1, size.x);
      const ch = Math.max(1, size.y);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const img = ctx.createImageData(cw, ch);
      const out = img.data;
      const cosLat = Math.cos((p.radarLat * Math.PI) / 180);
      const mPerDegLng = 111320.0 * cosLat;
      const maxR = p.firstGateM + p.numGates * p.gateSizeM;

      for (let py = 0; py < ch; py++) {
        const m = northMerc - ((py + 0.5) / ch) * (northMerc - southMerc);
        const lat = (2 * Math.atan(Math.exp(m)) - Math.PI / 2) * (180 / Math.PI);
        const dyM = (lat - p.radarLat) * 111132.0;
        for (let px = 0; px < cw; px++) {
          const lng = tl.lng + ((px + 0.5) / cw) * (br.lng - tl.lng);
          const dxM = (lng - p.radarLng) * mPerDegLng;
          const distM = Math.hypot(dxM, dyM);
          if (distM < p.firstGateM || distM >= maxR) continue;
          let az = (Math.atan2(dxM, dyM) * 180) / Math.PI;
          if (az < 0) az += 360;
          const azIdx = Math.floor(az / p.azimuthStepDeg) % p.numAzimuths;
          const gIdx = Math.floor((distM - p.firstGateM) / p.gateSizeM);
          const q = decoded.gates[azIdx * p.numGates + gIdx];
          if (!q) continue;
          const o = (py * cw + px) * 4;
          const l = q * 4;
          out[o] = decoded.paletteLut[l];
          out[o + 1] = decoded.paletteLut[l + 1];
          out[o + 2] = decoded.paletteLut[l + 2];
          out[o + 3] = Math.round(decoded.paletteLut[l + 3] * this.opacity);
        }
      }
      ctx.putImageData(img, 0, 0);
    } finally {
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    }
  }
}
