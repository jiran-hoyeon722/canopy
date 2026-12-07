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

// A commit's searchable text, lowercased once per log instead of on every keystroke.
interface CommitIndex {
  subject: string;
  sha: string;
  who?: string;
  author?: string;
  email?: string;
  refs?: string[];
}

const indexCommit = (c: Commit): CommitIndex => ({ subject: c.subject.toLowerCase(), sha: c.sha.toLowerCase() });

// Keyed by the commits array: a new log brings a new array, so a replaced log is indexed again and the old index is collected with it.
const indexes = new WeakMap<Commit[], CommitIndex[]>();

export function searchIndex(commits: Commit[]): CommitIndex[] {
  let idx = indexes.get(commits);
  if (!idx) {
    idx = commits.map(indexCommit);
    indexes.set(commits, idx);
  }
  return idx;
}

interface Prepared {
  p: ParsedQuery;
  ctx: MatchContext;
  email?: string;
  name?: string;
}

const prepare = (p: ParsedQuery, ctx: MatchContext): Prepared => ({
  p, ctx, email: ctx.identity?.email?.toLowerCase(), name: ctx.identity?.name?.toLowerCase(),
});

function matchIndexed(c: Commit, e: CommitIndex, { p, ctx, email, name }: Prepared): boolean {
  // A plain loop: this runs for every commit of every repo on each keystroke.
  for (const t of p.text) if (!e.subject.includes(t) && !e.sha.startsWith(t)) return false;
  if (p.authors.length) {
    const who = (e.who ??= `${c.author} ${c.email}`.toLowerCase());
    if (!p.authors.every((a) => who.includes(a))) return false;
  }
  if (p.me) {
    const mine = (email && (e.email ??= c.email.toLowerCase()) === email) || (name && (e.author ??= c.author.toLowerCase()) === name);
    if (!mine) return false;
  }
  if (p.sinceS !== null && c.time < ctx.nowS - p.sinceS) return false;
  if (p.branches.length) {
    const own = ctx.names?.get(c.sha)?.toLowerCase() ?? "";
    const refs = (e.refs ??= c.refs.map((r) => r.name.toLowerCase()));
    if (!p.branches.every((b) => own.includes(b) || refs.some((r) => r.includes(b)))) return false;
  }
  return true;
}

// One commit, indexed on the spot: a loop over a log goes through matchRepo, which reuses the cached index.
export function commitMatches(c: Commit, p: ParsedQuery, ctx: MatchContext): boolean {
  return matchIndexed(c, indexCommit(c), prepare(p, ctx));
}

export interface RepoMatch {
  shas: string[];
  nameHit: boolean;
}

export function matchRepo(name: string, commits: Commit[], p: ParsedQuery, ctx: MatchContext): RepoMatch {
  const n = name.toLowerCase();
  const nameHit = !hasCommitFilters(p) && p.text.length > 0 && p.text.every((t) => n.includes(t));
  const idx = searchIndex(commits);
  const q = prepare(p, ctx);
  const shas: string[] = [];
  for (let i = 0; i < commits.length; i++) if (matchIndexed(commits[i], idx[i], q)) shas.push(commits[i].sha);
  return { shas, nameHit };
}

const sameShas = (a: readonly string[], b: readonly string[]) => a === b || (a.length === b.length && a.every((s, i) => s === b[i]));

// What a tile is handed: the rows that matched and the words to mark in them.
export interface TileHits {
  shas: Set<string>;
  terms: string[];
}

// A keystroke that leaves a tile's rows and marked words as they were hands it the previous objects, so its memo holds.
export function keepUnchanged(prev: { m: RepoMatch; s: TileHits | null } | undefined, fresh: RepoMatch, terms: string[]) {
  const m = prev && prev.m.nameHit === fresh.nameHit && sameShas(prev.m.shas, fresh.shas) ? prev.m : fresh;
  const s: TileHits | null = !m.shas.length ? null
    : prev?.s && prev.m === m && sameShas(prev.s.terms, terms) ? prev.s
    : { shas: new Set(m.shas), terms };
  return { m, s };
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
