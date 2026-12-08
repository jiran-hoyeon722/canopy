// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChannel, FakeTerm } from "../test/fakeXterm";
import { addTab, EMPTY_TERMS, removeTab, type TermEvent, type TermState } from "../lib/terminal";
import { TerminalPanel } from "./TerminalPanel";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), fit: vi.fn() }));
vi.mock("@tauri-apps/api/core", async () => {
  const fake = await import("../test/fakeXterm");
  return { invoke: ipc.invoke, Channel: fake.FakeChannel };
});
vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("../test/fakeXterm")).FakeTerm }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() { ipc.fit(); } } }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

let nextId = 0;
beforeEach(() => {
  FakeTerm.all = [];
  FakeChannel.all = [];
  nextId = 0;
  ipc.invoke.mockReset();
  ipc.fit.mockReset();
  ipc.invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === "terminal_open" ? `t${++nextId}` : undefined));
});
afterEach(cleanup);

const calls = (cmd: string) => ipc.invoke.mock.calls.filter(([c]) => c === cmd).map(([, args]) => args);
const emit = (i: number, e: TermEvent) => act(() => (FakeChannel.all[i] as FakeChannel<TermEvent>).onmessage(e));

function Harness({ initial, onHeight }: { initial: TermState; onHeight?: (h: number) => void }) {
  const [s, setS] = useState(initial);
  const [h, setHeight] = useState(280);
  const setH = (v: number) => {
    onHeight?.(v);
    setHeight(v);
  };
  return (
    <>
      <button onClick={() => setS((x) => ({ ...x, shown: !x.shown }))}>toggle</button>
      {s.tabs.length > 0 && (
        <TerminalPanel state={s} height={h} onHeight={setH}
          onSelect={(key) => setS((x) => ({ ...x, active: key }))}
          onClose={(key) => setS((x) => removeTab(x, key))}
          onNew={() => setS((x) => addTab(x, x.lastCwd))}
          onHide={() => setS((x) => ({ ...x, shown: false }))} />
      )}
    </>
  );
}

const twoTabs = () => addTab(addTab(EMPTY_TERMS, "/w/web", "web"), "/w/api", "api");

