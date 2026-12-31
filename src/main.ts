import { MediaAudioTrackList } from "./audioTracks.ts";
import { log } from "./logger.ts";
import { mediaErrorInfo, startMatroskaPlayback } from "./remuxPlayer.ts";
import {
  AUDIO_EXTENSIONS,
  VIDEO_EXTENSIONS,
  baseName,
  decodeBase64,
  extName,
  formatFileSize,
  formatMtime,
  isPlayable,
} from "./utils.ts";

interface PathItem {
  path_type: "Dir" | "SymlinkDir" | "File" | "SymlinkFile";
  name: string;
  mtime: number;
  size: number;
}

interface DufsData {
  href: string;
  uri_prefix: string;
  kind: "Index" | "Edit" | "View";
  paths?: PathItem[];
  dir_exists?: boolean;
  editable?: boolean;
}

const VIDEOJS_VERSION = "10.10.0";
const VIDEOJS_CDN_BASES = [
  `https://cdn.jsdelivr.net/npm/@videojs/cdn@${VIDEOJS_VERSION}/`,
  `https://unpkg.com/@videojs/cdn@${VIDEOJS_VERSION}/`,
];
const VIDEOJS_LOAD_TIMEOUT_MS = 15_000;

const PARAMS = Object.fromEntries(new URLSearchParams(window.location.search).entries());
const videoJsLoads = new Map<string, Promise<void>>();
let lastVideoJsBase: string | null = null;

window.addEventListener("error", (event) => {
  log.error("app", "window error", {
    message: event.message,
    source: event.filename,
    line: event.lineno,
    column: event.colno,
    error: event.error,
  });
});
window.addEventListener("unhandledrejection", (event) => {
  log.error("app", "unhandled rejection", { reason: event.reason });
});

const MEDIA_EVENT_NAMES = [
  "loadstart",
  "loadedmetadata",
  "loadeddata",
  "durationchange",
  "canplay",
  "canplaythrough",
  "playing",
  "pause",
  "waiting",
  "stalled",
  "seeking",
  "seeked",
  "ended",
  "emptied",
  "abort",
  "error",
  "ratechange",
];

function mediaSnapshot(media: HTMLMediaElement): Record<string, unknown> {
  const buffered: [number, number][] = [];
  for (let i = 0; i < media.buffered.length; i++) {
    buffered.push([
      Number(media.buffered.start(i).toFixed(3)),
      Number(media.buffered.end(i).toFixed(3)),
    ]);
  }
  const seekable: [number, number][] = [];
  for (let i = 0; i < media.seekable.length; i++) {
    seekable.push([
      Number(media.seekable.start(i).toFixed(3)),
      Number(media.seekable.end(i).toFixed(3)),
    ]);
  }
  return {
    currentTime: Number(media.currentTime.toFixed(3)),
    duration: Number.isFinite(media.duration) ? Number(media.duration.toFixed(3)) : String(media.duration),
    paused: media.paused,
    ended: media.ended,
    readyState: media.readyState,
    networkState: media.networkState,
    playbackRate: media.playbackRate,
    buffered,
    seekable,
    error: mediaErrorInfo(media),
  };
}

function attachMediaLogging(media: HTMLMediaElement, label: string): void {
  for (const eventName of MEDIA_EVENT_NAMES) {
    media.addEventListener(eventName, () => {
      const snapshot = mediaSnapshot(media);
      if (eventName === "error") log.error("media", `${label} event: ${eventName}`, snapshot);
      else if (eventName === "stalled" || eventName === "waiting") {
        log.warn("media", `${label} event: ${eventName}`, snapshot);
      } else {
        log.debug("media", `${label} event: ${eventName}`, snapshot);
      }
    });
  }
}

