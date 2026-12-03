import { describe, expect, it } from "vitest";
import { childRow, clampRow, parentRow } from "./nav";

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
