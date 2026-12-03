import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { repoLog, scanRepos, type RepoInfo, type RepoLog } from "../lib/git";

export interface LogState {
  data?: RepoLog;
  error?: string;
  loading: boolean;
}

const MIN_SYNC_GAP_MS = 30_000;
const AUTO_SYNC_MS = 120_000;

function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);
  return [value, setValue] as const;
}

async function runPool<T>(items: T[], size: number, task: (item: T) => Promise<void>) {
  const queue = items.slice();
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      while (queue.length) await task(queue.shift()!);
    }),
  );
}

export function useBoard() {
  const [roots, setRoots] = useStored<string[]>("rgb.roots", []);
  const [lastSeen, setLastSeen] = useStored<Record<string, string>>("rgb.lastSeen", {});
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [logs, setLogs] = useState<Record<string, LogState>>({});
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [scanErrors, setScanErrors] = useState<string[]>([]);
  const lastSyncRef = useRef(0);
  const syncGen = useRef(0);
  const logGen = useRef<Record<string, number>>({});

  const loadLog = useCallback(
    async (path: string) => {
      const gen = (logGen.current[path] ?? 0) + 1;
      logGen.current[path] = gen;
      setLogs((prev) => ({ ...prev, [path]: { ...prev[path], loading: true } }));
      try {
        const data = await repoLog(path);
        if (logGen.current[path] !== gen) return;
        setLogs((prev) => ({ ...prev, [path]: { data, loading: false } }));
        // Re-anchor when the remembered commit left the log (amend, rebase, deleted branch), or the badge would freeze at 0.
        setLastSeen((prev) => {
          const top = data.commits[0]?.sha;
          if (!top || (prev[path] && data.commits.some((c) => c.sha === prev[path]))) return prev;
          return { ...prev, [path]: top };
        });
      } catch (e) {
        if (logGen.current[path] !== gen) return;
        setLogs((prev) => ({ ...prev, [path]: { ...prev[path], error: String(e), loading: false } }));
      }
    },
    [setLastSeen],
  );

  const sync = useCallback(
    async (force = true) => {
      if (!force && Date.now() - lastSyncRef.current < MIN_SYNC_GAP_MS) return;
      lastSyncRef.current = Date.now();
      const gen = ++syncGen.current;
      const stale = () => syncGen.current !== gen;
      setSyncing(true);
      const results = await Promise.allSettled(roots.map((r) => scanRepos(r)));
      const byPath = new Map<string, RepoInfo>();
      const errors: string[] = [];
      results.forEach((res, i) => {
        if (res.status === "fulfilled") res.value.forEach((r) => byPath.set(r.path, r));
        else errors.push(`${roots[i]}: ${String(res.reason)}`);
      });
      if (stale()) return;
      const found = [...byPath.values()];
      setRepos(found);
      setScanErrors(errors);
      await runPool(found, 4, (r) => (stale() ? Promise.resolve() : loadLog(r.path)));
      if (stale()) return;
      setSyncedAt(Date.now());
      setSyncing(false);
    },
    [roots, loadLog],
  );

  useEffect(() => {
    sync();
  }, [sync]);

  useEffect(() => {
    const onFocus = () => sync(false);
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => sync(false), AUTO_SYNC_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [sync]);

  const addRoot = useCallback(async () => {
    const picked = await open({ directory: true, multiple: false, title: "레포가 들어 있는 폴더 선택" });
    if (typeof picked === "string" && !roots.includes(picked)) setRoots([...roots, picked]);
  }, [roots, setRoots]);

  const removeRoot = useCallback((root: string) => setRoots(roots.filter((r) => r !== root)), [roots, setRoots]);

  const markSeen = useCallback(
    (path: string) => {
      const top = logs[path]?.data?.commits[0]?.sha;
      if (top) setLastSeen((prev) => ({ ...prev, [path]: top }));
    },
    [logs, setLastSeen],
  );

  const freshCount = useCallback(
    (path: string) => {
      const commits = logs[path]?.data?.commits ?? [];
      const idx = commits.findIndex((c) => c.sha === lastSeen[path]);
      return idx > 0 ? idx : 0;
    },
    [logs, lastSeen],
  );

  return { roots, repos, logs, syncedAt, syncing, scanErrors, sync, loadLog, addRoot, removeRoot, markSeen, freshCount };
}
