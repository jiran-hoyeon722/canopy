import type { Commit, Identity } from "./git";

export interface ParsedQuery {
  text: string[];
  authors: string[];
  branches: string[];
  me: boolean;
  sinceS: number | null;
}

const UNIT_S: Record<string, number> = { h: 3600, d: 86400, w: 7 * 86400, m: 30 * 86400, y: 365 * 86400 };

export function parseSince(v: string): number | null {
  const m = /^(\d+)([hdwmy])$/i.exec(v.trim());
  return m ? Number(m[1]) * UNIT_S[m[2].toLowerCase()] : null;
}

const TOKEN = /(\w+):"([^"]*)"|(\w+):(\S+)|"([^"]*)"|(\S+)/g;

export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { text: [], authors: [], branches: [], me: false, sinceS: null };
  for (const m of q.matchAll(TOKEN)) {
    const key = (m[1] ?? m[3])?.toLowerCase();
    const val = (m[2] ?? m[4] ?? "").toLowerCase();
    const bare = (m[5] ?? m[6] ?? "").toLowerCase();
    if (key === "author" && val) out.authors.push(val);
    else if (key === "branch" && val) out.branches.push(val);
    else if (key === "since" && parseSince(val) !== null) out.sinceS = parseSince(val);
    else if (key) out.text.push(m[0].toLowerCase());
    else if (bare === "@me") out.me = true;
    else if (bare) out.text.push(bare);
  }
  return out;
}

export const isEmptyQuery = (p: ParsedQuery) => !p.text.length && !p.authors.length && !p.branches.length && !p.me && p.sinceS === null;

export const hasCommitFilters = (p: ParsedQuery) => p.authors.length > 0 || p.branches.length > 0 || p.me || p.sinceS !== null;

export interface MatchContext {
  nowS: number;
  identity?: Identity | null;
  // Branch each commit belongs to (graph.nameCommits); only needed for branch:.
  names?: Map<string, string>;
}

export function commitMatches(c: Commit, p: ParsedQuery, ctx: MatchContext): boolean {
  const subject = c.subject.toLowerCase();
  const sha = c.sha.toLowerCase();
  if (!p.text.every((t) => subject.includes(t) || sha.startsWith(t))) return false;
  const who = `${c.author} ${c.email}`.toLowerCase();
  if (!p.authors.every((a) => who.includes(a))) return false;
  if (p.me) {
    const email = ctx.identity?.email?.toLowerCase();
    const name = ctx.identity?.name?.toLowerCase();
    if (!((email && c.email.toLowerCase() === email) || (name && c.author.toLowerCase() === name))) return false;
  }
  if (p.sinceS !== null && c.time < ctx.nowS - p.sinceS) return false;
  if (p.branches.length) {
    const own = ctx.names?.get(c.sha)?.toLowerCase() ?? "";
    const refs = c.refs.map((r) => r.name.toLowerCase());
    if (!p.branches.every((b) => own.includes(b) || refs.some((r) => r.includes(b)))) return false;
  }
  return true;
}

export interface RepoMatch {
  shas: string[];
  nameHit: boolean;
}

export function matchRepo(name: string, commits: Commit[], p: ParsedQuery, ctx: MatchContext): RepoMatch {
  const n = name.toLowerCase();
  const nameHit = !hasCommitFilters(p) && p.text.length > 0 && p.text.every((t) => n.includes(t));
  return { shas: commits.filter((c) => commitMatches(c, p, ctx)).map((c) => c.sha), nameHit };
}

export interface MatchTarget {
  path: string;
  sha: string | null;
}

// Tiles in grid order, rows in graph order; a tile that matched only by name is one stop with no row.
export function matchTargets(order: string[], matches: Map<string, RepoMatch>): MatchTarget[] {
  const out: MatchTarget[] = [];
  for (const path of order) {
    const m = matches.get(path);
    if (!m) continue;
    if (m.shas.length) m.shas.forEach((sha) => out.push({ path, sha }));
    else if (m.nameHit) out.push({ path, sha: null });
  }
  return out;
}

export function stepIndex(cur: number, total: number, dir: 1 | -1) {
  if (total <= 0) return -1;
  if (cur < 0) return dir === 1 ? 0 : total - 1;
  return (cur + dir + total) % total;
}

// Non-overlapping [start, end) ranges of every term in text, case-insensitive.
export function highlightRanges(text: string, terms: string[]): [number, number][] {
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const t of terms) {
    if (!t) continue;
    for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + t.length)) ranges.push([i, i + t.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
