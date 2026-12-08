import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { fetchRepo, repoFingerprint, repoLog, repoStatus, scanRepos, watchRepos, type RepoInfo, type RepoLog } from "../lib/git";
import { normalizePaths } from "../lib/layout";
import { logKey } from "../lib/logdiff";
import { freshCountOf, seenAnchor } from "../lib/seen";
import { backoffDelay, createKeyedThrottle, createSemaphore, dueForFetch, firstRoundStart, normalizeInterval, randomJitter, visibleFirst } from "../lib/schedule";

export interface LogState {
  data?: RepoLog;
  error?: string;
  loading: boolean;
  slow?: boolean;
  // The path filter `data` was read with; undefined for the whole history.
  filter?: string;
  // Newest commit of the last unfiltered read: what "seen" is anchored to while a filter is on.
  top?: string;
}

export interface LoadOptions {
  silent?: boolean;
}

const MIN_SYNC_GAP_MS = 30_000;
const AUTO_SYNC_MS = 120_000;
const RESCAN_MS = 600_000;
const RELOAD_POOL = 4;
const FETCH_POOL = 3;
const FETCH_TICK_MS = 5_000;
const FOCUS_FETCH_GAP_MS = 120_000;
const MUTE_GRACE_MS = 1_000;
const STATUS_THROTTLE_MS = 2_000;
const SLOW_MS = 1_000;
const VISIBLE_STATUS_MS = 30_000;

const pageHidden = () => typeof document !== "undefined" && document.hidden;
const isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

export function useStored<T>(key: string, initial: T, normalize?: (v: unknown) => T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? (JSON.parse(raw) as T) : initial;
      return normalize ? normalize(parsed) : parsed;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);
  return [value, setValue] as const;
}

async function runPool<T>(items: T[], size: number, task: (item: T) => Promise<unknown>) {
  const queue = items.slice();
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      while (queue.length) await task(queue.shift()!);
    }),
  );
}

const samePaths = (a: RepoInfo[], b: RepoInfo[]) =>
  a.length === b.length && a.every((r, i) => r.path === b[i].path && r.name === b[i].name && r.kind === b[i].kind && r.linkedTo === b[i].linkedTo);
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i]);

