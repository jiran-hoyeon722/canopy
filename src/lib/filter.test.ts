import { describe, expect, it } from "vitest";
import { freshView, isDirty, isUnsynced, normalizeFilter, unpushedTip } from "./filter";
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
  const log = (p: Partial<RepoLog>): RepoLog => ({ head: "a", branch: "main", uncommitted: 0, fingerprint: "", ahead: null, behind: null, hasUpstream: true, unpushedBranches: [], hasRemote: true, stashes: 0, commits: [], ...p });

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

  it("needs a push when a branch with commits was never pushed, but not for stashes alone", () => {
    expect(isUnsynced(log({ hasUpstream: false, unpushedBranches: ["wip"] }))).toBe(true);
    expect(isUnsynced(log({ hasUpstream: false, unpushedBranches: [] }))).toBe(false);
    expect(isUnsynced(log({ stashes: 3 }))).toBe(false);
  });

  it("leaves a repo with no remote out of push·pull: it has nowhere to push", () => {
    expect(isUnsynced(log({ hasUpstream: false, unpushedBranches: ["main"], hasRemote: false }))).toBe(false);
  });

  it("names the unpushed branches in the badge tooltip, noting the current one", () => {
    expect(unpushedTip(["wip"], "main", true)).toBe("push된 적 없는 브랜치 1개: wip · 원격 추적 브랜치 없음");
    const many = ["a", "b", "c", "d", "e", "f", "g"];
    expect(unpushedTip(many, "g", true)).toBe("push된 적 없는 브랜치 7개: g (현재), a, b, c, d 외 2개 · 원격 추적 브랜치 없음");
    expect(unpushedTip(["main"], "main", false)).toBe("push된 적 없는 브랜치 1개: main (현재) · 원격 저장소가 설정되지 않아 push·pull 필터에서는 제외");
  });
});
