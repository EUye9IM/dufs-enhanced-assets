export type LogLevel = "debug" | "info" | "warn" | "error" | "off";
export type ActiveLogLevel = Exclude<LogLevel, "off">;

const LEVEL_VALUES: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  off: 4,
};

const VALID_LEVELS: LogLevel[] = ["debug", "info", "warn", "error", "off"];
const MAX_DATA_DEPTH = 4;
const MAX_STRING_LENGTH = 500;
const MAX_ARRAY_ITEMS = 30;

export interface LogEntry {
  time: number;
  elapsed: number;
  level: ActiveLogLevel;
  tag: string;
  message: string;
  data?: unknown;
  line: string;
}

interface ConsoleLike {
  log: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface LogStoreOptions {
  level?: LogLevel;
  maxEntries?: number;
  now?: () => number;
  console?: ConsoleLike;
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…(${text.length})` : text;
}

function formatClock(time: number): string {
  const date = new Date(time);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function formatLogData(value: unknown, depth = 0, seen = new WeakSet<object>()): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const valueType = typeof value;
  if (valueType === "string") return truncate(value as string, MAX_STRING_LENGTH);
  if (valueType === "number" || valueType === "boolean" || valueType === "bigint") return String(value);
  if (valueType === "symbol") return String(value);
  if (valueType === "function") {
    return `[Function ${(value as { name?: string }).name || "anonymous"}]`;
  }

  const object = value as object;
  if (object instanceof Error) {
    const stack = object.stack ? `\n${object.stack}` : "";
    return truncate(`${object.name}: ${object.message}${stack}`, MAX_STRING_LENGTH * 4);
  }
  if (object instanceof Uint8Array) return `Uint8Array(${object.byteLength})`;
  if (object instanceof ArrayBuffer) return `ArrayBuffer(${object.byteLength})`;
  if (seen.has(object)) return "[Circular]";
  if (depth >= MAX_DATA_DEPTH) return Array.isArray(object) ? "[Array]" : "[Object]";

  seen.add(object);
  try {
    if (Array.isArray(object)) {
      const items = object.slice(0, MAX_ARRAY_ITEMS).map((item) => formatLogData(item, depth + 1, seen));
      if (object.length > MAX_ARRAY_ITEMS) items.push(`…${object.length - MAX_ARRAY_ITEMS} more`);
      return `[${items.join(", ")}]`;
    }
    if (object instanceof Map) {
      const items: string[] = [];
      let count = 0;
      for (const [key, entry] of object) {
        if (count >= MAX_ARRAY_ITEMS) {
          items.push(`…${object.size - MAX_ARRAY_ITEMS} more`);
          break;
        }
        items.push(`${formatLogData(key, depth + 1, seen)}: ${formatLogData(entry, depth + 1, seen)}`);
        count++;
      }
      return `Map(${object.size}){${items.join(", ")}}`;
    }
    if (object instanceof Set) {
      const items: string[] = [];
      let count = 0;
      for (const entry of object) {
        if (count >= MAX_ARRAY_ITEMS) {
          items.push(`…${object.size - MAX_ARRAY_ITEMS} more`);
          break;
        }
        items.push(formatLogData(entry, depth + 1, seen));
        count++;
      }
      return `Set(${object.size}){${items.join(", ")}}`;
    }
    const record = object as Record<string, unknown>;
    const keys = Object.keys(record);
    const entries = keys
      .slice(0, MAX_ARRAY_ITEMS)
      .map((key) => `${key}: ${formatLogData(record[key], depth + 1, seen)}`);
    if (keys.length > MAX_ARRAY_ITEMS) entries.push(`…${keys.length - MAX_ARRAY_ITEMS} more`);
    return `{ ${entries.join(", ")} }`;
  } finally {
    seen.delete(object);
  }
}

export class LogStore {
  private level: LogLevel;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly startTime: number;
  private readonly output: ConsoleLike;
  private readonly buffer: LogEntry[] = [];

  constructor(options: LogStoreOptions = {}) {
    this.level = options.level ?? "debug";
    this.maxEntries = options.maxEntries ?? 5000;
    this.now = options.now ?? (() => Date.now());
    this.startTime = this.now();
    this.output = options.console ?? console;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  entries(): LogEntry[] {
    return [...this.buffer];
  }

  dump(): string {
    return this.buffer.map((entry) => entry.line).join("\n");
  }

  clear(): void {
    this.buffer.length = 0;
  }

  debug(tag: string, message: string, data?: unknown): void {
    this.append("debug", tag, message, data);
  }

  info(tag: string, message: string, data?: unknown): void {
    this.append("info", tag, message, data);
  }

  warn(tag: string, message: string, data?: unknown): void {
    this.append("warn", tag, message, data);
  }

  error(tag: string, message: string, data?: unknown): void {
    this.append("error", tag, message, data);
  }

  private append(level: ActiveLogLevel, tag: string, message: string, data?: unknown): void {
    if (LEVEL_VALUES[level] < LEVEL_VALUES[this.level]) return;
    const time = this.now();
    const elapsed = Math.max(0, time - this.startTime);
    const prefix = `[dufs ${formatClock(time)} +${(elapsed / 1000).toFixed(3)}s] ${level.toUpperCase()} [${tag}]`;
    const line = data === undefined ? `${prefix} ${message}` : `${prefix} ${message} ${formatLogData(data)}`;
    this.buffer.push({ time, elapsed, level, tag, message, data, line });
    if (this.buffer.length > this.maxEntries) {
      this.buffer.splice(0, this.buffer.length - this.maxEntries);
    }

    const method = level === "error" ? this.output.error : level === "warn" ? this.output.warn : this.output.log;
    try {
      if (data === undefined) method.call(this.output, prefix, message);
      else method.call(this.output, prefix, message, data);
    } catch {
      // Console failures must never interrupt playback.
    }
  }
}

function defaultLogLevel(): LogLevel {
  if (typeof window !== "undefined" && typeof location !== "undefined") {
    const requested = new URLSearchParams(location.search).get("log")?.toLowerCase();
    if (requested && (VALID_LEVELS as string[]).includes(requested)) return requested as LogLevel;
  }
  return "warn";
}

export interface DufsLogApi {
  dump(): string;
  copy(): Promise<number>;
  clear(): void;
  setLevel(level: LogLevel): void;
  getLevel(): LogLevel;
  entries(): LogEntry[];
}

declare global {
  interface Window {
    dufsLog?: DufsLogApi;
  }
}

export const log = new LogStore({ level: defaultLogLevel(), maxEntries: 5000 });

if (typeof window !== "undefined") {
  window.dufsLog = {
    dump: () => log.dump(),
    copy: async () => {
      const text = log.dump();
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable; call dufsLog.dump() instead");
      }
      await navigator.clipboard.writeText(text);
      return text.length;
    },
    clear: () => log.clear(),
    setLevel: (level) => log.setLevel(level),
    getLevel: () => log.getLevel(),
    entries: () => log.entries(),
  };
}
