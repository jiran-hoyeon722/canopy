import { describe, expect, it } from "vitest";
import { EMPTY_TREE, rangeDiff } from "./range";
import { WORKTREE } from "./git";

const c = (sha: string, ...parents: string[]) => ({ sha, parents });

describe("rangeDiff", () => {
  const items = [c("d", "c"), c("c", "b"), c("b", "a"), c("a")];

  it("orders the ends by row and bases the diff on the older end's parent", () => {
    expect(rangeDiff(items, "b", "d")).toMatchObject({ from: "b", to: "d", base: "a" });
    expect(rangeDiff(items, "d", "b")).toMatchObject({ from: "b", to: "d", base: "a" });
    expect([...rangeDiff(items, "d", "b")!.shas].sort()).toEqual(["b", "c", "d"]);
  });

  it("uses the empty tree when the range starts at a root commit", () => {
    expect(rangeDiff(items, "a", "c")).toMatchObject({ from: "a", to: "c", base: EMPTY_TREE });
  });

  it("counts only commits the diff actually covers", () => {
    // f branches off a; m merges it. Range f..m covers m and f, plus b which f's base cannot reach.
    const merged = [c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")];
    expect([...rangeDiff(merged, "f", "m")!.shas].sort()).toEqual(["b", "f", "m"]);
  });

  it("refuses two commits on different branches, which no linear range joins", () => {
    // f is on a side branch, b on main: f is not an ancestor of b.
    const split = [c("b", "a"), c("f", "a"), c("a")];
    expect(rangeDiff(split, "b", "f")).toBeNull();
    expect(rangeDiff(split, "a", "b")).toMatchObject({ from: "a", to: "b" });
  });

  it("can end at the working tree but not start there", () => {
    const wt = [{ sha: WORKTREE, parents: ["d"], virtual: true }, ...items];
    const r = rangeDiff(wt, "c", WORKTREE)!;
    expect(r).toMatchObject({ from: "c", to: WORKTREE, base: "b" });
    expect([...r.shas].sort()).toEqual(["c", "d"]);
  });

  it("rejects a range of one commit or unknown commits", () => {
    expect(rangeDiff(items, "b", "b")).toBeNull();
    expect(rangeDiff(items, "b", "zz")).toBeNull();
  });
});
