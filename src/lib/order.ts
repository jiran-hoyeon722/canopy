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
