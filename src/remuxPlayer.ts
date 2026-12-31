import type { AudioTrackOption, AudioTracksInfo } from "./audioTracks.ts";
import { ByteRangeCache } from "./byteCache.ts";
import { log } from "./logger.ts";
import {
  createPacketTimestampState,
  normalizePacketTimestamps,
  readPacketTimestamp,
  type PacketTimestampState,
} from "./packetTiming.ts";
import { PlaybackBuffer, type TimeRange } from "./playbackBuffer.ts";
import {
  selectDefaultSubtitleTrack,
  type SubtitleTrackOption,
  type SubtitleTracksInfo,
  videoJsTextTrackId,
} from "./subtitleTracks.ts";

const LIBAV_VERSION = "6.11.9.0.2";
const BYTE_CACHE_BYTES = 16 * 1024 * 1024;
const BUFFER_OPTIONS = {
  highWaterSeconds: 30,
  keepBehindSeconds: 30,
  evictSlackSeconds: 5,
  maxBytes: 64 * 1024 * 1024,
};

type LibAVInstance = Record<string, any>;
type Bytes = Uint8Array<ArrayBuffer>;

let libavModulePromise: Promise<any> | null = null;

function assetsPrefix(): string {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="dufs-assets-prefix"]');
  return meta ? meta.content : "";
}

async function loadLibAV(): Promise<LibAVInstance> {
  if (!libavModulePromise) {
    const moduleUrl = `${assetsPrefix()}libav/${LIBAV_VERSION}/libav-webcodecs.mjs`;
    log.info("libav", "loading module", { moduleUrl, version: LIBAV_VERSION });
    const started = Date.now();
    // Keep the URL opaque to the bundler: libav.js loads its worker and wasm
    // relative to this module's URL, so those files must stay separate assets.
    const importer = new Function("url", "return import(url)") as (url: string) => Promise<{ default: any }>;
    libavModulePromise = importer(moduleUrl)
      .then((mod) => {
        log.debug("libav", "module imported", { ms: Date.now() - started });
        return mod.default.LibAV();
      })
      .then((libav) => {
        log.info("libav", "initialized", { ms: Date.now() - started });
        return libav;
      })
      .catch((err) => {
        log.error("libav", "failed to load module", {
          moduleUrl,
          ms: Date.now() - started,
          error: err,
        });
        throw err;
      });
  } else {
    log.debug("libav", "reusing loaded module");
  }
  return libavModulePromise;
}

