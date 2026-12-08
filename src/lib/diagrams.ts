import { invoke } from "@tauri-apps/api/core";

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

/** Opens (or focuses) the diagram in its own window, which has no access to the app. */
export const openDiagram = (id: string) => invoke<void>("diagram_open", { id });
