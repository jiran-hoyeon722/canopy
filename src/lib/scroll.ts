export interface RowLayout {
  shas: string[];
  openSha: string | null;
  row: number;
  detail: number;
}

export function rowTop({ shas, openSha, row, detail }: RowLayout, i: number) {
  const open = openSha ? shas.indexOf(openSha) : -1;
  return i * row + (open >= 0 && i > open ? detail : 0);
}

function rowAt(layout: RowLayout, scrollTop: number) {
  let i = 0;
  while (i + 1 < layout.shas.length && rowTop(layout, i + 1) <= scrollTop) i++;
  return i;
}

// The scrollTop that keeps the row the user was looking at in the same place after rows were inserted or removed above it.
export function anchoredScrollTop(prev: RowLayout, next: RowLayout, scrollTop: number): number {
  if (!prev.shas.length) return scrollTop;
  const i = rowAt(prev, scrollTop);
  const offset = scrollTop - rowTop(prev, i);
  for (let k = i; k < prev.shas.length; k++) {
    const j = next.shas.indexOf(prev.shas[k]);
    if (j >= 0) return Math.max(0, rowTop(next, j) - (rowTop(prev, k) - rowTop(prev, i)) + offset);
  }
  return scrollTop;
}

// The scrollTop that keeps `sha`'s row (and the detail open under it) where it was, or null when that row was not on
// screen or is gone, in which case the row at the top of the viewport is the better anchor.
export function rowAnchoredScrollTop(prev: RowLayout, next: RowLayout, scrollTop: number, viewH: number, sha: string): number | null {
  const i = prev.shas.indexOf(sha);
  const j = next.shas.indexOf(sha);
  if (i < 0 || j < 0) return null;
  const top = rowTop(prev, i);
  if (top + prev.row <= scrollTop || top >= scrollTop + viewH) return null;
  return Math.max(0, scrollTop + rowTop(next, j) - top);
}

export function clampMenu(x: number, y: number, w: number, h: number, vw: number, vh: number, margin = 8) {
  const left = x + w + margin > vw ? Math.max(margin, x - w) : x;
  const top = y + h + margin > vh ? Math.max(margin, y - h) : y;
  return { left, top };
}

// The smallest scroll that brings [top, bottom) fully into a viewport of height viewH; the top wins when it does not fit.
export function revealScrollTop(scrollTop: number, viewH: number, top: number, bottom: number) {
  if (bottom - top >= viewH || top < scrollTop) return Math.max(0, top);
  if (bottom > scrollTop + viewH) return bottom - viewH;
  return scrollTop;
}

// Index range of rows to build for a body scrolled to scrollTop: what shows in viewH plus overscan rows on each side.
// detailAfter is the row an open detail of detailH px follows, or -1.
export function rowWindow(count: number, row: number, scrollTop: number, viewH: number, detailAfter: number, detailH: number, overscan: number): [number, number] {
  if (!count) return [0, -1];
  const detailTop = detailAfter >= 0 ? (detailAfter + 1) * row : Infinity;
  const at = (y: number) => Math.floor((y >= detailTop ? Math.max(detailTop, y - detailH) : y) / row);
  const first = Math.min(count - 1, Math.max(0, at(Math.max(0, scrollTop)) - overscan));
  return [first, Math.min(count - 1, Math.max(first, at(scrollTop + viewH) + overscan))];
}

// The rows the graph column is sized for: those on screen (near) and a screen above and below them (ahead), counted
// past an open detail the way rowWindow counts them. Unmeasured (viewH 0), both are every row.
export function graphRows(count: number, row: number, scrollTop: number, viewH: number, detailAfter: number, detailH: number) {
  if (!(viewH > 0)) return { near: [0, count - 1] as [number, number], ahead: [0, count - 1] as [number, number] };
  return {
    near: rowWindow(count, row, scrollTop, viewH, detailAfter, detailH, 0),
    ahead: rowWindow(count, row, scrollTop, viewH, detailAfter, detailH, Math.ceil(viewH / row)),
  };
}

// The window plus single rows that must stay built (the focused or selected one), as sorted, merged [first, last] runs.
export function rowRuns(count: number, [first, last]: [number, number], pinned: number[]): [number, number][] {
  const spans: [number, number][] = [...(last >= first ? [[first, last] as [number, number]] : []), ...pinned.filter((i) => i >= 0 && i < count).map((i) => [i, i] as [number, number])];
  spans.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of spans) {
    const prev = out[out.length - 1];
    if (prev && a <= prev[1] + 1) prev[1] = Math.max(prev[1], b);
    else out.push([a, b]);
  }
  return out;
}

// Extra bottom space a body needs so `want` is a reachable scrollTop. `contentH` is the body's own content height without
// the slack. A short tile has no scroll room, and the browser would clamp an anchored scrollTop to 0, pushing the open
// detail down by every inserted row.
export function anchorSlack(want: number, contentH: number, clientHeight: number, slack: number) {
  return Math.max(slack, Math.ceil(want + clientHeight - contentH));
}

// The part of the slack still on screen; the rest can go without moving anything the user sees.
export function trimSlack(scrollTop: number, contentH: number, clientHeight: number, slack: number) {
  return Math.max(0, Math.min(slack, Math.ceil(scrollTop + clientHeight - contentH)));
}

// The scrollTop that puts a block of height `size` starting at `top` in the middle of a viewport of height viewH;
// a block taller than the viewport starts at its top.
export function centerScrollTop(top: number, size: number, viewH: number) {
  return Math.max(0, Math.round(size >= viewH ? top : top + size / 2 - viewH / 2));
}

// Where a smooth scroll to `target` should start: a jump of more than two viewports first lands one viewport short,
// so the animation covers one screen instead of building every row in between.
export function glideFrom(scrollTop: number, target: number, viewH: number) {
  if (Math.abs(target - scrollTop) <= viewH * 2) return scrollTop;
  return target > scrollTop ? target - viewH : target + viewH;
}
