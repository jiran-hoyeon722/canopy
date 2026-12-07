import { describe, expect, it } from "vitest";
import { ancestorEdges, faintRows, findTrunk, LANE_COLORS, layoutGraph, layoutRepo, maxLaneIn, nameCommits, reachable, straightRuns } from "./graph";

const c = (sha: string, ...parents: string[]) => ({ sha, parents });

describe("layoutGraph", () => {
  it("records the rightmost lane each row draws in, counting lines that pass by or bend through it", () => {
    // m merges f into b; f and b both come from a; z is below a on lane 0 alone.
    const g = layoutGraph([c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a", "z"), c("z", "y"), c("y")]);
    // b sits on lane 0, but f's line passes it on lane 1; a is reached by f's line bending in from lane 1.
    expect(g.rowLanes).toEqual([1, 1, 1, 1, 0, 0]);
    expect(maxLaneIn(g.rowLanes, 4, 5)).toBe(0);
    expect(maxLaneIn(g.rowLanes, 3, 99)).toBe(1);
    expect(maxLaneIn(g.rowLanes, -5, -1)).toBe(0);
    expect(maxLaneIn([], 0, 10)).toBe(0);
  });

  it("keeps a linear history on lane 0", () => {
    const g = layoutGraph([c("c", "b"), c("b", "a"), c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(g.laneCount).toBe(1);
    expect(g.edges).toEqual([
      expect.objectContaining({ fromRow: 0, toRow: 1, fromLane: 0, toLane: 0 }),
      expect.objectContaining({ fromRow: 1, toRow: 2, fromLane: 0, toLane: 0 }),
    ]);
  });

  it("opens a second lane for a merged branch and bends it back in just above the fork point", () => {
    // m merges f into b; f and b both come from a
    const g = layoutGraph([c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 0, 0]);
    expect(g.rows.map((r) => r.color)).toEqual([0, 1, 0, 0]);
    expect(g.rows[0].isMerge).toBe(true);
    expect(g.laneCount).toBe(2);
    const toF = g.edges.find((e) => e.fromRow === 0 && e.target === "f")!;
    expect(toF).toMatchObject({ fromLane: 0, toLane: 1, color: 1 });
    const intoA = g.edges.filter((e) => e.toRow === 3);
    expect(intoA.every((e) => e.toLane === 0)).toBe(true);
    expect(intoA.find((e) => e.fromLane === 1)).toMatchObject({ fromRow: 2, color: 1 });
  });

  it("gives an unrelated branch tip its own lane and the next color", () => {
    const g = layoutGraph([c("x", "a"), c("y", "a"), c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 0]);
    expect(g.rows[1].color).toBe(1);
    const yIntoA = g.edges.find((e) => e.fromRow === 1 && e.target === "a" && e.parent)!;
    expect(yIntoA).toMatchObject({ fromLane: 1, toLane: 0 });
  });

  it("never merges a first parent early into a lane already waiting for it", () => {
    const g = layoutGraph([c("f", "d"), c("m", "d", "x"), c("x", "d"), c("d")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 2, 0]);
    const bends = g.edges.filter((e) => e.fromRow === 1 && e.fromLane !== e.toLane);
    expect(bends).toEqual([expect.objectContaining({ fromLane: 1, toLane: 2, target: "x" })]);
    expect(g.edges.find((e) => e.fromRow === 1 && e.target === "d" && e.parent)).toMatchObject({ fromLane: 1, toLane: 1 });
    const intoD = g.edges.filter((e) => e.fromRow === 2 && e.fromLane !== e.toLane);
    expect(intoD.map((e) => [e.fromLane, e.toLane]).sort()).toEqual([[1, 0], [2, 0]]);
  });

  it("keeps every lane that passes a row where it is", () => {
    const g = layoutGraph([c("f", "d"), c("m", "d", "x"), c("x", "d"), c("d")]);
    expect(g.edges.filter((e) => !e.parent && e.toRow !== 3).every((e) => e.fromLane === e.toLane)).toBe(true);
  });

  it("leaves edges that point past the loaded window", () => {
    const g = layoutGraph([c("b", "a")]);
    expect(g.edges).toEqual([expect.objectContaining({ fromRow: 0, toRow: 1, toLane: 0 })]);
  });
});

describe("layoutGraph edge styling", () => {
  it("colors a merge curve by its new lane and a joining curve by the branch that ends", () => {
    const g = layoutGraph([c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")]);
    expect(g.edges.find((e) => e.fromRow === 0 && e.parent && e.target === "b")!.color).toBe(0);
    expect(g.edges.find((e) => e.fromRow === 2 && e.fromLane === 1)!.color).toBe(1);
  });

  it("draws the uncommitted row on lane 0 and its line grey down to HEAD", () => {
    const g = layoutGraph([{ sha: "WT", parents: ["h"], virtual: true }, c("x", "a"), c("h", "a"), c("a")]);
    expect(g.rows.map((r) => [r.lane, r.color])).toEqual([[0, 0], [1, 1], [0, 0], [0, 0]]);
    expect(g.edges.filter((e) => e.virtual).map((e) => [e.fromRow, e.toRow, e.fromLane])).toEqual([[0, 1, 0], [1, 2, 0]]);
    expect(g.edges.filter((e) => e.fromRow >= 2).every((e) => !e.virtual)).toBe(true);
    expect(g.edges.find((e) => e.fromRow === 1 && e.fromLane === 1)?.virtual).toBe(false);
  });
});

const ref = (name: string, kind: "local" | "remote" | "tag" = "local", isHead = false) => ({ name, kind, isHead });

describe("trunk", () => {
  it("uses origin/main when there is no local main, and the HEAD branch when there is neither", () => {
    expect(findTrunk([{ ...c("a"), refs: [ref("origin/main", "remote")] }])).toEqual({ name: "origin/main", tip: "a" });
    expect(findTrunk([{ ...c("b", "a"), refs: [ref("dev", "local", true)] }, c("a")])).toEqual({ name: "dev", tip: "b" });
    expect(findTrunk([c("a")])).toBeNull();
  });

  it("lays a newer feature branch out on lane 0 like Git Graph, main after it", () => {
    const items = [
      { ...c("f2", "f1"), refs: [ref("feat", "local", true)] },
      c("f1", "m1"),
      { ...c("m2", "m1"), refs: [ref("main")] },
      c("m1"),
    ];
    const g = layoutRepo(items);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 1, 0]);
  });

  it("puts the uncommitted-changes row on lane 0 with HEAD's color", () => {
    const g = layoutRepo([{ sha: "WT", parents: ["b"], virtual: true }, { ...c("b", "a"), refs: [ref("main", "local", true)] }, c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(g.colors.get("main")).toBe(0);
  });
});

describe("lane colors", () => {
  it("hands out colors in the order lines open, wrapping after twelve", () => {
    const tips = Array.from({ length: 14 }, (_, i) => c(`t${i}`, "a"));
    const g = layoutGraph([...tips, c("a")]);
    expect(g.rows.slice(0, 14).map((r) => r.color)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1]);
  });

  it("keeps a line's color down its first parents, even where the branch name changes", () => {
    const names = new Map([["m", "feat"], ["d1", "develop"], ["d0", "develop"]]);
    const g = layoutGraph([c("m", "d1", "o"), c("o", "d0"), c("d1", "d0"), c("d0")], { names });
    expect(g.rows[2].color).toBe(g.rows[0].color);
    expect(g.edges.find((e) => e.fromRow === 0 && e.target === "d1")!.name).toBe("develop");
  });

  it("keeps colors across a refresh and steps a new branch around them", () => {
    const before = layoutRepo([{ ...c("b", "a"), refs: [ref("feat")] }, { ...c("x", "a"), refs: [ref("main")] }, c("a")]);
    expect(Object.fromEntries(before.colors)).toEqual({ feat: 0, main: 1 });
    const after = layoutRepo(
      [{ ...c("n", "a"), refs: [ref("newbie")] }, { ...c("b", "a"), refs: [ref("feat")] }, { ...c("x", "a"), refs: [ref("main")] }, c("a")],
      before.colors,
    );
    expect(after.rows[1].color).toBe(before.colors.get("feat"));
    expect(after.rows[2].color).toBe(before.colors.get("main"));
    expect([after.rows[1].color, after.rows[2].color]).not.toContain(after.rows[0].color);
  });

  it("names commits along each branch's first-parent chain, trunk first", () => {
    const names = nameCommits([{ ...c("f", "m"), refs: [ref("feat")] }, { ...c("m", "r"), refs: [ref("main")] }, c("r")], "main");
    expect(Object.fromEntries(names)).toEqual({ m: "main", r: "main", f: "feat" });
  });

  it("never gives two lanes on screen at once the same color", () => {
    const g = layoutGraph([c("x", "a"), c("y", "a"), c("z", "a"), c("a")]);
    expect(new Set(g.rows.slice(0, 3).map((r) => r.color)).size).toBe(3);
  });

  it("uses Git Graph's twelve documented colors", () => {
    expect(LANE_COLORS).toHaveLength(12);
    expect(LANE_COLORS.slice(0, 4)).toEqual(["#0085D9", "#D9008F", "#00D90A", "#D98500"]);
  });
});

describe("ancestry", () => {
  it("finds what a commit can reach inside the window", () => {
    const items = [c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")];
    expect([...reachable(items, "f")].sort()).toEqual(["a", "f"]);
    expect(reachable(items, "zz").size).toBe(0);
    expect(reachable(items, null).size).toBe(0);
  });

  it("marks the selected commit's own history, not a lane it only shares further down", () => {
    // x sits on a side lane waiting for a; b is selected and joins that wait only at its own row.
    const items = [c("x", "a"), c("b", "a"), c("a")];
    const g = layoutGraph(items);
    const hot = ancestorEdges(items, g.edges, "b");
    const hotEdges = [...hot].map((k) => g.edges[k]);
    expect(hotEdges.every((e) => e.target === "a")).toBe(true);
    expect(hotEdges.some((e) => e.fromRow === 1 && e.parent)).toBe(true);
    // x's parent edge at row 0 is not part of b's history.
    expect(hotEdges.some((e) => e.fromRow === 0)).toBe(false);
  });

  it("follows both parents of a merge and the lanes between them", () => {
    const items = [c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")];
    const g = layoutGraph(items);
    const hot = ancestorEdges(items, g.edges, "m");
    expect(hot.size).toBe(g.edges.length);
    const fromF = ancestorEdges(items, g.edges, "f");
    const rows = [...fromF].map((k) => g.edges[k].fromRow);
    expect(rows).not.toContain(0);
    expect(rows).toContain(1);
  });

  describe("faintRows", () => {
    const items = [{ sha: "W", parents: ["m"], virtual: true }, c("o", "a"), c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")];
    const both = { merges: true, nonAncestors: true };
    const sorted = (s: Set<string>) => [...s].sort();

    it("mutes nothing by default, like Git Graph", () => {
      expect(faintRows(items, "b", { merges: false, nonAncestors: false }).size).toBe(0);
      expect(faintRows(items, "m", { merges: false, nonAncestors: false }).size).toBe(0);
    });

    it("mutes merges only when asked, wherever HEAD is", () => {
      expect(sorted(faintRows(items, "b", { merges: true, nonAncestors: false }))).toEqual(["m"]);
      expect(sorted(faintRows(items, null, { merges: true, nonAncestors: false }))).toEqual(["m"]);
    });

    it("mutes commits HEAD cannot reach only when asked", () => {
      expect(sorted(faintRows(items, "b", { merges: false, nonAncestors: true }))).toEqual(["f", "m", "o"]);
      expect(sorted(faintRows(items, "m", { merges: false, nonAncestors: true }))).toEqual(["o"]);
      expect(faintRows(items, null, { merges: false, nonAncestors: true }).size).toBe(0);
      expect(faintRows(items, "not-loaded", { merges: false, nonAncestors: true }).size).toBe(0);
    });

    it("never mutes HEAD or the uncommitted row", () => {
      expect(sorted(faintRows(items, "b", both))).toEqual(["f", "m", "o"]);
      expect(sorted(faintRows(items, "m", both))).toEqual(["o"]);
      expect(faintRows(items, "m", both).has("W")).toBe(false);
    });
  });
});

describe("straightRuns", () => {
  const edge = (fromRow: number, fromLane: number, toLane = fromLane, color = 0) =>
    ({ fromRow, fromLane, toRow: fromRow + 1, toLane, color, virtual: false, target: "x", parent: false });

  it("joins a lane passing many rows into one run and keeps curves apart", () => {
    const edges = [edge(0, 0), edge(0, 1), edge(1, 0), edge(1, 1, 0), edge(2, 0), edge(3, 0)];
    const runs = straightRuns(edges, (e) => e, (e) => String(e.color));
    expect(runs.map((r) => [r.first.fromRow, r.first.fromLane, r.toRow])).toEqual([[0, 0, 4], [0, 1, 1], [1, 1, 2]]);
  });

  it("starts a new run where the style changes or a row is skipped", () => {
    const edges = [edge(0, 0), edge(1, 0, 0, 3), edge(2, 0, 0, 3), edge(4, 0, 0, 3)];
    const runs = straightRuns(edges, (e) => e, (e) => String(e.color));
    expect(runs.map((r) => [r.first.fromRow, r.toRow])).toEqual([[0, 1], [1, 3], [4, 5]]);
  });

  it("never joins an edge whose style is null", () => {
    const runs = straightRuns([edge(0, 0), edge(1, 0)], (e) => e, () => null);
    expect(runs).toHaveLength(2);
  });

  it("draws a real layout with far fewer runs than edges", () => {
    const items = Array.from({ length: 50 }, (_, i) => c(`s${i}`, ...(i < 49 ? [`s${i + 1}`] : [])));
    const g = layoutGraph(items);
    expect(g.edges).toHaveLength(49);
    expect(straightRuns(g.edges, (e) => e, (e) => String(e.color))).toHaveLength(1);
  });
});
