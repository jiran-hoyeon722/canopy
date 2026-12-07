// @vitest-environment jsdom
// Background cadence of the board: 30-second status reads for tiles on screen, nothing while the window is hidden,
// no fetch while offline, and per-repo backoff for a fetch that keeps failing the same way.
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "../App";
import { useBoard } from "./useBoard";
import { commit, repoLog } from "../lib/fixtures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: async () => {} }) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.0" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

const log = repoLog([
  commit("bbbbbbb1", ["aaaaaaa1"], 1_700_000_200, [{ name: "main", kind: "local", isHead: true }], "두 번째 커밋"),
  commit("aaaaaaa1", [], 1_700_000_100, [], "첫 커밋"),
], { ahead: 0, behind: 0 });

let hidden = false;
let online = true;
let fetchError: string | null = null;
let dropNetworkOnFetch = false;
let repoNames = ["alpha", "beta"];
let gitDelay = 0;
let running = 0;
let peak = 0;
const calls: { cmd: string; path?: string; at: number }[] = [];
const callsOf = (cmd: string) => calls.filter((c) => c.cmd === cmd);
const pathsOf = (cmd: string) => callsOf(cmd).map((c) => c.path);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  hidden = false;
  online = true;
  fetchError = null;
  dropNetworkOnFetch = false;
  repoNames = ["alpha", "beta"];
  gitDelay = 0;
  running = 0;
  peak = 0;
  calls.length = 0;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const path = (args as { path?: string } | undefined)?.path;
    calls.push({ cmd, path, at: Date.now() });
    if (cmd === "scan_repos") return repoNames.map((name) => ({ path: `/w/${name}`, name }));
    if (gitDelay && (cmd === "repo_fingerprint" || cmd === "repo_status")) {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, gitDelay));
      running--;
    }
    if (cmd === "repo_log") return structuredClone(log);
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
    if (cmd === "repo_status") return 3;
    if (cmd === "fetch_repo") {
      if (dropNetworkOnFetch) online = false;
      if (fetchError) throw new Error(fetchError);
      return false;
    }
    return null;
  });
  localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const boot = async (fetchMs: number) => {
  localStorage.setItem("rgb.fetchInterval", String(fetchMs));
  const hook = renderHook(() => useBoard());
  await act(() => vi.advanceTimersByTimeAsync(0));
  act(() => hook.result.current.markVisible("/w/alpha", true));
  calls.length = 0;
  return hook;
};
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("status reads", () => {
  it("re-reads the uncommitted count of tiles on screen every 30 seconds; the rest wait for the 2-minute check", async () => {
    const { result } = await boot(0);
    await advance(29_999);
    expect(callsOf("repo_status")).toHaveLength(0);
    await advance(1);
    expect(pathsOf("repo_status")).toEqual(["/w/alpha"]);
    expect(result.current.logs["/w/alpha"].data!.uncommitted).toBe(3);
    expect(result.current.logs["/w/beta"].data!.uncommitted).toBe(0);
    await advance(30_000);
    expect(pathsOf("repo_status")).toEqual(["/w/alpha", "/w/alpha"]);
    expect(callsOf("repo_fingerprint")).toHaveLength(0);
    await advance(60_000);
    // At 2 minutes the check's fingerprint already read alpha's count, so the 30-second round skips it.
    expect(pathsOf("repo_fingerprint").sort()).toEqual(["/w/alpha", "/w/beta"]);
    expect(pathsOf("repo_status")).toEqual(Array(3).fill("/w/alpha"));
    await advance(30_000);
    expect(pathsOf("repo_status")).toEqual(Array(4).fill("/w/alpha"));
  });

  it("never runs more than 4 git reads at once when the 2-minute check and the 30-second round meet", async () => {
    repoNames = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const { result } = await boot(0);
    act(() => repoNames.forEach((n) => result.current.markVisible(`/w/${n}`, true)));
    gitDelay = 20_000;
    await advance(90_000);
    peak = 0;
    calls.length = 0;
    await advance(29_999);
    // The 30-second round started at 90s is still running when the check fires at 120s.
    await advance(60_000);
    expect(callsOf("repo_fingerprint").length).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(4);
  });
});

describe("hidden window", () => {
  it("runs no status check or auto fetch while hidden, and catches up when it shows again", async () => {
    await boot(60_000);
    hidden = true;
    await advance(600_000);
    expect(calls).toEqual([]);

    hidden = false;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await advance(0);
    expect(callsOf("scan_repos")).toHaveLength(1);
    expect(pathsOf("repo_fingerprint").sort()).toEqual(["/w/alpha", "/w/beta"]);
    expect(pathsOf("fetch_repo")[0]).toBe("/w/alpha");
  });
});

