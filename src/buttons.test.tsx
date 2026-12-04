// @vitest-environment jsdom
// Every button a first-time user can reach must say what it does: an accessible name, plus a tooltip (data-tip)
// unless the button already shows a text label.
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import type { FileChange } from "./lib/git";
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

const file = (path: string): FileChange => ({
  path, oldPath: null, status: "M", additions: 1, deletions: 1, binary: false, truncated: false, patch: "@@ -1 +1 @@\n-a\n+b\n",
});
const log = repoLog([
  commit("ccccccc1", ["bbbbbbb1"], 1_700_000_300, [{ name: "main", kind: "local", isHead: true }], "세 번째 커밋"),
  commit("bbbbbbb1", ["aaaaaaa1"], 1_700_000_200, [], "두 번째 커밋"),
  commit("aaaaaaa1", [], 1_700_000_100, [], "첫 커밋"),
], { ahead: 1, behind: 0 });

const visibleText = (el: Element): string =>
  [...el.childNodes].map((n) => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? "";
    if (!(n instanceof Element) || n.getAttribute("aria-hidden") === "true" || n.classList.contains("sr")) return "";
    return visibleText(n);
  }).join("").trim();

const accessibleName = (el: Element) => {
  const by = el.getAttribute("aria-labelledby");
  if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
  return el.getAttribute("aria-label")?.trim() || el.textContent?.trim() || "";
};

const audit = (seen: Set<string>) => {
  const bad: string[] = [];
  // Backdrops are full-screen click-away areas, not controls anyone looks for.
  for (const b of document.querySelectorAll<HTMLButtonElement>("button:not(.scrim):not(.scrim-clear)")) {
    const name = accessibleName(b);
    seen.add(name);
    if (!name) bad.push(b.outerHTML.slice(0, 120));
    else if (!b.dataset.tip?.trim() && !visibleText(b)) bad.push(`${name}: no tooltip or visible label`);
  }
  return bad;
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("buttons", () => {
  it("all have a name and either a tooltip or visible text on the main screens", async () => {
    vi.stubGlobal("IntersectionObserver", ShowAll);
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha" }, { path: "/w/beta", name: "beta" }];
      if (cmd === "repo_log") return structuredClone(log);
      if (cmd === "watch_repos") return [];
      if (cmd === "git_identity") return { name: null, email: null };
      if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
      if (cmd === "commit_diff") return [file("src/app.ts")];
      return null;
    });
    localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
    localStorage.setItem("rgb.fetchInterval", "0");
    localStorage.setItem("rgb.labels", JSON.stringify({ "/w/alpha": { alias: "알파", emoji: "🚀" } }));

    render(<App />);
    await screen.findAllByText("세 번째 커밋");
    const seen = new Set<string>();
    const bad: string[] = [];
    bad.push(...audit(seen));

    // Tile header popovers and the commit detail.
    const [tile] = document.querySelectorAll<HTMLElement>(".tile");
    fireEvent.click(tile.querySelector<HTMLButtonElement>("[aria-label='별칭·이모지 편집']")!);
    fireEvent.click(tile.querySelector<HTMLButtonElement>("[aria-label='경로 필터']")!);
    fireEvent.click(screen.getAllByRole("option", { name: /두 번째 커밋/ })[0]);
    await screen.findByText("app.ts");
    bad.push(...audit(seen));

    // Commit context menu.
    fireEvent.contextMenu(screen.getAllByRole("option", { name: /세 번째 커밋/ })[0], { clientX: 10, clientY: 10 });
    await screen.findByRole("menu");
    bad.push(...audit(seen));
    fireEvent.click(screen.getByRole("button", { name: "메뉴 닫기" }));

    // Diff drawer.
    fireEvent.click(document.querySelector<HTMLButtonElement>(".detail .file-item")!);
    await screen.findByRole("dialog", { name: /diff/ });
    bad.push(...audit(seen));
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    await act(() => new Promise((r) => setTimeout(r, 250)));

    // 환경설정 and the shortcut help.
    // 환경설정 is a page with one category at a time; walk each one.
    fireEvent.click(screen.getByRole("button", { name: /환경설정/ }));
    const page = await screen.findByRole("region", { name: "환경설정" });
    for (const cat of within(page).getAllByRole("button").filter((b) => b.dataset.section)) {
      fireEvent.click(cat);
      bad.push(...audit(seen));
    }
    fireEvent.change(within(page).getByRole("combobox", { name: "설정 검색" }), { target: { value: "글자" } });
    bad.push(...audit(seen));
    fireEvent.click(screen.getByRole("button", { name: "환경설정 닫기" }));
    fireEvent.click(screen.getByRole("button", { name: /단축키/ }));
    bad.push(...audit(seen));

    expect(bad).toEqual([]);
    // The walk really reached each screen.
    for (const name of ["git fetch", "별칭·이모지 편집", "새로고침", "이 경로만 보기: src/app.ts", "줄바꿈", "전체 화면", "글자 크게", "화면 확대", "GitHub에서 보기", "보드로 돌아가기", "검색어 지우기", "명령 팔레트 (⌘K)", "커밋 해시 복사"]) {
      expect(seen, name).toContain(name);
    }
  });
});

describe("button and chip feedback", () => {
  const css: string = readFileSync("src/styles.css", "utf8");
  const base = (sel: string) => css.match(new RegExp(`^${sel.replace(/[.>]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`, "m"))?.[1] ?? "";
  const pressed = css.match(/^:is\(([^)]*)\):active:not\(:disabled\), \.chip-jump:active > \.branch-chip:not\(\.chip-out\) \{ scale: 0\.97; transition-duration: 0s; \}$/m);

  it.each([".icon-btn", ".chip", ".btn", ".seg", ".set-nav-item", ".chip-jump > .branch-chip", ".commit-row", ".palette-item"])(
    "%s eases colour in --dur-instant and never transitions all or a layout property",
    (sel) => {
      const transition = base(sel).match(/transition: ([^;]*);/)?.[1] ?? "";
      expect(transition).toContain("background-color var(--dur-instant) var(--ease-std)");
      for (const part of transition.split(/,\s*/)) {
        expect(["transform", "scale", "opacity", "background-color", "color", "border-color"]).toContain(part.split(" ")[0]);
      }
    },
  );

  it("snaps controls down with scale on :active (rows only change colour), skipping disabled ones", () => {
    expect(pressed?.[1].split(/,\s*/)).toEqual([".icon-btn", ".chip", ".btn", ".seg", ".set-nav-item"]);
    expect(css).toMatch(/^\.commit-row:active \{ background: [^;]+; transition-duration: 0s; \}$/m);
    expect(css).toMatch(/^\.palette-item:active \{ background: [^;]+; transition-duration: 0s; \}$/m);
    expect(css).not.toMatch(/\.(commit-row|palette-item):active[^{]*\{[^}]*(scale|transform)/);
  });

  it("drops the press scale under reduced motion", () => {
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
    expect(reduced).toMatch(/:is\(\.icon-btn, \.chip, \.btn, \.seg, \.set-nav-item\):active:not\(:disabled\), \.chip-jump:active > \.branch-chip:not\(\.chip-out\) \{ scale: none; \}/);
  });

  it("fades the tooltip out on opacity with --dur-instant and --ease-in", () => {
    expect(base(".tooltip.leaving")).toBe(" opacity: 0; transition: opacity var(--dur-instant) var(--ease-in); ");
  });
});
