export interface TimeRange {
  start: number;
  end: number;
}

export interface BufferSink {
  buffered(): TimeRange[];
  remove(start: number, end: number): Promise<void>;
}

export interface PlaybackBufferOptions {
  /** Stop producing when buffered data extends this far past the playhead. */
  highWaterSeconds: number;
  /** Keep at most this much already-played data behind the playhead. */
  keepBehindSeconds: number;
  /** Only evict old data once it is at least this far past the keep-behind cutoff. */
  evictSlackSeconds: number;
  /** Upper bound for the bytes of media segments tracked in the buffer. */
  maxBytes: number;
}

export const DEFAULT_PLAYBACK_BUFFER_OPTIONS: PlaybackBufferOptions = {
  highWaterSeconds: 30,
  keepBehindSeconds: 30,
  evictSlackSeconds: 5,
  maxBytes: 64 * 1024 * 1024,
};

interface ByteEntry {
  start: number;
  end: number;
  bytes: number;
}

/**
 * Buffering policy over a sink (MSE SourceBuffer). Tracks the playhead and an
 * approximate byte count of buffered media, decides when the producer should
 * pause, and evicts media behind the playhead.
 */
export class PlaybackBuffer {
  private playhead = 0;
  private entries: ByteEntry[] = [];

  constructor(
    private readonly sink: BufferSink,
    private readonly options: PlaybackBufferOptions = DEFAULT_PLAYBACK_BUFFER_OPTIONS,
  ) {}

  setPlayhead(time: number): void {
    if (Number.isFinite(time) && time >= 0) this.playhead = time;
  }

  get bytesBuffered(): number {
    return this.entries.reduce((sum, entry) => sum + entry.bytes, 0);
  }

  buffered(): TimeRange[] {
    return this.sink.buffered();
  }

  contains(time: number): boolean {
    return this.sink.buffered().some((range) => time >= range.start && time <= range.end);
  }

  noteSegment(start: number, end: number, bytes: number): void {
    if (!(end > start) || !(bytes > 0)) return;
    this.entries.push({ start, end, bytes });
  }

  shouldProduce(): boolean {
    if (this.bytesBuffered >= this.options.maxBytes) return false;
    const buffered = this.sink.buffered();
    if (buffered.length === 0) return true;
    const end = buffered[buffered.length - 1].end;
    return end - this.playhead < this.options.highWaterSeconds;
  }

  async evict(): Promise<void> {
    const buffered = this.sink.buffered();
    if (buffered.length === 0) return;
    const overBudget = this.bytesBuffered > this.options.maxBytes;
    const keepBehind = overBudget ? 0 : this.options.keepBehindSeconds;
    const slack = overBudget ? 0 : this.options.evictSlackSeconds;
    const cutoff = this.playhead - keepBehind;
    if (cutoff <= 0) return;
    if (cutoff - buffered[0].start < slack) return;

    for (const range of buffered) {
      if (range.start >= cutoff) break;
      const end = Math.min(range.end, cutoff);
      if (end <= range.start) continue;
      await this.sink.remove(range.start, end);
      this.forgetRange(range.start, end);
    }
  }

  forgetRange(start: number, end: number): void {
    if (!(end > start)) return;
    const next: ByteEntry[] = [];
    for (const entry of this.entries) {
      if (entry.end <= start || entry.start >= end) {
        next.push(entry);
        continue;
      }
      const span = entry.end - entry.start;
      if (entry.start < start) {
        const leftEnd = Math.min(entry.end, start);
        next.push({
          start: entry.start,
          end: leftEnd,
          bytes: entry.bytes * ((leftEnd - entry.start) / span),
        });
      }
      if (entry.end > end) {
        const rightStart = Math.max(entry.start, end);
        next.push({
          start: rightStart,
          end: entry.end,
          bytes: entry.bytes * ((entry.end - rightStart) / span),
        });
      }
    }
    this.entries = next;
  }

  forgetAll(): TimeRange[] {
    const ranges = this.sink.buffered();
    this.entries = [];
    return ranges;
  }
}