describe("offline", () => {
  it("skips fetch while offline and fetches the tiles on screen first when back online", async () => {
    online = false;
    const { result } = await boot(60_000);
    act(() => window.dispatchEvent(new Event("offline")));
    expect(result.current.online).toBe(false);
    await advance(300_000);
    expect(callsOf("fetch_repo")).toHaveLength(0);
    expect(await act(() => result.current.fetchAll())).toBe(0);
    expect(callsOf("fetch_repo")).toHaveLength(0);

    online = true;
    act(() => window.dispatchEvent(new Event("online")));
    expect(result.current.online).toBe(true);
    await advance(0);
    expect(pathsOf("fetch_repo")[0]).toBe("/w/alpha");
    await advance(5_000);
    expect(pathsOf("fetch_repo")).toEqual(["/w/alpha", "/w/beta"]);
  });

  it("does not count a fetch that lost the network as a failure", async () => {
    const { result } = await boot(0);
    fetchError = "Could not resolve host";
    dropNetworkOnFetch = true;
    await act(() => result.current.fetchOne("/w/alpha"));
    expect(callsOf("fetch_repo")).toHaveLength(1);
    expect(result.current.fetchErrors).toEqual({});
    expect(result.current.fetchRetryAt).toEqual({});
  });

  it("shows the next retry in the fetch tooltip, and a quiet 오프라인 in the toolbar instead of the fetch failures", async () => {
    class ShowAll {
      constructor(private cb: (e: { isIntersecting: boolean; target: Element }[]) => void) {}
      observe(target: Element) {
        setTimeout(() => this.cb([{ isIntersecting: true, target }]), 0);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", ShowAll);
    localStorage.setItem("rgb.fetchInterval", "60000");
    fetchError = "no remote";
    render(<App />);
    await advance(5_000);
    expect(screen.getByText("2개 실패")).toBeTruthy();
    const retry = new Date(Date.now() + 60_000);
    const hm = `${String(retry.getHours()).padStart(2, "0")}:${String(retry.getMinutes()).padStart(2, "0")}`;
    const fetchBtn = document.querySelector<HTMLElement>("[data-path='/w/alpha'] [aria-label='git fetch']")!;
    expect(fetchBtn.dataset.tip).toBe(`fetch 실패: Error: no remote\n다음 자동 재시도 ${hm}`);

    online = false;
    act(() => window.dispatchEvent(new Event("offline")));
    expect(screen.getByText("오프라인")).toBeTruthy();
    expect(screen.queryByText("2개 실패")).toBeNull();

    calls.length = 0;
    act(() => fetchBtn.click());
    expect(screen.getAllByText("오프라인이라 fetch하지 않았습니다").length).toBeGreaterThan(0);
    await advance(5_000);
    act(() => screen.getByRole("button", { name: "Fetch" }).click());
    expect(screen.getAllByText("오프라인이라 fetch하지 않았습니다").length).toBeGreaterThan(0);
    expect(callsOf("fetch_repo")).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});

describe("fetch backoff", () => {
  it("doubles the wait per identical failure up to an hour, shows the retry time, and resets on success", async () => {
    fetchError = "no remote";
    const { result } = await boot(60_000);
    // The first round runs on the first 5-second tick after the scan.
    await advance(5_000);
    const t0 = Date.now();
    const alphaTimes = () => callsOf("fetch_repo").filter((c) => c.path === "/w/alpha").map((c) => c.at - t0);
    expect(alphaTimes()).toEqual([0]);
    expect(result.current.fetchErrors["/w/alpha"]).toContain("no remote");
    expect(result.current.fetchRetryAt["/w/alpha"]).toBe(t0 + 60_000);

    await advance(60_000);
    expect(alphaTimes()).toEqual([0, 60_000]);
    expect(result.current.fetchRetryAt["/w/alpha"]).toBe(t0 + 60_000 + 120_000);
    await advance(115_000);
    expect(alphaTimes()).toEqual([0, 60_000]);
    await advance(5_000);
    expect(alphaTimes()).toEqual([0, 60_000, 180_000]);
    expect(result.current.fetchRetryAt["/w/alpha"]).toBe(t0 + 180_000 + 240_000);

    // A focus catch-up does not jump the backoff.
    act(() => window.dispatchEvent(new Event("focus")));
    await advance(0);
    expect(alphaTimes()).toHaveLength(3);

    await advance(4 * 3_600_000);
    const t = alphaTimes();
    const gaps = t.slice(1).map((x, i) => x - t[i]);
    expect(gaps.slice(0, 6)).toEqual([60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000]);
    expect(gaps.slice(6).every((g) => g === 3_600_000)).toBe(true);

    fetchError = null;
    await act(() => result.current.fetchOne("/w/alpha"));
    expect(result.current.fetchErrors).not.toHaveProperty("/w/alpha");
    expect(result.current.fetchRetryAt).not.toHaveProperty("/w/alpha");
    const before = alphaTimes().length;
    await advance(60_000);
    expect(alphaTimes()).toHaveLength(before + 1);
  });

  it("starts the count over when the error changes", async () => {
    fetchError = "no remote";
    const { result } = await boot(60_000);
    await advance(5_000);
    const t0 = Date.now();
    await advance(60_000);
    expect(result.current.fetchRetryAt["/w/alpha"]).toBe(t0 + 60_000 + 120_000);
    fetchError = "permission denied";
    await act(() => result.current.fetchOne("/w/alpha"));
    expect(result.current.fetchRetryAt["/w/alpha"]).toBe(Date.now() + 60_000);
  });
});
