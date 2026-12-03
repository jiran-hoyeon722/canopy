import { describe, expect, it } from "vitest";
import { layoutGraph } from "./graph";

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
