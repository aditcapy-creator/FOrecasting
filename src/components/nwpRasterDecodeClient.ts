import { decodeBinaryGribRaster, type NwpRasterGrid, type NwpRasterStyle } from './nwpRasterDecoder';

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

interface PendingDecode {
  resolve: (raster: NwpRasterGrid | null) => void;
  reject: (error: Error) => void;
}

const inFlightDecodes = new Map<string, Promise<NwpRasterGrid | null>>();
const pendingDecodes = new Map<number, PendingDecode>();
let rasterDecodeWorker: Worker | null = null;
let nextDecodeId = 0;

function getRasterDecodeWorker(): Worker {
  if (rasterDecodeWorker) return rasterDecodeWorker;

  const worker = new Worker(new URL('../workers/nwpRasterDecode.worker.ts', import.meta.url), {
    type: 'module',
  });
  worker.addEventListener('message', (event: MessageEvent<DecodeResponse>) => {
    const pending = pendingDecodes.get(event.data.id);
    if (!pending) return;
    pendingDecodes.delete(event.data.id);
    if (event.data.error) {
      pending.reject(new Error(event.data.error));
    } else {
      pending.resolve(event.data.raster ?? null);
    }
  });
  worker.addEventListener('error', (event) => {
    const error = new Error(event.message || 'NWP raster decode worker failed.');
    pendingDecodes.forEach(({ reject }) => reject(error));
    pendingDecodes.clear();
    worker.terminate();
    if (rasterDecodeWorker === worker) rasterDecodeWorker = null;
  });
  rasterDecodeWorker = worker;
  return worker;
}

export function decodeBinaryGribRasterInWorker(
  cacheKey: string,
  buffer: ArrayBuffer,
  style: NwpRasterStyle,
  expectedVariable: string,
): Promise<NwpRasterGrid | null> {
  const existing = inFlightDecodes.get(cacheKey);
  if (existing) return existing;

  let task: Promise<NwpRasterGrid | null>;
  if (typeof Worker === 'undefined') {
    task = Promise.resolve(decodeBinaryGribRaster(buffer, style, expectedVariable));
  } else {
    task = new Promise((resolve, reject) => {
      const id = ++nextDecodeId;
      const workerBuffer = buffer.slice(0);
      pendingDecodes.set(id, { resolve, reject });
      try {
        getRasterDecodeWorker().postMessage(
          { id, buffer: workerBuffer, style, expectedVariable } satisfies DecodeRequest,
          [workerBuffer]
        );
      } catch (error) {
        pendingDecodes.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  const trackedTask = task.finally(() => {
    if (inFlightDecodes.get(cacheKey) === trackedTask) {
      inFlightDecodes.delete(cacheKey);
    }
  });
  inFlightDecodes.set(cacheKey, trackedTask);
  return trackedTask;
}
