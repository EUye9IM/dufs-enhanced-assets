import type { MediaAudioTrackList } from "./audioTracks.ts";
import { log } from "./logger.ts";
import type { SubtitleTracksInfo } from "./subtitleTracks.ts";

const PLAYBACK_RATES = "0.5 0.75 1 1.25 1.5 2 3";

interface PatchableGroup extends HTMLElement {
  __dufsForced?: boolean;
  update?: (changed: unknown) => void;
  publishMenuOptionState?: (disabled: boolean, hidden: boolean, availability: string) => void;
  requestUpdate?: () => void;
}

export interface PlayerUiHandle {
  setSubtitleTracks(info: SubtitleTracksInfo): void;
  destroy(): void;
}

function directText(item: Element): string {
  return item.querySelector(":scope > media-text")?.textContent?.trim() ?? item.textContent?.trim() ?? "";
}

function forceGroupAttrs(group: HTMLElement): void {
  if (group.hidden) group.hidden = false;
  if (group.hasAttribute("hidden")) group.removeAttribute("hidden");
  if (group.hasAttribute("data-hidden")) group.removeAttribute("data-hidden");
  if (group.hasAttribute("data-disabled")) group.removeAttribute("data-disabled");
  if (group.getAttribute("data-availability") !== "available") group.setAttribute("data-availability", "available");
  if (group.getAttribute("aria-disabled") === "true") group.removeAttribute("aria-disabled");
}

function forceVisibleGroup(group: HTMLElement): void {
  const patched = group as PatchableGroup;
  if (!patched.__dufsForced) {
    const originalPublish = patched.publishMenuOptionState?.bind(patched);
    if (originalPublish) {
      patched.publishMenuOptionState = () => {
        originalPublish(false, false, "available");
      };
    }
    const originalUpdate = patched.update?.bind(patched);
    if (originalUpdate) {
      patched.update = (changed: unknown) => {
        originalUpdate(changed);
        forceGroupAttrs(group);
      };
    }
    patched.__dufsForced = true;
    patched.requestUpdate?.();
  }
  forceGroupAttrs(group);
}

function forceTriggerAvailable(item: HTMLElement): void {
  if (item.hidden) item.hidden = false;
  if (item.hasAttribute("hidden")) item.removeAttribute("hidden");
  if (item.getAttribute("data-availability") !== "available") item.setAttribute("data-availability", "available");
  if (item.getAttribute("aria-disabled") === "true") item.removeAttribute("aria-disabled");
  if ((item as HTMLElement & { disabled?: boolean }).disabled) {
    (item as HTMLElement & { disabled?: boolean }).disabled = false;
  }
}

function setItemDisabled(item: HTMLElement, reason: string): void {
  if (!item.hasAttribute("data-dufs-disabled")) item.setAttribute("data-dufs-disabled", "");
  if (item.getAttribute("aria-disabled") !== "true") item.setAttribute("aria-disabled", "true");
  if (item.getAttribute("title") !== reason) item.setAttribute("title", reason);
  if (item.style.opacity !== "0.5") item.style.opacity = "0.5";
  if (item.style.cursor !== "not-allowed") item.style.cursor = "not-allowed";
}

function setItemEnabled(item: HTMLElement): void {
  if (!item.hasAttribute("data-dufs-disabled")) return;
  item.removeAttribute("data-dufs-disabled");
  if (item.getAttribute("aria-disabled") === "true") item.removeAttribute("aria-disabled");
  item.removeAttribute("title");
  item.style.removeProperty("opacity");
  item.style.removeProperty("cursor");
}

function hideElement(element: HTMLElement): void {
  if (element.style.display !== "none") element.style.display = "none";
}

function fixSpeedMenuHeight(menu: HTMLElement | null): void {
  if (!menu) return;
  const maxHeight = "min(var(--media-menu-available-height, 260px), 260px)";
  if (menu.style.maxHeight !== maxHeight) menu.style.maxHeight = maxHeight;
  const content = menu.querySelector<HTMLElement>("media-menu-content");
  if (!content) return;
  const contentMaxHeight = "calc(min(var(--media-menu-available-height, 260px), 260px) - 8px)";
  if (content.style.maxHeight !== contentMaxHeight) content.style.maxHeight = contentMaxHeight;
}

