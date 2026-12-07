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
  constructor(private cb: (e: { isIntersecting: boolean; target: Element }[]) => void) {}
  observe(target: Element) {
    setTimeout(() => this.cb([{ isIntersecting: true, target }]), 0);
  }
  unobserve() {}
  disconnect() {}
}

// alpha committed just now, so only it survives the '최근 7일' filter.
const logFor = (name: string) => repoLog([
  commit(`${name.slice(0, 3)}00002`, [`${name.slice(0, 3)}00001`], name === "alpha" ? Math.floor(Date.now() / 1000) - 60 : 1_700_000_200, [{ name: "main", kind: "local", isHead: true }], `${name} 기능 추가`),
  commit(`${name.slice(0, 3)}00001`, [], 1_700_000_100, [], "첫 커밋"),
], { ahead: 0, behind: 0 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const tile = (path: string) => document.querySelector<HTMLElement>(`.tile[data-path='${path}']`)!;
const shown = () => [...document.querySelectorAll<HTMLElement>(".grid > .tile")].filter((t) => !t.hidden).map((t) => t.dataset.path);

async function setup(filter = "all") {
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
  localStorage.setItem("rgb.filter", JSON.stringify(filter));
  render(<App />);
  await screen.findByText("alpha 기능 추가");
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

  it("gives a hidden tile back its own graph scroll when the search is cleared", async () => {
    const box = await setup();
    const body = tile("/w/alpha").querySelector<HTMLElement>(".tile-body")!;
    body.scrollTop = 400;
    fireEvent.scroll(body);
    fireEvent.change(box, { target: { value: "gamma" } });
    await waitFor(() => expect(tile("/w/alpha").hidden).toBe(true));
    // What display:none does to the offset in a browser; jsdom keeps it.
    body.scrollTop = 0;
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(tile("/w/alpha").hidden).toBe(false));
    expect(body.scrollTop).toBe(400);
  });

  it("puts the tiles a search hid back in their slots before giving the board its scroll back", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const box = await setup();
    const main = document.querySelector<HTMLElement>(".main")!;
    const slot = () => tile("/w/gamma").style.getPropertyValue("--pack-row");
    const full = slot();
    fireEvent.change(box, { target: { value: "gamma" } });
    await waitFor(() => expect(shown()).toEqual(["/w/gamma"]));
    expect(slot()).not.toBe(full);
    // Scroll anchoring follows whatever moves after the restore, so the board must already be packed as it was.
    let at: string | null = null;
    Object.defineProperty(main, "scrollTop", { configurable: true, get: () => 0, set: () => (at ??= slot()) });
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(at).toBe(full);
  });

  it("fades in only the tiles a cleared search brings back on screen", async () => {
    const box = await setup();
    fireEvent.change(box, { target: { value: "zzz-없음" } });
    await waitFor(() => expect(shown()).toEqual([]));
    const main = document.querySelector<HTMLElement>(".main")!;
    const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON: () => ({}) });
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue(rect(0, 800));
    vi.spyOn(tile("/w/alpha"), "getBoundingClientRect").mockReturnValue(rect(100, 400));
    vi.spyOn(tile("/w/beta"), "getBoundingClientRect").mockReturnValue(rect(600, 400));
    vi.spyOn(tile("/w/gamma"), "getBoundingClientRect").mockReturnValue(rect(1200, 400));
    const faded: string[] = [];
    Element.prototype.animate = vi.fn(function (this: HTMLElement) {
      faded.push(this.dataset.path ?? "");
      return {} as Animation;
    });
    try {
      fireEvent.change(box, { target: { value: "" } });
      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(faded.filter((p) => p.startsWith("/w/")).sort()).toEqual(["/w/alpha", "/w/beta"]);
    } finally {
      delete (Element.prototype as { animate?: unknown }).animate;
    }
  });

  it("focuses the sticky search box from the keyboard without scrolling the board", async () => {
    const box = await setup();
    const focus = vi.spyOn(box, "focus");
    fireEvent.keyDown(document.body, { key: "/" });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(box);
  });

  it("doesn't take typing-time board scrolls as the place to come back to", async () => {
    const box = await setup();
    const main = document.querySelector<HTMLElement>(".main")!;
    main.scrollTop = 300;
    fireEvent.scroll(main);
    box.focus();
    // Typed but not yet searching (in the app, the frames before the deferred query commits); the browser's caret reveal scrolls the board.
    fireEvent.change(box, { target: { value: " " } });
    main.scrollTop = 218;
    fireEvent.scroll(main);
    fireEvent.change(box, { target: { value: " b" } });
    await waitFor(() => expect(shown()).toEqual(["/w/beta"]));
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(main.scrollTop).toBe(300);
  });

  it("counts each filter chip within the search result, matching the result bar", async () => {
    const box = await setup();
    const counts = () => Object.fromEntries([...document.querySelectorAll<HTMLElement>("[aria-label='필터'] .chip")].map((c) => [c.firstChild!.textContent, c.querySelector(".count")!.textContent]));
    expect(counts()).toMatchObject({ 전체: "3", "최근 7일": "1" });
    fireEvent.change(box, { target: { value: "beta" } });
    await waitFor(() => expect(shown()).toEqual(["/w/beta"]));
    expect(counts()).toMatchObject({ 전체: "1", "최근 7일": "0" });
    expect(document.querySelector(".search-summary")!.textContent).toContain("1개 레포 일치");
    fireEvent.change(box, { target: { value: "기능 추가" } });
    await waitFor(() => expect(counts()).toMatchObject({ 전체: "3", "최근 7일": "1" }));
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(counts()).toMatchObject({ 전체: "3", "최근 7일": "1" });
  });

  it("reads the board's scroll position after the frame, not inside every scroll event", async () => {
    await setup();
    const main = document.querySelector<HTMLElement>(".main")!;
    let reads = 0;
    Object.defineProperty(main, "scrollTop", { configurable: true, get: () => (reads++, 120), set: () => {} });
    for (let i = 0; i < 5; i++) fireEvent.scroll(main);
    expect(reads).toBe(0);
    await waitFor(() => expect(reads).toBe(1));
  });

  it("says 'no match' once, with the way out in the empty state", async () => {
    const box = await setup();
    fireEvent.change(box, { target: { value: "zzz-없음" } });
    await waitFor(() => expect(shown()).toEqual([]));
    expect(document.querySelector(".search-summary")).toBeNull();
    expect(screen.getAllByRole("status").map((e) => e.textContent)).toContain("일치하는 레포 없음");
    fireEvent.click(screen.getByRole("button", { name: "검색 지우기" }));
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(box.value).toBe("");
  });

  const jumpTo = (name: string) => {
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    fireEvent.change(document.querySelector<HTMLInputElement>(".palette-input")!, { target: { value: name } });
    fireEvent.click(screen.getAllByRole("option").find((o) => o.textContent?.includes(name))!);
  };

  it("jumping to a repo the filter hides but the search matches keeps the search", async () => {
    const box = await setup("week");
    expect(shown()).toEqual(["/w/alpha"]);
    fireEvent.change(box, { target: { value: "기능 추가" } });
    await waitFor(() => expect(document.querySelector(".search-summary")!.textContent).toContain("1개 레포 일치"));
    jumpTo("beta");
    await waitFor(() => expect(shown()).toEqual(["/w/alpha", "/w/beta", "/w/gamma"]));
    expect(box.value).toBe("기능 추가");
    expect(tile("/w/beta").contains(document.activeElement)).toBe(true);
  });

  it("jumping to a repo the search hides clears the search and lands on it", async () => {
    const box = await setup();
    fireEvent.change(box, { target: { value: "alpha" } });
    await waitFor(() => expect(shown()).toEqual(["/w/alpha"]));
    jumpTo("gamma");
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(box.value).toBe("");
    await waitFor(() => expect(tile("/w/gamma").contains(document.activeElement)).toBe(true));
  });
});
