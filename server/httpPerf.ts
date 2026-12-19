import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { NwpGridResponse, PolarSweepPayload } from '../src/types';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const CACHE_ROOT = path.join(os.tmpdir(), 'fot-meteorological-services-cache-v1');

function hashCacheKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export class DiskBinaryCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private maintenance: Promise<void> = Promise.resolve();
  private totalBytes: number | undefined;
  private writesSinceTrim = 0;

  constructor(namespace: string, maxBytes: number) {
    this.dir = path.join(CACHE_ROOT, namespace);
    this.maxBytes = maxBytes;
  }

  private filePath(key: string): string {
    return path.join(this.dir, `${hashCacheKey(key)}.bin`);
  }

  async get(key: string, ttlMs: number): Promise<Buffer | null> {
    const filename = this.filePath(key);
    let info;
    try {
      info = await stat(filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      return null;
    }
    if (Date.now() - info.mtimeMs >= ttlMs) {
      void unlink(filename).catch(() => undefined);
      return null;
    }
    try {
      return await readFile(filename);
    } catch {
      return null;
    }
  }

  setBackground(key: string, data: Buffer): void {
    const copy = Buffer.from(data);
    const task = this.maintenance.then(async () => {
      await mkdir(this.dir, { recursive: true });
      const filename = this.filePath(key);
      const temporary = `${filename}.${process.pid}.${Date.now()}.tmp`;
      let prevSize = 0;
      try {
        prevSize = (await stat(filename)).size;
      } catch {
        prevSize = 0;
      }
      try {
        await writeFile(temporary, copy);
        await rename(temporary, filename);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
      this.writesSinceTrim += 1;
      if (this.totalBytes === undefined || this.writesSinceTrim >= 24) {
        this.writesSinceTrim = 0;
        this.totalBytes = await this.trimFiles();
      } else {
        this.totalBytes = Math.max(0, this.totalBytes - prevSize + copy.byteLength);
        if (this.totalBytes > this.maxBytes) {
          this.totalBytes = await this.trimFiles();
        }
      }
    });
    this.maintenance = task.then(
      () => undefined,
      () => undefined,
    );
  }

  private async trimFiles(): Promise<number> {
    try {
      const entries = await readdir(this.dir, { withFileTypes: true });
      const files: Array<{ filename: string; size: number; modifiedAt: number }> = [];
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
        const filename = path.join(this.dir, entry.name);
        try {
          const info = await stat(filename);
          files.push({ filename, size: info.size, modifiedAt: info.mtimeMs });
        } catch {
          // Ignore disappeared files
        }
      }
      let total = files.reduce((sum, f) => sum + f.size, 0);
      if (total <= this.maxBytes) return total;
      files.sort((a, b) => a.modifiedAt - b.modifiedAt);
      for (const f of files) {
        if (total <= this.maxBytes) break;
        await unlink(f.filename).catch(() => undefined);
        total -= f.size;
      }
      return total;
    } catch {
      return 0;
    }
  }
}

export function float32ArrayToBuffer(values: Float32Array | ArrayLike<number>): Buffer {
  const f32 = values instanceof Float32Array ? values : Float32Array.from(values);
  if (IS_LITTLE_ENDIAN) {
    return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
  }
  const out = Buffer.allocUnsafe(f32.length * 4);
  for (let i = 0; i < f32.length; i++) {
    out.writeFloatLE(f32[i]!, i * 4);
  }
  return out;
}

export function bufferToFloat32Array(buf: Buffer, byteOffset: number, count: number): Float32Array {
  const byteLength = count * 4;
  if (IS_LITTLE_ENDIAN && (buf.byteOffset + byteOffset) % 4 === 0) {
    const out = new Float32Array(count);
    out.set(new Float32Array(buf.buffer, buf.byteOffset + byteOffset, count));
    return out;
  }
  if (IS_LITTLE_ENDIAN) {
    const sliceCopy = buf.subarray(byteOffset, byteOffset + byteLength);
    const aligned = Buffer.allocUnsafe(byteLength);
    sliceCopy.copy(aligned);
    return new Float32Array(aligned.buffer, aligned.byteOffset, count);
  }
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = buf.readFloatLE(byteOffset + i * 4);
  }
  return out;
}

const NWP_MAGIC = Buffer.from('FOTN', 'ascii');
const POLAR_MAGIC = Buffer.from('FOTP', 'ascii');

export function encodeNwpGridBinary(grid: NwpGridResponse): Buffer {
  const {
    values,
    contourValues,
    windU,
    windV,
    auxContourValues,
    secondaryWindU,
    secondaryWindV,
    intensityValues,
    ...meta
  } = grid;

  let flags = 0;
  const arrays: Buffer[] = [];
  const expectedLen = grid.rows * grid.cols;
  const pushArray = (bit: number, arr: ArrayLike<number> | undefined) => {
    if (!arr || arr.length !== expectedLen) return;
    flags |= bit;
    arrays.push(float32ArrayToBuffer(arr));
  };

  pushArray(1, values);
  pushArray(2, contourValues);
  pushArray(4, windU);
  pushArray(8, windV);
  pushArray(16, auxContourValues);
  pushArray(32, secondaryWindU);
  pushArray(64, secondaryWindV);
  pushArray(128, intensityValues);

  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
  const headerAndMetaLen = 12 + metaBuf.length;
  const alignedStart = (headerAndMetaLen + 3) & ~3;
  const padLen = alignedStart - headerAndMetaLen;
  const header = Buffer.allocUnsafe(12);
  NWP_MAGIC.copy(header, 0);
  header.writeUInt32LE(metaBuf.length, 4);
  header.writeUInt32LE(flags, 8);
  const pad = padLen > 0 ? Buffer.alloc(padLen) : Buffer.alloc(0);

  return Buffer.concat([header, metaBuf, pad, ...arrays]);
}

