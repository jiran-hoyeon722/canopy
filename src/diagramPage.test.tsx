// @vitest-environment jsdom
// The diagram page is the one place diagrams are made: the sidebar and ⌘K open it, the tiles carry nothing,
// and the toolbar shows a chip only while a job is queued or running.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { commit, repoLog } from "./lib/fixtures";
import { claudeStatusFor } from "./qa/handlers";
import type { DiagramJob } from "./lib/diagrams";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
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

let jobs: DiagramJob[] = [];

beforeEach(() => {
  jobs = [];
  vi.stubGlobal("IntersectionObserver", ShowAll);
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === "scan_repos") return [{ path: "/w/alpha", name: "alpha", kind: "repo", linkedTo: null }, { path: "/w/beta", name: "beta", kind: "repo", linkedTo: null }];
    if (cmd === "repo_log") return structuredClone(log);
    if (cmd === "watch_repos") return [];
    if (cmd === "git_identity") return { name: null, email: null };
    if (cmd === "repo_fingerprint") return { refs: log.fingerprint, uncommitted: 0 };
    if (cmd === "claude_status") return claudeStatusFor("ready");
    if (cmd === "diagram_list") return [];
    if (cmd === "diagram_jobs") return jobs;
    return null;
  });
  localStorage.setItem("rgb.roots", JSON.stringify(["/w"]));
  localStorage.setItem("rgb.fetchInterval", "0");
  localStorage.setItem("rgb.diagramHintSeen", "true");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const page = () => screen.queryByRole("region", { name: /^다이어그램/ });

describe("diagram page navigation", () => {
  it("tiles carry no diagram button; the sidebar opens the page and Esc brings the board back", async () => {
    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    for (const tile of document.querySelectorAll(".tile")) {
      expect(within(tile as HTMLElement).queryByRole("button", { name: /다이어그램/ })).toBeNull();
    }
    expect(document.querySelector("[data-diagram-btn], .dg-jobs")).toBeNull();
    expect(document.querySelector(".toolbar .dg-chip")).toBeNull();

    const nav = screen.getByRole("button", { name: "다이어그램" });
    nav.focus();
    fireEvent.click(nav);
    const region = page()!;
    expect(region).toBeTruthy();
    expect(document.querySelector(".main")!.hasAttribute("inert")).toBe(true);
    expect(within(region).getByRole("heading", { name: "왼쪽에서 저장소를 고르세요" })).toBeTruthy();
    expect(document.activeElement).toBe(within(region).getByRole("combobox", { name: /저장소 찾기/ }));

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(page()).toBeNull());
    expect(document.activeElement).toBe(nav);
  });

  it("⌘K opens the page, or goes straight to a repo's request box, and remembers the repo", async () => {
    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const input = document.querySelector<HTMLInputElement>(".palette-input")!;
    fireEvent.change(input, { target: { value: "다이어그램" } });
    const labels = screen.getAllByRole("option").map((o) => o.textContent);
    expect(labels.some((l) => l?.includes("다이어그램 페이지 열기"))).toBe(true);
    fireEvent.change(input, { target: { value: "다이어그램 만들기: beta" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(page()).toBeTruthy());
    const area = await within(page()!).findByRole("textbox", { name: "beta에서 무엇을 그릴까요?" });
    await waitFor(() => expect(document.activeElement).toBe(area));
    expect(JSON.parse(localStorage.getItem("rgb.diagramRepo")!)).toBe("/w/beta");
  });

  it("after ⌘K 만들기, a plain open focuses the repo search again; a typed request survives closing", async () => {
    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const input = document.querySelector<HTMLInputElement>(".palette-input")!;
    fireEvent.change(input, { target: { value: "다이어그램 만들기: beta" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const area = await within(await screen.findByRole("region", { name: /^다이어그램/ })).findByRole("textbox", { name: "beta에서 무엇을 그릴까요?" });
    await waitFor(() => expect(document.activeElement).toBe(area));
    fireEvent.change(area, { target: { value: "초안 텍스트" } });
    fireEvent.keyDown(area, { key: "Escape" });
    await waitFor(() => expect(page()).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "다이어그램" }));
    const region = await screen.findByRole("region", { name: /^다이어그램/ });
    const search = within(region).getByRole("combobox", { name: /저장소 찾기/ });
    await waitFor(() => expect(document.activeElement).toBe(search));
    // Past any frame left from the first open.
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(document.activeElement).toBe(search);
    expect((within(region).getByRole("textbox", { name: "beta에서 무엇을 그릴까요?" }) as HTMLTextAreaElement).value).toBe("초안 텍스트");
  });

  it("⌘K lists one 만들기 per repo only when the query names the repo, and works over the page", async () => {
    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const input = document.querySelector<HTMLInputElement>(".palette-input")!;
    fireEvent.change(input, { target: { value: "다이어그램" } });
    expect(screen.getAllByRole("option").some((o) => o.textContent?.startsWith("다이어그램 만들기:"))).toBe(false);
    fireEvent.change(input, { target: { value: "다이어그램 alpha" } });
    expect(screen.getAllByRole("option").filter((o) => o.textContent?.startsWith("다이어그램 만들기:")).map((o) => o.textContent)).toEqual(["다이어그램 만들기: alpha"]);
    fireEvent.keyDown(input, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "다이어그램" }));
    await waitFor(() => expect(page()).toBeTruthy());
    fireEvent.keyDown(document.activeElement!, { key: "k", metaKey: true });
    const again = await waitFor(() => document.querySelector<HTMLInputElement>(".palette-input")!);
    fireEvent.change(again, { target: { value: "beta" } });
    expect(screen.getAllByRole("option", { name: /다이어그램 만들기: beta/ })).toHaveLength(1);
    expect(screen.queryByRole("option", { name: /레포로 이동|Finder/ })).toBeNull();
    fireEvent.keyDown(again, { key: "Enter" });
    expect(page()).toBeTruthy();
    const area = await within(page()!).findByRole("textbox", { name: "beta에서 무엇을 그릴까요?" });
    await waitFor(() => expect(document.activeElement).toBe(area));
  });

  it("the toolbar chip shows only while a job runs, and opens the page on its repo", async () => {
    jobs = [{ jobId: "j1", repoPath: "/w/alpha", request: "구조", state: "running", stage: "read", startedAt: Date.now() }];
    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    const chip = await screen.findByRole("button", { name: "다이어그램 만드는 중 · alpha" });
    fireEvent.click(chip);
    await waitFor(() => expect(page()).toBeTruthy());
    expect(within(page()!).getByRole("listitem", { name: "alpha 다이어그램 만드는 중" })).toBeTruthy();
    expect(within(page()!).getByRole("option", { selected: true }).textContent).toContain("alpha");
  });

  it("no chip while nothing runs", async () => {
    render(<App />);
    await screen.findAllByText("두 번째 커밋");
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /다이어그램 (만드는 중|대기)/ })).toBeNull();
  });
});
