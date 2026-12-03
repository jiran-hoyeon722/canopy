import { describe, expect, it, vi } from "vitest";
import { transitionName, withViewTransition } from "./transition";

describe("withViewTransition", () => {
  it("hands the update to startViewTransition when available", () => {
    const update = vi.fn();
    const doc = { startViewTransition: vi.fn((fn: () => void) => fn()) };
    expect(withViewTransition(update, { doc })).toBe(true);
    expect(doc.startViewTransition).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
  });

  it("updates at once without the API or with reduced motion", () => {
    const update = vi.fn();
    expect(withViewTransition(update, { doc: {} })).toBe(false);
    const doc = { startViewTransition: vi.fn() };
    expect(withViewTransition(update, { doc, reduced: true })).toBe(false);
    expect(doc.startViewTransition).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(2);
  });
});

describe("withViewTransition after", () => {
  it("runs after the update even when the engine calls the update later", () => {
    const calls: string[] = [];
    let pending: (() => void) | undefined;
    const doc = { startViewTransition: vi.fn((fn: () => void) => { pending = fn; }) };
    withViewTransition(() => calls.push("update"), { doc, after: () => calls.push("after") });
    expect(calls).toEqual([]);
    pending!();
    expect(calls).toEqual(["update", "after"]);

    withViewTransition(() => calls.push("update"), { doc: {}, after: () => calls.push("after") });
    expect(calls).toEqual(["update", "after", "update", "after"]);
  });
});

describe("transitionName", () => {
  it("is a valid ident and differs for paths that a character swap would merge", () => {
    const names = ["/w/a b", "/w/a_b", "/w/a-b", "/w/한글", "/w/a/b", "/w/a.b"].map(transitionName);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^tile-[a-z0-9]+$/);
    expect(transitionName("/w/a b")).toBe(transitionName("/w/a b"));
  });
});
