import { BIG_FILE, SAMPLES, unifiedPatch } from "./samples";
import { WORKTREE, type Commit, type FileChange, type GitRef, type RefKind, type RepoFingerprint, type RepoInfo, type RepoLog } from "../lib/git";

export type RawCommit = Omit<Commit, "refs">;

export interface MockRef {
  name: string;
  kind: RefKind;
  sha: string;
}

export interface MockRepo {
  info: RepoInfo;
  commits: Map<string, RawCommit>;
  refs: MockRef[];
  head: string | null;
  branch: string | null;
  uncommitted: number;
  // Used when the branch has no origin/<branch> to count against (a real snapshot tracking another remote, say).
  aheadBehind: [number, number] | null;
  // A real snapshot's position of each commit in `git log --date-order`, which author times alone can't reproduce after a rebase.
  gitOrder?: Map<string, number>;
  error?: string;
  fetchError?: string;
  webUrl?: string;
  webRemote?: string;
  defaultBranch?: string;
  stashes?: number;
  seq: number;
}

export function hex40(key: string): string {
  let out = "";
  for (let round = 0; out.length < 40; round++) {
    let h = 0x811c9dc5 ^ round;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    out += (h >>> 0).toString(16).padStart(8, "0");
  }
  return out.slice(0, 40);
}

export function reachable(repo: MockRepo, tips: (string | null | undefined)[]): Set<string> {
  const seen = new Set<string>();
  const stack = tips.filter((t): t is string => !!t && repo.commits.has(t));
  while (stack.length) {
    const sha = stack.pop()!;
    if (seen.has(sha)) continue;
    seen.add(sha);
    for (const p of repo.commits.get(sha)?.parents ?? []) if (repo.commits.has(p) && !seen.has(p)) stack.push(p);
  }
  return seen;
}

const allTips = (repo: MockRepo) => [...repo.refs.map((r) => r.sha), repo.head];

const KIND_ORDER: Record<RefKind, number> = { local: 0, remote: 1, tag: 2 };

