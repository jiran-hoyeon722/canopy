export interface GraphInput {
  sha: string;
  parents: string[];
  virtual?: boolean;
}

export interface GraphRef {
  name: string;
  kind: "local" | "remote" | "tag";
  isHead: boolean;
}

export interface GraphCommit extends GraphInput {
  refs?: GraphRef[];
}

export interface GraphRow {
  lane: number;
  color: number;
  isMerge: boolean;
  name?: string;
}

export interface GraphEdge {
  fromRow: number;
  fromLane: number;
  toRow: number;
  toLane: number;
  color: number;
  // Part of the line from the uncommitted-changes row down to HEAD; drawn grey.
  virtual: boolean;
  name?: string;
  // The commit this lane segment is heading for.
  target: string;
  // True for the edge a row draws to its own parent; false for a lane passing by.
  parent: boolean;
}

export interface GraphLayout {
  rows: GraphRow[];
  edges: GraphEdge[];
  laneCount: number;
  // The rightmost lane each row draws in: its dot, and every edge reaching into it from the row above or below.
  rowLanes: number[];
  // Color of each line, keyed by the name of the commit that opened it; pass it back as `prior` to keep those colors.
  colors: Map<string, number>;
}

export interface LayoutOptions {
  // Branch each commit belongs to; names the lines and lets their colors survive refreshes.
  names?: Map<string, string>;
  // Colors lines had in earlier layouts of the same repo. They win; a newcomer steps around them.
  prior?: Map<string, number>;
}

// Default palette documented in Git Graph's settings (git-graph.graph.colours).
export const LANE_COLORS = [
  "#0085D9", "#D9008F", "#00D90A", "#D98500", "#A300D9", "#FF0000",
  "#00D9CC", "#E138E8", "#85D900", "#DC5B23", "#6F24D6", "#FFCC00",
];

