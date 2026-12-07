// @vitest-environment jsdom
// Render benchmark for the whole board: 62 repos x 200 commits. Skipped unless BENCH=1; BENCH_LOGS=<json> swaps the
// synthetic logs for a dump of real ones ([{ path, name, log }]).
import { act, cleanup, render } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import App from "../App";
import type { Commit, RepoLog } from "../lib/git";
import { commit } from "../lib/fixtures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: async () => {} }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const REPOS = 62;
const COMMITS = 200;

// Trunk with feature branches forking off and merging back, a few open at once, like a busy app repo.
export function synthLog(seed: number, n = COMMITS): RepoLog {
  let s = seed * 7919 + 1;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const commits: Commit[] = [];
  const sha = (i: number) => `${seed.toString(16).padStart(4, "0")}${i.toString(16).padStart(36, "0")}`;
  // Built oldest first, then reversed: open branches hold the index of their latest commit.
  const open: { name: string; tip: number }[] = [];
  let trunk = -1;
  for (let i = 0; i < n; i++) {
    const t = 1_700_000_000 + i * 600;
    const r = rand();
    if (open.length && r < 0.15) {
      const b = open.splice(Math.floor(rand() * open.length), 1)[0];
      commits.push(commit(sha(i), [sha(trunk), sha(b.tip)].filter((_, k) => k > 0 || trunk >= 0), t, [], `Merge branch '${b.name}'`));
      trunk = i;
    } else if (open.length < 4 && r < 0.3 && trunk >= 0) {
      open.push({ name: `feat/${seed}-${i}`, tip: i });
      commits.push(commit(sha(i), [sha(trunk)], t, [], `start feature ${i}`));
    } else if (open.length && r < 0.65) {
      const b = open[Math.floor(rand() * open.length)];
      commits.push(commit(sha(i), [sha(b.tip)], t, [], `work on ${b.name} ${i}`));
      b.tip = i;
    } else {
      commits.push(commit(sha(i), trunk >= 0 ? [sha(trunk)] : [], t, [], `fix: trunk change number ${i}`));
      trunk = i;
    }
  }
  commits[trunk].refs.push({ name: "main", kind: "local", isHead: true }, { name: "origin/main", kind: "remote", isHead: false });
  open.forEach((b, k) => commits[b.tip].refs.push({ name: b.name, kind: k % 2 ? "remote" : "local", isHead: false }));
  commits.reverse();
  return { head: sha(trunk), branch: "main", uncommitted: seed % 3, fingerprint: `fp${seed}`, ahead: 0, behind: 0, hasUpstream: true, unpushedBranches: [], hasRemote: true, stashes: 0, commits };
}

async function loadData(): Promise<{ path: string; name: string; log: RepoLog }[]> {
  if (env.BENCH_LOGS) {
    const fs = await import(/* @vite-ignore */ "node:fs" as string);
    return JSON.parse(fs.readFileSync(env.BENCH_LOGS, "utf8"));
  }
  return Array.from({ length: REPOS }, (_, i) => ({ path: `/w/repo-${i}`, name: `repo-${i}`, log: synthLog(i + 1) }));
}

