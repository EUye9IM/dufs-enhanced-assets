// jassub bridge for dufs's viewer page.
//
// Loaded on demand (dynamic import) only when an ASS/SSA track is selected.
// Renders through movi's SubtitleRenderer hook:
//   configure()  — extract the media's embedded fonts, build the ASS track
//   pushPacket() — hand one Matroska ASS packet to libass
//   render()     — draw at the player's media time
//
// jassub's main and worker bundles are esbuild output of jassub 2.5.38
// (no source changes); the wasm and default font are the package's dist files.

const EBML = {
  EBML: 0x1a45dfa3,
  SEGMENT: 0x18538067,
  SEEKHEAD: 0x114d9b74,
  SEEK: 0x4dbb,
  SEEK_ID: 0x53ab,
  SEEK_POSITION: 0x53ac,
  ATTACHMENTS: 0x1941a469,
  ATTACHED_FILE: 0x61a7,
  FILE_NAME: 0x466e,
  FILE_MIME: 0x4660,
  FILE_DATA: 0x465c,
};

function vintLength(first) {
  for (let i = 0; i < 8; i++) if (first & (0x80 >> i)) return i + 1;
  return 0;
}

function readVint(buf, pos, isId) {
  if (pos >= buf.length) throw new Error("EBML: read past end");
  const len = vintLength(buf[pos]);
  if (!len || pos + len > buf.length) throw new Error("EBML: bad vint");
  let value = 0;
  for (let i = 0; i < len; i++) value = value * 256 + buf[pos + i];
  if (!isId) value -= Math.pow(2, 7 * len);
  return { value, length: len };
}

function isUnknownSize(buf, pos, len) {
  for (let i = 0; i < len; i++) if (buf[pos + i] !== 0xff) return false;
  return true;
}

async function mediaSize(url) {
  const res = await fetch(url, { method: "HEAD" });
  if (!res.ok) throw new Error(`HEAD ${res.status}`);
  const n = Number(res.headers.get("content-length"));
  if (!Number.isFinite(n) || n <= 0) throw new Error("no content-length");
  return n;
}

