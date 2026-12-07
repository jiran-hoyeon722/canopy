import { describe, expect, it } from "vitest";
import { layoutGraph } from "../lib/graph";
import { EDGE_NAMES, fromSnapshot, generateRepos, isBigIndex } from "./fixtures";
import { buildLog, checkout, diffFor, fetchUpdate, moveBranch, newCommit, pathMatches, rewriteHistory } from "./model";

const NOW = Date.UTC(2026, 11, 1);
const gen = (count = 62) => generateRepos({ count, now: NOW });
const named = (name: string) => gen().find((r) => r.info.name === name)!;

describe("generateRepos", () => {
  it("is deterministic and defaults to 62 repos with unique paths", () => {
    const a = gen();
    const b = gen();
    expect(a).toHaveLength(62);
    expect(new Set(a.map((r) => r.info.path)).size).toBe(62);
    expect(a.map((r) => JSON.stringify(buildLogSafe(r)))).toEqual(b.map((r) => JSON.stringify(buildLogSafe(r))));
    expect(generateRepos({ count: 5, now: NOW }).map((r) => r.info.path)).toEqual(a.slice(0, 5).map((r) => r.info.path));
  });

  it("covers the edge cases: empty, detached HEAD, a repo that errors", () => {
    const empty = buildLog(named(EDGE_NAMES.empty));
    expect(empty.commits).toEqual([]);
    expect(empty.head).toBeNull();
    const detached = buildLog(named(EDGE_NAMES.detached));
    expect(detached.branch).toBeNull();
    expect(detached.commits.some((c) => c.sha === detached.head)).toBe(true);
    expect(() => buildLog(named(EDGE_NAMES.broken))).toThrow();
  });

  it("has a submodule copy and a linked worktree pointing at a repo on the board", () => {
    const repos = gen();
    const paths = new Set(repos.map((r) => r.info.path));
    for (const kind of ["submodule", "worktree"] as const) {
      const linked = repos.filter((r) => r.info.kind === kind);
      expect(linked).toHaveLength(1);
      expect(paths.has(linked[0].info.linkedTo!)).toBe(true);
    }
    expect(named(EDGE_NAMES.detached).info.kind).toBe("submodule");
  });

  it("makes a few big repos with 200 commits and at least 6 lanes", () => {
    const big = gen().filter((_, i) => isBigIndex(i));
    expect(big.length).toBeGreaterThanOrEqual(3);
    for (const repo of big) {
      const log = buildLog(repo);
      expect(log.commits).toHaveLength(200);
      expect(layoutGraph(log.commits).laneCount).toBeGreaterThanOrEqual(6);
    }
  });

  it("has merges, tags, remote refs, dirty trees, Korean and long subjects, long branch names", () => {
    const logs = gen().filter((r) => !r.error).map((r) => buildLog(r));
    const commits = logs.flatMap((l) => l.commits);
    const refs = commits.flatMap((c) => c.refs);
    expect(commits.some((c) => c.parents.length > 1)).toBe(true);
    expect(refs.some((r) => r.kind === "tag")).toBe(true);
    expect(refs.some((r) => r.kind === "remote")).toBe(true);
    expect(logs.some((l) => l.uncommitted > 0)).toBe(true);
    expect(logs.some((l) => (l.ahead ?? 0) > 0) && logs.some((l) => (l.behind ?? 0) > 0)).toBe(true);
    expect(logs.some((l) => l.unpushedBranches.length > 0) && logs.some((l) => l.stashes > 0)).toBe(true);
    expect(logs.some((l) => l.hasUpstream === false) && logs.some((l) => l.hasUpstream === true)).toBe(true);
    expect(commits.some((c) => /[가-힣]/.test(c.subject))).toBe(true);
    expect(commits.some((c) => c.subject.length > 80)).toBe(true);
    expect(refs.some((r) => r.name.length > 40)).toBe(true);
  });

  it("orders every log newest first with parents after their children", () => {
    for (const repo of gen().filter((r) => !r.error)) {
      const { commits } = buildLog(repo, 5000);
      const row = new Map(commits.map((c, i) => [c.sha, i]));
      for (const c of commits) for (const p of c.parents) expect(row.get(p)!).toBeGreaterThan(row.get(c.sha)!);
    }
  });
});

describe("QA mock data stays consistent", () => {
  it("dates no commit after now, so a new commit lands on top of every repo", () => {
    for (const repo of gen().filter((r) => !r.error && r.head)) {
      const log = buildLog(repo, 5000);
      expect(Math.max(...log.commits.map((c) => c.time))).toBeLessThan(NOW / 1000);
      const sha = newCommit(repo, NOW);
      expect(buildLog(repo).commits[0].sha).toBe(sha);
    }
  });

  it("lists each changed path once", () => {
    for (const repo of gen().filter((r) => !r.error)) {
      for (const c of buildLog(repo, 5000).commits) {
        const paths = diffFor(repo, c.sha).map((f) => f.path);
        expect(new Set(paths).size).toBe(paths.length);
      }
    }
  });

  it("keeps exactly the commits whose changed files match the path filter", () => {
    for (const filter of ["src/lib", "src/lib/", "assets/logo.png", "*.md"]) {
      for (const repo of gen(12).filter((r) => !r.error && r.head)) {
        const all = buildLog(repo, 5000).commits;
        const want = all.filter((c) => diffFor(repo, c.sha).some((f) => pathMatches(f.path, filter) || (!!f.oldPath && pathMatches(f.oldPath, filter))));
        expect(buildLog(repo, 5000, filter).commits.map((c) => c.sha)).toEqual(want.map((c) => c.sha));
      }
    }
  });

  it("matches a pathspec as a directory prefix or a glob", () => {
    expect(pathMatches("src/lib/api.ts", "src/lib")).toBe(true);
    expect(pathMatches("src/lib/api.ts", "./src/lib/")).toBe(true);
    expect(pathMatches("src/library.ts", "src/lib")).toBe(false);
    expect(pathMatches("docs/아키텍처.md", "*.md")).toBe(true);
    expect(pathMatches("src/App.tsx", "*.md")).toBe(false);
  });
});

