// @vitest-environment jsdom
// The header search shows only the repos that match it; clearing it brings the board back as it was.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

class ShowAll {
  constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
  observe() {
    setTimeout(() => this.cb([{ isIntersecting: true }]), 0);
  }
  unobserve() {}
  disconnect() {}
}

const logFor = (name: string) => repoLog([
  commit(`${name.slice(0, 3)}00002`, [`${name.slice(0, 3)}00001`], 1_700_000_200, [{ name: "main", kind: "local", isHead: true }], `${name} 기능 추가`),
  commit(`${name.slice(0, 3)}00001`, [], 1_700_000_100, [], "첫 커밋"),
], { ahead: 0, behind: 0 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const tile = (path: string) => document.querySelector<HTMLElement>(`.tile[data-path='${path}']`)!;
const shown = () => [...document.querySelectorAll<HTMLElement>(".grid > .tile")].filter((t) => !t.hidden).map((t) => t.dataset.path);

async function setup() {
  vi.stubGlobal("IntersectionObserver", ShowAll);
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === "scan_repos") return ["alpha", "beta", "gamma"].map((n) => ({ path: `/w/${n}`, name: n }));
    if (cmd === "repo_log") return logFor((args as { path: string }).path.split("/").pop()!);
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: "x", uncommitted: 0 };
    return null;
  });
  localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
  localStorage.setItem("rgb.fetchInterval", "0");
  localStorage.setItem("rgb.sort", JSON.stringify("name"));
  render(<App />);
  await screen.findByText("gamma 기능 추가");
  return screen.getByRole("searchbox") as HTMLInputElement;
}

describe("header search", () => {
  it("hides every repo that doesn't match, counts the ones that do, and restores the board when cleared", async () => {
    const box = await setup();
    const main = document.querySelector<HTMLElement>(".main")!;
    main.scrollTop = 240;
    fireEvent.scroll(main);

    fireEvent.change(box, { target: { value: "beta" } });
    await waitFor(() => expect(shown()).toEqual(["/w/beta"]));
    expect(tile("/w/alpha").hidden && tile("/w/gamma").hidden).toBe(true);
    expect(document.querySelector(".search-summary")!.textContent).toContain("1개 레포 일치");
    expect(main.scrollTop).toBe(0);

    // A commit search keeps its row highlight inside the tiles it leaves on screen.
    fireEvent.change(box, { target: { value: "기능 추가" } });
    await waitFor(() => expect(shown()).toEqual(["/w/alpha", "/w/beta", "/w/gamma"]));
    expect(document.querySelector(".search-summary")!.textContent).toContain("3개 레포 일치 · 커밋 3건");

    fireEvent.change(box, { target: { value: "zzz-없음" } });
    await waitFor(() => expect(shown()).toEqual([]));
    expect(screen.getByText(/zzz-없음.*일치하는 커밋이나 레포가 없습니다/)).toBeTruthy();

    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(shown()).toEqual(["/w/alpha", "/w/beta", "/w/gamma"]));
    expect(document.querySelector(".search-summary")).toBeNull();
    expect(document.querySelector(".search-empty")).toBeNull();
    expect(main.scrollTop).toBe(240);
  });

  it("keeps hidden tiles mounted, so a cleared search doesn't rebuild them", async () => {
    const box = await setup();
    const before = tile("/w/alpha");
    fireEvent.change(box, { target: { value: "gamma" } });
    await waitFor(() => expect(before.hidden).toBe(true));
    await act(async () => fireEvent.change(box, { target: { value: "" } }));
    await waitFor(() => expect(before.hidden).toBe(false));
    expect(tile("/w/alpha")).toBe(before);
  });
});
