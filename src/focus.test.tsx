// @vitest-environment jsdom
// Focus and keyboard paths across the board: maximize/restore, the help dialog, controls that remove themselves, fetch status.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

let fetchFails = new Set<string>();

beforeEach(() => {
  fetchFails = new Set();
  vi.stubGlobal("IntersectionObserver", ShowAll);
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
    if (cmd === "repo_log") return structuredClone(log);
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
    if (cmd === "fetch_repo") {
      if (fetchFails.has((args as { path: string }).path)) throw new Error("no remote");
      return false;
    }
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

const boot = async () => {
  render(<App />);
  await screen.findAllByText("두 번째 커밋");
};
const tile = (name: string) => document.querySelector<HTMLElement>(`[data-path='/w/${name}']`)!;

describe("focus and keyboard", () => {
  it("restoring a maximized tile brings back the board's scroll position and focuses that tile's toggle", async () => {
    await boot();
    const main = document.querySelector<HTMLElement>(".main")!;
    main.scrollTop = 640;
    const alpha = tile("alpha");
    fireEvent.click(tile("beta").querySelector<HTMLElement>("[aria-label='크게 보기']")!);
    // The rest of the board stays mounted, set aside by .grid.has-max, so restoring does not rebuild it.
    expect(document.querySelector(".grid")!.classList.contains("has-max")).toBe(true);
    expect(document.querySelectorAll(".grid [data-path].maxed")).toHaveLength(1);
    expect(tile("beta").classList.contains("maxed")).toBe(true);
    expect(main.scrollTop).toBe(0);
    expect(document.activeElement).toBe(tile("beta").querySelector("[aria-label='바둑판으로 복원']"));

    fireEvent.click(screen.getByRole("button", { name: "바둑판으로 돌아가기" }));
    expect(document.querySelector(".grid")!.classList.contains("packed")).toBe(true);
    expect(document.querySelectorAll(".grid [data-path].maxed")).toHaveLength(0);
    expect(tile("alpha")).toBe(alpha);
    expect(main.scrollTop).toBe(640);
    expect(document.activeElement).toBe(tile("beta").querySelector("[aria-label='크게 보기']"));
  });

  it("환경설정 takes over the window and hands the board back as it was", async () => {
    await boot();
    const main = document.querySelector<HTMLElement>(".main")!;
    main.scrollTop = 480;
    const row = tile("beta").querySelector<HTMLElement>("[role=option][tabindex='0']")!;
    row.focus();
    fireEvent.keyDown(row, { key: ",", metaKey: true });
    const page = screen.getByRole("region", { name: "환경설정" });
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "설정 검색" }));
    expect(main.hasAttribute("inert")).toBe(true);
    expect(document.querySelector(".sidebar")!.hasAttribute("inert")).toBe(true);
    // Board shortcuts are off while the page is up.
    fireEvent.keyDown(document.body, { key: "?" });
    expect(screen.queryByRole("dialog", { name: "키보드 단축키" })).toBeNull();
    // Settings changed on the page reach the board and are saved.
    fireEvent.click(screen.getByRole("button", { name: "그래프" }));
    // On by default, as in Git Graph.
    expect((screen.getByRole("checkbox", { name: "머지 커밋 흐리게" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "머지 커밋 흐리게" }));
    expect(localStorage.getItem("rgb.muteMerges")).toBe("false");

    fireEvent.keyDown(page, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "환경설정" })).toBeNull();
    expect(main.hasAttribute("inert")).toBe(false);
    expect(main.scrollTop).toBe(480);
    expect(document.activeElement).toBe(row);

    // ⌘, toggles it.
    fireEvent.keyDown(row, { key: ",", metaKey: true });
    expect(screen.getByRole("region", { name: "환경설정" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: ",", metaKey: true });
    expect(screen.queryByRole("region", { name: "환경설정" })).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("keeps Tab inside the help dialog and returns focus on close", async () => {
    await boot();
    const search = screen.getByRole("searchbox");
    search.focus();
    fireEvent.keyDown(document.body, { key: "?" });
    const dialog = screen.getByRole("dialog", { name: "키보드 단축키" });
    const close = screen.getByRole("button", { name: "닫기" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("'모두 확인' hands focus to the active filter before it disappears", async () => {
    localStorage.setItem("rgb.lastSeen", JSON.stringify({ "/w/alpha": "aaaaaaa1", "/w/beta": "bbbbbbb1" }));
    await boot();
    const btn = await screen.findByRole("button", { name: "모두 확인" });
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByRole("button", { name: "모두 확인" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^전체/ }));
  });

  it("says how many repos failed after a fetch, instead of a plain success", async () => {
    fetchFails = new Set(["/w/beta"]);
    await boot();
    fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
    await waitFor(() => expect(document.querySelector(".toolbar [role=status]")!.textContent).toBe("레포 1개 fetch 실패"));
    expect(document.querySelector(".toolbar-status")!.textContent).toBe("레포 1개 fetch 실패");
  });

  it("does not announce failures from a background fetch round", async () => {
    fetchFails = new Set(["/w/beta"]);
    localStorage.setItem("rgb.fetchInterval", "300000");
    await boot();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByRole("button", { name: "1개 실패" })).toBeTruthy());
    expect(document.querySelector(".toolbar-status")!.textContent).toMatch(/원격 확인$/);
    expect(document.querySelector(".toolbar [role=status]")!.textContent).toBe("");
  });

  it("tells unwatched repos with the same folder name apart by path", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/a/api", name: "api" }, { path: "/b/api", name: "api" }, { path: "/w/alpha", name: "alpha" }];
      if (cmd === "repo_log") return structuredClone(log);
      if (cmd === "watch_repos") return ["/a/api", "/b/api", "/w/alpha"];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      return null;
    });
    await boot();
    const live = document.querySelector<HTMLElement>(".live")!;
    await waitFor(() => expect(live.dataset.tip).toMatch(/감시하지 못한 레포 \(2분마다 확인\): \/a\/api, \/b\/api, alpha$/));
  });

  it("lists unwatched repos in a keyboard-reachable tip, not a hover-only title", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }];
      if (cmd === "repo_log") return structuredClone(log);
      if (cmd === "watch_repos") return ["/w/alpha"];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      return null;
    });
    await boot();
    const live = document.querySelector<HTMLElement>(".live")!;
    await waitFor(() => expect(live.dataset.tip).toMatch(/감시하지 못한 레포 \(2분마다 확인\): alpha/));
    expect(live.tabIndex).toBe(0);
    expect(live.hasAttribute("title")).toBe(false);
    expect(live.getAttribute("aria-label")).toBe("실시간 · 감시하지 못한 레포 1개");
  });
});

