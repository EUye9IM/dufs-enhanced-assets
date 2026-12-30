import { describe, expect, test } from "bun:test";
import { ByteRangeCache } from "../src/byteCache.ts";

function makeSource(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = i & 0xff;
  return out;
}

function recordingFetcher(source: Uint8Array) {
  const calls: [number, number][] = [];
  const fetcher = async (start: number, end: number): Promise<Uint8Array> => {
    calls.push([start, end]);
    return source.slice(start, Math.min(end, source.length));
  };
  return { calls, fetcher };
}

function expectBytes(actual: Uint8Array, source: Uint8Array, start: number, length: number): void {
  expect(Array.from(actual)).toEqual(Array.from(source.slice(start, start + length)));
}

describe("ByteRangeCache", () => {
  test("fetches a range once and serves overlapping reads from cache", async () => {
    const source = makeSource(100);
    const { calls, fetcher } = recordingFetcher(source);
    const cache = new ByteRangeCache(1024, fetcher);

    const first = await cache.read(10, 20);
    expectBytes(first, source, 10, 20);
    expect(calls).toEqual([[10, 30]]);

    const second = await cache.read(15, 10);
    expectBytes(second, source, 15, 10);
    expect(calls).toEqual([[10, 30]]);

    const third = await cache.read(25, 10);
    expectBytes(third, source, 25, 10);
    expect(calls).toEqual([[10, 30], [30, 35]]);
    expect(cache.bytesCached).toBe(25);
  });

  test("merges contiguous fetched ranges", async () => {
    const source = makeSource(100);
    const { fetcher } = recordingFetcher(source);
    const cache = new ByteRangeCache(1024, fetcher);

    await cache.read(0, 10);
    await cache.read(10, 10);
    expect(cache.bytesCached).toBe(20);
    expectBytes(await cache.read(0, 20), source, 0, 20);
  });

  test("evicts least recently used ranges when over budget", async () => {
    const source = makeSource(100);
    const { calls, fetcher } = recordingFetcher(source);
    const cache = new ByteRangeCache(20, fetcher);

    await cache.read(0, 10);
    await cache.read(40, 10);
    // Touch the first range so the second becomes the LRU entry.
    await cache.read(0, 10);
    await cache.read(70, 10);

    expect(cache.bytesCached).toBeLessThanOrEqual(20);
    expect(calls.length).toBe(3);

    await cache.read(0, 10);
    expect(calls.length).toBe(3);
    await cache.read(40, 10);
    expect(calls.length).toBe(4);
  });

  test("does not cache reads larger than the budget", async () => {
    const source = makeSource(100);
    const { calls, fetcher } = recordingFetcher(source);
    const cache = new ByteRangeCache(8, fetcher);

    const data = await cache.read(0, 20);
    expectBytes(data, source, 0, 20);
    expect(cache.bytesCached).toBe(0);
    await cache.read(0, 20);
    expect(calls.length).toBe(2);
  });

  test("returns short data at end of file", async () => {
    const source = makeSource(50);
    const { fetcher } = recordingFetcher(source);
    const cache = new ByteRangeCache(1024, fetcher);

    const data = await cache.read(40, 20);
    expect(data.length).toBe(10);
    expectBytes(data, source, 40, 10);
  });

  test("serializes concurrent reads", async () => {
    const source = makeSource(100);
    const { calls, fetcher } = recordingFetcher(source);
    const cache = new ByteRangeCache(1024, fetcher);

    const [a, b] = await Promise.all([cache.read(0, 10), cache.read(0, 10)]);
    expectBytes(a, source, 0, 10);
    expectBytes(b, source, 0, 10);
    expect(calls).toEqual([[0, 10]]);
  });
});
