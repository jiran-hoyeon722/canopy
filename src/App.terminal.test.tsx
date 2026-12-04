// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerm } from "./test/fakeXterm";
import App from "./App";

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async () => ({ invoke: ipc.invoke, Channel: (await import("./test/fakeXterm")).FakeChannel }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: () => Promise.resolve() }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./test/fakeXterm")).FakeTerm }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));

beforeEach(() => {
  localStorage.clear();
  FakeTerm.all = [];
  ipc.invoke.mockReset();
  ipc.invoke.mockImplementation((cmd: string) => {
    if (cmd === "terminal_open") return Promise.resolve("t1");
    if (cmd === "git_identity") return Promise.reject(new Error("none"));
    return Promise.resolve(null);
  });
});
afterEach(cleanup);

const toggle = (target: Element = document.body) =>
  fireEvent.keyDown(target, { key: "`", code: "Backquote", ctrlKey: true });

describe("in-app terminal and global shortcuts", () => {
  it("Ctrl+` opens the panel and, while the shell has focus, app shortcuts stay quiet", async () => {
    render(<App />);
    await act(async () => {});
    toggle();
    expect(await screen.findByRole("tablist", { name: "터미널 탭" })).toBeTruthy();
    await act(async () => {});
    const input = FakeTerm.all[0].textarea!;
    expect(document.activeElement).toBe(input);

    for (const key of ["?", "/", "[", "]", "Escape"]) fireEvent.keyDown(input, { key });
    fireEvent.keyDown(input, { key: "k", metaKey: true });
    fireEvent.keyDown(input, { key: "r", metaKey: true });
    fireEvent.keyDown(input, { key: "f", metaKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".palette")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(ipc.invoke.mock.calls.some(([c]) => c === "scan_repos")).toBe(false);

    // Ctrl+` still works from inside and hides the panel without ending the shell.
    toggle(input);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(ipc.invoke.mock.calls.some(([c]) => c === "terminal_close")).toBe(false);

    // Outside the terminal the same keys work again.
    fireEvent.keyDown(document.body, { key: "?" });
    expect(screen.getByRole("dialog", { name: "키보드 단축키" })).toBeTruthy();
  });

  it("hiding the panel hands focus back to where it was before the shell", async () => {
    render(<App />);
    await act(async () => {});
    const search = screen.getByRole("searchbox");
    search.focus();
    toggle(search);
    await screen.findByRole("tablist", { name: "터미널 탭" });
    await act(async () => {});
    expect(document.activeElement).toBe(FakeTerm.all[0].textarea);
    toggle(FakeTerm.all[0].textarea!);
    expect(document.activeElement).toBe(search);

    toggle(search);
    await act(async () => {});
    const hide = screen.getByRole("button", { name: "터미널 패널 숨기기" });
    hide.focus();
    fireEvent.click(hide);
    expect(document.activeElement).toBe(search);
  });

  it("the palette offers opening and toggling the terminal", async () => {
    render(<App />);
    await act(async () => {});
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    const input = document.querySelector<HTMLInputElement>(".palette-input")!;
    fireEvent.change(input, { target: { value: "터미널" } });
    const labels = screen.getAllByRole("option").map((o) => o.textContent);
    expect(labels.some((l) => l?.includes("터미널 열기"))).toBe(true);
    expect(labels.some((l) => l?.includes("터미널 패널 토글"))).toBe(true);
  });

  it("dragging the panel edge moves --term-h every frame but saves the height once, on release", async () => {
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
    render(<App />);
    await act(async () => {});
    toggle();
    const panel = await screen.findByRole("region", { name: "터미널" });
    const app = document.querySelector<HTMLElement>(".app")!;
    const start = parseInt(panel.style.height);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    try {
      const handle = screen.getByRole("separator", { name: "터미널 높이 조절" });
      fireEvent.pointerDown(handle, { button: 0, clientY: 600, pointerId: 1 });
      for (let y = 596; y >= 500; y -= 4) {
        fireEvent.pointerMove(handle, { clientY: y, pointerId: 1 });
        frames.splice(0).forEach((f) => f(0));
      }
      expect(panel.style.height).toBe(`${start + 100}px`);
      expect(app.style.getPropertyValue("--term-h")).toBe(`${start + 100}px`);
      expect(setItem.mock.calls.filter(([k]) => k === "rgb.termHeight")).toEqual([]);
      fireEvent.pointerUp(handle, { pointerId: 1 });
      expect(setItem.mock.calls.filter(([k]) => k === "rgb.termHeight")).toEqual([["rgb.termHeight", String(start + 100)]]);
      expect(panel.style.height).toBe(`${start + 100}px`);
      expect(app.style.getPropertyValue("--term-h")).toBe(`${start + 100}px`);
    } finally {
      raf.mockRestore();
      setItem.mockRestore();
    }
  });

  it("a saved height taller than the window is clamped so the tab bar stays on screen", async () => {
    localStorage.setItem("rgb.termHeight", "700");
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
    render(<App />);
    await act(async () => {});
    toggle();
    const panel = await screen.findByRole("region", { name: "터미널" });
    expect(panel.style.height).toBe("700px");
    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(panel.style.height).toBe("440px");
    expect(document.querySelector<HTMLElement>(".app")!.style.getPropertyValue("--term-h")).toBe("440px");
  });
});
