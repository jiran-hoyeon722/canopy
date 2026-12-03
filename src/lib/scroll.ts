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
