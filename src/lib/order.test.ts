import { describe, expect, it } from "vitest";
import type { RepoInfo } from "./git";
import { applyOrder, sortPaths } from "./order";

const repo = (name: string): RepoInfo => ({ path: `/w/${name}`, name, kind: "repo", linkedTo: null });

describe("sortPaths", () => {
  const repos = [repo("b"), repo("A"), repo("c")];
  const time: Record<string, number> = { "/w/b": 5, "/w/A": 1, "/w/c": 9 };

  it("orders by latest commit, or by name", () => {
    expect(sortPaths(repos, (p) => time[p], "recent")).toEqual(["/w/c", "/w/b", "/w/A"]);
    expect(sortPaths(repos, (p) => time[p], "name")).toEqual(["/w/A", "/w/b", "/w/c"]);
  });
});

describe("applyOrder", () => {
  it("keeps the snapshot, drops removed repos and appends new ones", () => {
    const out = applyOrder(["/w/c", "/w/gone", "/w/a"], [repo("a"), repo("new"), repo("c")]);
    expect(out.map((r) => r.name)).toEqual(["c", "a", "new"]);
  });

  it("falls back to scan order before any snapshot", () => {
    expect(applyOrder([], [repo("x"), repo("y")]).map((r) => r.name)).toEqual(["x", "y"]);
  });
});
