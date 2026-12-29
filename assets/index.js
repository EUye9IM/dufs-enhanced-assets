/**
 * @typedef {object} PathItem
 * @property {"Dir"|"SymlinkDir"|"File"|"SymlinkFile"} path_type
 * @property {string} name
 * @property {number} mtime
 * @property {number} size
 */

/**
 * @typedef {object} DATA
 * @property {string} href
 * @property {string} uri_prefix
 * @property {"Index" | "Edit" | "View"} kind
 * @property {PathItem[]} paths
 * @property {boolean} allow_upload
 * @property {boolean} allow_delete
 * @property {boolean} allow_search
 * @property {boolean} allow_archive
 * @property {boolean} auth
 * @property {string} user
 * @property {boolean} dir_exists
 * @property {string} editable
 */

var DUFS_MAX_UPLOADINGS = 1;

/**
 * @type {DATA} DATA
 */
var DATA;

/**
 * @type {string}
 */
var DIR_EMPTY_NOTE;

/**
 * @type {PARAMS}
 * @typedef {object} PARAMS
 * @property {string} q
 * @property {string} sort
 * @property {string} order
 */
const PARAMS = Object.fromEntries(new URLSearchParams(window.location.search).entries());

const IFRAME_FORMATS = [
  ".pdf",
  ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".svg",
  ".mp4", ".mov", ".avi", ".wmv", ".flv", ".webm",
];

// Formats that may require movi-player (ffmpeg-wasm) to decode. Only used to decide whether the
// Play action is shown and whether ?view mounts the player; it never selects a decoder — the
// player probes the bytes. Every extension below was measured to load in the bundled build, so
// the lists describe what the player accepts, not what a container "should" contain: .aiff is
// not listed because movi rejects it, while .wma and .mka work.
const MEDIA_VIDEO_FORMATS = [
  ".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi", ".wmv", ".flv",
  ".ts", ".m2ts", ".mpg", ".mpeg", ".rmvb", ".rm", ".3gp", ".ogv",
];

const MEDIA_AUDIO_FORMATS = [
  ".mp3", ".flac", ".m4a", ".m4b", ".aac", ".ogg", ".oga", ".opus",
  ".wav", ".wma", ".mka",
];

const MEDIA_FORMATS = [...MEDIA_VIDEO_FORMATS, ...MEDIA_AUDIO_FORMATS];

const MOVI_SCRIPT = "movi.js";
const MOVI_ELEMENT = "movi-player";
// Versioned directory under assets/ that holds jassub + its wasm/worker.
const JASSUB_DIR = "jassub/2.5.38/";
const TRUST_PROBE = "trust/probe-sw.js";

const MAX_SUBPATHS_COUNT = 1000;

const ICONS = {
  dir: `<svg height="16" viewBox="0 0 14 16" width="14"><path fill-rule="evenodd" d="M13 4H7V3c0-.66-.31-1-1-1H1c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1V5c0-.55-.45-1-1-1zM6 4H1V3h5v1z"></path></svg>`,
  symlinkFile: `<svg height="16" viewBox="0 0 12 16" width="12"><path fill-rule="evenodd" d="M8.5 1H1c-.55 0-1 .45-1 1v12c0 .55.45 1 1 1h10c.55 0 1-.45 1-1V4.5L8.5 1zM11 14H1V2h7l3 3v9zM6 4.5l4 3-4 3v-2c-.98-.02-1.84.22-2.55.7-.71.48-1.19 1.25-1.45 2.3.02-1.64.39-2.88 1.13-3.73.73-.84 1.69-1.27 2.88-1.27v-2H6z"></path></svg>`,
  symlinkDir: `<svg height="16" viewBox="0 0 14 16" width="14"><path fill-rule="evenodd" d="M13 4H7V3c0-.66-.31-1-1-1H1c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1V5c0-.55-.45-1-1-1zM1 3h5v1H1V3zm6 9v-2c-.98-.02-1.84.22-2.55.7-.71.48-1.19 1.25-1.45 2.3.02-1.64.39-2.88 1.13-3.73C4.86 8.43 5.82 8 7.01 8V6l4 3-4 3H7z"></path></svg>`,
  file: `<svg height="16" viewBox="0 0 12 16" width="12"><path fill-rule="evenodd" d="M6 5H2V4h4v1zM2 8h7V7H2v1zm0 2h7V9H2v1zm0 2h7v-1H2v1zm10-7.5V14c0 .55-.45 1-1 1H1c-.55 0-1-.45-1-1V2c0-.55.45-1 1-1h7.5L12 4.5zM11 5L8 2H1v12h10V5z"></path></svg>`,
  download: `<svg width="16" height="16" viewBox="0 0 16 16"><path d="M.5 9.9a.5.5 0 0 1 .5.5v2.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2.5a.5.5 0 0 1 1 0v2.5a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2v-2.5a.5.5 0 0 1 .5-.5z"/><path d="M7.646 11.854a.5.5 0 0 0 .708 0l3-3a.5.5 0 0 0-.708-.708L8.5 10.293V1.5a.5.5 0 0 0-1 0v8.793L5.354 8.146a.5.5 0 1 0-.708.708l3 3z"/></svg>`,
  move: `<svg width="16" height="16" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M1.5 1.5A.5.5 0 0 0 1 2v4.8a2.5 2.5 0 0 0 2.5 2.5h9.793l-3.347 3.346a.5.5 0 0 0 .708.708l4.2-4.2a.5.5 0 0 0 0-.708l-4-4a.5.5 0 0 0-.708.708L13.293 8.3H3.5A1.5 1.5 0 0 1 2 6.8V2a.5.5 0 0 0-.5-.5z"/></svg>`,
  edit: `<svg width="16" height="16" viewBox="0 0 16 16"><path d="M12.146.146a.5.5 0 0 1 .708 0l3 3a.5.5 0 0 1 0 .708l-10 10a.5.5 0 0 1-.168.11l-5 2a.5.5 0 0 1-.65-.65l2-5a.5.5 0 0 1 .11-.168l10-10zM11.207 2.5 13.5 4.793 14.793 3.5 12.5 1.207 11.207 2.5zm1.586 3L10.5 3.207 4 9.707V10h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.293l6.5-6.5zm-9.761 5.175-.106.106-1.528 3.821 3.821-1.528.106-.106A.5.5 0 0 1 5 12.5V12h-.5a.5.5 0 0 1-.5-.5V11h-.5a.5.5 0 0 1-.468-.325z"/></svg>`,
  delete: `<svg width="16" height="16" viewBox="0 0 16 16"><path d="M6.854 7.146a.5.5 0 1 0-.708.708L7.293 9l-1.147 1.146a.5.5 0 0 0 .708.708L8 9.707l1.146 1.147a.5.5 0 0 0 .708-.708L8.707 9l1.147-1.146a.5.5 0 0 0-.708-.708L8 8.293 6.854 7.146z"/><path d="M14 14V4.5L9.5 0H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2zM9.5 3A1.5 1.5 0 0 0 11 4.5h2V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1h5.5v2z"/></svg>`,
  view: `<svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 0a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V2a2 2 0 0 0-2-2zm0 1h8a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1"/></svg>`,
  play: `<svg width="16" height="16" viewBox="0 0 16 16"><path d="M4 0a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V2a2 2 0 0 0-2-2zm0 1h8a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1"/><path d="M6.6 4.7a.6.6 0 0 1 .92-.5l4.1 3.3a.6.6 0 0 1 0 .96l-4.1 3.3a.6.6 0 0 1-.92-.5z"/></svg>`,
}

