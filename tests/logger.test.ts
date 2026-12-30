import { describe, expect, test } from "bun:test";
import { formatLogData, LogStore } from "../src/logger.ts";

function fakeConsole() {
  const calls: { method: string; args: unknown[] }[] = [];
  const record = (method: string) => (...args: unknown[]) => {
    calls.push({ method, args });
  };
  return {
    calls,
    console: {
      log: record("log"),
      warn: record("warn"),
      error: record("error"),
    },
  };
}

describe("logger", () => {
  test("filters messages below the configured level", () => {
    const { calls, console } = fakeConsole();
    const store = new LogStore({ level: "info", console });

    store.debug("test", "hidden");
    store.info("test", "shown", { a: 1 });
    store.warn("test", "warn");
    store.error("test", "error");

    expect(store.entries().map((entry) => entry.message)).toEqual(["shown", "warn", "error"]);
    expect(calls.map((call) => call.method)).toEqual(["log", "warn", "error"]);
  });

  test("writes timestamped lines and formats structured data in dump", () => {
    let now = 1000;
    const { console } = fakeConsole();
    const store = new LogStore({ level: "debug", console, now: () => now });

    store.info("remux", "hello", { a: 1, b: [2, 3] });
    now = 2500;
    store.debug("buffer", "tick");

    const lines = store.dump().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("[dufs ");
    expect(lines[0]).toContain("+0.000s] INFO [remux] hello");
    expect(lines[0]).toContain("{ a: 1, b: [2, 3] }");
    expect(lines[1]).toContain("+1.500s] DEBUG [buffer] tick");
  });

  test("trims oldest entries when maxEntries is exceeded and clear empties the buffer", () => {
    const { console } = fakeConsole();
    const store = new LogStore({ level: "debug", console, maxEntries: 3 });

    for (let i = 0; i < 5; i++) store.info("test", `line ${i}`);

    expect(store.entries().map((entry) => entry.message)).toEqual(["line 2", "line 3", "line 4"]);
    store.clear();
    expect(store.entries()).toEqual([]);
    expect(store.dump()).toBe("");
  });

  test("formatLogData handles errors, typed arrays, circular objects and truncation", () => {
    expect(formatLogData(new Error("boom"))).toContain("Error: boom");
    expect(formatLogData(new Uint8Array(4))).toBe("Uint8Array(4)");

    const circular: Record<string, unknown> = { name: "node" };
    circular.self = circular;
    expect(formatLogData(circular)).toContain("self: [Circular]");

    expect(formatLogData("x".repeat(600))).toContain("…(600)");
  });

  test("setLevel changes filtering at runtime", () => {
    const { console } = fakeConsole();
    const store = new LogStore({ level: "error", console });

    store.warn("test", "hidden");
    expect(store.entries()).toHaveLength(0);

    store.setLevel("debug");
    expect(store.getLevel()).toBe("debug");
    store.warn("test", "shown");
    expect(store.entries().map((entry) => entry.message)).toEqual(["shown"]);
  });
});
