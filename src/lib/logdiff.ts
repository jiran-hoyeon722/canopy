import type { GitRef, RepoLog } from "./git";

// Equal keys mean the tile would render the same graph, so the state update can be skipped.
export function logKey(d: RepoLog | undefined): string {
  if (!d) return "";
  const refs = d.commits.map((c) => (c.refs.length ? `${c.sha}:${c.refs.map((r) => `${r.kind}/${r.name}${r.isHead ? "*" : ""}`).join(",")}` : "")).join(";");
  return [d.head, d.branch, d.fingerprint, d.uncommitted, d.ahead, d.behind, d.commits.length, d.commits[0]?.sha, refs].join("|");
}

export interface LogChange {
  added: string[];
  rewritten: boolean;
  branchFrom: string | null;
  movedRefs: string[];
}

export const DETACHED = "(분리된 HEAD)";

const refTargets = (d: RepoLog, key: (r: GitRef) => string = (r) => r.name) => {
  const m = new Map<string, string>();
  for (const c of d.commits) for (const r of c.refs) m.set(key(r), c.sha);
  return m;
};

const refId = (r: GitRef) => `${r.kind}/${r.name}`;

// Whether `sha` should still be in `next` if it were still reachable. Logs are a window (the newest N commits by date),
// so a commit older than the new window's oldest one may simply have scrolled out: a remote fast-forwarded by hundreds
// of commits, or a detached HEAD on an old tag. Those cannot be judged and are not called rewrites.
function judgeable(prev: RepoLog, next: RepoLog, sha: string) {
  const old = prev.commits.find((c) => c.sha === sha);
  if (!old) return false;
  const floor = next.commits.reduce((m, c) => Math.min(m, c.time), Infinity);
  return old.time >= floor;
}

// Presence in the log is not enough: the log spans every branch, remote and tag, so an amended pushed commit stays in it
// through origin/<branch>. Only the parent walk from the new tip tells a fast-forward from a rewrite.
function reaches(next: RepoLog, from: string, target: string) {
  const parents = new Map(next.commits.map((c) => [c.sha, c.parents]));
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const sha = stack.pop()!;
    if (sha === target) return true;
    if (seen.has(sha)) continue;
    seen.add(sha);
    stack.push(...(parents.get(sha) ?? []));
  }
  return false;
}

// A ref that still exists but no longer reaches the commit it pointed at was forced: force-push, rebase, amend, reset.
// A deleted branch is not a rewrite, so the plan's "old top sha is gone" test is applied per ref rather than to the log top.
function refRewritten(prev: RepoLog, next: RepoLog) {
  const before = refTargets(prev, refId);
  return [...refTargets(next, refId)].some(([id, sha]) => {
    const old = before.get(id);
    return old !== undefined && old !== sha && !reaches(next, sha, old) && judgeable(prev, next, old);
  });
}

export function diffLogs(prev: RepoLog, next: RepoLog): LogChange {
  const before = new Set(prev.commits.map((c) => c.sha));
  const added = next.commits.filter((c) => !before.has(c.sha)).map((c) => c.sha);
  const branchFrom = prev.branch !== next.branch ? prev.branch ?? DETACHED : null;
  // A checkout leaves the old HEAD behind on purpose (and `checkout main && branch -D feat` drops it): not a rewrite.
  // Only HEAD moving within the same branch to a commit that replaced the old one counts (amend, rebase, reset).
  const headRewritten =
    !branchFrom && !!prev.head && prev.head !== next.head && !(next.head && reaches(next, next.head, prev.head)) && judgeable(prev, next, prev.head);
  const rewritten = headRewritten || refRewritten(prev, next);
  const prevRefs = refTargets(prev);
  const movedRefs = [...refTargets(next)].filter(([name, sha]) => prevRefs.get(name) !== sha).map(([name]) => name);
  return { added, rewritten, branchFrom, movedRefs };
}

export const hasChange = (c: LogChange) => c.added.length > 0 || c.rewritten || !!c.branchFrom || c.movedRefs.length > 0;
