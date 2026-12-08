import { Channel, invoke } from "@tauri-apps/api/core";

export type DiagramTool = "oc-diagram" | "archify";

export interface DiagramMeta {
  id: string;
  repoPath: string;
  title: string;
  /** The Archify type it was drawn as: workflow, sequence, architecture, … */
  kind: string;
  request: string;
  baseRef: string;
  baseSha: string;
  tool: DiagramTool;
  /** Epoch ms. */
  createdAt: number;
  durationMs: number;
  /** List-price equivalent of the run (claude's total_cost_usd); absent in diagrams made before Canopy recorded it. */
  costUsd?: number;
  numTurns?: number;
  /** Input tokens including cache reads and writes. */
  inputTokens?: number;
  outputTokens?: number;
  /** Absolute path of the stored diagram.html. */
  file: string;
}

/** Newest first; every repo's when `repoPath` is omitted. */
export const listDiagrams = (repoPath?: string) => invoke<DiagramMeta[]>("diagram_list", { repoPath: repoPath ?? null });

/** Commits `baseRef` has gained since the diagram was drawn; null when either side is unknown in the repo now. */
export const diagramStaleness = (d: Pick<DiagramMeta, "repoPath" | "baseRef" | "baseSha">) =>
  invoke<number | null>("diagram_staleness", { repoPath: d.repoPath, baseRef: d.baseRef, baseSha: d.baseSha });

export const renameDiagram = (id: string, title: string) => invoke<DiagramMeta>("diagram_rename", { id, title });

export const deleteDiagram = (id: string) => invoke<void>("diagram_delete", { id });

export const revealDiagram = (id: string) => invoke<void>("diagram_reveal", { id });

/** What the create panel's kind chips send; "auto" lets Claude choose. */
export const DIAGRAM_KINDS = ["auto", "workflow", "sequence", "architecture", "dataflow", "lifecycle", "erd", "tree"] as const;
export type DiagramKindHint = (typeof DIAGRAM_KINDS)[number];

export type DiagramStage = "prepare" | "read" | "draw" | "verify";
export type DiagramFailure = "limit" | "auth" | "timeout" | "cancelled" | "error";

export type DiagramEvent =
  /** How many jobs are ahead of this one, the running one included. */
  | { type: "queued"; position: number }
  | { type: "stage"; stage: DiagramStage }
  | { type: "log"; line: string }
  | { type: "done"; meta: DiagramMeta }
  | { type: "failed"; reason: DiagramFailure; message: string };

/** The global "diagram-job" event: every job's events, for the toolbar chip and for re-attaching after a reload. */
export const DIAGRAM_JOB_EVENT = "diagram-job";
export type DiagramJobEvent = DiagramEvent & { jobId: string };

export interface DiagramJob {
  jobId: string;
  repoPath: string;
  request: string;
  state: "running" | "queued";
  stage?: DiagramStage;
  position?: number;
  startedAt?: number;
}

export interface DiagramRequest {
  repoPath: string;
  request: string;
  kind: DiagramKindHint;
  baseRef: string;
}

/** Queues a run and returns its job id; `onEvent` hears this job until it is done, failed or the page reloads. */
export function createDiagram(req: DiagramRequest, onEvent: (e: DiagramEvent) => void) {
  const ch = new Channel<DiagramEvent>();
  ch.onmessage = onEvent;
  return invoke<string>("diagram_create", { ...req, onEvent: ch });
}

export const cancelDiagram = (jobId: string) => invoke<void>("diagram_cancel", { jobId });

/** The running job first, then the queue in order. */
export const diagramJobs = () => invoke<DiagramJob[]>("diagram_jobs");

/** Opens (or focuses) the diagram in its own window, which has no access to the app. */
export const openDiagram = (id: string) => invoke<void>("diagram_open", { id });
