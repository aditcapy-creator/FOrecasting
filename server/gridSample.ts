import type { Grid } from '@azohra/meteo.grib';
import type { DecodedGribGrid } from './grib2';

export function mercY(latDeg: number): number {
  const clamped = Math.max(-85, Math.min(85, latDeg));
  return Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
}

export function lambertCone(phi1: number, phi2: number): number {
  if (Math.abs(phi1 - phi2) < 1e-6) return Math.sin(phi1);
  return (
    Math.log(Math.cos(phi1) / Math.cos(phi2)) /
    Math.log(Math.tan(Math.PI / 4 + phi2 * 0.5) / Math.tan(Math.PI / 4 + phi1 * 0.5))
  );
}

export function sampleBilinear(
  src: Float32Array,
  ni: number,
  nj: number,
  gx: number,
  gy: number,
  missing: number,
): number | null {
  if (gx < 0 || gy < 0 || gx > ni - 1 || gy > nj - 1) return null;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = x0 < ni - 1 ? x0 + 1 : x0;
  const y1 = y0 < nj - 1 ? y0 + 1 : y0;
  const fx = gx - x0;
  const fy = gy - y0;
  const missTol = Math.max(0.001, Math.abs(missing) * 1e-6);

  const row0 = y0 * ni;
  const row1 = y1 * ni;
  const v00 = src[row0 + x0]!;
  const v10 = src[row0 + x1]!;
  const v01 = src[row1 + x0]!;
  const v11 = src[row1 + x1]!;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  let acc = 0;
  let wSum = 0;
  if (Number.isFinite(v00) && Math.abs(v00 - missing) > missTol) { acc += v00 * w00; wSum += w00; }
  if (Number.isFinite(v10) && Math.abs(v10 - missing) > missTol) { acc += v10 * w10; wSum += w10; }
  if (Number.isFinite(v01) && Math.abs(v01 - missing) > missTol) { acc += v01 * w01; wSum += w01; }
  if (Number.isFinite(v11) && Math.abs(v11 - missing) > missTol) { acc += v11 * w11; wSum += w11; }
  if (wSum <= 1e-4) return null;
  return acc / wSum;
}

/**
 * Computes cropped calculation grid dimensions matching native model resolution
 * (e.g., ~2.5 km on HRDPS, ~3 km on HRRR/RRFS) while capping total cell count
 * for fast per-frame rendering at continental zooms.
 */
export function computeCropGridDimensions(
  south: number,
  west: number,
  north: number,
  east: number,
  nativeSpacingKm: number,
  maxCells = 120_000,
): { rows: number; cols: number } {
  const midLatRad = (((south + north) * 0.5) * Math.PI) / 180;
  const spanYKm = Math.max(10, (north - south) * 111.132);
  const spanXKm = Math.max(10, (east - west) * 111.132 * Math.max(0.2, Math.cos(midLatRad)));
  const stepKm = Math.max(1.5, nativeSpacingKm);

  let rows = Math.max(48, Math.round(spanYKm / stepKm));
  let cols = Math.max(48, Math.round(spanXKm / stepKm));

  const maxDim = 440;
  const dimScale = Math.min(1, maxDim / Math.max(rows, cols));
  rows = Math.max(48, Math.round(rows * dimScale));
  cols = Math.max(48, Math.round(cols * dimScale));

  const total = rows * cols;
  if (total > maxCells) {
    const areaScale = Math.sqrt(maxCells / total);
    rows = Math.max(48, Math.floor(rows * areaScale));
    cols = Math.max(48, Math.floor(cols * areaScale));
  }
  return { rows, cols };
}

/**
 * Bilinearly resamples a native GRIB2 grid (rotated pole, Lambert conformal, or regular lat-lon)
 * onto an ascending regular lat/lon rectangle (`lats.length` x `lngs.length`).
 */
