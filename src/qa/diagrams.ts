import type { Channel } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { DIAGRAM_JOB_EVENT, DIAGRAM_KINDS, type DiagramEvent, type DiagramFailure, type DiagramJob, type DiagramJobEvent, type DiagramMeta, type DiagramStage } from "../lib/diagrams";
import { hex40, reachable, type MockRepo } from "./model";

const STORE = "/Users/qa/Library/Application Support/dev.local.canopy/diagrams";
const HOUR = 3600_000;

type Args = Record<string, unknown>;

function tipOf(repo: MockRepo, name: string): string | null {
  if (name === "HEAD") return repo.head;
  return repo.refs.find((r) => r.name === name)?.sha ?? null;
}

/** What `git rev-list --count base..ref` would answer in the mock repo; null when either end is unknown. */
export function mockStaleness(repo: MockRepo | undefined, baseRef: string, baseSha: string): number | null {
  const tip = repo && tipOf(repo, baseRef);
  if (!repo || !tip || !repo.commits.has(baseSha)) return null;
  const base = reachable(repo, [baseSha]);
  return [...reachable(repo, [tip])].filter((sha) => !base.has(sha)).length;
}

type Spend = Pick<DiagramMeta, "costUsd" | "numTurns" | "inputTokens" | "outputTokens">;

function meta(repo: MockRepo, n: number, fields: Pick<DiagramMeta, "title" | "kind" | "request" | "baseRef" | "baseSha" | "tool">, createdAt: number, spend: Spend = {}): DiagramMeta {
  const id = `${createdAt.toString(16).padStart(11, "0")}-${hex40(`${repo.info.path}:${n}`).slice(0, 8)}`;
  const file = `${STORE}/${hex40(repo.info.path).slice(0, 12)}/${id}/diagram.html`;
  return { id, repoPath: repo.info.path, durationMs: 240_000 + n * 37_000, createdAt, file, ...fields, ...spend };
}

/**
 * Four saved diagrams on the first two repos (by name) with an origin/main: in the first, one drawn 3 commits before
 * origin/main (stale) and one at its tip; in the second, one at the tip and one pinned to a ref that no longer exists.
 */
export function fixtureDiagrams(sorted: MockRepo[], now: number): DiagramMeta[] {
  const out: DiagramMeta[] = [];
  const withMain = sorted.filter((r) => !r.error && r.refs.some((x) => x.name === "origin/main"));
  const [first, second] = withMain;
  if (first) {
    const tip = tipOf(first, "origin/main")!;
    let back = tip;
    for (let k = 0; k < 3; k++) back = first.commits.get(back)?.parents[0] ?? back;
    out.push(
      meta(first, 1, { title: "로그인 요청이 서버까지 가는 흐름", kind: "sequence", request: "로그인 흐름 그려줘", baseRef: "origin/main", baseSha: back, tool: "archify" }, now - 30 * 24 * HOUR),
      meta(first, 2, { title: "모듈 구조와 의존 관계", kind: "architecture", request: "전체 구조", baseRef: "origin/main", baseSha: tip, tool: "archify" }, now - 2 * HOUR, { costUsd: 0.8412, numTurns: 38, inputTokens: 1_380_200, outputTokens: 9_100 }),
    );
  }
  if (second) {
    const tip = tipOf(second, "origin/main")!;
    out.push(
      meta(second, 1, { title: "메시지 전송 상태 전이", kind: "lifecycle", request: "메시지 상태 전이", baseRef: "origin/main", baseSha: tip, tool: "oc-diagram" }, now - 26 * HOUR, { costUsd: 1.27, numTurns: 52, inputTokens: 2_104_000, outputTokens: 14_800 }),
      meta(second, 2, { title: "옛 develop 기준 데이터 흐름", kind: "dataflow", request: "데이터 흐름", baseRef: "origin/develop", baseSha: hex40("gone"), tool: "oc-diagram" }, now - 60 * 24 * HOUR),
    );
  }
  return out;
}

export type DiagramFailReason = Extract<DiagramFailure, "limit" | "auth" | "timeout">;
export const DIAGRAM_FAIL_REASONS: DiagramFailReason[] = ["limit", "auth", "timeout"];

const FAIL_MESSAGES: Record<DiagramFailReason, string> = {
  limit: "Claude 사용량 한도에 도달했습니다. 오늘 15:00에 풀립니다",
  auth: "Claude Code 로그인이 필요합니다",
  timeout: "15분 안에 끝나지 않아 멈췄습니다",
};

