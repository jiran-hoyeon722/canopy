import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { dropSide, type DropSide } from "../lib/layout";

export interface DragState {
  path: string;
  over: string | null;
  side: DropSide;
  // The target spans the whole row, so the drop line is drawn above or below it instead of beside it.
  fullRow: boolean;
}

// Below this a press on the handle is a click (focus for keyboard moves), not a drag.
const START_PX = 4;
const EDGE_PX = 48;
const SCROLL_STEP = 14;

// Pointer events instead of HTML5 drag and drop: the Tauri webview claims native drags for file drops.
export function useTileDrag(onDrop: (path: string, target: string, side: DropSide) => void) {
  const [drag, setDrag] = useState<DragState | null>(null);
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
    const scroller = (e.currentTarget as HTMLElement).closest<HTMLElement>(".main");
    let active = false;
    let cur: DragState = { path, over: null, side: "before", fullRow: false };
    let lastY = y0;
    let raf = 0;

    const autoScroll = () => {
      raf = 0;
      if (!scroller) return;
      const r = scroller.getBoundingClientRect();
      const dy = lastY < r.top + EDGE_PX ? -SCROLL_STEP : lastY > r.bottom - EDGE_PX ? SCROLL_STEP : 0;
      if (!dy) return;
      scroller.scrollTop += dy;
      raf = requestAnimationFrame(autoScroll);
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < START_PX) return;
        active = true;
        document.body.classList.add("tile-dragging");
        setDrag(cur);
      }
      lastY = ev.clientY;
      if (!raf) raf = requestAnimationFrame(autoScroll);
      const hit = document.elementFromPoint?.(ev.clientX, ev.clientY) as HTMLElement | null;
      const tile = hit?.closest<HTMLElement>(".grid [data-path]");
      // Over a gap between tiles the last target holds, so the drop line doesn't flicker.
      if (!tile && hit?.closest(".grid")) return;
      let next: DragState = { path, over: null, side: "before", fullRow: false };
      if (tile && tile.dataset.path !== path) {
        const rect = tile.getBoundingClientRect();
        const grid = tile.parentElement;
        const fullRow = !!grid && rect.width >= grid.clientWidth - 2;
        next = { path, over: tile.dataset.path!, side: dropSide(rect, ev.clientX, ev.clientY, fullRow), fullRow };
      }
      if (next.over === cur.over && next.side === cur.side && next.fullRow === cur.fullRow) return;
      cur = next;
      setDrag(cur);
    };

    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(raf);
      document.body.classList.remove("tile-dragging");
      stopRef.current = null;
      setDrag(null);
    };
    const onUp = () => {
      const done = active && cur.over ? cur : null;
      stop();
      if (done) dropRef.current(done.path, done.over!, done.side);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", onKey, true);
    stopRef.current = stop;
  }, []);

  return { drag, start };
}
