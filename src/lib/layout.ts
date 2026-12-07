export type TileSize = "small" | "normal" | "large" | "wide";
export type DropSide = "before" | "after";

export const TILE_SIZES: { id: TileSize; label: string }[] = [
  { id: "small", label: "작게" },
  { id: "normal", label: "보통" },
  { id: "large", label: "크게" },
  { id: "wide", label: "넓게" },
];

const isSize = (v: unknown): v is TileSize => TILE_SIZES.some((s) => s.id === v);

export const sizeLabel = (size: TileSize) => TILE_SIZES.find((s) => s.id === size)!.label;

export function nextSize(size: TileSize): TileSize {
  const i = TILE_SIZES.findIndex((s) => s.id === size);
  return TILE_SIZES[(i + 1) % TILE_SIZES.length].id;
}

export function normalizeSizes(v: unknown): Record<string, TileSize> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, TileSize> = {};
  for (const [k, s] of Object.entries(v)) if (isSize(s) && s !== "normal") out[k] = s;
  return out;
}

export function normalizePaths(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : [];
}

// Packing: the grid's rows are PACK_UNIT px tall with no row gap, and usePackedGrid places each tile on them by its
// measured height (packTiles), so a short tile no longer leaves the rest of a tall row empty. Holes are filled densely,
// so the on-screen order can differ from the saved order that keyboard moves, [ ] navigation and the drop line follow.
// bodyRows is the commit rows the body shows.
export function tileSpan(size: TileSize, cols: number): { col: number; bodyRows: number } {
  switch (size) {
    case "small":
      return { col: 1, bodyRows: 4 };
    case "large":
      return { col: Math.min(2, cols), bodyRows: 27 };
    case "wide":
      return { col: cols, bodyRows: 12 };
    default:
      return { col: 1, bodyRows: 12 };
  }
}

export const PACK_UNIT = 4;
// A tile's height besides its body (header, column header row, border) at font scale 1; only a first guess before measuring.
export const TILE_CHROME = 101;
export const packSpan = (tileH: number, gap: number, unit = PACK_UNIT) => Math.max(1, Math.ceil((tileH + gap) / unit));

export interface PackItem {
  // Width in grid tracks, height in PACK_UNIT rows (gap included). A tile without a width of its own may be packed
  // anywhere from min to max tracks wide; one without them is always w wide.
  w: number;
  span: number;
  min?: number;
  max?: number;
}
export interface PackSlot {
  x: number;
  top: number;
  w: number;
}

// Each tile in order takes the topmost, then leftmost, place it fits, holes left by earlier tiles included (CSS grid's
// dense flow). Only the bottoms of placed tiles can be a new top, so that is all it tries. A custom width can leave a
// strip narrower than a column: a flexible tile narrows (down to its min) to fill a strip it doesn't fit, and widens
// (up to its max) over a leftover no later tile could ever fill, so widths that don't add up to the grid leave no holes.
export function packTiles(items: PackItem[], tracks: number): PackSlot[] {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
  const bounds = items.map(({ w, min, max }) => {
    const want = clamp(w, 1, tracks);
    return { want, lo: clamp(min ?? want, 1, want), hi: clamp(max ?? want, want, tracks) };
  });
  // The narrowest any later tile can get: a leftover below that stays empty, so the tile beside it takes it.
  // With no tile after it, a tile keeps its width.
  const later = bounds.map(() => 0);
  for (let i = bounds.length - 2, m = Infinity; i >= 0; i--) {
    m = Math.min(m, bounds[i + 1].lo);
    later[i] = m;
  }
  const placed: (PackSlot & { span: number })[] = [];
  const tops = new Set([0]);
  return items.map(({ span }, i) => {
    const { want, lo, hi } = bounds[i];
    let narrow: PackSlot | null = null;
    for (const top of [...tops].sort((a, b) => a - b)) {
      const busy = new Array<boolean>(tracks).fill(false);
      for (const p of placed) if (p.top < top + span && p.top + p.span > top) busy.fill(true, p.x, p.x + p.w);
      const runs: { x: number; len: number }[] = [];
      for (let x = 0, start = -1; x <= tracks; x++) {
        if (x < tracks && !busy[x]) {
          if (start < 0) start = x;
        } else if (start >= 0) {
          runs.push({ x: start, len: x - start });
          start = -1;
        }
      }
      const fits = runs.find((r) => r.len >= want);
      if (!fits) {
        const widest = runs.reduce<(typeof runs)[number] | null>((b, r) => (r.len >= lo && (!b || r.len > b.len) ? r : b), null);
        if (widest && !narrow) narrow = { x: widest.x, top, w: widest.len };
        continue;
      }
      // Narrowed only to fill a strip, not to hang below one: it may end at most a quarter of its height under where it
      // could start at full width (a narrow header that wraps is a little taller than the tile it sits beside).
      const rest = fits.len - want;
      const slot = narrow && narrow.top + span <= top + span / 4 ? narrow : { x: fits.x, top, w: rest > 0 && rest < later[i] && fits.len <= hi ? fits.len : want };
      placed.push({ ...slot, span });
      tops.add(slot.top + span);
      return slot;
    }
    throw new Error("unreachable: the lowest bottom always has a free row");
  });
}

