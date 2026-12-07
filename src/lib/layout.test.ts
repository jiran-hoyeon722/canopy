import { describe, expect, it } from "vitest";
import {
  bodyPx, clampBody, dropSide, MAX_BODY, mergeOrder, MIN_BODY, MIN_SPAN, moveBy, moveTo, nextSize, normalizeCustom, normalizePaths, normalizeSizes,
  fitBody, fitSpan, packSpan, pillRoom, packTiles, resolveTile, restackTiles, rowColumns, sameColumns, graphColumn, graphWidth, GRAPH_MAX_LANES, SUBJECT_MIN, sameOrder, DATE_COL, AUTHOR_COL, SHA_COL, snapSpan, stepTile, SUB_COLS, tileSpan, withCustom, ALL_COLUMNS, MIN_TILE_PX, minSpan, toolsShown,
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
    expect(tileSpan("normal", 3)).toMatchObject({ col: 1, bodyRows: 12 });
  });
});

describe("packing", () => {
  it("spans the rows a tile and the gap under it need, rounding up", () => {
    expect(packSpan(421, 16, 4)).toBe(110);
    expect(packSpan(422, 16, 4)).toBe(110);
    expect(packSpan(425, 16, 4)).toBe(111);
    expect(packSpan(0, 0, 4)).toBe(1);
  });

  it("puts a tile right under a shorter neighbour instead of under the tallest one in its row", () => {
    // Two columns of 12 tracks: a short tile beside a tall one, then two more.
    const at = packTiles([{ w: 12, span: 50 }, { w: 12, span: 150 }, { w: 12, span: 60 }, { w: 12, span: 40 }], 24);
    expect(at).toEqual([{ x: 0, top: 0, w: 12 }, { x: 12, top: 0, w: 12 }, { x: 0, top: 50, w: 12 }, { x: 0, top: 110, w: 12 }]);
  });

  it("fills a hole an earlier tile left when a later one fits, like dense grid flow", () => {
    // A 16-track tile leaves 8 tracks free beside it; a full-width tile goes below, then an 8-track tile fills the hole.
    const at = packTiles([{ w: 16, span: 100 }, { w: 24, span: 50 }, { w: 8, span: 60 }], 24);
    expect(at).toEqual([{ x: 0, top: 0, w: 16 }, { x: 0, top: 100, w: 24 }, { x: 16, top: 0, w: 8 }]);
  });

  it("clamps a width wider than the grid", () => {
    expect(packTiles([{ w: 30, span: 10 }, { w: 12, span: 10 }], 24)).toEqual([{ x: 0, top: 0, w: 24 }, { x: 0, top: 10, w: 12 }]);
  });

  // Preset tiles in 2 columns: a normal one wants 12 tracks and may be as narrow as 5; any may be as wide as the grid.
  const flex = (span: number, w = 12) => ({ w, span, min: w === 12 ? 5 : w, max: 24 });

  it("narrows a preset tile into the strip a custom width left beside itself", () => {
    // A tile dragged to 18 of 24 tracks leaves 6: no 12-track tile fits there, but one narrowed to 6 does.
    const at = packTiles([{ w: 18, span: 180 }, flex(100), flex(60), flex(100)], 24);
    expect(at).toEqual([{ x: 0, top: 0, w: 18 }, { x: 18, top: 0, w: 6 }, { x: 18, top: 100, w: 6 }, { x: 0, top: 180, w: 12 }]);
  });

  it("doesn't narrow a tile that would hang below the strip", () => {
    // 20 rows are left in the strip: a 100-row tile waits for the full width under the custom one instead.
    const at = packTiles([{ w: 18, span: 180 }, flex(160), flex(100)], 24);
    expect(at[2]).toEqual({ x: 0, top: 180, w: 12 });
  });

  it("widens a preset tile over a leftover no later tile could fill", () => {
    // 8 + 12 leaves 4 tracks, narrower than any tile can get: the 12-track tile takes them.
    const at = packTiles([{ w: 8, span: 100 }, flex(100), flex(100)], 24);
    expect(at).toEqual([{ x: 0, top: 0, w: 8 }, { x: 8, top: 0, w: 16 }, { x: 0, top: 100, w: 12 }]);
  });

  it("packs preset-only boards as before unless a leftover is left that no later tile fits", () => {
    const items = [flex(50), flex(150), flex(60, 24), flex(40), flex(70)];
    const plain = items.map(({ w, span }) => ({ w, span }));
    expect(packTiles(items, 24)).toEqual(packTiles(plain, 24));
    // The last tile keeps its width rather than stretching over the free column beside it.
    expect(packTiles([flex(50)], 24)).toEqual([{ x: 0, top: 0, w: 12 }]);
  });

  it("widens a preset tile beside a leftover only full-width tiles come after", () => {
    const at = packTiles([flex(50), flex(50, 24), flex(50, 24)], 24);
    expect(at[0]).toEqual({ x: 0, top: 0, w: 24 });
  });

  it("never resizes a tile with a width of its own", () => {
    const at = packTiles([{ w: 18, span: 100 }, { w: 12, span: 50 }], 24);
    expect(at).toEqual([{ x: 0, top: 0, w: 18 }, { x: 0, top: 100, w: 12 }]);
  });

  it("restacks only the tiles under one that grew or shrank, keeping their columns", () => {
    const items = [{ w: 12, span: 50 }, { w: 12, span: 150 }, { w: 12, span: 60 }, { w: 24, span: 40 }];
    const slots = packTiles(items, 24).map((p, i) => ({ ...p, ...items[i] }));
    expect(slots.map((s) => s.top)).toEqual([0, 0, 50, 150]);
    // The first tile opens its detail panel: the tile under it and the full-width one move down, the right column stays.
    expect(restackTiles(slots, [100, 150, 60, 40])).toEqual([0, 0, 100, 160]);
    expect(restackTiles(slots, [50, 150, 60, 40])).toEqual([0, 0, 50, 150]);
    // Shorter than packed pulls up the tile under it; the full-width one still clears the tall right column.
    expect(restackTiles(slots, [20, 150, 60, 40])).toEqual([0, 0, 20, 150]);
  });

  it("keeps the slack a tile was packed with when restacking", () => {
    // The 8-track tile filled the hole beside the 16-track one, so nothing above it in its own tracks.
    const items = [{ w: 16, span: 100 }, { w: 12, span: 30 }, { w: 8, span: 20 }, { w: 8, span: 20 }];
    const slots = packTiles(items, 24).map((p, i) => ({ ...p, ...items[i] }));
    expect(slots.map(({ x, top }) => [x, top])).toEqual([[0, 0], [0, 100], [16, 0], [16, 20]]);
    expect(restackTiles(slots, [100, 30, 50, 20])).toEqual([0, 100, 0, 50]);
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
    expect(resolveTile("normal", 2)).toEqual({ col: SUB_COLS, bodyH: bodyPx(12), customW: false, customH: false });
    expect(resolveTile("wide", 3).col).toBe(3 * SUB_COLS);
    expect(resolveTile("large", 3)).toMatchObject({ col: 2 * SUB_COLS, bodyH: bodyPx(27) });
  });

  it("lets a manual size override the preset and clamps width to the column count", () => {
    expect(resolveTile("large", 3, { w: 18 })).toMatchObject({ col: 18, customW: true, customH: false });
    expect(resolveTile("normal", 1, { w: 30 }).col).toBe(SUB_COLS);
    const t = resolveTile("normal", 2, { h: bodyPx(24) });
    expect(t).toMatchObject({ bodyH: bodyPx(24), customH: true });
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

  it("skips widths that would leave a strip no tile fits in", () => {
    // min 7 in 24 tracks: 18-23 would leave 1-6 tracks, so they go to 17 or the full 24.
    expect(snapSpan(41 * 18 - 16, 968, 16, 2)).toBe(17);
    expect(snapSpan(41 * 21 - 16, 968, 16, 2)).toBe(24);
    expect(snapSpan(41 * 17 - 16, 968, 16, 2)).toBe(17);
  });

  it("fits a width to the grid", () => {
    expect(fitSpan(18, 24, 6)).toBe(18);
    expect(fitSpan(19, 24, 6)).toBe(18);
    expect(fitSpan(22, 24, 6)).toBe(24);
    expect(fitSpan(24, 24, 6)).toBe(24);
    expect(fitSpan(19, 24, 6, 1)).toBe(24);
    expect(fitSpan(23, 24, 6, -1)).toBe(18);
    // Too narrow a grid for two tiles side by side: full width only.
    expect(fitSpan(7, 12, 7)).toBe(12);
  });

  it("fits saved widths and steps to the grid they are shown in", () => {
    // 2 columns, 968px: min 7. A saved 21 (or 18 from a wider window) shows as the nearest width that leaves no hole.
    const min = minSpan(2, 968);
    expect(resolveTile("normal", 2, { w: 21 }, min).col).toBe(24);
    expect(resolveTile("normal", 2, { w: 18 }, min).col).toBe(17);
    expect(resolveTile("normal", 3, { w: 18 }, min).col).toBe(18);
    // Steps jump the gap in the way they go, so a step never lands back where it started.
    expect(stepTile("normal", 2, { w: 17 }, "w", 1, undefined, min)).toEqual({ w: 24 });
    expect(stepTile("normal", 2, { w: 24 }, "w", -1, undefined, min)).toEqual({ w: 17 });
    // A tile the packer narrowed to 7 tracks steps from 7, not from its 12-track preset.
    expect(stepTile("normal", 2, undefined, "w", 1, 1, min, 7)).toEqual({ w: 8 });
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
    // A height fitted to few rows steps from what is on screen, not from the preset.
    expect(stepTile("normal", 2, undefined, "h", -1, undefined, MIN_SPAN, undefined, bodyPx(7))).toEqual({ h: bodyPx(5) });
  });

  it("gives a ref name the room a short subject leaves", () => {
    const fit = rowColumns(800, 42);
    expect(fit.descPx).toBeGreaterThan(fit.pillPx);
    // A long subject keeps the tile's cap; a short one hands its spare width to the name.
    expect(pillRoom(fit, 1, false, 2000)).toBe(fit.pillPx);
    expect(pillRoom(fit, 1, false, 100)).toBe(fit.descPx - 104 - 28);
    expect(pillRoom(fit, 2, true, 100)).toBe(Math.floor((fit.descPx - 104 - 37 - 56) / 2));
    expect(pillRoom(fit, 1, false, null)).toBe(fit.pillPx);
    expect(pillRoom(ALL_COLUMNS, 1, false, 100)).toBe(Infinity);
    // A subject shorter than its CSS floor (8ch) is still laid out that wide, so 'wip' leaves only what 8ch leaves.
    expect(pillRoom(fit, 1, false, 20, 1, 66)).toBe(fit.descPx - 70 - 28);
    expect(pillRoom(fit, 1, false, 20)).toBe(fit.descPx - 68 - 28);
  });

  it("fits a preset height to the rows a tile has", () => {
    expect(fitBody(bodyPx(12), 7, 26)).toBe(bodyPx(7));
    expect(fitBody(bodyPx(12), 40, 26)).toBe(bodyPx(12));
    expect(fitBody(bodyPx(12), 0, 26)).toBe(bodyPx(4));
    expect(fitBody(bodyPx(4), 2, 26)).toBe(bodyPx(4));
    expect(fitBody(bodyPx(12), 6, 22)).toBe(6 * 22 + 8);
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
    expect(rowColumns(760, 42)).toMatchObject({ date: true, author: true, sha: true, pills: 2 });
  });

  it("drops the hash, then the date, then the author so the subject keeps its minimum", () => {
    // A 2-column tile on a 1440px window: the hash goes first.
    expect(rowColumns(540, 42)).toMatchObject({ date: true, author: true, sha: false });
    expect(rowColumns(470, 42)).toMatchObject({ date: false, author: true, sha: false });
    // A 2-column tile on a 1150px window keeps only the subject and one ref name.
    expect(rowColumns(433, 42)).toMatchObject({ date: false, author: false, sha: false, pills: 1 });
    // The narrowest dragged tile keeps only the subject and folds extra pills into +N.
    expect(rowColumns(232, 28)).toMatchObject({ date: false, author: false, sha: false, pills: 1 });
  });

  it("keeps every column while the subject has its 180px and one ref name beside date 64, author 96 and hash 62", () => {
    expect([DATE_COL, AUTHOR_COL, SHA_COL, SUBJECT_MIN]).toEqual([64, 96, 62, 180]);
    // Row padding 6, the graph, a gap, the subject, a pill at its floor (88 + icon 21 + gap 7), then the three columns.
    const all = 6 + 42 + 8 + 180 + (88 + 21 + 7) + (64 + 8) + (96 + 8) + (62 + 8);
    expect(rowColumns(all, 42).sha).toBe(true);
    expect(rowColumns(all - 1, 42)).toMatchObject({ date: true, author: true, sha: false });
  });

  it("leaves the subject its minimum beside the widest ref name it allows", () => {
    for (const w of [540, 600, 700]) {
      const f = rowColumns(w, 42);
      const desc = w - 6 - 42 - 8 - (f.date ? 72 : 0) - (f.author ? 104 : 0) - (f.sha ? 70 : 0);
      expect(desc - (f.pillPx + 21 + 7)).toBeGreaterThanOrEqual(SUBJECT_MIN);
    }
  });

  it("drops columns earlier at a larger font size", () => {
    expect(rowColumns(640, 42).sha).toBe(true);
    expect(rowColumns(640, 42, 18 / 14)).toMatchObject({ date: false, author: true, sha: false });
  });

  it("gives the subject the width a narrower graph column frees", () => {
    // A 1-lane repo's column (17 * 2 + 4 + 4 = 42) instead of its old lanes + 1 (17 * 6 = 102) keeps the date column.
    expect(rowColumns(560, 102).date).toBe(false);
    expect(rowColumns(560, 42).date).toBe(true);
  });

  it("caps a ref name at about 40% of the description column, in steps", () => {
    const wide = rowColumns(1160, 42);
    const narrow = rowColumns(800, 42);
    expect(wide.pillPx).toBeGreaterThan(narrow.pillPx);
    // 1160 - 6 - 42 - 8 - (64 + 96 + 62 + 24) = 858px of description; 40% of it, less the icon cell and borders.
    expect(wide.pillPx).toBe(320);
    expect(wide.pillPx % 8).toBe(0);
    // Two names on a row share what the subject leaves.
    expect(wide.pairPx).toBe(288);
    // A narrow tile still keeps about 11 letters (origin/main) of a name, unless the subject's 8ch would not fit beside
    // it: then the name gets what is left, so the tile cuts it rather than CSS.
    expect(rowColumns(232, 28).pillPx).toBe(88);
    expect(rowColumns(232, 28, 18 / 14).pillPx).toBe(190 - 82 - 36);
    expect(rowColumns(283, 110).pillPx).toBe(283 - 6 - 110 - 8 - 64 - 28);
    expect(sameColumns(wide, { ...wide, pillPx: wide.pillPx + 8 })).toBe(false);
    expect(sameColumns(wide, { ...wide, pairPx: wide.pairPx + 8 })).toBe(false);
  });

  it("keeps the ref name cap while the graph column follows the scroll", () => {
    // The cap is figured against the whole log's column, so the column narrowing or widening on screen does not move it.
    expect(rowColumns(1160, 42, 1, 128).pillPx).toBe(rowColumns(1160, 128, 1, 128).pillPx);
    expect(rowColumns(1160, 42, 1, 128).pillPx).toBeLessThan(rowColumns(1160, 42).pillPx);
  });
});

describe("graphColumn", () => {
  it("opens at the width the rows on screen need", () => {
    expect(graphColumn(0, 43, 128)).toBe(43);
  });

  it("keeps its width while the rows on screen need no more", () => {
    expect(graphColumn(94, 43, 128)).toBe(94);
    expect(graphColumn(94, 94, 128)).toBe(94);
  });

  it("widens at once, to what a screen above and below needs, when a wider lane comes on screen", () => {
    expect(graphColumn(43, 60, 128)).toBe(128);
    expect(graphColumn(43, 60, 60)).toBe(60);
  });
});

describe("graphWidth", () => {
  it("ends the column a few px past the rightmost dot drawn", () => {
    // Lane x = laneW * (lane + 1); dot radius 4.5 at a 26px row.
    expect(graphWidth(0, 17, 4.5)).toEqual({ width: 26, capped: false });
    expect(graphWidth(3, 17, 4.5)).toEqual({ width: 77, capped: false });
    for (const lane of [0, 1, 2, 5]) {
      const { width } = graphWidth(lane, 17, 4.5);
      expect(width - (17 * (lane + 1) + 4.5)).toBeLessThanOrEqual(14);
    }
  });

  it("stops at GRAPH_MAX_LANES lanes and says the rest is cut off", () => {
    expect(graphWidth(6, 17, 4.5)).toEqual({ width: 128, capped: false });
    expect(graphWidth(7, 17, 4.5)).toEqual({ width: 17 * GRAPH_MAX_LANES, capped: true });
    expect(graphWidth(30, 17, 4.5)).toEqual({ width: 17 * GRAPH_MAX_LANES, capped: true });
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

describe("toolsShown", () => {
  it("keeps every tool beside the name while the title keeps its room", () => {
    // 9 tools: 252px, the grip 22px and the title 200px.
    expect(toolsShown(474, 9)).toBe(9);
    expect(toolsShown(0, 9)).toBe(9);
    expect(toolsShown(452, 9, 1, false)).toBe(9);
  });

  it("moves the rest behind a 더보기 button that takes one tool's room", () => {
    // 346 - 22 - 200 = 124: four slots, one of them the 더보기 button.
    expect(toolsShown(346, 9)).toBe(3);
    expect(toolsShown(473, 9)).toBe(7);
    // A larger font keeps more room for the title.
    expect(toolsShown(400, 9, 18 / 14, false)).toBe(4);
  });

  it("always keeps the first tool, however narrow the tile", () => {
    expect(toolsShown(120, 9, 18 / 14)).toBe(1);
  });
});
