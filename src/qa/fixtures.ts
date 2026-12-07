import type { RepoInfo, RepoLog } from "../lib/git";
import { hex40, QA_IDENTITY, type MockRef, type MockRepo, type RawCommit } from "./model";

export const SYNTH_ROOT = "/Users/qa/work";
export const DEFAULT_REPO_COUNT = 62;
export const EDGE_NAMES = { empty: "empty-repo", detached: "detached-head", broken: "broken-repo" } as const;
// Every 20th repo from index 5 is a big one: 220 commits across 7 concurrent branches.
export const isBigIndex = (i: number) => i % 20 === 5;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_NAMES = [
  "canopy-web", "payments-api", "design-system", "mobile-app", "infra-terraform", "docs-site", "데이터-파이프라인", "auth-service",
  "search-indexer", "admin-console", "notification-hub", "billing-worker", "analytics-sdk", "chat-widget", "사내-위키", "image-resizer",
  "feature-flags", "logging-agent", "an-extremely-long-repository-name-that-should-be-truncated-in-the-tile-header", "dotfiles",
];

const BRANCH_NAMES = [
  "feature/login-redesign", "fix/tile-flicker", "refactor/graph-layout", "feature/다크모드", "chore/deps-update", "feature/search-v2",
  "experiment/webgl-renderer", "fix/memory-leak-on-resize", "feature/JIRA-12345-very-long-branch-name-for-testing-overflow-handling-in-tiles",
  "hotfix/결제-오류-수정", "feature/offline-mode", "spike/rust-watcher", "release/2.4", "feature/i18n", "fix/scroll-jank",
];

const SUBJECTS = [
  "로그인 화면 레이아웃 수정", "fix: 타일 드래그 중 깜빡임 해결", "feat: 브랜치 필터 추가", "chore: 의존성 업데이트", "README 오타 수정",
  "refactor: 그래프 레이아웃 계산 분리", "Add retry to fetch worker", "Fix race in watcher startup", "테스트 보강", "Bump version",
  "feat(board): 아주 긴 커밋 제목이 타일 너비를 넘어갈 때 말줄임표가 제대로 붙는지 확인하기 위한 매우 긴 제목입니다 — with mixed English text that keeps going and going",
  "Improve keyboard navigation in the command palette", "perf: 대용량 로그 렌더링 최적화", "WIP", "fix(api): handle 429 with exponential backoff and jitter",
  "스타일 정리", "docs: 설치 방법 보강", "Revert \"feat: 실험적 렌더러\"", "ci: 캐시 키 수정", "fix: 한글 파일명 diff 깨짐",
];

const AUTHORS: [string, string][] = [
  [QA_IDENTITY.name, QA_IDENTITY.email], ["김민수", "minsu@example.com"], ["이서연", "seoyeon@example.com"],
  ["Alex Kim", "alex@example.com"], ["박지훈", "jihoon@example.com"], ["dependabot[bot]", "bot@example.com"],
];

export interface SynthOptions {
  count?: number;
  seed?: number;
  now?: number;
}

function emptyRepo(name: string, root: string): MockRepo {
  return { info: { path: `${root}/${name}`, name, kind: "repo", linkedTo: null }, commits: new Map(), refs: [], head: null, branch: "main", uncommitted: 0, aheadBehind: null, seq: 0 };
}

function repoName(i: number) {
  if (i === 0) return EDGE_NAMES.empty;
  if (i === 1) return EDGE_NAMES.detached;
  if (i === 2) return EDGE_NAMES.broken;
  const base = BASE_NAMES[(i - 3) % BASE_NAMES.length];
  const round = Math.floor((i - 3) / BASE_NAMES.length);
  return round ? `${base}-${round + 1}` : base;
}

// The detached-HEAD repo doubles as a submodule copy (a submodule checkout is detached), and canopy-web-2 is a linked worktree.
function placeRepo(i: number, name: string, root: string): RepoInfo {
  const host = `${root}/${repoName(3)}`;
  if (i === 1) return { path: `${host}/packages/${name}`, name, kind: "submodule", linkedTo: host };
  if (i === 23) return { path: `${root}/${name}`, name, kind: "worktree", linkedTo: host };
  return { path: `${root}/${name}`, name, kind: "repo", linkedTo: null };
}