/**
 * @type Map<string, Uploader>
 */
const failUploaders = new Map();

/**
 * @type Element
 */
let $pathsTable;
/**
 * @type Element
 */
let $pathsTableHead;
/**
 * @type Element
 */
let $pathsTableBody;
/**
 * @type Element
 */
let $uploadersTable;
/**
 * @type Element
 */
let $emptyFolder;
/**
 * @type Element
 */
let $editor;
/**
 * @type Element
 */
let $loginBtn;
/**
 * @type Element
 */
let $logoutBtn;
/**
 * @type Element
 */
let $userName;

// manage unload event to prevent leaving with uploads in progress
const beforeUnloadHandler = (event) => {
  if (Uploader.queues.length > 0 || Uploader.runnings > 0) {
    event.preventDefault();
    event.returnValue = '';
    return ''; // for some browsers
  }
};

async function initialize() {
  const $indexData = document.getElementById('index-data');
  if (!$indexData) {
    alert("No data");
    return;
  }

  DATA = JSON.parse(decodeBase64($indexData.innerHTML));
  DIR_EMPTY_NOTE = PARAMS.q ? 'No results' : DATA.dir_exists ? 'Empty folder' : 'Folder will be created when a file is uploaded';

  await ready();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize, {
    once: true,
  });
} else {
  queueMicrotask(initialize);
}

async function ready() {
  $pathsTable = document.querySelector(".paths-table");
  $pathsTableHead = document.querySelector(".paths-table thead");
  $pathsTableBody = document.querySelector(".paths-table tbody");
  $uploadersTable = document.querySelector(".uploaders-table");
  $emptyFolder = document.querySelector(".empty-folder");
  $editor = document.querySelector(".editor");
  $loginBtn = document.querySelector(".login-btn");
  $logoutBtn = document.querySelector(".logout-btn");
  $userName = document.querySelector(".user-name");

  window.addEventListener('beforeunload', beforeUnloadHandler);

  addBreadcrumb(DATA.href, DATA.uri_prefix);

  if (DATA.kind === "Index") {
    if (PARAMS.play !== undefined) {
      document.title = `Play ${DATA.href} - Dufs`;
      document.querySelector(".playlist-page").classList.remove("hidden");
      await setupPlaylistPage();
    } else {
      document.title = `Index of ${DATA.href} - Dufs`;
      document.querySelector(".index-page").classList.remove("hidden");
      await setupIndexPage();
    }
  } else if (DATA.kind === "Edit") {
    document.title = `Edit ${DATA.href} - Dufs`;
    document.querySelector(".editor-page").classList.remove("hidden");

    await setupEditorPage();
  } else if (DATA.kind === "View") {
    document.title = `View ${DATA.href} - Dufs`;
    document.querySelector(".editor-page").classList.remove("hidden");

    await setupEditorPage();
  }
}

class Uploader {
  /**
   *
   * @param {File} file
   * @param {string[]} pathParts
   */
  constructor(file, pathParts) {
    /**
     * @type Element
     */
    this.$status = null;
    /**
     * @type Element
     */
    this.$size = null;
    /**
     * @type Element
     */
    this.$percent = null;
    /**
     * @type Element
     */
    this.$speed = null;
    /**
     * @type Element
     */
    this.$eta = null;
    // speed ring buffer, mirrors curl's progress meter (6 records, one per
    // second, giving a 5-second window) so the displayed speed stays stable
    this.startTime = 0;
    this.speedRecords = 0;
    this.speedAmounts = [];
    this.speedTimes = [];
    this.currentSpeed = 0;
    this.uploadOffset = 0;
    this.lastUptime = 0;
    this.name = [...pathParts, file.name].join("/");
    this.idx = Uploader.globalIdx++;
    this.file = file;
    this.url = newUrl(this.name);
  }

  upload() {
    const { idx, name, url } = this;
    const encodedName = encodedStr(name);
    $uploadersTable.insertAdjacentHTML("beforeend", `
  <tr id="upload${idx}" class="uploader">
    <td class="path cell-icon">
      ${getPathSvg()}
    </td>
    <td class="path cell-name">
      <a href="${url}">${encodedName}</a>
    </td>
    <td class="cell-status" id="uploadStatus${idx}"></td>
    <td class="cell-size" id="uploadSize${idx}"></td>
    <td class="cell-percent" id="uploadPercent${idx}"></td>
    <td class="cell-speed" id="uploadSpeed${idx}"></td>
    <td class="cell-eta" id="uploadEta${idx}"></td>
  </tr>`);
    $uploadersTable.classList.remove("hidden");
    $emptyFolder.classList.add("hidden");
    this.$status = document.getElementById(`uploadStatus${idx}`);
    this.$percent = document.getElementById(`uploadPercent${idx}`);
    this.$size = document.getElementById(`uploadSize${idx}`);
    this.$speed = document.getElementById(`uploadSpeed${idx}`);
    this.$eta = document.getElementById(`uploadEta${idx}`);
    this.$status.textContent = "-";
    this.$percent.textContent = formatPercent(0);
    this.$size.textContent = formatUploadSize(0, this.file.size);
    this.$status.addEventListener("click", e => {
      const nodeId = e.target.id;
      const matches = /^retry(\d+)$/.exec(nodeId);
      if (matches) {
        const id = parseInt(matches[1]);
        let uploader = failUploaders.get(id);
        if (uploader) uploader.retry();
      }
    });
    Uploader.queues.push(this);
    Uploader.runQueue();
  }

  ajax() {
    const { url } = this;

    this.startTime = Date.now();
    this.lastUptime = this.startTime;
    this.speedRecords = 1;
    this.speedAmounts = [0];
    this.speedTimes = [0];
    this.currentSpeed = 0;
    this.$status.textContent = "↑";

    const ajax = new XMLHttpRequest();
    ajax.upload.addEventListener("progress", e => this.progress(e), false);
    ajax.addEventListener("readystatechange", () => {
      if (ajax.readyState === 4) {
        if (ajax.status >= 200 && ajax.status < 300) {
          this.complete();
        } else {
          if (ajax.status != 0) {
            this.fail(`${ajax.status} ${ajax.statusText}`);
          }
        }
      }
    })
    ajax.addEventListener("error", () => this.fail(), false);
    ajax.addEventListener("abort", () => this.fail(), false);
    if (this.uploadOffset > 0) {
      ajax.open("PATCH", url);
      ajax.setRequestHeader("X-Update-Range", "append");
      ajax.send(this.file.slice(this.uploadOffset));
    } else {
      ajax.open("PUT", url);
      ajax.send(this.file);
      // setTimeout(() => ajax.abort(), 3000);
    }
  }

