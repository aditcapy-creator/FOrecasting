import type { NwpGridResponse, PolarSweepPayload } from '../types';
import type { DecodedSweepClient } from '../components/WebGlPolarRadarLayer';

const textDecoder = new TextDecoder('utf-8');

export function decodeNwpGridBinary(buffer: ArrayBuffer): NwpGridResponse {
  if (buffer.byteLength < 12) {
    throw new Error('Truncated binary NWP grid payload');
  }
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== 'FOTN') {
    throw new Error(`Invalid binary NWP magic "${magic}"`);
  }
  const view = new DataView(buffer);
  const metaLen = view.getUint32(4, true);
  const flags = view.getUint32(8, true);
  const alignedStart = (12 + metaLen + 3) & ~3;
  if (metaLen === 0 || alignedStart > buffer.byteLength) {
    throw new Error('Corrupted binary NWP frame header');
  }
  const meta = JSON.parse(textDecoder.decode(new Uint8Array(buffer, 12, metaLen))) as Omit<
    NwpGridResponse,
    | 'values'
    | 'contourValues'
    | 'windU'
    | 'windV'
    | 'auxContourValues'
    | 'secondaryWindU'
    | 'secondaryWindV'
    | 'intensityValues'
  >;

  const count = meta.rows * meta.cols;
  const bytesPerArray = count * 4;
  let cursor = alignedStart;

  const readFloatSeries = (bit: number): Float32Array<ArrayBuffer> | undefined => {
    if ((flags & bit) === 0) return undefined;
    if (cursor + bytesPerArray > buffer.byteLength) {
      throw new Error('Truncated binary NWP float series');
    }
    const f32 = new Float32Array(buffer, cursor, count);
    cursor += bytesPerArray;
    return f32;
  };

  const values = readFloatSeries(1) || new Float32Array(0);
  const contourValues = readFloatSeries(2);
  const windU = readFloatSeries(4);
  const windV = readFloatSeries(8);
  const auxContourValues = readFloatSeries(16);
  const secondaryWindU = readFloatSeries(32);
  const secondaryWindV = readFloatSeries(64);
  const intensityValues = readFloatSeries(128);

  return {
    ...meta,
    values,
    ...(contourValues ? { contourValues } : {}),
    ...(windU ? { windU } : {}),
    ...(windV ? { windV } : {}),
    ...(auxContourValues ? { auxContourValues } : {}),
    ...(secondaryWindU ? { secondaryWindU } : {}),
    ...(secondaryWindV ? { secondaryWindV } : {}),
    ...(intensityValues ? { intensityValues } : {}),
  };
}

export function decodePolarSweepBinaryClient(buffer: ArrayBuffer): {
  payload: PolarSweepPayload;
  decoded: DecodedSweepClient | null;
} {
  if (buffer.byteLength < 12) {
    throw new Error('Truncated binary radar sweep payload');
  }
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== 'FOTP') {
    throw new Error(`Invalid binary radar sweep magic "${magic}"`);
  }
  const view = new DataView(buffer);
  const metaLen = view.getUint32(4, true);
  const gatesLen = view.getUint32(8, true);
  const gatesOffset = 12 + metaLen;
  if (metaLen === 0 || gatesOffset + gatesLen > buffer.byteLength) {
    throw new Error('Corrupted binary radar sweep framing');
  }
  const meta = JSON.parse(textDecoder.decode(new Uint8Array(buffer, 12, metaLen))) as Omit<
    PolarSweepPayload,
    'dataB64'
  >;
  const payload: PolarSweepPayload = {
    ...meta,
    dataB64: '',
  };

  if (!payload.available || gatesLen === 0 || payload.numAzimuths <= 0 || payload.numGates <= 0) {
    return { payload, decoded: null };
  }

  const gates = new Uint8Array(buffer, gatesOffset, gatesLen);
  const paletteLut = new Uint8Array(256 * 4);
  const src = payload.paletteRgba || [];
  for (let i = 0; i < Math.min(paletteLut.length, src.length); i++) {
    paletteLut[i] = src[i] & 0xff;
  }

  return {
    payload,
    decoded: { payload, gates, paletteLut },
  };
}

// Persistent IndexedDB binary frame cache (non-blocking, bounded LRU)
interface StoredFrameRecord {
  key: string;
  ts: number;
  bytes: number;
  buffer: ArrayBuffer;
}

const IDB_NAME = 'fot-meteorological-frame-cache-v1';
const IDB_STORE = 'frames';
const MAX_IDB_ENTRIES = 240;
const MAX_IDB_BYTES = 180 * 1024 * 1024;

class BrowserFrameIdbCache {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private writesSincePrune = 0;

  private open(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = window.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
            store.createIndex('ts', 'ts', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  async get(key: string, ttlMs: number): Promise<ArrayBuffer | null> {
    const db = await this.open();
    if (!db) return null;
    return new Promise<ArrayBuffer | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(key);
        req.onsuccess = () => {
          const rec = req.result as StoredFrameRecord | undefined;
          if (!rec || !rec.buffer || Date.now() - rec.ts >= ttlMs) {
            resolve(null);
            return;
          }
          resolve(rec.buffer);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  setBackground(key: string, buffer: ArrayBuffer): void {
    const copy = buffer.slice(0);
    void this.open().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        store.put({
          key,
          ts: Date.now(),
          bytes: copy.byteLength,
          buffer: copy,
        } satisfies StoredFrameRecord);
        tx.oncomplete = () => {
          this.writesSincePrune += 1;
          if (this.writesSincePrune >= 20) {
            this.writesSincePrune = 0;
            void this.pruneOldest(db);
          }
        };
      } catch {
        // Ignore IndexedDB quota/private-mode errors
      }
    });
  }

  private async pruneOldest(db: IDBDatabase): Promise<void> {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const index = store.index('ts');
      const records: Array<{ key: string; bytes: number }> = [];
      let totalBytes = 0;
      await new Promise<void>((resolve) => {
        const req = index.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve();
            return;
          }
          const rec = cursor.value as StoredFrameRecord;
          records.push({ key: rec.key, bytes: rec.bytes || 0 });
          totalBytes += rec.bytes || 0;
          cursor.continue();
        };
        req.onerror = () => resolve();
      });

      let count = records.length;
      for (const rec of records) {
        if (count <= MAX_IDB_ENTRIES && totalBytes <= MAX_IDB_BYTES) break;
        store.delete(rec.key);
        count -= 1;
        totalBytes -= rec.bytes;
      }
    } catch {
      // Ignore prune failures
    }
  }
}

export const browserFrameCache = new BrowserFrameIdbCache();
