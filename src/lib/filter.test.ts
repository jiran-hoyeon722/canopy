import { describe, expect, it } from "vitest";
import { freshView, isDirty, isUnsynced, normalizeFilter } from "./filter";
import type { RepoLog } from "./git";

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
    expect(normalizeFilter("dirty")).toBe("dirty");
    expect(normalizeFilter("unsynced")).toBe("unsynced");
    expect(normalizeFilter("nope")).toBe("all");
  });
});

describe("repo state filters", () => {
  const log = (p: Partial<RepoLog>): RepoLog => ({ head: "a", branch: "main", uncommitted: 0, fingerprint: "", ahead: null, behind: null, commits: [], ...p });

  it("counts a repo with uncommitted changes as work in progress", () => {
    expect(isDirty(log({ uncommitted: 3 }))).toBe(true);
    expect(isDirty(log({}))).toBe(false);
    expect(isDirty(undefined)).toBe(false);
  });

  it("needs a push or pull when ahead or behind its upstream", () => {
    expect(isUnsynced(log({ ahead: 2, behind: 0 }))).toBe(true);
    expect(isUnsynced(log({ ahead: 0, behind: 1 }))).toBe(true);
    expect(isUnsynced(log({ ahead: 0, behind: 0 }))).toBe(false);
    expect(isUnsynced(log({}))).toBe(false);
    expect(isUnsynced(null)).toBe(false);
  });
});
