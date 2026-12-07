import { flushSync } from "react-dom";
import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { clampBody, MAX_BODY, MIN_BODY, minSpan, ROW_PX, snapSpan, SUB_COLS, type CustomPatch } from "../lib/layout";
import { packedSpan, primeFlip } from "./usePackedGrid";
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

// The widths a drag can't stop at, since they would leave a strip beside the tile no tile fits in: hatched, so the
// jump to full width (or back to `min` tracks short of it) is expected rather than a surprise.
function makeDeadZone() {
  const zone = document.createElement("div");
  zone.className = "resize-dead";
  zone.setAttribute("aria-hidden", "true");
  document.body.appendChild(zone);
  return zone;
}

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
    const tracks = at.cols * SUB_COLS;
    const minSpanNow = minSpan(at.cols, gridW, gap);
    const deadFrom = Math.max(minSpanNow, tracks - minSpanNow);
    const dead = axis !== "y" && deadFrom < tracks ? makeDeadZone() : null;
    // Once the width changes, the tile keeps the width the pointer gives it rather than being narrowed or widened to fill
    // a strip. Until then it stays as packed: a tile the packer narrowed starts from the width it is shown at.
    const fixed = { min: tile.dataset.spanMin, max: tile.dataset.spanMax };
    let fixedNow = false;
    const shown = packedSpan(tile) ?? at.span;
    const release = holdFlip();
    const before = { span: tile.style.getPropertyValue("--col-span"), body: tile.style.getPropertyValue("--body-h") };
    let span = shown;
    let bodyH = at.bodyH;
    let lastX = x0;
    let lastY = y0;
    let raf = 0;
    tile.dataset.resizing = axis;
    const fix = (n: number) => {
      fixedNow = true;
      tile.dataset.spanMin = tile.dataset.spanMax = String(n);
    };
    document.body.classList.add(`tile-resizing-${axis}`);

    // Mid-drag the body grows a commit row at a time (the outline shows the exact size), so the tiles under it are
    // re-laid out a few times a second rather than every frame; release applies the exact height.
    const apply = (exact = false) => {
      raf = 0;
      // Read before writing: the tile's box from the last frame, wherever the packer has it sliding.
      const now = tile.getBoundingClientRect();
      const nextSpan = axis !== "y" ? snapSpan(w0 + lastX - x0, gridW, gap, at.cols) : span;
      const nextBody = axis !== "x" ? clampBody(at.bodyH + lastY - y0) : bodyH;
      const step = exact || Math.abs(nextBody - bodyH) >= ROW_PX || nextBody === MIN_BODY || nextBody === MAX_BODY;
      const growBody = nextBody !== bodyH && step;
      // The other tiles are measured here, before this frame's writes, for the slide the packer plays after them.
      if (nextSpan !== span || growBody) primeFlip(grid);
      placeFrame(frame, {
        left: now.left,
        top: now.top,
        width: axis === "y" ? now.width : Math.min(maxW, Math.max(minW, w0 + lastX - x0)),
        height: axis === "x" ? now.height : h0 + clampBody(at.bodyH + lastY - y0) - at.bodyH,
      });
      if (dead) {
        const edge = (n: number) => now.left + n * pitch - gap;
        placeFrame(dead, { left: edge(deadFrom), top: now.top, width: edge(tracks) - edge(deadFrom), height: now.height });
      }
      if (nextSpan !== span) {
        fix(nextSpan);
        tile.style.setProperty("--col-span", String((span = nextSpan)));
      }
      if (growBody) tile.style.setProperty("--body-h", `${(bodyH = nextBody)}px`);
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
      dead?.remove();
      if (fixedNow) {
        if (fixed.min === undefined) delete tile.dataset.spanMin;
        else tile.dataset.spanMin = fixed.min;
        if (fixed.max === undefined) delete tile.dataset.spanMax;
        else tile.dataset.spanMax = fixed.max;
      }
      document.body.classList.remove(`tile-resizing-${axis}`);
      stopRef.current = null;
      const patch: CustomPatch = {};
      if (axis !== "y" && span !== shown) patch.w = span;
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
