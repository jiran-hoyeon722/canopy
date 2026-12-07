import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useStored } from "./useBoard";
import { checkUpdate, dueForCheck, normalizeUpdate, type UpdateInfo } from "../lib/update";

// Leaves the first load (repo list, graphs) alone; the check is never urgent.
export const AUTO_CHECK_DELAY_MS = 3000;

export interface UpdateNote {
  error: boolean;
  text: string;
}

export function useUpdateCheck() {
  const [auto, setAuto] = useStored<boolean>("rgb.updateAuto", true, (v) => v !== false);
  const [lastCheck, setLastCheck] = useStored<number>("rgb.updateLastCheck", 0, (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0));
  const [saved, setSaved] = useStored<UpdateInfo | null>("rgb.updateInfo", null, normalizeUpdate);
  const [dismissed, setDismissed] = useStored<string>("rgb.updateDismissed", "", (v) => (typeof v === "string" ? v : ""));
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<UpdateNote | null>(null);
  const busy = useRef(false);
  const latest = useRef({ lastCheck, saved });
  latest.current = { lastCheck, saved };

  // Only a success is recorded, so a launch while offline tries again on the next one.
  const run = useCallback(async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (manual) {
      setChecking(true);
      setNote(null);
    }
    try {
      const info = normalizeUpdate(await checkUpdate());
      if (!info) throw "업데이트 정보를 읽지 못했습니다";
      setSaved(info);
      setLastCheck(Date.now());
      if (manual) setNote(info.newer ? null : { error: false, text: `최신 버전입니다 (v${info.current})` });
    } catch (e) {
      if (manual) setNote({ error: true, text: String(e) });
    } finally {
      busy.current = false;
      if (manual) setChecking(false);
    }
  }, [setSaved, setLastCheck]);

  useEffect(() => {
    let live = true;
    getVersion().then((v) => live && setVersion(v), () => {});
    return () => {
      live = false;
    };
  }, []);

  // A result saved by another version (the app was updated since) is stale, so it does not wait out the day.
  useEffect(() => {
    if (!auto || !version) return;
    const { lastCheck: last, saved: prev } = latest.current;
    if (!dueForCheck(last, Date.now()) && !(prev && prev.current !== version)) return;
    const t = setTimeout(() => void run(false), AUTO_CHECK_DELAY_MS);
    return () => clearTimeout(t);
  }, [auto, version, run]);

  const info = saved && version && saved.current === version ? saved : null;
  const available = info?.newer ? info : null;
  return {
    auto, setAuto, lastCheck, checking, note, available,
    check: () => void run(true),
    banner: available && dismissed !== available.latest ? available : null,
    dismiss: () => available && setDismissed(available.latest),
  };
}
