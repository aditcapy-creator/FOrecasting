import { GIFEncoder, applyPalette, quantize } from 'gifenc';

type GifWorkerRequest =
  | { type: 'start'; width: number; height: number; delay: number }
  | { type: 'frame'; index: number; data: ArrayBuffer }
  | { type: 'finish' };

type GifWorkerResponse =
  | { type: 'frame-complete'; index: number }
  | { type: 'done'; data: ArrayBuffer }
  | { type: 'error'; message: string };

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<GifWorkerRequest>) => void) | null;
  postMessage(message: GifWorkerResponse, transfer?: Transferable[]): void;
};

let encoder: ReturnType<typeof GIFEncoder> | null = null;
let width = 0;
let height = 0;
let delay = 0;
let palette: ReturnType<typeof quantize> | null = null;

workerScope.onmessage = (event) => {
  const message = event.data;
  try {
    if (message.type === 'start') {
      width = message.width;
      height = message.height;
      delay = message.delay;
      palette = null;
      encoder = GIFEncoder();
      return;
    }

    if (!encoder) throw new Error('GIF encoder was not initialized.');
    if (message.type === 'frame') {
      const rgba = new Uint8Array(message.data);
      if (rgba.byteLength !== width * height * 4) {
        throw new Error('A GIF frame has an unexpected pixel size.');
      }
      if (!palette) {
        palette = quantize(rgba, 256);
        encoder.writeFrame(applyPalette(rgba, palette), width, height, {
          palette,
          delay,
          repeat: 0,
        });
      } else {
        encoder.writeFrame(applyPalette(rgba, palette), width, height, { delay });
      }
      workerScope.postMessage({ type: 'frame-complete', index: message.index });
      return;
    }

    encoder.finish();
    const data = encoder.bytes().buffer;
    encoder = null;
    workerScope.postMessage({ type: 'done', data }, [data]);
  } catch (error) {
    encoder = null;
    workerScope.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
