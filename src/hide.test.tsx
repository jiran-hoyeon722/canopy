// @vitest-environment jsdom
// Hiding a repo takes it off the board and out of every git read; leaving it out of auto fetch only skips the timed/focus fetch.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  constructor(private cb: (e: { isIntersecting: boolean; target: Element }[]) => void) {}
  observe(target: Element) {
    setTimeout(() => this.cb([{ isIntersecting: true, target }]), 0);
  }
  unobserve() {}
  disconnect() {}
}

const log = repoLog([
  commit("bbbbbbb1", ["aaaaaaa1"], 1_700_000_200, [{ name: "main", kind: "local", isHead: true }], "두 번째 커밋"),
  commit("aaaaaaa1", [], 1_700_000_100, [], "첫 커밋"),
], { ahead: 0, behind: 0 });

const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).map(([, a]) => a as Record<string, unknown>);
const logsOf = (path: string) => calls("repo_log").filter((a) => a.path === path).length;
const fetchesOf = (path: string) => calls("fetch_repo").filter((a) => a.path === path).length;
const tile = (name: string) => document.querySelector<HTMLElement>(`[data-path='/w/${name}']`);

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", ShowAll);
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
    if (cmd === "repo_log") return structuredClone(log);
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
    if (cmd === "fetch_repo") return false;
    return null;
  });
  localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
  localStorage.setItem("rgb.fetchInterval", "0");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("hiding a repo", () => {
  it("hides from the tile menu, stops reading and watching it, and comes back from the settings list", async () => {
    render(<App />);
    await waitFor(() => expect(tile("beta")?.textContent).toContain("두 번째 커밋"));
    fireEvent.contextMenu(within(tile("beta")!).getAllByRole("option")[0], { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "이 레포 숨기기" }));

    await waitFor(() => expect(tile("beta")).toBeNull());
    expect(tile("alpha")).not.toBeNull();
    expect(JSON.parse(localStorage.getItem("rgb.hiddenRepos")!)).toEqual(["/w/beta"]);
    await waitFor(() => expect(calls("watch_repos").slice(-1)[0].paths).toEqual(["/w/alpha"]));
    expect(screen.getByText("'beta' 레포를 숨겼습니다")).toBeTruthy();

    // A full sync reads only what is on the board.
    const before = logsOf("/w/beta");
    fireEvent.click(screen.getByRole("button", { name: /동기화/ }));
    await waitFor(() => expect(logsOf("/w/alpha")).toBeGreaterThan(1));
    expect(logsOf("/w/beta")).toBe(before);

    fireEvent.click(screen.getByRole("button", { name: "숨김 1" }));
    const page = await screen.findByRole("region", { name: "환경설정" });
    expect(within(page).getByText("/w/beta")).toBeTruthy();
    fireEvent.click(within(page).getByRole("button", { name: "다시 보이기" }));
    expect(await within(page).findByText("숨긴 레포 없음")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^숨김 \d/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem("rgb.hiddenRepos")!)).toEqual([]);
    await waitFor(() => expect(logsOf("/w/beta")).toBe(before + 1));
  });

  it("never reads or watches a repo hidden in an earlier session, and undo from the toast brings one back", async () => {
    localStorage.setItem("rgb.hiddenRepos", JSON.stringify(["/w/beta"]));
    render(<App />);
    await waitFor(() => expect(tile("alpha")?.textContent).toContain("두 번째 커밋"));
    expect(tile("beta")).toBeNull();
    expect(logsOf("/w/beta")).toBe(0);
    expect(calls("watch_repos").every((a) => !(a.paths as string[]).includes("/w/beta"))).toBe(true);
    expect(screen.getByRole("button", { name: "숨김 1" })).toBeTruthy();

    // Hiding the last one from ⌘K leaves a way back on the empty board.
    within(tile("alpha")!).getByRole("button", { name: "새로고침" }).focus();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.click(await screen.findByRole("option", { name: /이 레포 숨기기/ }));
    expect(await screen.findByText("모든 레포를 숨겼습니다.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() => expect(tile("alpha")?.textContent).toContain("두 번째 커밋"));
  });
});

describe("hiding a repo keeps the board usable", () => {
  it("moves keyboard focus to the neighbouring tile instead of dropping it to the page", async () => {
    render(<App />);
    await waitFor(() => expect(tile("alpha")?.textContent).toContain("두 번째 커밋"));
    fireEvent.contextMenu(within(tile("alpha")!).getAllByRole("option")[0], { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "이 레포 숨기기" }));
    await waitFor(() => expect(tile("alpha")).toBeNull());
    expect(tile("beta")!.contains(document.activeElement)).toBe(true);
  });

  it("does not bring back a fetch failure from before it was hidden", async () => {
    const base = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "fetch_repo" && (args as { path: string }).path === "/w/beta") throw "network down";
      return base(cmd, args as never);
    });
    render(<App />);
    await waitFor(() => expect(tile("beta")?.textContent).toContain("두 번째 커밋"));
    fireEvent.click(within(tile("beta")!).getByRole("button", { name: "git fetch" }));
    await waitFor(() => expect(within(tile("beta")!).getByRole("button", { name: "git fetch" }).className).toContain("danger"));

    fireEvent.contextMenu(within(tile("beta")!).getAllByRole("option")[0], { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "이 레포 숨기기" }));
    await waitFor(() => expect(tile("beta")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() => expect(tile("beta")?.textContent).toContain("두 번째 커밋"));
    expect(within(tile("beta")!).getByRole("button", { name: "git fetch" }).className).not.toContain("danger");
    expect(screen.queryByText(/개 실패/)).toBeNull();
  });
});

describe("leaving a repo out of auto fetch", () => {
  it("skips it on the focus fetch, marks the tile, and still fetches it from its button", async () => {
    localStorage.setItem("rgb.fetchInterval", "300000");
    localStorage.setItem("rgb.noAutoFetch", JSON.stringify(["/w/beta"]));
    render(<App />);
    await waitFor(() => expect(tile("beta")?.textContent).toContain("두 번째 커밋"));
    expect(within(tile("beta")!).getByText("자동 fetch 끔")).toBeTruthy();
    expect(within(tile("alpha")!).queryByText("자동 fetch 끔")).toBeNull();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(fetchesOf("/w/alpha")).toBeGreaterThan(0));
    expect(fetchesOf("/w/beta")).toBe(0);

    fireEvent.click(within(tile("beta")!).getByRole("button", { name: "git fetch" }));
    await waitFor(() => expect(fetchesOf("/w/beta")).toBe(1));

    fireEvent.contextMenu(within(tile("beta")!).getAllByRole("option")[0], { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "자동 fetch에 다시 넣기" }));
    await waitFor(() => expect(within(tile("beta")!).queryByText("자동 fetch 끔")).toBeNull());
    expect(JSON.parse(localStorage.getItem("rgb.noAutoFetch")!)).toEqual([]);
  });
});
