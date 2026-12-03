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
  dashed: boolean;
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
  // Color each named branch got; pass it back as `prior` on the next layout to keep those colors.
  colors: Map<string, number>;
}

export interface LayoutOptions {
  // First-parent chain kept on lane 0.
  trunk?: Set<string>;
  // Branch each commit belongs to; decides the lane color so it survives refreshes.
  names?: Map<string, string>;
  // Colors branches had in earlier layouts of the same repo. They win over a clash, so a newcomer shifts instead.
  prior?: Map<string, number>;
}

// Git Graph's default hues, lightened until every one reads at 4.5:1 on the tile background.
export const LANE_COLORS = [
  "#4DA8FF", "#FF6CC4", "#3EDB6A", "#F0A040", "#C98BFF", "#FF7A7A",
  "#2ED6CB", "#EA8BEF", "#A8D94A", "#F2885A", "#9C8CFF", "#F5D04A",
];

// A CSS reference to the lane's themed color, so switching themes repaints every tile without a re-render.
export const laneColor = (i: number) => {
  const n = ((i % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length;
  return `var(--lane-${n}, ${LANE_COLORS[n]})`;
};

export function hashColor(key: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % LANE_COLORS.length;
}

const freeLane = (lanes: (string | null)[], from: number) => {
  for (let i = from; i < lanes.length; i++) if (lanes[i] == null) return i;
  return Math.max(lanes.length, from);
};

// Commits must be newest first. Each lane holds the sha it is waiting for; edges always span one row.
export function layoutGraph(items: GraphInput[], opts: LayoutOptions = {}): GraphLayout {
  const trunk = opts.trunk ?? new Set<string>();
  const names = opts.names ?? new Map<string, string>();
  const prior = opts.prior ?? new Map<string, number>();
  const colors = new Map<string, number>();
  const present = new Set(names.values());
  const reserved = new Set([...prior].filter(([n]) => present.has(n)).map(([, col]) => col));
  let lastTrunkRow = -1;
  items.forEach((c, r) => {
    if (trunk.has(c.sha)) lastTrunkRow = r;
  });

  let lanes: (string | null)[] = [];
  const laneColor: number[] = [];
  const laneName: (string | undefined)[] = [];
  const laneDashed: boolean[] = [];
  const rows: GraphRow[] = [];
  const edges: GraphEdge[] = [];

  // Same branch, same color across refreshes. A branch seen before keeps its color; a new one avoids colors on screen right now.
  const open = (lane: number, key: string, active: (string | null)[]) => {
    const name = names.get(key);
    let color = name !== undefined ? colors.get(name) ?? prior.get(name) : undefined;
    if (color === undefined) {
      const used = new Set(active.map((s, i) => (s != null && i !== lane ? laneColor[i] : -1)));
      reserved.forEach((col) => used.add(col));
      color = hashColor(name ?? key);
      for (let k = 0; k < LANE_COLORS.length && used.has(color); k++) color = (color + 1) % LANE_COLORS.length;
    }
    if (name !== undefined) colors.set(name, color);
    laneColor[lane] = color;
    laneName[lane] = name;
  };

  items.forEach((c, r) => {
    const reserve = r <= lastTrunkRow ? 1 : 0;
    const onTrunk = trunk.has(c.sha);
    let lane = onTrunk ? 0 : lanes.indexOf(c.sha);
    if (onTrunk ? lanes[0] !== c.sha : lane === -1) {
      if (!onTrunk) lane = freeLane(lanes, reserve);
      open(lane, c.sha, lanes);
    }
    rows.push({ lane, color: laneColor[lane], isMerge: c.parents.length > 1, name: names.get(c.sha) });
    const carryColor = laneColor.slice();
    const carryName = laneName.slice();
    const carryDashed = laneDashed.slice();

    const carry = lanes.map((s) => (s === c.sha ? null : s));
    if (onTrunk) carry[0] = null;
    const out = carry.slice();
    const redirect = new Map<number, number>();

    c.parents.forEach((p, k) => {
      let j = out.indexOf(p);
      // A first parent already awaited further right is pulled back into this lane, so history leans left.
      if (k === 0 && j > lane) {
        redirect.set(j, lane);
        out[j] = null;
        j = -1;
      }
      if (j === -1) {
        if (k === 0 && out[lane] == null) {
          j = lane;
        } else {
          j = freeLane(out, reserve);
          open(j, p, out);
        }
        out[j] = p;
        laneDashed[j] = !!c.virtual;
      }
      edges.push({ fromRow: r, fromLane: lane, toRow: r + 1, toLane: j, color: laneColor[j], dashed: !!c.virtual, name: laneName[j], target: p, parent: true });
    });

    carry.forEach((s, i) => {
      if (s) edges.push({ fromRow: r, fromLane: i, toRow: r + 1, toLane: redirect.get(i) ?? i, color: carryColor[i], dashed: !!carryDashed[i], name: carryName[i], target: s, parent: false });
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

  return { rows, edges, laneCount, colors };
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

// The full pipeline a tile uses: pin the trunk to lane 0 and color lanes by branch name.
export function layoutRepo(items: GraphCommit[], prior?: Map<string, number>): GraphLayout {
  const t = findTrunk(items);
  const names = nameCommits(items, t?.name ?? null);
  if (!t) return layoutGraph(items, { names, prior });
  const trunk = firstParentChain(items, t.tip);
  // The uncommitted-changes row sits on top of HEAD; when HEAD is the trunk it belongs on lane 0 too.
  const top = items[0];
  if (top?.virtual && top.parents[0] === t.tip) {
    trunk.add(top.sha);
    names.set(top.sha, t.name);
  }
  return layoutGraph(items, { trunk, names, prior });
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
