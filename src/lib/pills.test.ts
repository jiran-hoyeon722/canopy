import { describe, expect, it } from "vitest";
import { pillMoved, splitPills, toPills } from "./pills";
import type { GitRef } from "./git";

const r = (name: string, kind: GitRef["kind"] = "local", isHead = false): GitRef => ({ name, kind, isHead });

describe("toPills", () => {
  it("folds a remote branch at the same commit into its local pill", () => {
    const pills = toPills([r("main", "local", true), r("origin/main", "remote")], true);
    expect(pills).toEqual([{ key: "main", label: "main", remote: "origin/main", kind: "branch", isHead: true }]);
  });

  it("keeps remote-only branches unless remotes are hidden", () => {
    expect(toPills([r("origin/dev", "remote")], true).map((p) => p.label)).toEqual(["origin/dev"]);
    expect(toPills([r("origin/dev", "remote")], false)).toEqual([]);
  });

  it("puts the HEAD branch first, then branches, remotes and tags", () => {
    const pills = toPills([r("v1", "tag"), r("origin/x", "remote"), r("feat"), r("main", "local", true)], true);
    expect(pills.map((p) => p.label)).toEqual(["main", "feat", "origin/x", "v1"]);
  });

  it("marks a detached HEAD with its own pill ahead of the branches", () => {
    const pills = toPills([r("main"), r("origin/main", "remote")], true, true);
    expect(pills.map((p) => [p.label, p.isHead])).toEqual([["HEAD", true], ["main", false]]);
    expect(toPills([], true, true).map((p) => p.label)).toEqual(["HEAD"]);
  });
});

describe("splitPills", () => {
  const many = toPills([r("a"), r("b"), r("c"), r("d")], true);

  it("shows two pills and folds the rest", () => {
    const { shown, hidden } = splitPills(many);
    expect(shown.map((p) => p.label)).toEqual(["a", "b"]);
    expect(hidden.map((p) => p.label)).toEqual(["c", "d"]);
  });

  it("never shows more than two, even when only one would be folded", () => {
    const { shown, hidden } = splitPills(many.slice(0, 3));
    expect(shown.map((p) => p.label)).toEqual(["a", "b"]);
    expect(hidden.map((p) => p.label)).toEqual(["c"]);
    expect(splitPills(many.slice(0, 2)).hidden).toEqual([]);
  });
});

describe("pillMoved", () => {
  it("flashes a folded pill when either the local or the remote ref moved", () => {
    const [p] = toPills([r("main"), r("origin/main", "remote")], true);
    expect(pillMoved(p, new Set(["origin/main"]))).toBe(true);
    expect(pillMoved(p, new Set(["main"]))).toBe(true);
    expect(pillMoved(p, new Set(["dev"]))).toBe(false);
  });
});
