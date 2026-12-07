// @vitest-environment jsdom
// A board sorted by recent activity opens in its final order: no tile moves when the first sync ends.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { commit, repoLog } from "./lib/fixtures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: async () => {} }) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.0" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

// gamma is the newest, alpha the oldest: name order is the reverse of recency.
const TIME: Record<string, number> = { alpha: 1_700_000_100, beta: 1_700_000_200, gamma: 1_700_000_300 };
const logFor = (name: string) => repoLog([commit(`${name.slice(0, 3)}00001`, [], TIME[name], [{ name: "main", kind: "local", isHead: true }], `${name} 커밋`)], { ahead: 0, behind: 0 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const order = () => [...document.querySelectorAll<HTMLElement>(".grid > .tile")].map((t) => t.dataset.path!.split("/").pop()!);

function setup(gate: Promise<void>) {
  const seen: string[][] = [];
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === "scan_repos") return ["alpha", "beta", "gamma"].map((n) => ({ path: `/w/${n}`, name: n }));
    if (cmd === "repo_log") {
      const name = (args as { path: string }).path.split("/").pop()!;
      // gamma's log is the slow one.
      if (name === "gamma") await gate;
      return logFor(name);
    }
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: "x", uncommitted: 0 };
    return null;
  });
  localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
  localStorage.setItem("rgb.fetchInterval", "0");
  localStorage.setItem("rgb.sort", JSON.stringify("recent"));
  const view = render(<App />);
  // Every order the grid ever showed, so a reshuffle between two checks is caught too.
  const mo = new MutationObserver(() => {
    const now = order();
    if (now.length && now.join() !== seen[seen.length - 1]?.join()) seen.push(now);
  });
  mo.observe(view.container, { childList: true, subtree: true });
  return { seen, stop: () => mo.disconnect() };
}

describe("opening order", () => {
  it("holds the tiles back on a first launch until every log is in, then shows them sorted", async () => {
    let open!: () => void;
    const { seen, stop } = setup(new Promise<void>((r) => (open = r)));
    await screen.findByText("레포를 읽는 중입니다…");
    expect(order()).toEqual([]);
    open();
    await screen.findByText("gamma 커밋");
    await waitFor(() => expect(JSON.parse(localStorage.getItem("rgb.lastTimes") ?? "{}")["/w/gamma"]).toBe(TIME.gamma));
    stop();
    expect(seen).toEqual([["gamma", "beta", "alpha"]]);
  });

  it("opens at once in the order the last session remembered", async () => {
    localStorage.setItem("rgb.lastTimes", JSON.stringify({ "/w/alpha": TIME.alpha, "/w/beta": TIME.beta, "/w/gamma": TIME.gamma }));
    let open!: () => void;
    const { seen, stop } = setup(new Promise<void>((r) => (open = r)));
    await screen.findByText("beta 커밋");
    // gamma's log is still loading, yet its tile already holds its place.
    expect(order()).toEqual(["gamma", "beta", "alpha"]);
    open();
    await screen.findByText("gamma 커밋");
    await waitFor(() => expect(screen.queryByText(/레포 읽는 중/)).toBeNull());
    stop();
    expect(seen).toEqual([["gamma", "beta", "alpha"]]);
  });
});
