// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardBounds, clampShift, edgeScroll, hitTile, mayReorder, REORDER_PX, REVERT_PX, useTileDrag } from "./useTileDrag";

const shown = vi.hoisted(() => ({ orders: [] as (string[] | null)[] }));
vi.mock("./usePackedGrid", async (orig) => {
  const mod = await orig<typeof import("./usePackedGrid")>();
  return {
    ...mod,
    previewOrder: (grid: HTMLElement, order: string[] | null, repack?: boolean) => {
      shown.orders.push(order);
      mod.previewOrder(grid, order, repack);
    },
  };
});

function Board({ onDrop, paths = ["/a", "/b"] }: { onDrop: (path: string, target: string, side: string) => void; paths?: string[] }) {
  const { start } = useTileDrag(onDrop);
  return (
    <div className="main">
      <div className="grid">
        {paths.map((p) => (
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
  shown.orders = [];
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

describe("clampShift", () => {
  it("follows the pointer inside the bounds and stops the card at either edge", () => {
    expect(clampShift(50, 100, 200, 0, 1000)).toBe(50);
    expect(clampShift(900, 100, 200, 0, 1000)).toBe(700);
    expect(clampShift(-500, 100, 200, 0, 1000)).toBe(-100);
  });

  it("never moves a card that starts outside or can't fit at pick-up", () => {
    // Half off the right edge: it may go further left, not further out.
    expect(clampShift(0, 900, 200, 0, 1000)).toBe(0);
    expect(clampShift(50, 900, 200, 0, 1000)).toBe(0);
    expect(clampShift(-300, 900, 200, 0, 1000)).toBe(-300);
    // Taller than the board.
    expect(clampShift(0, 100, 2000, 0, 800)).toBe(0);
    expect(clampShift(-5000, 100, 2000, 0, 800)).toBe(-1300);
  });
});

describe("cardBounds", () => {
  it("keeps the card off a classic scrollbar and inside the window", () => {
    const el = document.createElement("div");
    Object.defineProperties(el, { clientLeft: { value: 0 }, clientTop: { value: 0 }, clientWidth: { value: 385 }, clientHeight: { value: 300 } });
    const r = { left: 0, top: 40, right: 400, bottom: 340, width: 400, height: 300 } as DOMRect;
    expect(cardBounds(el, r)).toEqual({ left: 8, top: 48, right: 377, bottom: Math.min(window.innerHeight, 340) - 8 });
  });

  it("falls back to the window when there is no board", () => {
    expect(cardBounds(null)).toEqual({ left: 8, top: 8, right: window.innerWidth - 8, bottom: window.innerHeight - 8 });
  });
});

describe("mayReorder", () => {
  it("waits for the pointer to travel after a reorder, further to bring an order back", () => {
    expect(mayReorder("x", [], null, 0, 0)).toBe(true);
    expect(mayReorder("x", ["y"], { x: 0, y: 0 }, REORDER_PX - 1, 0)).toBe(false);
    expect(mayReorder("x", ["y"], { x: 0, y: 0 }, REORDER_PX, 0)).toBe(true);
    expect(mayReorder("y", ["y"], { x: 0, y: 0 }, REORDER_PX, 0)).toBe(false);
    expect(mayReorder("y", ["y"], { x: 0, y: 0 }, 0, REVERT_PX)).toBe(true);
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

  it("keeps the lifted card inside the board while the pointer runs past its edge", () => {
    const onDrop = vi.fn();
    const view = render(<Board onDrop={onDrop} />);
    const main = view.container.querySelector<HTMLElement>(".main")!;
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect);
    const a = view.container.querySelector<HTMLElement>("[data-path='/a']")!;
    vi.spyOn(a, "getBoundingClientRect").mockReturnValue({ left: 50, top: 50, right: 150, bottom: 150, width: 100, height: 100 } as DOMRect);
    fireEvent.pointerDown(view.getByText("/a"), { button: 0, clientX: 60, clientY: 60 });
    const ghost = () => (document.querySelector(".tile-ghost") as HTMLElement).style.transform;
    move(110, 90);
    tick(1);
    expect(ghost()).toMatch(/^translate3d\(50px, 30px, 0(px)?\)/);
    move(2000, 2000);
    tick(1);
    // 8px inside the board, counting the 1px each side the 2% lift adds.
    expect(ghost()).toMatch(/^translate3d\(241px, 141px, 0(px)?\)/);
    move(-500, -500);
    tick(1);
    expect(ghost()).toMatch(/^translate3d\(-41px, -41px, 0(px)?\)/);
    up();
  });

  it("follows the board when it shrinks mid-drag", () => {
    const view = render(<Board onDrop={vi.fn()} />);
    const main = view.container.querySelector<HTMLElement>(".main")!;
    const rect = vi.spyOn(main, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect);
    const a = view.container.querySelector<HTMLElement>("[data-path='/a']")!;
    vi.spyOn(a, "getBoundingClientRect").mockReturnValue({ left: 50, top: 50, right: 150, bottom: 150, width: 100, height: 100 } as DOMRect);
    fireEvent.pointerDown(view.getByText("/a"), { button: 0, clientX: 60, clientY: 60 });
    const ghost = () => (document.querySelector(".tile-ghost") as HTMLElement).style.transform;
    move(2000, 60);
    tick(1);
    expect(ghost()).toMatch(/^translate3d\(241px, 0px, 0(px)?\)/);
    rect.mockReturnValue({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 } as DOMRect);
    tick(1);
    expect(ghost()).toMatch(/^translate3d\(141px, 0px, 0(px)?\)/);
    up();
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

  it("doesn't swap tiles of different sizes back and forth under a still pointer", () => {
    // Dragging /d. Before /a, the packer puts /b where /a was; before /b, /a comes back: a 2-cycle at (50, 30).
    const layouts: Record<string, Record<string, [number, number, number]>> = {
      "/a\n/d\n/b": { "/a": [0, 0, 200], "/d": [200, 0, 100], "/b": [0, 100, 300] },
      "/d\n/a\n/b": { "/b": [0, 0, 200], "/d": [200, 0, 100], "/a": [0, 100, 300] },
    };
    let layout = layouts["/a\n/d\n/b"];
    const at = (el: HTMLElement) => layout[el.dataset.path ?? ""];
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return at(this)?.[0] ?? 0; });
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return at(this)?.[1] ?? 0; });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return at(this)?.[2] ?? 0; });
    const view = render(<Board onDrop={vi.fn()} paths={["/a", "/d", "/b"]} />);
    Object.defineProperty(view.container.querySelector(".grid")!, "clientWidth", { value: 300 });
    fireEvent.pointerDown(view.getByText("/d"), { button: 0, clientX: 250, clientY: 50 });
    move(50, 30);
    for (let i = 0; i < 20; i++) {
      tick(1);
      const o = shown.orders[shown.orders.length - 1];
      if (o) layout = layouts[o.join("\n")];
    }
    expect(shown.orders).toEqual([["/d", "/a", "/b"]]);
    up();
  });

  it("keeps the new slot when the tile is picked up again while the last drop is still landing", () => {
    const anims: { onfinish: (() => void) | null }[] = [];
    HTMLElement.prototype.animate = vi.fn(() => {
      const a = { id: "", playState: "running", onfinish: null, oncancel: null, cancel() {}, finish() {} };
      anims.push(a);
      return a as unknown as Animation;
    });
    try {
      const { a } = setup();
      move(180, 50);
      tick(3);
      up();
      expect(document.querySelectorAll(".tile-ghost")).toHaveLength(1);
      fireEvent.pointerDown(a.querySelector("button")!, { button: 0, clientX: 10, clientY: 10 });
      move(180, 50);
      expect(document.querySelectorAll(".tile-ghost")).toHaveLength(1);
      expect(a.dataset.placeholder).toBe("");
      act(() => anims.forEach((x) => x.onfinish?.()));
      expect(a.dataset.placeholder).toBe("");
      up();
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });
});