// A CSS reference to the lane's themed color, so switching themes repaints every tile without a re-render.
export const laneColor = (i: number) => {
  const n = ((i % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length;
  return `var(--lane-${n}, ${LANE_COLORS[n]})`;
};

const freeLane = (lanes: (string | null)[], skip = -1) => {
  for (let i = 0; i < lanes.length; i++) if (lanes[i] == null && i !== skip) return i;
  return lanes.length;
};

// Commits must be newest first. Each lane holds the sha it is waiting for; edges always span one row.
// A commit takes the leftmost lane waiting for it, its first parent continues that lane, and every other lane
// stays where it is, so lines only bend in the row where they branch off or join.
export function layoutGraph(items: GraphInput[], opts: LayoutOptions = {}): GraphLayout {
  const names = opts.names ?? new Map<string, string>();
  const prior = opts.prior ?? new Map<string, number>();
  const colors = new Map<string, number>();
  const present = new Set(names.values());
  const reserved = new Set([...prior].filter(([n]) => present.has(n)).map(([, col]) => col));

  let lanes: (string | null)[] = [];
  const laneColor: number[] = [];
  const laneName: (string | undefined)[] = [];
  const laneVirtual: boolean[] = [];
  const rows: GraphRow[] = [];
  const edges: GraphEdge[] = [];
  let nextColor = 0;

  // Lines take colors in the order they open, as Git Graph does; a line seen in an earlier layout keeps its color.
  const open = (lane: number, sha: string, active: (string | null)[], virtual: boolean) => {
    const name = names.get(sha);
    const n = LANE_COLORS.length;
    let color = nextColor++ % n;
    const kept = name !== undefined && !colors.has(name) ? prior.get(name) : undefined;
    if (kept !== undefined) color = kept;
    else {
      const busy = new Set(active.flatMap((s, i) => (s != null && i !== lane ? [laneColor[i]] : [])));
      const avoid = (used: Set<number>) => {
        let c = color;
        for (let k = 0; k < n && used.has(c); k++) c = (c + 1) % n;
        return used.has(c) ? null : c;
      };
      // Colors other names kept from the last layout are skipped first, so a new line never borrows a color that one of them shows lower down.
      color = avoid(new Set([...busy, ...reserved])) ?? avoid(busy) ?? color;
    }
    if (name !== undefined && !colors.has(name)) colors.set(name, color);
    laneColor[lane] = color;
    laneName[lane] = name;
    laneVirtual[lane] = virtual;
  };

  items.forEach((c, r) => {
    const virtual = !!c.virtual;
    let lane = lanes.indexOf(c.sha);
    if (lane === -1) {
      lane = freeLane(lanes);
      open(lane, c.sha, lanes, virtual);
    } else laneVirtual[lane] = virtual;
    rows.push({ lane, color: laneColor[lane], isMerge: c.parents.length > 1, name: names.get(c.sha) });
    const carryColor = laneColor.slice();
    const carryName = laneName.slice();
    const carryVirtual = laneVirtual.slice();

    // Every lane waiting for c ends here; the ones right of c bend into it over the row above.
    const out = lanes.map((s) => (s === c.sha ? null : s));

    c.parents.forEach((p, k) => {
      let j: number;
      if (k === 0) {
        j = lane;
        out[j] = p;
      } else {
        j = out.indexOf(p);
        if (j === -1) {
          j = freeLane(out, lane);
          open(j, p, out, virtual);
          out[j] = p;
        }
      }
      edges.push({ fromRow: r, fromLane: lane, toRow: r + 1, toLane: j, color: laneColor[j], virtual, name: names.get(p) ?? laneName[j], target: p, parent: true });
    });

    lanes.forEach((s, i) => {
      if (s && s !== c.sha) edges.push({ fromRow: r, fromLane: i, toRow: r + 1, toLane: i, color: carryColor[i], virtual: !!carryVirtual[i], name: names.get(s) ?? carryName[i], target: s, parent: false });
    });

    while (out.length && out[out.length - 1] == null) out.pop();
    lanes = out;
  });

  let laneCount = 1;
  for (const e of edges) {
    const next = items[e.toRow];
    if (next && next.sha === e.target) e.toLane = rows[e.toRow].lane;
    laneCount = Math.max(laneCount, e.fromLane + 1, e.toLane + 1);
  }
  for (const row of rows) laneCount = Math.max(laneCount, row.lane + 1);
  const rowLanes = rows.map((r) => r.lane);
  for (const e of edges) {
    const m = Math.max(e.fromLane, e.toLane);
    if (m > rowLanes[e.fromRow]) rowLanes[e.fromRow] = m;
    if (e.toRow < rowLanes.length && m > rowLanes[e.toRow]) rowLanes[e.toRow] = m;
  }

  return { rows, edges, laneCount, rowLanes, colors };
}

const TRUNK_NAMES = ["main", "master"];

// main/master if the window holds it (local first, then a remote copy), otherwise the checked-out branch.
export function findTrunk(items: GraphCommit[]): { name: string; tip: string } | null {
  const find = (pred: (r: GraphRef) => boolean) => {
    for (const c of items) for (const r of c.refs ?? []) if (pred(r)) return { name: r.name, tip: c.sha };
    return null;
  };
  for (const n of TRUNK_NAMES) {
    const hit = find((r) => r.kind === "local" && r.name === n);
    if (hit) return hit;
  }
  for (const n of TRUNK_NAMES) {
    const hit = find((r) => r.kind === "remote" && r.name.slice(r.name.indexOf("/") + 1) === n);
    if (hit) return hit;
  }
  return find((r) => r.kind === "local" && r.isHead);
}

export function firstParentChain(items: GraphInput[], tip: string): Set<string> {
  const bySha = new Map(items.map((c) => [c.sha, c]));
  const chain = new Set<string>();
  let cur = bySha.get(tip);
  while (cur && !chain.has(cur.sha)) {
    chain.add(cur.sha);
    cur = cur.parents[0] ? bySha.get(cur.parents[0]) : undefined;
  }
  return chain;
}

// Each branch claims its first-parent chain down to where a more important branch already claimed it.
export function nameCommits(items: GraphCommit[], trunk: string | null = null): Map<string, string> {
  const bySha = new Map(items.map((c) => [c.sha, c]));
  const tips: { name: string; sha: string; rank: number }[] = [];
  const locals = new Set<string>();
  for (const c of items) for (const r of c.refs ?? []) if (r.kind === "local") locals.add(r.name);
  for (const c of items) {
    for (const r of c.refs ?? []) {
      if (r.kind === "tag") continue;
      const short = r.kind === "remote" ? r.name.slice(r.name.indexOf("/") + 1) : r.name;
      if (r.kind === "remote" && locals.has(short)) continue;
      const rank = r.name === trunk ? 0 : r.isHead ? 1 : r.kind === "local" ? 2 : 3;
      tips.push({ name: r.name, sha: c.sha, rank });
    }
  }
  tips.sort((a, b) => a.rank - b.rank);
  const names = new Map<string, string>();
  for (const t of tips) {
    let cur = bySha.get(t.sha);
    while (cur && !names.has(cur.sha)) {
      names.set(cur.sha, t.name);
      cur = cur.parents[0] ? bySha.get(cur.parents[0]) : undefined;
    }
  }
  return names;
}

// The full pipeline a tile uses: name commits by branch and lay them out in Git Graph's order.
export function layoutRepo(items: GraphCommit[], prior?: Map<string, number>): GraphLayout {
  const t = findTrunk(items);
  const names = nameCommits(items, t?.name ?? null);
  // The uncommitted-changes row opens HEAD's line, so it carries HEAD's branch name and color.
  const top = items[0];
  const headName = top?.virtual && top.parents[0] ? names.get(top.parents[0]) : undefined;
  if (headName !== undefined) names.set(top.sha, headName);
  return layoutGraph(items, { names, prior });
}

// Every commit reachable from `from` through parents, within the loaded window.
export function reachable(items: GraphInput[], from: string | null): Set<string> {
  const bySha = new Map(items.map((c) => [c.sha, c]));
  const out = new Set<string>();
  const stack = from && bySha.has(from) ? [from] : [];
  while (stack.length) {
    const sha = stack.pop()!;
    if (out.has(sha)) continue;
    out.add(sha);
    for (const p of bySha.get(sha)?.parents ?? []) if (bySha.has(p) && !out.has(p)) stack.push(p);
  }
  return out;
}

// Indexes of the edges that draw the history of `sha`: its parent edges, its ancestors' parent edges,
// and the lane stretches that carry them, but not a stretch above where the path joins a shared lane.
export function ancestorEdges(items: GraphInput[], edges: GraphEdge[], sha: string): Set<number> {
  const path = reachable(items, sha);
  const joinRow = new Map<string, number>();
  edges.forEach((e) => {
    if (!e.parent || !path.has(items[e.fromRow]?.sha)) return;
    if (!joinRow.has(e.target) || joinRow.get(e.target)! > e.fromRow) joinRow.set(e.target, e.fromRow);
  });
  const out = new Set<number>();
  edges.forEach((e, k) => {
    const joined = joinRow.get(e.target);
    if (joined === undefined) return;
    if (e.parent ? path.has(items[e.fromRow]?.sha) : joined < e.fromRow) out.add(k);
  });
  return out;
}

export interface MuteOptions {
  merges: boolean;
  nonAncestors: boolean;
}

// Rows drawn faint, opt-in like VS Code Git Graph's "Mute merge commits" / "Mute commits that are not ancestors of HEAD".
// HEAD itself never is, merge or not: it is the row users orient by. With HEAD outside the window, ancestry is unknown
// and nothing is muted for it.
export function faintRows(items: GraphInput[], head: string | null, mute: MuteOptions): Set<string> {
  const out = new Set<string>();
  if (!mute.merges && !mute.nonAncestors) return out;
  const fromHead = mute.nonAncestors ? reachable(items, head) : new Set<string>();
  for (const c of items) {
    if (c.virtual || c.sha === head) continue;
    if ((mute.merges && c.parents.length > 1) || (fromHead.size > 0 && !fromHead.has(c.sha))) out.add(c.sha);
  }
  return out;
}

export interface EdgeRun<T> {
  first: T;
  // Last row the run reaches; equals the first edge's toRow when nothing joined it.
  toRow: number;
}

// Edges span one row each, so a lane passing 100 rows is 100 edges. Straight edges that continue one another in the
// same lane with the same `style` join into one run, drawn as one path; a null style never joins.
export function straightRuns<T>(list: T[], edge: (t: T) => GraphEdge, style: (t: T) => string | null): EdgeRun<T>[] {
  const out: EdgeRun<T>[] = [];
  const open = new Map<string, EdgeRun<T>>();
  for (const t of list) {
    const e = edge(t);
    const s = e.fromLane === e.toLane ? style(t) : null;
    if (s === null) {
      out.push({ first: t, toRow: e.toRow });
      continue;
    }
    const id = `${e.fromLane}|${s}`;
    const run = open.get(id);
    if (run && run.toRow === e.fromRow) {
      run.toRow = e.toRow;
      continue;
    }
    const next = { first: t, toRow: e.toRow };
    open.set(id, next);
    out.push(next);
  }
  return out;
}

// The rightmost lane any row in [from, to] draws in; 0 for an empty range.
export function maxLaneIn(rowLanes: number[], from: number, to: number): number {
  let m = 0;
  for (let i = Math.max(0, from), end = Math.min(rowLanes.length - 1, to); i <= end; i++) if (rowLanes[i] > m) m = rowLanes[i];
  return m;
}
