// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edgeScroll, hitTile, useTileDrag } from "./useTileDrag";

function Board({ onDrop }: { onDrop: (path: string, target: string, side: string) => void }) {
  const { start } = useTileDrag(onDrop);
  return (
    <div className="main">
      <div className="grid">
        {["/a", "/b"].map((p) => (
          <article key={p} data-path={p}>
            <button onPointerDown={(e) => start(p, e)}>{p}</button>
          </article>
        ))}
      </div>
    </div>
  );
}

const move = (x: number, y: number, buttons = 1) => act(() => { window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: x, clientY: y, buttons })); });
const up = () => act(() => { window.dispatchEvent(new Event("pointerup")); });

let frames: FrameRequestCallback[] = [];
let clock = 0;
// Runs the frames queued so far, `ms` apart.
const tick = (n = 1, ms = 40) => {
  for (let i = 0; i < n; i++) {
    clock += ms;
    const run = frames;
    frames = [];
    act(() => run.forEach((cb) => cb(clock)));
  }
};

beforeEach(() => {
  frames = [];
  clock = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  // /a at 0..100, /b at 100..200 along x, both 100px tall.
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.path === "/b" ? 100 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.path ? 100 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.path ? 100 : 0;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.querySelectorAll(".tile-ghost").forEach((g) => g.remove());
});

describe("hitTile", () => {
  const boxes = [{ path: "/a", box: { left: 0, top: 0, width: 100, height: 100 } }, { path: "/b", box: { left: 0, top: 100, width: 300, height: 100 } }];
  it("finds the tile under the pointer and its side; a full-row tile splits top/bottom", () => {
    expect(hitTile(boxes, 300, 80, 50)).toEqual({ over: "/a", side: "after" });
    expect(hitTile(boxes, 300, 250, 120)).toEqual({ over: "/b", side: "before" });
    expect(hitTile(boxes, 300, 150, 50)).toBeNull();
  });
});

describe("edgeScroll", () => {
  it("is still in the middle and speeds up towards either edge", () => {
    expect(edgeScroll(500, 0, 1000, 16)).toBe(0);
    const near = edgeScroll(990, 0, 1000, 16);
    const nearer = edgeScroll(999, 0, 1000, 16);
    expect(near).toBeGreaterThan(0);
    expect(nearer).toBeGreaterThan(near);
    expect(edgeScroll(5, 0, 1000, 16)).toBeLessThan(0);
    // Speed is per ms, so a slow frame scrolls as far as two fast ones.
    expect(edgeScroll(990, 0, 1000, 32)).toBeCloseTo(near * 2);
  });
});

describe("useTileDrag", () => {
  const setup = () => {
    const onDrop = vi.fn();
    const view = render(<Board onDrop={onDrop} />);
    const a = view.container.querySelector<HTMLElement>("[data-path='/a']")!;
    fireEvent.pointerDown(view.getByText("/a"), { button: 0, clientX: 10, clientY: 10 });
    return { onDrop, a };
  };

  it("lifts a copy, leaves the tile as its slot, and drops where the pointer settled", () => {
    const { onDrop, a } = setup();
    move(180, 50);
    expect(document.body.classList.contains("tile-dragging")).toBe(true);
    expect(document.querySelector(".tile-ghost")).not.toBeNull();
    expect(a.dataset.placeholder).toBe("");
    tick(3);
    expect((document.querySelector(".tile-ghost") as HTMLElement).style.transform).toMatch(/^translate3d\(170px, 40px, 0(px)?\) scale\(1\.0\d*\)$/);
    up();
    expect(onDrop).toHaveBeenCalledWith("/a", "/b", "after");
    expect(document.body.classList.contains("tile-dragging")).toBe(false);
    expect(document.querySelector(".tile-ghost")).toBeNull();
    expect(a.dataset.placeholder).toBeUndefined();
  });

  it("doesn't reorder for a tile the pointer only brushed past", () => {
    const { onDrop } = setup();
    move(180, 50);
    tick(1, 16);
    move(10, 50);
    tick(3);
    up();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("treats a press without movement as a click and Esc as cancel", () => {
    const { onDrop } = setup();
    move(11, 11);
    up();
    expect(onDrop).not.toHaveBeenCalled();
    expect(document.querySelector(".tile-ghost")).toBeNull();

    fireEvent.pointerDown(document.querySelector("[data-path='/a'] button")!, { button: 0, clientX: 10, clientY: 10 });
    move(180, 50);
    tick(3);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.querySelector(".tile-ghost")).toBeNull();
    up();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("cancels when a move arrives with no button held (released outside the window)", () => {
    const { onDrop } = setup();
    move(180, 50);
    tick(3);
    move(180, 50, 0);
    expect(document.body.classList.contains("tile-dragging")).toBe(false);
    up();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("scrolls near the edge and re-targets with the pointer held still", () => {
    const onDrop = vi.fn();
    const view = render(<Board onDrop={onDrop} />);
    const main = view.container.querySelector<HTMLElement>(".main")!;
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 200 } as DOMRect);
    const grid = view.container.querySelector<HTMLElement>(".grid")!;
    let gridTop = 0;
    vi.spyOn(grid, "getBoundingClientRect").mockImplementation(() => ({ left: 0, top: gridTop, width: 200, height: 100 }) as DOMRect);
    fireEvent.pointerDown(view.getByText("/a"), { button: 0, clientX: 10, clientY: 100 });
    move(180, 195);
    tick(1);
    expect(main.scrollTop).toBeGreaterThan(0);
    expect(onDrop).not.toHaveBeenCalled();
    // The board scrolled /b up under the still pointer.
    gridTop = 120;
    tick(3);
    up();
    expect(onDrop).toHaveBeenCalledWith("/a", "/b", "after");
  });
});
