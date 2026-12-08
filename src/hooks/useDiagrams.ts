import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  cancelDiagram, createDiagram, deleteDiagram, DIAGRAM_JOB_EVENT, diagramJobs, diagramStaleness, listDiagrams, renameDiagram,
  type DiagramEvent, type DiagramJobEvent, type DiagramMeta, type DiagramRequest,
} from "../lib/diagrams";
import { applyJobEvent, jobFromInfo, jobFromRequest, type JobView } from "../lib/diagramUi";

// A finished job's row says so for a moment, then makes room again.
export const DONE_LINGER_MS = 5_000;

export interface DiagramsState {
  list: DiagramMeta[];
  jobs: JobView[];
  create: (req: DiagramRequest) => Promise<string>;
  cancel: (jobId: string) => void;
  dismiss: (jobId: string) => void;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Commits the diagram's base ref gained since; undefined until asked (it asks, once per `key`). */
  staleness: (d: DiagramMeta, key: string) => number | null | undefined;
}

export function useDiagrams(enabled: boolean, onDone: (meta: DiagramMeta) => void, onFailed: (job: JobView) => void): DiagramsState {
  const [list, setList] = useState<DiagramMeta[]>([]);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [, bump] = useState(0);
  const stale = useRef(new Map<string, number | null>());
  const asking = useRef(new Set<string>());
  const done = useRef(onDone);
  done.current = onDone;
  const failed = useRef(onFailed);
  failed.current = onFailed;
  // Jobs this page started hear their events on their own channel; the global event is for the rest (re-attached ones).
  const own = useRef(new Set<string>());
  const creating = useRef(0);
  // Global events for a job not known yet: one being created here (dropped once its id is back) or another page's.
  const orphans = useRef(new Map<string, DiagramEvent[]>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  };

  // The jobs as of the last change, read synchronously by the event handlers; state follows it for rendering.
  const jobsNow = useRef<JobView[]>([]);
  const setJobsNow = useCallback((f: (prev: JobView[]) => JobView[]) => {
    jobsNow.current = f(jobsNow.current);
    setJobs(jobsNow.current);
  }, []);

  const apply = useCallback((jobId: string, e: DiagramEvent) => {
    const j = jobsNow.current.find((x) => x.jobId === jobId);
    if (!j) return;
    const next = applyJobEvent(j, e);
    if (next === j) return;
    if (next.reason === "cancelled") return setJobsNow((prev) => prev.filter((x) => x.jobId !== jobId));
    setJobsNow((prev) => prev.map((x) => (x.jobId === jobId ? next : x)));
    if (next.state === "done" && next.meta) {
      const meta = next.meta;
      setList((prev) => [meta, ...prev.filter((d) => d.id !== meta.id)]);
      later(() => setJobsNow((prev) => prev.filter((x) => x.jobId !== jobId)), DONE_LINGER_MS);
      done.current(meta);
    } else if (next.state === "failed") failed.current(next);
  }, [setJobsNow]);

  const adopt = useCallback(async () => {
    const got = await diagramJobs().catch(() => null);
    const infos = Array.isArray(got) ? got : [];
    setJobsNow((prev) => {
      const known = new Set(prev.map((j) => j.jobId));
      return [...prev, ...infos.filter((i) => !known.has(i.jobId) && !own.current.has(i.jobId)).map(jobFromInfo)];
    });
    for (const [id, events] of orphans.current) {
      if (own.current.has(id)) continue;
      orphans.current.delete(id);
      const finished = events.find((e): e is Extract<DiagramEvent, { type: "done" }> => e.type === "done");
      if (finished && !infos.some((i) => i.jobId === id)) {
        setList((prev) => [finished.meta, ...prev.filter((d) => d.id !== finished.meta.id)]);
        continue;
      }
      // Ended before diagram_jobs could name it: its repo is unknown, so there is no row, but the failure is still told.
      const failure = events.find((e): e is Extract<DiagramEvent, { type: "failed" }> => e.type === "failed");
      if (failure && failure.reason !== "cancelled" && !infos.some((i) => i.jobId === id) && !jobsNow.current.some((j) => j.jobId === id)) {
        failed.current({ jobId: id, repoPath: "", request: "", state: "failed", logs: [], reason: failure.reason, message: failure.message });
        continue;
      }
      for (const e of events) apply(id, e);
    }
  }, [apply, setJobsNow]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    listDiagrams().then((l) => alive && Array.isArray(l) && setList(l)).catch(() => {});
    void adopt();
    let unlisten: (() => void) | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    listen<DiagramJobEvent>(DIAGRAM_JOB_EVENT, ({ payload }) => {
      const { jobId, ...e } = payload;
      if (own.current.has(jobId)) return;
      if (jobsNow.current.some((j) => j.jobId === jobId)) return apply(jobId, e as DiagramEvent);
      orphans.current.set(jobId, [...(orphans.current.get(jobId) ?? []), e as DiagramEvent]);
      // Wait for any create in flight to learn its id before asking which jobs exist.
      clearTimeout(pending);
      pending = setTimeout(function retry() {
        if (creating.current > 0) pending = setTimeout(retry, 100);
        else void adopt();
      }, 50);
    }).then((u) => (alive ? (unlisten = u) : u())).catch(() => {});
    const t = timers.current;
    return () => {
      alive = false;
      unlisten?.();
      clearTimeout(pending);
      for (const x of t) clearTimeout(x);
      t.clear();
    };
  }, [enabled, adopt, apply]);

  const create = useCallback(async (req: DiagramRequest) => {
    if (!req.repoPath) throw "저장소를 먼저 고르세요";
    let id: string | null = null;
    const early: DiagramEvent[] = [];
    creating.current++;
    try {
      id = await createDiagram(req, (e) => (id ? apply(id, e) : early.push(e)));
    } finally {
      creating.current--;
    }
    own.current.add(id);
    orphans.current.delete(id);
    setJobsNow((prev) => [...prev, jobFromRequest(id!, req)]);
    for (const e of early) apply(id, e);
    return id;
  }, [apply, setJobsNow]);

  const cancel = useCallback((jobId: string) => {
    cancelDiagram(jobId).catch(() => setJobsNow((prev) => prev.filter((j) => j.jobId !== jobId)));
  }, [setJobsNow]);

  const dismiss = useCallback((jobId: string) => setJobsNow((prev) => prev.filter((j) => j.jobId !== jobId)), [setJobsNow]);

  const rename = useCallback(async (id: string, title: string) => {
    const meta = await renameDiagram(id, title);
    setList((prev) => prev.map((d) => (d.id === id ? meta : d)));
  }, []);

  const remove = useCallback(async (id: string) => {
    await deleteDiagram(id);
    setList((prev) => prev.filter((d) => d.id !== id));
  }, []);

  const staleness = useCallback((d: DiagramMeta, key: string) => {
    const k = `${d.repoPath}\n${d.baseRef}\n${d.baseSha}\n${key}`;
    if (stale.current.has(k)) return stale.current.get(k);
    if (!asking.current.has(k)) {
      asking.current.add(k);
      diagramStaleness(d).catch(() => null).then((n) => {
        stale.current.set(k, n ?? null);
        asking.current.delete(k);
        bump((x) => x + 1);
      });
    }
    return undefined;
  }, []);

  return { list, jobs, create, cancel, dismiss, rename, remove, staleness };
}