// Keeps the packed columns but lets real heights move whatever sits below a tile in its tracks, so a tile growing or
// shrinking (detail panel, a banner, a header settling, a height drag) moves only the tiles under it, never one sideways.
// A tile keeps the slack it was packed with above it, so equal heights give back the packed layout.
export function restackTiles(slots: (PackItem & PackSlot)[], spans: number[]): number[] {
  const tops = slots.map((s) => s.top);
  const byTop = slots.map((_, i) => i).sort((a, b) => slots[a].top - slots[b].top || slots[a].x - slots[b].x);
  byTop.forEach((i, k) => {
    const a = slots[i];
    let packed = 0;
    let now = 0;
    for (const j of byTop.slice(0, k)) {
      const b = slots[j];
      if (b.top >= a.top || b.x >= a.x + a.w || a.x >= b.x + b.w) continue;
      packed = Math.max(packed, b.top + b.span);
      now = Math.max(now, tops[j] + spans[j]);
    }
    tops[i] = now + a.top - packed;
  });
  return tops;
}

export const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((p, i) => p === b[i]);

// Writes `next` into the saved list without dropping repos that aren't loaded right now (unmounted volume, root
// removed for a while): they keep their slots, the loaded ones fill the remaining slots in their new order.
export function mergeOrder(stored: string[], next: string[]): string[] {
  const inNext = new Set(next);
  const out: string[] = [];
  let k = 0;
  for (const p of stored) out.push(inNext.has(p) ? next[k++] : p);
  return out.concat(next.slice(k));
}

export function moveTo(order: string[], path: string, target: string, side: DropSide): string[] {
  if (path === target || !order.includes(path) || !order.includes(target)) return order;
  const rest = order.filter((p) => p !== path);
  const i = rest.indexOf(target) + (side === "after" ? 1 : 0);
  return [...rest.slice(0, i), path, ...rest.slice(i)];
}

// Keyboard move: hops over the neighbour among the tiles on screen, so a filter never makes a key press look like it did nothing.
export function moveBy(order: string[], visible: string[], path: string, dir: 1 | -1): string[] {
  const i = visible.indexOf(path);
  const neighbour = i < 0 ? undefined : visible[i + dir];
  if (!neighbour) return order;
  return moveTo(order, path, neighbour, dir === 1 ? "after" : "before");
}

// A tile spanning the whole row is split top/bottom; otherwise tiles flow left to right, so split left/right.
export function dropSide(rect: { left: number; top: number; width: number; height: number }, x: number, y: number, fullRow: boolean): DropSide {
  if (fullRow) return y < rect.top + rect.height / 2 ? "before" : "after";
  return x < rect.left + rect.width / 2 ? "before" : "after";
}

// Free resizing. The grid has SUB_COLS tracks per visible column, so a dragged width snaps to twelfths of a column
// while whole-column presets still line up. Widths are stored in those tracks, heights as the body's pixel height.
export const SUB_COLS = 12;
export const MIN_SPAN = 3;
// A dragged width never goes below this, so the header and a readable subject still fit.
export const MIN_TILE_PX = 240;
export const ROW_PX = 26;
export const bodyPx = (rows: number) => rows * ROW_PX + 8;
export const MIN_BODY = bodyPx(4);
// A preset height shrinks to the rows a tile has, so a repo with few commits leaves no blank band; never under 4 rows.
export const fitBody = (preset: number, rows: number, rowPx: number) => Math.min(preset, Math.max(4, rows) * rowPx + 8);
export const MAX_BODY = bodyPx(80);
export const HEIGHT_STEP = ROW_PX * 2;
export const WIDTH_STEP = 3;