export interface RunnerHooks {
  /** A failure __qa.diagramFail asked for; taken (and cleared) by the running or next job. */
  takeFailure?: () => DiagramFailReason | null;
  onAuthFailure?: () => void;
  /** A run ended other than by cancel: the real one has reported the account's limits by then. */
  onRunEnd?: () => void;
  broadcast?: (e: DiagramJobEvent) => void;
}

// What the running job does and when, in ms from its start: about six seconds from 준비 to done.
const SCRIPT: [number, DiagramEvent][] = [
  [800, { type: "stage", stage: "read" }],
  [800, { type: "log", line: "읽음 src/main.tsx" }],
  [1400, { type: "log", line: "읽음 src/api/client.ts" }],
  [2000, { type: "log", line: "읽음 src/store/session.ts" }],
  [2600, { type: "log", line: "검색 login" }],
  [3200, { type: "stage", stage: "draw" }],
  [3200, { type: "log", line: "다이어그램 작성" }],
  [4600, { type: "stage", stage: "verify" }],
  [4600, { type: "log", line: "검증 중" }],
];
const DONE_AT = 6000;

interface MockJob {
  jobId: string;
  repoPath: string;
  request: string;
  kind: string;
  baseRef: string;
  channel: Channel<DiagramEvent>;
  position: number;
  stage?: DiagramStage;
  startedAt?: number;
  timers: ReturnType<typeof setTimeout>[];
}

