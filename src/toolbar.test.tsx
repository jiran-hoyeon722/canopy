// @vitest-environment jsdom
// The toolbar must keep its height while live status and transient chips come and go (no layout shift),
// and it stays on screen while the board scrolls.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

const log = repoLog([
  commit("bbbbbbb1", ["aaaaaaa1"], 1_700_000_200, [{ name: "main", kind: "local", isHead: true }], "두 번째 커밋"),
  commit("aaaaaaa1", [], 1_700_000_100, [], "첫 커밋"),
], { ahead: 0, behind: 0 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

// Vitest does not load stylesheets, so the layout contract is read from the file itself (tests run from the repo root).
let css = "";
beforeAll(async () => {
  const fs = await import(/* @vite-ignore */ "node:fs" as string);
  css = fs.readFileSync("src/styles.css", "utf8");
});
const rule = (selector: string) => {
  const m = css.match(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`, "m"));
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[1];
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

    fireEvent.click(document.querySelector<HTMLButtonElement>(".tile [aria-label='크게 보기']")!);
    const back = await screen.findByRole("button", { name: "바둑판으로 돌아가기" });
    expect(live.contains(back)).toBe(true);
    expect(fixed.textContent).not.toMatch(/화면 크기|바둑판|모두 확인|변경 \d/);
    await act(() => new Promise((r) => setTimeout(r, 0)));
  });

  it("sizes every toolbar item independently of its content and sticks to the top", () => {
    expect(rule(".toolbar")).toMatch(/position: sticky; top: 0/);
    expect(rule(".search")).toMatch(/flex: none; width: /);
    expect(rule(".toolbar-live")).toMatch(/flex: 1 1 calc\(160px \* var\(--fs\)\); min-width: 0/);
    expect(rule(".toolbar-status")).toMatch(/text-overflow: ellipsis/);
    expect(rule(".main")).toMatch(/scroll-padding-top: var\(--toolbar-h/);
  });

  it("reserves room for the match count beside the search box's clear button", () => {
    const pad = Number(rule(".search.searching input").match(/padding-right: calc\((\d+)px/)![1]);
    const count = rule(".search-count");
    const right = Number(count.match(/right: (\d+)px/)![1]);
    const width = Number(count.match(/max-width: calc\((\d+)px/)![1]);
    expect(pad).toBeGreaterThanOrEqual(right + width);
  });
});
