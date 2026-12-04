import { useEffect, useRef, useState, type RefObject, type SyntheticEvent } from "react";
import { FAST_MS, reducedMotion } from "../lib/flip";

// Past the exit's --dur-fast, for when no end event arrives (a hidden window, jsdom).
export const EXIT_FALLBACK_MS = FAST_MS + 100;

export interface Presence<T> {
  // The open value, or the last one while the overlay is leaving.
  value: T | null;
  closing: boolean;
  // Spread on the element whose exit transition (or animation) ends the presence.
  exitProps: { onTransitionEnd: (e: SyntheticEvent) => void; onAnimationEnd: (e: SyntheticEvent) => void };
}

// Keeps an overlay mounted with `closing` set after `open` turns falsy, until its exit ends; opening again mid-exit cancels it.
export function usePresence<T>(open: T | null | undefined | false): Presence<T> {
  const live = open || null;
  const [kept, setKept] = useState<T | null>(live);
  if (live !== null && live !== kept) setKept(live);
  else if (live === null && kept !== null && reducedMotion()) setKept(null);
  const closing = live === null && kept !== null;
  const closingRef = useRef(closing);
  closingRef.current = closing;

  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => setKept(null), EXIT_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [closing]);

  const end = (e: SyntheticEvent) => {
    if (closingRef.current && e.target === e.currentTarget) setKept(null);
  };
  return { value: live ?? kept, closing, exitProps: { onTransitionEnd: end, onAnimationEnd: end } };
}

const giveBack = (root: HTMLElement | null, back: HTMLElement | null) => {
  const at = document.activeElement;
  if (back?.isConnected && (!at || at === document.body || !!root?.contains(at))) back.focus({ preventScroll: true });
};

// Focus moves in on open (and on reopening mid-exit) and back to the opener as soon as the exit starts, not when it unmounts.
export function useOverlayFocus(closing: boolean, root: RefObject<HTMLElement | null>, enter: () => void, restore = true) {
  // Read while rendering: once the overlay commits, what is behind it may turn inert and drop focus.
  const [back] = useState(() => {
    const at = restore ? document.activeElement : null;
    return at instanceof HTMLElement && at !== document.body ? at : null;
  });
  const enterRef = useRef(enter);
  enterRef.current = enter;
  const left = useRef(false);

  useEffect(() => {
    left.current = closing;
    if (closing) giveBack(root.current, back);
    else enterRef.current();
  }, [closing, back, root]);

  useEffect(() => () => {
    if (!left.current) giveBack(null, back);
  }, [back]);
}