describe("QA mutations", () => {
  const plain = () => gen().find((r) => !r.error && r.branch && r.refs.filter((x) => x.kind === "local").length > 1)!;

  it("newCommit moves HEAD's branch and changes the fingerprint", () => {
    const repo = plain();
    const before = buildLog(repo);
    const sha = newCommit(repo, NOW + 1000);
    const after = buildLog(repo);
    expect(after.commits[0].sha).toBe(sha);
    expect(after.commits[0].parents).toEqual([before.head]);
    expect(after.commits[0].refs).toContainEqual({ name: repo.branch, kind: "local", isHead: true });
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("a commit on a branch no remote reaches makes it unpushed; a stash changes the fingerprint", () => {
    const repo = plain();
    const local = repo.refs.find((x) => x.kind === "local" && x.name === repo.branch)!;
    repo.refs = repo.refs.filter((x) => !(x.kind === "remote" && x.name === `origin/${repo.branch}`));
    repo.refs.push({ kind: "remote", name: `origin/${repo.branch}-elsewhere`, sha: local.sha });
    repo.aheadBehind = null;
    expect(buildLog(repo).unpushedBranches).not.toContain(repo.branch);
    newCommit(repo, NOW + 1000);
    const log = buildLog(repo);
    expect([log.hasUpstream, log.unpushedBranches.includes(repo.branch!)]).toEqual([false, true]);
    repo.stashes = 2;
    expect(buildLog(repo).fingerprint).not.toBe(log.fingerprint);
  });

  it("checkout, moveBranch, rewriteHistory and fetchUpdate each change the graph", () => {
    const repo = plain();
    let fp = buildLog(repo).fingerprint;
    const changed = () => {
      const next = buildLog(repo).fingerprint;
      const moved = next !== fp;
      fp = next;
      return moved;
    };
    checkout(repo);
    expect(changed()).toBe(true);
    moveBranch(repo);
    expect(changed()).toBe(true);
    const old = repo.head;
    rewriteHistory(repo, 2);
    expect(changed()).toBe(true);
    expect(repo.head).not.toBe(old);
    fetchUpdate(repo, NOW + 1000, 2);
    expect(changed()).toBe(true);
  });
});

describe("fromSnapshot", () => {
  it("round-trips a snapshot log", () => {
    const src = gen()[10];
    const log = buildLog(src);
    const [repo] = fromSnapshot({ version: 1, root: "/r", createdAt: "", repos: [{ path: "/r/x", name: "x", log }, { path: "/r/y", name: "y", log: null, error: "boom" }] });
    const again = buildLog(repo);
    expect(again.commits).toEqual(log.commits);
    expect([again.head, again.branch, again.uncommitted]).toEqual([log.head, log.branch, log.uncommitted]);
  });

  it("keeps git's order from a real snapshot instead of re-sorting by author time", () => {
    const at = (sha: string, time: number, parents: string[]) => ({ sha, parents, author: "a", email: "a@x", time, subject: sha, refs: [] });
    const commits = [
      { ...at("c3", 10, ["c2"]), refs: [{ name: "main", kind: "local" as const, isHead: true }] },
      at("c2", 30, ["c1"]),
      at("c1", 20, []),
    ];
    const log = { head: "c3", branch: "main", uncommitted: 0, fingerprint: "", ahead: null, behind: null, hasUpstream: null, unpushedBranches: [], hasRemote: true, stashes: 0, commits };
    const [repo] = fromSnapshot({ version: 1, root: "/r", createdAt: "", repos: [{ path: "/r/x", name: "x", log }] });
    expect(buildLog(repo).commits.map((c) => c.sha)).toEqual(["c3", "c2", "c1"]);

    newCommit(repo, NOW);
    const { sha: fetched } = fetchUpdate(repo, NOW + 1000, 1);
    rewriteHistory(repo, 2);
    const shas = buildLog(repo, 5000).commits.map((c) => c.sha);
    expect(shas.slice(-2)).toEqual(["c2", "c1"]);
    expect(shas.indexOf(fetched)).toBeLessThan(shas.indexOf("c2"));
    const pos = new Map(shas.map((s, i) => [s, i]));
    for (const c of buildLog(repo, 5000).commits) for (const p of c.parents) expect(pos.get(p)!).toBeGreaterThan(pos.get(c.sha)!);
  });
});

function buildLogSafe(r: Parameters<typeof buildLog>[0]) {
  try {
    return buildLog(r);
  } catch (e) {
    return String(e);
  }
}