export function decodeNwpGridBinary(buffer: Buffer): NwpGridResponse {
  if (buffer.length < 12 || buffer.subarray(0, 4).toString('ascii') !== 'FOTN') {
    throw new Error('Invalid FOTN binary NWP cache buffer');
  }
  const metaLen = buffer.readUInt32LE(4);
  const flags = buffer.readUInt32LE(8);
  const alignedStart = (12 + metaLen + 3) & ~3;
  if (metaLen === 0 || alignedStart > buffer.length) {
    throw new Error('Corrupted FOTN header');
  }
  const meta = JSON.parse(buffer.toString('utf8', 12, 12 + metaLen)) as Omit<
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
  const bytesPerArr = count * 4;
  let cursor = alignedStart;

  const readArr = (bit: number): number[] | undefined => {
    if ((flags & bit) === 0) return undefined;
    if (cursor + bytesPerArr > buffer.length) {
      throw new Error('Truncated FOTN float array');
    }
    const f32 = bufferToFloat32Array(buffer, cursor, count);
    cursor += bytesPerArr;
    return Array.from(f32);
  };

  const values = readArr(1) || [];
  const contourValues = readArr(2);
  const windU = readArr(4);
  const windV = readArr(8);
  const auxContourValues = readArr(16);
  const secondaryWindU = readArr(32);
  const secondaryWindV = readArr(64);
  const intensityValues = readArr(128);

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

export function encodePolarSweepBinary(payload: PolarSweepPayload, directGates?: Uint8Array): Buffer {
  const { dataB64, ...meta } = payload;
  const gatesBuf = directGates
    ? Buffer.from(directGates.buffer, directGates.byteOffset, directGates.byteLength)
    : dataB64
      ? Buffer.from(dataB64, 'base64')
      : Buffer.alloc(0);
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
  const header = Buffer.allocUnsafe(12);
  POLAR_MAGIC.copy(header, 0);
  header.writeUInt32LE(metaBuf.length, 4);
  header.writeUInt32LE(gatesBuf.length, 8);
  return Buffer.concat([header, metaBuf, gatesBuf]);
}

export function decodePolarSweepBinary(buffer: Buffer): { payload: PolarSweepPayload; gates: Uint8Array } {
  if (buffer.length < 12 || buffer.subarray(0, 4).toString('ascii') !== 'FOTP') {
    throw new Error('Invalid FOTP binary polar sweep buffer');
  }
  const metaLen = buffer.readUInt32LE(4);
  const gatesLen = buffer.readUInt32LE(8);
  const gatesOffset = 12 + metaLen;
  if (metaLen === 0 || gatesOffset + gatesLen > buffer.length) {
    throw new Error('Truncated FOTP binary polar sweep');
  }
  const meta = JSON.parse(buffer.toString('utf8', 12, gatesOffset)) as Omit<PolarSweepPayload, 'dataB64'>;
  const gates = Uint8Array.from(buffer.subarray(gatesOffset, gatesOffset + gatesLen));
  return {
    payload: {
      ...meta,
      dataB64: '',
    },
    gates,
  };
}

function isCompressibleContentType(ct: string): boolean {
  const lower = ct.toLowerCase();
  return (
    lower.includes('application/json') ||
    lower.includes('application/vnd.fot.') ||
    lower.includes('text/') ||
    lower.includes('application/javascript')
  );
}

export function createApiCompressionMiddleware() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const accept = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(accept)) {
      next();
      return;
    }

    const origSend = res.send.bind(res);
    res.send = function compressedSend(body?: unknown): Response {
      if (
        res.headersSent ||
        res.getHeader('Content-Encoding') ||
        req.method === 'HEAD' ||
        res.statusCode === 204 ||
        res.statusCode === 304
      ) {
        return origSend(body);
      }

      const rawCt = String(res.getHeader('Content-Type') || '');
      const buf = Buffer.isBuffer(body)
        ? body
        : typeof body === 'string'
          ? Buffer.from(body, 'utf8')
          : null;

      if (!buf || buf.byteLength < 1024 || (rawCt && !isCompressibleContentType(rawCt))) {
        return origSend(body);
      }

      res.setHeader('Vary', 'Accept-Encoding');
      zlib.gzip(buf, { level: 3 }, (err, compressed) => {
        if (err || res.headersSent || compressed.byteLength >= buf.byteLength) {
          if (!res.headersSent) origSend(buf);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.removeHeader('Content-Length');
        origSend(compressed);
      });
      return res;
    } as typeof res.send;

    next();
  };
}
