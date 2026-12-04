import { flushSync } from "react-dom";
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { clampBody, MAX_BODY, MIN_BODY, minSpan, ROW_PX, snapSpan, SUB_COLS, type CustomPatch } from "../lib/layout";
import { EASE_OUT, holdFlip, layoutRect, reducedMotion, type Box } from "../lib/flip";

export type ResizeAxis = "x" | "y" | "xy";

const RESIZE_SETTLE_MS = 150;

// The outline that follows the pointer px by px while the tile itself snaps to whole tracks.
function makeFrame(box: Box) {
  const frame = document.createElement("div");
  frame.className = "resize-frame";
  frame.setAttribute("aria-hidden", "true");
  placeFrame(frame, box);
  document.body.appendChild(frame);
  return frame;
}
const placeFrame = (frame: HTMLElement, b: Box) =>
  Object.assign(frame.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });

// Shrinks or grows the outline onto the size the tile settled on, then lets it go.
function settleFrame(frame: HTMLElement, to: Box) {
  if (reducedMotion() || typeof frame.animate !== "function") return frame.remove();
  const at = frame.getBoundingClientRect();
  const box = (b: Box) => ({ left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });
  const anim = frame.animate([{ ...box(at), opacity: 1 }, { ...box(to), opacity: 1, offset: 0.7 }, { ...box(to), opacity: 0 }], {
    duration: RESIZE_SETTLE_MS / 0.7,
    easing: EASE_OUT,
    fill: "forwards",
  });
  anim.onfinish = anim.oncancel = () => frame.remove();
}

// While dragging, only the tile's --col-span / --body-h variables change (at most once a frame; usePackedGrid follows the
// height and slides the other tiles); React hears about the new size once, on release. The drag state is a data
// attribute, since React owns className.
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
    const r0 = tile.getBoundingClientRect();
    const w0 = r0.width;
    const h0 = r0.height;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const gridW = grid.clientWidth;
    const pitch = (gridW + gap) / (at.cols * SUB_COLS);
    const minW = minSpan(at.cols, gridW, gap) * pitch - gap;
    const maxW = gridW;
    const frame = makeFrame(r0);
    const release = holdFlip();
    const before = { span: tile.style.getPropertyValue("--col-span"), body: tile.style.getPropertyValue("--body-h") };
    let span = at.span;
    let bodyH = at.bodyH;
    let lastX = x0;
    let lastY = y0;
    let raf = 0;
    tile.dataset.resizing = axis;
    document.body.classList.add(`tile-resizing-${axis}`);

    // Mid-drag the body grows a commit row at a time (the outline shows the exact size), so the tiles under it are
    // re-laid out a few times a second rather than every frame; release applies the exact height.
    const apply = (exact = false) => {
      raf = 0;
      // Read before writing: the tile's box from the last frame, wherever the packer has it sliding.
      const now = tile.getBoundingClientRect();
      placeFrame(frame, {
        left: now.left,
        top: now.top,
        width: axis === "y" ? now.width : Math.min(maxW, Math.max(minW, w0 + lastX - x0)),
        height: axis === "x" ? now.height : h0 + clampBody(at.bodyH + lastY - y0) - at.bodyH,
      });
      if (axis !== "y") {
        const next = snapSpan(w0 + lastX - x0, gridW, gap, at.cols);
        if (next !== span) tile.style.setProperty("--col-span", String((span = next)));
      }
      if (axis !== "x") {
        const next = clampBody(at.bodyH + lastY - y0);
        const step = exact || Math.abs(next - bodyH) >= ROW_PX || next === MIN_BODY || next === MAX_BODY;
        if (next !== bodyH && step) tile.style.setProperty("--body-h", `${(bodyH = next)}px`);
      }
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.buttons === 0) return finish(true);
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!raf) raf = requestAnimationFrame(() => apply());
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(raf);
      if (commit && (lastX !== x0 || lastY !== y0)) apply(true);
      delete tile.dataset.resizing;
      document.body.classList.remove(`tile-resizing-${axis}`);
      stopRef.current = null;
      const patch: CustomPatch = {};
      if (axis !== "y" && span !== at.span) patch.w = span;
      if (axis !== "x" && bodyH !== at.bodyH) patch.h = bodyH;
      const changed = commit && (patch.w !== undefined || patch.h !== undefined);
      if (changed) {
        // Rendered now, so the outline settles on the size React keeps rather than the one the drag wrote.
        flushSync(() => commitRef.current(path, patch));
      } else {
        tile.style.setProperty("--col-span", before.span);
        tile.style.setProperty("--body-h", before.body);
      }
      release();
      // After the packer has placed the tile at its final size (its style observer runs as a microtask queued earlier).
      queueMicrotask(() => settleFrame(frame, layoutRect(tile)));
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
