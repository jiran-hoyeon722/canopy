import { describe, expect, it } from "vitest";
import { freshView, normalizeFilter } from "./filter";

describe("freshView", () => {
  const counts: Record<string, number> = { "/a": 2, "/b": 0, "/c": 1 };
  const fresh = (p: string) => counts[p] ?? 0;

  it("follows the live counts without a snapshot", () => {
    expect(freshView(["/a", "/b", "/c"], null, fresh).map((v) => v.path)).toEqual(["/a", "/c"]);
  });

  it("keeps acknowledged tiles of the snapshot, marked as seen", () => {
    expect(freshView(["/a", "/b", "/c"], ["/a", "/b"], fresh)).toEqual([{ path: "/a", seen: false }, { path: "/b", seen: true }]);
  });
});

describe("normalizeFilter", () => {
  it("falls back to all for unknown stored values", () => {
    expect(normalizeFilter("week")).toBe("week");
    expect(normalizeFilter("nope")).toBe("all");
  });
});
