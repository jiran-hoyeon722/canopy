import type { PackedTokens } from "./tokens";

export type ThemeSpec = { kind: "builtin"; id: string } | { kind: "raw"; name: string; theme: object };

export interface HighlightRequest {
  id: number;
  lang: string;
  theme: ThemeSpec;
  // The color tokens are drawn on; colors too close to it are adjusted to stay readable.
  bg: string;
  docs: ({ code: string; want: number[] } | null)[];
}

export interface HighlightResponse {
  id: number;
  ok: boolean;
  docs: (PackedTokens | null)[];
  fg: string;
  error?: string;
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (res: HighlightResponse) => void>();

// Created on the first diff that needs color, so Shiki never loads for people who never open one.
function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === "undefined") return null;
  worker = new Worker(new URL("./highlight.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<HighlightResponse>) => {
    waiting.get(e.data.id)?.(e.data);
    waiting.delete(e.data.id);
  };
  worker.onerror = () => {
    for (const done of waiting.values()) done({ id: -1, ok: false, docs: [], fg: "", error: "worker failed" });
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export interface CancelRequest {
  cancel: number;
}

// Aborting drops the job if the worker has not reached it yet (or stops it between the two sides), so a file the
// user already left does not hold up the next one.
export function tokenize(req: Omit<HighlightRequest, "id">, signal?: AbortSignal): Promise<HighlightResponse> {
  const w = getWorker();
  if (!w) return Promise.resolve({ id: -1, ok: false, docs: [], fg: "", error: "no worker" });
  if (signal?.aborted) return Promise.resolve({ id: -1, ok: false, docs: [], fg: "", error: "cancelled" });
  const id = ++seq;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    w.postMessage({ ...req, id });
    signal?.addEventListener("abort", () => {
      if (!waiting.delete(id)) return;
      w.postMessage({ cancel: id } satisfies CancelRequest);
      resolve({ id, ok: false, docs: [], fg: "", error: "cancelled" });
    }, { once: true });
  });
}

export interface Highlighted {
  docs: (PackedTokens | null)[];
  // Per patch line: [doc, line in that doc's tokens].
  at: (readonly [number, number] | undefined)[];
  fg: string;
}

const CACHE_MAX = 40;
const cache = new Map<string, Highlighted>();

// Keyed by theme, file, both revisions and the patch text, so a changed working tree never shows stale colors.
export function cached(key: string): Highlighted | undefined {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

export function remember(key: string, value: Highlighted) {
  cache.set(key, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}
