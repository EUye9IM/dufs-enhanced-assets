export interface PacketTimestamps {
  pts?: number;
  ptoshi?: number;
  dts?: number;
  dtshi?: number;
  duration?: number;
  durationhi?: number;
}

export interface PacketTimestampState {
  lastPts: number | null;
  lastDts: number | null;
  lastDuration: number;
}

const TWO32 = 4294967296;
const AV_NOPTS_HIGH = -2147483648;

export function createPacketTimestampState(): PacketTimestampState {
  return { lastPts: null, lastDts: null, lastDuration: 0 };
}

export function readPacketTimestamp(low: number | undefined, high: number | undefined): number | null {
  if (low === undefined && high === undefined) return null;
  const lo = (low ?? 0) | 0;
  const hi = (high ?? 0) | 0;
  if (hi === AV_NOPTS_HIGH && lo === 0) return null;
  return hi * TWO32 + (lo >>> 0);
}

export function writePacketTimestamp(value: number): [low: number, high: number] {
  const high = Math.floor(value / TWO32);
  const low = value - high * TWO32;
  return [low | 0, high | 0];
}

/**
 * Fill missing PTS/DTS/duration and store them as the split 32-bit fields
 * libav.js uses. Existing timestamps are preserved; a missing DTS is
 * synthesized monotonically from the previous packet's DTS and duration.
 */
export function normalizePacketTimestamps(packet: PacketTimestamps, state: PacketTimestampState): void {
  const originalPts = readPacketTimestamp(packet.pts, packet.ptoshi);
  const originalDts = readPacketTimestamp(packet.dts, packet.dtshi);
  let duration = readPacketTimestamp(packet.duration, packet.durationhi);

  if (duration === null || duration <= 0) {
    if (state.lastDuration > 0) {
      duration = state.lastDuration;
    } else if (originalPts !== null && state.lastPts !== null && originalPts > state.lastPts) {
      duration = originalPts - state.lastPts;
    }
  }

  let pts = originalPts;
  let dts = originalDts;
  const fallbackStep = state.lastDuration > 0 ? state.lastDuration : (duration && duration > 0 ? duration : 1);

  if (dts === null) {
    if (state.lastDts !== null) dts = state.lastDts + fallbackStep;
    else if (pts !== null) dts = pts;
    else dts = 0;
  }
  if (pts === null) pts = dts;
  if (duration === null || duration <= 0) duration = fallbackStep;

  const [ptsLow, ptsHigh] = writePacketTimestamp(pts);
  const [dtsLow, dtsHigh] = writePacketTimestamp(dts);
  const [durLow, durHigh] = writePacketTimestamp(duration);
  packet.pts = ptsLow;
  packet.ptoshi = ptsHigh;
  packet.dts = dtsLow;
  packet.dtshi = dtsHigh;
  packet.duration = durLow;
  packet.durationhi = durHigh;

  state.lastPts = pts;
  state.lastDts = dts;
  state.lastDuration = duration;
}
