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

// Row spans are relative: rows are sized from content (no grid-auto-rows, since header height varies with banners and
// filter lines), so a small tile's body is sized to take about half of a normal tile's two rows. Alignment is approximate
// and bodies stretch to fill their cells. Dense flow fills gaps, so the on-screen order can differ from the saved order
// that keyboard moves, [ ] navigation and the drop line follow.
// bodyRows is the commit rows the body shows before the grid stretches it.
export function tileSpan(size: TileSize, cols: number): { col: number; row: number; bodyRows: number } {
  switch (size) {
    case "small":
      return { col: 1, row: 1, bodyRows: 4 };
    case "large":
      return { col: Math.min(2, cols), row: 4, bodyRows: 27 };
    case "wide":
      return { col: cols, row: 2, bodyRows: 12 };
    default:
      return { col: 1, row: 2, bodyRows: 12 };
  }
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
export const MAX_BODY = bodyPx(80);
export const HEIGHT_STEP = ROW_PX * 2;
export const WIDTH_STEP = 3;

export interface TileCustom {
  w?: number;
  h?: number;
}
export type CustomPatch = { w?: number | null; h?: number | null };

// A manual height picks the row span nearest a preset with that many rows.
export const rowSpanFor = (bodyH: number) => Math.max(1, Math.round((bodyH - 8) / ROW_PX / 6));

export const clampSpan = (w: number, cols: number, min = MIN_SPAN) => Math.min(cols * SUB_COLS, Math.max(min, Math.round(w)));

export const GRID_GAP = 16;

// The fewest tracks that are still MIN_TILE_PX wide on a grid this wide; MIN_SPAN until the grid has been measured.
export function minSpan(cols: number, gridWidth: number, gap = GRID_GAP): number {
  if (!(gridWidth > 0)) return MIN_SPAN;
  const pitch = (gridWidth + gap) / (cols * SUB_COLS);
  return Math.min(cols * SUB_COLS, Math.max(MIN_SPAN, Math.ceil((MIN_TILE_PX + gap) / pitch)));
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
    col: custom?.w !== undefined ? clampSpan(custom.w, cols, min) : base.col * SUB_COLS,
    row: custom?.h !== undefined ? rowSpanFor(bodyH) : base.row,
    bodyH,
    customW: custom?.w !== undefined,
    customH: custom?.h !== undefined,
  };
}

// A span of n tracks is n tracks plus the n-1 gaps between them wide.
export function snapSpan(px: number, gridWidth: number, gap: number, cols: number): number {
  const pitch = (gridWidth + gap) / (cols * SUB_COLS);
  const min = minSpan(cols, gridWidth, gap);
  return clampSpan(pitch > 0 ? (px + gap) / pitch : min, cols, min);
}

export function stepTile(size: TileSize, cols: number, custom: TileCustom | undefined, axis: "w" | "h", dir: 1 | -1, step?: number, min = MIN_SPAN): CustomPatch {
  const cur = resolveTile(size, cols, custom, min);
  return axis === "w"
    ? { w: clampSpan(cur.col + dir * (step ?? WIDTH_STEP), cols, min) }
    : { h: clampBody(cur.bodyH + dir * (step ?? HEIGHT_STEP)) };
}

export interface RowColumns {
  date: boolean;
  author: boolean;
  sha: boolean;
  // How many ref pills a row shows before folding the rest into +N.
  pills: number;
}

export const ALL_COLUMNS: RowColumns = { date: true, author: true, sha: true, pills: 2 };

const COL_GAP = 8;
const ROW_PAD_RIGHT = 10;

// Which commit-row columns fit a tile of this width: the subject keeps a minimum, and author, then date, then sha drop out.
export function rowColumns(width: number, graphW: number, scale = 1): RowColumns {
  if (!(width > 0)) return ALL_COLUMNS;
  const s = (n: number) => Math.round(n * scale);
  const room = width - ROW_PAD_RIGHT - graphW - COL_GAP;
  const subjectMin = s(180);
  const cols = { date: true, author: true, sha: true };
  const used = () => (cols.date ? s(92) + COL_GAP : 0) + (cols.author ? s(72) + COL_GAP : 0) + (cols.sha ? s(62) + COL_GAP : 0);
  for (const k of ["author", "date", "sha"] as const) {
    if (room - used() >= subjectMin) break;
    cols[k] = false;
  }
  return { ...cols, pills: room - used() >= s(220) ? 2 : 1 };
}

export const sameColumns = (a: RowColumns, b: RowColumns) =>
  a.date === b.date && a.author === b.author && a.sha === b.sha && a.pills === b.pills;

// Room the title keeps beside the tools: a readable name, a '새 커밋 N' badge and the gaps between them.
const TITLE_ROOM = 200;
const GRIP_W = 22;

// Whether the tile header moves its tools to a second line. It is decided from widths alone, never from what the title
// holds right now, so a badge or warning icon appearing never changes the header's height.
export function headWraps(lineW: number, toolsW: number, scale = 1, grip = true): boolean {
  if (!(lineW > 0)) return false;
  return lineW < toolsW + (grip ? GRIP_W : 0) + Math.round(TITLE_ROOM * scale);
}

// A ref name this short is shown whole; longer sibling pills give way instead.
export const SHORT_PILL = 8;
