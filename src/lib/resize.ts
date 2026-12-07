import { flushSync } from "react-dom";

// One ResizeObserver for every tile instead of one each. Its callback runs after layout and before paint, so sizes
// taken from the entries cost no layout. An element's first size, and any the listener calls urgent, are flushed in
// one React commit that still lands in the frame being drawn: a new tile never paints with unmeasured columns or a
// header that then changes height. Other changes (tiles re-packed to new widths) render as a normal update after
// this frame, so a release that moves many tiles does not grow one frame by all their re-renders.

export interface BoxSize {
  // Content box (what clientWidth / clientHeight measure on an element without padding or scrollbar), border box.
  width: number;
  height: number;
  borderWidth: number;
  borderHeight: number;
}
type Listener = (size: BoxSize) => void;
interface Watch {
  listener: Listener;
  urgent?: () => boolean;
  seen: boolean;
}

let ro: ResizeObserver | null = null;
// Tests swap the global constructor per case; an observer made from an earlier one is dropped.
let roCtor: typeof ResizeObserver | undefined;
const listeners = new Map<Element, Watch>();

const first = (s: ResizeObserverSize | readonly ResizeObserverSize[] | undefined) => (Array.isArray(s) ? s[0] : (s as ResizeObserverSize | undefined));

export function boxSize(e: ResizeObserverEntry): BoxSize {
  const c = first(e.contentBoxSize);
  const b = first(e.borderBoxSize);
  const width = c?.inlineSize ?? e.contentRect.width;
  const height = c?.blockSize ?? e.contentRect.height;
  if (b) return { width, height, borderWidth: b.inlineSize, borderHeight: b.blockSize };
  // WebKit before Safari 15.4 (macOS 12.3) reports no box sizes. Layout is clean while the observer delivers, so reading
  // the border box here costs no extra layout.
  const el = e.target as HTMLElement;
  return { width, height, borderWidth: el.offsetWidth ?? width, borderHeight: el.offsetHeight ?? height };
}

export const canObserveSize = () => typeof ResizeObserver !== "undefined";

// Calls `listener` with `el`'s size once it is laid out and whenever it changes; `urgent` says whether a change must
// show in the frame it happened in. Without ResizeObserver (jsdom) it never calls; the caller reads the DOM itself
// there. Returns the unsubscribe.
export function observeSize(el: Element, listener: Listener, urgent?: () => boolean): () => void {
  if (!canObserveSize()) return () => {};
  if (!ro || roCtor !== ResizeObserver) {
    ro?.disconnect();
    listeners.clear();
    roCtor = ResizeObserver;
    ro = new ResizeObserver((entries) => {
      // Several entries for one target can arrive together, oldest first; only the last is current.
      const latest = new Map<Element, ResizeObserverEntry>();
      for (const e of entries) latest.set(e.target, e);
      const now: [Watch, BoxSize][] = [];
      for (const [target, e] of latest) {
        const w = listeners.get(target);
        if (!w) continue;
        const size = boxSize(e);
        if (!w.seen || w.urgent?.()) now.push([w, size]);
        else w.listener(size);
        // A hidden element (display: none) reports 0 x 0; its first real size still counts as its first.
        if (size.borderWidth > 0) w.seen = true;
      }
      if (now.length) flushSync(() => now.forEach(([w, size]) => w.listener(size)));
    });
  }
  const obs = ro;
  if (listeners.has(el)) obs.unobserve(el);
  const watch: Watch = { listener, urgent, seen: false };
  listeners.set(el, watch);
  obs.observe(el);
  return () => {
    if (listeners.get(el) !== watch) return;
    listeners.delete(el);
    obs.unobserve(el);
  };
}
