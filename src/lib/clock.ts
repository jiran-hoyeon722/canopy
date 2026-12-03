import { useCallback, useRef, useSyncExternalStore } from "react";

// One timer for every subscriber; it runs only while someone listens.
export function createClock(period: number, read: () => number = Date.now) {
  let now = read();
  let timer: ReturnType<typeof setInterval> | undefined;
  const subs = new Set<() => void>();
  return {
    now: () => now,
    subscribe(fn: () => void) {
      subs.add(fn);
      if (!timer) {
        now = read();
        timer = setInterval(() => {
          now = read();
          subs.forEach((f) => f());
        }, period);
      }
      return () => {
        subs.delete(fn);
        if (!subs.size && timer) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
  };
}

export type Clock = ReturnType<typeof createClock>;

export const minuteClock = createClock(60_000);

// The clock's time while `active` holds; otherwise the time last shown, so a tick does not re-render an idle view.
// `refresh` catches up at once when the view becomes active again.
export function useClockWhile(clock: Clock, active: { current: boolean }) {
  const listener = useRef<(() => void) | null>(null);
  const shown = useRef<number | null>(null);
  const subscribe = useCallback(
    (fn: () => void) => {
      listener.current = fn;
      const off = clock.subscribe(fn);
      return () => {
        if (listener.current === fn) listener.current = null;
        off();
      };
    },
    [clock],
  );
  const now = useSyncExternalStore(subscribe, () => (active.current || shown.current === null ? clock.now() : shown.current));
  shown.current = now;
  const refresh = useCallback(() => listener.current?.(), []);
  return [now, refresh] as const;
}
