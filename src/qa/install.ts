import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { DEFAULT_REPO_COUNT, fromSnapshot, generateRepos, SYNTH_ROOT, type Snapshot } from "./fixtures";
import { DIAGRAM_FAIL_REASONS, type DiagramFailReason } from "./diagrams";
import { CLAUDE_STATES, createHandlers, dispatch, sortedRepos, USAGE_STATES, type ClaudeState, type UsageState, type World } from "./handlers";
import * as model from "./model";

const SNAPSHOT_URL = "/.qa/fixtures.json";
const UNWATCHED_KEY = "qa.unwatched";
const ROOT_KEY = "qa.root";

type Target = number | string;

async function loadSnapshot(): Promise<Snapshot | null> {
  try {
    const res = await fetch(SNAPSHOT_URL, { cache: "no-store" });
    if (!res.ok || !res.headers.get("content-type")?.includes("json")) return null;
    return (await res.json()) as Snapshot;
  } catch {
    return null;
  }
}

async function loadWorld(params: URLSearchParams): Promise<World> {
  const want = params.get("fixture");
  const n = Number(params.get("repos"));
  const count = Number.isInteger(n) && n >= 0 && params.has("repos") ? n : undefined;
  const snap = want === "synthetic" ? null : await loadSnapshot();
  if (want === "real" && !snap) console.warn(`[qa] ${SNAPSHOT_URL} 이 없어 합성 픽스처를 씁니다. pnpm qa:snapshot <폴더> 로 만드세요.`);
  const unwatched = JSON.parse(sessionStorage.getItem(UNWATCHED_KEY) ?? "[]") as string[];
  const u = params.get("update");
  const update = u === "new" || u === "fail" ? u : "none";
  const c = params.get("claude") as ClaudeState | null;
  const claude = c && CLAUDE_STATES.includes(c) ? c : "ready";
  const us = params.get("usage") as UsageState | null;
  const usage = us && USAGE_STATES.includes(us) ? us : "normal";
  if (snap) {
    const repos = fromSnapshot(snap);
    return { kind: "real", root: snap.root, repos: count === undefined ? repos : repos.slice(0, count), unwatched, update, claude, usage };
  }
  return { kind: "synthetic", root: SYNTH_ROOT, repos: generateRepos({ count: count ?? DEFAULT_REPO_COUNT }), unwatched, update, claude, usage };
}

// Port 1430 has its own localStorage, so the desktop app's settings never leak in. Switching fixtures swaps the
// previous fixture's root for this one; within one fixture a root the user removed stays removed.
function seedStorage(root: string, params: URLSearchParams) {
  if (params.get("empty") === "1") {
    localStorage.setItem("rgb.roots", "[]");
    localStorage.removeItem(ROOT_KEY);
    return;
  }
  const prev = localStorage.getItem(ROOT_KEY);
  if (prev === root) return;
  const roots = (JSON.parse(localStorage.getItem("rgb.roots") ?? "[]") as string[]).filter((r) => r !== prev && r !== root);
  localStorage.setItem("rgb.roots", JSON.stringify([...roots, root]));
  localStorage.setItem(ROOT_KEY, root);
}