const uuid = () => {
  const h = hex40(`${Date.now()}:${Math.random()}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** One job at a time, the rest queued in order, like the Rust runner; each run walks SCRIPT and saves a diagram. */
function mockRunner(repos: () => MockRepo[], save: (meta: DiagramMeta) => void, hooks: RunnerHooks) {
  const queue: MockJob[] = [];
  let running: MockJob | null = null;
  const broadcast = hooks.broadcast ?? ((e: DiagramJobEvent) => void emit(DIAGRAM_JOB_EVENT, e).catch(() => {}));
  const send = (job: MockJob, e: DiagramEvent) => {
    job.channel.onmessage(e);
    broadcast({ ...e, jobId: job.jobId });
  };
  const renumber = () =>
    queue.forEach((job, i) => {
      const position = i + (running ? 1 : 0);
      if (job.position !== position) {
        job.position = position;
        send(job, { type: "queued", position });
      }
    });
  const finish = (job: MockJob, e: DiagramEvent) => {
    job.timers.forEach(clearTimeout);
    running = null;
    if (!(e.type === "failed" && e.reason === "cancelled")) hooks.onRunEnd?.();
    send(job, e);
    startNext();
  };
  const fail = (job: MockJob, reason: DiagramFailure, message: string) => finish(job, { type: "failed", reason, message });
  const checkFailure = (job: MockJob) => {
    const reason = hooks.takeFailure?.();
    if (!reason) return false;
    if (reason === "auth") hooks.onAuthFailure?.();
    fail(job, reason, FAIL_MESSAGES[reason]);
    return true;
  };
  const startNext = () => {
    const job = queue.shift();
    if (!job) return;
    running = job;
    job.startedAt = Date.now();
    job.stage = "prepare";
    renumber();
    send(job, { type: "stage", stage: "prepare" });
    const repo = repos().find((r) => r.info.path === job.repoPath);
    const baseSha = repo && (job.baseRef === "HEAD" ? repo.head : repo.refs.find((r) => r.name === job.baseRef)?.sha);
    if (!repo || !baseSha) {
      job.timers.push(setTimeout(() => fail(job, "error", `기준 코드 ${job.baseRef}를 이 저장소에서 찾지 못했습니다`), 400));
      return;
    }
    if (checkFailure(job)) return;
    for (const [at, e] of SCRIPT) {
      job.timers.push(
        setTimeout(() => {
          if (checkFailure(job)) return;
          if (e.type === "stage") job.stage = e.stage;
          send(job, e);
        }, at),
      );
    }
    job.timers.push(
      setTimeout(() => {
        if (checkFailure(job)) return;
        const createdAt = Date.now();
        const id = `${createdAt.toString(16).padStart(11, "0")}-${hex40(job.jobId).slice(0, 8)}`;
        const title = job.request.length > 40 ? `${job.request.slice(0, 40)}…` : job.request;
        const meta: DiagramMeta = {
          id, repoPath: job.repoPath, title, kind: job.kind === "auto" ? "architecture" : job.kind, request: job.request, baseRef: job.baseRef, baseSha,
          tool: "archify", createdAt, durationMs: createdAt - job.startedAt!, costUsd: 0.62, numTurns: 31, inputTokens: 412_000, outputTokens: 8_400, file: `${STORE}/${hex40(job.repoPath).slice(0, 12)}/${id}/diagram.html`,
        };
        save(meta);
        finish(job, { type: "done", meta: { ...meta } });
      }, DONE_AT),
    );
  };
  return {
    diagram_create: ({ repoPath, request, kind, baseRef, onEvent }: Args) => {
      if (!repos().some((r) => r.info.path === repoPath)) throw `git 레포가 아닙니다: ${String(repoPath)}`;
      const text = String(request ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (!text) throw "무엇을 그릴지 적어 주세요";
      const k = String(kind || "auto");
      if (!(DIAGRAM_KINDS as readonly string[]).includes(k)) throw `알 수 없는 다이어그램 종류: ${k}`;
      if (!baseRef || String(baseRef).startsWith("-")) throw `잘못된 기준 브랜치: ${String(baseRef)}`;
      const position = queue.length + (running ? 1 : 0);
      const job: MockJob = {
        jobId: uuid(), repoPath: String(repoPath), request: text.slice(0, 2000), kind: k, baseRef: String(baseRef),
        channel: onEvent as Channel<DiagramEvent>, position, timers: [],
      };
      queue.push(job);
      // After returning, like the Rust command: the id reaches the caller before (or as) the first events do.
      setTimeout(() => {
        if (queue.includes(job) && job.position > 0) send(job, { type: "queued", position: job.position });
        if (!running) startNext();
      }, 0);
      return job.jobId;
    },
    diagram_cancel: ({ jobId }: Args) => {
      const now = running;
      if (now && now.jobId === jobId) return void fail(now, "cancelled", "취소했습니다");
      const i = queue.findIndex((j) => j.jobId === jobId);
      if (i < 0) throw "진행 중인 작업이 아닙니다";
      const [job] = queue.splice(i, 1);
      send(job, { type: "failed", reason: "cancelled", message: "취소했습니다" });
      renumber();
    },
    diagram_jobs: (): DiagramJob[] => [
      ...(running ? [{ jobId: running.jobId, repoPath: running.repoPath, request: running.request, state: "running" as const, stage: running.stage, startedAt: running.startedAt }] : []),
      ...queue.map((j, i) => ({ jobId: j.jobId, repoPath: j.repoPath, request: j.request, state: "queued" as const, position: i + (running ? 1 : 0) })),
    ],
  };
}

export function diagramHandlers(repos: () => MockRepo[], now = Date.now(), hooks: RunnerHooks = {}) {
  let store: DiagramMeta[] | null = null;
  const all = () => (store ??= fixtureDiagrams(repos(), now));
  const find = (id: unknown) => {
    const d = all().find((x) => x.id === id);
    if (!d) throw "다이어그램을 찾지 못했습니다";
    return d;
  };
  return {
    diagram_list: ({ repoPath }: Args) =>
      all()
        .filter((d) => repoPath == null || d.repoPath === repoPath)
        .sort((a, b) => b.createdAt - a.createdAt),
    diagram_staleness: ({ repoPath, baseRef, baseSha }: Args) =>
      mockStaleness(repos().find((r) => r.info.path === repoPath), String(baseRef), String(baseSha)),
    diagram_rename: ({ id, title }: Args) => {
      const d = find(id);
      const t = String(title).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (!t) throw "제목이 비어 있습니다";
      d.title = t.slice(0, 120);
      return { ...d };
    },
    diagram_delete: ({ id }: Args) => {
      find(id);
      store = all().filter((d) => d.id !== id);
    },
    diagram_reveal: ({ id }: Args) => console.info(`[qa] Finder에서 보기: ${find(id).file}`),
    diagram_open: ({ id }: Args) => {
      const d = find(id);
      console.info(`[qa] 다이어그램 창 열기: ${d.repoPath.split("/").pop()} — ${d.title}`);
    },
    ...mockRunner(repos, (meta) => void all().unshift(meta), hooks),
  };
}
