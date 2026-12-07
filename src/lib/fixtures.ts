import type { Commit, GitRef, RepoLog } from "./git";

export const commit = (sha: string, parents: string[], time: number, refs: GitRef[] = [], subject = `commit ${sha}`): Commit => ({
  sha, parents, author: "Tester", email: "t@example.com", time, subject, refs,
});

export const repoLog = (commits: Commit[], extra: Partial<RepoLog> = {}): RepoLog => ({
  head: commits[0]?.sha ?? null,
  branch: "main",
  uncommitted: 0,
  ahead: null,
  behind: null,
  hasUpstream: null,
  unpushedBranches: [],
  hasRemote: true,
  stashes: 0,
  fingerprint: commits.map((c) => c.sha).join(""),
  commits,
  ...extra,
});