interface Branch {
  name: string;
  tip: string | null;
  base: string;
}

function grow(repo: MockRepo, r: () => number, size: number, maxBranches: number, now: number) {
  const order: RawCommit[] = [];
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const add = (parents: string[], subject: string) => {
    const [author, email] = r() < 0.25 ? AUTHORS[0] : pick(AUTHORS);
    const sha = hex40(`${repo.info.path}:${order.length}:${r()}`);
    const c: RawCommit = { sha, parents, author, email, time: 0, subject };
    order.push(c);
    return sha;
  };
  let main = add([], "Initial commit");
  const branches: Branch[] = [];
  const used = new Set<string>();
  const tags: MockRef[] = [];
  let tagN = 0;
  while (order.length < size) {
    const p = r();
    if (branches.length < maxBranches && p < (maxBranches > 4 ? 0.2 : 0.1)) {
      const free = BRANCH_NAMES.filter((n) => !used.has(n));
      const name = free.length ? pick(free) : `feature/task-${used.size}`;
      used.add(name);
      branches.push({ name, tip: null, base: main });
    } else if (branches.some((b) => b.tip) && p < (maxBranches > 4 ? 0.26 : 0.22)) {
      const b = pick(branches.filter((x) => x.tip));
      main = add([main, b.tip!], r() < 0.5 ? `Merge branch '${b.name}'` : `Merge pull request #${100 + order.length} from team/${b.name}`);
      branches.splice(branches.indexOf(b), 1);
    } else if (branches.length && p < 0.7) {
      const b = pick(branches);
      b.tip = add([b.tip ?? b.base], pick(SUBJECTS));
    } else {
      main = add([main], pick(SUBJECTS));
      if (r() < 0.08) tags.push({ kind: "tag", name: `v${1 + Math.floor(tagN / 10)}.${tagN++ % 10}.0`, sha: main });
    }
  }
  // Oldest first in creation order, so every child is newer than its parents and --date-order stays topological.
  // Jitter only pulls times back, and `end` sits a minute before now, so nothing is dated in the future
  // and a commit made during QA always lands on top.
  const end = Math.floor(now / 1000) - 60 - Math.floor(r() < 0.3 ? r() * 3600 : r() < 0.7 ? r() * 86400 * 7 : r() * 86400 * 120);
  const gap = Math.max(60, Math.floor((r() * 30 + 1) * 86400 / Math.max(1, size / 10)));
  order.forEach((c, i) => {
    c.time = end - (order.length - 1 - i) * gap - Math.floor(r() * gap * 0.5);
    repo.commits.set(c.sha, c);
  });
  repo.refs.push({ kind: "local", name: "main", sha: main }, ...tags);
  for (const b of branches) {
    const tip = b.tip ?? b.base;
    if (r() < 0.85) repo.refs.push({ kind: "local", name: b.name, sha: tip });
    if (r() < 0.5) repo.refs.push({ kind: "remote", name: `origin/${b.name}`, sha: tip });
  }
  return main;
}

// Mostly GitHub, with GitLab, Bitbucket, a self-hosted host and some repos with no remote page (a Korean name has
// no ASCII slug, as a local-only repo would).
function webUrlFor(i: number, name: string): string | undefined {
  if (!/^[a-z0-9-]+$/.test(name) || i % 9 === 8) return undefined;
  if (i % 7 === 3) return `https://gitlab.com/qa-group/platform/${name}`;
  if (i % 7 === 5) return `https://bitbucket.org/qa-team/${name}`;
  if (i % 11 === 4) return `https://git.example.com/qa/${name}`;
  return `https://github.com/qa-org/${name}`;
}