export function sampleNativeGridBilinearToRect(
  decoded: DecodedGribGrid,
  lats: number[],
  lngs: number[],
  fallbackVal = Number.NaN,
): number[] {
  const grid: Grid = decoded.metadata.grid;
  const src = decoded.values;
  const ni = grid.ni;
  const nj = grid.nj;
  const missing = decoded.metadata.missingValue;
  const rows = lats.length;
  const cols = lngs.length;
  const out = new Array<number>(rows * cols);
  const deg2rad = Math.PI / 180;
  const rad2deg = 180 / Math.PI;

  if (grid.kind === 'rotated') {
    const spLat = grid.southPoleLatitude;
    const spLng = grid.southPoleLongitude * deg2rad;
    const cosSpLng = Math.cos(spLng);
    const sinSpLng = Math.sin(spLng);
    const rotAngle = (90 + spLat) * deg2rad;
    const cosRot = Math.cos(rotAngle);
    const sinRot = Math.sin(rotAngle);
    const firstLat = grid.latitudeOfFirstGridPoint;
    const firstLng = grid.longitudeOfFirstGridPoint;
    const stepX = grid.iScansNegatively ? -grid.iDirectionIncrement : grid.iDirectionIncrement;
    const invStepX = 1 / stepX;
    const invStepY = 1 / (grid.jScansPositively ? grid.jDirectionIncrement : -grid.jDirectionIncrement);
    const lngCenter = firstLng + stepX * (ni - 1) * 0.5;

    const cosLng = new Float64Array(cols);
    const sinLng = new Float64Array(cols);
    for (let c = 0; c < cols; c += 1) {
      const lr = lngs[c]! * deg2rad;
      cosLng[c] = Math.cos(lr);
      sinLng[c] = Math.sin(lr);
    }

    for (let r = 0; r < rows; r += 1) {
      const latRad = lats[r]! * deg2rad;
      const cosLat = Math.cos(latRad);
      const gz = Math.sin(latRad);
      const rowOff = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const gx = cosLat * cosLng[c]!;
        const gy = cosLat * sinLng[c]!;
        const rx = gx * cosSpLng + gy * sinSpLng;
        const ry = -gx * sinSpLng + gy * cosSpLng;
        const rotX = rx * cosRot + gz * sinRot;
        const rotZRaw = -rx * sinRot + gz * cosRot;
        const rotZ = rotZRaw > 1 ? 1 : rotZRaw < -1 ? -1 : rotZRaw;
        const rLat = Math.asin(rotZ) * rad2deg;
        let rLng = Math.atan2(ry, rotX) * rad2deg;
        rLng += 360 * Math.floor((lngCenter - rLng + 180) / 360);
        const gridX = (rLng - firstLng) * invStepX;
        const gridY = (rLat - firstLat) * invStepY;
        const v = sampleBilinear(src, ni, nj, gridX, gridY, missing);
        out[rowOff + c] = v === null ? fallbackVal : v;
      }
    }
    return out;
  }

  if (grid.kind === 'lambert') {
    const phi1 = grid.latin1 * deg2rad;
    const phi2 = grid.latin2 * deg2rad;
    const phiD = grid.laD * deg2rad;
    const loV = grid.loV * deg2rad;
    const n = lambertCone(phi1, phi2);
    const f = (Math.cos(phi1) * Math.pow(Math.tan(Math.PI / 4 + phi1 * 0.5), n)) / n;
    const earthF = grid.earthRadiusM * f;
    const rhoD = earthF / Math.pow(Math.tan(Math.PI / 4 + phiD * 0.5), n);
    const phi0 = grid.latitudeOfFirstGridPoint * deg2rad;
    const rho0 = earthF / Math.pow(Math.tan(Math.PI / 4 + phi0 * 0.5), n);
    const th0 = n * (grid.longitudeOfFirstGridPoint * deg2rad - loV);
    const x0 = rho0 * Math.sin(th0);
    const y0 = rhoD - rho0 * Math.cos(th0);
    const invDx = 1 / (grid.iScansNegatively ? -grid.dxM : grid.dxM);
    const invDy = 1 / (grid.jScansPositively ? grid.dyM : -grid.dyM);

    const sinTheta = new Float64Array(cols);
    const cosTheta = new Float64Array(cols);
    for (let c = 0; c < cols; c += 1) {
      const theta = n * (lngs[c]! * deg2rad - loV);
      sinTheta[c] = Math.sin(theta);
      cosTheta[c] = Math.cos(theta);
    }

    for (let r = 0; r < rows; r += 1) {
      const latRad = lats[r]! * deg2rad;
      const rho = earthF / Math.pow(Math.tan(Math.PI / 4 + latRad * 0.5), n);
      const rowOff = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const pxProj = rho * sinTheta[c]!;
        const pyProj = rhoD - rho * cosTheta[c]!;
        const gridX = (pxProj - x0) * invDx;
        const gridY = (pyProj - y0) * invDy;
        const v = sampleBilinear(src, ni, nj, gridX, gridY, missing);
        out[rowOff + c] = v === null ? fallbackVal : v;
      }
    }
    return out;
  }

  // Regular lat-lon grid
  const firstLat = grid.latitudeOfFirstGridPoint;
  const firstLng = grid.longitudeOfFirstGridPoint;
  const stepX = grid.iScansNegatively ? -grid.iDirectionIncrement : grid.iDirectionIncrement;
  const stepY = grid.jScansPositively ? grid.jDirectionIncrement : -grid.jDirectionIncrement;
  const invStepX = 1 / stepX;
  const invStepY = 1 / stepY;
  const lngCenter = firstLng + stepX * (ni - 1) * 0.5;
  const gxTable = new Float64Array(cols);
  for (let c = 0; c < cols; c += 1) {
    let lng = lngs[c]!;
    lng += 360 * Math.floor((lngCenter - lng + 180) / 360);
    gxTable[c] = (lng - firstLng) * invStepX;
  }
  for (let r = 0; r < rows; r += 1) {
    const gridY = (lats[r]! - firstLat) * invStepY;
    const rowOff = r * cols;
    if (gridY < 0 || gridY > nj - 1) {
      for (let c = 0; c < cols; c += 1) out[rowOff + c] = fallbackVal;
      continue;
    }
    for (let c = 0; c < cols; c += 1) {
      const v = sampleBilinear(src, ni, nj, gxTable[c]!, gridY, missing);
      out[rowOff + c] = v === null ? fallbackVal : v;
    }
  }
  return out;
}