async function readAt(url, offset, length, fileSize) {
  const end = Math.min(fileSize - 1, offset + length - 1);
  const res = await fetch(url, { headers: { Range: `bytes=${offset}-${end}` } });
  if (!res.ok) throw new Error(`range ${res.status}`);
  const contentRange = res.headers.get("content-range");
  if (offset > 0 && res.status !== 206 && !contentRange) {
    throw new Error("server ignored Range");
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function readHeader(url, offset, fileSize) {
  const buf = await readAt(url, offset, 12, fileSize);
  const id = readVint(buf, 0, true);
  const size = readVint(buf, id.length, false);
  return {
    id: id.value,
    size: size.value,
    dataOffset: offset + id.length + size.length,
    unknown: isUnknownSize(buf, id.length, size.length),
  };
}

function readUint(buf, pos, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[pos + i];
  return v;
}

function parseSeekHead(buf, segmentStart) {
  let pos = 0;
  while (pos < buf.length) {
    const id = readVint(buf, pos, true);
    const size = readVint(buf, pos + id.length, false);
    const data = pos + id.length + size.length;
    if (id.value === EBML.SEEK) {
      let p = data;
      const end = data + size.value;
      let seekId = -1;
      let seekPos = -1;
      while (p < end) {
        const cid = readVint(buf, p, true);
        const csz = readVint(buf, p + cid.length, false);
        const cs = p + cid.length + csz.length;
        if (cid.value === EBML.SEEK_ID) seekId = readUint(buf, cs, csz.value);
        else if (cid.value === EBML.SEEK_POSITION) seekPos = readUint(buf, cs, csz.value);
        p = cs + csz.value;
      }
      if (seekId === EBML.ATTACHMENTS && seekPos >= 0) {
        return segmentStart + seekPos;
      }
    }
    pos = data + size.value;
  }
  return -1;
}

function fontMime(name, mime) {
  const m = (mime || "").toLowerCase();
  const n = (name || "").toLowerCase();
  return (
    m.startsWith("font/") ||
    m.includes("truetype") ||
    m.includes("opentype") ||
    /\.(ttf|otf|ttc|woff2?)$/.test(n)
  );
}

function parseAttachments(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const id = readVint(buf, pos, true);
    const size = readVint(buf, pos + id.length, false);
    const data = pos + id.length + size.length;
    const end = data + size.value;
    if (id.value === EBML.ATTACHED_FILE) {
      let p = data;
      let name = "";
      let mime = "";
      let bytes = null;
      while (p < end) {
        const cid = readVint(buf, p, true);
        const csz = readVint(buf, p + cid.length, false);
        const cs = p + cid.length + csz.length;
        if (cid.value === EBML.FILE_NAME) {
          name = new TextDecoder().decode(buf.subarray(cs, cs + csz.value));
        } else if (cid.value === EBML.FILE_MIME) {
          mime = new TextDecoder().decode(buf.subarray(cs, cs + csz.value));
        } else if (cid.value === EBML.FILE_DATA) {
          bytes = buf.subarray(cs, cs + csz.value);
        }
        p = cs + csz.value;
      }
      if (bytes && fontMime(name, mime)) out.push({ name, mime, data: bytes });
    }
    pos = end;
  }
  return out;
}

/**
 * Read every font attachment from a Matroska file over HTTP Range.
 * Returns [] for non-Matroska sources (MP4, blob:) — jassub then falls back
 * to system fonts, which is still better than the text overlay for positioning.
 */
async function extractFonts(url) {
  try {
    const fileSize = await mediaSize(url);
    let pos = 0;
    const ebml = await readHeader(url, pos, fileSize);
    if (ebml.id !== EBML.EBML) return [];
    pos = ebml.dataOffset + ebml.size;
    const segment = await readHeader(url, pos, fileSize);
    if (segment.id !== EBML.SEGMENT) return [];
    const segmentStart = segment.dataOffset;
    const segmentEnd = segment.unknown
      ? fileSize
      : Math.min(fileSize, segmentStart + segment.size);

    let attachPos = -1;
    const first = await readHeader(url, segmentStart, fileSize);
    if (first.id === EBML.SEEKHEAD) {
      const payload = await readAt(url, first.dataOffset, first.size, fileSize);
      attachPos = parseSeekHead(payload, segmentStart);
    }
    if (attachPos < 0) {
      pos = segmentStart;
      while (pos < segmentEnd) {
        const h = await readHeader(url, pos, fileSize);
        if (h.id === EBML.ATTACHMENTS) {
          attachPos = pos;
          break;
        }
        pos = h.dataOffset + (h.unknown ? segmentEnd : h.size);
      }
    }
    if (attachPos < 0) return [];
    const header = await readHeader(url, attachPos, fileSize);
    const payload = await readAt(url, header.dataOffset, header.size, fileSize);
    return parseAttachments(payload).map((f) => f.data);
  } catch (err) {
    console.warn("[jassub] font extraction failed, using system fonts", err);
    return [];
  }
}

const fontsByMedia = new Map();

function normalizeHeader(extradata) {
  let text = new TextDecoder().decode(extradata || new Uint8Array());
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, "\n");
  if (!/\[Events\]/i.test(text)) {
    return (
      text.replace(/\n*$/, "\n") +
      "\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    );
  }
  if (!/^Format:/im.test(text)) {
    return text.replace(
      /\[Events\][^\n]*\n/i,
      (m) =>
        m +
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
    );
  }
  return text;
}

/**
 * Create a movi SubtitleRenderer backed by jassub.
 * @param {{ mediaUrl: string, onFallback?: () => void }} options
 */
export function createAssRenderer({ mediaUrl, onFallback }) {
  const workerUrl = new URL("./worker/worker.bundle.js", import.meta.url).href;

  let instance = null;
  let canvas = null;
  let container = null;
  let ready = false;
  let destroyed = false;

  async function ensureFonts() {
    let pending = fontsByMedia.get(mediaUrl);
    if (!pending) {
      pending = extractFonts(mediaUrl);
      fontsByMedia.set(mediaUrl, pending);
    }
    return pending;
  }

  async function build(extradata) {
    const header = normalizeHeader(extradata).trim();
    if (!header) throw new Error("empty ASS header");
    const fonts = await ensureFonts();
    if (instance) {
      try {
        await instance.destroy();
      } catch {
        /* ignore */
      }
      instance = null;
      ready = false;
    }
    // JASSUB transfers the canvas to an OffscreenCanvas, and that can only
    // happen once per element — a track switch needs a fresh canvas.
    canvas?.remove();
    canvas = document.createElement("canvas");
    canvas.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
    container?.appendChild(canvas);
    const { default: JASSUB } = await import("./jassub.bundle.js");
    instance = new JASSUB({
      canvas,
      subContent: header,
      fonts,
      queryFonts: false,
      workerUrl,
    });
    await instance.ready;
    ready = true;
  }

  return {
    async configure(_track, extradata) {
      if (destroyed) return;
      try {
        await build(extradata);
      } catch (err) {
        console.warn("[jassub] configure failed, falling back to text", err);
        onFallback?.();
      }
    },
    pushPacket(packet) {
      if (!instance || !ready) return;
      try {
        const text = new TextDecoder().decode(packet.data).replace(/\0+$/, "");
        if (!text) return;
        instance.renderer.processChunk(
          text,
          Math.round(packet.timestamp * 1000),
          Math.max(1, Math.round((packet.duration || 0) * 1000)),
        );
      } catch (err) {
        console.warn("[jassub] processChunk failed", err);
      }
    },
    render(mediaTime, width, height) {
      if (!instance || !ready) return;
      instance
        .manualRender({
          expectedDisplayTime: performance.now(),
          width,
          height,
          mediaTime,
        })
        .catch(() => {});
    },
    mount(el) {
      container = el;
      if (canvas && canvas.parentNode !== el) el.appendChild(canvas);
    },
    setDelay(seconds) {
      if (instance) instance.timeOffset = seconds;
    },
    // Seeks keep the events libass already has; forward seeks catch up on the
    // next packet, and libass prunes the rest.
    clear() {},
    async destroy() {
      destroyed = true;
      ready = false;
      try {
        await instance?.destroy();
      } catch {
        /* ignore */
      }
      instance = null;
      canvas?.remove();
      canvas = null;
    },
  };
}
