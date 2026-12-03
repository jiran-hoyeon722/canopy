export type Filter = "all" | "fresh" | "week";

export const normalizeFilter = (v: unknown): Filter => (v === "fresh" || v === "week" ? v : "all");

// Inside the "new commits" filter the set of tiles is frozen when the filter is entered;
// tiles acknowledged since then stay (dimmed) until the filter is pressed again.
export function freshView(paths: string[], snapshot: string[] | null, freshCount: (p: string) => number) {
  const inView = snapshot ? new Set(snapshot) : null;
  return paths
    .filter((p) => (inView ? inView.has(p) : freshCount(p) > 0))
    .map((p) => ({ path: p, seen: freshCount(p) === 0 }));
}