describe("toolbar fetch status", () => {
  it("keeps the failure count as a button beside the 원격 확인 line once the announcement clears", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fetchFails = new Set(["/w/beta"]);
      await boot();
      fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
      await waitFor(() => expect(document.querySelector(".toolbar-status")!.textContent).toBe("레포 1개 fetch 실패"));
      await act(async () => { vi.advanceTimersByTime(6_000); });
      expect(document.querySelector(".toolbar-status")!.textContent).toMatch(/원격 확인$/);
      expect(screen.getByRole("button", { name: "1개 실패" }).dataset.tip).toMatch(/beta: fetch 실패/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("steps to the failed repo from the 실패 button", async () => {
    const scrolled: string[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView?: () => void };
    const had = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement) { if (this.dataset.path) scrolled.push(this.dataset.path); };
    try {
      fetchFails = new Set(["/w/beta"]);
      await boot();
      fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
      const button = await screen.findByRole("button", { name: "1개 실패" });
      fireEvent.click(button);
      expect(scrolled).toEqual(["/w/beta"]);
    } finally {
      proto.scrollIntoView = had;
    }
  });
  it("counts a failed repo the search hides, and clears the search to reach it", async () => {
    const scrolled: string[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView?: () => void };
    const had = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement) { if (this.dataset.path) scrolled.push(this.dataset.path); };
    try {
      fetchFails = new Set(["/w/beta"]);
      await boot();
      fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
      await screen.findByRole("button", { name: "1개 실패" });
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "alpha" } });
      await waitFor(() => expect(tile("beta").hidden || tile("beta").closest("[hidden]")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "1개 실패" }));
      await waitFor(() => expect(scrolled).toContain("/w/beta"));
      expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    } finally {
      proto.scrollIntoView = had;
    }
  });
  it("jumps the focused tile to its HEAD from the command palette", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
      if (cmd === "repo_log") return structuredClone({ ...log, head: "aaaaaaa1" });
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      return null;
    });
    await boot();
    const first = tile("beta").querySelector<HTMLElement>("[role=option]")!;
    first.focus();
    fireEvent.keyDown(first, { key: "k", metaKey: true });
    fireEvent.click(await screen.findByRole("option", { name: /현재 브랜치 위치로 이동/ }));
    await waitFor(() => expect(document.activeElement).toBe(tile("beta").querySelector("[data-sha='aaaaaaa1']")));
    expect(document.activeElement!.className).toContain("row-hi");
  });
});
