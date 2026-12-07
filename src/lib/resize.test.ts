// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushSync = vi.hoisted(() => vi.fn((fn: () => void) => fn()));
vi.mock("react-dom", async (orig) => ({ ...(await orig<typeof import("react-dom")>()), flushSync }));
import { boxSize, observeSize } from "./resize";

type Cb = (entries: unknown[]) => void;
const made: { cb: Cb; observe: ReturnType<typeof vi.fn>; unobserve: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
const entry = (target: Element, w: number, h: number, bw = w, bh = h) => ({
  target,
  contentRect: { width: w, height: h },
  contentBoxSize: [{ inlineSize: w, blockSize: h }],
  borderBoxSize: [{ inlineSize: bw, blockSize: bh }],
});
const el = () => document.createElement("div");

beforeEach(() => {
  made.length = 0;
  flushSync.mockClear();
  vi.stubGlobal("ResizeObserver", vi.fn(function (this: unknown, cb: Cb) {
    const o = { cb, observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
    made.push(o);
    return o;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("observeSize", () => {
  it("watches every element with one observer and hands each its newest size", () => {
    const [a, b] = [el(), el()];
    const seenA = vi.fn();
    const seenB = vi.fn();
    const stops = [observeSize(a, seenA), observeSize(b, seenB)];
    expect(made).toHaveLength(1);
    made[0].cb([entry(a, 100, 50), entry(b, 300, 40, 310, 48), entry(a, 120, 50)]);
    expect(seenA).toHaveBeenCalledTimes(1);
    expect(seenA.mock.calls[0][0]).toMatchObject({ width: 120, height: 50 });
    expect(seenB.mock.calls[0][0]).toEqual({ width: 300, height: 40, borderWidth: 310, borderHeight: 48 });
    stops.forEach((s) => s());
  });

  it("flushes an element's first size in the frame, and lets later ones render as a normal update", () => {
    const a = el();
    const seen = vi.fn();
    const stop = observeSize(a, seen);
    made[0].cb([entry(a, 100, 50)]);
    expect(flushSync).toHaveBeenCalledTimes(1);
    made[0].cb([entry(a, 140, 50)]);
    expect(flushSync).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
  });

  it("flushes a later size when the caller calls it urgent", () => {
    const a = el();
    let urgent = false;
    const stop = observeSize(a, () => {}, () => urgent);
    made[0].cb([entry(a, 100, 50)]);
    urgent = true;
    made[0].cb([entry(a, 140, 50)]);
    expect(flushSync).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not count a hidden element's 0 x 0 as its first size", () => {
    const a = el();
    const stop = observeSize(a, () => {});
    made[0].cb([entry(a, 0, 0)]);
    made[0].cb([entry(a, 200, 80)]);
    expect(flushSync).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stops calling an element's listener on unsubscribe", () => {
    const a = el();
    const seen = vi.fn();
    observeSize(a, seen)();
    expect(made[0].unobserve).toHaveBeenCalledWith(a);
    made[0].cb([entry(a, 100, 50)]);
    expect(seen).not.toHaveBeenCalled();
  });

  it("does nothing without ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const seen = vi.fn();
    expect(() => observeSize(el(), seen)()).not.toThrow();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("boxSize", () => {
  it("takes the border box from the element where the entry has no box sizes (older WebKit)", () => {
    const target = el();
    Object.defineProperty(target, "offsetWidth", { value: 302 });
    Object.defineProperty(target, "offsetHeight", { value: 208 });
    const size = boxSize({ target, contentRect: { width: 300, height: 200 } } as unknown as ResizeObserverEntry);
    expect(size).toEqual({ width: 300, height: 200, borderWidth: 302, borderHeight: 208 });
  });
});