function qaApi(world: World) {
  const find = (t: Target) => {
    const list = sortedRepos(world);
    const repo = typeof t === "number" ? list[t] : list.find((r) => r.info.path === t || r.info.name === t);
    if (!repo) throw new Error(`[qa] 레포를 찾지 못했습니다: ${t} (__qa.repos()로 목록 확인)`);
    return repo;
  };
  const changed = (event: string, ...paths: string[]) => emit(event, paths);
  return {
    repos: () => {
      const rows = sortedRepos(world).map((r, index) => ({ index, name: r.info.name, branch: r.branch, commits: r.commits.size, uncommitted: r.uncommitted, error: r.error ?? "" }));
      console.table(rows);
      return rows;
    },
    newCommit: (t: Target, subject?: string) => {
      const repo = find(t);
      const sha = model.newCommit(repo, Date.now(), subject);
      changed("repo-changed", repo.info.path);
      changed("repo-status-changed", repo.info.path);
      return { path: repo.info.path, sha };
    },
    moveBranch: (t: Target, branch?: string, toSha?: string) => {
      const repo = find(t);
      const res = model.moveBranch(repo, branch, toSha);
      changed("repo-changed", repo.info.path);
      return { path: repo.info.path, ...res };
    },
    checkout: (t: Target, branch?: string) => {
      const repo = find(t);
      const res = model.checkout(repo, branch);
      changed("repo-changed", repo.info.path);
      return { path: repo.info.path, ...res };
    },
    rewriteHistory: (t: Target, count?: number) => {
      const repo = find(t);
      const res = model.rewriteHistory(repo, count);
      changed("repo-changed", repo.info.path);
      return { path: repo.info.path, ...res };
    },
    fetchUpdate: (t: Target, count?: number) => {
      const repo = find(t);
      const res = model.fetchUpdate(repo, Date.now(), count);
      changed("repo-remote-changed", repo.info.path);
      return { path: repo.info.path, ...res };
    },
    // Stands in for `git stash` / `git stash drop`, which move refs/stash and reach the app as a refs change.
    stashes: (t: Target, count: number) => {
      const repo = find(t);
      repo.stashes = Math.max(0, count);
      changed("repo-changed", repo.info.path);
      return { path: repo.info.path, stashes: repo.stashes };
    },
    // Sticky until cleared with null: the next fetch of this repo (timer or Fetch button) fails with the message.
    fetchError: (t: Target, message: string | null = "fatal: unable to access 'https://example.com/repo.git/': Could not resolve host (QA)") => {
      const repo = find(t);
      repo.fetchError = message ?? undefined;
      return { path: repo.info.path, fetchError: repo.fetchError ?? null };
    },
    // Sticky until cleared with null: every read of this repo (log, diff, fetch) fails with the message.
    logError: (t: Target, message: string | null = "git이 20초 안에 응답하지 않았습니다") => {
      const repo = find(t);
      repo.error = message ?? undefined;
      changed("repo-changed", repo.info.path);
      return { path: repo.info.path, error: repo.error ?? null };
    },
    // The app re-checks Claude Code when its window regains focus, so this fires a focus after switching.
    claudeState: (state: ClaudeState = "ready") => {
      if (!CLAUDE_STATES.includes(state)) throw new Error(`[qa] claudeState: ${CLAUDE_STATES.join(" | ")}`);
      world.claude = state;
      window.dispatchEvent(new Event("focus"));
      return state;
    },
    // What the usage strip shows; the page reads it again when the window regains focus.
    usage: (state: UsageState = "normal") => {
      if (!USAGE_STATES.includes(state)) throw new Error(`[qa] usage: ${USAGE_STATES.join(" | ")}`);
      world.usage = state;
      world.usageAt = Date.now() - 12 * 60_000;
      window.dispatchEvent(new Event("focus"));
      return state;
    },
    // The running diagram job fails this way at its next step (or the next job, if none is running).
    diagramFail: (reason: DiagramFailReason = "limit") => {
      if (!DIAGRAM_FAIL_REASONS.includes(reason)) throw new Error(`[qa] diagramFail: ${DIAGRAM_FAIL_REASONS.join(" | ")}`);
      world.diagramFail = reason;
      return reason;
    },
    // The app only asks watch_repos when the repo list changes, so this stores the list for the tab and reloads.
    unwatched: (targets: Target[] | "all" = "all") => {
      const paths = targets === "all" ? world.repos.map((r) => r.info.path) : targets.map((t) => find(t).info.path);
      sessionStorage.setItem(UNWATCHED_KEY, JSON.stringify(paths));
      location.reload();
      return paths;
    },
  };
}

export type QaApi = ReturnType<typeof qaApi>;

declare global {
  interface Window {
    __qa?: QaApi;
  }
}

export async function installQaMocks() {
  const params = new URLSearchParams(location.search);
  const world = await loadWorld(params);
  seedStorage(world.root, params);
  const handlers = createHandlers(world);
  mockWindows("main");
  mockIPC((cmd, args) => dispatch(handlers, cmd, args), { shouldMockEvents: true });
  window.__qa = qaApi(world);
  console.info(`[qa] QA 모드: ${world.kind} 픽스처, 레포 ${world.repos.length}개, 루트 ${world.root}. window.__qa 로 이벤트를 흉내 낼 수 있습니다.`);
}
