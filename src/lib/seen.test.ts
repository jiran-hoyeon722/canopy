import { describe, expect, it } from "vitest";
import { freshCountOf, seenAnchor } from "./seen";

const list = (...shas: string[]) => ({ commits: shas.map((sha) => ({ sha })) });

describe("seen tracking under a path filter", () => {
  const full = { data: list("c3", "c2", "c1"), top: "c3" };
  // Only c1 touched the path.
  const filtered = { data: list("c1"), filter: "src/a.ts", top: "c3" };

  it("counts commits above the remembered one", () => {
    expect(freshCountOf(full, "c1")).toBe(2);
    expect(freshCountOf(full, "c3")).toBe(0);
    expect(freshCountOf(full, "gone")).toBe(0);
  });

  it("reports no fresh commits while filtered", () => {
    expect(freshCountOf(filtered, "c1")).toBe(0);
  });

  it("marks the real top as seen, so clearing the filter shows nothing new", () => {
    const seen = seenAnchor(filtered);
    expect(seen).toBe("c3");
    expect(freshCountOf(full, seen)).toBe(0);
  });

  it("uses the list top when unfiltered and skips logs without any", () => {
    expect(seenAnchor(full)).toBe("c3");
    expect(seenAnchor({ filter: "x" })).toBeUndefined();
    expect(seenAnchor(undefined)).toBeUndefined();
  });
});
