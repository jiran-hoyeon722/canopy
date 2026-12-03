import { describe, expect, it } from "vitest";
import { anchorSlack, anchoredScrollTop, clampMenu, revealScrollTop, rowAnchoredScrollTop, rowTop, trimSlack } from "./scroll";

const layout = (shas: string[], openSha: string | null = null) => ({ shas, openSha, row: 26, detail: 220 });

describe("anchoredScrollTop", () => {
  it("keeps the viewed row in place when commits land above it", () => {
    const prev = layout(["c", "b", "a"]);
    const next = layout(["e", "d", "c", "b", "a"]);
    expect(anchoredScrollTop(prev, next, 26 + 5)).toBe(3 * 26 + 5);
  });

  it("accounts for an open detail panel above the viewed row", () => {
    const prev = layout(["c", "b", "a", "z"], "b");
    const next = layout(["d", "c", "b", "a", "z"], "b");
    const top = rowTop(prev, 2);
    expect(top).toBe(2 * 26 + 220);
    expect(anchoredScrollTop(prev, next, top)).toBe(rowTop(next, 3));
  });

  it("falls back to the next surviving row when the viewed one vanished", () => {
    const prev = layout(["c", "b", "a"]);
    const next = layout(["x", "c2", "a"]);
    expect(anchoredScrollTop(prev, next, 26)).toBe(2 * 26 - 26);
  });
});

describe("clampMenu", () => {
  it("leaves a menu that fits where the pointer is", () => {
    expect(clampMenu(100, 100, 220, 90, 1000, 800)).toEqual({ left: 100, top: 100 });
  });

  it("flips left and up near the window edges", () => {
    expect(clampMenu(900, 760, 220, 90, 1000, 800)).toEqual({ left: 680, top: 670 });
  });
});

describe("revealScrollTop", () => {
  it("leaves the scroll alone when the range is already visible", () => {
    expect(revealScrollTop(100, 300, 150, 300)).toBe(100);
  });
  it("scrolls down just enough to show the bottom of an opened detail", () => {
    expect(revealScrollTop(0, 300, 260, 506)).toBe(206);
  });
  it("prefers the top when the range is above or taller than the view", () => {
    expect(revealScrollTop(200, 300, 120, 200)).toBe(120);
    expect(revealScrollTop(0, 100, 50, 400)).toBe(50);
  });
});

describe("anchorSlack / trimSlack", () => {
  it("adds just enough room for an anchored scrollTop the body could not reach", () => {
    expect(anchorSlack(78, 540, 540, 0)).toBe(78);
    expect(anchorSlack(78, 600, 540, 0)).toBe(18);
    // Content shorter than the body: the empty space below counts against the room too.
    expect(anchorSlack(78, 488, 540, 0)).toBe(130);
    expect(anchorSlack(26, 600, 540, 10)).toBe(10);
  });

  it("lets go of the slack as it scrolls out of view, never more than is off screen", () => {
    expect(trimSlack(78, 540, 540, 78)).toBe(78);
    expect(trimSlack(30, 540, 540, 78)).toBe(30);
    expect(trimSlack(0, 540, 540, 78)).toBe(0);
  });
});

describe("rowAnchoredScrollTop", () => {
  it("keeps the open row in place when commits land both above and below the top row", () => {
    // A rewrite: two new commits sort above the old top, one between it and the open row.
    const prev = layout(["c", "b", "a"], "b");
    const next = layout(["y", "x", "c", "w", "b", "a"], "b");
    expect(rowAnchoredScrollTop(prev, next, 0, 540, "b")).toBe(rowTop(next, 4) - rowTop(prev, 1));
    expect(anchoredScrollTop(prev, next, 0)).toBe(2 * 26);
  });

  it("gives way to the top-row anchor when the open row is off screen or gone", () => {
    const prev = layout(["c", "b", "a"], "a");
    const next = layout(["d", "c", "b", "a"], "a");
    expect(rowAnchoredScrollTop(prev, next, 0, 40, "a")).toBeNull();
    expect(rowAnchoredScrollTop(prev, layout(["d", "c", "b"]), 0, 540, "a")).toBeNull();
  });
});