function videoJsBaseUrls(): string[] {
  const bases = [...VIDEOJS_CDN_BASES];
  const prefix = document.querySelector<HTMLMetaElement>('meta[name="dufs-assets-prefix"]')?.content;
  if (prefix) {
    try {
      bases.push(new URL("videojs/", new URL(prefix, window.location.href)).href);
    } catch {
      // Ignore an invalid prefix and keep the CDN candidates.
    }
  }
  if (lastVideoJsBase) {
    const index = bases.indexOf(lastVideoJsBase);
    if (index > 0) bases.unshift(...bases.splice(index, 1));
  }
  return bases;
}

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

function baseUrl(): string {
  return window.location.href.split(/[?#]/)[0];
}

function newUrl(name: string): string {
  let url = baseUrl();
  if (!url.endsWith("/")) url += "/";
  return url + name.split("/").map(encodeURIComponent).join("/");
}

function isDir(item: PathItem): boolean {
  return item.path_type.endsWith("Dir");
}

function renderBreadcrumb(data: DufsData): void {
  const $breadcrumb = document.querySelector<HTMLElement>(".breadcrumb");
  if (!$breadcrumb) return;
  $breadcrumb.replaceChildren();

  const parts = data.href === "/" ? [""] : data.href.split("/");
  let path = data.uri_prefix || "/";

  parts.forEach((name, index) => {
    if (index > 0) {
      if (!path.endsWith("/")) path += "/";
      path += encodeURIComponent(name);
    }

    if (index === 0) {
      const $link = document.createElement("a");
      $link.href = path;
      $link.textContent = "Root";
      $breadcrumb.append($link);
    } else if (index === parts.length - 1) {
      const $current = document.createElement("strong");
      $current.textContent = name;
      $breadcrumb.append($current);
    } else {
      const $link = document.createElement("a");
      $link.href = path;
      $link.textContent = name;
      $breadcrumb.append($link);
    }

    if (index !== parts.length - 1) {
      const $separator = document.createElement("span");
      $separator.className = "separator";
      $separator.textContent = "/";
      $breadcrumb.append($separator);
    }
  });
}

function renderEmpty($parent: HTMLElement, text: string): void {
  const $empty = document.createElement("p");
  $empty.className = "empty";
  $empty.textContent = text;
  $parent.append($empty);
}

function renderIndex(data: DufsData): void {
  document.title = `Index of ${data.href} - Dufs`;
  const $app = requireElement<HTMLElement>("app");
  $app.replaceChildren();

  const paths = data.paths ?? [];
  log.info("index", "render file list", {
    href: data.href,
    uriPrefix: data.uri_prefix,
    count: paths.length,
    query: PARAMS.q ?? null,
  });
  if (paths.length === 0) {
    renderEmpty($app, PARAMS.q ? "No results" : "Empty folder");
    return;
  }

  const $table = document.createElement("table");
  $table.className = "files";

  const $thead = document.createElement("thead");
  $thead.innerHTML = `
    <tr>
      <th class="name">Name</th>
      <th class="mtime">Last Modified</th>
      <th class="size">Size</th>
      <th class="actions">Actions</th>
    </tr>`;
  $table.append($thead);

  const $tbody = document.createElement("tbody");
  for (const item of paths) {
    const dir = isDir(item);
    const url = newUrl(item.name) + (dir ? "/" : "");
    const $row = document.createElement("tr");

    const $nameCell = document.createElement("td");
    $nameCell.className = "name";
    const $link = document.createElement("a");
    $link.href = url;
    $link.textContent = dir ? `${item.name}/` : item.name;
    if (!dir) {
      $link.target = "_blank";
      $link.rel = "noopener";
    }
    $nameCell.append($link);

    const $mtimeCell = document.createElement("td");
    $mtimeCell.className = "mtime";
    $mtimeCell.textContent = formatMtime(item.mtime);

    const $sizeCell = document.createElement("td");
    $sizeCell.className = "size";
    $sizeCell.textContent = dir
      ? `${item.size} ${item.size === 1 ? "item" : "items"}`
      : formatFileSize(item.size);

    const $actionsCell = document.createElement("td");
    $actionsCell.className = "actions";
    if (!dir && isPlayable(item.name)) {
      const $play = document.createElement("a");
      $play.className = "play-btn";
      $play.href = `${url}?view`;
      $play.textContent = "▶ Play";
      $actionsCell.append($play);
    }

    $row.append($nameCell, $mtimeCell, $sizeCell, $actionsCell);
    $tbody.append($row);
  }
  $table.append($tbody);
  $app.append($table);
}

function loadVideoJsScript(src: string, tag: string): Promise<void> {
  log.debug("videojs", "load script", { src, tag });
  return new Promise<void>((resolve, reject) => {
    const $script = document.createElement("script");
    $script.type = "module";
    $script.src = src;

    const cleanup = () => {
      window.clearTimeout(timer);
      $script.removeEventListener("load", onLoad);
      $script.removeEventListener("error", onError);
    };
    const onLoad = () => {
      log.debug("videojs", "script loaded; waiting for custom element", { src, tag });
      customElements.whenDefined(tag).then(() => {
        cleanup();
        log.debug("videojs", "custom element defined", { tag });
        resolve();
      }, (err) => {
        cleanup();
        log.warn("videojs", "custom element definition failed", { tag, error: err });
        reject(err);
      });
    };
    const onError = () => {
      cleanup();
      $script.remove();
      const error = new Error(`Failed to load ${src}`);
      log.warn("videojs", "script load failed", { src, tag, error });
      reject(error);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      $script.remove();
      const error = new Error(`Timed out loading ${src}`);
      log.warn("videojs", "script load timed out", {
        src,
        tag,
        timeoutMs: VIDEOJS_LOAD_TIMEOUT_MS,
        error,
      });
      reject(error);
    }, VIDEOJS_LOAD_TIMEOUT_MS);

    $script.addEventListener("load", onLoad);
    $script.addEventListener("error", onError);
    document.head.append($script);
  });
}

function loadVideoJs(isAudio: boolean): Promise<void> {
  const tag = isAudio ? "audio-player" : "video-player";
  if (customElements.get(tag)) {
    log.debug("videojs", "custom element already loaded", { tag });
    return Promise.resolve();
  }

  let promise = videoJsLoads.get(tag);
  if (promise) {
    log.debug("videojs", "reusing in-flight load", { tag });
    return promise;
  }

  const file = isAudio ? "audio.js" : "video.js";
  const bases = videoJsBaseUrls();
  log.info("videojs", "loading player", { tag, isAudio, file, candidates: bases });
  const attempt = (async () => {
    const errors: unknown[] = [];
    for (const base of bases) {
      const started = Date.now();
      log.info("videojs", "trying source", { base, file });
      try {
        await loadVideoJsScript(`${base}${file}`, tag);
        lastVideoJsBase = base;
        log.info("videojs", "loaded from source", { base, file, ms: Date.now() - started });
        return;
      } catch (err) {
        log.warn("videojs", "source failed", { base, file, ms: Date.now() - started, error: err });
        errors.push(err);
      }
    }
    log.error("videojs", "all sources failed", { tag, file, errors });
    throw new Error(errors.map(String).join("; "));
  })();
  promise = attempt.catch((err) => {
    videoJsLoads.delete(tag);
    throw err;
  });
  videoJsLoads.set(tag, promise);
  return promise;
}

function createVideoJsPlayer(
  url: string | null,
  isAudio: boolean,
  withAudioTracks: boolean,
): { $player: HTMLElement; $media: HTMLMediaElement; $skin: HTMLElement; audioTracks: MediaAudioTrackList | null } {
  log.debug("media", "create player", { isAudio, url: url ?? "(MediaSource)", withAudioTracks });
  const $player = document.createElement(isAudio ? "audio-player" : "video-player");
  $player.className = `media-player ${isAudio ? "audio" : "video"}`;

  const $skin = document.createElement(isAudio ? "audio-skin" : "video-skin");
  $skin.className = "media-skin";

  const $media = document.createElement(isAudio ? "audio" : "video") as HTMLMediaElement;
  let audioTracks: MediaAudioTrackList | null = null;
  if (withAudioTracks) {
    audioTracks = new MediaAudioTrackList();
    Object.defineProperty($media, "audioTracks", {
      configurable: true,
      enumerable: false,
      value: audioTracks,
    });
    log.debug("audio", "installed audio track list on media element");
  }
  attachMediaLogging($media, isAudio ? "audio" : "video");
  if (url) $media.setAttribute("src", url);
  $media.setAttribute("playsinline", "");
  $media.setAttribute("preload", "metadata");
  if (!isAudio && url) {
    const $fallback = document.createElement("a");
    $fallback.href = url;
    $fallback.textContent = "Open the file directly";
    $media.append($fallback);
  }

  $skin.append($media);
  $player.append($skin);
  return { $player, $media, $skin, audioTracks };
}

function watchAudioTrackMenu($skin: HTMLElement, audioTracks: MediaAudioTrackList): void {
  const shadow = $skin.shadowRoot;
  if (!shadow) {
    log.warn("audio", "video skin shadow root unavailable; audio menu cannot be decorated");
    return;
  }
  const apply = () => {
    for (const item of shadow.querySelectorAll<HTMLElement>(
      "media-audio-track-radio-group media-menu-radio-item",
    )) {
      const id = item.getAttribute("data-track");
      if (!id) continue;
      const supported = audioTracks.isSupported(id);
      if (supported) {
        if (item.hasAttribute("data-unsupported")) {
          item.removeAttribute("data-unsupported");
          item.removeAttribute("aria-disabled");
          item.removeAttribute("title");
          item.style.removeProperty("opacity");
          item.style.removeProperty("cursor");
        }
        continue;
      }
      // Video.js resets the custom element's `disabled` property on every
      // radio-group sync, so keep the visual and ARIA state on the element and
      // veto activation in the capture-phase click handler below.
      item.setAttribute("data-unsupported", "");
      if (item.getAttribute("aria-disabled") !== "true") item.setAttribute("aria-disabled", "true");
      item.setAttribute("title", "Unsupported audio codec");
      item.style.opacity = "0.5";
      item.style.cursor = "not-allowed";
    }
  };
  let applyQueued = false;
  const scheduleApply = () => {
    if (applyQueued) return;
    applyQueued = true;
    requestAnimationFrame(() => {
      applyQueued = false;
      apply();
    });
  };
  shadow.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest("media-audio-track-radio-group media-menu-radio-item");
      if (!item) return;
      const id = item.getAttribute("data-track");
      if (id && !audioTracks.isSupported(id)) {
        log.debug("audio", "blocked click on unsupported audio track", { id });
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  const observer = new MutationObserver(scheduleApply);
  observer.observe(shadow, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-disabled"],
  });
  audioTracks.addEventListener("change", scheduleApply);
  apply();
  log.debug("audio", "watching audio track menu for unsupported entries");
}

async function renderView(data: DufsData): Promise<void> {
  document.title = `View ${data.href} - Dufs`;
  const $app = requireElement<HTMLElement>("app");
  $app.replaceChildren();

  const url = baseUrl();
  const $view = document.createElement("section");
  $view.className = "view-page";

  const $back = document.createElement("a");
  $back.className = "back";
  $back.href = new URL("./", url).href;
  $back.textContent = "← Back to file list";
  $view.append($back);
  $app.append($view);

  const ext = extName(baseName(url));
  const isAudio = AUDIO_EXTENSIONS.includes(ext);
  const isVideo = VIDEO_EXTENSIONS.includes(ext);
  log.info("view", "render view", {
    url,
    ext,
    isAudio,
    isVideo,
    dataHref: data.href,
    dataKind: data.kind,
  });

  if (!isAudio && !isVideo) {
    log.info("view", "file is not a media file", { url, ext });
    renderEmpty($view, "This file is not a media file.");
    const $download = document.createElement("a");
    $download.href = url;
    $download.textContent = "Open the file directly";
    $view.append($download);
    return;
  }

  const $status = document.createElement("p");
  $status.className = "message";
  $status.textContent = "Loading Video.js…";
  $view.append($status);

  try {
    await loadVideoJs(isAudio);
  } catch (err) {
    log.error("view", "failed to load Video.js from all sources", { error: err });
    $status.textContent = "Failed to load Video.js from all sources.";
    return;
  }

  const isMatroska = ext === ".mkv" || ext === ".mka";
  const { $player, $media, $skin, audioTracks } = createVideoJsPlayer(
    isMatroska ? null : url,
    isAudio,
    isMatroska,
  );
  if (!isMatroska) $status.remove();
  $view.append($player);
  if (audioTracks) watchAudioTrackMenu($skin, audioTracks);

  const $hint = document.createElement("p");
  $hint.className = "hint";
  $hint.textContent = "If playback fails, the browser may not support this file's container or codec. ";
  const $download = document.createElement("a");
  $download.href = url;
  $download.textContent = "Download the file";
  $hint.append($download, ".");
  $view.append($hint);

  if (isMatroska) {
    log.info("view", "starting Matroska remux path", { url, isAudio, ext });
    const setStatus = (text: string | null) => {
      log.debug("view", "status update", { text });
      if (text === null) {
        $status.classList.add("hidden");
        return;
      }
      $status.classList.remove("hidden");
      $status.replaceChildren(document.createTextNode(text));
    };
    void startMatroskaPlayback($media, url, {
      onStatus: setStatus,
      onAudioTracks: (info) => {
        log.info("audio", "audio tracks published to player", {
          count: info.options.length,
          selectedId: info.selectedId,
          options: info.options,
        });
        if (!audioTracks) {
          log.warn("audio", "no audio track list installed");
          return;
        }
        audioTracks.setTracks(info.options, info.selectedId, info.select);
      },
    }).catch((err) => {
      log.error("view", "Matroska playback failed", {
        url,
        error: formatError(err),
        rawError: err,
      });
      setStatus(`Cannot play this Matroska file: ${formatError(err)}. `);
      $status.append($download.cloneNode(true));
    });
  } else {
    log.info("view", "using native media playback", { url, isAudio, ext });
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const record = err as { name?: string; errno?: number; message?: string };
    if (record.message) return record.message;
    if (record.name && record.errno !== undefined) return `${record.name} (errno ${record.errno})`;
    if (record.name) return record.name;
  }
  return String(err);
}

function renderUnsupported(data: DufsData): void {
  document.title = `${data.kind} ${data.href} - Dufs`;
  log.info("app", "render unsupported page kind", { kind: data.kind, href: data.href });
  const $app = requireElement<HTMLElement>("app");
  $app.replaceChildren();
  renderEmpty($app, "This read-only frontend only renders the file list and view pages.");
}

async function initialize(): Promise<void> {
  const $template = requireElement<HTMLTemplateElement>("index-data");
  const data = JSON.parse(decodeBase64($template.innerHTML)) as DufsData;
  log.info("app", "initialize", {
    pageUrl: window.location.href,
    dataKind: data.kind,
    dataHref: data.href,
    uriPrefix: data.uri_prefix,
    pathCount: data.paths?.length ?? 0,
    params: PARAMS,
    userAgent: navigator.userAgent,
    assetsPrefix: document.querySelector<HTMLMetaElement>('meta[name="dufs-assets-prefix"]')?.content ?? "",
    logLevel: log.getLevel(),
  });
  renderBreadcrumb(data);

  if (data.kind === "Index") {
    renderIndex(data);
  } else if (data.kind === "View") {
    await renderView(data);
  } else {
    renderUnsupported(data);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void initialize(); }, { once: true });
} else {
  void initialize();
}