export interface TileCustom {
  w?: number;
  h?: number;
}
export type CustomPatch = { w?: number | null; h?: number | null };

export const clampSpan = (w: number, cols: number, min = MIN_SPAN) => Math.min(cols * SUB_COLS, Math.max(min, Math.round(w)));

export const GRID_GAP = 16;

// The fewest tracks that are still MIN_TILE_PX wide on a grid this wide; MIN_SPAN until the grid has been measured.
export function minSpan(cols: number, gridWidth: number, gap = GRID_GAP): number {
  if (!(gridWidth > 0)) return MIN_SPAN;
  const pitch = (gridWidth + gap) / (cols * SUB_COLS);
  return Math.min(cols * SUB_COLS, Math.max(MIN_SPAN, Math.ceil((MIN_TILE_PX + gap) / pitch)));
}
// A width that leaves the rest of the grid narrower than any tile can be would leave a hole beside the tile, so such a
// width goes to the nearest one that doesn't: full width, or `min` tracks short of it (dir picks the way a step goes).
export function fitSpan(w: number, tracks: number, min: number, dir?: 1 | -1): number {
  const hi = tracks - min;
  if (w >= tracks || w <= hi) return w;
  if (hi < min) return tracks;
  if (dir) return dir > 0 ? tracks : hi;
  return w - hi < tracks - w ? hi : tracks;
}
export const clampBody = (h: number) => Math.min(MAX_BODY, Math.max(MIN_BODY, Math.round(h)));

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function normalizeCustom(v: unknown): Record<string, TileCustom> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, TileCustom> = {};
  for (const [k, c] of Object.entries(v)) {
    if (!c || typeof c !== "object") continue;
    const { w, h } = c as Record<string, unknown>;
    const next: TileCustom = {};
    if (isNum(w)) next.w = clampSpan(w, 3);
    if (isNum(h)) next.h = clampBody(h);
    if (next.w !== undefined || next.h !== undefined) out[k] = next;
  }
  return out;
}

// null clears that axis back to the preset; an entry with neither axis is dropped.
export function withCustom(prev: Record<string, TileCustom>, path: string, patch: CustomPatch): Record<string, TileCustom> {
  const cur: TileCustom = { ...prev[path] };
  if (patch.w === null) delete cur.w;
  else if (patch.w !== undefined) cur.w = clampSpan(patch.w, 3);
  if (patch.h === null) delete cur.h;
  else if (patch.h !== undefined) cur.h = clampBody(patch.h);
  const next = { ...prev };
  if (cur.w === undefined && cur.h === undefined) delete next[path];
  else next[path] = cur;
  return next;
}

// col is in grid tracks (SUB_COLS per column).
export function resolveTile(size: TileSize, cols: number, custom?: TileCustom, min = MIN_SPAN) {
  const base = tileSpan(size, cols);
  const bodyH = custom?.h ?? bodyPx(base.bodyRows);
  return {
    col: custom?.w !== undefined ? fitSpan(clampSpan(custom.w, cols, min), cols * SUB_COLS, min) : base.col * SUB_COLS,
    bodyH,
    customW: custom?.w !== undefined,
    customH: custom?.h !== undefined,
  };
}

// A span of n tracks is n tracks plus the n-1 gaps between them wide.
export function snapSpan(px: number, gridWidth: number, gap: number, cols: number): number {
  const pitch = (gridWidth + gap) / (cols * SUB_COLS);
  const min = minSpan(cols, gridWidth, gap);
  return fitSpan(clampSpan(pitch > 0 ? (px + gap) / pitch : min, cols, min), cols * SUB_COLS, min);
}

