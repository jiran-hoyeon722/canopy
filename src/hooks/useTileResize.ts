import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { clampBody, rowSpanFor, snapSpan, type CustomPatch } from "../lib/layout";

export type ResizeAxis = "x" | "y" | "xy";

// While dragging, only the tile's --col-span / --body-h / --row-span variables change (at most once a frame); React
// hears about the new size once, on release. The drag state is a data attribute, since React owns className.
export function useTileResize(onCommit: (path: string, patch: CustomPatch) => void) {
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const start = useCallback((path: string, axis: ResizeAxis, e: ReactPointerEvent, at: { cols: number; span: number; bodyH: number }) => {
    if (e.button !== 0) return;
    const handle = e.currentTarget as HTMLElement;
    const tile = handle.closest<HTMLElement>("[data-path]");
    const grid = tile?.parentElement;
    if (!tile || !grid) return;
    e.preventDefault();
    e.stopPropagation();
    stopRef.current?.();
    try {
      handle.setPointerCapture?.(e.pointerId);
    } catch {
      // Not every engine (or jsdom) accepts the capture; the window listeners still work.
    }
    const x0 = e.clientX;
    const y0 = e.clientY;
    const w0 = tile.getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const gridW = grid.clientWidth;
    const before = {
      span: tile.style.getPropertyValue("--col-span"), body: tile.style.getPropertyValue("--body-h"), row: tile.style.getPropertyValue("--row-span"),
    };
    let span = at.span;
    let bodyH = at.bodyH;
    let row = before.row;
    let lastX = x0;
    let lastY = y0;
    let raf = 0;
    tile.dataset.resizing = axis;
    document.body.classList.add(`tile-resizing-${axis}`);

    const apply = () => {
      raf = 0;
      if (axis !== "y") {
        const next = snapSpan(w0 + lastX - x0, gridW, gap, at.cols);
        if (next !== span) tile.style.setProperty("--col-span", String((span = next)));
      }
      if (axis !== "x") {
        const next = clampBody(at.bodyH + lastY - y0);
        if (next !== bodyH) tile.style.setProperty("--body-h", `${(bodyH = next)}px`);
        const nextRow = String(rowSpanFor(bodyH));
        if (nextRow !== row) tile.style.setProperty("--row-span", (row = nextRow));
      }
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.buttons === 0) return finish(true);
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(raf);
      if (commit && (lastX !== x0 || lastY !== y0)) apply();
      delete tile.dataset.resizing;
      document.body.classList.remove(`tile-resizing-${axis}`);
      stopRef.current = null;
      const patch: CustomPatch = {};
      if (axis !== "y" && span !== at.span) patch.w = span;
      if (axis !== "x" && bodyH !== at.bodyH) patch.h = bodyH;
      const changed = commit && (patch.w !== undefined || patch.h !== undefined);
      if (changed) {
        commitRef.current(path, patch);
        return;
      }
      tile.style.setProperty("--col-span", before.span);
      tile.style.setProperty("--body-h", before.body);
      tile.style.setProperty("--row-span", before.row);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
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
    stopRef.current = onCancel;
  }, []);

  return start;
}
