import { describe, expect, it } from "vitest";
import {
  bodyPx, clampBody, dropSide, MAX_BODY, mergeOrder, MIN_BODY, MIN_SPAN, moveBy, moveTo, nextSize, normalizeCustom, normalizePaths, normalizeSizes,
  resolveTile, rowColumns, rowSpanFor, sameOrder, snapSpan, stepTile, SUB_COLS, tileSpan, withCustom, ALL_COLUMNS, MIN_TILE_PX, minSpan, headWraps,
} from "./layout";

describe("moveTo", () => {
  const order = ["a", "b", "c", "d"];

  it("puts the tile before or after the target", () => {
    expect(moveTo(order, "d", "b", "before")).toEqual(["a", "d", "b", "c"]);
    expect(moveTo(order, "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(order, "a", "d", "after")).toEqual(["b", "c", "d", "a"]);
  });

  it("ignores a drop on itself or on an unknown tile", () => {
    expect(moveTo(order, "b", "b", "after")).toBe(order);
    expect(moveTo(order, "b", "x", "after")).toBe(order);
  });
});

describe("moveBy", () => {
  it("hops over the visible neighbour, skipping filtered-out tiles", () => {
    const order = ["a", "hidden", "b", "c"];
    expect(moveBy(order, ["a", "b", "c"], "b", -1)).toEqual(["b", "a", "hidden", "c"]);
    expect(moveBy(order, ["a", "b", "c"], "a", 1)).toEqual(["hidden", "b", "a", "c"]);
  });

  it("does nothing at either end", () => {
    const order = ["a", "b"];
    expect(moveBy(order, order, "a", -1)).toBe(order);
    expect(moveBy(order, order, "b", 1)).toBe(order);
  });
});

describe("tileSpan", () => {
  it("clamps column spans to the column count", () => {
    expect(tileSpan("large", 3).col).toBe(2);
    expect(tileSpan("large", 1).col).toBe(1);
    expect(tileSpan("wide", 3).col).toBe(3);
    expect(tileSpan("normal", 3)).toMatchObject({ col: 1, row: 2 });
  });

  it("stacks two small tiles in one normal tile's height", () => {
    expect(tileSpan("small", 2).row * 2).toBe(tileSpan("normal", 2).row);
  });
});

describe("dropSide", () => {
  const rect = { left: 0, top: 0, width: 100, height: 200 };
  it("splits left/right in a multi-column row and top/bottom on a full row", () => {
    expect(dropSide(rect, 20, 190, false)).toBe("before");
    expect(dropSide(rect, 80, 10, false)).toBe("after");
    expect(dropSide(rect, 90, 50, true)).toBe("before");
    expect(dropSide(rect, 10, 150, true)).toBe("after");
  });
});

describe("stored values", () => {
  it("keeps only known sizes and drops the default", () => {
    expect(normalizeSizes({ "/a": "large", "/b": "huge", "/c": "normal", "/d": "small" })).toEqual({ "/a": "large", "/d": "small" });
    expect(normalizeSizes(["x"])).toEqual({});
    expect(normalizeSizes(null)).toEqual({});
  });

  it("keeps only path strings", () => {
    expect(normalizePaths(["/a", 3, "/b"])).toEqual(["/a", "/b"]);
    expect(normalizePaths("x")).toEqual([]);
  });

  it("cycles sizes", () => {
    expect(nextSize("normal")).toBe("large");
    expect(nextSize("wide")).toBe("small");
  });
});

describe("mergeOrder", () => {
  it("keeps repos that aren't loaded in their slots and fills the rest in the new order", () => {
    expect(mergeOrder(["a", "x", "b", "c"], ["c", "a", "b"])).toEqual(["c", "x", "a", "b"]);
  });

  it("appends new repos and seeds an empty list", () => {
    expect(mergeOrder(["a", "b"], ["b", "a", "n"])).toEqual(["b", "a", "n"]);
    expect(mergeOrder([], ["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("sameOrder", () => {
  it("compares by content", () => {
    expect(sameOrder(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameOrder(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameOrder(["a"], ["a", "b"])).toBe(false);
  });

  it("catches a drop that leaves the order as it was", () => {
    const order = ["a", "b", "c"];
    expect(sameOrder(moveTo(order, "a", "b", "before"), order)).toBe(true);
  });
});

describe("free resize", () => {
  it("defaults to the preset in grid tracks and preset body height", () => {
    expect(resolveTile("normal", 2)).toEqual({ col: SUB_COLS, row: 2, bodyH: bodyPx(12), customW: false, customH: false });
    expect(resolveTile("wide", 3).col).toBe(3 * SUB_COLS);
    expect(resolveTile("large", 3)).toMatchObject({ col: 2 * SUB_COLS, row: 4 });
  });

  it("lets a manual size override the preset and clamps width to the column count", () => {
    expect(resolveTile("large", 3, { w: 18 })).toMatchObject({ col: 18, row: 4, customW: true, customH: false });
    expect(resolveTile("normal", 1, { w: 30 }).col).toBe(SUB_COLS);
    const t = resolveTile("normal", 2, { h: bodyPx(24) });
    expect(t).toMatchObject({ bodyH: bodyPx(24), row: 4, customH: true });
    expect(resolveTile("small", 2, { h: MIN_BODY }).row).toBe(1);
    expect(t.row).toBe(rowSpanFor(t.bodyH));
  });

  it("snaps a dragged width to the nearest track", () => {
    // 2 columns, 24 tracks, 16px gaps: a track plus its gap is (968 + 16) / 24 = 41px.
    expect(snapSpan(41 * 12 - 16, 968, 16, 2)).toBe(12);
    expect(snapSpan(41 * 13 - 16 + 15, 968, 16, 2)).toBe(13);
    expect(snapSpan(5000, 968, 16, 2)).toBe(24);
    // The floor is a pixel width, so the header and a readable subject still fit: ceil((240 + 16) / 41) = 7 tracks.
    expect(snapSpan(1, 968, 16, 2)).toBe(Math.ceil((MIN_TILE_PX + 16) / 41));
    expect(snapSpan(1, 4000, 16, 1)).toBe(MIN_SPAN);
    expect(snapSpan(1, 200, 16, 1)).toBe(SUB_COLS);
  });

  it("clamps heights", () => {
    expect(clampBody(10)).toBe(MIN_BODY);
    expect(clampBody(1e6)).toBe(MAX_BODY);
    expect(clampBody(400.4)).toBe(400);
  });

  it("patches one axis at a time and drops empty entries", () => {
    let s = withCustom({}, "/a", { w: 15 });
    expect(s).toEqual({ "/a": { w: 15 } });
    s = withCustom(s, "/a", { h: 500 });
    expect(s).toEqual({ "/a": { w: 15, h: 500 } });
    s = withCustom(s, "/a", { w: null });
    expect(s).toEqual({ "/a": { h: 500 } });
    expect(withCustom(s, "/a", { h: null })).toEqual({});
  });

  it("steps from the current size", () => {
    expect(stepTile("normal", 2, undefined, "w", 1)).toEqual({ w: SUB_COLS + 3 });
    expect(stepTile("normal", 2, { w: 24 }, "w", 1)).toEqual({ w: 24 });
    expect(stepTile("normal", 2, undefined, "h", -1, 1)).toEqual({ h: bodyPx(12) - 1 });
    expect(stepTile("small", 2, undefined, "h", -1)).toEqual({ h: MIN_BODY });
  });

  it("keeps only valid stored sizes", () => {
    expect(normalizeCustom({ "/a": { w: 7.4, h: 9999 }, "/b": { w: "x" }, "/c": null, "/d": { h: 1 } }))
      .toEqual({ "/a": { w: 7, h: MAX_BODY }, "/d": { h: MIN_BODY } });
    expect(normalizeCustom([])).toEqual({});
  });
});

describe("rowColumns", () => {
  it("keeps every column when the width is unknown or wide", () => {
    expect(rowColumns(0, 42)).toEqual(ALL_COLUMNS);
    expect(rowColumns(690, 42)).toEqual({ date: true, author: true, sha: true, pills: 2 });
  });

  it("drops author, then date, then sha so the subject keeps its minimum", () => {
    // A 2-column tile on a 1024px window: its rows are about 362px wide.
    expect(rowColumns(362, 42)).toEqual({ date: false, author: false, sha: true, pills: 2 });
    expect(rowColumns(470, 42)).toMatchObject({ date: true, author: false, sha: true });
    // The narrowest dragged tile keeps only the subject and folds extra pills into +N.
    expect(rowColumns(232, 28)).toEqual({ date: false, author: false, sha: false, pills: 1 });
  });

  it("drops columns earlier at a larger font size", () => {
    expect(rowColumns(560, 42).author).toBe(true);
    expect(rowColumns(560, 42, 18 / 14).author).toBe(false);
  });
});

describe("minSpan", () => {
  it("turns the pixel floor into tracks of the grid as it is now wide", () => {
    // 1024px window, 2열: grid 968px, pitch (968 + 16) / 24 = 41px.
    expect(minSpan(2, 968)).toBe(Math.ceil((MIN_TILE_PX + 16) / 41));
    expect(minSpan(1, 4000)).toBe(MIN_SPAN);
    expect(minSpan(1, 200)).toBe(SUB_COLS);
    expect(minSpan(2, 0)).toBe(MIN_SPAN);
  });

  it("is the floor for palette steps and saved widths too", () => {
    const min = minSpan(2, 968);
    expect(stepTile("normal", 2, { w: min }, "w", -1, undefined, min)).toEqual({ w: min });
    expect(resolveTile("normal", 2, { w: MIN_SPAN }, min).col).toBe(min);
  });
});

describe("headWraps", () => {
  it("wraps the tools when the title would not keep its room", () => {
    expect(headWraps(346, 190)).toBe(true);
    expect(headWraps(600, 190)).toBe(false);
    expect(headWraps(0, 190)).toBe(false);
    expect(headWraps(400, 190, 1, false)).toBe(false);
    expect(headWraps(400, 190, 18 / 14, false)).toBe(true);
  });
});
