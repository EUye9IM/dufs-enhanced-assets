import { describe, expect, test } from "bun:test";
import {
  createPacketTimestampState,
  normalizePacketTimestamps,
  readPacketTimestamp,
  writePacketTimestamp,
  type PacketTimestamps,
} from "../src/packetTiming.ts";

describe("packet timestamp normalization", () => {
  test("reads and writes split 32-bit timestamps including negative values and NOPTS", () => {
    expect(readPacketTimestamp(100, 0)).toBe(100);
    expect(readPacketTimestamp(-23, -1)).toBe(-23);
    expect(readPacketTimestamp(0, -2147483648)).toBeNull();
    expect(readPacketTimestamp(undefined, undefined)).toBeNull();
    expect(writePacketTimestamp(100)).toEqual([100, 0]);
    expect(writePacketTimestamp(-23)).toEqual([-23, -1]);
  });

  test("synthesizes missing DTS from PTS and keeps it monotonic", () => {
    const state = createPacketTimestampState();
    const packets: PacketTimestamps[] = [
      { pts: 0, ptoshi: 0, dts: 0, dtshi: -2147483648, duration: 100, durationhi: 0 },
      { pts: 100, ptoshi: 0, dts: 0, dtshi: -2147483648, duration: 100, durationhi: 0 },
      { pts: 200, ptoshi: 0, dts: 0, dtshi: -2147483648, duration: 100, durationhi: 0 },
    ];
    const result = packets.map((packet) => {
      normalizePacketTimestamps(packet, state);
      return {
        pts: readPacketTimestamp(packet.pts, packet.ptoshi),
        dts: readPacketTimestamp(packet.dts, packet.dtshi),
        duration: readPacketTimestamp(packet.duration, packet.durationhi),
      };
    });
    expect(result).toEqual([
      { pts: 0, dts: 0, duration: 100 },
      { pts: 100, dts: 100, duration: 100 },
      { pts: 200, dts: 200, duration: 100 },
    ]);
  });

  test("preserves existing DTS and uses PTS deltas or previous duration when duration is missing", () => {
    const state = createPacketTimestampState();
    const a: PacketTimestamps = { pts: 0, ptoshi: 0, dts: -23, dtshi: -1, duration: 23, durationhi: 0 };
    normalizePacketTimestamps(a, state);
    expect(readPacketTimestamp(a.dts, a.dtshi)).toBe(-23);
    expect(readPacketTimestamp(a.pts, a.ptoshi)).toBe(0);

    const b: PacketTimestamps = { pts: 46, ptoshi: 0, dts: 0, dtshi: -2147483648, duration: 0, durationhi: 0 };
    normalizePacketTimestamps(b, state);
    expect(readPacketTimestamp(b.dts, b.dtshi)).toBe(0);
    expect(readPacketTimestamp(b.duration, b.durationhi)).toBe(23);

    const c: PacketTimestamps = { pts: 70, ptoshi: 0, duration: 0, durationhi: 0 };
    normalizePacketTimestamps(c, state);
    expect(readPacketTimestamp(c.dts, c.dtshi)).toBe(23);
    expect(readPacketTimestamp(c.duration, c.durationhi)).toBe(23);
  });

  test("fills missing PTS from DTS", () => {
    const state = createPacketTimestampState();
    const packet: PacketTimestamps = { dts: 50, dtshi: 0, duration: 10, durationhi: 0 };
    normalizePacketTimestamps(packet, state);
    expect(readPacketTimestamp(packet.pts, packet.ptoshi)).toBe(50);
  });
});