export function useBoard() {
  const [roots, setRoots] = useStored<string[]>("rgb.roots", []);
  const [lastSeen, setLastSeen] = useStored<Record<string, string>>("rgb.lastSeen", {});
  // Every repo the scan found; `repos` below leaves out the hidden ones, and only those are read, watched and fetched.
  const [scanned, setScanned] = useState<RepoInfo[]>([]);
  const [hiddenPaths, setHiddenPaths] = useStored<string[]>("rgb.hiddenRepos", [], normalizePaths);
  const [noAutoFetch, setNoAutoFetch] = useStored<string[]>("rgb.noAutoFetch", [], normalizePaths);
  const hiddenRef = useRef(new Set(hiddenPaths));
  hiddenRef.current = new Set(hiddenPaths);
  const noAutoFetchRef = useRef(new Set(noAutoFetch));
  noAutoFetchRef.current = new Set(noAutoFetch);
  const repos = useMemo(() => (hiddenPaths.length ? scanned.filter((r) => !hiddenPaths.includes(r.path)) : scanned), [scanned, hiddenPaths]);
  const [logs, setLogs] = useState<Record<string, LogState>>({});
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [sortEpoch, setSortEpoch] = useState(0);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  const lastSyncRef = useRef(0);
  const syncGen = useRef(0);
  const checkGen = useRef(0);
  const syncingRef = useRef(false);
  const logGen = useRef<Record<string, number>>({});
  const [fetchInterval, setFetchInterval] = useStored<number>("rgb.fetchInterval", 300_000, normalizeInterval);
  const [fetching, setFetching] = useState<Record<string, boolean>>({});
  const [fetchErrors, setFetchErrors] = useState<Record<string, string>>({});
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [fetchRetryAt, setFetchRetryAt] = useState<Record<string, number>>({});
  const [online, setOnline] = useState(isOnline);
  const [unwatched, setUnwatched] = useState<string[]>([]);
  const inFlight = useRef(new Set<string>());
  const reposRef = useRef<RepoInfo[]>([]);
  reposRef.current = repos;
  const scannedRef = useRef(scanned);
  scannedRef.current = scanned;
  const logsRef = useRef(logs);
  logsRef.current = logs;
  const visibleRef = useRef(new Set<string>());
  const lastFetchRef = useRef<Record<string, number>>({});
  const jitterRef = useRef<Record<string, number>>({});
  const failuresRef = useRef<Record<string, number>>({});
  const fetchIntervalRef = useRef(0);
  const muteRef = useRef<Record<string, number>>({});
  const pendingRef = useRef(new Set<string>());
  const startedAt = useRef(Date.now());
  const prevInterval = useRef<number | null>(null);
  const graceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [pathFilters, setPathFilters] = useState<Record<string, string>>({});
  const pathFiltersRef = useRef(pathFilters);
  const [fetchSlots] = useState(() => createSemaphore(FETCH_POOL));
  // The 2-minute check and the 30-second status reads share these slots, so together they never run more than RELOAD_POOL git reads.
  const [reloadSlots] = useState(() => createSemaphore(RELOAD_POOL));
  const lastReadRef = useRef<Record<string, number>>({});
  const lastRescanRef = useRef(Date.now());

  const loadLog = useCallback(
    async (path: string, opts: LoadOptions = {}) => {
      if (hiddenRef.current.has(path)) return;
      const gen = (logGen.current[path] ?? 0) + 1;
      logGen.current[path] = gen;
      let slowTimer: ReturnType<typeof setTimeout> | undefined;
      if (!opts.silent) {
        setLogs((prev) => ({ ...prev, [path]: { ...prev[path], loading: true } }));
      } else {
        // Background refreshes stay invisible unless they drag past a second.
        slowTimer = setTimeout(() => {
          if (logGen.current[path] !== gen) return;
          setLogs((prev) => (prev[path] ? { ...prev, [path]: { ...prev[path], slow: true } } : prev));
        }, SLOW_MS);
      }
      const filter = pathFiltersRef.current[path];
      try {
        const data = await repoLog(path, undefined, filter);
        if (logGen.current[path] !== gen) return;
        const apply = () => setLogs((prev) => {
          const cur = prev[path];
          const same = !!cur?.data && cur.filter === filter && logKey(cur.data) === logKey(data);
          if (same && !cur.loading && !cur.error && !cur.slow) return prev;
          const top = filter ? cur?.top : data.commits[0]?.sha;
          return { ...prev, [path]: { data: same ? cur!.data : data, loading: false, filter, top } };
        });
        // A live update re-renders a 200-row tile (~50ms measured); as a transition it yields to input instead of
        // holding the main thread. A load the user asked for (button, filter) still lands at once.
        if (opts.silent) startTransition(apply);
        else apply();
        // A filtered log leaves most commits out; it says nothing about what the user has seen.
        if (filter) return;
        // Re-anchor when the remembered commit left the log (amend, rebase, deleted branch), or the badge would freeze at 0.
        setLastSeen((prev) => {
          const top = data.commits[0]?.sha;
          if (!top || (prev[path] && data.commits.some((c) => c.sha === prev[path]))) return prev;
          return { ...prev, [path]: top };
        });
      } catch (e) {
        if (logGen.current[path] !== gen) return;
        const error = String(e);
        // A filter git rejects (a path outside the repo, say) is dropped, so the tile does not stay stuck on it.
        const shown = logsRef.current[path]?.filter;
        if (filter !== shown && pathFiltersRef.current[path] === filter) {
          const { [path]: _bad, ...rest } = pathFiltersRef.current;
          pathFiltersRef.current = shown ? { ...rest, [path]: shown } : rest;
          setPathFilters(pathFiltersRef.current);
        }
        setLogs((prev) => {
          const cur = prev[path];
          if (cur?.error === error && !cur.loading && !cur.slow) return prev;
          return { ...prev, [path]: { data: cur?.data, error, loading: false, filter: cur?.filter, top: cur?.top } };
        });
      } finally {
        if (slowTimer) clearTimeout(slowTimer);
      }
    },
    [setLastSeen],
  );

  const patchUncommitted = useCallback((path: string, n: number) => {
    setLogs((prev) => {
      const cur = prev[path];
      if (!cur?.data || cur.data.uncommitted === n) return prev;
      return { ...prev, [path]: { ...cur, data: { ...cur.data, uncommitted: n } } };
    });
  }, []);

  const isMuted = (path: string) => (muteRef.current[path] ?? 0) > Date.now();

  // Safety net for events the watcher missed: compare a ref hash instead of re-reading the whole log.
  const checkOne = useCallback(
    async (path: string) => {
      const cur = logsRef.current[path]?.data;
      if (!cur) return loadLog(path, { silent: true });
      if (isMuted(path)) {
        // Mid-fetch: reload once the fetch finishes rather than lose what triggered this check.
        if (inFlight.current.has(path)) pendingRef.current.add(path);
        return;
      }
      try {
        lastReadRef.current[path] = Date.now();
        const fp = await repoFingerprint(path);
        const now = logsRef.current[path]?.data;
        if (!now) return;
        if (fp.refs !== now.fingerprint) await loadLog(path, { silent: true });
        else patchUncommitted(path, fp.uncommitted);
      } catch {
        await loadLog(path, { silent: true });
      }
    },
    [loadLog, patchUncommitted],
  );

  const scan = useCallback(async () => {
    const results = await Promise.allSettled(roots.map((r) => scanRepos(r)));
    const byPath = new Map<string, RepoInfo>();
    const errors: string[] = [];
    results.forEach((res, i) => {
      if (res.status === "fulfilled") res.value.forEach((r) => byPath.set(r.path, r));
      else errors.push(`${roots[i]}: ${String(res.reason)}`);
    });
    return { found: [...byPath.values()], errors };
  }, [roots]);

  const applyScan = (found: RepoInfo[], errors: string[]) => {
    setScanned((prev) => (samePaths(prev, found) ? prev : found));
    setScanErrors((prev) => (sameList(prev, errors) ? prev : errors));
  };

  const sync = useCallback(async () => {
    lastSyncRef.current = lastRescanRef.current = Date.now();
    const gen = ++syncGen.current;
    const stale = () => syncGen.current !== gen;
    syncingRef.current = true;
    setSyncing(true);
    const { found, errors } = await scan();
    if (stale()) return;
    applyScan(found, errors);
    const shown = found.filter((r) => !hiddenRef.current.has(r.path));
    let done = 0;
    setScanProgress({ done, total: shown.length });
    await runPool(shown, 4, async (r) => {
      if (stale()) return;
      await loadLog(r.path, { silent: true });
      done++;
      if (!stale()) setScanProgress({ done, total: shown.length });
    });
    if (stale()) return;
    syncingRef.current = false;
    setScanProgress(null);
    setSyncedAt(Date.now());
    setSyncing(false);
    // The logs above landed as transitions; as one too, the new epoch commits with them, so the order it takes sees
    // every log instead of sorting the last one to come in as if it had no commits.
    startTransition(() => setSortEpoch((n) => n + 1));
  }, [scan, loadLog]);

  // The 2-minute safety net only compares ref hashes of the repos already on the board; walking the folders is the slower rescan below.
  const check = useCallback(async () => {
    if (syncingRef.current || pageHidden() || Date.now() - lastSyncRef.current < MIN_SYNC_GAP_MS) return;
    lastSyncRef.current = Date.now();
    const gen = ++checkGen.current;
    await runPool(reposRef.current.map((r) => r.path), RELOAD_POOL, (p) => (checkGen.current !== gen ? Promise.resolve() : reloadSlots.run(() => checkOne(p))));
    if (checkGen.current === gen) setSyncedAt(Date.now());
  }, [checkOne, reloadSlots]);

  // Picks up repos cloned into or removed from the scanned folders without the user pressing sync.
  const rescan = useCallback(async () => {
    if (syncingRef.current || pageHidden()) return;
    lastRescanRef.current = Date.now();
    const gen = syncGen.current;
    const { found, errors } = await scan();
    if (syncingRef.current || syncGen.current !== gen) return;
    const known = new Set(reposRef.current.map((r) => r.path));
    applyScan(found, errors);
    await runPool(found.filter((r) => !known.has(r.path) && !hiddenRef.current.has(r.path)), RELOAD_POOL, (r) => loadLog(r.path, { silent: true }));
  }, [scan, loadLog]);

  useEffect(() => {
    sync();
  }, [sync]);

  useEffect(() => {
    const timer = window.setInterval(check, AUTO_SYNC_MS);
    return () => window.clearInterval(timer);
  }, [check]);

  // Unstaged edits only reach the watcher on some setups; tiles on screen re-read their count more often than the 2-minute check.
  useEffect(() => {
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy || syncingRef.current || pageHidden()) return;
      const paths = reposRef.current.map((r) => r.path).filter((p) => visibleRef.current.has(p) && logsRef.current[p]?.data);
      if (!paths.length) return;
      busy = true;
      try {
        await runPool(paths, RELOAD_POOL, (p) =>
          reloadSlots.run(async () => {
            // The 2-minute check may have just read it: its fingerprint already carries the count.
            if (Date.now() - (lastReadRef.current[p] ?? 0) < VISIBLE_STATUS_MS) return;
            lastReadRef.current[p] = Date.now();
            await repoStatus(p).then((n) => patchUncommitted(p, n), () => {});
          }),
        );
      } finally {
        busy = false;
      }
    }, VISIBLE_STATUS_MS);
    return () => window.clearInterval(timer);
  }, [patchUncommitted, reloadSlots]);

  useEffect(() => {
    const timer = window.setInterval(rescan, RESCAN_MS);
    return () => window.clearInterval(timer);
  }, [rescan]);

  useEffect(() => {
    const paths = repos.map((r) => r.path);
    watchRepos(paths).then(
      // null: a newer watch call superseded this one and will report instead.
      (u) => u && setUnwatched((prev) => (sameList(prev, u) ? prev : u)),
      () => setUnwatched(paths),
    );
  }, [repos]);

  const statusThrottle = useMemo(
    () =>
      createKeyedThrottle((path) => {
        repoStatus(path).then((n) => patchUncommitted(path, n), () => {});
      }, STATUS_THROTTLE_MS),
    [patchUncommitted],
  );
  useEffect(() => () => statusThrottle.cancel(), [statusThrottle]);

  useEffect(() => {
    const known = (p: string) => reposRef.current.some((r) => r.path === p);
    // A rescan after dropped OS events names every repo: compare fingerprints first and keep the git process count bounded.
    const refreshAll = (live: string[]) => runPool(live, RELOAD_POOL, live.length > RELOAD_POOL ? checkOne : (p: string) => loadLog(p, { silent: true }));
    // HEAD and local branches: a commit, checkout or reset by the user. Our fetch never writes these, so they always show at once.
    const offRefs = listen<string[]>("repo-changed", (e) => {
      refreshAll(e.payload.filter(known));
    });
    // Remote-tracking refs, tags and packed-refs: what our own fetch writes, so these wait while it runs.
    const offRemote = listen<string[]>("repo-remote-changed", (e) => {
      const live: string[] = [];
      for (const p of e.payload.filter(known)) {
        if (!isMuted(p)) live.push(p);
        // Our own fetch is writing refs; it reloads once when it finishes.
        else if (inFlight.current.has(p)) pendingRef.current.add(p);
        // The grace window after our fetch: most likely its late ref writes, but it may be a real commit, so check once it closes.
        else if (!graceTimers.current[p]) {
          graceTimers.current[p] = setTimeout(() => {
            delete graceTimers.current[p];
            checkOne(p);
          }, Math.max(0, muteRef.current[p] - Date.now()) + 20);
        }
      }
      refreshAll(live);
    });
    const offStatus = listen<string[]>("repo-status-changed", (e) => {
      e.payload.filter(known).forEach((p) => statusThrottle.call(p));
    });
    const grace = graceTimers.current;
    return () => {
      offRefs.then((f) => f());
      offRemote.then((f) => f());
      offStatus.then((f) => f());
      Object.values(grace).forEach(clearTimeout);
      graceTimers.current = {};
    };
  }, [loadLog, checkOne, statusThrottle]);

  const fetchErrorsRef = useRef(fetchErrors);
  fetchErrorsRef.current = fetchErrors;
  // When the auto fetch will next try a repo that is failing; undefined when it is not failing or auto fetch is off.
  const retryAt = useCallback((path: string) => {
    const interval = fetchIntervalRef.current;
    const n = failuresRef.current[path];
    if (!n || !interval) return undefined;
    return (lastFetchRef.current[path] ?? 0) + backoffDelay(interval, n) + (jitterRef.current[path] ?? 0);
  }, []);

  // Focus and 'online' catch-ups skip a repo in backoff, or they would retry it every time the window comes back.
  const backingOff = useCallback((path: string, now: number) => (failuresRef.current[path] ?? 0) > 1 && (retryAt(path) ?? 0) > now, [retryAt]);

  // Every fetch path (timer, focus, button) shares the same FETCH_POOL slots; inFlight is claimed while queued so a repo is never queued twice.
  const fetchOne = useCallback(
    async (path: string) => {
      if (!isOnline()) return false;
      if (inFlight.current.has(path)) return true;
      inFlight.current.add(path);
      let ok = true;
      await fetchSlots.run(async () => {
        muteRef.current[path] = Infinity;
        setFetching((prev) => ({ ...prev, [path]: true }));
        let moved = false;
        let failed: string | null = null;
        try {
          moved = await fetchRepo(path);
          delete failuresRef.current[path];
          setFetchErrors((prev) => {
            if (!(path in prev)) return prev;
            const { [path]: _gone, ...rest } = prev;
            return rest;
          });
        } catch (e) {
          ok = false;
          // Lost the network mid-fetch: not this repo's fault, so it neither counts as a failure nor backs off.
          if (isOnline()) failed = String(e);
        } finally {
          lastFetchRef.current[path] = Date.now();
          jitterRef.current[path] = randomJitter();
          if (failed !== null) {
            const error = failed;
            const same = fetchErrorsRef.current[path] === error;
            failuresRef.current[path] = same ? (failuresRef.current[path] ?? 1) + 1 : 1;
            if (!hiddenRef.current.has(path)) setFetchErrors((prev) => (prev[path] === error ? prev : { ...prev, [path]: error }));
          }
          setFetchRetryAt((prev) => {
            const at = retryAt(path);
            if (prev[path] === at) return prev;
            const { [path]: _old, ...rest } = prev;
            return at === undefined ? rest : { ...rest, [path]: at };
          });
          muteRef.current[path] = Date.now() + MUTE_GRACE_MS;
          const pending = pendingRef.current.delete(path);
          inFlight.current.delete(path);
          setFetching(({ [path]: _done, ...rest }) => rest);
          if (moved || pending) loadLog(path, { silent: true });
        }
      });
      return ok;
    },
    [loadLog, fetchSlots, retryAt],
  );

  const fetchMany = useCallback(
    async (paths: string[]) => {
      // Offline every fetch would fail the same way; the toolbar says 오프라인 instead and 'online' catches up.
      if (!paths.length || !isOnline()) return 0;
      let failed = 0;
      await runPool(visibleFirst(paths, visibleRef.current), FETCH_POOL, async (p) => {
        if (!(await fetchOne(p))) failed++;
      });
      setFetchedAt(Date.now());
      return failed;
    },
    [fetchOne],
  );

  const fetchAll = useCallback(() => fetchMany(reposRef.current.map((r) => r.path)), [fetchMany]);

  useEffect(() => {
    if (prevInterval.current !== null) startedAt.current = firstRoundStart(prevInterval.current, fetchInterval, startedAt.current, Date.now());
    prevInterval.current = fetchInterval;
    fetchIntervalRef.current = fetchInterval;
    setFetchRetryAt((prev) => {
      const next: Record<string, number> = {};
      for (const p of Object.keys(failuresRef.current)) {
        const at = retryAt(p);
        if (at !== undefined) next[p] = at;
      }
      return Object.keys(next).length || Object.keys(prev).length ? next : prev;
    });
    if (!fetchInterval) return;
    let busy = false;
    const tick = async () => {
      if (busy || pageHidden() || !isOnline()) return;
      const paths = reposRef.current.map((r) => r.path).filter((p) => !noAutoFetchRef.current.has(p));
      for (const p of paths) if (!(p in jitterRef.current)) jitterRef.current[p] = randomJitter();
      const due = dueForFetch({
        now: Date.now(), paths, interval: fetchInterval, startedAt: startedAt.current,
        lastFetch: lastFetchRef.current, jitter: jitterRef.current, visible: visibleRef.current, inFlight: inFlight.current,
        failures: failuresRef.current,
      });
      if (!due.length) return;
      busy = true;
      try {
        await fetchMany(due);
      } finally {
        busy = false;
      }
    };
    tick();
    const timer = window.setInterval(tick, FETCH_TICK_MS);
    return () => window.clearInterval(timer);
  }, [fetchInterval, fetchMany, retryAt]);

  useEffect(() => {
    const onFocus = () => {
      check();
      if (Date.now() - lastRescanRef.current >= RESCAN_MS) rescan();
      if (!fetchInterval) return;
      const now = Date.now();
      const stale = [...visibleRef.current].filter((p) => !noAutoFetchRef.current.has(p) && now - (lastFetchRef.current[p] ?? 0) > FOCUS_FETCH_GAP_MS && !backingOff(p, now));
      fetchMany(stale);
    };
    const onVisibility = () => {
      if (!pageHidden()) onFocus();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [check, rescan, fetchInterval, fetchMany, backingOff]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      if (!fetchInterval || pageHidden()) return;
      // The tiles on screen first; the rest were left due while offline, so the next tick picks them up.
      const now = Date.now();
      fetchMany(reposRef.current.map((r) => r.path).filter((p) => visibleRef.current.has(p) && !noAutoFetchRef.current.has(p) && !backingOff(p, now)));
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [fetchInterval, fetchMany, backingOff]);

  const setPathFilter = useCallback(
    (path: string, filter: string | null) => {
      const f = filter?.trim() || undefined;
      if (pathFiltersRef.current[path] === f) return;
      const { [path]: _old, ...rest } = pathFiltersRef.current;
      pathFiltersRef.current = f ? { ...rest, [path]: f } : rest;
      setPathFilters(pathFiltersRef.current);
      loadLog(path);
    },
    [loadLog],
  );

  const markVisible = useCallback((path: string, visible: boolean) => {
    if (visible) visibleRef.current.add(path);
    else visibleRef.current.delete(path);
  }, []);

  // replace: the "폴더 바꾸기" empty state swaps the folders that held no repos for the picked one.
  const addRoot = useCallback(async (replace = false) => {
    const picked = await open({ directory: true, multiple: false, title: "레포가 들어 있는 폴더 선택" });
    if (typeof picked !== "string") return;
    setRoots((prev) => (replace ? [picked] : prev.includes(picked) ? prev : [...prev, picked]));
  }, [setRoots]);

  const removeRoot = useCallback((root: string) => setRoots((prev) => prev.filter((r) => r !== root)), [setRoots]);

  const restoreRoot = useCallback(
    (root: string, index: number) => setRoots((prev) => (prev.includes(root) ? prev : [...prev.slice(0, index), root, ...prev.slice(index)])),
    [setRoots],
  );

  const markSeen = useCallback(
    (path: string) => {
      const top = seenAnchor(logsRef.current[path]);
      if (top) setLastSeen((prev) => (prev[path] === top ? prev : { ...prev, [path]: top }));
    },
    [setLastSeen],
  );

  const markAllSeen = useCallback(() => {
    setLastSeen((prev) => {
      let next = prev;
      for (const [path, log] of Object.entries(logsRef.current)) {
        const top = seenAnchor(log);
        if (top && next[path] !== top) next = { ...next, [path]: top };
      }
      return next;
    });
  }, [setLastSeen]);

  const hideRepo = useCallback(
    (path: string) => {
      setHiddenPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
      // Updated here, not on the next render, so a fetch finishing in between does not read the log back in.
      hiddenRef.current = new Set([...hiddenRef.current, path]);
      // A read still on its way would put the dropped log back.
      logGen.current[path] = (logGen.current[path] ?? 0) + 1;
      visibleRef.current.delete(path);
      setLogs(({ [path]: _gone, ...rest }) => rest);
      setFetchErrors((prev) => {
        if (!(path in prev)) return prev;
        const { [path]: _gone, ...rest } = prev;
        return rest;
      });
    },
    [setHiddenPaths],
  );

  const showRepo = useCallback(
    (path: string) => {
      if (!hiddenRef.current.has(path)) return;
      setHiddenPaths((prev) => prev.filter((p) => p !== path));
      hiddenRef.current = new Set([...hiddenRef.current].filter((p) => p !== path));
      if (scannedRef.current.some((r) => r.path === path)) loadLog(path);
    },
    [setHiddenPaths, loadLog],
  );

  const toggleAutoFetch = useCallback(
    (path: string) => setNoAutoFetch((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path])),
    [setNoAutoFetch],
  );

  const hidden = useMemo(
    () => hiddenPaths.map((path) => ({ path, name: scanned.find((r) => r.path === path)?.name ?? path.split("/").pop() ?? path })),
    [hiddenPaths, scanned],
  );

  // The hidden repos the scan still finds, for pickers that list every registered repo.
  const hiddenRepos = useMemo(() => scanned.filter((r) => hiddenPaths.includes(r.path)), [scanned, hiddenPaths]);

  const freshCount = useCallback(
    (path: string) => freshCountOf(logs[path], lastSeen[path]),
    [logs, lastSeen],
  );

  return {
    roots, repos, logs, syncedAt, syncing, sortEpoch, scanProgress, scanErrors, sync, loadLog, addRoot, removeRoot, restoreRoot, markSeen, markAllSeen, freshCount,
    fetchInterval, setFetchInterval, fetching, fetchErrors, fetchRetryAt, online, fetchedAt, fetchOne, fetchAll, unwatched, markVisible,
    pathFilters, setPathFilter, hidden, hiddenRepos, hideRepo, showRepo, noAutoFetch, toggleAutoFetch,
  };
}
