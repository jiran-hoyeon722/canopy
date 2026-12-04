// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INSTANT_MS } from "../lib/flip";
import { TIP_SCROLL_QUIET_MS, TIP_WARM_MS } from "../lib/tooltip";
import { TIP_DELAY_MS, TooltipLayer } from "./Tooltip";

function setup() {
  render(
    <div className="main" style={{ overflow: "hidden", contain: "strict" }}>
      <button aria-label="git fetch" data-tip="모든 레포에서 git fetch">F</button>
      <button data-tip="닫기">닫기</button>
      <span>plain</span>
      <TooltipLayer />
    </div>,
  );
  return { fetch: screen.getByRole("button", { name: "git fetch" }), close: screen.getByRole("button", { name: "닫기" }), plain: screen.getByText("plain") };
}

// A tip fading out is already gone for the user and for assistive tech.
const tip = () => document.querySelector<HTMLElement>("[role=tooltip]:not([hidden]):not(.leaving)");
const layer = () => document.querySelector<HTMLElement>("[role=tooltip]")!;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("TooltipLayer", () => {
  it("waits 400ms on a cold hover", () => {
    expect(TIP_DELAY_MS).toBe(400);
    expect(TIP_WARM_MS).toBeGreaterThanOrEqual(300);
  });

  it("fades out over --dur-instant, then hides, and a new show cancels the fade", () => {
    const { fetch, close, plain } = setup();
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    fireEvent.pointerOver(plain);
    expect(layer().hidden).toBe(false);
    expect(layer().classList.contains("leaving")).toBe(true);
    expect(layer().getAttribute("aria-hidden")).toBe("true");
    act(() => vi.advanceTimersByTime(INSTANT_MS));
    expect(layer().hidden).toBe(true);
    expect(layer().classList.contains("leaving")).toBe(false);

    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(0));
    fireEvent.pointerOver(plain);
    fireEvent.pointerOver(close);
    act(() => vi.advanceTimersByTime(0));
    expect(tip()?.textContent).toBe("닫기");
    act(() => vi.advanceTimersByTime(INSTANT_MS));
    expect(tip()?.textContent).toBe("닫기");
  });

  it("opens the next tip at once within the warm window after one closes, and cold after it", () => {
    const { fetch, close, plain } = setup();
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    fireEvent.pointerOver(plain);
    act(() => vi.advanceTimersByTime(TIP_WARM_MS - 50));
    fireEvent.pointerOver(close);
    act(() => vi.advanceTimersByTime(0));
    expect(tip()?.textContent).toBe("닫기");

    fireEvent.pointerOver(plain);
    act(() => vi.advanceTimersByTime(TIP_WARM_MS));
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS - 1));
    expect(tip()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(tip()?.textContent).toBe("모든 레포에서 git fetch");
  });

  it("does not warm up after a click closes the tip", () => {
    const { fetch, close, plain } = setup();
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    fireEvent.pointerDown(fetch);
    fireEvent.pointerOver(plain);
    fireEvent.pointerOver(close);
    act(() => vi.advanceTimersByTime(0));
    expect(tip()).toBeNull();
  });

  it("shows no hover tip while scrolling and hides an open one at once", () => {
    const { fetch, close, plain } = setup();
    const scroller = fetch.parentElement!;
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    expect(tip()).not.toBeNull();
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    expect(layer().hidden).toBe(true);

    // A pending show is dropped by a scroll that lands before it fires.
    fireEvent.pointerOver(close);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS - 10));
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    expect(tip()).toBeNull();

    // Right after a scroll even a warm hover waits the full delay.
    fireEvent.pointerOver(plain);
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    fireEvent.pointerOver(plain);
    act(() => { scroller.dispatchEvent(new Event("scroll")); });
    act(() => vi.advanceTimersByTime(TIP_SCROLL_QUIET_MS - 50));
    fireEvent.pointerOver(close);
    act(() => vi.advanceTimersByTime(0));
    expect(tip()).toBeNull();
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    expect(tip()?.textContent).toBe("닫기");
  });

  it("lets a scroll outside the board and tile bodies leave a pending hover tip alone", () => {
    const { fetch } = setup();
    const other = document.createElement("div");
    document.body.append(other);
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS - 10));
    act(() => { other.dispatchEvent(new Event("scroll")); });
    act(() => vi.advanceTimersByTime(10));
    expect(tip()?.textContent).toBe("모든 레포에서 git fetch");
    other.remove();
  });

  it("shows the tip under a resting pointer once the board stops scrolling", () => {
    const { fetch } = setup();
    fireEvent.pointerOver(fetch);
    const hoverQuery = document.querySelectorAll.bind(document);
    const spy = vi.spyOn(document, "querySelectorAll").mockImplementation(((sel: string) =>
      sel === ":hover" ? [document.documentElement, fetch] : hoverQuery(sel)) as typeof document.querySelectorAll);
    act(() => { fetch.parentElement!.dispatchEvent(new Event("scroll")); });
    act(() => vi.advanceTimersByTime(TIP_SCROLL_QUIET_MS + TIP_DELAY_MS - 1));
    expect(tip()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(tip()?.textContent).toBe("모든 레포에서 git fetch");
    spy.mockRestore();
  });

  it("keeps a keyboard-focused tip through a scroll", () => {
    const { fetch } = setup();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    act(() => { fetch.parentElement!.dispatchEvent(new Event("scroll")); });
    expect(tip()?.textContent).toBe("모든 레포에서 git fetch");
  });

  it("shows on hover only after the delay, in <body>, described by the trigger", () => {
    const { fetch } = setup();
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS - 1));
    expect(tip()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(tip()?.textContent).toBe("모든 레포에서 git fetch");
    expect(tip()?.parentElement).toBe(document.body);
    expect(fetch.getAttribute("aria-describedby")).toBe(tip()?.id);
  });

  it("hides when the pointer moves off and cancels a pending show", () => {
    const { fetch, plain } = setup();
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    expect(tip()).not.toBeNull();
    fireEvent.pointerOver(plain);
    expect(tip()).toBeNull();
    expect(fetch.hasAttribute("aria-describedby")).toBe(false);

    fireEvent.pointerOver(fetch);
    fireEvent.pointerOut(fetch, { relatedTarget: null });
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    expect(tip()).toBeNull();
  });

  it("moves straight to a neighbour once one tip is open", () => {
    const { fetch, close } = setup();
    fireEvent.pointerOver(fetch);
    act(() => vi.advanceTimersByTime(TIP_DELAY_MS));
    fireEvent.pointerOver(close);
    act(() => vi.advanceTimersByTime(0));
    expect(tip()?.textContent).toBe("닫기");
  });

  it("shows at once on keyboard focus and hides on Esc and blur", () => {
    const { fetch } = setup();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    expect(tip()?.textContent).toBe("모든 레포에서 git fetch");
    fireEvent.keyDown(fetch, { key: "Escape" });
    expect(tip()).toBeNull();
    expect(document.activeElement).toBe(fetch);

    act(() => fetch.blur());
    act(() => fetch.focus());
    expect(tip()).not.toBeNull();
    act(() => fetch.blur());
    expect(tip()).toBeNull();
  });

  it("stays hidden for focus that comes from a click", () => {
    const { fetch } = setup();
    fireEvent.pointerDown(fetch);
    act(() => fetch.focus());
    expect(tip()).toBeNull();
  });

  it("does not repeat a label that already says the same text", () => {
    const { close } = setup();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => close.focus());
    expect(tip()?.textContent).toBe("닫기");
    expect(close.hasAttribute("aria-describedby")).toBe(false);
  });

  it("keeps the tooltip element mounted so describedby always names it", () => {
    const { fetch } = setup();
    const el = document.querySelector<HTMLElement>("[role=tooltip]");
    expect(el?.hidden).toBe(true);
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    expect(fetch.getAttribute("aria-describedby")).toBe(el?.id);
    expect(el?.textContent).toBe("모든 레포에서 git fetch");
  });

  it("follows a data-tip that changes while open and hides when it is removed", async () => {
    const { fetch } = setup();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    await act(async () => fetch.setAttribute("data-tip", "줄바꿈 끄기"));
    expect(tip()?.textContent).toBe("줄바꿈 끄기");
    await act(async () => fetch.removeAttribute("data-tip"));
    expect(tip()).toBeNull();
  });

  it("hides when a key press removes the focused control", () => {
    const { fetch } = setup();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    fireEvent.keyDown(fetch, { key: "Enter" });
    fetch.remove();
    act(() => vi.advanceTimersByTime(0));
    expect(tip()).toBeNull();
  });

  it("lets Esc close only the tip, not what is underneath", () => {
    const { fetch } = setup();
    const under = vi.fn();
    window.addEventListener("keydown", under, true);
    try {
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => fetch.focus());
      fireEvent.keyDown(fetch, { key: "Escape" });
      expect(tip()).toBeNull();
      expect(under).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(fetch, { key: "Escape" });
      expect(under).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("keydown", under, true);
    }
  });

  it("lets Esc through to a dialog so one press closes the dialog and its tip", () => {
    render(
      <>
        <div role="dialog"><button data-tip="닫기 (Esc)">x</button></div>
        <TooltipLayer />
      </>,
    );
    const close = screen.getByRole("button", { name: "x" });
    const dialog = vi.fn();
    window.addEventListener("keydown", dialog, true);
    try {
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => close.focus());
      expect(tip()?.textContent).toBe("닫기 (Esc)");
      dialog.mockClear();
      fireEvent.keyDown(close, { key: "Escape" });
      expect(tip()).toBeNull();
      expect(dialog).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", dialog, true);
    }
  });

  it("follows its anchor when layout moves it without a scroll or resize", () => {
    const { fetch } = setup();
    let top = 100;
    fetch.getBoundingClientRect = () => ({ left: 200, top, width: 40, height: 20, right: 240, bottom: top + 20, x: 200, y: top, toJSON() {} }) as DOMRect;
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    const el = document.querySelector<HTMLElement>("[role=tooltip]")!;
    act(() => vi.advanceTimersByTime(50));
    expect(el.style.top).toBe("126px");
    top = 146;
    act(() => vi.advanceTimersByTime(50));
    expect(el.style.top).toBe("172px");
  });

  it("stops measuring once the anchor holds still and starts again when the page changes", async () => {
    const { fetch } = setup();
    let top = 100;
    const measure = vi.fn(() => ({ left: 200, top, width: 40, height: 20, right: 240, bottom: top + 20, x: 200, y: top, toJSON() {} }) as DOMRect);
    fetch.getBoundingClientRect = measure;
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => fetch.focus());
    act(() => vi.advanceTimersByTime(2_000));
    const settled = measure.mock.calls.length;
    act(() => vi.advanceTimersByTime(2_000));
    expect(measure.mock.calls.length).toBe(settled);
    top = 146;
    await act(async () => { document.body.append(document.createElement("div")); });
    act(() => vi.advanceTimersByTime(50));
    expect(document.querySelector<HTMLElement>("[role=tooltip]")!.style.top).toBe("172px");
  });

  it("lets Esc through on the maximized tile's restore button so one press restores the board", () => {
    render(
      <>
        <button data-max-toggle data-tip="바둑판으로 돌아가기 (Esc)">m</button>
        <TooltipLayer />
      </>,
    );
    const toggle = screen.getByRole("button", { name: "m" });
    const board = vi.fn();
    window.addEventListener("keydown", board, true);
    try {
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => toggle.focus());
      expect(tip()?.textContent).toBe("바둑판으로 돌아가기 (Esc)");
      board.mockClear();
      fireEvent.keyDown(toggle, { key: "Escape" });
      expect(tip()).toBeNull();
      expect(board).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", board, true);
    }
  });

  it("hides a focused tip whose anchor scrolled out of its scrolling dialog", () => {
    render(
      <>
        <div className="box" style={{ overflow: "auto" }}><button data-tip="닫기 (Esc)">x</button></div>
        <TooltipLayer />
      </>,
    );
    const close = screen.getByRole("button", { name: "x" });
    const box = document.querySelector<HTMLElement>(".box")!;
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
    box.getBoundingClientRect = () => rect(100, 100, 400, 400);
    let top = 120;
    close.getBoundingClientRect = () => rect(450, top, 30, 30);
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => close.focus());
    const el = document.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(el.style.visibility).not.toBe("hidden");
    top = -80;
    act(() => { box.dispatchEvent(new Event("scroll")); });
    expect(el.style.visibility).toBe("hidden");
    top = 120;
    act(() => { box.dispatchEvent(new Event("scroll")); });
    expect(el.style.visibility).not.toBe("hidden");
  });
});