function ensureVideoSpeedUi(shadow: ShadowRoot, media: HTMLMediaElement): void {
  if (shadow.getElementById("dufs-speed-menu")) return;
  const settingsButton = shadow.querySelector<HTMLElement>(".media-settings-menu-trigger");
  if (!settingsButton || !settingsButton.parentElement) return;

  const button = document.createElement("button");
  button.id = "dufs-speed-button";
  button.setAttribute("commandfor", "dufs-speed-menu");
  button.className = "media-button media-playback-rate-button dufs-speed-button";
  button.setAttribute("aria-label", "Playback speed");
  button.setAttribute("aria-haspopup", "menu");
  const value = document.createElement("span");
  value.dataset.part = "value";
  value.className = "media-playback-rate-button-label";
  value.textContent = `${media.playbackRate}×`;
  button.append(value);

  const menu = document.createElement("media-menu");
  menu.id = "dufs-speed-menu";
  menu.setAttribute("side", "top");
  menu.setAttribute("align", "center");
  menu.className = "media-popup media-popup-surface media-menu-popup media-menu-rate-popup";
  menu.innerHTML = `<media-menu-content class="media-menu-content">
    <media-playback-rate-radio-group class="media-menu-radio-group" rates="${PLAYBACK_RATES}">
      <template>
        <media-menu-radio-item class="media-menu-radio-item">
          <span data-part="label"></span>
          <media-menu-item-indicator force-mount class="media-menu-item-indicator">
            <media-icon name="check" class="media-menu-radio-item-icon"></media-icon>
          </media-menu-item-indicator>
        </media-menu-radio-item>
      </template>
    </media-playback-rate-radio-group>
  </media-menu-content>`;

  settingsButton.before(button);
  button.after(menu);
  fixSpeedMenuHeight(menu);
  media.addEventListener("ratechange", () => {
    value.textContent = `${media.playbackRate}×`;
  });
  log.info("ui", "standalone speed button installed", { rates: PLAYBACK_RATES });
}

function ensureAudioSpeedUi(shadow: ShadowRoot): void {
  const group = shadow.querySelector<HTMLElement & { rates?: string; requestUpdate?: () => void }>(
    "media-playback-rate-radio-group",
  );
  if (!group) return;
  if (group.getAttribute("rates") !== PLAYBACK_RATES) group.setAttribute("rates", PLAYBACK_RATES);
  if (group.rates !== PLAYBACK_RATES) group.rates = PLAYBACK_RATES;
  group.requestUpdate?.();
  fixSpeedMenuHeight(group.closest<HTMLElement>("media-menu"));
}

function ensureVideoSettingsUi(shadow: ShadowRoot): void {
  const settingsButton = shadow.querySelector<HTMLElement>(".media-settings-menu-trigger");
  const menuId = settingsButton?.getAttribute("commandfor");
  const menu = menuId ? shadow.getElementById(menuId) : null;
  if (!menu) return;

  for (const item of menu.querySelectorAll<HTMLElement>(".media-menu-trigger-item")) {
    const text = directText(item);
    if (text === "Speed") {
      hideElement(item);
      continue;
    }
    if (text === "Captions" || text === "Subtitles") {
      const label = item.querySelector(":scope > media-text");
      if (label && label.textContent !== "Subtitles") label.textContent = "Subtitles";
      const submenuId = item.getAttribute("commandfor");
      const submenu = submenuId ? shadow.getElementById(submenuId) : null;
      const backLabel = submenu?.querySelector(".media-menu-back-item media-text");
      if (backLabel && backLabel.textContent !== "Subtitles") backLabel.textContent = "Subtitles";
    }
  }
}

