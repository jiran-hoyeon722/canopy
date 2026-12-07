// @vitest-environment jsdom
// Work-in-progress / push·pull filters and opening a repo in the editor chosen in settings.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import App from "./App";
import { commit, repoLog } from "./lib/fixtures";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: async () => {} }) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.0" }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

class ShowAll {
  constructor(private cb: (e: { isIntersecting: boolean; target: Element }[]) => void) {}
  observe(target: Element) {
    setTimeout(() => this.cb([{ isIntersecting: true, target }]), 0);
  }
  unobserve() {}
  disconnect() {}
}

const commits = (subject: string) => [commit("bbbbbbb1", [], 1_700_000_200, [{ name: "main", kind: "local", isHead: true }], subject)];
const logs: Record<string, ReturnType<typeof repoLog>> = {
  "/w/alpha": repoLog(commits("알파 커밋"), { uncommitted: 2, ahead: 0, behind: 0 }),
  "/w/beta": repoLog(commits("베타 커밋"), { ahead: 1, behind: 0 }),
  "/w/gamma": { ...repoLog(commits("감마 커밋"), { ahead: 0, behind: 0, unpushedBranches: ["wip"] }), webUrl: "https://github.com/me/gamma", webRemote: "origin", defaultBranch: "trunk" },
};

const setup = async (apps = { editors: ["Visual Studio Code", "Cursor"], terminals: ["Terminal", "Warp"] }) => {
  vi.stubGlobal("IntersectionObserver", ShowAll);
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    const a = args as { path: string };
    if (cmd === "scan_repos") return Object.keys(logs).map((path) => ({ path, name: path.split("/").pop() }));
    if (cmd === "repo_log") return structuredClone(logs[a.path]);
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: logs[a.path].fingerprint, uncommitted: logs[a.path].uncommitted };
    if (cmd === "installed_apps") return apps;
    return null;
  });
  localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
  localStorage.setItem("rgb.fetchInterval", "0");
  render(<App />);
  await screen.findAllByText("감마 커밋");
};

const tileNames = () => [...document.querySelectorAll<HTMLElement>(".grid > [data-path]")].map((el) => el.dataset.path);

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

describe("repo state filters", () => {
  it("counts and shows repos with uncommitted changes or a push/pull to do", async () => {
    await setup();
    const group = screen.getByRole("group", { name: "필터" });
    const dirty = within(group).getByRole("button", { name: /작업 중/ });
    const unsynced = within(group).getByRole("button", { name: /push·pull/ });
    await waitFor(() => expect(dirty.textContent).toBe("작업 중1"));
    expect(unsynced.textContent).toBe("push·pull2");

    fireEvent.click(dirty);
    await waitFor(() => expect(tileNames()).toEqual(["/w/alpha"]));
    expect(localStorage.getItem("rgb.filter")).toBe('"dirty"');
    fireEvent.click(unsynced);
    await waitFor(() => expect(tileNames()).toEqual(["/w/beta", "/w/gamma"]));
  });
});

describe("open in editor", () => {
  const openCalls = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "open_in").map(([, args]) => args);

  it("opens the repo in the first installed editor from the tile, its e key and the context menu", async () => {
    await setup();
    const tile = document.querySelector<HTMLElement>(".grid > [data-path='/w/alpha']")!;
    const btn = await waitFor(() => within(tile).getByRole("button", { name: "에디터에서 열기" }));
    expect(btn.dataset.tip).toBe("Visual Studio Code에서 열기 · e");
    fireEvent.click(btn);
    fireEvent.keyDown(within(tile).getAllByRole("option")[0], { key: "e" });
    fireEvent.contextMenu(within(tile).getAllByRole("option")[0], { clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Visual Studio Code에서 열기" }));
    await waitFor(() => expect(openCalls()).toHaveLength(3));
    for (const call of openCalls()) expect(call).toEqual({ path: "/w/alpha", target: "editor", app: "Visual Studio Code" });
  });

  it("uses the editor and external terminal picked in settings", async () => {
    await setup();
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    const editor = await screen.findByRole("combobox", { name: "에디터" });
    await waitFor(() => expect(within(editor).getAllByRole("option").map((o) => o.textContent)).toEqual(["Visual Studio Code", "Cursor"]));
    fireEvent.change(editor, { target: { value: "Cursor" } });
    fireEvent.change(screen.getByRole("combobox", { name: "외부 터미널" }), { target: { value: "Warp" } });
    expect(localStorage.getItem("rgb.editorApp")).toBe('"Cursor"');
    fireEvent.keyDown(window, { key: "Escape" });

    const tile = document.querySelector<HTMLElement>(".grid > [data-path='/w/beta']")!;
    await waitFor(() => expect(within(tile).getByRole("button", { name: "에디터에서 열기" }).dataset.tip).toBe("Cursor에서 열기 · e"));
    fireEvent.click(within(tile).getByRole("button", { name: "에디터에서 열기" }));
    await waitFor(() => expect(openCalls()).toEqual([{ path: "/w/beta", target: "editor", app: "Cursor" }]));
    await act(() => new Promise((r) => setTimeout(r, 0)));
  });

  it("has no editor button when no supported editor is installed", async () => {
    await setup({ editors: [], terminals: [] });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(screen.getAllByRole("button", { name: "새로고침" }).length).toBe(3);
    expect(document.querySelector("[aria-label='에디터에서 열기']")).toBeNull();
  });
});

describe("open on the web", () => {
  it("offers the repo page and the current branch's compare page in ⌘K, and opens them through the opener", async () => {
    await setup();
    const tile = document.querySelector<HTMLElement>("[data-path='/w/gamma']")!;
    const first = tile.querySelector<HTMLElement>("[role=option]")!;
    first.focus();
    fireEvent.keyDown(first, { key: "k", metaKey: true });
    fireEvent.click(await screen.findByRole("option", { name: /^GitHub에서 열기/ }));
    await waitFor(() => expect(openUrl).toHaveBeenLastCalledWith("https://github.com/me/gamma"));

    first.focus();
    fireEvent.keyDown(first, { key: "k", metaKey: true });
    fireEvent.click(await screen.findByRole("option", { name: /main: 브랜치 비교·PR 만들기/ }));
    await waitFor(() => expect(openUrl).toHaveBeenLastCalledWith("https://github.com/me/gamma/compare/main?expand=1"));

    fireEvent.click(within(tile).getByRole("button", { name: "GitHub에서 열기" }));
    expect(openUrl).toHaveBeenCalledTimes(3);
    expect(document.querySelector("[data-path='/w/alpha'] [aria-label$='에서 열기'][aria-label^='Git']")).toBeNull();
  });
});
