import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { dropSide, moveTo, type DropSide } from "../lib/layout";
import { EASE_OUT, EASE_STD, holdFlip, layoutRect, reducedMotion, SETTLE_MS, type Box } from "../lib/flip";
import { previewOrder } from "./usePackedGrid";
import { nearView } from "../lib/intersection";

// Below this a press on the handle is a click (focus for keyboard moves), not a drag.
const START_PX = 4;
const LIFT_MS = 140;
const LIFT_SCALE = 1.02;
// Fastest edge scroll, px per ms (about 20px a frame at 60Hz).
const SCROLL_MAX = 1.2;
// A new target has to stay under the pointer this long, so sweeping across tiles doesn't shuffle each one it touches.
const DWELL_MS = 60;
// After a reorder the pointer has to travel (in board coordinates, so edge scrolling counts) before the next one, and
// further to bring back an order it has just shown: tiles of different sizes can otherwise swap back and forth under a
// pointer held still.
export const REORDER_PX = 10;
export const REVERT_PX = 32;
const RECENT = 4;
// Room the lifted card keeps from the board's edges.
const EDGE_PAD = 8;

export function mayReorder(next: string, recent: string[], from: { x: number; y: number } | null, x: number, y: number): boolean {
  if (!from) return true;
  return Math.hypot(x - from.x, y - from.y) >= (recent.includes(next) ? REVERT_PX : REORDER_PX);
}

// The drop animation still running for a tile; a new drag of the same tile ends it first so it can't clear the new slot.
const settling = new WeakMap<HTMLElement, () => void>();

export interface DragHit {
  over: string;
  side: DropSide;
}

// The tile under (x, y) and which side of it, from boxes in viewport coordinates; null over a gap or off the grid.
export function hitTile(boxes: { path: string; box: Box }[], gridW: number, x: number, y: number): DragHit | null {
  for (const { path, box } of boxes) {
    if (x < box.left || x >= box.left + box.width || y < box.top || y >= box.top + box.height) continue;
    const fullRow = box.width >= gridW - 2;
    return { over: path, side: dropSide(box, x, y, fullRow) };
  }
  return null;
}

// Px to scroll this frame: nothing outside the edge zones, faster the closer the pointer is to the edge.
export function edgeScroll(y: number, top: number, bottom: number, dt: number): number {
  const zone = Math.min(80, (bottom - top) * 0.15);
  if (zone <= 0) return 0;
  const dist = y < top + zone ? y - top : y > bottom - zone ? bottom - y : Infinity;
  if (dist === Infinity) return 0;
  const k = (1 - Math.max(0, dist) / zone) ** 2;
  return Math.sign(y - (top + bottom) / 2) * k * SCROLL_MAX * dt;
}

// The shift along one axis that keeps a card at [start, start + size] inside [lo, hi]. Where the card already starts
// outside, or can't fit, the range stretches to include no shift at all, so picking it up never makes it jump.
export function clampShift(d: number, start: number, size: number, lo: number, hi: number): number {
  const a = lo - start;
  const b = hi - start - size;
  return Math.min(Math.max(d, Math.min(a, b, 0)), Math.max(a, b, 0));
}

// Where the lifted card may go: the board's visible box less its classic scrollbars, inset by EDGE_PAD.
export function cardBounds(scroller: HTMLElement | null, r = scroller?.getBoundingClientRect()) {
  const view =
    scroller && r && r.width > 0 && r.height > 0
      ? {
          left: r.left + scroller.clientLeft,
          top: r.top + scroller.clientTop,
          right: scroller.clientWidth > 0 ? r.left + scroller.clientLeft + scroller.clientWidth : r.right,
          bottom: scroller.clientHeight > 0 ? r.top + scroller.clientTop + scroller.clientHeight : r.bottom,
        }
      : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  return {
    left: Math.max(0, view.left) + EDGE_PAD,
    top: Math.max(0, view.top) + EDGE_PAD,
    right: Math.min(window.innerWidth, view.right) - EDGE_PAD,
    bottom: Math.min(window.innerHeight, view.bottom) - EDGE_PAD,
  };
}

