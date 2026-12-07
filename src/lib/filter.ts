import type { RepoLog } from "./git";

export type Filter = "all" | "fresh" | "week" | "dirty" | "unsynced";

const FILTERS: readonly Filter[] = ["all", "fresh", "week", "dirty", "unsynced"];

export const normalizeFilter = (v: unknown): Filter => (FILTERS.includes(v as Filter) ? (v as Filter) : "all");

export const isDirty = (log: RepoLog | null | undefined) => (log?.uncommitted ?? 0) > 0;

export const isUnsynced = (log: RepoLog | null | undefined) =>
  (log?.ahead ?? 0) > 0 || (log?.behind ?? 0) > 0 || (log?.unpushedBranches.length ?? 0) > 0;

// Inside the "new commits" filter the set of tiles is frozen when the filter is entered;
// tiles acknowledged since then stay (dimmed) until the filter is pressed again.
export function freshView(paths: string[], snapshot: string[] | null, freshCount: (p: string) => number) {
  const inView = snapshot ? new Set(snapshot) : null;
  return paths
    .filter((p) => (inView ? inView.has(p) : freshCount(p) > 0))
    .map((p) => ({ path: p, seen: freshCount(p) === 0 }));
}

const TIP_NAMES = 5;

export function unpushedTip(branches: string[], current: string | null) {
  const names = branches.slice(0, TIP_NAMES).join(", ") + (branches.length > TIP_NAMES ? ` 외 ${branches.length - TIP_NAMES}개` : "");
  const head = current && branches.includes(current) ? " · 현재 브랜치 포함" : "";
  return `push된 적 없는 브랜치 ${branches.length}개 (원격 추적 브랜치 없음)${head}: ${names}`;
}