// `shown` is the width the tile is packed at, when the packer narrowed or widened it to fill a strip.
// `shownH` is the body height on screen, when a preset height was fitted to the tile's rows.
export function stepTile(size: TileSize, cols: number, custom: TileCustom | undefined, axis: "w" | "h", dir: 1 | -1, step?: number, min = MIN_SPAN, shown?: number, shownH?: number): CustomPatch {
  const cur = resolveTile(size, cols, custom, min);
  return axis === "w"
    ? { w: fitSpan(clampSpan((shown ?? cur.col) + dir * (step ?? WIDTH_STEP), cols, min), cols * SUB_COLS, min, dir) }
    : { h: clampBody((shownH ?? cur.bodyH) + dir * (step ?? HEIGHT_STEP)) };
}

export interface RowColumns {
  date: boolean;
  author: boolean;
  sha: boolean;
  // How many ref pills a row shows before folding the rest into +N.
  pills: number;
  // The widest a ref name's text (.pill-text: the name and the remote beside it, padding included) may be, about 40% of
  // the description column less the icon cell, never so wide the subject loses its minimum, and never under about 11
  // letters; Infinity while the width is unknown. pairPx is the same for each of two pills on one row.
  pillPx: number;
  pairPx: number;
  // The description column, against the same steady graph width as the caps; Infinity while the width is unknown.
  descPx: number;
}

export const ALL_COLUMNS: RowColumns = { date: true, author: true, sha: true, pills: 2, pillPx: Infinity, pairPx: Infinity, descPx: Infinity };

const COL_GAP = 8;
// Lanes the graph column shows before it fades out the rest.
export const GRAPH_MAX_LANES = 8;
// Past the rightmost dot's edge, before the 8px column gap; the two make the ~12px between a dot and the text.
const GRAPH_TAIL = 4;

// The graph column's width this render, from the width it last settled on (0 before the first), the width the rows on
// screen need and the width the rows a screen above and below need: it never narrows here (that waits for scrolling to
// rest), and when it must widen it takes the wider look-ahead at once, so a scroll widens it once rather than lane by lane.
export function graphColumn(held: number, near: number, ahead: number): number {
  if (!(held > 0)) return near;
  return near > held ? Math.max(near, ahead) : held;
}

// The graph column's width for the rightmost lane drawn near the viewport, given lane x = laneW * (lane + 1).
// `capped` is true when lanes past GRAPH_MAX_LANES are cut off (and faded) at the cap.
export function graphWidth(maxLane: number, laneW: number, dotR: number): { width: number; capped: boolean } {
  const want = Math.ceil(laneW * (Math.max(0, maxLane) + 1) + dotR + GRAPH_TAIL);
  const cap = laneW * GRAPH_MAX_LANES;
  return want > cap ? { width: cap, capped: true } : { width: want, capped: false };
}
// The scrollbar gutter beside the rows keeps them off the tile's edge, so their own right padding stays small.
const ROW_PAD_RIGHT = 6;
// A pill's share of the description column, and its icon cell and borders at 1x.
const PILL_SHARE = 0.4;
const PILL_CHROME = 21;
// The cap never goes under PILL_FLOOR_PX, about 11 letters (origin/main), unless the subject's own CSS floor (8ch,
// SUBJECT_FLOOR) would not fit beside it: the name is then cut to the width it really gets, never by CSS.
const PILL_FLOOR_PX = 88;
const PILL_STEP = 8;
// The gap between pills and the subject (.desc), and the '+N' pill a row with more refs ends its pills with.
const DESC_GAP = 7;
const MORE_PILL = 30;
// About 24 letters of subject at 1x, kept beside a ref name before any other column.
export const SUBJECT_MIN = 180;
const SUBJECT_FLOOR = 64;

// Which commit-row columns fit a tile of this width: the subject keeps its minimum beside one ref name, and the hash,
// then the date, then the author drop out (the author says the most about a commit once the subject is read).
// Text column widths at 글자 크기 1: the date fits '23시간 전', the author a 12-letter login, the hash 7 mono digits.
export const DATE_COL = 64;
export const AUTHOR_COL = 96;
export const SHA_COL = 62;

