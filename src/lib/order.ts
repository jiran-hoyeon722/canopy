import type { RepoInfo } from "./git";

export type SortMode = "recent" | "name" | "custom";

export function sortPaths(repos: RepoInfo[], lastTime: (path: string) => number, mode: SortMode): string[] {
  const list = repos.slice();
  if (mode === "name") list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  else list.sort((a, b) => lastTime(b.path) - lastTime(a.path));
  return list.map((r) => r.path);
}

// Keeps the snapshot order; repos found after the snapshot go to the end instead of reshuffling the grid.
export function applyOrder(order: string[], repos: RepoInfo[]): RepoInfo[] {
  const byPath = new Map(repos.map((r) => [r.path, r]));
  const out: RepoInfo[] = [];
  for (const p of order) {
    const r = byPath.get(p);
    if (r) {
      out.push(r);
      byPath.delete(p);
    }
  }
  return out.concat([...byPath.values()]);
}

// The order the board opens with, taken before the first sync has read every log so the tiles never reshuffle when
// it ends: a loaded log's newest commit, else the time remembered from the last session. Sorting by recency waits
// (null) while a repo has neither, unless `force` (the wait ran out); a missing time then sorts last.
export function openingOrder(
  repos: RepoInfo[],
  mode: SortMode,
  logTime: (path: string) => number | undefined,
  saved: Record<string, number>,
  force = false,
): string[] | null {
  const time = (p: string) => logTime(p) ?? saved[p];
  if (mode === "recent" && !force && repos.some((r) => time(r.path) === undefined)) return null;
  return sortPaths(repos, (p) => time(p) ?? 0, mode);
}

// The newest commit time of each repo whose log is loaded, for the next session's opening order.
export function rememberTimes(repos: RepoInfo[], logTime: (path: string) => number | undefined, saved: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of repos) {
    const t = logTime(r.path) ?? saved[r.path];
    if (t !== undefined) out[r.path] = t;
  }
  return out;
}

export const normalizeTimes = (v: unknown): Record<string, number> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1])));
};
