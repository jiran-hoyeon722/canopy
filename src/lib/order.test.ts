import { describe, expect, it } from "vitest";
import type { RepoInfo } from "./git";
import { applyOrder, normalizeTimes, openingOrder, rememberTimes, sortPaths } from "./order";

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

describe("openingOrder", () => {
  const repos = [repo("a"), repo("b"), repo("c")];
  const logs: Record<string, number> = { "/w/a": 5 };

  it("sorts by a loaded log, else by the time the last session remembered", () => {
    expect(openingOrder(repos, "recent", (p) => logs[p], { "/w/b": 9, "/w/c": 1 })).toEqual(["/w/b", "/w/a", "/w/c"]);
    // The log wins over a remembered time that has gone stale.
    expect(openingOrder(repos, "recent", (p) => logs[p], { "/w/a": 99, "/w/b": 9, "/w/c": 1 })).toEqual(["/w/b", "/w/a", "/w/c"]);
  });

  it("waits while a repo has no time at all, unless the wait ran out", () => {
    expect(openingOrder(repos, "recent", (p) => logs[p], { "/w/b": 9 })).toBeNull();
    expect(openingOrder(repos, "recent", (p) => logs[p], { "/w/b": 9 }, true)).toEqual(["/w/b", "/w/a", "/w/c"]);
  });

  it("never waits to sort by name", () => {
    expect(openingOrder([repo("b"), repo("a")], "name", () => undefined, {})).toEqual(["/w/a", "/w/b"]);
  });
});

describe("rememberTimes", () => {
  it("keeps the newest commit of each repo on the board and drops repos that left", () => {
    const out = rememberTimes([repo("a"), repo("b"), repo("c")], (p) => ({ "/w/a": 7 } as Record<string, number>)[p], { "/w/b": 3, "/w/gone": 1 });
    expect(out).toEqual({ "/w/a": 7, "/w/b": 3 });
  });

  it("reads back only finite numbers", () => {
    expect(normalizeTimes({ "/w/a": 1, "/w/b": "x", "/w/c": null })).toEqual({ "/w/a": 1 });
    expect(normalizeTimes([1, 2])).toEqual({});
    expect(normalizeTimes(null)).toEqual({});
  });
});
