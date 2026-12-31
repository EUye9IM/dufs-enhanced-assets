import { describe, expect, test } from "bun:test";
import {
  Fmp4Segmenter,
  type MediaSegment,
  aacCodecString,
  audioCodecString,
  avcCodecString,
  decodeSubtitleText,
} from "../src/remuxPlayer.ts";

function box(type: string, payload: number[] | Uint8Array = []): Uint8Array<ArrayBuffer> {
  const body = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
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

function initSegment(timescale: number, trackId = 1): Uint8Array<ArrayBuffer> {
  const tkhd = box("tkhd", [...u32(0), ...u32(0), ...u32(0), ...u32(trackId)]);
  const mdhd = box("mdhd", [...u32(0), ...u32(0), ...u32(0), ...u32(timescale)]);
  const mdia = box("mdia", mdhd);
  const trak = box("trak", concat(tkhd, mdia));
  const moov = box("moov", trak);
  return concat(box("ftyp", [1]), moov);
}

function fragmentWithTrunDurations(baseTime: number, durations: number[], trackId = 1): Uint8Array<ArrayBuffer> {
  const tfhd = box("tfhd", [...u32(0), ...u32(trackId)]);
  const tfdt = box("tfdt", [...u32(0), ...u32(baseTime)]);
  const trunPayload = [...u32(0x000100), ...u32(durations.length)];
  for (const duration of durations) trunPayload.push(...u32(duration));
  const trun = box("trun", trunPayload);
  const traf = box("traf", concat(tfhd, tfdt, trun));
  const moof = box("moof", traf);
  return concat(moof, box("mdat", [9, 9]));
}

function fragmentWithDefaultDuration(baseTime: number, sampleCount: number, duration: number, trackId = 1): Uint8Array<ArrayBuffer> {
  const tfhd = box("tfhd", [...u32(0x000008), ...u32(trackId), ...u32(duration)]);
  const tfdt = box("tfdt", [...u32(0), ...u32(baseTime)]);
  const trun = box("trun", [...u32(0), ...u32(sampleCount)]);
  const traf = box("traf", concat(tfhd, tfdt, trun));
  const moof = box("moof", traf);
  return concat(moof, box("mdat", [9, 9]));
}

describe("Fmp4Segmenter", () => {
  test("emits init segment then moof+mdat fragments", () => {
    const segments: MediaSegment[] = [];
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
    expect(segments[0].kind).toBe("init");
    expect(Array.from(segments[0].data)).toEqual(Array.from(concat(ftyp, moov)));
    expect(segments[1].kind).toBe("media");
    expect(Array.from(segments[1].data)).toEqual(Array.from(concat(moof1, mdat1)));
    expect(segments[2].kind).toBe("media");
    expect(Array.from(segments[2].data)).toEqual(Array.from(concat(moof2, mdat2)));
  });

  test("buffers boxes split across arbitrary chunks", () => {
    const segments: MediaSegment[] = [];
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
    expect(segments[1].data.length).toBe(8 + 2 + 8 + 3);
  });

  test("rejects an invalid box size", () => {
    const segmenter = new Fmp4Segmenter(() => {});
    const invalid = new Uint8Array(8);
    new DataView(invalid.buffer).setUint32(0, 4);
    invalid.set([0x66, 0x74, 0x79, 0x70], 4);
    expect(() => segmenter.push(invalid)).toThrow(/Invalid MP4 box size/);
  });

  test("parses fragment timing from tfdt and trun sample durations", () => {
    const segments: MediaSegment[] = [];
    const segmenter = new Fmp4Segmenter((segment) => segments.push(segment));

    segmenter.push(initSegment(1000));
    segmenter.push(fragmentWithTrunDurations(5000, [500, 500, 500]));

    expect(segments[0].kind).toBe("init");
    expect(segments[1].kind).toBe("media");
    expect(segments[1].start).toBe(5);
    expect(segments[1].end).toBe(6.5);
  });

  test("parses fragment timing from tfhd default_sample_duration", () => {
    const segments: MediaSegment[] = [];
    const segmenter = new Fmp4Segmenter((segment) => segments.push(segment));

    segmenter.push(initSegment(90000, 2));
    segmenter.push(fragmentWithDefaultDuration(900000, 30, 3000, 2));

    expect(segments[1].start).toBe(10);
    expect(segments[1].end).toBe(11);
  });

  test("leaves timing null when moof has no tfdt or duration info", () => {
    const segments: MediaSegment[] = [];
    const segmenter = new Fmp4Segmenter((segment) => segments.push(segment));

    segmenter.push(initSegment(1000));
    const moof = box("moof", box("traf", box("tfhd", [...u32(0), ...u32(1)])));
    segmenter.push(concat(moof, box("mdat", [1])));

    expect(segments[1].start).toBeNull();
    expect(segments[1].end).toBeNull();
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

  test("audioCodecString maps MP4 audio codecs for browser capability checks", () => {
    expect(audioCodecString("aac", null)).toBe("mp4a.40.2");
    expect(audioCodecString("opus", null)).toBe("opus");
    expect(audioCodecString("flac", null)).toBe("flac");
    expect(audioCodecString("mp3", null)).toBe("mp4a.40.34");
    expect(audioCodecString("alac", null)).toBe("alac");
    expect(audioCodecString("ac3", null)).toBeNull();
    expect(audioCodecString("unknown", null)).toBeNull();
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
