import { describe, expect, it } from "vitest";
import { dropSide, mergeOrder, moveBy, moveTo, nextSize, normalizePaths, normalizeSizes, sameOrder, tileSpan } from "./layout";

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