describe("TerminalPanel", () => {
  it("opens a session per tab in its folder and wires output and input", async () => {
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    await act(async () => {});
    expect(calls("terminal_open")).toEqual([{ cwd: "/w/web", cols: 80, rows: 24, onEvent: FakeChannel.all[0], claude: null }]);
    expect(FakeTerm.all[0].options.theme).toMatchObject({ background: "#111318" });

    emit(0, { kind: "data", data: "hello\r\n" });
    expect(FakeTerm.all[0].written).toContain("hello\r\n");

    FakeTerm.all[0].type("ls\r");
    expect(calls("terminal_write")).toEqual([{ id: "t1", data: "ls\r" }]);
    expect(document.activeElement).toBe(FakeTerm.all[0].textarea);
  });

  it("asks the backend to start claude in a tab opened for it, naming only the diagram", async () => {
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "claude · web", { kind: "refine", id: "0190-abc" })} />);
    await act(async () => {});
    expect(calls("terminal_open")).toEqual([{ cwd: "/w/web", cols: 80, rows: 24, onEvent: FakeChannel.all[0], claude: { kind: "refine", id: "0190-abc" } }]);
  });

  it("exposes tabs with accessible names and switches between them", async () => {
    render(<Harness initial={twoTabs()} />);
    await act(async () => {});
    expect(screen.getByRole("tablist", { name: "터미널 탭" })).toBeTruthy();
    const [web, api] = screen.getAllByRole("tab");
    expect(web.textContent).toBe("web");
    expect(api.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(api.id);
    fireEvent.click(web);
    expect(web.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(web, { key: "ArrowRight" });
    expect(api.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "새 터미널" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "터미널 높이 조절" })).toBeTruthy();
  });

  it("closing a tab kills its session only", async () => {
    render(<Harness initial={twoTabs()} />);
    await act(async () => {});
    fireEvent.click(document.querySelector(`[data-close="${screen.getAllByRole("tab")[0].dataset.tab}"]`)!);
    expect(calls("terminal_close")).toEqual([{ id: "t1" }]);
    expect(FakeTerm.all[0].disposed).toBe(true);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["api"]);
  });

  it("the tablist owns only tabs, and Delete on a tab closes it", async () => {
    render(<Harness initial={twoTabs()} />);
    await act(async () => {});
    const list = screen.getByRole("tablist");
    const exposed = [...list.querySelectorAll("button, [role]")].filter((el) => !el.closest("[aria-hidden='true']") && el.getAttribute("role") !== "presentation");
    expect(exposed.map((el) => el.getAttribute("role"))).toEqual(["tab", "tab"]);
    const api = screen.getAllByRole("tab")[1];
    expect(api.getAttribute("aria-keyshortcuts")).toBe("Delete");
    fireEvent.keyDown(api, { key: "Delete" });
    expect(calls("terminal_close")).toEqual([{ id: "t2" }]);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["web"]);
  });

  it("acks drawn output so the backend may keep sending", async () => {
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    emit(0, { kind: "data", data: "early" });
    await act(async () => {});
    expect(calls("terminal_ack")).toEqual([{ id: "t1", count: 1 }]);
    emit(0, { kind: "data", data: "a" });
    emit(0, { kind: "data", data: "b" });
    await act(async () => {});
    expect(calls("terminal_ack")).toEqual([{ id: "t1", count: 1 }, { id: "t1", count: 2 }]);
  });

  it("a resize while the session is still opening reaches the pty once it is open", async () => {
    let resolve: (id: string) => void = () => {};
    ipc.invoke.mockImplementation((cmd: string) => (cmd === "terminal_open" ? new Promise((r) => (resolve = r)) : Promise.resolve()));
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    act(() => FakeTerm.all[0].resize(132, 40));
    expect(calls("terminal_resize")).toEqual([]);
    await act(async () => resolve("t9"));
    expect(calls("terminal_resize")).toEqual([{ id: "t9", cols: 132, rows: 40 }]);
  });

  it("keys typed while the session is still opening reach the shell once it is open", async () => {
    let resolve: (id: string) => void = () => {};
    ipc.invoke.mockImplementation((cmd: string) => (cmd === "terminal_open" ? new Promise((r) => (resolve = r)) : Promise.resolve()));
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    FakeTerm.all[0].type("l");
    FakeTerm.all[0].type("s");
    expect(calls("terminal_write")).toEqual([]);
    await act(async () => resolve("t9"));
    FakeTerm.all[0].type("\r");
    expect(calls("terminal_write")).toEqual([{ id: "t9", data: "ls" }, { id: "t9", data: "\r" }]);
  });

  it("Korean typed through WebKit's IME reaches the shell as whole syllables, shown over the cursor meanwhile", async () => {
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    await act(async () => {});
    const ta = FakeTerm.all[0].textarea!;
    const change = (inputType: string, data: string) => ta.dispatchEvent(new InputEvent("input", { inputType, data, bubbles: true }));
    change("insertText", "ㅎ");
    change("insertReplacementText", "하");
    const preedit = document.querySelector<HTMLElement>(".term-preedit")!;
    expect(preedit.hidden).toBe(false);
    expect(preedit.textContent).toBe("하");
    expect(preedit.getAttribute("aria-hidden")).toBe("true");
    expect(preedit.style.fontSize).toBe(`${FakeTerm.all[0].options.fontSize}px`);
    expect(preedit.style.fontFamily).not.toBe("");
    expect(preedit.style.color).not.toBe("");
    change("insertText", "ㄴ");
    change("insertReplacementText", "나");
    fireEvent.keyDown(ta, { key: "Enter", keyCode: 13 });
    expect(calls("terminal_write")).toEqual([{ id: "t1", data: "하" }, { id: "t1", data: "나" }]);
    expect(preedit.hidden).toBe(true);
  });

  it("hiding the panel keeps the sessions alive", async () => {
    render(<Harness initial={twoTabs()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "터미널 패널 숨기기" }));
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(calls("terminal_close")).toEqual([]);
    fireEvent.click(screen.getByText("toggle"));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(calls("terminal_open")).toHaveLength(2);
  });

  it("the + button opens another session in the last repo", async () => {
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "새 터미널" }));
    await act(async () => {});
    expect(calls("terminal_open").map((a) => (a as { cwd: string }).cwd)).toEqual(["/w/web", "/w/web"]);
  });

  it("after the shell exits, a key press closes the tab", async () => {
    render(<Harness initial={twoTabs()} />);
    await act(async () => {});
    emit(1, { kind: "exit", code: 0 });
    expect(FakeTerm.all[1].written.join("")).toContain("셸이 종료되었습니다");
    act(() => FakeTerm.all[1].type("x"));
    expect(calls("terminal_write")).toEqual([]);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["web"]);
  });

  it("closes a session whose id arrives after the tab is gone", async () => {
    let resolve: (id: string) => void = () => {};
    ipc.invoke.mockImplementation((cmd: string) => (cmd === "terminal_open" ? new Promise((r) => (resolve = r)) : Promise.resolve()));
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    fireEvent.keyDown(screen.getByRole("tab"), { key: "Delete" });
    await act(async () => resolve("late"));
    expect(calls("terminal_close")).toEqual([{ id: "late" }]);
  });

  it("⌘C copies the selection, ⌘V is left to the paste event, Ctrl+` passes through to the app", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
    await act(async () => {});
    const t = FakeTerm.all[0];
    t.selection = "copied text";
    expect(t.keyHandler(new KeyboardEvent("keydown", { key: "c", metaKey: true }))).toBe(false);
    expect(writeText).toHaveBeenCalledWith("copied text");
    expect(t.keyHandler(new KeyboardEvent("keydown", { key: "v", metaKey: true }))).toBe(false);
    expect(t.keyHandler(new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true }))).toBe(false);
    expect(t.keyHandler(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }))).toBe(true);
  });

  it("dragging the top edge paints once per frame and commits the height once, on release", async () => {
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const size = (v: number) => ({ get: () => v, configurable: true });
    Object.defineProperties(HTMLElement.prototype, { offsetWidth: size(800), offsetHeight: size(300) });
    try {
      const onHeight = vi.fn();
      render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} onHeight={onHeight} />);
      await act(async () => {});
      const handle = screen.getByRole("separator");
      const panel = screen.getByRole("region", { name: "터미널" });
      ipc.fit.mockClear();
      fireEvent.pointerDown(handle, { button: 0, clientY: 600, pointerId: 1 });
      expect(document.body.classList.contains("term-resizing")).toBe(true);
      fireEvent.pointerMove(handle, { clientY: 560, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientY: 540, pointerId: 1 });
      expect(frames).toHaveLength(1);
      expect(panel.style.height).toBe("280px");
      act(() => frames.shift()!(0));
      expect(panel.style.height).toBe("340px");
      fireEvent.pointerMove(handle, { clientY: 500, pointerId: 1 });
      expect(onHeight).not.toHaveBeenCalled();
      expect(ipc.fit).not.toHaveBeenCalled();

      fireEvent.pointerUp(handle, { pointerId: 1 });
      expect(document.body.classList.contains("term-resizing")).toBe(false);
      expect(onHeight.mock.calls).toEqual([[380]]);
      expect(ipc.fit).toHaveBeenCalledTimes(1);
      expect(panel.style.height).toBe("380px");
      expect(handle.getAttribute("aria-valuenow")).toBe("380");

      fireEvent.keyDown(handle, { key: "ArrowDown" });
      expect(onHeight).toHaveBeenLastCalledWith(356);
      expect(handle.getAttribute("aria-valuenow")).toBe("356");
    } finally {
      raf.mockRestore();
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });

  it("a cancelled drag keeps the last painted height and clamps to the window", async () => {
    Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
    const onHeight = vi.fn();
    render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} onHeight={onHeight} />);
    await act(async () => {});
    const handle = screen.getByRole("separator");
    fireEvent.pointerDown(handle, { button: 0, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 0, pointerId: 1 });
    fireEvent.pointerCancel(handle, { clientY: 0, pointerId: 1 });
    expect(onHeight.mock.calls).toEqual([[440]]);
    expect(screen.getByRole("region", { name: "터미널" }).style.height).toBe("440px");
    fireEvent.pointerMove(handle, { clientY: 300, pointerId: 1 });
    expect(onHeight).toHaveBeenCalledTimes(1);
  });
  it("losing pointer capture ends the drag, and a stale drag never outlives the panel", async () => {
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
    const onHeight = vi.fn();
    const view = render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} onHeight={onHeight} />);
    await act(async () => {});
    const handle = screen.getByRole("separator");
    fireEvent.pointerDown(handle, { button: 0, clientY: 600, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 560, pointerId: 1 });
    fireEvent(handle, new Event("lostpointercapture"));
    expect(onHeight.mock.calls).toEqual([[320]]);
    expect(document.body.classList.contains("term-resizing")).toBe(false);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(onHeight).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(handle, { button: 0, clientY: 600, pointerId: 2 });
    expect(document.body.classList.contains("term-resizing")).toBe(true);
    view.unmount();
    expect(document.body.classList.contains("term-resizing")).toBe(false);
    expect(onHeight).toHaveBeenCalledTimes(1);
  });

  it("while dragging the shell refits at most every 100ms; afterwards resizes are debounced again", async () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { observers.push(cb); }
      observe() {}
      disconnect() {}
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const size = (v: number) => ({ get: () => v, configurable: true });
    Object.defineProperties(HTMLElement.prototype, { offsetWidth: size(800), offsetHeight: size(300) });
    try {
      render(<Harness initial={addTab(EMPTY_TERMS, "/w/web", "web")} />);
      await act(async () => {});
      const resized = () => act(() => observers.forEach((cb) => cb()));
      const handle = screen.getByRole("separator");
      vi.advanceTimersByTime(200);
      ipc.fit.mockClear();

      fireEvent.pointerDown(handle, { button: 0, clientY: 600, pointerId: 1 });
      resized();
      vi.advanceTimersByTime(0);
      expect(ipc.fit).toHaveBeenCalledTimes(1);
      for (let t = 0; t < 4; t++) {
        vi.advanceTimersByTime(20);
        resized();
      }
      expect(ipc.fit).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(20);
      expect(ipc.fit).toHaveBeenCalledTimes(2);

      fireEvent.pointerMove(handle, { clientY: 560, pointerId: 1 });
      fireEvent.pointerUp(handle, { pointerId: 1 });
      expect(ipc.fit).toHaveBeenCalledTimes(3);
      resized();
      vi.advanceTimersByTime(59);
      resized();
      vi.advanceTimersByTime(59);
      expect(ipc.fit).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(1);
      expect(ipc.fit).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });
});
