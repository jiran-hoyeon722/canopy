export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TipPlacement {
  left: number;
  top: number;
  side: "top" | "bottom";
}

export const TIP_GAP = 6;
// After a tip closes, the next one within this window opens at once (moving along a toolbar across the gaps between buttons).
export const TIP_WARM_MS = 300;
// Hover tips wait this long after the last scroll, so rows sliding under a still pointer do not flash tips.
export const TIP_SCROLL_QUIET_MS = 150;
export const TIP_MARGIN = 8;

// Below the anchor by default; above when it would run off the bottom and fits (or fits better) above. Always kept inside the viewport.
export function placeTip(anchor: Box, tip: { width: number; height: number }, view: { width: number; height: number }): TipPlacement {
  const below = anchor.top + anchor.height + TIP_GAP;
  const above = anchor.top - TIP_GAP - tip.height;
  const roomBelow = view.height - TIP_MARGIN - below;
  const roomAbove = above - TIP_MARGIN;
  const side = roomBelow >= tip.height || roomBelow >= roomAbove ? "bottom" : "top";
  const rawTop = side === "bottom" ? below : above;
  const top = clamp(rawTop, TIP_MARGIN, view.height - TIP_MARGIN - tip.height);
  const left = clamp(anchor.left + anchor.width / 2 - tip.width / 2, TIP_MARGIN, view.width - TIP_MARGIN - tip.width);
  return { left: Math.round(left), top: Math.round(top), side };
}

// Under CSS zoom on <html>, rects come back in screen pixels but left/top get scaled by the zoom again.
export const unzoom = (p: TipPlacement, zoom: number): TipPlacement =>
  zoom === 1 ? p : { ...p, left: Math.round(p.left / zoom), top: Math.round(p.top / zoom) };

// True when the anchor lies wholly outside any of the boxes that clip it (the viewport, scrolling ancestors).
export function clippedOut(anchor: Box, clips: Box[]) {
  return clips.some((c) =>
    anchor.top + anchor.height < c.top || anchor.top > c.top + c.height || anchor.left + anchor.width < c.left || anchor.left > c.left + c.width);
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)));

// Adds or removes one id in a space-separated aria-describedby list, keeping whatever the element already pointed to.
export function withDescribedBy(current: string | null, id: string, on: boolean): string | null {
  const ids = (current ?? "").split(/\s+/).filter((t) => t && t !== id);
  if (on) ids.push(id);
  return ids.length ? ids.join(" ") : null;
}
