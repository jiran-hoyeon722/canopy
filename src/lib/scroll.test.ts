import { describe, expect, it } from "vitest";
import { anchoredScrollTop, clampMenu, revealScrollTop, rowRuns, rowTop, rowWindow } from "./scroll";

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

describe("rowWindow", () => {
  it("builds the rows in view plus the overscan on each side", () => {
    expect(rowWindow(200, 26, 0, 320, -1, 220, 10)).toEqual([0, 22]);
    expect(rowWindow(200, 26, 26 * 100, 320, -1, 220, 10)).toEqual([90, 122]);
    expect(rowWindow(200, 26, 26 * 195, 320, -1, 220, 10)).toEqual([185, 199]);
  });

  it("skips the open detail's height when mapping scroll to rows below it", () => {
    // Detail after row 5: row 6 starts at 6*26 + 220.
    expect(rowWindow(200, 26, 6 * 26 + 220, 100, 5, 220, 0)).toEqual([6, 9]);
    // Inside the detail the first row is the one right after it.
    expect(rowWindow(200, 26, 6 * 26 + 100, 50, 5, 220, 0)).toEqual([6, 6]);
  });

  it("is empty with no rows and clamped past the end", () => {
    expect(rowWindow(0, 26, 0, 320, -1, 220, 10)).toEqual([0, -1]);
    expect(rowWindow(5, 26, 9999, 320, -1, 220, 2)).toEqual([4, 4]);
  });
});

describe("rowRuns", () => {
  it("merges pinned rows into the window and keeps far ones as single runs", () => {
    expect(rowRuns(200, [10, 30], [0, 31, 20, 150])).toEqual([[0, 0], [10, 31], [150, 150]]);
    expect(rowRuns(200, [10, 30], [9, -1, 500])).toEqual([[9, 30]]);
  });
});