  async retry() {
    const { url } = this;
    let res = await fetch(url, {
      method: "HEAD",
    });
    let uploadOffset = 0;
    if (res.status == 200) {
      let value = res.headers.get("content-length");
      uploadOffset = parseInt(value) || 0;
    }
    this.uploadOffset = uploadOffset;
    this.ajax();
  }

  progress(event) {
    const now = Date.now();
    this.calcSpeed(now - this.startTime, event.loaded);
    if (now - this.lastUptime < 300) return; // throttle update for safari
    this.lastUptime = now;
    const uploadedSize = event.loaded + this.uploadOffset;
    const [speedValue, speedUnit] = formatFileSize(this.currentSpeed);
    this.$status.textContent = "↑";
    this.$percent.textContent = formatPercent((uploadedSize / this.file.size) * 100);
    this.$size.textContent = formatUploadSize(uploadedSize, this.file.size);
    this.$speed.textContent = `${speedValue} ${speedUnit}/s`;
    this.$eta.textContent = formatDuration(this.currentSpeed > 0 ? (event.total - event.loaded) / this.currentSpeed : Infinity);
  }

  /**
   * Update the smoothed speed using curl's progress meter algorithm: keep a
   * 6-record ring buffer (one record per second, a 5-second window), add a
   * record at most once per second, and average over the buffered window.
   * @param {number} elapsed milliseconds since the transfer started
   * @param {number} amount bytes transferred so far
   */
  calcSpeed(elapsed, amount) {
    const records = 6;
    const iNext = this.speedRecords % records;
    let iLatest = iNext > 0 ? iNext - 1 : records - 1;
    if (elapsed - this.speedTimes[iLatest] < 1000) return;
    this.speedRecords++;
    iLatest = iNext;
    this.speedAmounts[iLatest] = amount;
    this.speedTimes[iLatest] = elapsed;
    const iOldest = this.speedRecords < records ? 0 : (iLatest + 1) % records;
    const duration = this.speedTimes[iLatest] - this.speedTimes[iOldest];
    const delta = this.speedAmounts[iLatest] - this.speedAmounts[iOldest];
    this.currentSpeed = duration > 0 ? delta / duration * 1000 : 0;
  }

  complete() {
    this.$status.textContent = "✓";
    this.$percent.textContent = formatPercent(100);
    this.$size.textContent = formatUploadSize(this.file.size, this.file.size);
    this.$speed.textContent = "";
    this.$eta.textContent = "";
    failUploaders.delete(this.idx);
    Uploader.runnings--;
    Uploader.runQueue();
  }

  fail(reason = "") {
    this.$status.innerHTML = `<span title="${reason}">✗</span><span class="retry-btn" id="retry${this.idx}" title="Retry">↻</span>`;
    this.$speed.textContent = "";
    this.$eta.textContent = "";
    failUploaders.set(this.idx, this);
    Uploader.runnings--;
    Uploader.runQueue();
  }
}

Uploader.globalIdx = 0;

Uploader.runnings = 0;

Uploader.auth = false;

/**
 * @type Uploader[]
 */
Uploader.queues = [];


Uploader.runQueue = async () => {
  if (Uploader.runnings >= DUFS_MAX_UPLOADINGS) return;
  if (Uploader.queues.length == 0) return;
  Uploader.runnings++;
  let uploader = Uploader.queues.shift();
  if (!Uploader.auth) {
    Uploader.auth = true;
    try {
      await checkAuth();
    } catch {
      Uploader.auth = false;
    }
  }
  uploader.ajax();
}

/**
 * Add breadcrumb
 * @param {string} href
 * @param {string} uri_prefix
 */
function addBreadcrumb(href, uri_prefix) {
  const $breadcrumb = document.querySelector(".breadcrumb");
  let parts = [];
  if (href === "/") {
    parts = [""];
  } else {
    parts = href.split("/");
  }
  const len = parts.length;
  let path = uri_prefix;
  for (let i = 0; i < len; i++) {
    const name = parts[i];
    if (i > 0) {
      if (!path.endsWith("/")) {
        path += "/";
      }
      path += encodeURIComponent(name);
    }
    const encodedName = encodedStr(name);
    if (i === 0) {
      $breadcrumb.insertAdjacentHTML("beforeend", `<a href="${path}" title="Root"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M6.5 14.5v-3.505c0-.245.25-.495.5-.495h2c.25 0 .5.25.5.5v3.5a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.146-.354L13 5.793V2.5a.5.5 0 0 0-.5-.5h-1a.5.5 0 0 0-.5.5v1.293L8.354 1.146a.5.5 0 0 0-.708 0l-6 6A.5.5 0 0 0 1.5 7.5v7a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5z"/></svg></a>`);
    } else if (i === len - 1) {
      $breadcrumb.insertAdjacentHTML("beforeend", `<b>${encodedName}</b>`);
    } else {
      $breadcrumb.insertAdjacentHTML("beforeend", `<a href="${path}">${encodedName}</a>`);
    }
    if (i !== len - 1) {
      $breadcrumb.insertAdjacentHTML("beforeend", `<span class="separator">/</span>`);
    }
  }
}

async function setupIndexPage() {
  if (DATA.allow_archive) {
    const $download = document.querySelector(".download");
    $download.href = baseUrl() + "?zip";
    $download.title = "Download folder as a .zip file";
    $download.classList.add("dlwt");
    $download.classList.remove("hidden");
  }

  if (DATA.allow_upload) {
    setupDropzone();
    setupUploadFile();
    setupNewFolder();
    setupNewFile();
  }

  if (DATA.auth) {
    await setupAuth();
  }

  if (DATA.allow_search) {
    setupSearch();
  }

  setupPlayAllButton();
  renderPathsTableHead();
  renderPathsTableBody();

  if (DATA.user) {
    setupDownloadWithToken();
  }
}

function setupPlayAllButton() {
  const $playAll = document.querySelector(".play-all");
  if (!$playAll || !DATA.paths || DATA.paths.length === 0) return;
  const qs = new URLSearchParams();
  if (PARAMS.q) qs.set("q", PARAMS.q);
  if (PARAMS.sort) qs.set("sort", PARAMS.sort);
  if (PARAMS.order) qs.set("order", PARAMS.order);
  qs.set("play", "");
  $playAll.href = "?" + qs.toString();
  $playAll.classList.remove("hidden");
}

function ensureTrailingSlash(url) {
  return url.endsWith("/") ? url : url + "/";
}

function childUrl(dirUrl, name) {
  return ensureTrailingSlash(dirUrl) + name.split("/").map(encodeURIComponent).join("/");
}

function isMediaFileName(name) {
  return MEDIA_FORMATS.includes(extName(name).toLowerCase());
}

function isDirPath(file) {
  return file.path_type.endsWith("Dir");
}

