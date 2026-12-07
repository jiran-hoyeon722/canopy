import { describe, expect, it } from "vitest";
import { commitMatches, highlightRanges, isEmptyQuery, matchRepo, matchTargets, keepUnchanged, parseQuery, searchIndex, stepIndex } from "./search";
import type { Commit } from "./git";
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

describe("the lowercase search index", () => {
  const log = (): Commit[] => [
    { ...commit("AB12cd", [], 1_000_000 - 60, [{ name: "Feat/Login", kind: "local", isHead: true }], "Fix Login Bug"), author: "Kim", email: "KIM@ex.com" },
    { ...commit("ef34", ["AB12cd"], 1_000_000 - 3 * 86400, [{ name: "origin/Main", kind: "remote", isHead: false }], "Render the Graph"), author: "Lee Ho", email: "lee@ex.com" },
    commit("9a9a", ["ef34"], 1, [], "fix: render loop"),
  ];
  // The per-keystroke matching before the index, kept here as the reference the index must agree with.
  const naive = (c: Commit, q: string, names?: Map<string, string>) => {
    const p = parseQuery(q);
    const s = c.subject.toLowerCase();
    const who = `${c.author} ${c.email}`.toLowerCase();
    const own = names?.get(c.sha)?.toLowerCase() ?? "";
    const refs = c.refs.map((r) => r.name.toLowerCase());
    return p.text.every((t) => s.includes(t) || c.sha.toLowerCase().startsWith(t))
      && p.authors.every((a) => who.includes(a))
      && (!p.me || c.email.toLowerCase() === "kim@ex.com" || c.author.toLowerCase() === "kim")
      && (p.sinceS === null || c.time >= ctx.nowS - p.sinceS)
      && p.branches.every((b) => own.includes(b) || refs.some((r) => r.includes(b)));
  };

  it("matches exactly what the per-commit lowercasing did", () => {
    const commits = log();
    const names = new Map([["9a9a", "Hotfix/Render"]]);
    const queries = ["fix", "FIX render", "ab12", "AB12C", "ef", "author:lee", "author:KIM fix", "@me", "since:1d", "since:7d render",
      "branch:login", "branch:main", "branch:hotfix", "branch:render fix", "\"fix login\"", "nothing", "a"];
    for (const q of queries) {
      expect(matchRepo("x", commits, parseQuery(q), { ...ctx, names }).shas, q).toEqual(commits.filter((c) => naive(c, q, names)).map((c) => c.sha));
      for (const c of commits) expect(commitMatches(c, parseQuery(q), { ...ctx, names }), `${q} ${c.sha}`).toBe(naive(c, q, names));
    }
  });

  it("builds the index once per log and reuses it on every keystroke", () => {
    const commits = log();
    const first = searchIndex(commits);
    for (const q of ["f", "fi", "fix", "author:lee", "branch:main"]) matchRepo("x", commits, parseQuery(q), ctx);
    expect(searchIndex(commits)).toBe(first);
    expect(first.map((e) => e.subject)).toEqual(["fix login bug", "render the graph", "fix: render loop"]);
  });

  it("indexes a replaced log afresh", () => {
    const before = log();
    expect(matchRepo("x", before, parseQuery("graph"), ctx).shas).toEqual(["ef34"]);
    const after = before.map((c) => (c.sha === "ef34" ? { ...c, subject: "Rename things" } : c));
    expect(searchIndex(after)).not.toBe(searchIndex(before));
    expect(matchRepo("x", after, parseQuery("graph"), ctx).shas).toEqual([]);
    expect(matchRepo("x", after, parseQuery("rename"), ctx).shas).toEqual(["ef34"]);
  });

  it("hands a tile its previous result while its rows and marked words stay the same", () => {
    const commits = log();
    const run = (q: string, prev?: ReturnType<typeof keepUnchanged>) => keepUnchanged(prev, matchRepo("x", commits, parseQuery(q), ctx), parseQuery(q).text);
    const fix = run("fix");
    // A trailing space or a qualifier that drops nothing changes neither the rows nor the marked words.
    expect(run("fix ", fix)).toEqual(fix);
    expect(run("fix ", fix).s).toBe(fix.s);
    expect(run("fix since:30d", fix).m).toBe(fix.m);
    expect(run("fix since:30d", fix).s).toBe(fix.s);
    // Same rows, other words to mark: the rows are kept, the marks are new.
    const fi = run("fi", fix);
    expect(fi.m).toBe(fix.m);
    expect(fi.s).not.toBe(fix.s);
    expect(fi.s!.terms).toEqual(["fi"]);
    // Fewer rows: a new result.
    const loop = run("fix loop", fix);
    expect(loop.m).not.toBe(fix.m);
    expect([...loop.s!.shas]).toEqual(["9a9a"]);
    // Nothing matched, before and after: no hits object at all.
    expect(run("zzz", run("zz")).s).toBeNull();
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
