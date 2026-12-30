import { describe, expect, test } from "bun:test";
import {
  PlaybackBuffer,
  type BufferSink,
  type PlaybackBufferOptions,
  type TimeRange,
} from "../src/playbackBuffer.ts";

class FakeSink implements BufferSink {
  ranges: TimeRange[] = [];
  removed: [number, number][] = [];

  buffered(): TimeRange[] {
    return this.ranges.map((range) => ({ ...range }));
  }

  async remove(start: number, end: number): Promise<void> {
    this.removed.push([start, end]);
    const next: TimeRange[] = [];
    for (const range of this.ranges) {
      if (range.end <= start || range.start >= end) {
        next.push(range);
        continue;
      }
      if (range.start < start) next.push({ start: range.start, end: start });
      if (range.end > end) next.push({ start: end, end: range.end });
    }
    this.ranges = next;
  }
}

const options: PlaybackBufferOptions = {
  highWaterSeconds: 30,
  keepBehindSeconds: 30,
  evictSlackSeconds: 5,
  maxBytes: 1000,
};

describe("PlaybackBuffer", () => {
  test("shouldProduce stops at the high water mark and resumes past it", () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);

    expect(buffer.shouldProduce()).toBe(true);
    sink.ranges = [{ start: 0, end: 30 }];
    expect(buffer.shouldProduce()).toBe(false);

    buffer.setPlayhead(1);
    expect(buffer.shouldProduce()).toBe(true);
  });

  test("shouldProduce stops when byte budget is reached", () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);

    buffer.noteSegment(0, 10, 1000);
    expect(buffer.shouldProduce()).toBe(false);
    expect(buffer.bytesBuffered).toBe(1000);
  });

  test("contains checks buffered ranges inclusively", () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);
    sink.ranges = [{ start: 5, end: 10 }];

    expect(buffer.contains(5)).toBe(true);
    expect(buffer.contains(7.5)).toBe(true);
    expect(buffer.contains(10)).toBe(true);
    expect(buffer.contains(4.9)).toBe(false);
    expect(buffer.contains(10.1)).toBe(false);
  });

  test("evict removes data behind the keep-behind window with slack", async () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);
    sink.ranges = [{ start: 0, end: 100 }];
    buffer.noteSegment(0, 100, 500);

    buffer.setPlayhead(34);
    await buffer.evict();
    expect(sink.removed).toEqual([]);

    buffer.setPlayhead(40);
    await buffer.evict();
    expect(sink.removed).toEqual([[0, 10]]);
    expect(sink.ranges).toEqual([{ start: 10, end: 100 }]);
    expect(buffer.bytesBuffered).toBeCloseTo(450, 5);
  });

  test("evict drops everything behind the playhead when over the byte budget", async () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);
    sink.ranges = [{ start: 0, end: 100 }];
    buffer.noteSegment(0, 100, 5000);
    buffer.setPlayhead(20);

    await buffer.evict();
    expect(sink.removed).toEqual([[0, 20]]);
    expect(buffer.bytesBuffered).toBeCloseTo(4000, 5);
  });

  test("evict handles multiple buffered ranges", async () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);
    sink.ranges = [
      { start: 0, end: 10 },
      { start: 20, end: 60 },
    ];
    buffer.noteSegment(0, 10, 100);
    buffer.noteSegment(20, 60, 400);
    buffer.setPlayhead(35);

    await buffer.evict();
    // cutoff = 5, first range is evicted up to 5 only.
    expect(sink.removed).toEqual([[0, 5]]);
    expect(sink.ranges).toEqual([
      { start: 5, end: 10 },
      { start: 20, end: 60 },
    ]);
  });

  test("forgetRange splits byte entries proportionally", () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);
    buffer.noteSegment(0, 10, 1000);

    buffer.forgetRange(2, 7);
    expect(buffer.bytesBuffered).toBeCloseTo(500, 5);

    buffer.forgetRange(0, 10);
    expect(buffer.bytesBuffered).toBe(0);
  });

  test("forgetAll returns buffered ranges and clears byte accounting", () => {
    const sink = new FakeSink();
    const buffer = new PlaybackBuffer(sink, options);
    sink.ranges = [{ start: 0, end: 12 }];
    buffer.noteSegment(0, 12, 300);

    expect(buffer.forgetAll()).toEqual([{ start: 0, end: 12 }]);
    expect(buffer.bytesBuffered).toBe(0);
  });
});
