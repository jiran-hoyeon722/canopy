export interface GraphInput {
  sha: string;
  parents: string[];
  virtual?: boolean;
}

export interface GraphRow {
  lane: number;
  color: number;
  isMerge: boolean;
}

export interface GraphEdge {
  fromRow: number;
  fromLane: number;
  toRow: number;
  toLane: number;
  color: number;
  dashed: boolean;
}

export interface GraphLayout {
  rows: GraphRow[];
  edges: GraphEdge[];
  laneCount: number;
}

const freeLane = (lanes: (string | null)[]) => {
  const i = lanes.indexOf(null);
  return i === -1 ? lanes.length : i;
};

// Commits must be newest first. Each lane holds the sha it is waiting for; edges always span one row.
export function layoutGraph(items: GraphInput[]): GraphLayout {
  let lanes: (string | null)[] = [];
  const laneColor: number[] = [];
  const laneDashed: boolean[] = [];
  let nextColor = 0;
  const rows: GraphRow[] = [];
  const edges: (GraphEdge & { expect: string })[] = [];

  items.forEach((c, r) => {
    let lane = lanes.indexOf(c.sha);
    if (lane === -1) {
      lane = freeLane(lanes);
      laneColor[lane] = nextColor++;
    }
    rows.push({ lane, color: laneColor[lane], isMerge: c.parents.length > 1 });
    const carryColor = laneColor.slice();
    const carryDashed = laneDashed.slice();

    const carry = lanes.map((s) => (s === c.sha ? null : s));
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
          j = freeLane(out);
          laneColor[j] = nextColor++;
        }
        out[j] = p;
        laneDashed[j] = !!c.virtual;
      }
      edges.push({ fromRow: r, fromLane: lane, toRow: r + 1, toLane: j, color: laneColor[j], dashed: !!c.virtual, expect: p });
    });

    carry.forEach((s, i) => {
      if (s) edges.push({ fromRow: r, fromLane: i, toRow: r + 1, toLane: redirect.get(i) ?? i, color: carryColor[i], dashed: !!carryDashed[i], expect: s });
    });

    while (out.length && out[out.length - 1] == null) out.pop();
    lanes = out;
  });

  let laneCount = 1;
  for (const e of edges) {
    const next = items[e.toRow];
    if (next && next.sha === e.expect) e.toLane = rows[e.toRow].lane;
    laneCount = Math.max(laneCount, e.fromLane + 1, e.toLane + 1);
  }
  for (const row of rows) laneCount = Math.max(laneCount, row.lane + 1);

  return { rows, edges: edges.map(({ expect: _e, ...rest }) => rest), laneCount };
}

export const LANE_COLORS = ["#7AA2FF", "#F2A65A", "#4FD1A5", "#E58BC9", "#B9A3FF", "#E5C07B", "#6CD0E0", "#FF8A80"];

export const laneColor = (i: number) => LANE_COLORS[i % LANE_COLORS.length];
