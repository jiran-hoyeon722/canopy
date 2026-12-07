// One IntersectionObserver per (root, rootMargin) for the whole board instead of two per tile: 62 tiles made 124
// observers, and the browser recomputed every one of them each frame even with nothing moving.

type Listener = (entry: IntersectionObserverEntry) => void;
interface Shared {
  io: IntersectionObserver;
  listeners: Map<Element, Listener>;
}

let pools = new Map<Element | null, Map<string, Shared>>();
// Tests swap the global constructor per case; observers made from an earlier one are disconnected and dropped.
let poolCtor: typeof IntersectionObserver | undefined;

export interface SharedIntersectionOptions {
  root?: Element | null;
  rootMargin?: string;
}

// Calls `listener` with the newest entry for `el` whenever it crosses the root (and once on observe). Without
// IntersectionObserver (jsdom) it never calls and the caller keeps its default. Returns the unsubscribe.
export function observeIntersection(el: Element, listener: Listener, { root = null, rootMargin }: SharedIntersectionOptions = {}): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  if (poolCtor !== IntersectionObserver) {
    for (const byMargin of pools.values()) for (const s of byMargin.values()) s.io.disconnect();
    pools = new Map();
    poolCtor = IntersectionObserver;
  }
  let byMargin = pools.get(root);
  if (!byMargin) pools.set(root, (byMargin = new Map()));
  const key = rootMargin ?? "";
  let shared = byMargin.get(key);
  if (!shared) {
    const listeners = new Map<Element, Listener>();
    const io = new IntersectionObserver((entries) => {
      // Several entries for one target can arrive together, oldest first; only the last is current.
      const latest = new Map<Element, IntersectionObserverEntry>();
      for (const e of entries) latest.set(e.target, e);
      for (const [target, e] of latest) listeners.get(target)?.(e);
    }, { root, rootMargin });
    shared = { io, listeners };
    byMargin.set(key, shared);
  }
  const s = shared;
  const m = byMargin;
  // A target re-observed after unobserve gets a fresh initial entry, so a remount still learns where it is.
  if (s.listeners.has(el)) s.io.unobserve(el);
  s.listeners.set(el, listener);
  s.io.observe(el);
  return () => {
    if (s.listeners.get(el) !== listener) return;
    s.listeners.delete(el);
    s.io.unobserve(el);
    if (s.listeners.size === 0) {
      s.io.disconnect();
      if (m.get(key) === s) m.delete(key);
      if (m.size === 0 && pools.get(root) === m) pools.delete(root);
    }
  };
}

// Tiles within the board's scroller plus its near margin, as the tiles' shared observer last reported them, so
// per-frame layout work (sliding, hit-testing) can skip the rest without measuring them first.
const near = new WeakMap<Element, boolean>();

export function setNearView(el: Element, value: boolean) {
  near.set(el, value);
}

// True until the observer has reported on `el` (and always where there is none), so nothing is skipped on a guess.
export const nearView = (el: Element) => near.get(el) ?? true;
