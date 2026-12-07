import type { RepoLog } from "./git";

export type Filter = "all" | "fresh" | "week" | "dirty" | "unsynced";

const FILTERS: readonly Filter[] = ["all", "fresh", "week", "dirty", "unsynced"];

export const normalizeFilter = (v: unknown): Filter => (FILTERS.includes(v as Filter) ? (v as Filter) : "all");

export const isDirty = (log: RepoLog | null | undefined) => (log?.uncommitted ?? 0) > 0;

export const isUnsynced = (log: RepoLog | null | undefined) =>
  (log?.ahead ?? 0) > 0 || (log?.behind ?? 0) > 0 || (!!log?.hasRemote && log.unpushedBranches.length > 0);

// Inside the "new commits" filter the set of tiles is frozen when the filter is entered;
// tiles acknowledged since then stay (dimmed) until the filter is pressed again.
export function freshView(paths: string[], snapshot: string[] | null, freshCount: (p: string) => number) {
  const inView = snapshot ? new Set(snapshot) : null;
  return paths
    .filter((p) => (inView ? inView.has(p) : freshCount(p) > 0))
    .map((p) => ({ path: p, seen: freshCount(p) === 0 }));
}

const TIP_NAMES = 5;

export function unpushedTip(branches: string[], current: string | null, hasRemote: boolean) {
  // The current branch goes first so it is never cut off into "외 N개".
  const ordered = current && branches.includes(current) ? [current, ...branches.filter((b) => b !== current)] : branches;
  const names = ordered.slice(0, TIP_NAMES).map((b) => (b === current ? `${b} (현재)` : b)).join(", ")
    + (ordered.length > TIP_NAMES ? ` 외 ${ordered.length - TIP_NAMES}개` : "");
  const why = hasRemote ? "원격 추적 브랜치 없음" : "원격 저장소가 설정되지 않아 push·pull 필터에서는 제외";
  return `push된 적 없는 브랜치 ${branches.length}개: ${names} · ${why}`;
}
