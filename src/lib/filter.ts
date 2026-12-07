import type { RepoLog } from "./git";

export type Filter = "all" | "fresh" | "week" | "dirty" | "unsynced";

const FILTERS: readonly Filter[] = ["all", "fresh", "week", "dirty", "unsynced"];

export const normalizeFilter = (v: unknown): Filter => (FILTERS.includes(v as Filter) ? (v as Filter) : "all");

export const isDirty = (log: RepoLog | null | undefined) => (log?.uncommitted ?? 0) > 0;

export const isUnsynced = (log: RepoLog | null | undefined) => (log?.ahead ?? 0) > 0 || (log?.behind ?? 0) > 0;

// Inside the "new commits" filter the set of tiles is frozen when the filter is entered;
// tiles acknowledged since then stay (dimmed) until the filter is pressed again.
export function freshView(paths: string[], snapshot: string[] | null, freshCount: (p: string) => number) {
  const inView = snapshot ? new Set(snapshot) : null;
  return paths
    .filter((p) => (inView ? inView.has(p) : freshCount(p) > 0))
    .map((p) => ({ path: p, seen: freshCount(p) === 0 }));
}
