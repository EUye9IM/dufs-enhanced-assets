import { log } from "./logger.ts";

export type RangeFetcher = (start: number, end: number) => Promise<Uint8Array>;

interface CacheChunk {
  start: number;
  end: number;
  data: Uint8Array;
  lastUsed: number;
}

/**
 * In-memory LRU cache of byte ranges fetched from a remote file. Reads are
 * serialized so concurrent block-reader requests do not duplicate fetches.
 */
export class ByteRangeCache {
  private chunks: CacheChunk[] = [];
  private totalBytes = 0;
  private clock = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly maxBytes: number,
    private readonly fetchRange: RangeFetcher,
  ) {}

  get bytesCached(): number {
    return this.totalBytes;
  }

  read(offset: number, length: number): Promise<Uint8Array> {
    if (length <= 0) return Promise.resolve(new Uint8Array(0));
    const run = () => this.readNow(offset, length);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readNow(offset: number, length: number): Promise<Uint8Array> {
    const end = offset + length;
    if (length > this.maxBytes) {
      const started = Date.now();
      log.debug("byteCache", "range exceeds cache budget; bypassing cache", {
        offset,
        length,
        maxBytes: this.maxBytes,
      });
      const data = await this.fetchRange(offset, end);
      const result = data.subarray(0, Math.min(data.length, length));
      log.debug("byteCache", "bypass read done", {
        offset,
        length,
        served: result.length,
        ms: Date.now() - started,
      });
      return result;
    }

    const missing = this.missingRanges(offset, end);
    if (missing.length === 0) {
      log.debug("byteCache", "cache hit", { offset, length, cached: this.totalBytes });
    } else {
      log.debug("byteCache", "cache miss", { offset, length, missing, cached: this.totalBytes });
    }

    for (const [start, stop] of missing) {
      const started = Date.now();
      log.debug("byteCache", "fetch range", {
        start,
        stop,
        bytes: stop - start,
        cached: this.totalBytes,
      });
      const data = await this.fetchRange(start, stop);
      if (!data.length) {
        log.debug("byteCache", "fetch returned empty range", { start, stop });
        break;
      }
      const usable = data.subarray(0, Math.min(data.length, stop - start));
      this.insert(start, usable);
      log.debug("byteCache", "fetched range", {
        start,
        stop,
        got: data.length,
        usable: usable.length,
        short: usable.length < stop - start,
        ms: Date.now() - started,
        cached: this.totalBytes,
      });
      if (data.length < stop - start) break;
    }

    const result = this.assemble(offset, end);
    if (result.length < length) {
      log.debug("byteCache", "short read", {
        offset,
        length,
        served: result.length,
        cached: this.totalBytes,
      });
    }
    return result;
  }

  private missingRanges(start: number, end: number): [number, number][] {
    const chunks = this.chunks
      .filter((chunk) => chunk.end > start && chunk.start < end)
      .sort((a, b) => a.start - b.start);
    const missing: [number, number][] = [];
    let cursor = start;
    for (const chunk of chunks) {
      if (chunk.start > cursor) missing.push([cursor, Math.min(chunk.start, end)]);
      cursor = Math.max(cursor, chunk.end);
      if (cursor >= end) break;
    }
    if (cursor < end) missing.push([cursor, end]);
    return missing;
  }

  private assemble(offset: number, end: number): Uint8Array {
    const chunks = this.chunks
      .filter((chunk) => chunk.end > offset && chunk.start < end)
      .sort((a, b) => a.start - b.start);
    const out = new Uint8Array(end - offset);
    let cursor = offset;
    let written = 0;
    for (const chunk of chunks) {
      if (chunk.start > cursor) break;
      const from = Math.max(cursor, chunk.start);
      const to = Math.min(end, chunk.end);
      if (to <= from) continue;
      out.set(chunk.data.subarray(from - chunk.start, to - chunk.start), written);
      written += to - from;
      cursor = to;
      chunk.lastUsed = ++this.clock;
      if (cursor >= end) break;
    }
    return written === out.length ? out : out.slice(0, written);
  }

  private insert(start: number, data: Uint8Array): void {
    if (!data.length || data.length > this.maxBytes) return;
    const copy = new Uint8Array(data.length);
    copy.set(data);
    this.chunks.push({ start, end: start + copy.length, data: copy, lastUsed: ++this.clock });
    this.totalBytes += copy.length;
    this.mergeChunks();
    this.evictLru();
    log.debug("byteCache", "cached chunk", {
      start,
      end: start + copy.length,
      bytes: copy.length,
      chunks: this.chunks.length,
      cached: this.totalBytes,
    });
  }

  private mergeChunks(): void {
    this.chunks.sort((a, b) => a.start - b.start);
    const merged: CacheChunk[] = [];
    for (const chunk of this.chunks) {
      const previous = merged[merged.length - 1];
      if (
        previous &&
        previous.end === chunk.start &&
        previous.data.length + chunk.data.length <= this.maxBytes
      ) {
        const data = new Uint8Array(previous.data.length + chunk.data.length);
        data.set(previous.data, 0);
        data.set(chunk.data, previous.data.length);
        previous.data = data;
        previous.end = chunk.end;
        previous.lastUsed = Math.max(previous.lastUsed, chunk.lastUsed);
        continue;
      }
      merged.push(chunk);
    }
    this.chunks = merged;
  }

  private evictLru(): void {
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      let oldest = 0;
      for (let i = 1; i < this.chunks.length; i++) {
        if (this.chunks[i].lastUsed < this.chunks[oldest].lastUsed) oldest = i;
      }
      const [removed] = this.chunks.splice(oldest, 1);
      this.totalBytes -= removed.data.length;
      log.debug("byteCache", "evict lru chunk", {
        start: removed.start,
        end: removed.end,
        bytes: removed.data.length,
        cached: this.totalBytes,
        maxBytes: this.maxBytes,
      });
    }
  }
}
