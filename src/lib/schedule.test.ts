import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backoffDelay, createFrameQueue, createKeyedThrottle, createSemaphore, createStagger, dueForFetch, firstRoundStart, MAX_JITTER_MS, normalizeInterval, randomJitter, visibleFirst } from "./schedule";

describe("fetch interval setting", () => {
  it("defaults to 5 minutes for unknown stored values", () => {
    expect(normalizeInterval(60_000)).toBe(60_000);
    expect(normalizeInterval(0)).toBe(0);
    expect(normalizeInterval(true)).toBe(300_000);
    expect(normalizeInterval(12345)).toBe(300_000);
  });

  it("jitters between 0 and 30 seconds", () => {
    expect(randomJitter(() => 0)).toBe(0);
    expect(randomJitter(() => 0.999999)).toBe(MAX_JITTER_MS);
    expect(randomJitter(() => 0.5)).toBe(15_000);
  });
});

describe("dueForFetch", () => {
  const base = {
    paths: ["/a", "/b", "/c"], interval: 300_000, startedAt: 0,
    lastFetch: {} as Record<string, number>, jitter: { "/a": 0, "/b": 10_000, "/c": 20_000 } as Record<string, number>,
    visible: new Set<string>(), inFlight: new Set<string>(),
  };

  it("spreads the first round by each repo's jitter", () => {
    expect(dueForFetch({ ...base, now: 0 })).toEqual(["/a"]);
    expect(dueForFetch({ ...base, now: 15_000 })).toEqual(["/a", "/b"]);
    expect(dueForFetch({ ...base, now: 30_000 })).toEqual(["/a", "/b", "/c"]);
  });

  it("waits a full interval plus jitter after the last fetch", () => {
    const lastFetch = { "/a": 1_000, "/b": 1_000, "/c": 1_000 };
    expect(dueForFetch({ ...base, lastFetch, now: 300_999 })).toEqual([]);
    expect(dueForFetch({ ...base, lastFetch, now: 311_000 })).toEqual(["/a", "/b"]);
  });

  it("never fetches when off, and skips repos already fetching", () => {
    expect(dueForFetch({ ...base, interval: 0, now: 1e9 })).toEqual([]);
    expect(dueForFetch({ ...base, now: 1e9, inFlight: new Set(["/b"]) })).toEqual(["/a", "/c"]);
  });

  it("backs a repeatedly failing repo off by doubling its wait", () => {
    const lastFetch = { "/a": 0, "/b": 0, "/c": 0 };
    const failures = { "/a": 1, "/b": 2, "/c": 3 };
    expect(dueForFetch({ ...base, lastFetch, failures, now: 300_000 })).toEqual(["/a"]);
    expect(dueForFetch({ ...base, lastFetch, failures, now: 610_000 })).toEqual(["/a", "/b"]);
    expect(dueForFetch({ ...base, lastFetch, failures, now: 1_220_000 })).toEqual(["/a", "/b", "/c"]);
  });

  it("puts visible tiles first", () => {
    expect(dueForFetch({ ...base, now: 1e9, visible: new Set(["/c"]) })).toEqual(["/c", "/a", "/b"]);
    expect(visibleFirst(["/a", "/b"], new Set(["/b"]))).toEqual(["/b", "/a"]);
  });
});

describe("backoffDelay", () => {
  it("doubles per identical failure after the first and stops at an hour", () => {
    expect(backoffDelay(60_000)).toBe(60_000);
    expect(backoffDelay(60_000, 1)).toBe(60_000);
    expect(backoffDelay(60_000, 2)).toBe(120_000);
    expect(backoffDelay(60_000, 4)).toBe(480_000);
    expect(backoffDelay(60_000, 20)).toBe(3_600_000);
    expect(backoffDelay(900_000, 9)).toBe(3_600_000);
  });
});

describe("createKeyedThrottle", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs at once, then folds a burst into one trailing call per key", () => {
    const fn = vi.fn();
    const t = createKeyedThrottle(fn, 2_000);
    t.call("a");
    t.call("a");
    t.call("a");
    t.call("b");
    expect(fn.mock.calls).toEqual([["a"], ["b"]]);
    vi.advanceTimersByTime(1_999);
    expect(fn).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(fn.mock.calls).toEqual([["a"], ["b"], ["a"]]);
    t.cancel();
  });
});

describe("createStagger", () => {
  it("gives three slots 80ms apart per burst, then none until the burst ends", () => {
    const claim = createStagger(3, 80, 1_000);
    expect([claim(0), claim(10), claim(20), claim(30)]).toEqual([0, 80, 160, null]);
    expect(claim(2_000)).toBe(0);
  });

  it("starts a new burst when the clock goes back", () => {
    const claim = createStagger(3, 80, 1_000);
    [5_000, 5_000, 5_000].forEach((t) => claim(t));
    expect(claim(5_010)).toBeNull();
    expect(claim(1_000)).toBe(0);
  });
});

describe("firstRoundStart", () => {
  it("restarts the first round when auto fetch is switched on later", () => {
    expect(firstRoundStart(0, 300_000, 1_000, 900_000)).toBe(900_000);
    expect(firstRoundStart(60_000, 300_000, 1_000, 900_000)).toBe(1_000);
    expect(firstRoundStart(300_000, 0, 1_000, 900_000)).toBe(1_000);
  });

  it("keeps the jitter spread after a late switch-on", () => {
    const now = 10 * 60_000;
    const startedAt = firstRoundStart(0, 300_000, 0, now);
    const due = dueForFetch({
      now, paths: ["/a", "/b"], interval: 300_000, startedAt, lastFetch: {},
      jitter: { "/a": 0, "/b": 20_000 }, visible: new Set(), inFlight: new Set(),
    });
    expect(due).toEqual(["/a"]);
  });
});

describe("createSemaphore", () => {
  it("caps concurrent tasks across separate callers", async () => {
    const sem = createSemaphore(3);
    let running = 0;
    let peak = 0;
    const gates: (() => void)[] = [];
    const task = () =>
      sem.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise<void>((r) => gates.push(r));
        running--;
      });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const all = [...Array.from({ length: 4 }, task), ...Array.from({ length: 4 }, task)];
    await flush();
    expect(running).toBe(3);
    for (let done = 0; done < 8; done++) {
      gates.shift()!();
      await flush();
    }
    await Promise.all(all);
    expect(peak).toBe(3);
    expect(sem.active).toBe(0);
  });

  it("frees the slot when a task throws", async () => {
    const sem = createSemaphore(1);
    await expect(sem.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    await expect(sem.run(async () => 1)).resolves.toBe(1);
    expect(sem.active).toBe(0);
  });
});

describe("createFrameQueue", () => {
  it("runs the first call at once and each later one in a frame of its own", () => {
    const frames: (() => void)[] = [];
    const enqueue = createFrameQueue((cb) => frames.push(cb));
    const ran: string[] = [];
    ["a", "b", "c"].forEach((k) => enqueue(() => ran.push(k)));
    expect(ran).toEqual(["a"]);
    frames.shift()!();
    expect(ran).toEqual(["a", "b"]);
    frames.shift()!();
    expect(ran).toEqual(["a", "b", "c"]);
    // The frame after the last finds the queue empty and stops; the next call runs at once.
    frames.shift()!();
    expect(frames).toHaveLength(0);
    enqueue(() => ran.push("d"));
    expect(ran).toEqual(["a", "b", "c", "d"]);
  });
});
