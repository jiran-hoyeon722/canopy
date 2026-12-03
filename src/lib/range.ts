import { WORKTREE } from "./git";
import { reachable, type GraphInput } from "./graph";

// git's empty tree: the base for a range that starts at a root commit.
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface RangeDiff {
  // Older end of the range, shown as the range start.
  from: string;
  // Newer end of the range, shown as the range end.
  to: string;
  // What the diff runs against: the first parent of `from`, so `from` itself is included.
  base: string;
  // Commits the diff covers that are in the loaded window: reachable from `to` but not from `base`.
  shas: Set<string>;
}

// Shift-click range: both ends are included. Rows are newest first, so the larger index is the older end.
// Null when the older end is not an ancestor of the newer one (two branches): `from^..to` would then cover commits
// from neither pick, so the caller falls back to a two-point compare. Every commit between two ends of a real range is
// newer than `from` and so inside the loaded window, which makes this test exact.
export function rangeDiff(items: GraphInput[], a: string, b: string): RangeDiff | null {
  const ia = items.findIndex((c) => c.sha === a);
  const ib = items.findIndex((c) => c.sha === b);
  if (ia < 0 || ib < 0 || ia === ib) return null;
  const from = items[Math.max(ia, ib)];
  const to = items[Math.min(ia, ib)];
  if (from.sha === WORKTREE) return null;
  const fromTo = reachable(items, to.sha);
  if (!fromTo.has(from.sha)) return null;
  const base = from.parents[0] ?? EMPTY_TREE;
  const inBase = reachable(items, base);
  const shas = new Set<string>();
  for (const sha of fromTo) if (sha !== WORKTREE && !inBase.has(sha)) shas.add(sha);
  return { from: from.sha, to: to.sha, base, shas };
}
