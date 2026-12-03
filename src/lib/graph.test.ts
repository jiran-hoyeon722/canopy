import { describe, expect, it } from "vitest";
import { ancestorEdges, faintRows, findTrunk, hashColor, LANE_COLORS, layoutGraph, layoutRepo, nameCommits, reachable, straightRuns } from "./graph";

const c = (sha: string, ...parents: string[]) => ({ sha, parents });

describe("layoutGraph", () => {
  it("keeps a linear history on lane 0", () => {
    const g = layoutGraph([c("c", "b"), c("b", "a"), c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(g.laneCount).toBe(1);
    expect(g.edges).toEqual([
      expect.objectContaining({ fromRow: 0, toRow: 1, fromLane: 0, toLane: 0 }),
      expect.objectContaining({ fromRow: 1, toRow: 2, fromLane: 0, toLane: 0 }),
    ]);
  });

  it("opens a second lane for a merged branch and closes it at the fork point", () => {
    // m merges f into b; f and b both come from a
    const g = layoutGraph([c("m", "b", "f"), c("f", "a"), c("b", "a"), c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 0, 0]);
    expect(g.rows[0].isMerge).toBe(true);
    expect(g.laneCount).toBe(2);
    const intoA = g.edges.filter((e) => e.toRow === 3);
    expect(intoA.every((e) => e.toLane === 0)).toBe(true);
    expect(intoA.map((e) => e.fromLane).sort()).toEqual([0, 1]);
  });

  it("gives an unrelated branch tip its own lane", () => {
    const g = layoutGraph([c("x", "a"), c("y", "a"), c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 0]);
    expect(g.rows[0].color).not.toBe(g.rows[1].color);
  });

  it("leaves edges that point past the loaded window", () => {
    const g = layoutGraph([c("b", "a")]);
    expect(g.edges).toEqual([expect.objectContaining({ fromRow: 0, toRow: 1, toLane: 0 })]);
  });
});

describe("layoutGraph edge styling", () => {
  it("keeps a moved line's original color when its freed lane is reused in the same row", () => {
    const g = layoutGraph([c("yc", "y"), c("k", "B"), c("w", "p"), c("y", "p", "q"), c("q", "r"), c("p", "r"), c("B", "r"), c("r")]);
    const moved = g.edges.find((e) => e.fromRow === 3 && e.fromLane === 2 && e.toLane === 0)!;
    const wLine = g.edges.find((e) => e.fromRow === 2 && e.toLane === 2)!;
    expect(moved.color).toBe(wLine.color);
  });

  it("dashes the whole line from a virtual row down to its parent", () => {
    const g = layoutGraph([{ sha: "WT", parents: ["h"], virtual: true }, c("x", "h"), c("h")]);
    expect(g.edges.filter((e) => e.dashed).map((e) => [e.fromRow, e.toRow])).toEqual([[0, 1], [1, 2]]);
    expect(g.edges.find((e) => e.fromRow === 1 && e.fromLane === 1)?.dashed).toBe(false);
  });
});

const ref = (name: string, kind: "local" | "remote" | "tag" = "local", isHead = false) => ({ name, kind, isHead });

describe("lane pinning", () => {
  it("keeps main's first-parent chain on lane 0 even when a feature branch is newer", () => {
    const items = [
      { ...c("f2", "f1"), refs: [ref("feat", "local", true)] },
      c("f1", "m1"),
      { ...c("m2", "m1"), refs: [ref("main")] },
      c("m1"),
    ];
    const g = layoutRepo(items);
    expect(g.rows.map((r) => r.lane)).toEqual([1, 1, 0, 0]);
    expect(g.edges.filter((e) => e.toRow === 3).every((e) => e.toLane === 0)).toBe(true);
  });

  it("pulls a trunk commit awaited on another lane back to lane 0", () => {
    // f merges main's m1 in as its first parent before main's own tip appears
    const items = [c("f", "m1"), { ...c("m2", "m1"), refs: [ref("main")] }, c("m1")];
    const g = layoutRepo(items);
    expect(g.rows.map((r) => r.lane)).toEqual([1, 0, 0]);
    const intoM1 = g.edges.filter((e) => e.toRow === 2);
    expect(intoM1.map((e) => e.toLane)).toEqual([0, 0]);
  });

  it("uses origin/main when there is no local main, and the HEAD branch when there is neither", () => {
    expect(findTrunk([{ ...c("a"), refs: [ref("origin/main", "remote")] }])).toEqual({ name: "origin/main", tip: "a" });
    expect(findTrunk([{ ...c("b", "a"), refs: [ref("dev", "local", true)] }, c("a")])).toEqual({ name: "dev", tip: "b" });
    expect(findTrunk([c("a")])).toBeNull();
  });

  it("puts the uncommitted-changes row on lane 0 when HEAD is the trunk", () => {
    const g = layoutRepo([{ sha: "WT", parents: ["b"], virtual: true }, { ...c("b", "a"), refs: [ref("main", "local", true)] }, c("a")]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
  });
});

describe("lane colors", () => {
  it("colors a lane by its branch name, so the color survives new commits", () => {
    const before = layoutRepo([{ ...c("b", "a"), refs: [ref("feat")] }, { ...c("x", "a"), refs: [ref("main")] }, c("a")]);
    const after = layoutRepo([{ ...c("n", "x"), refs: [ref("main")] }, { ...c("b", "a"), refs: [ref("feat")] }, c("x", "a"), c("a")]);
    const featBefore = before.rows[0].color;
    const featAfter = after.rows[1].color;
    expect(featAfter).toBe(featBefore);
    expect(after.rows[0].color).toBe(before.rows[1].color);
    expect(after.rows[1].name).toBe("feat");
  });

  it("keeps an existing branch's color when a new branch with a clashing hash appears", () => {
    const feat = hashColor("feat");
    const rival = Array.from({ length: 500 }, (_, i) => `b${i}`).find((n) => hashColor(n) === feat)!;
    const before = layoutRepo([{ ...c("b", "a"), refs: [ref("feat")] }, { ...c("x", "a"), refs: [ref("main")] }, c("a")]);
    const items = [{ ...c("n", "a"), refs: [ref(rival)] }, { ...c("b", "a"), refs: [ref("feat")] }, { ...c("x", "a"), refs: [ref("main")] }, c("a")];
    const featOf = (g: ReturnType<typeof layoutRepo>) => g.rows[1].color;
    expect(featOf(layoutRepo(items))).not.toBe(before.rows[0].color);
    const after = layoutRepo(items, before.colors);
    expect(featOf(after)).toBe(before.rows[0].color);
    expect(after.rows[2].color).toBe(before.rows[1].color);
    expect(after.rows[0].color).not.toBe(featOf(after));
  });

  it("names commits along each branch's first-parent chain, trunk first", () => {
    const names = nameCommits([{ ...c("f", "m"), refs: [ref("feat")] }, { ...c("m", "r"), refs: [ref("main")] }, c("r")], "main");
    expect(Object.fromEntries(names)).toEqual({ m: "main", r: "main", f: "feat" });
  });

  it("never gives two lanes on screen at once the same color", () => {
    const g = layoutGraph([c("x", "a"), c("y", "a"), c("z", "a"), c("a")]);
    expect(new Set(g.rows.slice(0, 3).map((r) => r.color)).size).toBe(3);
  });

  it("reads at 4.5:1 or better on the tile background", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const bg = lum("#171A20");
    for (const col of LANE_COLORS) expect((lum(col) + 0.05) / (bg + 0.05)).toBeGreaterThanOrEqual(4.5);
    expect(LANE_COLORS).toHaveLength(12);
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
    ({ fromRow, fromLane, toRow: fromRow + 1, toLane, color, dashed: false, target: "x", parent: false });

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
