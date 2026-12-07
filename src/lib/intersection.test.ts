// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { nearView, observeIntersection, setNearView } from "./intersection";

type Entry = { isIntersecting: boolean; target: Element };
const stub = () => {
  const made: { cb: (e: Entry[]) => void; opts?: IntersectionObserverInit; observe: ReturnType<typeof vi.fn>; unobserve: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal("IntersectionObserver", vi.fn(function (this: unknown, cb: (e: Entry[]) => void, opts?: IntersectionObserverInit) {
    const o = { cb, opts, observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
    made.push(o);
    return o;
  }));
  return made;
};
const el = () => document.createElement("div");

afterEach(() => vi.unstubAllGlobals());

describe("observeIntersection", () => {
  it("makes one observer per root and margin, however many targets", () => {
    const made = stub();
    const root = el();
    const stops = [el(), el(), el()].flatMap((t) => [
      observeIntersection(t, () => {}, { root, rootMargin: "800px 0px" }),
      observeIntersection(t, () => {}),
    ]);
    expect(made).toHaveLength(2);
    expect(made[0].opts).toEqual({ root, rootMargin: "800px 0px" });
    expect(made[0].observe).toHaveBeenCalledTimes(3);
    stops.forEach((s) => s());
  });

  it("hands each target only its newest entry from a batch", () => {
    const made = stub();
    const [a, b] = [el(), el()];
    const seenA = vi.fn();
    const seenB = vi.fn();
    const stops = [observeIntersection(a, seenA), observeIntersection(b, seenB)];
    made[0].cb([{ isIntersecting: true, target: a }, { isIntersecting: true, target: b }, { isIntersecting: false, target: a }]);
    expect(seenA).toHaveBeenCalledTimes(1);
    expect(seenA.mock.calls[0][0].isIntersecting).toBe(false);
    expect(seenB.mock.calls[0][0].isIntersecting).toBe(true);
    stops.forEach((s) => s());
  });

  it("stops watching a target on unsubscribe and disconnects when none are left", () => {
    const made = stub();
    const [a, b] = [el(), el()];
    const seen = vi.fn();
    const stopA = observeIntersection(a, seen);
    const stopB = observeIntersection(b, () => {});
    stopA();
    expect(made[0].unobserve).toHaveBeenCalledWith(a);
    made[0].cb([{ isIntersecting: true, target: a }]);
    expect(seen).not.toHaveBeenCalled();
    expect(made[0].disconnect).not.toHaveBeenCalled();
    stopB();
    expect(made[0].disconnect).toHaveBeenCalled();
    observeIntersection(a, () => {})();
    expect(made).toHaveLength(2);
  });

  it("does nothing without IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const seen = vi.fn();
    expect(() => observeIntersection(el(), seen)()).not.toThrow();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("observeIntersection across constructor swaps", () => {
  it("disconnects observers made from an earlier constructor", () => {
    const first = stub();
    observeIntersection(el(), () => {});
    const second = stub();
    const stop = observeIntersection(el(), () => {});
    expect(first[0].disconnect).toHaveBeenCalled();
    expect(second).toHaveLength(1);
    stop();
  });
});

describe("nearView", () => {
  it("counts a tile as near until the observer says otherwise", () => {
    const el = document.createElement("div");
    expect(nearView(el)).toBe(true);
    setNearView(el, false);
    expect(nearView(el)).toBe(false);
    setNearView(el, true);
    expect(nearView(el)).toBe(true);
  });
});