// A 2-column window three tiles tall over the grid; an observer with a rootMargin sees one more row each way.
const SHOWN = 6;
class FakeIO {
  constructor(private cb: (e: { isIntersecting: boolean; target: Element }[]) => void, private opts: { rootMargin?: string } = {}) {}
  observe(el: Element) {
    const i = [...document.querySelectorAll(".tile")].indexOf(el);
    const reach = SHOWN + (this.opts.rootMargin ? 2 : 0);
    setTimeout(() => this.cb([{ isIntersecting: i >= 0 && i < reach, target: el }]), 0);
  }
  unobserve() {}
  disconnect() {}
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe.skipIf(!env.BENCH)("board render benchmark", () => {
  it("loads 62 repos and applies one live update", async () => {
    vi.stubGlobal("IntersectionObserver", FakeIO);
    const data = await loadData();
    const logs = new Map(data.map((d) => [d.path, d.log]));
    const calls: Record<string, number> = {};
    const handlers: Record<string, (e: { payload: string[] }) => void> = {};
    vi.mocked(listen).mockImplementation(async (name: string, fn: unknown) => {
      handlers[name] = fn as (e: { payload: string[] }) => void;
      return () => {};
    });
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      calls[cmd] = (calls[cmd] ?? 0) + 1;
      const a = args as { path: string };
      // Each IPC answer lands in its own macrotask, as Tauri's do.
      await new Promise((r) => setTimeout(r, 0));
      if (cmd === "scan_repos") return data.map(({ path, name }) => ({ path, name }));
      if (cmd === "repo_log") return structuredClone(logs.get(a.path));
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: logs.get(a.path)!.fingerprint, uncommitted: 0 };
      throw new Error(`unexpected ${cmd}`);
    });
    localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
    localStorage.setItem("rgb.fetchInterval", "0");
    localStorage.setItem("rgb.coachSeen", "true");

    let commits = 0;
    let renderMs = 0;
    const onRender = (_id: string, _phase: string, actual: number) => {
      commits++;
      renderMs += actual;
    };
    // The board's once-a-minute clock, captured so the benchmark can fire it.
    const minute: (() => void)[] = [];
    const realSetInterval = window.setInterval.bind(window);
    vi.spyOn(window, "setInterval").mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 60_000) minute.push(fn);
      return realSetInterval(fn, ms);
    }) as typeof window.setInterval);
    const t0 = performance.now();
    render(<Profiler id="app" onRender={onRender}><App /></Profiler>);
    const done = () => (calls.repo_log ?? 0) >= data.length && !document.querySelector(".dim.small")?.textContent?.includes("레포 읽는 중") && document.querySelectorAll(".tile .commit-row").length > 0;
    for (let k = 0; k < 2000 && !done(); k++) await act(() => new Promise((r) => setTimeout(r, 5)));
    const loadMs = performance.now() - t0;
    const nodes = document.getElementsByTagName("*").length;
    const paths = document.querySelectorAll("svg.graph path").length;
    const circles = document.querySelectorAll("svg.graph circle").length;
    const rows = document.querySelectorAll(".commit-row").length;
    const loadCommits = commits;
    const loadRender = renderMs;

    // The top tile gets a new commit: what a live update on screen costs the whole board.
    const firstPath = document.querySelector<HTMLElement>(".tile")!.dataset.path;
    const target = data.find((d) => d.path === firstPath)!;
    const prev = logs.get(target.path)!;
    const top = prev.commits[0];
    const added = commit(`ffff${"0".repeat(36)}`, [top.sha], top.time + 60, top.refs.filter((r) => r.kind === "local"), "live commit");
    logs.set(target.path, { ...prev, head: added.sha, fingerprint: "moved", commits: [added, ...prev.commits.map((c) => (c === top ? { ...c, refs: c.refs.filter((r) => r.kind !== "local") } : c))].slice(0, COMMITS) });
    commits = 0;
    renderMs = 0;
    const t1 = performance.now();
    await act(async () => handlers["repo-changed"]({ payload: [target.path] }));
    const before = calls.repo_log;
    for (let k = 0; k < 200 && calls.repo_log === before; k++) await act(() => new Promise((r) => setTimeout(r, 1)));
    await act(() => new Promise((r) => setTimeout(r, 5)));
    const updateMs = performance.now() - t1;

    const updateCommits = commits;
    const updateRender = renderMs;

    commits = 0;
    renderMs = 0;
    await act(async () => minute.forEach((fn) => fn()));
    const tickRender = renderMs;

    // After the user has scrolled through every tile: all rows built, the same six on screen.
    await act(async () => document.querySelectorAll(".tile").forEach((t) => t.dispatchEvent(new Event("rgb-reveal"))));
    const allNodes = document.getElementsByTagName("*").length;
    const allPaths = document.querySelectorAll("svg.graph path").length;
    commits = 0;
    renderMs = 0;
    await act(async () => minute.forEach((fn) => fn()));
    const allTickRender = renderMs;

    const report = {
      repos: data.length, loadMs: Math.round(loadMs), loadCommits, loadRenderMs: Math.round(loadRender),
      domNodes: nodes, svgPaths: paths, svgCircles: circles, rows,
      updateMs: Math.round(updateMs), updateCommits, updateRenderMs: Math.round(updateRender), tickRenderMs: Math.round(tickRender), allDomNodes: allNodes, allSvgPaths: allPaths, allTickRenderMs: Math.round(allTickRender), ipc: calls,
    };
    console.log(`BENCH ${JSON.stringify(report)}`);
    expect(rows).toBeGreaterThan(0);
  }, 300_000);
});