function ensureAudioSettingsUi(shadow: ShadowRoot): void {
  if (shadow.getElementById("dufs-audio-settings-menu")) return;
  const controlsEnd = shadow.querySelector<HTMLElement>(".audio-controls-end");
  if (!controlsEnd) return;

  const button = document.createElement("button");
  button.id = "dufs-audio-settings-button";
  button.setAttribute("commandfor", "dufs-audio-settings-menu");
  button.className = "media-button dufs-settings-menu-trigger";
  button.setAttribute("aria-label", "Settings");
  button.setAttribute("aria-haspopup", "menu");
  button.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="none" aria-hidden="true" viewBox="0 0 18 18" class="media-button-icon"><g stroke="currentColor"><path d="M7.611 1.122h2.778l.219 2.618.974.404 2.007-1.697 1.964 1.964-1.697 2.007.404.974 2.618.219v2.778l-2.618.219-.404.974 1.697 2.007-1.964 1.964-2.007-1.697-.974.404-.219 2.618H7.611l-.219-2.618-.974-.404-2.007 1.697-1.964-1.964 1.697-2.007-.404-.974-2.618-.219V7.611l2.618-.219.404-.974-1.697-2.007 1.964-1.964 2.007 1.697.974-.404z"/><circle cx="9" cy="9" r="2"/></g></svg>`;

  const menu = document.createElement("media-menu");
  menu.id = "dufs-audio-settings-menu";
  menu.setAttribute("side", "top");
  menu.setAttribute("align", "center");
  menu.setAttribute("boundary", "viewport");
  menu.className = "media-popup media-popup-surface media-menu-popup";
  const content = document.createElement("media-menu-content");
  content.className = "media-menu-content";
  const heading = document.createElement("div");
  heading.className = "dufs-menu-heading";
  heading.textContent = "Audio";
  heading.style.cssText = "padding: 6px 12px; font-size: 12px; opacity: 0.7;";
  content.append(heading);
  menu.append(content);

  controlsEnd.append(button, menu);
  log.info("ui", "audio settings menu installed");
}

function syncAudioMenuItems(root: ShadowRoot, audioTracks: MediaAudioTrackList | null): void {
  const content = root.querySelector<HTMLElement>("#dufs-audio-settings-menu .media-menu-content");
  if (!content || !audioTracks) return;
  const tracks = Array.from(audioTracks);
  const signature = tracks.map((track) => `${track.id}|${track.label}|${track.supported}`).join("\n");
  if (content.dataset.dufsSignature !== signature || !content.querySelector("media-menu-radio-item")) {
    for (const item of content.querySelectorAll("media-menu-radio-item")) item.remove();
    for (const track of tracks) {
      const item = document.createElement("media-menu-radio-item");
      item.className = "media-menu-radio-item";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("data-track", track.id);
      item.setAttribute("aria-checked", String(track.enabled));
      const label = document.createElement("span");
      label.dataset.part = "label";
      label.textContent = track.label;
      const indicator = document.createElement("media-menu-item-indicator");
      indicator.setAttribute("force-mount", "");
      indicator.className = "media-menu-item-indicator";
      indicator.innerHTML = `<media-icon name="check" class="media-menu-radio-item-icon"></media-icon>`;
      item.append(label, indicator);
      content.append(item);
    }
    content.dataset.dufsSignature = signature;
    if (content.dataset.dufsClickBound !== "true") {
      content.dataset.dufsClickBound = "true";
      content.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLElement>("media-menu-radio-item");
        if (!item || item.hasAttribute("data-dufs-disabled") || !audioTracks) return;
        const id = item.getAttribute("data-track");
        const track = Array.from(audioTracks).find((candidate) => candidate.id === id);
        if (track?.supported) {
          track.enabled = true;
          const menu = content.closest<HTMLElement & { open?: boolean }>("media-menu");
          if (menu) menu.open = false;
        }
      });
    }
  }
  for (const item of content.querySelectorAll<HTMLElement>("media-menu-radio-item")) {
    const id = item.getAttribute("data-track");
    const track = tracks.find((candidate) => candidate.id === id);
    if (!track) continue;
    if (item.getAttribute("aria-checked") !== String(track.enabled)) {
      item.setAttribute("aria-checked", String(track.enabled));
    }
    if (!track.supported || tracks.length <= 1) {
      setItemDisabled(item, !track.supported ? "Unsupported audio codec" : "Only one audio track");
    } else {
      setItemEnabled(item);
    }
  }
}

function patchVisibleGroups(shadow: ShadowRoot): void {
  for (const group of shadow.querySelectorAll<HTMLElement>(
    "media-audio-track-radio-group, media-captions-radio-group",
  )) {
    forceVisibleGroup(group);
  }
  const settingsButton = shadow.querySelector<HTMLElement>(
    ".media-settings-menu-trigger, .dufs-settings-menu-trigger",
  );
  const menuId = settingsButton?.getAttribute("commandfor");
  const menu = menuId ? shadow.getElementById(menuId) : null;
  if (!menu) return;
  for (const item of menu.querySelectorAll<HTMLElement>(".media-menu-trigger-item")) {
    const text = directText(item);
    if (text === "Audio" || text === "Subtitles" || text === "Captions") {
      forceTriggerAvailable(item);
    }
  }
}

export function installPlayerUi(
  skin: HTMLElement,
  media: HTMLMediaElement,
  audioTracks: MediaAudioTrackList | null,
): PlayerUiHandle {
  const isAudioSkin = skin.localName === "audio-skin";
  let shadow: ShadowRoot | null = null;
  let subtitleInfo: SubtitleTracksInfo | null = null;
  let observer: MutationObserver | null = null;
  let queued = false;
  let destroyed = false;

  const applyDecorations = (root: ShadowRoot) => {
    const singleAudio = audioTracks ? audioTracks.length <= 1 : false;
    for (const item of root.querySelectorAll<HTMLElement>(
      "media-audio-track-radio-group media-menu-radio-item, #dufs-audio-settings-menu media-menu-radio-item",
    )) {
      const id = item.getAttribute("data-track");
      if (!id) continue;
      const supported = audioTracks ? audioTracks.isSupported(id) : true;
      if (!supported || singleAudio) {
        setItemDisabled(item, !supported ? "Unsupported audio codec" : "Only one audio track");
      } else {
        setItemEnabled(item);
      }
    }

    const options = subtitleInfo?.options ?? [];
    const captionItems = [...root.querySelectorAll<HTMLElement>(
      "media-captions-radio-group media-menu-radio-item",
    )];
    const trackItems = captionItems.filter((item) => item.getAttribute("data-track") !== "off");
    const singleSubtitle = options.length > 0 ? options.length <= 1 : trackItems.length <= 1;
    for (const item of captionItems) {
      const id = item.getAttribute("data-track");
      if (!id || id === "off") {
        setItemEnabled(item);
        continue;
      }
      const option = options.find((candidate) => candidate.id === id);
      const supported = option ? option.supported : true;
      if (!supported || singleSubtitle) {
        setItemDisabled(
          item,
          !supported ? "Unsupported subtitle format" : "Only one subtitle track",
        );
      } else {
        setItemEnabled(item);
      }
    }
  };

  const scheduleApply = () => {
    if (queued || destroyed || !shadow) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (destroyed || !shadow) return;
      ensureUi(shadow);
    });
  };

  const ensureUi = (root: ShadowRoot) => {
    if (isAudioSkin) {
      ensureAudioSpeedUi(root);
      ensureAudioSettingsUi(root);
      syncAudioMenuItems(root, audioTracks);
    } else {
      for (const button of root.querySelectorAll<HTMLElement>(
        "media-captions-button, media-cast-button",
      )) {
        hideElement(button);
        if (button.id) {
          for (const tooltip of root.querySelectorAll<HTMLElement>(
            `[trigger="${CSS.escape(button.id)}"]`,
          )) {
            hideElement(tooltip);
          }
        }
      }
      ensureVideoSpeedUi(root, media);
      ensureVideoSettingsUi(root);
    }
    patchVisibleGroups(root);
    applyDecorations(root);
  };

  const attachObserver = (root: ShadowRoot) => {
    observer = new MutationObserver(() => {
      if (destroyed) return;
      ensureUi(root);
      scheduleApply();
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "hidden",
        "data-availability",
        "aria-disabled",
        "data-disabled",
        "data-hidden",
        "data-track",
      ],
    });
    root.addEventListener(
      "click",
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLElement>("media-menu-radio-item");
        if (!item || !item.hasAttribute("data-dufs-disabled")) return;
        log.debug("ui", "blocked click on disabled menu option", {
          id: item.getAttribute("data-track") ?? item.getAttribute("data-rate") ?? "",
          reason: item.getAttribute("title") ?? "",
        });
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  };

  const waitForShadow = () => {
    if (destroyed) return;
    shadow = skin.shadowRoot;
    if (!shadow) {
      requestAnimationFrame(waitForShadow);
      return;
    }
    log.debug("ui", "installing player UI hooks", { isAudioSkin });
    attachObserver(shadow);
    ensureUi(shadow);
  };

  if (audioTracks) {
    audioTracks.addEventListener("change", scheduleApply);
  }
  waitForShadow();

  return {
    setSubtitleTracks(info: SubtitleTracksInfo) {
      subtitleInfo = info;
      log.debug("ui", "subtitle tracks received by UI", {
        count: info.options.length,
        selectedId: info.selectedId,
      });
      if (shadow) ensureUi(shadow);
      scheduleApply();
    },
    destroy() {
      destroyed = true;
      observer?.disconnect();
      observer = null;
      audioTracks?.removeEventListener("change", scheduleApply);
    },
  };
}