function decorate(repo: MockRepo, sha: string): GitRef[] {
  return repo.refs
    .filter((r) => r.sha === sha)
    .map((r) => ({ name: r.name, kind: r.kind, isHead: r.kind === "local" && r.name === repo.branch }))
    .sort((a, b) => Number(b.isHead) - Number(a.isHead) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

export function fingerprintOf(repo: MockRepo): string {
  const refs = repo.refs.map((r) => `${r.sha} ${r.kind}/${r.name}`).sort().join("\n");
  return hex40(`${repo.head}|${repo.branch}|${refs}|${repo.stashes ?? 0}`).slice(0, 16);
}

const upstreamOf = (repo: MockRepo) => repo.refs.find((r) => r.kind === "remote" && r.name === `origin/${repo.branch}`);

export function aheadBehind(repo: MockRepo): [number, number] | null {
  const local = repo.refs.find((r) => r.kind === "local" && r.name === repo.branch);
  const up = upstreamOf(repo);
  if (!local || !up) return repo.aheadBehind;
  const mine = reachable(repo, [local.sha]);
  const theirs = reachable(repo, [up.sha]);
  return [[...mine].filter((s) => !theirs.has(s)).length, [...theirs].filter((s) => !mine.has(s)).length];
}

// Upstream is origin/<branch> here, as in aheadBehind; a snapshot's checked-out branch keeps its recorded tracking.
const tracks = (repo: MockRepo, name: string) =>
  repo.refs.some((r) => r.kind === "remote" && r.name === `origin/${name}`) || (name === repo.branch && repo.aheadBehind !== null);

// Stands in for the for-each-ref + rev-list check: branches without upstream whose tip no remote ref reaches.
export function unpushedBranches(repo: MockRepo): string[] {
  const remoteTips = repo.refs.filter((r) => r.kind === "remote").map((r) => r.sha);
  const reached = reachable(repo, remoteTips);
  return repo.refs
    .filter((r) => r.kind === "local" && !tracks(repo, r.name) && !reached.has(r.sha))
    .map((r) => r.name)
    .sort();
}

// Stands in for `git log -- <pathspec>`: a directory or file prefix, or a glob where * may cross '/'.
export function pathMatches(path: string, filter: string): boolean {
  const spec = filter.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (!spec) return true;
  if (/[*?]/.test(spec)) {
    const re = new RegExp(`^${spec.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}(/|$)`);
    return re.test(path);
  }
  return path === spec || path.startsWith(`${spec}/`);
}

// Kept commits are the ones whose mock diff (what the detail panel lists) touches the path; parents are rewritten to the nearest kept ancestor like `--parents`.
const touches = (repo: MockRepo, sha: string, filter: string) =>
  diffFor(repo, sha).some((f) => pathMatches(f.path, filter) || (!!f.oldPath && pathMatches(f.oldPath, filter)));

// Commits made in QA after the snapshot go on top, newest-made first, so a child always lands above its parent.
function sortLikeGit(repo: MockRepo, commits: RawCommit[]) {
  const order = repo.gitOrder;
  if (!order) return commits.sort((a, b) => b.time - a.time);
  const made = new Map([...repo.commits.keys()].map((s, i) => [s, i]));
  const rank = (sha: string) => order.get(sha) ?? -1 - made.get(sha)!;
  return commits.sort((a, b) => rank(a.sha) - rank(b.sha));
}

export function buildLog(repo: MockRepo, limit = 200, filter?: string | null): RepoLog {
  if (repo.error) throw repo.error;
  let commits = [...reachable(repo, allTips(repo))].map((s) => repo.commits.get(s)!);
  sortLikeGit(repo, commits);
  if (filter) {
    const kept = new Set(commits.filter((c) => touches(repo, c.sha, filter)).map((c) => c.sha));
    const nearest = (start: string[]) => {
      const out: string[] = [];
      const seen = new Set<string>();
      const stack = [...start];
      while (stack.length) {
        const s = stack.shift()!;
        if (seen.has(s)) continue;
        seen.add(s);
        if (kept.has(s)) out.push(s);
        else stack.push(...(repo.commits.get(s)?.parents ?? []));
      }
      return out;
    };
    commits = commits.filter((c) => kept.has(c.sha)).map((c) => ({ ...c, parents: nearest(c.parents) }));
  }
  const ab = aheadBehind(repo);
  return {
    head: repo.head,
    branch: repo.branch,
    uncommitted: repo.uncommitted,
    fingerprint: fingerprintOf(repo),
    ahead: ab?.[0] ?? null,
    behind: ab?.[1] ?? null,
    hasUpstream: repo.branch === null ? null : tracks(repo, repo.branch),
    unpushedBranches: unpushedBranches(repo),
    hasRemote: repo.refs.some((r) => r.kind === "remote") || !!repo.webRemote,
    stashes: repo.stashes ?? 0,
    commits: commits.slice(0, Math.max(1, Math.min(limit, 5000))).map((c) => ({ ...c, refs: decorate(repo, c.sha) })),
    ...(repo.webUrl ? { webUrl: repo.webUrl } : {}),
    ...(repo.webUrl && repo.webRemote ? { webRemote: repo.webRemote } : {}),
    ...(repo.webUrl && repo.defaultBranch ? { defaultBranch: repo.defaultBranch } : {}),
  };
}

export function fingerprint(repo: MockRepo): RepoFingerprint {
  if (repo.error) throw repo.error;
  return { refs: fingerprintOf(repo), uncommitted: repo.uncommitted };
}

function prune(repo: MockRepo) {
  const keep = reachable(repo, allTips(repo));
  for (const sha of [...repo.commits.keys()]) if (!keep.has(sha)) repo.commits.delete(sha);
}

const nextSha = (repo: MockRepo) => hex40(`${repo.info.path}#${++repo.seq}`);

const timeAfter = (repo: MockRepo, parents: string[], now: number) =>
  Math.max(Math.floor(now / 1000), ...parents.map((p) => (repo.commits.get(p)?.time ?? 0) + 1));

function setRef(repo: MockRepo, kind: RefKind, name: string, sha: string) {
  const ref = repo.refs.find((r) => r.kind === kind && r.name === name);
  if (ref) ref.sha = sha;
  else repo.refs.push({ kind, name, sha });
}

export const QA_IDENTITY = { name: "QA 사용자", email: "qa@example.com" };

export function newCommit(repo: MockRepo, now: number, subject?: string) {
  if (repo.error) throw new Error(`${repo.info.name}: 오류 상태인 레포에는 커밋할 수 없습니다`);
  const parents = repo.head ? [repo.head] : [];
  const sha = nextSha(repo);
  repo.commits.set(sha, {
    sha, parents, author: QA_IDENTITY.name, email: QA_IDENTITY.email, time: timeAfter(repo, parents, now),
    subject: subject ?? `QA 커밋 #${repo.seq}: 실시간 반영 확인`,
  });
  if (repo.branch) setRef(repo, "local", repo.branch, sha);
  repo.head = sha;
  repo.uncommitted = 0;
  return sha;
}

export function moveBranch(repo: MockRepo, name?: string, to?: string) {
  const locals = repo.refs.filter((r) => r.kind === "local");
  const ref = name ? locals.find((r) => r.name === name) : locals.find((r) => r.name !== repo.branch) ?? locals[0];
  if (!ref) throw new Error(`${repo.info.name}: 옮길 로컬 브랜치가 없습니다${name ? `: ${name}` : ""}`);
  const target = to ?? (repo.head && repo.head !== ref.sha ? repo.head : repo.commits.get(ref.sha)?.parents[0]);
  if (!target || !repo.commits.has(target)) throw new Error(`${repo.info.name}: 옮길 커밋이 없습니다`);
  ref.sha = target;
  if (ref.name === repo.branch) repo.head = target;
  prune(repo);
  return { branch: ref.name, sha: target };
}

export function checkout(repo: MockRepo, name?: string) {
  const locals = repo.refs.filter((r) => r.kind === "local");
  if (!name) {
    const i = locals.findIndex((r) => r.name === repo.branch);
    name = locals[(i + 1) % Math.max(1, locals.length)]?.name;
    if (!name) throw new Error(`${repo.info.name}: 체크아웃할 브랜치가 없습니다`);
  }
  let ref = locals.find((r) => r.name === name);
  if (!ref) {
    const remote = repo.refs.find((r) => r.kind === "remote" && (r.name === name || r.name === `origin/${name}`));
    if (!remote) throw new Error(`${repo.info.name}: 브랜치가 없습니다: ${name}`);
    ref = { kind: "local", name: remote.name.replace(/^[^/]+\//, ""), sha: remote.sha };
    repo.refs.push(ref);
  }
  repo.branch = ref.name;
  repo.head = ref.sha;
  return { branch: ref.name, sha: ref.sha };
}

// Amend/rebase stand-in: the newest `count` commits on HEAD's first-parent chain get new hashes; refs left on the old ones show the split.
export function rewriteHistory(repo: MockRepo, count = 3) {
  if (!repo.head) throw new Error(`${repo.info.name}: 다시 쓸 커밋이 없습니다`);
  const chain: RawCommit[] = [];
  for (let c = repo.commits.get(repo.head); c && chain.length < count; c = repo.commits.get(c.parents[0])) chain.push(c);
  let below: string | undefined;
  for (const old of chain.reverse()) {
    const sha = nextSha(repo);
    const parents = below ? [below, ...old.parents.slice(1)] : old.parents;
    repo.commits.set(sha, { ...old, sha, parents, subject: old.subject.endsWith(" (rewritten)") ? old.subject : `${old.subject} (rewritten)` });
    below = sha;
  }
  if (repo.branch) setRef(repo, "local", repo.branch, below!);
  repo.head = below!;
  prune(repo);
  return { rewritten: chain.length, head: below! };
}

const FETCH_AUTHORS = [["이서연", "seoyeon@example.com"], ["Alex Kim", "alex@example.com"], ["박지훈", "jihoon@example.com"]];

export function fetchUpdate(repo: MockRepo, now: number, count = 2) {
  if (repo.error) throw new Error(`${repo.info.name}: 오류 상태인 레포입니다`);
  const branch = repo.branch ?? "main";
  let remote = upstreamOf(repo) ?? repo.refs.find((r) => r.kind === "remote");
  if (!remote) {
    if (!repo.head) throw new Error(`${repo.info.name}: 원격 브랜치를 붙일 커밋이 없습니다`);
    remote = { kind: "remote", name: `origin/${branch}`, sha: repo.head };
    repo.refs.push(remote);
  }
  for (let i = 0; i < count; i++) {
    const sha = nextSha(repo);
    const [author, email] = FETCH_AUTHORS[(repo.seq + i) % FETCH_AUTHORS.length];
    repo.commits.set(sha, { sha, parents: [remote.sha], author, email, time: timeAfter(repo, [remote.sha], now), subject: `원격에서 가져온 커밋 #${repo.seq}` });
    remote.sha = sha;
  }
  return { remote: remote.name, sha: remote.sha };
}

const FILE_POOL = ["src/App.tsx", "src/components/Board.tsx", "src/lib/api.ts", "README.md", "src/styles/한글-파일명.css", "package.json", "docs/아키텍처.md", "src/hooks/useLive.ts", "src-tauri/src/main.rs", BIG_FILE];

/** The old and new text behind a mock diff entry (what `diff_sides` returns). */
export function sidesFor(file: FileChange): { old: string | null; new: string | null } {
  const sample = SAMPLES[file.path];
  if (!sample || file.binary) return { old: null, new: null };
  return { old: file.status === "A" ? null : sample.old, new: file.status === "D" ? null : sample.new };
}

export function diffFor(repo: MockRepo, sha: string, compareTo?: string | null): FileChange[] {
  if (repo.error) throw repo.error;
  if (sha === WORKTREE && compareTo === WORKTREE) return [];
  const key = hex40(`${repo.info.path}:${sha}:${compareTo ?? ""}`);
  const n = sha === WORKTREE && !compareTo ? Math.min(Math.max(repo.uncommitted, 1), FILE_POOL.length) : 1 + (parseInt(key.slice(0, 2), 16) % 5);
  const start = parseInt(key.slice(2, 4), 16);
  const files: FileChange[] = [];
  for (let i = 0; i < n; i++) {
    const r = parseInt(key.slice(4 + i * 2, 6 + i * 2), 16);
    const binary = r % 11 === 0;
    const path = binary ? "assets/logo.png" : FILE_POOL[(start + i) % FILE_POOL.length];
    if (files.some((f) => f.path === path)) continue;
    if (binary) {
      files.push({ path: "assets/logo.png", oldPath: null, status: "M", additions: null, deletions: null, binary: true, truncated: false, missing: false, patch: "diff --git a/assets/logo.png b/assets/logo.png\nBinary files a/assets/logo.png and b/assets/logo.png differ\n" });
      continue;
    }
    const renamed = r % 13 === 1;
    const sample = SAMPLES[path];
    const added = !renamed && (r % 7 === 0 || sample.old === null);
    const oldPath = renamed ? `old/${path}` : null;
    const { patch, additions, deletions } = unifiedPatch(path, added ? { old: null, new: sample.new } : sample, oldPath);
    files.push({ path, oldPath, status: renamed ? "R" : added ? "A" : "M", additions, deletions, binary: false, truncated: false, missing: false, patch });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
