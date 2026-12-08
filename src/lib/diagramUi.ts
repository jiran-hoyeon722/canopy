import type { ClaudeStatus } from "./claude";
import { DIAGRAM_KINDS, type DiagramEvent, type DiagramFailure, type DiagramJob, type DiagramKindHint, type DiagramMeta, type DiagramRequest, type DiagramStage } from "./diagrams";
import type { RepoLog } from "./git";

/** The one setup step that needs doing now, in checklist order; "ready" once nothing does. */
export type GateStep = "checking" | "cli" | "login" | "skill" | "ready";

// Same rule as the backend's `ready`: an unknown login does not lock the feature (a run that hits auth reports it).
export function gateStep(s: ClaudeStatus | null): GateStep {
  if (!s) return "checking";
  if (!s.cli.found) return "cli";
  if (s.login === "missing") return "login";
  if (!s.skills.archify) return "skill";
  return "ready";
}

export const KIND_LABELS: Record<DiagramKindHint, string> = {
  auto: "자동", workflow: "흐름", sequence: "호출 순서", architecture: "구조", dataflow: "데이터", lifecycle: "상태", erd: "테이블", tree: "폴더 트리",
};

// Archify can also choose types the chips do not offer.
const MORE_KIND_LABELS: Record<string, string> = { class: "클래스", timeline: "타임라인", waterfall: "워터폴", explainer: "설명" };

export const kindLabel = (kind: string) => (KIND_LABELS as Record<string, string>)[kind] ?? MORE_KIND_LABELS[kind] ?? kind;

/** A saved diagram's kind as a create request takes it again; one the chips do not offer lets Claude choose. */
export const kindHint = (kind: string): DiagramKindHint => ((DIAGRAM_KINDS as readonly string[]).includes(kind) ? (kind as DiagramKindHint) : "auto");

export const SUGGESTIONS: { text: string; kind: DiagramKindHint }[] = [
  { text: "로그인부터 첫 화면까지 흐름", kind: "workflow" },
  { text: "주요 요청이 API와 서버를 거치는 호출 순서", kind: "sequence" },
  { text: "모듈 구조와 의존 관계", kind: "architecture" },
];

// Words that say "draw me" or name a diagram kind rather than what to draw; two requests sharing only "흐름" are not alike.
const FILLER = new Set([
  "그려", "그려줘", "그려주세요", "보여줘", "보여주세요", "다이어그램", "그림", "정리", "정리해줘", "좀", "어떻게", "전체",
  "흐름", "구조", "호출", "순서", "관계", "상태", "데이터", "the", "a", "of", "and", "flow",
]);
const JOSA = /(에서|까지|부터|으로|이랑|하고|에게|은|는|이|가|을|를|의|에|와|과|로|도|만)$/;

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    const t = raw.length > 2 ? raw.replace(JOSA, "") : raw;
    if (t && !FILLER.has(t) && !FILLER.has(raw)) out.add(t);
  }
  return out;
}

/** Shared tokens over the smaller side's count: a short request inside a longer title still counts as the same ask. */
export function overlap(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / Math.min(x.size, y.size);
}

export const SIMILAR_AT = 0.5;

/** The newest saved diagram of the repo whose title or request reads like `text`, if any. */
export function findSimilar(text: string, diagrams: DiagramMeta[], repoPath: string | null): DiagramMeta | null {
  if (!repoPath || !text.trim()) return null;
  const hits = diagrams.filter((d) => d.repoPath === repoPath && Math.max(overlap(text, d.title), overlap(text, d.request)) >= SIMILAR_AT);
  return hits.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
}

/** Local then remote branch names: from git's own list when the log carries it, else from the loaded commits' decorations. */
function branchNames(log: RepoLog): { local: string[]; remote: string[] } {
  const local = new Set<string>(), remote = new Set<string>();
  if (log.branches) {
    for (const n of log.branches.local) local.add(n);
    for (const n of log.branches.remote) remote.add(n);
  } else {
    for (const c of log.commits) for (const r of c.refs) {
      if (r.kind === "local") local.add(r.name);
      else if (r.kind === "remote" && !r.name.endsWith("/HEAD")) remote.add(r.name);
    }
  }
  if (log.branch) local.add(log.branch);
  return { local: [...local].sort(), remote: [...remote].sort() };
}

/** Local and remote branches, the default base first; tags and `<remote>/HEAD` left out. */
export function refOptions(log: RepoLog | undefined): string[] {
  if (!log) return [];
  const { local, remote } = branchNames(log);
  const base = chooseBaseRef(log);
  return [base, ...[...local, ...remote].filter((n) => n !== base)];
}

/** origin/develop when there is one, else what origin/HEAD points at, else the checked-out branch (HEAD when detached). */
export function chooseBaseRef(log: RepoLog | undefined): string {
  if (!log) return "HEAD";
  const names = new Set(log.branches ? [...log.branches.local, ...log.branches.remote] : log.commits.flatMap((c) => c.refs.map((r) => r.name)));
  if (names.has("origin/develop")) return "origin/develop";
  if (log.defaultBranch) {
    const remote = log.webRemote ?? "origin";
    const ref = `${remote}/${log.defaultBranch}`;
    if (names.has(ref) || remote === "origin") return ref;
  }
  return log.branch ?? "HEAD";
}

export type FreshTone = "ok" | "stale" | "unknown";