function synthRepo(i: number, seed: number, now: number, root: string): MockRepo {
  const name = repoName(i);
  const repo = emptyRepo(name, root);
  repo.info = placeRepo(i, name, root);
  if (i === 0) return repo;
  const r = rng(seed * 1_000_003 + i * 7919);
  if (i === 2) {
    repo.error = "fatal: bad object HEAD (QA 픽스처: 손상된 레포)";
    return repo;
  }
  const big = isBigIndex(i);
  const size = big ? 220 : 5 + Math.floor(r() * 70);
  const main = grow(repo, r, size, big ? 7 : 1 + Math.floor(r() * 3), now);
  const shape = r();
  if (shape < 0.15) {
    // Ahead: origin/main a couple of commits back.
    const back = repo.commits.get(main)!.parents[0] ?? main;
    repo.refs.push({ kind: "remote", name: "origin/main", sha: back });
  } else if (shape < 0.3) {
    // Behind: someone pushed commits we have fetched but not pulled.
    let tip = main;
    const last = repo.commits.get(main)!.time;
    // At most a minute apart and never past now: `end` leaves at least 60s of room after the local tip.
    const step = Math.max(1, Math.min(60, Math.floor((Math.floor(now / 1000) - 1 - last) / 4)));
    for (let k = 0; k < 1 + Math.floor(r() * 3); k++) {
      const sha = hex40(`${repo.info.path}:remote:${k}`);
      repo.commits.set(sha, { sha, parents: [tip], author: "이서연", email: "seoyeon@example.com", time: last + step * (k + 1), subject: `원격 전용 커밋 ${k + 1}` });
      tip = sha;
    }
    repo.refs.push({ kind: "remote", name: "origin/main", sha: tip });
  } else if (shape < 0.9) {
    repo.refs.push({ kind: "remote", name: "origin/main", sha: main });
  }
  const locals = repo.refs.filter((x) => x.kind === "local");
  const onFeature = r() < 0.25 && locals.length > 1;
  const headRef = onFeature ? locals[1 + Math.floor(r() * (locals.length - 1))] : locals[0];
  repo.branch = headRef.name;
  repo.head = headRef.sha;
  if (i === 1) {
    const chain: string[] = [];
    for (let c = repo.commits.get(main); c && chain.length < 6; c = repo.commits.get(c.parents[0])) chain.push(c.sha);
    repo.branch = null;
    repo.head = chain[chain.length - 1];
  }
  repo.uncommitted = r() < 0.35 ? 1 + Math.floor(r() * 15) : 0;
  if (i % 6 === 4) repo.stashes = 1 + (i % 4);
  repo.webUrl = webUrlFor(i, name);
  repo.webRemote = "origin";
  // Half the clones carry origin/HEAD; the rest leave the UI to guess main/master.
  if (repo.refs.some((x) => x.name === "origin/main") && i % 2 === 0) repo.defaultBranch = "main";
  return repo;
}

export function generateRepos({ count = DEFAULT_REPO_COUNT, seed = 1, now = Date.now() }: SynthOptions = {}): MockRepo[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => synthRepo(i, seed, now, SYNTH_ROOT));
}

export interface SnapshotRepo {
  path: string;
  name: string;
  log: RepoLog | null;
  error?: string;
}

export interface Snapshot {
  version: 1;
  root: string;
  createdAt: string;
  repos: SnapshotRepo[];
}

export function fromSnapshot(snap: Snapshot): MockRepo[] {
  return snap.repos.map((s) => {
    const repo = emptyRepo(s.name, "");
    repo.info = { path: s.path, name: s.name, kind: "repo", linkedTo: null };
    if (!s.log) {
      repo.error = s.error ?? "스냅샷에 로그가 없습니다";
      return repo;
    }
    const { commits, head, branch, uncommitted, ahead, behind, webUrl, webRemote, defaultBranch, stashes } = s.log;
    for (const { refs, ...c } of commits) {
      repo.commits.set(c.sha, c);
      for (const ref of refs) repo.refs.push({ name: ref.name, kind: ref.kind, sha: c.sha });
    }
    repo.gitOrder = new Map(commits.map((c, i) => [c.sha, i]));
    Object.assign(repo, { head, branch, uncommitted, webUrl, webRemote, defaultBranch, stashes, aheadBehind: ahead === null || behind === null ? null : [ahead, behind] });
    return repo;
  });
}
