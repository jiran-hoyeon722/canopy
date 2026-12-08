import { useCallback, useEffect, useRef, useState } from "react";
import { claudeStatus, normalizeClaudeStatus, type ClaudeStatus } from "../lib/claude";

export interface ClaudeStatusState {
  status: ClaudeStatus | null;
  checking: boolean;
  error: string | null;
  recheck: () => void;
}

// Installing or logging in happens in another app, so coming back to the window re-checks (the backend caches a minute otherwise).
export function useClaudeStatus(): ClaudeStatusState {
  const [status, setStatus] = useState<ClaudeStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const run = useCallback(async (force: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      const s = normalizeClaudeStatus(await claudeStatus(force));
      if (!s) throw "Claude Code 상태를 읽지 못했습니다";
      setStatus(s);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void run(false);
    const onFocus = () => void run(true);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [run]);

  return { status, checking, error, recheck: useCallback(() => void run(true), [run]) };
}
