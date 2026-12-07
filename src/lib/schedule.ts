export const FETCH_INTERVALS: { ms: number; label: string }[] = [
  { ms: 0, label: "끄기" },
  { ms: 60_000, label: "1분" },
  { ms: 300_000, label: "5분" },
  { ms: 900_000, label: "15분" },
];
export const DEFAULT_FETCH_MS = 300_000;
export const MAX_JITTER_MS = 30_000;

export const normalizeInterval = (v: unknown) =>
  FETCH_INTERVALS.some((o) => o.ms === v) ? (v as number) : DEFAULT_FETCH_MS;

export const intervalLabel = (ms: number) => FETCH_INTERVALS.find((o) => o.ms === ms)?.label ?? "";

export const randomJitter = (rand: () => number = Math.random) => Math.floor(rand() * (MAX_JITTER_MS + 1));

export interface DueInput {
  now: number;
  paths: string[];
  interval: number;
  startedAt: number;
  lastFetch: Record<string, number>;
  jitter: Record<string, number>;
  visible: Set<string>;
  inFlight: Set<string>;
  // Repeated identical failures per repo; each one doubles that repo's wait (see backoffDelay).
  failures?: Record<string, number>;
}

export const MAX_BACKOFF_MS = 3_600_000;

// The first failure keeps the normal interval; each identical one after it doubles the wait, up to an hour.
export const backoffDelay = (interval: number, failures = 0) =>
  failures <= 1 ? interval : Math.max(interval, Math.min(interval * 2 ** (failures - 1), MAX_BACKOFF_MS));

// A repo never fetched waits only its jitter from start, so the first round spreads over 30s instead of firing at once.
export function dueForFetch({ now, paths, interval, startedAt, lastFetch, jitter, visible, inFlight, failures = {} }: DueInput): string[] {
  if (interval <= 0) return [];
  const due = paths.filter((p) => {
    if (inFlight.has(p)) return false;
    const last = lastFetch[p];
    const at = (last === undefined ? startedAt : last + backoffDelay(interval, failures[p])) + (jitter[p] ?? 0);
    return now >= at;
  });
  return visibleFirst(due, visible);
}

export const visibleFirst = (paths: string[], visible: Set<string>) =>
  [...paths.filter((p) => visible.has(p)), ...paths.filter((p) => !visible.has(p))];

// Leading call runs now; calls inside the window collapse into one trailing call per key.
export function createKeyedThrottle(fn: (key: string) => void, wait: number) {
  const until = new Map<string, number>();
  const trailing = new Map<string, ReturnType<typeof setTimeout>>();
  const run = (key: string) => {
    until.set(key, Date.now() + wait);
    fn(key);
  };
  const call = (key: string) => {
    const left = (until.get(key) ?? 0) - Date.now();
    if (left <= 0) return run(key);
    if (trailing.has(key)) return;
    trailing.set(key, setTimeout(() => {
      trailing.delete(key);
      run(key);
    }, left));
  };
  const cancel = () => {
    trailing.forEach((t) => clearTimeout(t));
    trailing.clear();
  };
  return { call, cancel };
}

// Hands out at most `max` animation slots per burst, `gap` ms apart, so a fetch-all doesn't move every tile at once.
export function createStagger(max: number, gap: number, burstMs: number) {
  let burstStart = -Infinity;
  let used = 0;
  return (now = Date.now()): number | null => {
    // A clock set back is a new burst too, or no slot would come free until it caught up.
    if (now - burstStart > burstMs || now < burstStart) {
      burstStart = now;
      used = 0;
    }
    if (used >= max) return null;
    return gap * used++;
  };
}

// Runs the first call now and each one queued behind it in a later frame, so work a single event hands out for many
// items (tiles that all come near at once) is spread over frames instead of landing in one long task.
export function createFrameQueue(nextFrame: (cb: () => void) => void = (cb) => requestAnimationFrame(() => cb())) {
  const queue: (() => void)[] = [];
  let running = false;
  const step = () => {
    const fn = queue.shift();
    if (!fn) {
      running = false;
      return;
    }
    fn();
    nextFrame(step);
  };
  return (fn: () => void) => {
    queue.push(fn);
    if (!running) {
      running = true;
      step();
    }
  };
}

// Turning auto fetch on later restarts the first round, so never-fetched repos still spread over the jitter window.
export const firstRoundStart = (prevInterval: number, nextInterval: number, startedAt: number, now: number) =>
  prevInterval <= 0 && nextInterval > 0 ? now : startedAt;

// One limit shared by every caller: overlapping pools (timer, focus, button) still run at most `size` tasks together.
export function createSemaphore(size: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = () =>
    new Promise<void>((resolve) => {
      if (active < size) {
        active++;
        resolve();
      } else waiting.push(resolve);
    });
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
    get active() {
      return active;
    },
  };
}
