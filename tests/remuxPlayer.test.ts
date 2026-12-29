import { describe, expect, test } from "bun:test";
import {
  Fmp4Segmenter,
  aacCodecString,
  avcCodecString,
  decodeSubtitleText,
} from "../src/remuxPlayer.ts";

function box(type: string, payload: number[] = []): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

describe("Fmp4Segmenter", () => {
  test("emits init segment then moof+mdat fragments", () => {
    const segments: Uint8Array[] = [];
    const segmenter = new Fmp4Segmenter((segment) => segments.push(segment));
    const ftyp = box("ftyp", [1, 2, 3]);
    const moov = box("moov", [4, 5]);
    const moof1 = box("moof", [6]);
    const mdat1 = box("mdat", [7, 8]);
    const moof2 = box("moof", [9]);
    const mdat2 = box("mdat", [10]);
    const mfra = box("mfra", [11]);

    segmenter.push(concat(ftyp, moov, moof1, mdat1, moof2, mdat2, mfra));

    expect(segments.length).toBe(3);
    expect(Array.from(segments[0])).toEqual(Array.from(concat(ftyp, moov)));
    expect(Array.from(segments[1])).toEqual(Array.from(concat(moof1, mdat1)));
    expect(Array.from(segments[2])).toEqual(Array.from(concat(moof2, mdat2)));
  });

  test("buffers boxes split across arbitrary chunks", () => {
    const segments: Uint8Array[] = [];
    const segmenter = new Fmp4Segmenter((segment) => segments.push(segment));
    const stream = concat(
      box("ftyp", [1]),
      box("moov", [2, 3, 4]),
      box("moof", [5, 6]),
      box("mdat", [7, 8, 9]),
    );

    for (let i = 0; i < stream.length; i += 3) {
      segmenter.push(stream.slice(i, i + 3));
    }

    expect(segments.length).toBe(2);
    expect(segments[1].length).toBe(8 + 2 + 8 + 3);
  });

  test("rejects an invalid box size", () => {
    const segmenter = new Fmp4Segmenter(() => {});
    const invalid = new Uint8Array(8);
    new DataView(invalid.buffer).setUint32(0, 4);
    invalid.set([0x66, 0x74, 0x79, 0x70], 4);
    expect(() => segmenter.push(invalid)).toThrow(/Invalid MP4 box size/);
  });
});

describe("MSE codec strings", () => {
  test("avcCodecString reads avcC profile/compat/level", () => {
    const extra = new Uint8Array([0x01, 0x42, 0xc0, 0x0c, 0xff]);
    expect(avcCodecString(extra)).toBe("avc1.42c00c");
    expect(avcCodecString(null)).toBe("avc1.42E01E");
  });

  test("aacCodecString reads AudioSpecificConfig object type", () => {
    expect(aacCodecString(new Uint8Array([0x12, 0x08, 0x56, 0xe5, 0x00]))).toBe("mp4a.40.2");
    expect(aacCodecString(null)).toBe("mp4a.40.2");
    // objectType 5 (HE-AAC SBR) = 5 << 3 = 0x28
    expect(aacCodecString(new Uint8Array([0x28, 0x00]))).toBe("mp4a.40.5");
  });
});

describe("decodeSubtitleText", () => {
  test("normalises CRLF in SRT", () => {
    const data = new TextEncoder().encode("Hello\r\nWorld");
    expect(decodeSubtitleText("subrip", data)).toBe("Hello\nWorld");
  });

  test("extracts ASS text after the eighth comma and strips override tags", () => {
    const data = new TextEncoder().encode(
      "0,0,Default,,0,0,0,,Hello {\\b1}ASS\\Nline, with comma{\\pos(1,2)}",
    );
    expect(decodeSubtitleText("ass", data)).toBe("Hello ASS\nline, with comma");
  });

  test("converts ASS hard space and ignores drawing tags", () => {
    const data = new TextEncoder().encode("1,0,Default,,0,0,0,,A\\hB{\\p1}m 0 0 l 1 1{\\p0}");
    expect(decodeSubtitleText("ssa", data)).toBe("A Bm 0 0 l 1 1");
  });
});
