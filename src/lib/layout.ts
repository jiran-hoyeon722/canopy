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

// Grid rows are half a normal tile tall, so two small tiles stack beside one normal tile and dense flow fills the gaps.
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
