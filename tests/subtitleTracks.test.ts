import { describe, expect, test } from "bun:test";
import {
  normalizeLanguageTag,
  primaryLanguage,
  selectDefaultSubtitleTrack,
  type SubtitleTrackOption,
  videoJsTextTrackId,
} from "../src/subtitleTracks.ts";

function track(overrides: Partial<SubtitleTrackOption> & { id: string }): SubtitleTrackOption {
  return {
    streamIndex: 1,
    label: overrides.id,
    language: "",
    codec: "subrip",
    supported: true,
    reason: "",
    ...overrides,
  };
}

describe("subtitle language matching", () => {
  test("normalizes tags and ISO 639-2 language codes", () => {
    expect(normalizeLanguageTag(" ZH_cn ")).toBe("zh-cn");
    expect(primaryLanguage("chi")).toBe("zh");
    expect(primaryLanguage("zh-CN")).toBe("zh");
    expect(primaryLanguage("eng")).toBe("en");
    expect(primaryLanguage("jpn")).toBe("ja");
    expect(primaryLanguage("fra")).toBe("fr");
  });

  test("selects by browser language order and exact/primary matches", () => {
    const tracks = [
      track({ id: "en", language: "eng", label: "English" }),
      track({ id: "zh", language: "chi", label: "中文" }),
      track({ id: "ja", language: "jpn", label: "日本語" }),
    ];
    expect(selectDefaultSubtitleTrack(tracks, ["zh-CN", "en-US"])).toBe("zh");
    expect(selectDefaultSubtitleTrack(tracks, ["ja", "en"])).toBe("ja");
    expect(selectDefaultSubtitleTrack(tracks, ["fr-FR", "en-US"])).toBe("en");
  });

  test("prefers exact tag then default flag among matches", () => {
    const tracks = [
      track({ id: "zh-hant", language: "zh-TW", label: "繁體中文" }),
      track({ id: "zh-hans", language: "zh-CN", label: "简体中文", default: true }),
    ];
    expect(selectDefaultSubtitleTrack(tracks, ["zh-CN"])).toBe("zh-hans");
    expect(selectDefaultSubtitleTrack(tracks, ["zh-SG"])).toBe("zh-hans");
    expect(selectDefaultSubtitleTrack(tracks, ["zh-Hant"])).toBe("zh-hans");
  });

  test("falls back to default flag or Off and ignores unsupported tracks", () => {
    const tracks = [
      track({ id: "pgs", language: "eng", supported: false, codec: "hdmv_pgs_subtitle" }),
      track({ id: "fr", language: "fra", label: "Français" }),
      track({ id: "de", language: "deu", label: "Deutsch", default: true }),
    ];
    expect(selectDefaultSubtitleTrack(tracks, ["en-US"])).toBe("de");
    expect(selectDefaultSubtitleTrack(tracks, ["es-ES"])).toBe("de");
    expect(selectDefaultSubtitleTrack([track({ id: "en", language: "eng" })], ["zh-CN"])).toBeNull();
    expect(selectDefaultSubtitleTrack([track({ id: "pgs", language: "eng", supported: false })], ["en"])).toBeNull();
    expect(selectDefaultSubtitleTrack([], ["en"])).toBeNull();
  });

  test("uses display-name matching for languages outside the alias table", () => {
    const tracks = [track({ id: "nl", language: "nl", label: "Nederlands" })];
    expect(selectDefaultSubtitleTrack(tracks, ["dut-NL"])).toBe("nl");
  });

  test("derives Video.js text-track ids consistently", () => {
    expect(videoJsTextTrackId(0, "eng", "English")).toBe("track:0:subtitles:eng:English");
  });
});
