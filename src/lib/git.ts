import { invoke } from "@tauri-apps/api/core";

export const WORKTREE = "WORKTREE";

export type RefKind = "local" | "remote" | "tag";

export interface GitRef {
  name: string;
  kind: RefKind;
  isHead: boolean;
}

export interface Commit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  subject: string;
  refs: GitRef[];
}

export interface RepoLog {
  head: string | null;
  branch: string | null;
  uncommitted: number;
  commits: Commit[];
}

export interface RepoInfo {
  path: string;
  name: string;
}

export interface FileChange {
  path: string;
  oldPath: string | null;
  status: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  truncated: boolean;
  patch: string;
}

export const scanRepos = (root: string) => invoke<RepoInfo[]>("scan_repos", { root });

export const repoLog = (path: string, limit = 200) => invoke<RepoLog>("repo_log", { path, limit });

export const commitDiff = (path: string, sha: string, compareTo?: string) =>
  invoke<FileChange[]>("commit_diff", { path, sha, compareTo: compareTo ?? null });

export const shortSha = (sha: string) => (sha === WORKTREE ? "—" : sha.slice(0, 7));