async function fetchDirectoryData(dirUrl) {
  const url = new URL(dirUrl, location.href);
  if (PARAMS.sort) url.searchParams.set("sort", PARAMS.sort);
  if (PARAMS.order) url.searchParams.set("order", PARAMS.order);
  const res = await fetch(url, { headers: { Accept: "text/html" } });
  await assertResOK(res);
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  const $data = doc.getElementById("index-data");
  if (!$data) throw new Error("missing directory data");
  const data = JSON.parse(decodeBase64($data.innerHTML));
  if (data.kind !== "Index") throw new Error("not a directory");
  return data;
}

async function collectPlaylistItems(rootUrl, rootData, onProgress) {
  const items = [];
  const visited = new Set();
  let folders = 0;
  let skipped = 0;

  if (PARAMS.q) {
    // dufs search already returns matching paths recursively (names include subpaths).
    for (const entry of rootData.paths || []) {
      if (!isDirPath(entry) && isMediaFileName(entry.name)) {
        items.push({ src: childUrl(rootUrl, entry.name), title: entry.name });
      }
    }
    return { items, skipped };
  }

  const markVisited = (url) => {
    const key = new URL(url, location.href).pathname.replace(/\/+$/, "/");
    if (visited.has(key)) return false;
    visited.add(key);
    return true;
  };
  markVisited(rootUrl);

  const walk = async (dirUrl, data, prefix) => {
    folders++;
    onProgress?.(folders, items.length);
    for (const entry of data.paths || []) {
      if (entry.path_type === "Dir") {
        const subUrl = ensureTrailingSlash(childUrl(dirUrl, entry.name));
        if (!markVisited(subUrl)) continue;
        try {
          const subData = await fetchDirectoryData(subUrl);
          await walk(subUrl, subData, prefix + entry.name + "/");
        } catch (err) {
          skipped++;
          console.warn(`Cannot read directory ${subUrl}`, err);
        }
      } else if (!isDirPath(entry) && isMediaFileName(entry.name)) {
        items.push({ src: childUrl(dirUrl, entry.name), title: prefix + entry.name });
      }
      // SymlinkDir entries are not followed: dufs can expose a cycle through them.
    }
  };

  await walk(rootUrl, rootData, "");
  return { items, skipped };
}

async function setupPlaylistPage() {
  const $status = document.querySelector(".playlist-status");
  const $panel = document.querySelector(".playlist-panel");
  const $itemsList = document.querySelector(".playlist-items");
  const $position = document.querySelector(".playlist-position");
  const $prev = document.querySelector(".playlist-prev");
  const $next = document.querySelector(".playlist-next");
  const $shuffle = document.querySelector(".playlist-shuffle-input");
  const $back = document.querySelector(".playlist-back");

  document.body.classList.add("has-movi-player");
  $back.href = baseUrl();

  if (DATA.auth) {
    await setupAuth();
  }

  const setStatus = (text) => {
    $status.replaceChildren(document.createTextNode(text));
    $status.classList.remove("hidden");
  };
  const showMessage = (text) => {
    setStatus(text + " ");
    const $link = document.createElement("a");
    $link.href = baseUrl();
    $link.textContent = "Back to file list";
    $status.append($link, ".");
  };

  setStatus("Scanning folders…");
  const rootUrl = ensureTrailingSlash(baseUrl());
  const { items, skipped } = await collectPlaylistItems(rootUrl, DATA, (folders, count) => {
    setStatus(`Scanning folders… ${folders} folder${folders === 1 ? "" : "s"}, ${count} media file${count === 1 ? "" : "s"}`);
  });

  if (items.length === 0) {
    $panel.classList.add("hidden");
    showMessage("No playable media files in this folder.");
    return;
  }

  setStatus("Loading player…");
  try {
    await loadMovi();
  } catch (err) {
    console.error(err);
    $panel.classList.add("hidden");
    showMessage("Failed to load video player. You can still download the files from the file list.");
    return;
  }

  const $player = document.createElement(MOVI_ELEMENT);
  $player.setAttribute("controls", "");
  $player.setAttribute("fastseek", "keys gestures");
  $player.setAttribute("autoplay", "");
  $player.setAttribute("autoadvance", "");
  $player.className = "movi-player";

  let currentSrc = "";
  let currentIndex = -1;
  const failed = new Set();

  const $rows = items.map((item, index) => {
    const $row = document.createElement("li");
    const $btn = document.createElement("button");
    $btn.type = "button";
    $btn.className = "playlist-item";
    $btn.textContent = item.title;
    $btn.title = item.title;
    $btn.addEventListener("click", () => { $player.playItem(index); });
    $row.append($btn);
    $itemsList.append($row);
    return $row;
  });
  if (skipped > 0) {
    $position.title = `${skipped} folder${skipped === 1 ? "" : "s"} could not be read`;
  }

  const updateUi = (index) => {
    currentIndex = Number.isFinite(index) ? index : $player.playlistIndex;
    $position.textContent = `${currentIndex + 1} / ${items.length}`;
    $rows.forEach((row, i) => {
      const active = i === currentIndex;
      row.classList.toggle("active", active);
      row.classList.toggle("failed", failed.has(i));
      const $btn = row.firstElementChild;
      if (active) $btn.setAttribute("aria-current", "true");
      else $btn.removeAttribute("aria-current");
    });
    $prev.disabled = !$player.hasPrevious;
    $next.disabled = !$player.hasNext;
    $shuffle.checked = !!$player.shuffle;
    $rows[currentIndex]?.scrollIntoView?.({ block: "nearest" });
  };

  const clearStatus = () => {
    $status.replaceChildren();
    $status.classList.add("hidden");
  };

  $player.addEventListener("itemchange", (event) => {
    const detail = event.detail || {};
    const item = detail.item || items[detail.index];
    currentSrc = item?.src || "";
    if (isAudioUrl(currentSrc)) {
      $player.setAttribute("audioonly", "");
    } else {
      $player.removeAttribute("audioonly");
    }
    clearStatus();
    updateUi(detail.index);
  });

  $player.addEventListener("playlistend", () => updateUi($player.playlistIndex));
  $player.addEventListener("shufflechange", () => updateUi($player.playlistIndex));
  $player.addEventListener("loadeddata", () => {
    if (failed.delete(currentIndex)) updateUi(currentIndex);
  });
  $player.addEventListener("error", () => {
    const index = $player.playlistIndex;
    if (index >= 0) failed.add(index);
    $status.replaceChildren(document.createTextNode("This file could not be decoded. "));
    const item = items[index];
    if (item) {
      const $download = document.createElement("a");
      $download.href = item.src;
      $download.download = "";
      $download.textContent = "Download";
      $status.append($download, " ");
    }
    if ($player.hasNext) {
      const $nextBtn = document.createElement("button");
      $nextBtn.type = "button";
      $nextBtn.className = "playlist-error-next";
      $nextBtn.textContent = "Next";
      $nextBtn.addEventListener("click", () => { $player.next(); });
      $status.append($nextBtn);
    }
    $status.classList.remove("hidden");
    updateUi(index);
  });

  $prev.addEventListener("click", () => { $player.previous(); });
  $next.addEventListener("click", () => { $player.next(); });
  $shuffle.addEventListener("change", () => {
    $player.shuffle = $shuffle.checked;
    updateUi($player.playlistIndex);
  });

  $status.insertAdjacentElement("afterend", $player);
  $player.playlist = items.map((item) => ({ src: item.src, title: item.title }));
  setupAssSubtitles($player, () => currentSrc);
  addTrustHint($player);
  updateUi($player.playlistIndex);
}

