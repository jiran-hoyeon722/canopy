// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClock, useClockWhile } from "./clock";

afterEach(() => vi.useRealTimers());

describe("createClock", () => {
  it("runs one timer for all subscribers and stops it when the last leaves", () => {
    vi.useFakeTimers();
    let t = 1_000;
    const clock = createClock(60_000, () => t);
    const a = vi.fn();
    const b = vi.fn();
    const offA = clock.subscribe(a);
    const offB = clock.subscribe(b);
    expect(vi.getTimerCount()).toBe(1);
    t = 61_000;
    vi.advanceTimersByTime(60_000);
    expect(clock.now()).toBe(61_000);
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1]);
    offA();
    offB();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useClockWhile", () => {
  it("re-renders on a tick only while active, and catches up on refresh", () => {
    vi.useFakeTimers();
    let t = 0;
    const clock = createClock(60_000, () => t);
    const active = { current: true };
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useClockWhile(clock, active);
    });
    expect(result.current[0]).toBe(0);

    t = 60_000;
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current[0]).toBe(60_000);

    active.current = false;
    const before = renders;
    t = 120_000;
    act(() => vi.advanceTimersByTime(60_000));
    expect(renders).toBe(before);
    expect(result.current[0]).toBe(60_000);

    active.current = true;
    act(() => result.current[1]());
    expect(result.current[0]).toBe(120_000);
  });
});
