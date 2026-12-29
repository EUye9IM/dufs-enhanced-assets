import { describe, expect, test } from "bun:test";
import {
  baseName,
  decodeBase64,
  extName,
  formatFileSize,
  formatMtime,
  isPlayable,
} from "../src/utils.ts";

describe("path helpers", () => {
  test("baseName decodes the final path segment", () => {
    expect(baseName("http://host/dir/%E4%B8%AD%E6%96%87.mkv")).toBe("中文.mkv");
    expect(baseName("http://host/a/b.mp4")).toBe("b.mp4");
  });

  test("extName handles normal and edge-case names", () => {
    expect(extName("movie.MKV")).toBe(".mkv");
    expect(extName("archive.tar.gz")).toBe(".gz");
    expect(extName("README")).toBe("");
    expect(extName(".bashrc")).toBe("");
    expect(extName("trailing.")).toBe("");
  });

  test("isPlayable recognises video and audio extensions", () => {
    expect(isPlayable("a.mkv")).toBe(true);
    expect(isPlayable("a.MP3")).toBe(true);
    expect(isPlayable("a.mka")).toBe(true);
    expect(isPlayable("a.txt")).toBe(false);
    expect(isPlayable("a")).toBe(false);
  });
});

describe("formatting", () => {
  test("formatFileSize", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(1024 * 1024)).toBe("1.0 MB");
  });

  test("formatMtime uses local date fields", () => {
    const local = new Date(2024, 0, 2, 3, 4, 5).getTime();
    expect(formatMtime(local)).toBe("2024-01-02 03:04");
    expect(formatMtime(0)).toBe("");
  });
});

describe("decodeBase64", () => {
  test("decodes UTF-8 JSON data", () => {
    const text = '{"kind":"Index","href":"/中文"}';
    const bytes = new TextEncoder().encode(text);
    const base64 = btoa(String.fromCharCode(...bytes));
    expect(decodeBase64(base64)).toBe(text);
  });
});