/**
 * Render path table thead
 */
function renderPathsTableHead() {
  const headerItems = [
    {
      name: "name",
      props: `colspan="2"`,
      text: "Name",
    },
    {
      name: "mtime",
      props: ``,
      text: "Last Modified",
    },
    {
      name: "size",
      props: ``,
      text: "Size",
    }
  ];
  $pathsTableHead.insertAdjacentHTML("beforeend", `
    <tr>
      ${headerItems.map(item => {
    let svg = `<svg width="12" height="12" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M11.5 15a.5.5 0 0 0 .5-.5V2.707l3.146 3.147a.5.5 0 0 0 .708-.708l-4-4a.5.5 0 0 0-.708 0l-4 4a.5.5 0 1 0 .708.708L11 2.707V14.5a.5.5 0 0 0 .5.5zm-7-14a.5.5 0 0 1 .5.5v11.793l3.146-3.147a.5.5 0 0 1 .708.708l-4 4a.5.5 0 0 1-.708 0l-4-4a.5.5 0 0 1 .708-.708L4 13.293V1.5a.5.5 0 0 1 .5-.5z"/></svg>`;
    let order = "desc";
    if (PARAMS.sort === item.name) {
      if (PARAMS.order === "desc") {
        order = "asc";
        svg = `<svg width="12" height="12" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M8 1a.5.5 0 0 1 .5.5v11.793l3.146-3.147a.5.5 0 0 1 .708.708l-4 4a.5.5 0 0 1-.708 0l-4-4a.5.5 0 0 1 .708-.708L7.5 13.293V1.5A.5.5 0 0 1 8 1z"/></svg>`
      } else {
        svg = `<svg width="12" height="12" viewBox="0 0 16 16"><path fill-rule="evenodd" d="M8 15a.5.5 0 0 0 .5-.5V2.707l3.146 3.147a.5.5 0 0 0 .708-.708l-4-4a.5.5 0 0 0-.708 0l-4 4a.5.5 0 1 0 .708.708L7.5 2.707V14.5a.5.5 0 0 0 .5.5z"/></svg>`
      }
    }
    const qs = new URLSearchParams({ ...PARAMS, order, sort: item.name }).toString();
    const icon = `<span>${svg}</span>`
    return `<th class="cell-${item.name}" ${item.props}><a href="?${qs}">${item.text}${icon}</a></th>`
  }).join("\n")}
      <th class="cell-actions">Actions</th>
    </tr>
  `);
}

/**
 * Render path table tbody
 */
function renderPathsTableBody() {
  if (DATA.paths && DATA.paths.length > 0) {
    const len = DATA.paths.length;
    if (len > 0) {
      $pathsTable.classList.remove("hidden");
    }
    for (let i = 0; i < len; i++) {
      addPath(DATA.paths[i], i);
    }
  } else {
    $emptyFolder.textContent = DIR_EMPTY_NOTE;
    $emptyFolder.classList.remove("hidden");
  }
}

/**
 * Add pathitem
 * @param {PathItem} file
 * @param {number} index
 */
function addPath(file, index) {
  const encodedName = encodedStr(file.name);
  let url = newUrl(file.name);
  let actionDelete = "";
  let actionDownload = "";
  let actionMove = "";
  let actionEdit = "";
  let actionView = "";
  let actionPlay = "";
  let isDir = file.path_type.endsWith("Dir");
  const ext = extName(file.name).toLowerCase();
  const isVideo = !isDir && MEDIA_VIDEO_FORMATS.includes(ext);
  const isAudio = !isDir && MEDIA_AUDIO_FORMATS.includes(ext);
  const isPlayable = isVideo || isAudio;
  if (isDir) {
    url += "/";
    actionPlay = `<a class="action-btn" title="Play folder" target="_blank" rel="noopener" href="${url}?play">${ICONS.play}</a>`;
    if (DATA.allow_archive) {
      actionDownload = `
      <div class="action-btn">
        <a class="dlwt" href="${url}?zip" title="Download folder as a .zip file" download>${ICONS.download}</a>
      </div>`;
    }
  } else {
    if (isPlayable) {
      actionPlay = `<a class="action-btn" title="${isAudio ? "Play audio" : "Play video"}" target="_blank" href="${url}?view">${ICONS.play}</a>`;
    }
    actionDownload = `
    <div class="action-btn" >
      <a class="dlwt" href="${url}" title="Download file" download>${ICONS.download}</a>
    </div>`;
  }
  if (DATA.allow_delete) {
    if (DATA.allow_upload) {
      actionMove = `<div onclick="movePath(${index})" class="action-btn" id="moveBtn${index}" title="Move & Rename">${ICONS.move}</div>`;
      if (!isDir) {
        actionEdit = `<a class="action-btn" title="Edit file" target="_blank" href="${url}?edit">${ICONS.edit}</a>`;
      }
    }
    actionDelete = `
    <div onclick="deletePath(${index})" class="action-btn" id="deleteBtn${index}" title="Delete">${ICONS.delete}</div>`;
  }
  if (!actionEdit && !isDir && !isPlayable) {
    actionView = `<a class="action-btn" title="View file" target="_blank" href="${url}?view">${ICONS.view}</a>`;
  }
  let actionCell = `
  <td class="cell-actions">
    ${actionPlay}
    ${actionDownload}
    ${actionView}
    ${actionMove}
    ${actionDelete}
    ${actionEdit}
  </td>`;

  let sizeDisplay = isDir ? formatDirSize(file.size) : formatFileSize(file.size).join(" ");

  $pathsTableBody.insertAdjacentHTML("beforeend", `
<tr id="addPath${index}">
  <td class="path cell-icon">
    ${getPathSvg(file.path_type)}
  </td>
  <td class="path cell-name">
    <a href="${url}" ${isDir ? "" : `target="_blank"`}>${encodedName}</a>
  </td>
  <td class="cell-mtime">${formatMtime(file.mtime)}</td>
  <td class="cell-size">${sizeDisplay}</td>
  ${actionCell}
