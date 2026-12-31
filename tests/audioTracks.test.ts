import { describe, expect, test } from "bun:test";
import { MediaAudioTrackList } from "../src/audioTracks.ts";

function trackList(list: MediaAudioTrackList) {
  return [...list];
}

describe("MediaAudioTrackList", () => {
  test("creates tracks and selects the initial supported track", async () => {
    const list = new MediaAudioTrackList();
    const events: string[] = [];
    list.addEventListener("addtrack", () => events.push("addtrack"));
    list.addEventListener("change", () => events.push("change"));

    list.setTracks(
      [
        { id: "1", label: "English (AAC)", language: "eng", codec: "aac", supported: true },
        { id: "2", label: "French (AC3, unsupported)", language: "fra", codec: "ac3", supported: false },
      ],
      "1",
    );
    await Promise.resolve();

    const tracks = trackList(list);
    expect(tracks.map((track) => track.id)).toEqual(["1", "2"]);
    expect(tracks.map((track) => track.enabled)).toEqual([true, false]);
    expect(list.selectedId).toBe("1");
    expect(list.isSupported("1")).toBe(true);
    expect(list.isSupported("2")).toBe(false);
    expect(events).toContain("addtrack");
    expect(events).toContain("change");
  });

  test("switching to another supported track updates state and notifies the selector", async () => {
    const list = new MediaAudioTrackList();
    const selected: string[] = [];
    let changes = 0;
    list.addEventListener("change", () => {
      changes += 1;
    });
    list.setTracks(
      [
        { id: "1", label: "English", language: "eng", codec: "aac", supported: true },
        { id: "2", label: "Japanese", language: "jpn", codec: "aac", supported: true },
      ],
      "1",
      (id) => selected.push(id),
    );
    await Promise.resolve();
    changes = 0;

    const japanese = trackList(list)[1];
    japanese.enabled = true;
    await Promise.resolve();

    expect(trackList(list).map((track) => track.enabled)).toEqual([false, true]);
    expect(list.selectedId).toBe("2");
    expect(selected).toEqual(["2"]);
    expect(changes).toBe(1);
  });

  test("unsupported tracks cannot be enabled and selecting them does not fire the selector", async () => {
    const list = new MediaAudioTrackList();
    const selected: string[] = [];
    list.setTracks(
      [
        { id: "1", label: "English", language: "eng", codec: "aac", supported: true },
        { id: "2", label: "French", language: "fra", codec: "ac3", supported: false },
      ],
      "1",
      (id) => selected.push(id),
    );
    await Promise.resolve();

    const french = trackList(list)[1];
    french.enabled = true;
    await Promise.resolve();

    expect(french.enabled).toBe(false);
    expect(list.selectedId).toBe("1");
    expect(selected).toEqual([]);
  });

  test("selecting an already-enabled track is a no-op", async () => {
    const list = new MediaAudioTrackList();
    const selected: string[] = [];
    let changes = 0;
    list.addEventListener("change", () => {
      changes += 1;
    });
    list.setTracks(
      [
        { id: "1", label: "English", language: "eng", codec: "aac", supported: true },
        { id: "2", label: "Japanese", language: "jpn", codec: "aac", supported: true },
      ],
      "1",
      (id) => selected.push(id),
    );
    await Promise.resolve();
    changes = 0;

    trackList(list)[0].enabled = true;
    await Promise.resolve();

    expect(selected).toEqual([]);
    expect(changes).toBe(0);
  });
});
