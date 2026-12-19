import { decodeBinaryGribRaster, type NwpRasterGrid, type NwpRasterStyle } from '../components/nwpRasterDecoder';

interface DecodeRequest {
  id: number;
  buffer: ArrayBuffer;
  style: NwpRasterStyle;
  expectedVariable: string;
}

interface DecodeResponse {
  id: number;
  raster?: NwpRasterGrid | null;
  error?: string;
}

interface RasterDecodeWorkerScope {
  onmessage: ((event: MessageEvent<DecodeRequest>) => void) | null;
  postMessage(message: DecodeResponse, transfer: Transferable[]): void;
}

const workerScope = self as unknown as RasterDecodeWorkerScope;

workerScope.onmessage = (event) => {
  const { id, buffer, style, expectedVariable } = event.data;
  try {
    const raster = decodeBinaryGribRaster(buffer, style, expectedVariable);
    workerScope.postMessage(
      { id, raster },
      raster ? [raster.values.buffer] : []
    );
  } catch (error) {
    workerScope.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    }, []);
  }
};