/** `n` as diagram_staleness answered it; undefined while it is still being asked. */
export function freshness(n: number | null | undefined): { label: string; tone: FreshTone } {
  if (n === undefined) return { label: "확인 중…", tone: "unknown" };
  if (n === null) return { label: "기준 브랜치를 찾지 못함", tone: "unknown" };
  if (n === 0) return { label: "최신", tone: "ok" };
  return { label: `그 뒤 커밋 ${n}개`, tone: "stale" };
}

export function formatDay(ms: number, now = Date.now()): string {
  const d = new Date(ms), n = new Date(now);
  const day = `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return d.getFullYear() === n.getFullYear() ? day : `${d.getFullYear()}년 ${day}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return m ? `${m}분${s % 60 ? ` ${s % 60}초` : ""}` : `${s}초`;
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// What the runner decides on its own (is_oc_repo); shown only as a hint of which skill will draw it.
export function isOcRepo(path: string): boolean {
  const m = /\/Documents\/Workspaces\/(.+)$/.exec(path.replace(/\/+$/, ""));
  if (!m) return false;
  const parts = m[1].split("/");
  if (parts[0] === "client" || parts[0] === "desktop") return parts.length === 1;
  return parts[0].startsWith("oc-survey-front") || parts[0].startsWith("oc-ui-kit");
}

export const STAGES: { id: DiagramStage; label: string }[] = [
  { id: "prepare", label: "준비" }, { id: "read", label: "코드 읽기" }, { id: "draw", label: "그리기" }, { id: "verify", label: "검증" },
];
const stageAt = (s: DiagramStage | undefined) => (s ? STAGES.findIndex((x) => x.id === s) : -1);

export type JobState = "queued" | "running" | "done" | "failed";

export interface JobView {
  jobId: string;
  repoPath: string;
  request: string;
  /** Left out for a job this page re-attached to: diagram_jobs does not say. */
  kind?: DiagramKindHint;
  baseRef?: string;
  state: JobState;
  position?: number;
  stage?: DiagramStage;
  startedAt?: number;
  endedAt?: number;
  logs: string[];
  meta?: DiagramMeta;
  reason?: DiagramFailure;
  message?: string;
}

const LOG_CAP = 500;

export const jobFromRequest = (jobId: string, req: DiagramRequest): JobView => ({
  jobId, repoPath: req.repoPath, request: req.request, kind: req.kind, baseRef: req.baseRef, state: "queued", logs: [],
});

export const jobFromInfo = (j: DiagramJob): JobView => ({
  jobId: j.jobId, repoPath: j.repoPath, request: j.request, state: j.state, position: j.position, stage: j.stage, startedAt: j.startedAt, logs: [],
});

// Stages only move forward: a late event for an earlier stage does not pull the bar back.
export function applyJobEvent(job: JobView, e: DiagramEvent, now = Date.now()): JobView {
  if (job.state === "done" || job.state === "failed") return job;
  switch (e.type) {
    case "queued":
      return { ...job, state: "queued", position: e.position };
    case "stage": {
      const stage = stageAt(e.stage) > stageAt(job.stage) ? e.stage : job.stage;
      return { ...job, state: "running", position: undefined, stage, startedAt: job.startedAt ?? now };
    }
    case "log":
      return { ...job, logs: [...job.logs, e.line].slice(-LOG_CAP) };
    case "done":
      return { ...job, state: "done", meta: e.meta, endedAt: now };
    case "failed":
      return { ...job, state: "failed", reason: e.reason, message: e.message, endedAt: now };
  }
}

export const activeJobs = (jobs: JobView[]) => jobs.filter((j) => j.state === "queued" || j.state === "running");

/** The toolbar chip while something is queued or running, naming the repo it opens: null when idle. */
export function chipLabel(jobs: JobView[], repoName: (path: string) => string): string | null {
  const active = activeJobs(jobs);
  const first = active.find((j) => j.state === "running") ?? active[0];
  if (!first) return null;
  const more = active.length > 1 ? ` 외 ${active.length - 1}` : "";
  return `다이어그램 ${first.state === "running" ? "만드는 중" : "대기"} · ${repoName(first.repoPath)}${more}`;
}

export type FailAction = "retry" | "login" | "edit";

/** `primary: false` for a limit: retrying right away would only hit it again. */
export function failureCopy(reason: DiagramFailure | undefined, message = ""): { title: string; body: string; action: FailAction; actionLabel: string; primary: boolean } {
  switch (reason) {
    case "limit":
      return { title: "사용 한도에 도달했습니다", body: "Claude 계정의 사용량이 다 찼습니다. 한도가 풀린 뒤 같은 요청으로 다시 시도할 수 있습니다.", action: "retry", actionLabel: "한도가 풀렸으면 다시 시도", primary: false };
    case "auth":
      return { title: "Claude Code 로그인이 필요합니다", body: "로그인이 풀려 그리지 못했습니다. 터미널에서 다시 로그인한 뒤 같은 요청으로 다시 시도하세요.", action: "login", actionLabel: "터미널에서 로그인", primary: true };
    case "timeout":
      return { title: "시간 안에 끝나지 않았습니다", body: "너무 넓은 범위를 그리려다 멈췄습니다. 요청을 한 가지 흐름이나 화면으로 좁혀 보세요.", action: "edit", actionLabel: "요청 고치기", primary: true };
    default:
      return { title: "만들지 못했습니다", body: message || "알 수 없는 오류로 멈췄습니다.", action: "retry", actionLabel: "다시 시도", primary: true };
  }
}

/** Whether the create panel may send: a repo is required (there is no whole-machine diagram) and so is the request. */
export const canCreate = (repoPath: string | null | undefined, text: string) => !!repoPath && text.trim().length > 0;