// pillGraphW is the graph column the ref name cap is figured against: a width that holds while scrolling (the whole
// log's), so the column following the lanes on screen never re-cuts every name in view.
export function rowColumns(width: number, graphW: number, scale = 1, pillGraphW = graphW): RowColumns {
  if (!(width > 0)) return ALL_COLUMNS;
  const s = (n: number) => Math.round(n * scale);
  const room = width - ROW_PAD_RIGHT - graphW - COL_GAP;
  const subject = s(SUBJECT_MIN);
  const onePill = s(PILL_FLOOR_PX + PILL_CHROME + DESC_GAP);
  const cols = { date: true, author: true, sha: true };
  const used = () => (cols.date ? s(DATE_COL) + COL_GAP : 0) + (cols.author ? s(AUTHOR_COL) + COL_GAP : 0) + (cols.sha ? s(SHA_COL) + COL_GAP : 0);
  for (const k of ["sha", "date", "author"] as const) {
    if (room - used() >= subject + onePill) break;
    cols[k] = false;
  }
  const desc = room - used();
  // In steps, so a tile being resized does not rebuild its rows for every px.
  const step = (n: number) => Math.floor(n / PILL_STEP) * PILL_STEP;
  const floor = s(PILL_FLOOR_PX);
  const chrome = s(PILL_CHROME) + s(DESC_GAP);
  const share = (desc + graphW - pillGraphW) * PILL_SHARE - s(PILL_CHROME);
  const least = Math.min(floor, Math.floor(desc - s(SUBJECT_FLOOR) - chrome));
  const pillPx = Math.max(least, step(Math.min(share, desc - subject - chrome)));
  const pairs = desc - subject - s(MORE_PILL) - s(DESC_GAP);
  const pills = pairs >= 2 * (floor + chrome) ? 2 : 1;
  const pairPx = Math.max(least, Math.min(pillPx, step(pairs / 2 - chrome)));
  return { ...cols, pills, pillPx, pairPx, descPx: step(desc + graphW - pillGraphW) };
}

export const sameColumns = (a: RowColumns, b: RowColumns) =>
  a.date === b.date && a.author === b.author && a.sha === b.sha && a.pills === b.pills && a.pillPx === b.pillPx && a.pairPx === b.pairPx && a.descPx === b.descPx;

// Measuring drift (a bolder subject, rounding) left to the subject, so the pill never ends up shrunk by CSS.
const PILL_SLACK = 4;

// The cap for each of a row's n ref names: the tile's cap, or more when the row's subject leaves room unused, so a
// name is not cut beside a short subject. subjectW is the subject's text width (null when it cannot be measured);
// floorW is the subject's CSS floor (8ch) as measured, since a shorter subject is still laid out that wide.
export function pillRoom(fit: RowColumns, n: number, more: boolean, subjectW: number | null, scale = 1, floorW = 0): number {
  const base = n > 1 ? fit.pairPx : fit.pillPx;
  if (!Number.isFinite(fit.descPx) || subjectW === null) return base;
  const s = (v: number) => Math.round(v * scale);
  const subject = Math.ceil(Math.max(subjectW, floorW, s(SUBJECT_FLOOR))) + s(PILL_SLACK);
  const spare = fit.descPx - subject - (more ? s(MORE_PILL) + s(DESC_GAP) : 0) - n * (s(PILL_CHROME) + s(DESC_GAP));
  return Math.max(base, Math.floor(spare / n));
}

// Room the title keeps beside the tools: a readable name, a '새 커밋 N' badge and the gaps between them.
const TITLE_ROOM = 200;
const GRIP_W = 22;

// A header tool button (.icon-btn): a fixed width at every font size, with no gap between them.
export const TOOL_W = 28;

// How many of a tile's header tools stay beside its name; the rest go behind a 더보기 button that takes one tool's
// room, so the header is always one line. It is decided from widths alone, never from what the title holds right now,
// so a badge or warning icon appearing never moves a tool. The first tool (크게 보기) always stays.
export function toolsShown(lineW: number, total: number, scale = 1, grip = true): number {
  if (!(lineW > 0)) return total;
  const room = lineW - (grip ? GRIP_W : 0) - Math.round(TITLE_ROOM * scale);
  if (room >= total * TOOL_W) return total;
  return Math.max(1, Math.min(total - 1, Math.floor(room / TOOL_W) - 1));
}

// A ref name this short is shown whole; longer sibling pills give way instead.
export const SHORT_PILL = 8;