</tr>`);
}

function setupDropzone() {
  ["drag", "dragstart", "dragend", "dragover", "dragenter", "dragleave", "drop"].forEach(name => {
    document.addEventListener(name, e => {
      e.preventDefault();
      e.stopPropagation();
    });
  });
  document.addEventListener("drop", async e => {
    if (!e.dataTransfer.items[0].webkitGetAsEntry) {
      const files = Array.from(e.dataTransfer.files).filter(v => v.size > 0);
      for (const file of files) {
        new Uploader(file, []).upload();
      }
    } else {
      const entries = [];
      const len = e.dataTransfer.items.length;
      for (let i = 0; i < len; i++) {
        entries.push(e.dataTransfer.items[i].webkitGetAsEntry());
      }
      addFileEntries(entries, []);
    }
  });
}

async function setupAuth() {
  if (DATA.user) {
    $logoutBtn.classList.remove("hidden");
    $logoutBtn.addEventListener("click", logout);
    $userName.textContent = DATA.user;
  } else {
    $loginBtn.classList.remove("hidden");
    $loginBtn.addEventListener("click", async () => {
      try {
        await checkAuth("login");
      } catch { }
      location.reload();
    });
  }
}

function setupDownloadWithToken() {
  document.querySelectorAll("a.dlwt").forEach(link => {
    link.addEventListener("click", async e => {
      e.preventDefault();
      try {
        const link = e.currentTarget || e.target;
        const originalHref = link.getAttribute("href");
        const tokengenUrl = new URL(originalHref);
        tokengenUrl.searchParams.set("tokengen", "");
        const res = await fetch(tokengenUrl);
        if (!res.ok) throw new Error("Failed to fetch token");
        const token = await res.text();
        const downloadUrl = new URL(originalHref);
        downloadUrl.searchParams.set("token", token);
        const tempA = document.createElement("a");
        tempA.href = downloadUrl.toString();
        tempA.download = "";
        document.body.appendChild(tempA);
        tempA.click();
        document.body.removeChild(tempA);
      } catch (err) {
        alert(`Failed to download, ${err.message}`);
      }
    });
  });
}

function setupSearch() {
  const $searchbar = document.querySelector(".searchbar");
  $searchbar.classList.remove("hidden");
  $searchbar.addEventListener("submit", event => {
    event.preventDefault();
    const formData = new FormData($searchbar);
    const q = formData.get("q");
    let href = baseUrl();
    if (q) {
      href += "?q=" + q;
    }
    location.href = href;
  });
  if (PARAMS.q) {
    document.getElementById('search').value = PARAMS.q;
  }
}

function setupUploadFile() {
  document.querySelector(".upload-file").classList.remove("hidden");
  document.getElementById("file").addEventListener("change", async e => {
    const files = e.target.files;
    for (let file of files) {
      new Uploader(file, []).upload();
    }
  });
}

function setupNewFolder() {
  const $newFolder = document.querySelector(".new-folder");
  $newFolder.classList.remove("hidden");
  $newFolder.addEventListener("click", () => {
    const name = prompt("Enter folder name");
    if (name) createFolder(name);
  });
}

function setupNewFile() {
  const $newFile = document.querySelector(".new-file");
  $newFile.classList.remove("hidden");
  $newFile.addEventListener("click", () => {
    const name = prompt("Enter file name");
    if (name) createFile(name);
  });
}

/**
 * Base path of the embedded assets, as rendered by dufs.
 * @returns {string}
 */
function assetsPrefix() {
  const $meta = document.querySelector('meta[name="dufs-assets-prefix"]');
  return $meta ? $meta.content : "";
}

/**
 * Report whether the browser trusts this server's certificate.
 *
 * Nothing in the platform exposes certificate trust: `isSecureContext` only looks at
 * the scheme, and an ordinary subresource request still succeeds on a page the user
 * clicked through. A service worker script is the one same-origin fetch that ignores
 * the click-through exception, so registering it is both the probe and the answer.
 * Anything we cannot interpret is reported as "unknown" and stays silent, so a broken
 * deployment can never accuse a correctly configured visitor.
 *
 * @returns {Promise<"trusted"|"untrusted"|"insecure"|"unknown">}
 */
async function detectCertificateTrust() {
  if (!window.isSecureContext) {
    return "insecure";
  }
  if (!("serviceWorker" in navigator)) {
    return "unknown";
  }
  try {
    const registration = await navigator.serviceWorker.register(assetsPrefix() + TRUST_PROBE);
    registration.unregister().catch(() => { });
    return "trusted";
  } catch (err) {
    const message = String((err && err.message) || "");
    return /certificate|ssl/i.test(message) ? "untrusted" : "unknown";
  }
}

/**
 * The patched movi bundle is rebuilt from our fork, so unlike upstream's
 * dist it changes between deployments. Its mtime is baked into a meta tag by
 * bump-assets.sh and appended as ?v= below. The wasm is still the upstream
 * release (unchanged by the fork) and stays unversioned; the glue resolves
 * "movi.wasm" next to the script and drops the query string.
 */
function moviVersion() {
  const $meta = document.querySelector('meta[name="movi-version"]');
  return $meta ? $meta.content.trim() : "";
}

/**
 * Lazily load movi-player. The wasm url is derived from the script's own src,
 * so the injected script must keep the name "movi.js" next to "movi.wasm".
 * @returns {Promise<void>}
 */
let moviLoadPromise = null;
function loadMovi() {
  if (customElements.get(MOVI_ELEMENT)) {
    return Promise.resolve();
  }
  if (moviLoadPromise) {
    return moviLoadPromise;
  }
  const prefix = assetsPrefix();
  const version = moviVersion();
  moviLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = prefix + MOVI_SCRIPT + (version ? `?v=${encodeURIComponent(version)}` : "");
    script.async = true;
    script.onload = () => customElements.whenDefined(MOVI_ELEMENT).then(() => resolve(), reject);
    script.onerror = () => reject(new Error(`Failed to load ${script.src}`));
    document.head.appendChild(script);
  });
  return moviLoadPromise;
}

/**
 * jassub (libass) is the only way to render ASS positioning, typesetting and
 * effects; the built-in text overlay keeps the text but loses all of that.
 * Loaded lazily, and only for ASS/SSA tracks.
 *
 * The bridge module extracts the media's embedded fonts over HTTP Range and
 * implements movi's SubtitleRenderer hook. If anything fails we clear the
 * custom renderer so the built-in text path takes over.
 * @param {HTMLElement} $player
 * @param {string|(() => string)} urlOrGetter Current file url without the query string
 */
let jassubBridgePromise = null;
function loadJassubBridge() {
  if (!jassubBridgePromise) {
    jassubBridgePromise = import(assetsPrefix() + JASSUB_DIR + "bridge.js");
  }
  return jassubBridgePromise;
}

function isAudioUrl(url) {
  return MEDIA_AUDIO_FORMATS.includes(extName(baseName(url)).toLowerCase());
}

function addTrustHint($player) {
  detectCertificateTrust().then((trust) => {
    if (trust !== "untrusted") {
      return;
    }
    const $hint = document.createElement("div");
    const $link = document.createElement("a");
    $hint.className = "movi-hint";
    $hint.textContent = "This browser does not trust this server's certificate, so anyone on this network could impersonate it. Playback is unaffected — ";
    $link.href = assetsPrefix() + "trust/index.html";
    $link.target = "_blank";
    $link.rel = "noopener";
    $link.textContent = "install the certificate";
    $hint.append($link, " to remove the warning.");
    $player.insertAdjacentElement("afterend", $hint);
  });
}

function setupAssSubtitles($player, urlOrGetter) {
  const getUrl = typeof urlOrGetter === "function" ? urlOrGetter : () => urlOrGetter;
  let renderer = null;
  let rendererUrl = "";
  let disabled = false;
  let syncing = false;

  const destroyRenderer = () => {
    const old = renderer;
    renderer = null;
    rendererUrl = "";
    Promise.resolve(old?.destroy?.()).catch(() => { });
  };

  const fallback = () => {
    disabled = true;
    const p = $player.player;
    const active = p?.trackManager?.getActiveSubtitleTrack?.();
    p?.setSubtitleRenderer?.(null);
    if (active && active.id != null) {
      Promise.resolve(p?.selectSubtitleTrack?.(active.id)).catch(() => { });
    }
  };

  const sync = async () => {
    const p = $player.player;
    if (!p || !p.setSubtitleRenderer || disabled || syncing) return;
    const url = getUrl();
    if (!url) return;
    const track = p.trackManager?.getActiveSubtitleTrack?.();
    if (!track || !/^(ass|ssa)$/i.test(track.codec || "")) {
      p.setSubtitleRenderer(null);
      return;
    }
    syncing = true;
    try {
      if (!renderer || rendererUrl !== url) {
        destroyRenderer();
        const bridge = await loadJassubBridge();
        if (getUrl() !== url || disabled) return;
        renderer = bridge.createAssRenderer({ mediaUrl: url, onFallback: fallback });
        rendererUrl = url;
      }
      p.setSubtitleRenderer(renderer);
    } catch (err) {
      console.warn("jassub is unavailable; keeping the text renderer", err);
      disabled = true;
      p.setSubtitleRenderer?.(null);
    } finally {
      syncing = false;
    }
  };

  $player.addEventListener("subtitletrackchange", () => { void sync(); });
  $player.addEventListener("loadeddata", () => { void sync(); });
  $player.addEventListener("itemchange", () => {
    $player.player?.setSubtitleRenderer?.(null);
    destroyRenderer();
    disabled = false;
  });
  void sync();
}

/**
 * Mount movi-player on the viewer page, degrading to a message on failure.
 * @param {string} url File url without the query string
 * @param {Element} $slot Placeholder element for status text
 */
async function mountVideoPlayer(url, $slot) {
  $slot.classList.remove("hidden");
  $slot.textContent = "Loading player…";
  try {
    await loadMovi();
  } catch (err) {
    console.error(err);
    $slot.textContent = "Failed to load video player. You can still download the file.";
    return;
  }

  const $player = document.createElement(MOVI_ELEMENT);
  $player.setAttribute("src", url);
  $player.setAttribute("controls", "");
  // An audio file has no picture: without this the player still reserves a video surface and
  // shows an empty frame instead of its cover-art / level-meter layout.
  if (isAudioUrl(url)) {
    $player.setAttribute("audioonly", "");
  }
  // ←/→ seek ∓10s (chaining on repeat) and a horizontal drag on the picture seeks.
  // Deliberately without "buttons": the ±10s buttons do not fit the control bar on a
  // phone, and the same seek is reachable by keyboard, swipe and double-tap.
  $player.setAttribute("fastseek", "keys gestures");
  $player.className = "movi-player";
  $player.addEventListener("error", () => {
    $slot.classList.remove("hidden");
    $slot.textContent = "This file could not be decoded. You can still download the file.";
  }, { once: true });
  $slot.insertAdjacentElement("afterend", $player);
  $slot.classList.add("hidden");
  document.body.classList.add("has-movi-player");
  setupAssSubtitles($player, url);
  addTrustHint($player);
}

async function setupEditorPage() {
  const url = baseUrl();

  const $download = document.querySelector(".download");
  $download.classList.remove("hidden");
  $download.href = url;

  if (DATA.kind == "Edit") {
    const $moveFile = document.querySelector(".move-file");
    $moveFile.classList.remove("hidden");
    $moveFile.addEventListener("click", async () => {
      const query = location.href.slice(url.length);
      const newFileUrl = await doMovePath(url);
      if (newFileUrl) {
        location.href = newFileUrl + query;
      }
    });

    const $deleteFile = document.querySelector(".delete-file");
    $deleteFile.classList.remove("hidden");
    $deleteFile.addEventListener("click", async () => {
      const url = baseUrl();
      const name = baseName(url);
      await doDeletePath(name, url, () => {
        location.href = location.href.split("/").slice(0, -1).join("/");
      });
    });

    if (DATA.editable) {
      const $saveBtn = document.querySelector(".save-btn");
      $saveBtn.classList.remove("hidden");
      $saveBtn.addEventListener("click", saveChange);
    }
  } else if (DATA.kind == "View") {
    $editor.readonly = true;
  }

  if (!DATA.editable) {
    const $notEditable = document.querySelector(".not-editable");
    const url = baseUrl();
    const ext = extName(baseName(url));
    if (MEDIA_FORMATS.includes(ext.toLowerCase())) {
      await mountVideoPlayer(url, $notEditable);
      return;
    }
    if (IFRAME_FORMATS.find(v => v === ext)) {
      $notEditable.insertAdjacentHTML("afterend", `<iframe src="${url}" sandbox width="100%" height="${window.innerHeight - 100}px"></iframe>`);
    } else {
      $notEditable.classList.remove("hidden");
      $notEditable.textContent = "Cannot edit because file is too large or binary.";
    }
    return;
  }

  $editor.classList.remove("hidden");
  try {
    const res = await fetch(baseUrl());
    await assertResOK(res);
    const encoding = getEncoding(res.headers.get("content-type"));
    if (encoding === "utf-8") {
      $editor.value = await res.text();
    } else {
      const bytes = await res.arrayBuffer();
      const dataView = new DataView(bytes);
      const decoder = new TextDecoder(encoding);
      $editor.value = decoder.decode(dataView);
    }
  } catch (err) {
    alert(`Failed to get file, ${err.message}`);
  }
}

/**
 * Delete path
 * @param {number} index
 * @returns
 */
async function deletePath(index) {
  const file = DATA.paths[index];
  if (!file) return;
  await doDeletePath(file.name, newUrl(file.name), () => {
    document.getElementById(`addPath${index}`)?.remove();
    DATA.paths[index] = null;
    if (!DATA.paths.find(v => !!v)) {
      $pathsTable.classList.add("hidden");
      $emptyFolder.textContent = DIR_EMPTY_NOTE;
      $emptyFolder.classList.remove("hidden");
    }
  });
}

async function doDeletePath(name, url, cb) {
  if (!confirm(`Delete \`${name}\`?`)) return;
  try {
    await checkAuth();
    const res = await fetch(url, {
      method: "DELETE",
    });
    await assertResOK(res);
    cb();
  } catch (err) {
    alert(`Cannot delete \`${file.name}\`, ${err.message}`);
  }
}

