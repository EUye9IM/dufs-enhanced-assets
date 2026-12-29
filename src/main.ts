import { startMatroskaPlayback } from "./remuxPlayer.ts";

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

const VIDEO_EXTENSIONS = [
  ".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".flv",
  ".ts", ".m2ts", ".mpg", ".mpeg", ".rmvb", ".rm", ".3gp", ".ogv",
];

const AUDIO_EXTENSIONS = [
  ".mp3", ".flac", ".m4a", ".m4b", ".aac", ".ogg", ".oga", ".opus",
  ".wav", ".wma", ".mka",
];

const VIDEOJS_CDN = "https://cdn.jsdelivr.net/npm/@videojs/cdn@10.10.0/";

const PARAMS = Object.fromEntries(new URLSearchParams(window.location.search).entries());
const videoJsLoads = new Map<string, Promise<void>>();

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

function baseName(url: string): string {
  const parts = url.split("/").filter((part) => part.length > 0);
  return decodeURIComponent(parts[parts.length - 1] ?? "");
}

function extName(filename: string): string {
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex === -1 || dotIndex === 0 || dotIndex === filename.length - 1) return "";
  return filename.substring(dotIndex).toLowerCase();
}

function isDir(item: PathItem): boolean {
  return item.path_type.endsWith("Dir");
}

function isPlayable(name: string): boolean {
  const ext = extName(name);
  return VIDEO_EXTENSIONS.includes(ext) || AUDIO_EXTENSIONS.includes(ext);
}

function formatMtime(mtime: number): string {
  if (!mtime) return "";
  const date = new Date(mtime);
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatFileSize(size: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)));
  const value = size / 1024 ** index;
  return index === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[index]}`;
}

function decodeBase64(base64String: string): string {
  const binary = atob(base64String);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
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

function loadVideoJs(isAudio: boolean): Promise<void> {
  const tag = isAudio ? "audio-player" : "video-player";
  if (customElements.get(tag)) return Promise.resolve();

  const src = `${VIDEOJS_CDN}${isAudio ? "audio.js" : "video.js"}`;
  let promise = videoJsLoads.get(src);
  if (promise) return promise;

  promise = new Promise<void>((resolve, reject) => {
    const $script = document.createElement("script");
    $script.type = "module";
    $script.src = src;
    $script.addEventListener("load", () => {
      customElements.whenDefined(tag).then(() => resolve(), reject);
    }, { once: true });
    $script.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
    document.head.append($script);
  });
  videoJsLoads.set(src, promise);
  return promise;
}

function createVideoJsPlayer(url: string | null, isAudio: boolean): { $player: HTMLElement; $media: HTMLMediaElement } {
  const $player = document.createElement(isAudio ? "audio-player" : "video-player");
  $player.className = `media-player ${isAudio ? "audio" : "video"}`;

  const $skin = document.createElement(isAudio ? "audio-skin" : "video-skin");
  $skin.className = "media-skin";

  const $media = document.createElement(isAudio ? "audio" : "video") as HTMLMediaElement;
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
  return { $player, $media };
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

  if (!isAudio && !isVideo) {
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
    console.error(err);
    $status.textContent = "Failed to load Video.js from the CDN.";
    return;
  }

  const isMatroska = ext === ".mkv" || ext === ".mka";
  const { $player, $media } = createVideoJsPlayer(isMatroska ? null : url, isAudio);
  if (!isMatroska) $status.remove();
  $view.append($player);

  const $hint = document.createElement("p");
  $hint.className = "hint";
  $hint.textContent = "If playback fails, the browser may not support this file's container or codec. ";
  const $download = document.createElement("a");
  $download.href = url;
  $download.textContent = "Download the file";
  $hint.append($download, ".");
  $view.append($hint);

  if (isMatroska) {
    const setStatus = (text: string | null) => {
      if (text === null) {
        $status.classList.add("hidden");
        return;
      }
      $status.classList.remove("hidden");
      $status.replaceChildren(document.createTextNode(text));
    };
    void startMatroskaPlayback($media, url, { onStatus: setStatus }).catch((err) => {
      console.error(err);
      setStatus(`Cannot play this Matroska file: ${err instanceof Error ? err.message : String(err)}. `);
      $status.append($download.cloneNode(true));
    });
  }
}

function renderUnsupported(data: DufsData): void {
  document.title = `${data.kind} ${data.href} - Dufs`;
  const $app = requireElement<HTMLElement>("app");
  $app.replaceChildren();
  renderEmpty($app, "This read-only frontend only renders the file list and view pages.");
}

async function initialize(): Promise<void> {
  const $template = requireElement<HTMLTemplateElement>("index-data");
  const data = JSON.parse(decodeBase64($template.innerHTML)) as DufsData;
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