// A light copy of the tile that follows the pointer; the tile itself stays in the grid as the slot it will land in.
function makeGhost(tile: HTMLElement, box: Box) {
  const ghost = tile.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-path");
  ghost.removeAttribute("data-placeholder");
  ghost.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
  ghost.classList.add("tile-ghost");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
    gridColumn: "", gridRow: "",
  });
  document.body.appendChild(ghost);
  const from = tile.querySelector<HTMLElement>(".tile-body");
  const to = ghost.querySelector<HTMLElement>(".tile-body");
  if (from && to) to.scrollTop = from.scrollTop;
  return ghost;
}

// Pointer events instead of HTML5 drag and drop: the Tauri webview claims native drags for file drops.
// While dragging, a ghost follows the pointer (transform only), the tile stays in the grid as a placeholder, and the
// grid is re-packed in the would-be order so the other tiles slide out of the way. React and the saved order hear of
// it once, on drop.
export function useTileDrag(onDrop: (path: string, target: string, side: DropSide) => void) {
  const dropRef = useRef(onDrop);
  dropRef.current = onDrop;
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const start = useCallback((path: string, e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stopRef.current?.();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const handle = e.currentTarget as HTMLElement;
    const scroller = handle.closest<HTMLElement>(".main");
    const pointerId = e.pointerId;
    // Keeps pointer events coming to us when the button is released outside the webview.
    try {
      handle.setPointerCapture?.(pointerId);
    } catch {
      // Not every engine (or jsdom) accepts the capture; the window listeners still work.
    }
    const reduced = reducedMotion();
    let active = false;
    let tile: HTMLElement | null = null;
    let grid: HTMLElement | null = null;
    let ghost: HTMLElement | null = null;
    let box0: Box = { left: 0, top: 0, width: 0, height: 0 };
    let order: string[] = [];
    let base: string[] = [];
    let last: DragHit | null = null;
    // The target the last reorder was for: it can't trigger again until the pointer has left it.
    let locked: string | null = null;
    let pending: { hit: DragHit; since: number } | null = null;
    let anchor: { x: number; y: number } | null = null;
    let recent: string[] = [];
    let lastX = x0;
    let lastY = y0;
    let raf = 0;
    let t0 = 0;
    let prevT = 0;
    let release: (() => void) | null = null;

    const boxes = () => {
      if (!grid) return [];
      const g = grid.getBoundingClientRect();
      // Only tiles near the viewport can be under the pointer; the rest are not measured every frame.
      return [...grid.children]
        .filter((n): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.path && !n.hidden && nearView(n))
        .map((el) => ({ path: el.dataset.path!, box: layoutRect(el, g) }));
    };

    const retarget = (t: number) => {
      if (!grid) return;
      const hit = hitTile(boxes(), grid.clientWidth, lastX, lastY);
      if (hit?.over !== locked) locked = null;
      // Over a gap, the dragged tile's own slot or the tile it was just moved past, nothing changes.
      if (!hit || hit.over === path || hit.over === locked) {
        pending = null;
        return;
      }
      if (pending?.hit.over !== hit.over || pending.hit.side !== hit.side) pending = { hit, since: t };
      if (t - pending.since < DWELL_MS) return;
      pending = null;
      const next = moveTo(order, path, hit.over, hit.side);
      const key = next.join("\n");
      if (key === order.join("\n")) return;
      const y = lastY + (scroller?.scrollTop ?? 0);
      if (!mayReorder(key, recent, anchor, lastX, y)) return;
      recent = [order.join("\n"), ...recent].slice(0, RECENT);
      anchor = { x: lastX, y };
      last = hit;
      locked = hit.over;
      order = next;
      previewOrder(grid, order);
    };

    const frame = (t: number) => {
      raf = 0;
      if (!active || !ghost) return;
      const dt = prevT ? Math.min(50, Math.max(0, t - prevT)) : 16;
      prevT = t;
      t0 ||= t;
      // Everything this frame reads comes before anything it writes (the hit test included), so no read forces a layout.
      const r = scroller?.getBoundingClientRect();
      // Read every frame so a window resize or the terminal panel opening mid-drag moves the limits with the board.
      const bounds = cardBounds(scroller, r);
      const lift = reduced ? 1 : Math.min(1, (t - t0) / LIFT_MS);
      const scale = 1 + (LIFT_SCALE - 1) * (1 - (1 - lift) ** 3);
      // Measured at full lift so the card doesn't creep inward while it grows.
      const gx = (box0.width * (LIFT_SCALE - 1)) / 2;
      const gy = (box0.height * (LIFT_SCALE - 1)) / 2;
      const dx = clampShift(lastX - x0, box0.left - gx, box0.width + 2 * gx, bounds.left, bounds.right);
      const dy = clampShift(lastY - y0, box0.top - gy, box0.height + 2 * gy, bounds.top, bounds.bottom);
      retarget(t);
      ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
      const scroll = scroller && r ? edgeScroll(lastY, r.top, r.bottom, dt) : 0;
      if (scroll) scroller!.scrollTop += scroll;
      raf = requestAnimationFrame(frame);
    };

    const begin = () => {
      tile = handle.closest<HTMLElement>("[data-path]");
      grid = tile?.parentElement ?? null;
      if (!tile || !grid) return false;
      active = true;
      box0 = tile.getBoundingClientRect();
      order = [...grid.children].filter((n): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.path).map((n) => n.dataset.path!);
      base = order;
      settling.get(tile)?.();
      ghost = makeGhost(tile, box0);
      tile.dataset.placeholder = "";
      document.body.classList.add("tile-dragging");
      release = holdFlip();
      raf = requestAnimationFrame(frame);
      return true;
    };

    const onMove = (ev: PointerEvent) => {
      // The release happened somewhere we didn't hear about; end the drag instead of dropping on the next click.
      if (ev.buttons === 0) return finish(false);
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!active && Math.hypot(lastX - x0, lastY - y0) >= START_PX && !begin()) finish(false);
    };

    const detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      handle.removeEventListener("lostpointercapture", onLost);
      cancelAnimationFrame(raf);
      raf = 0;
      stopRef.current = null;
    };

    // Lands the ghost on the tile's slot, then shows the tile again.
    const settle = (t: HTMLElement, g: HTMLElement) => {
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        if (settling.get(t) === done) settling.delete(t);
        g.remove();
        delete t.dataset.placeholder;
      };
      settling.set(t, done);
      if (reduced || typeof g.animate !== "function" || !t.isConnected) return done();
      const to = layoutRect(t);
      const from = g.style.transform || "none";
      const anim = g.animate(
        [{ transform: from }, { transform: `translate3d(${to.left - box0.left}px, ${to.top - box0.top}px, 0) scale(1)`, boxShadow: "none" }],
        { duration: SETTLE_MS, easing: EASE_OUT, fill: "forwards" },
      );
      anim.onfinish = anim.oncancel = done;
      // A tile that changed width in the new slot fades into its own content rather than stretching the copy.
      if (Math.abs(to.width - box0.width) > 1 || Math.abs(to.height - box0.height) > 1) {
        g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SETTLE_MS, easing: EASE_STD, fill: "forwards" });
      }
    };

    const finish = (commit: boolean) => {
      detach();
      document.body.classList.remove("tile-dragging");
      if (!active || !tile || !grid || !ghost) {
        release?.();
        return;
      }
      active = false;
      const hit = commit ? last : null;
      const changed = hit && moveTo(base, path, hit.over, hit.side).join("\n") !== base.join("\n");
      if (hit && changed) {
        // The commit puts the DOM in the order already shown, so the preview can go without moving anything.
        previewOrder(grid, null, false);
        dropRef.current(path, hit.over, hit.side);
        previewOrder(grid, null);
      } else {
        previewOrder(grid, null);
      }
      release?.();
      settle(tile, ghost);
      ghost = null;
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    // The engine took the pointer away (a system gesture, the window losing it); treat it as a cancel.
    const onLost = () => {
      if (active) finish(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    handle.addEventListener("lostpointercapture", onLost);
    stopRef.current = onCancel;
  }, []);

  return { start };
}
