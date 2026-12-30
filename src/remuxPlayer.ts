import { ByteRangeCache } from "./byteCache.ts";
import { PlaybackBuffer, type TimeRange } from "./playbackBuffer.ts";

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
    // Keep the URL opaque to the bundler: libav.js loads its worker and wasm
    // relative to this module's URL, so those files must stay separate assets.
    const importer = new Function("url", "return import(url)") as (url: string) => Promise<{ default: any }>;
    libavModulePromise = importer(moduleUrl).then((mod) => mod.default.LibAV());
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
      this.pump();
    });
    sourceBuffer.addEventListener("error", () => {
      this.fail(new Error("MSE SourceBuffer error"));
    });
  }

  enqueue(data: Bytes): void {
    if (this.failed) throw this.failed;
    if (!data.length) return;
    this.queue.push({ kind: "append", data });
    this.pump();
  }

  enqueueRemove(start: number, end: number): void {
    if (this.failed) throw this.failed;
    if (!(end > start)) return;
    this.queue.push({ kind: "remove", start, end });
    this.pump();
  }

  setTimestampOffset(offset: number): void {
    if (this.failed) throw this.failed;
    if (!Number.isFinite(offset)) return;
    this.queue.push({ kind: "offset", offset });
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
          this.sourceBuffer.timestampOffset = next.offset;
        } catch (err) {
          this.fail(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        continue;
      }
      this.appending = true;
      try {
        if (next.kind === "append") this.sourceBuffer.appendBuffer(next.data);
        else this.sourceBuffer.remove(next.start, next.end);
      } catch (err) {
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
      this.mediaSource.endOfStream();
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

async function mseCodecString(libav: LibAVInstance, stream: any): Promise<string | null> {
  const name = await libav.avcodec_get_name(stream.codec_id);
  const extra = await extradataOf(libav, stream.codecpar);

  if (stream.codec_type === libav.AVMEDIA_TYPE_VIDEO) {
    if (name === "h264") return avcCodecString(extra);
    if (name === "hevc") return "hvc1.1.6.L93.B0";
    return null;
  }

  if (stream.codec_type === libav.AVMEDIA_TYPE_AUDIO) {
    if (name === "aac") return aacCodecString(extra);
    return null;
  }

  return null;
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

function batchTiming(packets: any[], selected: SelectedStream[]): TimeRange | null {
  let start = Infinity;
  let end = -Infinity;
  for (const packet of packets) {
    const entry = selected[packet.stream_index];
    if (!entry) continue;
    const timeBase = entry.stream.time_base_num / entry.stream.time_base_den;
    const pts = packet.pts ?? packet.dts;
    if (pts === undefined || pts === null) continue;
    const begin = Math.max(0, pts * timeBase);
    const duration = (packet.duration ?? 0) * timeBase;
    start = Math.min(start, begin);
    end = Math.max(end, begin + Math.max(duration, 0));
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end };
}

export interface RemuxCallbacks {
  onStatus?: (text: string | null) => void;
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

  setStatus("Preparing Matroska remux…");
  const head = await fetch(url, { method: "HEAD" });
  if (!head.ok) throw new Error(`HEAD failed: ${head.status}`);
  const size = Number(head.headers.get("content-length"));
  if (!Number.isFinite(size) || size <= 0) throw new Error("Missing content-length for range playback");

  const libav = await loadLibAV();
  let fmtCtx = 0;
  let oc = 0;
  let pb = 0;
  let pkt = 0;
  let audioTrack: any = null;
  const subtitleTracks: { stream: any; track: TextTrack; codecName: string }[] = [];
  const seenCues = new Set<string>();

  const byteCache = new ByteRangeCache(BYTE_CACHE_BYTES, async (start, end) => {
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (!res.ok) throw new Error(`Range request failed: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  });

  try {
    media.setAttribute("preload", "metadata");
    const mediaSource = new MediaSource();
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        mediaSource.removeEventListener("sourceopen", onOpen);
        resolve();
      };
      mediaSource.addEventListener("sourceopen", onOpen, { once: true });
      mediaSource.addEventListener("error", () => reject(new Error("MediaSource error")), { once: true });
      media.src = URL.createObjectURL(mediaSource);
    });

    await libav.mkblockreaderdev("input.mkv", size);
    libav.onblockread = async (name: string, position: number, length: number) => {
      const available = Math.max(0, size - position);
      const want = Math.min(Math.max(length, 1), available);
      if (want <= 0) {
        await libav.ff_block_reader_dev_send(name, position, new Uint8Array(0));
        return;
      }
      const buf = await byteCache.read(position, want);
      await libav.ff_block_reader_dev_send(name, position, buf);
    };

    const [demuxer, streams] = await libav.ff_init_demuxer_file("input.mkv");
    fmtCtx = demuxer;

    const videoStream = streams.find((stream: any) => stream.codec_type === libav.AVMEDIA_TYPE_VIDEO);
    audioTrack = streams.find((stream: any) => stream.codec_type === libav.AVMEDIA_TYPE_AUDIO) ?? null;
    const subtitleStreams = streams.filter((stream: any) => stream.codec_type === libav.AVMEDIA_TYPE_SUBTITLE);

    if (!videoStream && !audioTrack) throw new Error("No playable video or audio stream found");

    const videoCodec = videoStream ? await mseCodecString(libav, videoStream) : null;
    if (videoStream && !videoCodec) {
      const name = await libav.avcodec_get_name(videoStream.codec_id);
      throw new Error(`Video codec not supported for remux: ${name}`);
    }

    let audioCodec: string | null = null;
    if (audioTrack) {
      audioCodec = await mseCodecString(libav, audioTrack);
      if (!audioCodec) {
        const name = await libav.avcodec_get_name(audioTrack.codec_id);
        console.warn(`Dropping unsupported audio track (${name})`);
        audioTrack = null;
      }
    }

    const selected: SelectedStream[] = [];
    if (videoStream && videoCodec) selected.push({ stream: videoStream, codec: videoCodec, type: "video" });
    if (audioTrack && audioCodec) selected.push({ stream: audioTrack, codec: audioCodec, type: "audio" });
    if (selected.length === 0) throw new Error("No MSE-compatible stream found");

    const mimeType = `${selected.some((s) => s.type === "video") ? "video" : "audio"}/mp4; codecs="${selected.map((s) => s.codec).join(",")}"`;
    if (!MediaSource.isTypeSupported(mimeType)) {
      throw new Error(`Browser MSE does not support ${mimeType}`);
    }

    const sourceBuffer = mediaSource.addSourceBuffer(mimeType);
    const appender = new MseAppender(mediaSource, sourceBuffer);
    const playbackBuffer = new PlaybackBuffer(appender, BUFFER_OPTIONS);

    // Create subtitle tracks before playback so Video.js can expose them in its menu.
    for (let i = 0; i < subtitleStreams.length; i++) {
      const stream = subtitleStreams[i];
      const codecName = String(await libav.avcodec_get_name(stream.codec_id)).toLowerCase();
      if (!["ass", "ssa", "subrip", "srt", "webvtt"].includes(codecName)) continue;
      const lang = stream.metadata?.language || "";
      const label = stream.metadata?.title || lang || `Subtitles ${i + 1}`;
      const track = media.addTextTrack("subtitles", label, lang);
      if (subtitleTracks.length === 0) track.mode = "showing";
      subtitleTracks.push({ stream, track, codecName });
    }

    const outIndexByInput = new Map<number, number>(
      selected.map((entry, i) => [entry.stream.index, i]),
    );
    const streamCtxs = selected.map(
      (entry) => [entry.stream.codecpar, entry.stream.time_base_num, entry.stream.time_base_den] as [number, number, number],
    );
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

    const onSegment = (segment: MediaSegment) => {
      setStatus(null);
      if (segment.kind !== "media") {
        appender.enqueue(segment.data);
        return;
      }
      if (restartNeedsOffset) {
        restartNeedsOffset = false;
        timelineOffset = pendingTiming ? pendingTiming.start : (seekTarget ?? 0);
        appender.setTimestampOffset(timelineOffset);
      }
      let start: number;
      let end: number;
      if (segment.start === null || segment.end === null) {
        if (pendingTiming) {
          start = pendingTiming.start;
          end = pendingTiming.end;
        } else {
          start = lastSegmentEnd;
          end = lastSegmentEnd + 0.001;
        }
      } else {
        start = segment.start + timelineOffset;
        end = segment.end + timelineOffset;
      }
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
      seekTarget = null;
      seekRestarted = false;
      playbackBuffer.setPlayhead(target);
      if (Math.abs(readNativeTime() - target) > 0.05) writeNativeTime(target);
    };

    const requestSeek = (target: number): void => {
      if (!Number.isFinite(target) || target < 0) return;
      if (!producedAny && target <= 0.05 && seekTarget === null && !seekRestarted) {
        writeNativeTime(0);
        return;
      }
      playbackBuffer.setPlayhead(target);
      if (playbackBuffer.contains(target)) {
        seekTarget = null;
        seekRestarted = false;
        writeNativeTime(target);
        return;
      }
      seekTarget = target;
      seekRestarted = false;
      // The element clamps this to the nearest seekable range; the producer
      // restarts at `target` and seeks here again once data covers it.
      writeNativeTime(target);
    };

    if (nativeCurrentTime?.get && nativeCurrentTime.set) {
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
    }

    async function openMuxer(): Promise<void> {
      muxerFilename = `output-${++muxerGeneration}.mp4`;
      const result = await libav.ff_init_muxer(
        { filename: muxerFilename, format_name: "mp4", open: true, device: true, codecpars: true },
        streamCtxs,
      );
      oc = result[0];
      pb = result[2];
      segmenter = new Fmp4Segmenter(onSegment);
      libav.onwrite = (_name: string, _position: number, buffer: Uint8Array) => {
        segmenter?.push(new Uint8Array(buffer) as Bytes);
      };
      const optResult = await libav.av_opt_set(oc, "movflags", movflags, libav.AV_OPT_SEARCH_CHILDREN);
      if (optResult < 0) throw new Error(`Failed to set movflags (${optResult})`);
      await libav.avformat_write_header(oc, 0);
    }

    async function closeMuxer(): Promise<void> {
      if (!oc) return;
      const oldOc = oc;
      const oldPb = pb;
      const oldFilename = muxerFilename;
      oc = 0;
      pb = 0;
      segmenter = null;
      try {
        await libav.ff_free_muxer(oldOc, oldPb);
      } catch {
        /* ignore */
      }
      // The muxer writer device stays registered in libav's in-memory FS;
      // remove it so later muxers with the same name cannot collide.
      try {
        await libav.unlink(oldFilename);
      } catch {
        /* ignore */
      }
    }

    const seekStream = videoStream ?? audioTrack;
    async function seekDemuxer(target: number): Promise<void> {
      if (!seekStream) return;
      const secondsPerTick = seekStream.time_base_num / seekStream.time_base_den;
      const ticks = Math.max(0, Math.round(target / secondsPerTick));
      const [lo, hi] = libav.f64toi64(ticks) as [number, number];
      const ret = await libav.av_seek_frame(fmtCtx, seekStream.index, lo, hi, libav.AVSEEK_FLAG_BACKWARD);
      if (ret < 0) throw new Error(`Seek failed (${ret})`);
      await libav.avformat_flush(fmtCtx);
    }

    async function restartAt(target: number): Promise<void> {
      await appender.drain();
      const stale = playbackBuffer.forgetAll();
      await closeMuxer();
      eof = false;
      pendingTiming = null;
      await openMuxer();
      for (const range of stale) appender.enqueueRemove(range.start, range.end);
      await appender.drain();
      await seekDemuxer(target);
      restartNeedsOffset = true;
      playbackBuffer.setPlayhead(target);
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
      seekTarget = null;
      seekRestarted = false;
      playbackBuffer.setPlayhead(position);
      writeNativeTime(position);
    }

    async function waitForRoom(): Promise<void> {
      for (;;) {
        if (media.error) return;
        if (seekTarget !== null && !seekRestarted) return;
        playbackBuffer.setPlayhead(playhead());
        if (playbackBuffer.shouldProduce()) return;
        await sleep(100);
      }
    }

    await openMuxer();
    pkt = await libav.av_packet_alloc();

    setStatus("Buffering…");

    for (;;) {
      if (media.error) throw new Error("Media element error");

      if (seekTarget !== null) {
        const target = seekTarget;
        if (playbackBuffer.contains(target)) {
          finishSeek(target);
        } else if (!seekRestarted) {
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
      if (media.error) throw new Error("Media element error");
      if (seekTarget !== null && !seekRestarted) continue;

      playbackBuffer.setPlayhead(playhead());

      const [res, packets] = await libav.ff_read_frame_multi(fmtCtx, pkt, { limit: 256 * 1024 });
      const outPackets: any[] = [];

      for (const [indexKey, batch] of Object.entries(packets as Record<string, any[]>)) {
        const inputIndex = Number(indexKey);
        const subTrack = subtitleTracks.find((entry) => entry.stream.index === inputIndex);
        if (subTrack) {
          const stream = subTrack.stream;
          const timeBase = stream.time_base_num / stream.time_base_den;
          for (const packet of batch) {
            const text = decodeSubtitleText(subTrack.codecName, packet.data);
            if (!text) continue;
            const start = Math.max(0, (packet.pts ?? 0) * timeBase);
            const duration = (packet.duration ?? 0) * timeBase;
            const end = start + (duration > 0 ? duration : 3);
            const key = `${subTrack.stream.index}|${start.toFixed(3)}|${end.toFixed(3)}|${text}`;
            if (seenCues.has(key)) continue;
            seenCues.add(key);
            subTrack.track.addCue(new VTTCue(start, end, text));
          }
          continue;
        }

        const outputIndex = outIndexByInput.get(inputIndex);
        if (outputIndex === undefined) continue;
        for (const packet of batch) {
          packet.stream_index = outputIndex;
          outPackets.push(packet);
        }
      }

      const timing = batchTiming(outPackets, selected);
      if (timing) {
        pendingTiming = pendingTiming
          ? { start: Math.min(pendingTiming.start, timing.start), end: Math.max(pendingTiming.end, timing.end) }
          : timing;
      }

      if (outPackets.length) await libav.ff_write_multi(oc, pkt, outPackets);

      if (res === libav.AVERROR_EOF) {
        await libav.av_write_trailer(oc);
        await appender.finish();
        if (seekTarget !== null) resolveSeekAtEof();
        eof = true;
        continue;
      }
      if (res !== -libav.EAGAIN && res < 0) throw new Error(`Demux error: ${res}`);

      await appender.drain();
      playbackBuffer.setPlayhead(playhead());
      await playbackBuffer.evict();
    }
  } finally {
    try {
      if (pkt) await libav.av_packet_free_js(pkt);
    } catch { /* ignore */ }
    try {
      if (fmtCtx) await libav.avformat_close_input_js(fmtCtx);
    } catch { /* ignore */ }
    try {
      if (oc) await libav.ff_free_muxer(oc, pb);
    } catch { /* ignore */ }
    try {
      libav.terminate?.();
    } catch { /* ignore */ }
  }
}
