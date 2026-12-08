import { useCallback, useEffect, useRef, useState } from "react";
import { claudeAccount, claudeUsage, normalizeAccount, normalizeUsage, probeClaudeUsage, type ClaudeAccount, type UsageSnapshot } from "../lib/claudeUsage";
import type { JobView } from "../lib/diagramUi";

export interface ClaudeAccountState {
  account: ClaudeAccount | null;
  /** The first answer has come back (null then means not installed or unreadable). */
  loaded: boolean;
  checking: boolean;
  recheck: () => void;
}

/** Asked when the page opens, when the window regains focus and after every status check (all served from the backend's cache). */
export function useClaudeAccount(statusCheckedAt: number | undefined): ClaudeAccountState {
  const [account, setAccount] = useState<ClaudeAccount | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);
  const seq = useRef(0);

  const run = useCallback(async (force: boolean) => {
    const mine = ++seq.current;
    if (force) setChecking(true);
    try {
      const a = normalizeAccount(await claudeAccount(force));
      if (alive.current && mine === seq.current) setAccount(a);
    } catch {
      if (alive.current && mine === seq.current) setAccount(null);
    } finally {
      if (alive.current && mine === seq.current) {
        setLoaded(true);
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    const onFocus = () => void run(false);
    window.addEventListener("focus", onFocus);
    return () => {
      alive.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [run]);

  useEffect(() => {
    void run(false);
  }, [run, statusCheckedAt]);

  return { account, loaded, checking, recheck: useCallback(() => void run(true), [run]) };
}

export interface ClaudeUsageState {
  usage: UsageSnapshot | null;
  probing: boolean;
  error: string | null;
  /** The one call that spends usage: only from the user's click. */
  probe: () => void;
}

// Jobs that have ended, by id: a new one means the runner may have just stored fresher limits.
const endedKey = (jobs: JobView[]) => jobs.filter((j) => j.state === "done" || j.state === "failed").map((j) => j.jobId).sort().join(",");

export function useClaudeUsage(jobs: JobView[]): ClaudeUsageState {
  const [usage, setUsage] = useState<UsageSnapshot | null>(null);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const ended = endedKey(jobs);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // A file read, no claude run: also on window focus, since a diagram made elsewhere in the app may have refreshed it.
  const read = useCallback(() => {
    claudeUsage().then((u) => alive.current && !busy.current && setUsage(normalizeUsage(u))).catch(() => {});
  }, []);
  useEffect(read, [read, ended]);
  useEffect(() => {
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [read]);

  const probe = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setProbing(true);
    setError(null);
    probeClaudeUsage()
      .then((u) => {
        if (!alive.current) return;
        const s = normalizeUsage(u);
        if (s) setUsage(s);
        else setError("사용량 정보를 읽지 못했습니다");
      })
      .catch((e) => alive.current && setError(String(e)))
      .finally(() => {
        busy.current = false;
        if (alive.current) setProbing(false);
      });
  }, []);

  return { usage, probing, error, probe };
}
