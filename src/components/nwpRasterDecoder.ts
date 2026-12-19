import type { NwpGridResponse } from '../types';

export interface NwpRasterGrid {
  values: Float32Array<ArrayBuffer>;
  intensityValues?: Float32Array<ArrayBuffer>;
  width: number;
  height: number;
  west: number;
  east: number;
  south: number;
  north: number;
  rotatedPole?: {
    latitude: number;
    longitude: number;
  };
  lambert?: {
    latitudeOfFirstGridPoint: number;
    longitudeOfFirstGridPoint: number;
    latin1: number;
    latin2: number;
    laD: number;
    loV: number;
    dxM: number;
    dyM: number;
    earthRadiusM: number;
    iScansNegatively: boolean;
    jScansPositively: boolean;
  };
  minVal: number;
  maxVal: number;
  missingValue?: number;
  colorScale: NwpGridResponse['colorScale'];
  productId: string;
  model: string;
  title: string;
  unit: string;
  legendStops: NwpGridResponse['legendStops'];
  contourStep?: number;
}

export type NwpRasterStyle = Pick<
  NwpRasterGrid,
  | 'minVal'
  | 'maxVal'
  | 'colorScale'
  | 'productId'
  | 'model'
  | 'title'
  | 'unit'
  | 'legendStops'
  | 'contourStep'
>;

const MAX_BINARY_RASTER_PIXELS = 4_000_000;

interface BinaryGridMetadata {
  version: 1 | 2;
  model: string;
  variable: string;
  width: number;
  height: number;
  dataType?: 'float32' | 'uint16-delta-planes';
  quantMin?: number;
  quantMax?: number;
  missingValue: number;
  grid: {
    kind: string;
    ni: number;
    nj: number;
    latitudeOfFirstGridPoint?: number;
    longitudeOfFirstGridPoint?: number;
    iDirectionIncrement?: number;
    jDirectionIncrement?: number;
    latin1?: number;
    latin2?: number;
    laD?: number;
    loV?: number;
    dxM?: number;
    dyM?: number;
    earthRadiusM?: number;
    projectionCentreFlag?: number;
    jPointsAreConsecutive?: boolean;
    alternativeRowScanning?: boolean;
    iScansNegatively: boolean;
    jScansPositively: boolean;
    southPoleLatitude?: number;
    southPoleLongitude?: number;
    angleOfRotation?: number;
  };
}