function concatBytes(chunks: Bytes[]): Bytes {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function readU32(bytes: Bytes, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readU64(bytes: Bytes, offset: number): number {
  const high = readU32(bytes, offset);
  const low = readU32(bytes, offset + 4);
  return high * 0x100000000 + low;
}

interface BoxInfo {
  type: string;
  start: number;
  end: number;
  headerSize: number;
}

function* boxesIn(bytes: Bytes, from: number, to: number): Generator<BoxInfo> {
  let offset = from;
  while (offset + 8 <= to) {
    let size = readU32(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > to) return;
      size = readU64(bytes, offset + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < headerSize || offset + size > to) return;
    yield { type, start: offset, end: offset + size, headerSize };
    offset += size;
  }
}

function parseMoovTimescales(moov: Bytes): Map<number, number> {
  const timescales = new Map<number, number>();
  for (const trak of boxesIn(moov, 8, moov.length)) {
    if (trak.type !== "trak") continue;
    let trackId = 0;
    let timescale = 0;
    for (const child of boxesIn(moov, trak.start + trak.headerSize, trak.end)) {
      if (child.type === "tkhd") {
        const body = moov.subarray(child.start + child.headerSize, child.end);
        const offset = body[0] === 1 ? 20 : 12;
        if (body.length >= offset + 4) trackId = readU32(body, offset);
      } else if (child.type === "mdia") {
        for (const mdiaChild of boxesIn(moov, child.start + child.headerSize, child.end)) {
          if (mdiaChild.type !== "mdhd") continue;
          const body = moov.subarray(mdiaChild.start + mdiaChild.headerSize, mdiaChild.end);
          const offset = body[0] === 1 ? 20 : 12;
          if (body.length >= offset + 4) timescale = readU32(body, offset);
        }
      }
    }
    if (trackId > 0 && timescale > 0) timescales.set(trackId, timescale);
  }
  return timescales;
}

interface FragmentTiming {
  start: number;
  end: number;
}

function parseMoofTiming(moof: Bytes, timescales: Map<number, number>): FragmentTiming | null {
  let start = Infinity;
  let end = -Infinity;
  let found = false;
  for (const traf of boxesIn(moof, 8, moof.length)) {
    if (traf.type !== "traf") continue;
    let trackId = 0;
    let defaultDuration = 0;
    let baseTime = 0;
    let hasBaseTime = false;
    let durationTicks = 0;
    let hasDuration = false;
    for (const child of boxesIn(moof, traf.start + traf.headerSize, traf.end)) {
      const body = moof.subarray(child.start + child.headerSize, child.end);
      if (child.type === "tfhd") {
        if (body.length < 8) continue;
        const flags = (body[1] << 16) | (body[2] << 8) | body[3];
        trackId = readU32(body, 4);
        let offset = 8;
        if (flags & 0x000001) offset += 8;
        if (flags & 0x000002) offset += 4;
        if (flags & 0x000008) {
          if (body.length >= offset + 4) defaultDuration = readU32(body, offset);
          offset += 4;
        }
      } else if (child.type === "tfdt") {
        if (body.length < 8) continue;
        baseTime = body[0] === 1 ? (body.length >= 12 ? readU64(body, 4) : 0) : readU32(body, 4);
        hasBaseTime = true;
      } else if (child.type === "trun") {
        if (body.length < 8) continue;
        const flags = (body[1] << 16) | (body[2] << 8) | body[3];
        const sampleCount = readU32(body, 4);
        let offset = 8;
        if (flags & 0x000001) offset += 4;
        if (flags & 0x000004) offset += 4;
        const hasSampleDuration = (flags & 0x000100) !== 0;
        const hasSampleSize = (flags & 0x000200) !== 0;
        const hasSampleFlags = (flags & 0x000400) !== 0;
        const hasSampleCto = (flags & 0x000800) !== 0;
        if (hasSampleDuration) {
          let sum = 0;
          for (let i = 0; i < sampleCount; i++) {
            if (offset + 4 > body.length) break;
            sum += readU32(body, offset);
            offset += 4;
            if (hasSampleSize) offset += 4;
            if (hasSampleFlags) offset += 4;
            if (hasSampleCto) offset += 4;
          }
          durationTicks += sum;
          hasDuration = true;
        } else if (defaultDuration > 0) {
          durationTicks += defaultDuration * sampleCount;
          hasDuration = true;
        }
      }
    }
    if (!trackId || !hasBaseTime) continue;
    const timescale = timescales.get(trackId);
    if (!timescale) continue;
    const trackStart = baseTime / timescale;
    const trackEnd = trackStart + (hasDuration ? durationTicks / timescale : 0);
    start = Math.min(start, trackStart);
    end = Math.max(end, trackEnd);
    found = true;
  }
  if (!found || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end };
}

export interface MediaSegment {
  kind: "init" | "media";
  data: Bytes;
  /** Presentation start in seconds; null when the fragment timing could not be parsed. */
  start: number | null;
  /** Presentation end in seconds; null when the fragment timing could not be parsed. */
  end: number | null;
}

export class Fmp4Segmenter {
  private chunks: Bytes[] = [];
  private bufferedLength = 0;
  private initParts: Bytes[] = [];
  private initSent = false;
  private fragmentParts: Bytes[] = [];
  private timescales = new Map<number, number>();

  constructor(private readonly onSegment: (segment: MediaSegment) => void) {}

  push(chunk: Bytes): void {
    if (!chunk.length) return;
    this.chunks.push(chunk);
    this.bufferedLength += chunk.length;
    this.drainBoxes();
  }

  private drainBoxes(): void {
    for (;;) {
      const header = this.peekHeader();
      if (!header) return;
      if (header.size < header.headerSize) {
        log.error("segmenter", "invalid MP4 box size", {
          type: header.type,
          size: header.size,
          headerSize: header.headerSize,
        });
        throw new Error(`Invalid MP4 box size (${header.type}: ${header.size})`);
      }
      if (this.bufferedLength < header.size) return;
      const box = this.takeBytes(header.size);
      this.handleBox(header.type, box);
    }
  }

  private peekHeader(): { size: number; type: string; headerSize: number } | null {
    if (this.bufferedLength < 8) return null;
    const head = this.peekBytes(Math.min(16, this.bufferedLength));
    let size = readU32(head, 0);
    const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
    let headerSize = 8;
    if (size === 1) {
      if (this.bufferedLength < 16) return null;
      size = readU64(head, 8);
      headerSize = 16;
    } else if (size === 0) {
      size = this.bufferedLength;
    }
    return { size, type, headerSize };
  }

  private peekBytes(count: number): Bytes {
    const out = new Uint8Array(count);
    let offset = 0;
    for (const chunk of this.chunks) {
      const take = Math.min(chunk.length, out.length - offset);
      out.set(chunk.subarray(0, take), offset);
      offset += take;
      if (offset >= out.length) break;
    }
    return out;
  }

  private takeBytes(count: number): Bytes {
    const out = new Uint8Array(count);
    let offset = 0;
    while (offset < count) {
      const chunk = this.chunks[0];
      const take = Math.min(chunk.length, count - offset);
      out.set(chunk.subarray(0, take), offset);
      offset += take;
      if (take === chunk.length) {
        this.chunks.shift();
      } else {
        this.chunks[0] = chunk.subarray(take);
      }
    }
    this.bufferedLength -= count;
    return out;
  }

  private handleBox(type: string, box: Bytes): void {
    if (!this.initSent) {
      if (type === "ftyp" || type === "moov") {
        this.initParts.push(box);
        if (type === "moov") {
          this.timescales = parseMoovTimescales(box);
          this.initSent = true;
          const init = concatBytes(this.initParts);
          this.initParts = [];
          log.debug("segmenter", "init segment", {
            bytes: init.length,
            timescales: Array.from(this.timescales.entries()),
          });
          this.onSegment({ kind: "init", data: init, start: null, end: null });
        }
      }
      return;
    }

    if (type === "moof") {
      this.fragmentParts = [box];
      return;
    }
    if (type === "mdat" && this.fragmentParts.length) {
      this.fragmentParts.push(box);
      const timing = parseMoofTiming(this.fragmentParts[0], this.timescales);
      const data = concatBytes(this.fragmentParts);
      this.fragmentParts = [];
      log.debug("segmenter", "media segment", {
        bytes: data.length,
        start: timing ? timing.start : null,
        end: timing ? timing.end : null,
        parsed: timing !== null,
      });
      this.onSegment({
        kind: "media",
        data,
        start: timing ? timing.start : null,
        end: timing ? timing.end : null,
      });
    }
  }
}

type MseOperation =
  | { kind: "append"; data: Bytes }
  | { kind: "remove"; start: number; end: number }
  | { kind: "offset"; offset: number };

class MseAppender {
  private queue: MseOperation[] = [];
  private appending = false;
  private failed: Error | null = null;
  private waiters: (() => void)[] = [];

  constructor(private readonly mediaSource: MediaSource, private readonly sourceBuffer: SourceBuffer) {
    sourceBuffer.addEventListener("updateend", () => {
      this.appending = false;
      log.debug("mse", "updateend", { queue: this.queue.length, buffered: this.buffered() });
      this.pump();
    });
    sourceBuffer.addEventListener("error", () => {
      log.error("mse", "SourceBuffer error event");
      this.fail(new Error("MSE SourceBuffer error"));
    });
  }

  changeType(mimeType: string): void {
    if (this.failed) throw this.failed;
    if (this.appending || this.queue.length > 0) {
      throw new Error("Cannot change SourceBuffer type while an operation is pending");
    }
    const changeType = (this.sourceBuffer as SourceBuffer & { changeType?: (type: string) => void }).changeType;
    if (typeof changeType !== "function") {
      throw new Error("SourceBuffer.changeType is not supported");
    }
    log.info("mse", "change SourceBuffer type", {
      to: mimeType,
      buffered: this.buffered(),
      readyState: this.mediaSource.readyState,
    });
    try {
      changeType.call(this.sourceBuffer, mimeType);
    } catch (err) {
      log.error("mse", "change SourceBuffer type failed", { mimeType, error: err });
      this.fail(err instanceof Error ? err : new Error(String(err)));
      throw this.failed;
    }
    log.info("mse", "SourceBuffer type changed", { mimeType, readyState: this.mediaSource.readyState });
  }

  enqueue(data: Bytes): void {
    if (this.failed) throw this.failed;
    if (!data.length) return;
    this.queue.push({ kind: "append", data });
    log.debug("mse", "queue append", {
      bytes: data.length,
      queue: this.queue.length,
      updating: this.appending,
      buffered: this.buffered(),
    });
    this.pump();
  }

  enqueueRemove(start: number, end: number): void {
    if (this.failed) throw this.failed;
    if (!(end > start)) return;
    this.queue.push({ kind: "remove", start, end });
    log.debug("mse", "queue remove", { start, end, queue: this.queue.length });
    this.pump();
  }

  setTimestampOffset(offset: number): void {
    if (this.failed) throw this.failed;
    if (!Number.isFinite(offset)) return;
    this.queue.push({ kind: "offset", offset });
    log.debug("mse", "queue timestampOffset", { offset, queue: this.queue.length });
    this.pump();
  }

  async remove(start: number, end: number): Promise<void> {
    this.enqueueRemove(start, end);
    await this.drain();
  }

  buffered(): TimeRange[] {
    const ranges: TimeRange[] = [];
    const buffered = this.sourceBuffer.buffered;
    for (let i = 0; i < buffered.length; i++) {
      ranges.push({ start: buffered.start(i), end: buffered.end(i) });
    }
    return ranges;
  }

  private pump(): void {
    if (this.failed) return;
    while (!this.appending && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.kind === "offset") {
        try {
          log.debug("mse", "set timestampOffset", { offset: next.offset });
          this.sourceBuffer.timestampOffset = next.offset;
        } catch (err) {
          log.error("mse", "failed to set timestampOffset", { offset: next.offset, error: err });
          this.fail(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        continue;
      }
      this.appending = true;
      try {
        if (next.kind === "append") {
          log.debug("mse", "appendBuffer", {
            bytes: next.data.length,
            timestampOffset: this.sourceBuffer.timestampOffset,
          });
          this.sourceBuffer.appendBuffer(next.data);
        } else {
          log.debug("mse", "remove", { start: next.start, end: next.end });
          this.sourceBuffer.remove(next.start, next.end);
        }
      } catch (err) {
        log.error("mse", "source buffer operation failed", { operation: next.kind, error: err });
        this.fail(err instanceof Error ? err : new Error(String(err)));
      }
      return;
    }
    if (!this.appending && this.queue.length === 0) {
      const waiters = this.waiters;
      this.waiters = [];
      waiters.forEach((resolve) => resolve());
    }
  }

  private fail(err: Error): void {
    log.error("mse", "appender failed", { error: err, queue: this.queue.length });
    this.failed = err;
    this.queue = [];
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((resolve) => resolve());
  }

  async drain(): Promise<void> {
    if (this.failed) throw this.failed;
    if (!this.appending && this.queue.length === 0) return;
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    if (this.failed) throw this.failed;
  }

  async finish(): Promise<void> {
    await this.drain();
    if (this.mediaSource.readyState === "open") {
      log.info("mse", "endOfStream", { buffered: this.buffered() });
      this.mediaSource.endOfStream();
    } else {
      log.debug("mse", "skip endOfStream", { readyState: this.mediaSource.readyState });
    }
  }
}

async function extradataOf(libav: LibAVInstance, codecpar: number): Promise<Bytes | null> {
  const size = await libav.AVCodecParameters_extradata_size(codecpar);
  const ptr = await libav.AVCodecParameters_extradata(codecpar);
  if (!ptr || !size) return null;
  return (await libav.copyout_u8(ptr, size)) as Bytes;
}

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

export function avcCodecString(extra: Bytes | null): string {
  if (extra && extra.length >= 4 && extra[0] === 1) {
    return `avc1.${hexByte(extra[1])}${hexByte(extra[2])}${hexByte(extra[3])}`;
  }
  return "avc1.42E01E";
}

export function aacCodecString(extra: Bytes | null): string {
  let objectType = 2;
  if (extra && extra.length > 0) {
    objectType = extra[0] >> 3;
    if (objectType === 31 && extra.length > 1) {
      objectType = 32 + (((extra[0] & 0x07) << 3) | (extra[1] >> 5));
    }
  }
  return `mp4a.40.${objectType || 2}`;
}

export function audioCodecString(codecName: string, extra: Bytes | null): string | null {
  if (codecName === "aac") return aacCodecString(extra);
  if (codecName === "opus") return "opus";
  if (codecName === "flac") return "flac";
  if (codecName === "mp3") return "mp4a.40.34";
  if (codecName === "alac") return "alac";
  return null;
}

async function mseCodecString(libav: LibAVInstance, stream: any): Promise<string | null> {
  const name = await libav.avcodec_get_name(stream.codec_id);
  const extra = await extradataOf(libav, stream.codecpar);

  if (stream.codec_type === libav.AVMEDIA_TYPE_VIDEO) {
    if (name === "h264") return avcCodecString(extra);
    if (name === "hevc") return "hvc1.1.6.L93.B0";
    return null;
  }

  if (stream.codec_type === libav.AVMEDIA_TYPE_AUDIO) {
    return audioCodecString(name, extra);
  }

  return null;
}

function streamTypeName(libav: LibAVInstance, type: number): string {
  if (type === libav.AVMEDIA_TYPE_VIDEO) return "video";
  if (type === libav.AVMEDIA_TYPE_AUDIO) return "audio";
  if (type === libav.AVMEDIA_TYPE_SUBTITLE) return "subtitle";
  return `type:${type}`;
}

export interface MediaErrorDetails {
  code: number;
  message: string;
  networkState: number;
  readyState: number;
}

export function mediaErrorInfo(media: HTMLMediaElement): MediaErrorDetails | null {
  const error = media.error;
  if (!error) return null;
  return {
    code: error.code,
    message: error.message,
    networkState: media.networkState,
    readyState: media.readyState,
  };
}

export function decodeSubtitleText(codecName: string, data: Bytes): string {
  let text = new TextDecoder().decode(data).replace(/\r\n?/g, "\n");
  if (codecName === "ass" || codecName === "ssa") {
    // ASS/SSA packets are "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text".
    let from = 0;
    let found = true;
    for (let i = 0; i < 8; i++) {
      const comma = text.indexOf(",", from);
      if (comma === -1) {
        found = false;
        break;
      }
      from = comma + 1;
    }
    if (found) text = text.slice(from);
    text = text
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\[Nn]/g, "\n")
      .replace(/\\h/g, " ")
      .replace(/\\/g, "");
  }
  return text.trim();
}

interface SelectedStream {
  stream: any;
  codec: string;
  type: "video" | "audio";
}

function selectedMimeType(selected: SelectedStream[]): string {
  return `${selected.some((entry) => entry.type === "video") ? "video" : "audio"}/mp4; codecs="${selected.map((entry) => entry.codec).join(",")}"`;
}

function batchTiming(packets: any[], selected: SelectedStream[]): TimeRange | null {
  let start = Infinity;
  let end = -Infinity;
  for (const packet of packets) {
    const entry = selected[packet.stream_index];
    if (!entry) continue;
    const timeBase = entry.stream.time_base_num / entry.stream.time_base_den;
    const pts = readPacketTimestamp(packet.pts, packet.ptoshi) ?? readPacketTimestamp(packet.dts, packet.dtshi);
    if (pts === null) continue;
    const begin = Math.max(0, pts * timeBase);
    const duration = (readPacketTimestamp(packet.duration, packet.durationhi) ?? 0) * timeBase;
    start = Math.min(start, begin);
    end = Math.max(end, begin + Math.max(duration, 0));
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end };
}

export interface RemuxCallbacks {
  onStatus?: (text: string | null) => void;
  onAudioTracks?: (info: AudioTracksInfo) => void;
  onSubtitleTracks?: (info: SubtitleTracksInfo) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startMatroskaPlayback(
  media: HTMLMediaElement,
  url: string,
  callbacks: RemuxCallbacks = {},
): Promise<void> {
  const setStatus = (text: string | null) => callbacks.onStatus?.(text);

  log.info("remux", "start playback", {
    url,
    mediaTag: media.tagName,
    preload: media.preload,
    byteCacheBytes: BYTE_CACHE_BYTES,
    bufferOptions: BUFFER_OPTIONS,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
  });

  setStatus("Preparing Matroska remux…");
  log.debug("remux", "requesting HEAD", { url });
  const headStarted = Date.now();
  const head = await fetch(url, { method: "HEAD" });
  log.debug("remux", "HEAD response", {
    status: head.status,
    ok: head.ok,
    ms: Date.now() - headStarted,
    contentLength: head.headers.get("content-length"),
    acceptRanges: head.headers.get("accept-ranges"),
    contentType: head.headers.get("content-type"),
  });
  if (!head.ok) {
    log.error("remux", "HEAD request failed", { url, status: head.status });
    throw new Error(`HEAD failed: ${head.status}`);
  }
  const size = Number(head.headers.get("content-length"));
  if (!Number.isFinite(size) || size <= 0) {
    log.error("remux", "missing or invalid content-length", {
      url,
      contentLength: head.headers.get("content-length"),
    });
    throw new Error("Missing content-length for range playback");
  }
  log.info("remux", "remote file size", { url, size });

  const libav = await loadLibAV();
  let fmtCtx = 0;
  let oc = 0;
  let pb = 0;
  let pkt = 0;
  const subtitleTracks: { stream: any; track: TextTrack; codecName: string; menuId: string }[] = [];
  const subtitleOptions: SubtitleTrackOption[] = [];
  let selectedSubtitleId: string | null = null;
  const seenCues = new Set<string>();

  const byteCache = new ByteRangeCache(BYTE_CACHE_BYTES, async (start, end) => {
    const range = `bytes=${start}-${end - 1}`;
    const started = Date.now();
    log.debug("net", "range request", { url, range });
    const res = await fetch(url, { headers: { Range: range } });
    if (!res.ok) {
      log.error("net", "range request failed", {
        range,
        status: res.status,
        statusText: res.statusText,
        ms: Date.now() - started,
      });
      throw new Error(`Range request failed: ${res.status}`);
    }
    const data = new Uint8Array(await res.arrayBuffer());
    log.debug("net", "range response", {
      range,
      status: res.status,
      bytes: data.length,
      ms: Date.now() - started,
      contentRange: res.headers.get("content-range"),
    });
    return data;
  });

  try {
    media.setAttribute("preload", "metadata");
    log.debug("remux", "creating MediaSource", { url });
    const mediaSource = new MediaSource();
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        mediaSource.removeEventListener("sourceopen", onOpen);
        log.debug("remux", "MediaSource sourceopen", { readyState: mediaSource.readyState });
        resolve();
      };
      mediaSource.addEventListener("sourceopen", onOpen, { once: true });
      mediaSource.addEventListener(
        "error",
        () => {
          log.error("remux", "MediaSource error", { readyState: mediaSource.readyState });
          reject(new Error("MediaSource error"));
        },
        { once: true },
      );
      media.src = URL.createObjectURL(mediaSource);
      log.debug("remux", "media.src set to MediaSource URL", { src: media.src });
    });

    await libav.mkblockreaderdev("input.mkv", size);
    log.debug("remux", "block reader device created", { name: "input.mkv", size });
    libav.onblockread = async (name: string, position: number, length: number) => {
      const available = Math.max(0, size - position);
      const want = Math.min(Math.max(length, 1), available);
      if (want <= 0) {
        log.debug("blockreader", "read at EOF", { name, position, length });
        await libav.ff_block_reader_dev_send(name, position, new Uint8Array(0));
        return;
      }
      const started = Date.now();
      const buf = await byteCache.read(position, want);
      log.debug("blockreader", "served read", {
        name,
        position,
        requested: length,
        want,
        served: buf.length,
        ms: Date.now() - started,
        cacheBytes: byteCache.bytesCached,
      });
      await libav.ff_block_reader_dev_send(name, position, buf);
    };

    log.debug("remux", "opening demuxer", { name: "input.mkv", size });
    const demuxStarted = Date.now();
    const [demuxer, streams] = await libav.ff_init_demuxer_file("input.mkv");
    fmtCtx = demuxer;
    const streamSummaries = await Promise.all(
      streams.map(async (stream: any) => ({
        index: stream.index,
        type: streamTypeName(libav, stream.codec_type),
        codecId: stream.codec_id,
        codec: await libav.avcodec_get_name(stream.codec_id),
        timeBase: `${stream.time_base_num}/${stream.time_base_den}`,
        language: stream.metadata?.language ?? "",
        title: stream.metadata?.title ?? "",
      })),
    );
    log.info("demux", "demuxer opened", { ms: Date.now() - demuxStarted, streams: streamSummaries });

    const videoStream = streams.find((stream: any) => stream.codec_type === libav.AVMEDIA_TYPE_VIDEO) ?? null;
    const audioStreams = streams.filter((stream: any) => stream.codec_type === libav.AVMEDIA_TYPE_AUDIO);
    const subtitleStreams = streams.filter((stream: any) => stream.codec_type === libav.AVMEDIA_TYPE_SUBTITLE);
    log.debug("demux", "stream candidates", {
      videoIndex: videoStream?.index ?? null,
      audioIndexes: audioStreams.map((stream: any) => stream.index),
      subtitleIndexes: subtitleStreams.map((stream: any) => stream.index),
    });

    if (!videoStream && audioStreams.length === 0) {
      log.error("demux", "no playable video or audio stream", { streams: streamSummaries });
      throw new Error("No playable video or audio stream found");
    }

    const videoCodec = videoStream ? await mseCodecString(libav, videoStream) : null;
    if (videoStream && !videoCodec) {
      const name = await libav.avcodec_get_name(videoStream.codec_id);
      log.error("remux", "unsupported video codec", { index: videoStream.index, codec: name });
      throw new Error(`Video codec not supported for remux: ${name}`);
    }
    if (videoStream) {
      log.info("remux", "video codec selected", {
        index: videoStream.index,
        codec: await libav.avcodec_get_name(videoStream.codec_id),
        mseCodec: videoCodec,
      });
    }

    const audioMimeType = (mseCodec: string): string =>
      videoCodec ? `video/mp4; codecs="${videoCodec},${mseCodec}"` : `audio/mp4; codecs="${mseCodec}"`;

    const supportsChangeType =
      typeof SourceBuffer !== "undefined" &&
      typeof (SourceBuffer.prototype as SourceBuffer & { changeType?: unknown }).changeType === "function";
    log.info("remux", "SourceBuffer.changeType availability", { supported: supportsChangeType });

    const audioInfo = await Promise.all(
      audioStreams.map(async (stream: any, i: number) => {
        const codecName = String(await libav.avcodec_get_name(stream.codec_id)).toLowerCase();
        const mseCodec = await mseCodecString(libav, stream);
        const language = stream.metadata?.language || "";
        const title = stream.metadata?.title || "";
        let mimeSupported = false;
        let reason = "";
        if (!mseCodec) {
          reason = "codec has no MSE codec string";
        } else {
          const mimeType = audioMimeType(mseCodec);
          mimeSupported = MediaSource.isTypeSupported(mimeType);
          if (!mimeSupported) reason = `MSE does not support ${mimeType}`;
        }
        return {
          stream,
          id: String(stream.index),
          codecName,
          mseCodec,
          language,
          labelBase: title || language || `Audio ${i + 1}`,
          mimeSupported,
          reason,
        };
      }),
    );
    const firstSupportedMseCodec = audioInfo.find((info) => info.mimeSupported)?.mseCodec ?? null;
    const audioCandidates = audioInfo.map((info) => {
      let supported = info.mimeSupported;
      let reason = info.reason;
      if (supported && !supportsChangeType && firstSupportedMseCodec && info.mseCodec !== firstSupportedMseCodec) {
        supported = false;
        reason = "SourceBuffer.changeType is unavailable";
      }
      const label = supported
        ? `${info.labelBase} (${info.codecName.toUpperCase()})`
        : `${info.labelBase} (${info.codecName.toUpperCase()}, unsupported)`;
      log.info("remux", "audio track candidate", {
        index: info.stream.index,
        codec: info.codecName,
        mseCodec: info.mseCodec,
        supported,
        reason: reason || undefined,
        label,
      });
      if (!supported) {
        log.warn("remux", "unsupported audio track will be disabled", {
          index: info.stream.index,
          codec: info.codecName,
          reason: reason || undefined,
        });
      }
      return { ...info, supported, reason, label };
    });
    const audioById = new Map(audioCandidates.map((candidate) => [candidate.id, candidate]));
    let currentAudioId = audioCandidates.find((candidate) => candidate.supported)?.id ?? "";

    let selected: SelectedStream[] = [];
    let outIndexByInput = new Map<number, number>();
    let seekStream: any = videoStream;

    const rebuildSelection = (audioId: string): void => {
      selected = [];
      if (videoStream && videoCodec) selected.push({ stream: videoStream, codec: videoCodec, type: "video" });
      const audio = audioById.get(audioId);
      if (audio && audio.supported && audio.mseCodec) {
        selected.push({ stream: audio.stream, codec: audio.mseCodec, type: "audio" });
      }
      outIndexByInput = new Map(selected.map((entry, i) => [entry.stream.index, i]));
      seekStream = videoStream ?? audio?.stream ?? null;
    };
    rebuildSelection(currentAudioId);

    if (selected.length === 0) {
      log.error("remux", "no MSE-compatible stream found");
      throw new Error("No MSE-compatible stream found");
    }
    log.info("remux", "streams selected", {
      selected: selected.map((entry) => ({
        index: entry.stream.index,
        type: entry.type,
        codec: entry.codec,
      })),
      audioTracks: audioCandidates.map((candidate) => ({
        index: candidate.stream.index,
        codec: candidate.codecName,
        mseCodec: candidate.mseCodec,
        supported: candidate.supported,
      })),
      currentAudioId,
    });

    const mimeType = selectedMimeType(selected);
    const mseSupported = MediaSource.isTypeSupported(mimeType);
    log.info("remux", "MSE mime type", { mimeType, supported: mseSupported });
    if (!mseSupported) {
      throw new Error(`Browser MSE does not support ${mimeType}`);
    }

    const sourceBuffer = mediaSource.addSourceBuffer(mimeType);
    log.info("mse", "SourceBuffer created", { mimeType, mode: sourceBuffer.mode });
    const audioOptions: AudioTrackOption[] = audioCandidates.map((candidate) => ({
      id: candidate.id,
      label: candidate.label,
      language: candidate.language,
      codec: candidate.codecName,
      supported: candidate.supported,
    }));
    const appender = new MseAppender(mediaSource, sourceBuffer);
    let currentMimeType = mimeType;
    const playbackBuffer = new PlaybackBuffer(appender, BUFFER_OPTIONS);

    // Create one TextTrack per subtitle stream before playback so Video.js can
    // expose every track (including unsupported placeholders) in its menu.
    const textSubtitleCodecs = new Set(["ass", "ssa", "subrip", "srt", "webvtt", "text"]);
    const createdSubtitleTracks: { track: TextTrack; menuId: string }[] = [];
    for (let i = 0; i < subtitleStreams.length; i++) {
      const stream = subtitleStreams[i];
      const codecName = String(await libav.avcodec_get_name(stream.codec_id)).toLowerCase();
      const supported = textSubtitleCodecs.has(codecName);
      const reason = supported ? "" : `subtitle codec ${codecName} is not text-extractable`;
      const lang = stream.metadata?.language || "";
      const labelBase = stream.metadata?.title || lang || `Subtitles ${i + 1}`;
      const label = supported ? labelBase : `${labelBase} (${codecName.toUpperCase()}, unsupported)`;
      const track = media.addTextTrack("subtitles", label, lang);
      track.mode = "disabled";
      const menuId = videoJsTextTrackId(i, lang, label);
      subtitleOptions.push({
        id: menuId,
        streamIndex: stream.index,
        label,
        language: lang,
        codec: codecName,
        supported,
        reason,
      });
      createdSubtitleTracks.push({ track, menuId });
      if (supported) subtitleTracks.push({ stream, track, codecName, menuId });
      log.info("subtitle", "text track added", {
        index: stream.index,
        menuId,
        label,
        lang,
        codec: codecName,
        supported,
        reason: reason || undefined,
      });
      if (!supported) {
        log.warn("subtitle", "unsupported subtitle stream will be disabled", {
          index: stream.index,
          codec: codecName,
        });
      }
    }
    const preferredLanguages =
      typeof navigator !== "undefined"
        ? (navigator.languages?.length ? navigator.languages : [navigator.language])
        : [];
    selectedSubtitleId = selectDefaultSubtitleTrack(subtitleOptions, preferredLanguages);
    for (const entry of createdSubtitleTracks) {
      entry.track.mode = entry.menuId === selectedSubtitleId ? "showing" : "disabled";
    }
    log.info("subtitle", "default subtitle selected", {
      preferredLanguages,
      selectedId: selectedSubtitleId,
      selectedLabel: subtitleOptions.find((option) => option.id === selectedSubtitleId)?.label ?? "Off",
      options: subtitleOptions.map((option) => ({
        id: option.id,
        label: option.label,
        language: option.language,
        codec: option.codec,
        supported: option.supported,
      })),
    });

    const movflags = "+empty_moov+default_base_moof+frag_keyframe+separate_moof";

    let segmenter: Fmp4Segmenter | null = null;
    let muxerFilename = "";
    let muxerGeneration = 0;
    let eof = false;
    let seekTarget: number | null = null;
    let seekRestarted = false;
    let lastSegmentEnd = 0;
    let pendingTiming: TimeRange | null = null;
    let producedAny = false;
    let timelineOffset = 0;
    let restartNeedsOffset = true;
    let pendingAudioSwitch: string | null = null;
    const packetTimestampStates = new Map<number, PacketTimestampState>();

    const onSegment = (segment: MediaSegment) => {
      setStatus(null);
      if (segment.kind !== "media") {
        log.debug("muxer", "init segment received", { bytes: segment.data.length });
        appender.enqueue(segment.data);
        return;
      }
      if (restartNeedsOffset) {
        restartNeedsOffset = false;
        timelineOffset = pendingTiming ? pendingTiming.start : (seekTarget ?? 0);
        log.info("muxer", "set timestampOffset for restarted muxer", {
          offset: timelineOffset,
          pendingTiming,
          seekTarget,
        });
        appender.setTimestampOffset(timelineOffset);
      }
      let start: number;
      let end: number;
      let timingSource: "moof" | "pending" | "fallback";
      if (segment.start === null || segment.end === null) {
        if (pendingTiming) {
          start = pendingTiming.start;
          end = pendingTiming.end;
          timingSource = "pending";
        } else {
          start = lastSegmentEnd;
          end = lastSegmentEnd + 0.001;
          timingSource = "fallback";
        }
      } else {
        start = segment.start + timelineOffset;
        end = segment.end + timelineOffset;
        timingSource = "moof";
      }
      log.debug("muxer", "media segment", {
        bytes: segment.data.length,
        timingSource,
        parsedStart: segment.start,
        parsedEnd: segment.end,
        start,
        end,
        timelineOffset,
        pendingTiming,
        bytesBuffered: playbackBuffer.bytesBuffered,
      });
      pendingTiming = null;
      if (end <= start) end = start + 0.001;
      lastSegmentEnd = Math.max(lastSegmentEnd, end);
      producedAny = true;
      appender.enqueue(segment.data);
      playbackBuffer.noteSegment(start, end, segment.data.length);
    };

    const nativeCurrentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
    const readNativeTime = (): number =>
      nativeCurrentTime?.get ? nativeCurrentTime.get.call(media) : media.currentTime;
    const writeNativeTime = (time: number): void => {
      if (nativeCurrentTime?.set) nativeCurrentTime.set.call(media, time);
      else media.currentTime = time;
    };
    const playhead = (): number => (seekTarget !== null ? seekTarget : readNativeTime());

    const finishSeek = (target: number): void => {
      log.info("seek", "finish seek", {
        target,
        nativeTime: readNativeTime(),
        buffered: playbackBuffer.buffered(),
        bytesBuffered: playbackBuffer.bytesBuffered,
      });
      seekTarget = null;
      seekRestarted = false;
      playbackBuffer.setPlayhead(target);
      if (Math.abs(readNativeTime() - target) > 0.05) writeNativeTime(target);
    };

    const requestSeek = (target: number): void => {
      if (!Number.isFinite(target) || target < 0) {
        log.warn("seek", "ignoring invalid seek target", { target });
        return;
      }
      log.info("seek", "request seek", {
        target,
        nativeTime: readNativeTime(),
        seekTarget,
        seekRestarted,
        producedAny,
        buffered: playbackBuffer.buffered(),
        bytesBuffered: playbackBuffer.bytesBuffered,
      });
      if (!producedAny && target <= 0.05 && seekTarget === null && !seekRestarted) {
        log.debug("seek", "initial seek to 0 before first segment", { target });
        writeNativeTime(0);
        return;
      }
      playbackBuffer.setPlayhead(target);
      if (playbackBuffer.contains(target)) {
        log.debug("seek", "target already buffered; seeking element directly", { target });
        seekTarget = null;
        seekRestarted = false;
        writeNativeTime(target);
        return;
      }
      log.debug("seek", "target not buffered; scheduling demuxer restart", { target });
      seekTarget = target;
      seekRestarted = false;
      // The element clamps this to the nearest seekable range; the producer
      // restarts at `target` and seeks here again once data covers it.
      writeNativeTime(target);
    };

    function selectAudioTrack(id: string): void {
      const candidate = audioById.get(id);
      if (!candidate) {
        log.warn("audio", "ignoring unknown audio track selection", { id });
        return;
      }
      if (!candidate.supported) {
        log.warn("audio", "ignoring unsupported audio track selection", {
          id,
          codec: candidate.codecName,
          reason: candidate.reason,
        });
        return;
      }
      if (id === currentAudioId) {
        if (pendingAudioSwitch !== null) {
          log.info("audio", "cancelled pending audio track switch", {
            pending: pendingAudioSwitch,
            current: currentAudioId,
          });
          pendingAudioSwitch = null;
        } else {
          log.debug("audio", "audio track already selected", { id });
        }
        return;
      }
      if (pendingAudioSwitch === id) {
        log.debug("audio", "audio track switch already pending", { id });
        return;
      }
      pendingAudioSwitch = id;
      log.info("audio", "audio track switch requested", {
        from: currentAudioId,
        to: id,
        codec: candidate.codecName,
        label: candidate.label,
        playhead: playhead(),
      });
    }

    if (nativeCurrentTime?.get && nativeCurrentTime.set) {
      log.debug("seek", "installing currentTime interception");
      Object.defineProperty(media, "currentTime", {
        configurable: true,
        enumerable: true,
        get() {
          return seekTarget !== null ? seekTarget : nativeCurrentTime.get!.call(media);
        },
        set(value: number) {
          requestSeek(Number(value));
        },
      });
    } else {
      log.warn("seek", "currentTime descriptor unavailable; seek interception disabled");
    }

    const audioFrameSizes: Record<string, number> = {
      aac: 1024,
      opus: 960,
      flac: 4608,
      mp3: 1152,
      alac: 4096,
    };

    async function openMuxer(): Promise<void> {
      muxerFilename = `output-${++muxerGeneration}.mp4`;
      log.info("muxer", "open", {
        generation: muxerGeneration,
        filename: muxerFilename,
        streamCount: selected.length,
        movflags,
      });
      const started = Date.now();
      const streamContexts: [number, number, number][] = [];
      const allocatedContexts: number[] = [];
      try {
        for (const entry of selected) {
          const ctx = await libav.avcodec_alloc_context3(0);
          if (!ctx) throw new Error("Failed to allocate codec context");
          allocatedContexts.push(ctx);
          const copyResult = await libav.avcodec_parameters_to_context(ctx, entry.stream.codecpar);
          if (copyResult < 0) throw new Error(`Failed to copy codec parameters (${copyResult})`);
          if (entry.type === "audio") {
            const codecName = String(await libav.avcodec_get_name(entry.stream.codec_id)).toLowerCase();
            const currentFrameSize = await libav.AVCodecContext_frame_size(ctx);
            if (!currentFrameSize || currentFrameSize <= 0) {
              const frameSize = audioFrameSizes[codecName] ?? 1024;
              await libav.AVCodecContext_frame_size_s(ctx, frameSize);
              log.debug("muxer", "set audio codec frame size", { codec: codecName, frameSize });
            }
          }
          streamContexts.push([ctx, entry.stream.time_base_num, entry.stream.time_base_den]);
        }
        const result = await libav.ff_init_muxer(
          { filename: muxerFilename, format_name: "mp4", open: true, device: true, codecpars: false },
          streamContexts,
        );
        oc = result[0];
        pb = result[2];
      } finally {
        for (const ctx of allocatedContexts) {
          try {
            await libav.avcodec_free_context_js(ctx);
          } catch (err) {
            log.debug("muxer", "avcodec_free_context_js failed", { error: err });
          }
        }
      }
      log.debug("muxer", "muxer context created", { oc, pb, ms: Date.now() - started });
      segmenter = new Fmp4Segmenter(onSegment);
      libav.onwrite = (_name: string, _position: number, buffer: Uint8Array) => {
        segmenter?.push(new Uint8Array(buffer) as Bytes);
      };
      const optResult = await libav.av_opt_set(oc, "movflags", movflags, libav.AV_OPT_SEARCH_CHILDREN);
      if (optResult < 0) {
        log.error("muxer", "failed to set movflags", { optResult, movflags });
        throw new Error(`Failed to set movflags (${optResult})`);
      }
      await libav.avformat_write_header(oc, 0);
      log.info("muxer", "header written", { filename: muxerFilename, ms: Date.now() - started });
    }

    async function closeMuxer(): Promise<void> {
      if (!oc) return;
      const oldOc = oc;
      const oldPb = pb;
      const oldFilename = muxerFilename;
      oc = 0;
      pb = 0;
      segmenter = null;
      log.info("muxer", "close", { filename: oldFilename });
      try {
        await libav.ff_free_muxer(oldOc, oldPb);
      } catch (err) {
        log.debug("muxer", "ff_free_muxer failed", { filename: oldFilename, error: err });
      }
      // The muxer writer device stays registered in libav's in-memory FS;
      // remove it so later muxers with the same name cannot collide.
      try {
        await libav.unlink(oldFilename);
      } catch (err) {
        log.debug("muxer", "unlink failed", { filename: oldFilename, error: err });
      }
    }

    async function seekDemuxer(target: number): Promise<void> {
      if (!seekStream) {
        log.warn("seek", "no stream available for demuxer seek", { target });
        return;
      }
      const secondsPerTick = seekStream.time_base_num / seekStream.time_base_den;
      const ticks = Math.max(0, Math.round(target / secondsPerTick));
      const [lo, hi] = libav.f64toi64(ticks) as [number, number];
      const started = Date.now();
      log.debug("seek", "av_seek_frame", {
        target,
        ticks,
        streamIndex: seekStream.index,
        secondsPerTick,
        flags: "BACKWARD",
      });
      const ret = await libav.av_seek_frame(fmtCtx, seekStream.index, lo, hi, libav.AVSEEK_FLAG_BACKWARD);
      if (ret < 0) {
        log.error("seek", "av_seek_frame failed", { target, ticks, ret });
        throw new Error(`Seek failed (${ret})`);
      }
      await libav.avformat_flush(fmtCtx);
      log.info("seek", "demuxer seeked", { target, ticks, ret, ms: Date.now() - started });
    }

    async function restartAt(target: number, reason: "seek" | "audio-switch" = "seek"): Promise<void> {
      const started = Date.now();
      const bufferedBefore = playbackBuffer.buffered();
      const bytesBefore = playbackBuffer.bytesBuffered;
      log.info("seek", "restart playback at target", {
        reason,
        target,
        currentAudioId,
        bufferedBefore,
        bytesBefore,
        muxerGeneration,
      });
      await appender.drain();
      const stale = playbackBuffer.forgetAll();
      await closeMuxer();
      rebuildSelection(currentAudioId);
      const nextMimeType = selectedMimeType(selected);
      const codecChanged = nextMimeType !== currentMimeType;
      log.debug("seek", "enqueue stale range removals", { stale, codecChanged });
      for (const range of stale) appender.enqueueRemove(range.start, range.end);
      await appender.drain();
      if (codecChanged) {
        appender.changeType(nextMimeType);
        currentMimeType = nextMimeType;
      }
      eof = false;
      pendingTiming = null;
      packetTimestampStates.clear();
      await openMuxer();
      await seekDemuxer(target);
      restartNeedsOffset = true;
      playbackBuffer.setPlayhead(target);
      log.info("seek", "restart complete", {
        reason,
        target,
        currentAudioId,
        selectedStreams: selected.map((entry) => ({
          index: entry.stream.index,
          type: entry.type,
          codec: entry.codec,
        })),
        staleRanges: stale.length,
        ms: Date.now() - started,
      });
    }

    function resolveSeekAtEof(): void {
      if (seekTarget === null) return;
      const buffered = playbackBuffer.buffered();
      let position = seekTarget;
      if (buffered.length > 0) {
        const first = buffered[0];
        const last = buffered[buffered.length - 1];
        if (position > last.end) position = Math.max(last.start, last.end - 0.05);
        else if (position < first.start) position = first.start;
      } else {
        const limit = lastSegmentEnd > 0 ? lastSegmentEnd : 0;
        position = Math.min(position, Math.max(0, limit - 0.05));
      }
      log.warn("seek", "producer reached EOF before covering seek target", {
        seekTarget,
        position,
        buffered,
        lastSegmentEnd,
        bytesBuffered: playbackBuffer.bytesBuffered,
      });
      seekTarget = null;
      seekRestarted = false;
      playbackBuffer.setPlayhead(position);
      writeNativeTime(position);
    }

    let waitingForRoom = false;
    let waitStartedAt = 0;
    async function waitForRoom(): Promise<void> {
      for (;;) {
        if (media.error) return;
        if (seekTarget !== null && !seekRestarted) return;
        if (pendingAudioSwitch !== null) return;
        playbackBuffer.setPlayhead(playhead());
        if (playbackBuffer.shouldProduce()) {
          if (waitingForRoom) {
            waitingForRoom = false;
            log.info("buffer", "resume production", {
              waitedMs: Date.now() - waitStartedAt,
              playhead: playhead(),
              buffered: playbackBuffer.buffered(),
              bytesBuffered: playbackBuffer.bytesBuffered,
            });
          }
          return;
        }
        if (!waitingForRoom) {
          waitingForRoom = true;
          waitStartedAt = Date.now();
          log.info("buffer", "pause production (high water or byte budget)", {
            playhead: playhead(),
            buffered: playbackBuffer.buffered(),
            bytesBuffered: playbackBuffer.bytesBuffered,
            highWaterSeconds: BUFFER_OPTIONS.highWaterSeconds,
            maxBytes: BUFFER_OPTIONS.maxBytes,
          });
        }
        await sleep(100);
      }
    }

    await openMuxer();
    pkt = await libav.av_packet_alloc();

    if (callbacks.onAudioTracks) {
      log.info("audio", "publishing audio track list", {
        count: audioOptions.length,
        selectedId: currentAudioId,
        options: audioOptions,
      });
      callbacks.onAudioTracks({ options: audioOptions, selectedId: currentAudioId, select: selectAudioTrack });
    }
    if (callbacks.onSubtitleTracks) {
      log.info("subtitle", "publishing subtitle track list", {
        count: subtitleOptions.length,
        selectedId: selectedSubtitleId,
        options: subtitleOptions,
      });
      callbacks.onSubtitleTracks({ options: subtitleOptions, selectedId: selectedSubtitleId });
    }

    setStatus("Buffering…");
    log.info("remux", "producer loop started", { url, size });

    for (;;) {
      if (media.error) {
        log.error("remux", "media element error", { error: mediaErrorInfo(media) });
        throw new Error("Media element error");
      }

      if (pendingAudioSwitch !== null) {
        const nextId = pendingAudioSwitch;
        pendingAudioSwitch = null;
        if (nextId !== currentAudioId) {
          const candidate = audioById.get(nextId);
          if (candidate && candidate.supported) {
            const target: number = seekTarget ?? readNativeTime();
            log.info("audio", "switching audio track", {
              from: currentAudioId,
              to: nextId,
              codec: candidate.codecName,
              label: candidate.label,
              target,
              buffered: playbackBuffer.buffered(),
              bytesBuffered: playbackBuffer.bytesBuffered,
            });
            currentAudioId = nextId;
            seekTarget = target;
            seekRestarted = false;
            await restartAt(target, "audio-switch");
            if (seekTarget === target) seekRestarted = true;
            log.info("audio", "audio track switch restart complete", {
              currentAudioId,
              target,
              selectedStreams: selected.map((entry) => ({
                index: entry.stream.index,
                type: entry.type,
                codec: entry.codec,
              })),
            });
            continue;
          }
        }
      }

      if (seekTarget !== null) {
        const target = seekTarget;
        if (playbackBuffer.contains(target)) {
          log.debug("seek", "buffered data now covers seek target", {
            target,
            buffered: playbackBuffer.buffered(),
          });
          finishSeek(target);
        } else if (!seekRestarted) {
          log.debug("seek", "starting demuxer restart for seek target", { target });
          await restartAt(target);
          if (seekTarget === target) seekRestarted = true;
          continue;
        }
      }

      if (eof) {
        await sleep(100);
        continue;
      }

      await waitForRoom();
      if (media.error) {
        log.error("remux", "media element error after wait", { error: mediaErrorInfo(media) });
        throw new Error("Media element error");
      }
      if (seekTarget !== null && !seekRestarted) continue;

      playbackBuffer.setPlayhead(playhead());

      const readStarted = Date.now();
      const [res, packets] = await libav.ff_read_frame_multi(fmtCtx, pkt, { limit: 256 * 1024 });
      const packetCounts: Record<string, number> = {};
      for (const [indexKey, batch] of Object.entries(packets as Record<string, any[]>)) {
        packetCounts[indexKey] = batch.length;
      }
      log.debug("demux", "read batch", {
        res,
        ms: Date.now() - readStarted,
        packets: packetCounts,
        seekTarget,
        playhead: playhead(),
      });
      const outPackets: any[] = [];

      for (const [indexKey, batch] of Object.entries(packets as Record<string, any[]>)) {
        const inputIndex = Number(indexKey);
        const subTrack = subtitleTracks.find((entry) => entry.stream.index === inputIndex);
        if (subTrack) {
          const stream = subTrack.stream;
          const timeBase = stream.time_base_num / stream.time_base_den;
          for (const packet of batch) {
            const text = decodeSubtitleText(subTrack.codecName, packet.data);
            if (!text) {
              log.debug("subtitle", "empty cue text skipped", { streamIndex: inputIndex, pts: packet.pts });
              continue;
            }
            const pts = readPacketTimestamp(packet.pts, packet.ptoshi) ?? readPacketTimestamp(packet.dts, packet.dtshi) ?? 0;
            const start = Math.max(0, pts * timeBase);
            const duration = (readPacketTimestamp(packet.duration, packet.durationhi) ?? 0) * timeBase;
            const end = start + (duration > 0 ? duration : 3);
            const key = `${subTrack.stream.index}|${start.toFixed(3)}|${end.toFixed(3)}|${text}`;
            if (seenCues.has(key)) {
              log.debug("subtitle", "duplicate cue skipped", { streamIndex: inputIndex, start, end });
              continue;
            }
            seenCues.add(key);
            subTrack.track.addCue(new VTTCue(start, end, text));
            log.debug("subtitle", "cue added", {
              streamIndex: inputIndex,
              label: subTrack.track.label,
              start,
              end,
              text: text.length > 80 ? `${text.slice(0, 80)}…` : text,
            });
          }
          continue;
        }

        const outputIndex = outIndexByInput.get(inputIndex);
        if (outputIndex === undefined) continue;
        for (const packet of batch) {
          packet.stream_index = outputIndex;
          let timestampState = packetTimestampStates.get(outputIndex);
          if (!timestampState) {
            timestampState = createPacketTimestampState();
            packetTimestampStates.set(outputIndex, timestampState);
          }
          normalizePacketTimestamps(packet, timestampState);
          outPackets.push(packet);
        }
      }

      const timing = batchTiming(outPackets, selected);
      if (timing) {
        pendingTiming = pendingTiming
          ? { start: Math.min(pendingTiming.start, timing.start), end: Math.max(pendingTiming.end, timing.end) }
          : timing;
      }

      if (outPackets.length) {
        log.debug("muxer", "writing packets", {
          count: outPackets.length,
          timing,
          pendingTiming,
        });
        const writeStarted = Date.now();
        await libav.ff_write_multi(oc, pkt, outPackets);
        log.debug("muxer", "packets written", {
          count: outPackets.length,
          ms: Date.now() - writeStarted,
        });
      }

      if (res === libav.AVERROR_EOF) {
        log.info("demux", "reached EOF", {
          outPackets: outPackets.length,
          lastSegmentEnd,
          bytesBuffered: playbackBuffer.bytesBuffered,
          buffered: playbackBuffer.buffered(),
          seekTarget,
        });
        await libav.av_write_trailer(oc);
        await appender.finish();
        if (seekTarget !== null) resolveSeekAtEof();
        eof = true;
        log.debug("demux", "producer waiting at EOF", { seekTarget });
        continue;
      }
      if (res !== -libav.EAGAIN && res < 0) {
        log.error("demux", "demux error", { res, seekTarget, playhead: playhead() });
        throw new Error(`Demux error: ${res}`);
      }
      if (res === -libav.EAGAIN) {
        log.debug("demux", "EAGAIN from demuxer", { outPackets: outPackets.length });
      }

      await appender.drain();
      playbackBuffer.setPlayhead(playhead());
      await playbackBuffer.evict();
      log.debug("remux", "loop tick", {
        playhead: playhead(),
        buffered: playbackBuffer.buffered(),
        bytesBuffered: playbackBuffer.bytesBuffered,
        cacheBytes: byteCache.bytesCached,
      });
    }
  } finally {
    log.debug("remux", "cleaning up playback session", {
      url,
      hasPacket: !!pkt,
      hasDemuxer: !!fmtCtx,
      hasMuxer: !!oc,
    });
    try {
      if (pkt) await libav.av_packet_free_js(pkt);
    } catch (err) { log.debug("remux", "av_packet_free_js failed", { error: err }); }
    try {
      if (fmtCtx) await libav.avformat_close_input_js(fmtCtx);
    } catch (err) { log.debug("remux", "avformat_close_input_js failed", { error: err }); }
    try {
      if (oc) await libav.ff_free_muxer(oc, pb);
    } catch (err) { log.debug("remux", "ff_free_muxer failed", { error: err }); }
    try {
      libav.terminate?.();
    } catch (err) { log.debug("remux", "libav terminate failed", { error: err }); }
    log.info("remux", "playback session ended", { url });
  }
}
