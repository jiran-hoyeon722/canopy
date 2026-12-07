// @vitest-environment jsdom
// The toolbar must keep its height while live status and transient chips come and go (no layout shift),
// and it stays on screen while the board scrolls.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { commit, repoLog } from "./lib/fixtures";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";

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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

// Vitest does not apply stylesheets (and empties ?raw CSS imports), so the layout contract is checked on the declarations themselves (tests run from the repo root).
const css: string = readFileSync("src/styles.css", "utf8");
const decls = (selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`^${esc} \\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(m[1].split(";").map((d) => d.split(":").map((x) => x.trim())).filter(([k, v]) => k && v));
};

describe("toolbar layout", () => {
  it("puts status text and transient buttons in the flexible slot, never in the fixed control group", async () => {
    vi.stubGlobal("IntersectionObserver", ShowAll);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
      if (cmd === "repo_log") return structuredClone(log);
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      return null;
    });
    localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
    localStorage.setItem("rgb.fetchInterval", "0");

    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    const live = document.querySelector(".toolbar-live")!;
    const fixed = document.querySelector(".toolbar .push")!;

    fireEvent.keyDown(window, { key: "0", metaKey: true });
    const note = await screen.findByText("화면 크기 100%");
    expect(live.contains(note)).toBe(true);
    expect(note.classList.contains("toolbar-status")).toBe(true);

    // The back button shares one grid cell with the column buttons, so maximizing swaps them without a width change.
    const stack = fixed.querySelector(".stack")!;
    const back = screen.getByRole("button", { name: "바둑판으로 돌아가기" });
    expect(stack.contains(back) && back.classList.contains("off")).toBe(true);
    fireEvent.click(document.querySelector<HTMLButtonElement>(".tile [aria-label='크게 보기']")!);
    await waitFor(() => expect(back.classList.contains("off")).toBe(false));
    expect(stack.querySelector("[aria-label='열 수']")!.classList.contains("off")).toBe(true);
    expect(fixed.textContent).not.toMatch(/화면 크기|모두 확인|변경 \d/);

    // Filter counts reserve as many digits as the repo total, so a count going from 0 to 2 digits keeps the chip width.
    expect((document.querySelector("[aria-label='필터']") as HTMLElement).style.getPropertyValue("--count-w")).toBe("1ch");
    await act(() => new Promise((r) => setTimeout(r, 0)));
  });

  it("folds the view controls, then the filter chips, into 더보기 when the line is too short, and keeps the hint inline", async () => {
    vi.stubGlobal("IntersectionObserver", ShowAll);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
      if (cmd === "repo_log") return structuredClone(log);
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      return null;
    });
    localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
    localStorage.setItem("rgb.fetchInterval", "0");
    // An 800px line: search 160 + chips 400 + live slot 150 + controls 500 (300 without 열 수·정렬) and the gaps.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("toolbar") ? 800 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const c = this.classList;
      if (c.contains("search")) return 160;
      if (c.contains("toolbar-filters")) return 400;
      if (c.contains("toolbar-live")) return 150;
      if (c.contains("toolbar-end")) return this.querySelector(".toolbar-view") ? 500 : 300;
      return 0;
    });

    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    const bar = document.querySelector(".toolbar")!;
    expect(bar.querySelector("[aria-label='필터']")).toBeNull();
    expect(bar.querySelector("[aria-label='열 수']")).toBeNull();
    expect(bar.classList.contains("wrap")).toBe(false);
    expect(bar.querySelector(":scope > .coach")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Fetch" })).toBeTruthy();

    const more = screen.getByRole("button", { name: "더보기" });
    fireEvent.click(more);
    const panel = screen.getByRole("group", { name: "더보기" });
    expect(panel.querySelector("[aria-label='열 수']")).not.toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: /작업 중/ }));
    // Picking closes the panel, gives focus back to the button, and the button says a filter is on.
    expect(screen.queryByRole("group", { name: "더보기" })).toBeNull();
    const after = screen.getByRole("button", { name: "더보기 (필터: 작업 중)" });
    await act(() => new Promise((r) => requestAnimationFrame(r)));
    expect(document.activeElement).toBe(after);
    expect(after.classList.contains("on")).toBe(true);
    fireEvent.click(after);
    // The first Esc only dismisses the focused control's tooltip, as everywhere in the app.
    const open = screen.getByRole("group", { name: "더보기 (필터: 작업 중)" });
    fireEvent.keyDown(open, { key: "Escape" });
    if (open.isConnected) fireEvent.keyDown(open, { key: "Escape" });
    expect(screen.queryByRole("group", { name: /더보기/ })).toBeNull();
    expect(document.activeElement).toBe(after);

    fireEvent.click(screen.getByRole("button", { name: "사용법 안내 닫기" }));
    expect(document.querySelector(".coach")).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 0)));
  });

  it("moves the usage hint into 더보기 rather than wrapping when it alone does not fit", async () => {
    vi.stubGlobal("IntersectionObserver", ShowAll);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
      if (cmd === "repo_log") return structuredClone(log);
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      return null;
    });
    localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
    localStorage.setItem("rgb.fetchInterval", "0");
    // A 650px line: search 160 + hint 100 + live slot 150 + controls 300 is 710 even with chips and view folded.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("toolbar") ? 650 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const c = this.classList;
      if (c.contains("search")) return 160;
      if (c.contains("coach")) return 100;
      if (c.contains("toolbar-filters")) return 400;
      if (c.contains("toolbar-live")) return 150;
      if (c.contains("toolbar-end")) return this.querySelector(".toolbar-view") ? 500 : 300;
      return 0;
    });

    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    const bar = document.querySelector(".toolbar")!;
    expect(bar.querySelector(".coach")).toBeNull();
    expect(bar.classList.contains("wrap")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    const panel = screen.getByRole("group", { name: "더보기" });
    fireEvent.click(within(panel).getByRole("button", { name: "사용법 안내 닫기" }));
    expect(document.querySelector(".coach")).toBeNull();
    expect(screen.getByRole("button", { name: "더보기" }).dataset.tip).toMatch(/^필터·/);
    await act(() => new Promise((r) => setTimeout(r, 0)));
  });

  it("leaves only the way in on an empty board: no filters, columns, fetch or coach banner", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      return null;
    });
    render(<App />);
    const add = await screen.findAllByRole("button", { name: "폴더 추가" });
    expect(add.some((b) => b.classList.contains("primary"))).toBe(true);
    expect(screen.getByText(/두 단계 아래/)).toBeTruthy();
    expect(document.querySelector("[aria-label='필터']")).toBeNull();
    expect(document.querySelector("[aria-label='열 수']")).toBeNull();
    expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
    expect(document.querySelector(".coach")).toBeNull();
  });

  it("sizes every toolbar item independently of its content and sticks to the top", () => {
    expect(decls(".toolbar")).toMatchObject({ position: "sticky", top: "0" });
    // The search takes what the line has left, between its basis and 300px; lines break on the basis alone.
    expect(decls(".search")).toMatchObject({ flex: "1 1 calc(210px * var(--fs))", "min-width": "160px", "max-width": "calc(300px * var(--fs))" });
    // One line: groups that do not fit fold into 더보기 instead of wrapping (App measures them).
    expect(decls(".toolbar")["flex-wrap"]).toBe("nowrap");
    expect(decls(".toolbar-filters, .toolbar-view")).toMatchObject({ flex: "none", "flex-wrap": "nowrap" });
    // The usage hint sits in the live slot and takes only its spare room.
    expect(decls(".coach")).toMatchObject({ flex: "none", height: "28px" });
    const live = decls(".toolbar-live");
    // A slot no narrower than its basis and one chip tall, even when empty.
    expect(live["min-width"]).toBe(live.flex.replace(/^1 1 /, ""));
    expect(live.height).toBe("32px");
    // '모두 확인' (71px) + gap + '변경 123' (70px) at 13px always fit on the first line, so only the status text can wrap.
    expect(Number(live["min-width"].match(/(\d+)px/)![1])).toBeGreaterThanOrEqual(71 + 8 + 70);
    // Too little room for a readable status sends it to the clipped second line instead of leaving '레…'.
    expect(live).toMatchObject({ "flex-wrap": "wrap", overflow: "hidden" });
    expect(decls(".toolbar-status")).toMatchObject({ flex: "1 1 calc(7em * var(--fs))", "line-height": "32px", "text-overflow": "ellipsis" });
    expect(decls(".chip .count")).toMatchObject({ "min-width": "var(--count-w, 0)", "font-variant-numeric": "tabular-nums" });
    expect(decls(".stack > *")["grid-area"]).toBe("1 / 1");
    expect(decls(".stack > .off").visibility).toBe("hidden");
    expect(decls(".main")["scroll-padding-top"]).toMatch(/var\(--toolbar-h/);
  });

  it("reserves room for the match count beside the search box's clear button", () => {
    const px = (v: string) => Number(v.match(/(\d+)px/)![1]);
    const count = decls(".search-count");
    expect(px(decls(".search.searching input")["padding-right"])).toBeGreaterThanOrEqual(px(count.right) + px(count["max-width"]));
    // '123/1234' at 12px tabular digits is about 55px.
    expect(px(count["max-width"])).toBeGreaterThanOrEqual(60);
    expect(count["text-overflow"]).toBe("ellipsis");
  });
});