export function decodeBinaryGribRaster(
  buffer: ArrayBuffer,
  style: NwpRasterStyle,
  expectedVariable: string,
): NwpRasterGrid | null {
  if (buffer.byteLength < 4) throw new Error('Binary GRIB grid response is truncated');
  const view = new DataView(buffer);
  const metadataLength = view.getUint32(0, false);
  const valuesOffset = 4 + metadataLength;
  if (metadataLength === 0 || valuesOffset > buffer.byteLength) {
    throw new Error('Binary GRIB grid response has invalid metadata framing');
  }
  let metadata: BinaryGridMetadata;
  try {
    metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, metadataLength))) as BinaryGridMetadata;
  } catch (error) {
    throw new Error('Binary GRIB grid metadata is invalid', { cause: error });
  }
  const count = metadata.width * metadata.height;
  const isV2 = metadata.version === 2 && metadata.dataType === 'uint16-delta-planes';
  const expectedBytes = isV2 ? count * 2 : count * 4;
  if (
    (metadata.version !== 1 && !isV2) ||
    metadata.variable !== expectedVariable ||
    !Number.isInteger(metadata.width) ||
    !Number.isInteger(metadata.height) ||
    metadata.width <= 0 ||
    metadata.height <= 0 ||
    count !== metadata.grid.ni * metadata.grid.nj ||
    buffer.byteLength !== valuesOffset + expectedBytes
  ) {
    throw new Error('Binary GRIB grid dimensions or payload length are invalid');
  }
  if (metadata.grid.kind !== 'latlon' && metadata.grid.kind !== 'rotated' && metadata.grid.kind !== 'lambert') return null;
  const isRotated = metadata.grid.kind === 'rotated';
  const isLambert = metadata.grid.kind === 'lambert';
  let rotatedPole: NwpRasterGrid['rotatedPole'];
  let lambert: NwpRasterGrid['lambert'];
  if (isRotated) {
    const latitude = metadata.grid.southPoleLatitude;
    const longitude = metadata.grid.southPoleLongitude;
    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(metadata.grid.angleOfRotation ?? 0) > 0.000001
    ) {
      return null;
    }
    rotatedPole = { latitude, longitude };
  }
  if (isLambert) {
    const { grid } = metadata;
    if (
      [grid.latitudeOfFirstGridPoint, grid.longitudeOfFirstGridPoint, grid.latin1, grid.latin2,
        grid.laD, grid.loV, grid.dxM, grid.dyM, grid.earthRadiusM].some(
        (value) => typeof value !== 'number' || !Number.isFinite(value)
      ) ||
      grid.projectionCentreFlag !== 0 ||
      grid.jPointsAreConsecutive ||
      grid.alternativeRowScanning ||
      !grid.dxM ||
      !grid.dyM
    ) {
      return null;
    }
    lambert = {
      latitudeOfFirstGridPoint: grid.latitudeOfFirstGridPoint!,
      longitudeOfFirstGridPoint: grid.longitudeOfFirstGridPoint!,
      latin1: grid.latin1!,
      latin2: grid.latin2!,
      laD: grid.laD!,
      loV: grid.loV!,
      dxM: grid.dxM!,
      dyM: grid.dyM!,
      earthRadiusM: grid.earthRadiusM!,
      iScansNegatively: grid.iScansNegatively,
      jScansPositively: grid.jScansPositively,
    };
  }

  const grid = metadata.grid;
  const stride = Math.max(1, Math.ceil(Math.sqrt(count / MAX_BINARY_RASTER_PIXELS)));
  const width = Math.ceil(metadata.width / stride);
  const height = Math.ceil(metadata.height / stride);
  const rawLats = isLambert ? [] : Array.from({ length: height }, (_, row) =>
    grid.latitudeOfFirstGridPoint! +
    (grid.jScansPositively ? 1 : -1) * row * stride * grid.jDirectionIncrement!
  );
  const rawLngs = isLambert ? [] : Array.from({ length: width }, (_, column) => {
    return grid.longitudeOfFirstGridPoint! +
      (grid.iScansNegatively ? -1 : 1) * column * stride * grid.iDirectionIncrement!;
  });
  const reverseRows = !isLambert && rawLats[0] > rawLats[rawLats.length - 1];
  const reverseColumns = !isLambert && rawLngs[0] > rawLngs[rawLngs.length - 1];
  const lats = reverseRows ? rawLats.reverse() : rawLats;
  const lngs = reverseColumns ? rawLngs.reverse() : rawLngs;
  const values = new Float32Array(width * height);
  const isTemperature = expectedVariable === 'TMP' || expectedVariable === 'DPT';
  const isEcmwfPrecipitation = expectedVariable === 'APCP' && metadata.model === 'ecmwf';
  if (isV2) {
    const low = new Uint8Array(buffer, valuesOffset, count);
    const high = new Uint8Array(buffer, valuesOffset + count, count);
    const quantMin = typeof metadata.quantMin === 'number' ? metadata.quantMin : 0;
    const quantMax = typeof metadata.quantMax === 'number' ? metadata.quantMax : quantMin;
    const quantScale = quantMax - quantMin > 1e-9 ? (quantMax - quantMin) / 65534 : 0;
    const decodedSource = new Float32Array(count);
    let prev = 0;
    for (let i = 0; i < count; i += 1) {
      const delta = low[i]! | (high[i]! << 8);
      prev = (prev + delta) & 0xffff;
      if (prev === 65535) {
        decodedSource[i] = metadata.missingValue;
      } else {
        let value = quantMin + prev * quantScale;
        if (isTemperature) value -= 273.15;
        if (isEcmwfPrecipitation) value *= 1000;
        decodedSource[i] = value;
      }
    }
    if (stride === 1 && !reverseRows && !reverseColumns && width === metadata.width && height === metadata.height) {
      values.set(decodedSource);
    } else {
      for (let row = 0; row < height; row++) {
        const sourceRow = (reverseRows ? height - 1 - row : row) * stride;
        const dstRowOffset = row * width;
        const srcRowOffset = sourceRow * metadata.width;
        for (let column = 0; column < width; column++) {
          const sourceColumn = (reverseColumns ? width - 1 - column : column) * stride;
          values[dstRowOffset + column] = decodedSource[srcRowOffset + sourceColumn]!;
        }
      }
    }
  } else {
    const binaryValues = new DataView(buffer, valuesOffset);
    for (let row = 0; row < height; row++) {
      const sourceRow = (reverseRows ? height - 1 - row : row) * stride;
      for (let column = 0; column < width; column++) {
        const sourceColumn = (reverseColumns ? width - 1 - column : column) * stride;
        const sourceIndex = sourceRow * metadata.width + sourceColumn;
        let value = binaryValues.getFloat32(sourceIndex * 4, true);
        if (value !== metadata.missingValue) {
          if (isTemperature) value -= 273.15;
          if (isEcmwfPrecipitation) value *= 1000;
        }
        values[row * width + column] = value;
      }
    }
  }
  return {
    ...style,
    values,
    width,
    height,
    west: isLambert ? -180 : lngs[0],
    east: isLambert ? 180 : lngs[lngs.length - 1],
    south: isLambert ? -90 : lats[0],
    north: isLambert ? 90 : lats[lats.length - 1],
    ...(rotatedPole ? { rotatedPole } : {}),
    ...(lambert
      ? {
          lambert: {
            ...lambert,
            dxM: lambert.dxM * stride,
            dyM: lambert.dyM * stride,
          },
        }
      : {}),
    missingValue: metadata.missingValue,
  };
}
