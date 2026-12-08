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
  fingerprint: string;
  ahead: number | null;
  behind: number | null;
  /** Whether the checked-out branch tracks a remote branch; null when HEAD is detached. */
  hasUpstream: boolean | null;
  /** Local branches with no upstream that have commits no remote ref reaches. */
  unpushedBranches: string[];
  /** Whether any remote is configured; without one, unpushed branches have nowhere to go. */
  hasRemote: boolean;
  stashes: number;
  commits: Commit[];
  /** The https page of origin (or the first remote); absent when the remote has none. */
  webUrl?: string;
  /** The remote `webUrl` was made from, e.g. `origin`. */
  webRemote?: string;
  /** The branch that remote's HEAD names, when it has one. */
  defaultBranch?: string;
  /** Every local then remote-tracking branch, whether or not the loaded commits reach its tip. */
  branches?: { local: string[]; remote: string[] };
}

export interface Identity {
  name: string | null;
  email: string | null;
}

export interface RepoFingerprint {
  refs: string;
  uncommitted: number;
}

export type RepoKind = "repo" | "submodule" | "worktree";

export interface RepoInfo {
  path: string;
  name: string;
  kind: RepoKind;
  /** The superproject's working tree for a submodule, the main checkout for a linked worktree. */
  linkedTo: string | null;
}

export interface FileChange {
  path: string;
  oldPath: string | null;
  status: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  truncated: boolean;
  // The diff had too many files or bytes to read this file's patch; it is listed with its counts only.
  omitted?: boolean;
  /** A partial clone's blob that was never fetched: listed, but its lines cannot be shown. */
  missing: boolean;
  patch: string;
}

export const scanRepos = (root: string) => invoke<RepoInfo[]>("scan_repos", { root });

export const LOG_LIMIT = 200;
export const repoLog = (path: string, limit = LOG_LIMIT, filter?: string) => invoke<RepoLog>("repo_log", { path, limit, filter: filter ?? null });

export const commitDiff = (path: string, sha: string, compareTo?: string) =>
  invoke<FileChange[]>("commit_diff", { path, sha, compareTo: compareTo ?? null });

export const fetchRepo = (path: string) => invoke<boolean>("fetch_repo", { path });

export const repoStatus = (path: string) => invoke<number>("repo_status", { path });

export const repoFingerprint = (path: string) => invoke<RepoFingerprint>("repo_fingerprint", { path });

export const gitIdentity = () => invoke<Identity>("git_identity");

export const watchRepos = (paths: string[]) => invoke<string[] | null>("watch_repos", { paths });

export type OpenTarget = "finder" | "terminal" | "editor";

// `app` must be one of the names installedApps returned; the Rust side refuses any other.
export const openIn = (path: string, target: OpenTarget, app: string | null = null) => invoke<void>("open_in", { path, target, app });

export interface InstalledApps {
  editors: string[];
  terminals: string[];
}

export const installedApps = () => invoke<InstalledApps | null>("installed_apps");

export const shortSha = (sha: string) => (sha === WORKTREE ? "—" : sha.slice(0, 7));

export interface DiffSides {
  old: string | null;
  new: string | null;
}

// Same `sha`/`compareTo` as commitDiff; `file` (and `oldFile`, its path before a rename) as that diff returned them.
export const diffSides = (path: string, sha: string, compareTo: string | null, file: string, oldFile: string | null) =>
  invoke<DiffSides>("diff_sides", { path, sha, compareTo, file, oldFile });

export type EditorApp = "code" | "cursor";

export interface EditorTheme {
  app: EditorApp;
  installed: boolean;
  setting: string | null;
  label: string | null;
  theme: Record<string, unknown> | null;
  problem: string | null;
  fontFamily: string | null;
  fontSize: number | null;
  fontLigatures: boolean | string | null;
}

export const editorTheme = (app: EditorApp, dark: boolean) => invoke<EditorTheme>("editor_theme", { app, dark });