/**
 * Move path
 * @param {number} index
 * @returns
 */
async function movePath(index) {
  const file = DATA.paths[index];
  if (!file) return;
  const fileUrl = newUrl(file.name);
  const newFileUrl = await doMovePath(fileUrl);
  if (newFileUrl) {
    location.href = newFileUrl.split("/").slice(0, -1).join("/");
  }
}

async function doMovePath(fileUrl) {
  const fileUrlObj = new URL(fileUrl);

  const prefix = DATA.uri_prefix.slice(0, -1);

  const filePath = decodeURIComponent(fileUrlObj.pathname.slice(prefix.length));

  let newPath = prompt("Enter new path", filePath);
  if (!newPath) return;
  if (!newPath.startsWith("/")) newPath = "/" + newPath;
  if (filePath === newPath) return;
  const newFileUrl = fileUrlObj.origin + prefix + newPath.split("/").map(encodeURIComponent).join("/");

  try {
    await checkAuth();
    const res1 = await fetch(newFileUrl, {
      method: "HEAD",
    });
    if (res1.status === 200) {
      if (!confirm("Override existing file?")) {
        return;
      }
    }
    const res2 = await fetch(fileUrl, {
      method: "MOVE",
      headers: {
        "Destination": newFileUrl,
      }
    });
    await assertResOK(res2);
    return newFileUrl;
  } catch (err) {
    alert(`Cannot move \`${filePath}\` to \`${newPath}\`, ${err.message}`);
  }
}


