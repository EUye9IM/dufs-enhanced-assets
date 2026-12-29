const LIBAV_VERSION = "6.11.9.0.2";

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

export class Fmp4Segmenter {
  private pending: Bytes = new Uint8Array(0);
  private initParts: Bytes[] = [];
  private initSent = false;
  private fragmentParts: Bytes[] = [];

  constructor(private readonly onSegment: (segment: Bytes) => void) {}

  push(chunk: Bytes): void {
    if (!chunk.length) return;
    this.pending = concatBytes([this.pending, chunk]);

    while (this.pending.length >= 8) {
      const p = this.pending;
      let size = readU32(p, 0);
      const type = String.fromCharCode(p[4], p[5], p[6], p[7]);
      let headerSize = 8;
      if (size === 1) {
        if (p.length < 16) return;
        size = readU64(p, 8);
        headerSize = 16;
      } else if (size === 0) {
        size = p.length;
      }
      if (size < headerSize) throw new Error(`Invalid MP4 box size (${type}: ${size})`);
      if (p.length < size) return;
      const box = p.slice(0, size);
      this.pending = p.slice(size);
      this.handleBox(type, box);
    }
  }

  private handleBox(type: string, box: Bytes): void {
    if (!this.initSent) {
      if (type === "ftyp" || type === "moov") {
        this.initParts.push(box);
        if (type === "moov") {
          this.initSent = true;
          const init = concatBytes(this.initParts);
          this.initParts = [];
          this.onSegment(init);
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
      const segment = concatBytes(this.fragmentParts);
      this.fragmentParts = [];
      this.onSegment(segment);
    }
  }
}

type MseOperation =
  | { kind: "append"; data: Bytes }
  | { kind: "remove"; start: number; end: number };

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

  async removeBefore(time: number): Promise<void> {
    const buffered = this.sourceBuffer.buffered;
    if (buffered.length === 0) return;
    const start = buffered.start(0);
    const end = Math.min(time, buffered.end(0));
    if (end <= start) return;
    this.queue.push({ kind: "remove", start, end });
    this.pump();
    await this.drain();
  }

  private pump(): void {
    if (this.appending || this.failed) return;
    const next = this.queue.shift();
    if (!next) {
      const waiters = this.waiters;
      this.waiters = [];
      waiters.forEach((resolve) => resolve());
      return;
    }
    this.appending = true;
    try {
      if (next.kind === "append") this.sourceBuffer.appendBuffer(next.data);
      else this.sourceBuffer.remove(next.start, next.end);
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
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

async function waitForBufferRoom(media: HTMLMediaElement, maxAheadSeconds = 30): Promise<void> {
  for (;;) {
    if (media.error) throw new Error("Media element error");
    const buffered = media.buffered;
    if (buffered.length === 0) return;
    const end = buffered.end(buffered.length - 1);
    if (end - media.currentTime <= maxAheadSeconds) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export interface RemuxCallbacks {
  onStatus?: (text: string | null) => void;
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
      const end = Math.min(size - 1, position + Math.max(length, 1) - 1);
      const res = await fetch(url, { headers: { Range: `bytes=${position}-${end}` } });
      if (!res.ok) throw new Error(`Range request failed: ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer()) as Bytes;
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

    const selected: { stream: any; codec: string; type: "video" | "audio" }[] = [];
    if (videoStream && videoCodec) selected.push({ stream: videoStream, codec: videoCodec, type: "video" });
    if (audioTrack && audioCodec) selected.push({ stream: audioTrack, codec: audioCodec, type: "audio" });
    if (selected.length === 0) throw new Error("No MSE-compatible stream found");

    const mimeType = `${selected.some((s) => s.type === "video") ? "video" : "audio"}/mp4; codecs="${selected.map((s) => s.codec).join(",")}"`;
    if (!MediaSource.isTypeSupported(mimeType)) {
      throw new Error(`Browser MSE does not support ${mimeType}`);
    }

    const sourceBuffer = mediaSource.addSourceBuffer(mimeType);
    const appender = new MseAppender(mediaSource, sourceBuffer);
    const segmenter = new Fmp4Segmenter((segment) => {
      setStatus(null);
      appender.enqueue(segment);
    });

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

    [oc, , pb] = await libav.ff_init_muxer(
      { filename: "output.mp4", format_name: "mp4", open: true, device: true, codecpars: true },
      selected.map((entry) => [entry.stream.codecpar, entry.stream.time_base_num, entry.stream.time_base_den]),
    );
    const movflags = "+empty_moov+default_base_moof+frag_keyframe+separate_moof";
    const optResult = await libav.av_opt_set(oc, "movflags", movflags, libav.AV_OPT_SEARCH_CHILDREN);
    if (optResult < 0) throw new Error(`Failed to set movflags (${optResult})`);

    libav.onwrite = (_name: string, _position: number, buffer: Uint8Array) => {
      segmenter.push(new Uint8Array(buffer) as Bytes);
    };

    await libav.avformat_write_header(oc, 0);
    pkt = await libav.av_packet_alloc();

    setStatus("Buffering…");

    for (;;) {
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

      if (outPackets.length) await libav.ff_write_multi(oc, pkt, outPackets);
      if (res === libav.AVERROR_EOF) break;
      if (res !== -libav.EAGAIN && res < 0) throw new Error(`Demux error: ${res}`);

      await appender.drain();
      await waitForBufferRoom(media);
      const buffered = media.buffered;
      if (buffered.length && media.currentTime - buffered.start(0) > 60) {
        await appender.removeBefore(media.currentTime - 30);
      }
    }

    await libav.av_write_trailer(oc);
    await appender.finish();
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
