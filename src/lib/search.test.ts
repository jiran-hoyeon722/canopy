import { describe, expect, it } from "vitest";
import { commitMatches, highlightRanges, isEmptyQuery, matchRepo, matchTargets, parseQuery, stepIndex } from "./search";
import { commit } from "./fixtures";
import { repoSearchText } from "./alias";

const ctx = { nowS: 1_000_000, identity: { name: "Kim", email: "kim@ex.com" } };

describe("parseQuery", () => {
  it("splits plain words from qualifiers", () => {
    expect(parseQuery('fix author:"Lee Ho" branch:feat since:7d @me Login')).toEqual({
      text: ["fix", "login"], authors: ["lee ho"], branches: ["feat"], me: true, sinceS: 7 * 86400,
    });
  });

  it("treats unknown or malformed qualifiers as plain text", () => {
    expect(parseQuery("foo:bar since:soon").text).toEqual(["foo:bar", "since:soon"]);
  });

  it("knows an empty query", () => {
    expect(isEmptyQuery(parseQuery("   "))).toBe(true);
    expect(isEmptyQuery(parseQuery("@me"))).toBe(false);
  });
});

describe("commitMatches", () => {
  const c = { ...commit("abc1234ff", [], 1_000_000 - 3600, [], "Fix login bug"), author: "Kim", email: "KIM@ex.com" };

  it("matches subject words and sha prefixes", () => {
    expect(commitMatches(c, parseQuery("login"), ctx)).toBe(true);
    expect(commitMatches(c, parseQuery("abc12"), ctx)).toBe(true);
    expect(commitMatches(c, parseQuery("bc12"), ctx)).toBe(false);
  });

  it("applies author, @me and since", () => {
    expect(commitMatches(c, parseQuery("author:kim"), ctx)).toBe(true);
    expect(commitMatches(c, parseQuery("author:lee"), ctx)).toBe(false);
    expect(commitMatches(c, parseQuery("@me"), ctx)).toBe(true);
    expect(commitMatches(c, parseQuery("@me"), { ...ctx, identity: { name: null, email: "x@y" } })).toBe(false);
    expect(commitMatches(c, parseQuery("since:2h"), ctx)).toBe(true);
    expect(commitMatches(c, parseQuery("since:30m"), ctx)).toBe(true);
    expect(commitMatches({ ...c, time: 0 }, parseQuery("since:1d"), ctx)).toBe(false);
  });

  it("matches branch: by the branch a commit belongs to or a ref on it", () => {
    const names = new Map([["abc1234ff", "feat/login"]]);
    expect(commitMatches(c, parseQuery("branch:login"), { ...ctx, names })).toBe(true);
    expect(commitMatches(c, parseQuery("branch:main"), { ...ctx, names })).toBe(false);
  });
});

describe("matchRepo and navigation", () => {
  const commits = [commit("a1", [], 1, [], "add search"), commit("b1", [], 1, [], "other")];

  it("counts a repo-name hit only for plain text", () => {
    expect(matchRepo("search-app", commits, parseQuery("search"), ctx)).toEqual({ shas: ["a1"], nameHit: true });
    expect(matchRepo("search-app", commits, parseQuery("search since:1d"), ctx).nameHit).toBe(false);
  });

  it("orders targets by grid order and steps around both ends", () => {
    const m = new Map([
      ["/b", { shas: ["x", "y"], nameHit: false }],
      ["/a", { shas: [], nameHit: true }],
      ["/c", { shas: [], nameHit: false }],
    ]);
    expect(matchTargets(["/a", "/b", "/c"], m)).toEqual([{ path: "/a", sha: null }, { path: "/b", sha: "x" }, { path: "/b", sha: "y" }]);
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
});

describe("highlightRanges", () => {
  it("finds every term case-insensitively and merges overlaps", () => {
    expect(highlightRanges("Fix fix FIX", ["fix"])).toEqual([[0, 3], [4, 7], [8, 11]]);
    expect(highlightRanges("abcdef", ["abc", "cde"])).toEqual([[0, 5]]);
  });
});

describe("matchRepo with an alias", () => {
  it("hits the alias or the real name, each term on its own", () => {
    const text = repoSearchText("web-app", { alias: "프론트 메인" });
    expect(matchRepo(text, [], parseQuery("프론트"), ctx).nameHit).toBe(true);
    expect(matchRepo(text, [], parseQuery("web 메인"), ctx).nameHit).toBe(true);
    expect(matchRepo(text, [], parseQuery("app프론트"), ctx).nameHit).toBe(false);
  });
});
