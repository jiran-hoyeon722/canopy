import { describe, expect, it } from "vitest";
import { childRow, clampRow, nextChanged, parentRow } from "./nav";

const c = (sha: string, ...parents: string[]) => ({ sha, parents });

describe("branch navigation", () => {
  // m merges f into b
  const items = [c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")];

  it("goes to the first parent", () => {
    expect(parentRow(items, 0)).toBe(2);
    expect(parentRow(items, 3)).toBe(-1);
  });

  it("goes to the child on the same line, or a merge child if none", () => {
    expect(childRow(items, 2)).toBe(0);
    expect(childRow(items, 1)).toBe(0);
    expect(childRow(items, 3)).toBe(2);
    expect(childRow(items, 0)).toBe(-1);
  });

  it("clamps row moves", () => {
    expect(clampRow(-1, 4)).toBe(0);
    expect(clampRow(9, 4)).toBe(3);
  });
});

describe("stepping through changed tiles", () => {
  it("starts at the first and wraps around", () => {
    const list = ["a", "b"];
    const one = nextChanged(list, null);
    expect(one).toEqual({ path: "a", index: 0 });
    const two = nextChanged(list, one);
    expect(two).toEqual({ path: "b", index: 1 });
    expect(nextChanged(list, two)).toEqual({ path: "a", index: 0 });
  });

  it("does not skip the next tile when the visited one settles and leaves the list", () => {
    const first = nextChanged(["a", "b", "c", "d"], null)!;
    expect(nextChanged(["b", "c", "d"], first)?.path).toBe("b");
    const second = nextChanged(["b", "c", "d"], { path: "c", index: 1 })!;
    expect(second.path).toBe("d");
    expect(nextChanged(["b", "d"], { path: "c", index: 1 })?.path).toBe("d");
  });

  it("wraps when the last visited tile was at the end and left", () => {
    expect(nextChanged(["a", "b"], { path: "c", index: 2 })?.path).toBe("a");
    expect(nextChanged([], { path: "a", index: 0 })).toBeNull();
  });
});
