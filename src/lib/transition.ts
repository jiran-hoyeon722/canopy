interface TransitionDoc {
  startViewTransition?: (update: () => void) => unknown;
}

// Runs `update` inside a View Transition when the engine has one and motion is allowed; otherwise right away.
// `update` must apply the DOM change synchronously (flushSync for React state).
// `after` runs once the DOM shows the update: the engine calls `update` only after capturing the old frame, so a
// requestAnimationFrame scheduled by the caller would run too early (e.g. to restore focus on a moved node).
export function withViewTransition(update: () => void, opts: { doc?: TransitionDoc; reduced?: boolean; after?: () => void } = {}) {
  const doc = opts.doc ?? (typeof document === "undefined" ? undefined : (document as unknown as TransitionDoc));
  const run = () => {
    update();
    opts.after?.();
  };
  if (opts.reduced || typeof doc?.startViewTransition !== "function") {
    run();
    return false;
  }
  doc.startViewTransition(run);
  return true;
}

// A view-transition-name must be a unique CSS ident; repo paths contain slashes, spaces and Hangul.
export function transitionName(key: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let h2 = 0;
  for (let i = 0; i < key.length; i++) h2 = (Math.imul(h2, 31) + key.charCodeAt(i)) | 0;
  return `tile-${(h >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}