/**
 * Save editor change
 */
async function saveChange() {
  try {
    await fetch(baseUrl(), {
      method: "PUT",
      body: $editor.value,
    });
    location.reload();
  } catch (err) {
    alert(`Failed to save file, ${err.message}`);
  }
}

async function checkAuth(variant) {
  if (!DATA.auth) return;
  const qs = variant ? `?${variant}` : "";
  const res = await fetch(baseUrl() + qs, {
    method: "CHECKAUTH",
  });
  await assertResOK(res);
  $loginBtn.classList.add("hidden");
  $logoutBtn.classList.remove("hidden");
  $userName.textContent = await res.text();
}

function logout() {
  if (!DATA.auth) return;
  const url = baseUrl();
  const xhr = new XMLHttpRequest();
  xhr.open("LOGOUT", url, true, DATA.user);
  xhr.onload = () => {
    location.href = url;
  }
  xhr.send();
}

/**
 * Create a folder
 * @param {string} name
 */
async function createFolder(name) {
  const url = newUrl(name);
  try {
    await checkAuth();
    const res = await fetch(url, {
      method: "MKCOL",
    });
    await assertResOK(res);
    location.href = url;
  } catch (err) {
    alert(`Cannot create folder \`${name}\`, ${err.message}`);
  }
}

async function createFile(name) {
  const url = newUrl(name);
  try {
    await checkAuth();
    const res = await fetch(url, {
      method: "PUT",
      body: "",
    });
    await assertResOK(res);
    location.href = url + "?edit";
  } catch (err) {
    alert(`Cannot create file \`${name}\`, ${err.message}`);
  }
}

async function addFileEntries(entries, dirs) {
  for (const entry of entries) {
    if (entry.isFile) {
      entry.file(file => {
        new Uploader(file, dirs).upload();
      });
    } else if (entry.isDirectory) {
      const dirReader = entry.createReader();

      const successCallback = entries => {
        if (entries.length > 0) {
          addFileEntries(entries, [...dirs, entry.name]);
          dirReader.readEntries(successCallback);
        }
      };

      dirReader.readEntries(successCallback);
    }
  }
}


function newUrl(name) {
  let url = baseUrl();
  if (!url.endsWith("/")) url += "/";
  url += name.split("/").map(encodeURIComponent).join("/");
  return url;
}

function baseUrl() {
  return location.href.split(/[?#]/)[0];
}

function baseName(url) {
  return decodeURIComponent(url.split("/").filter(v => v.length > 0).slice(-1)[0]);
}

function extName(filename) {
  const dotIndex = filename.lastIndexOf('.');

  if (dotIndex === -1 || dotIndex === 0 || dotIndex === filename.length - 1) {
    return '';
  }

  return filename.substring(dotIndex);
}

function getPathSvg(path_type) {
  switch (path_type) {
    case "Dir":
      return ICONS.dir;
    case "SymlinkFile":
      return ICONS.symlinkFile;
    case "SymlinkDir":
      return ICONS.symlinkDir;
    default:
      return ICONS.file;
  }
}

function formatMtime(mtime) {
  if (!mtime) return "";
  const date = new Date(mtime);
  const year = date.getFullYear();
  const month = padZero(date.getMonth() + 1, 2);
  const day = padZero(date.getDate(), 2);
  const hours = padZero(date.getHours(), 2);
  const minutes = padZero(date.getMinutes(), 2);
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function padZero(value, size) {
  return ("0".repeat(size) + value).slice(-1 * size);
}

function formatDirSize(size) {
  const unit = size === 1 ? "item" : "items";
  const num = size >= MAX_SUBPATHS_COUNT ? `>${MAX_SUBPATHS_COUNT - 1}` : `${size}`;
  return ` ${num} ${unit}`;
}

function formatFileSize(size, unit) {
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, unit ? sizes.indexOf(unit) : (size > 0 ? parseInt(Math.floor(Math.log(size) / Math.log(1024))) : 0));
  const raw = size > 0 ? size / Math.pow(1024, i) : 0;
  if (i === 0) return [Math.round(raw), "B"];
  return [raw.toFixed(1), sizes[i]];
}

function formatDuration(seconds) {
  if (!isFinite(seconds) || seconds <= 0) return "--:--";
  seconds = Math.ceil(seconds);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds - h * 3600) / 60);
  const s = seconds - h * 3600 - m * 60;
  if (h > 0) return `${padZero(h, 2)}:${padZero(m, 2)}:${padZero(s, 2)}`;
  return `${padZero(m, 2)}:${padZero(s, 2)}`;
}

function formatUploadSize(uploaded, total) {
  const unit = formatFileSize(total)[1];
  const [uploadedValue] = formatFileSize(uploaded, unit);
  const [totalValue] = formatFileSize(total, unit);
  return `${uploadedValue}/${totalValue} ${unit}`;
}

function formatPercent(percent) {
  return Math.round(percent) + "%";
}

function encodedStr(rawStr) {
  return rawStr.replace(/[\u00A0-\u9999<>\&]/g, function (i) {
    return '&#' + i.charCodeAt(0) + ';';
  });
}

async function assertResOK(res) {
  if (!(res.status >= 200 && res.status < 300)) {
    throw new Error(await res.text() || `Invalid status ${res.status}`);
  }
}

function getEncoding(contentType) {
  const charset = contentType?.split(";")[1];
  if (/charset/i.test(charset)) {
    let encoding = charset.split("=")[1];
    if (encoding) {
      return encoding.toLowerCase();
    }
  }
  return 'utf-8';
}

// Parsing base64 strings with Unicode characters
function decodeBase64(base64String) {
  const binString = atob(base64String);
  const len = binString.length;
  const bytes = new Uint8Array(len);
  const arr = new Uint32Array(bytes.buffer, 0, Math.floor(len / 4));
  let i = 0;
  for (; i < arr.length; i++) {
    arr[i] = binString.charCodeAt(i * 4) |
      (binString.charCodeAt(i * 4 + 1) << 8) |
      (binString.charCodeAt(i * 4 + 2) << 16) |
      (binString.charCodeAt(i * 4 + 3) << 24);
  }
  for (i = i * 4; i < len; i++) {
    bytes[i] = binString.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}
