// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTileResize, type ResizeAxis } from "./useTileResize";
import { MIN_BODY } from "../lib/layout";

function Board({ onCommit, packSpan }: { onCommit: (path: string, patch: object) => void; packSpan?: number }) {
  const start = useTileResize(onCommit);
  return (
    <div className="grid">
      <article data-path="/a" data-span-min="7" data-span-max="24" style={{ ["--col-span" as string]: 12, ["--pack-span" as string]: packSpan, ["--body-h" as string]: "320px", ["--row-span" as string]: 2 }}>
        {(["x", "y", "xy"] as ResizeAxis[]).map((axis) => (
          <div key={axis} data-testid={axis} onPointerDown={(e) => start("/a", axis, e, { cols: 2, span: 12, bodyH: 320 })} />
        ))}
      </article>
    </div>
  );
}

const move = (x: number, y: number, buttons = 1) => act(() => { window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: x, clientY: y, buttons })); });
const up = () => act(() => { window.dispatchEvent(new Event("pointerup")); });

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useTileResize", () => {
  const setup = (axis: ResizeAxis, packSpan?: number) => {
    const onCommit = vi.fn();
    const view = render(<Board onCommit={onCommit} packSpan={packSpan} />);
    const tile = view.container.querySelector<HTMLElement>("[data-path]")!;
    const grid = tile.parentElement!;
    // 2 columns = 24 tracks, 16px gaps: a track plus its gap is (968 + 16) / 24 = 41px; a 12-track tile is 476px.
    Object.defineProperty(grid, "clientWidth", { value: 968 });
    grid.style.columnGap = "16px";
    const width = 41 * (packSpan ?? 12) - 16;
    vi.spyOn(tile, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width, height: 400 } as DOMRect);
    fireEvent.pointerDown(view.getByTestId(axis), { button: 0, clientX: width, clientY: 400 });
    return { onCommit, tile };
  };

  it("previews the width through the CSS variable and commits it once on release", () => {
    const { onCommit, tile } = setup("x");
    move(476 + 41 * 3, 900);
    expect(tile.style.getPropertyValue("--col-span")).toBe("15");
    expect(tile.style.getPropertyValue("--body-h")).toBe("320px");
    expect(onCommit).not.toHaveBeenCalled();
    up();
    expect(onCommit).toHaveBeenCalledWith("/a", { w: 15 });
  });

  it("resizes the height in px, clamped, and marks the tile as resizing until release", () => {
    const { onCommit, tile } = setup("y");
    move(0, 0);
    expect(tile.style.getPropertyValue("--body-h")).toBe(`${MIN_BODY}px`);
    expect(tile.dataset.resizing).toBe("y");
    up();
    expect(tile.dataset.resizing).toBeUndefined();
    expect(onCommit).toHaveBeenCalledWith("/a", { h: MIN_BODY });
  });

  it("leaves the row span to the grid packer", () => {
    const { tile } = setup("y");
    move(476, 400 + 26 * 12);
    expect(tile.style.getPropertyValue("--body-h")).toBe(`${320 + 26 * 12}px`);
    expect(tile.style.getPropertyValue("--row-span")).toBe("2");
  });

  it("keeps its drag state when React rewrites the className mid-drag", () => {
    const { tile } = setup("xy");
    tile.className = "tile changed";
    move(476, 500);
    expect(tile.dataset.resizing).toBe("xy");
  });

  it("drags both edges from the corner", () => {
    const { onCommit } = setup("xy");
    move(476 - 41 * 2, 450);
    up();
    expect(onCommit).toHaveBeenCalledWith("/a", { w: 10, h: 370 });
  });

  it("restores the size on Escape and commits nothing", () => {
    const { onCommit, tile } = setup("y");
    move(476, 600);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(tile.style.getPropertyValue("--body-h")).toBe("320px");
    expect(tile.style.getPropertyValue("--row-span")).toBe("2");
    expect(tile.dataset.resizing).toBeUndefined();
    up();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("treats a click without movement as no change", () => {
    const { onCommit } = setup("xy");
    up();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("draws an outline that follows the pointer px by px and goes away after release", async () => {
    const { tile } = setup("xy");
    move(476 + 50, 400 + 10);
    const frame = document.querySelector<HTMLElement>(".resize-frame")!;
    // The tile snaps to whole tracks (and whole commit rows mid-drag); the outline doesn't.
    expect(frame.style.width).toBe("526px");
    expect(frame.style.height).toBe("410px");
    expect(tile.style.getPropertyValue("--col-span")).toBe("13");
    expect(tile.style.getPropertyValue("--body-h")).toBe("320px");
    up();
    expect(tile.style.getPropertyValue("--body-h")).toBe("330px");
    await Promise.resolve();
    expect(document.querySelector(".resize-frame")).toBeNull();
  });

  it("skips widths that would leave a strip no tile fits in, and hatches them while dragging", () => {
    const { onCommit, tile } = setup("x");
    // 18 tracks would leave 6, narrower than the 7-track floor: the tile shows 17 until the pointer is nearer 24.
    move(41 * 18 - 16, 400);
    expect(tile.style.getPropertyValue("--col-span")).toBe("17");
    const dead = document.querySelector<HTMLElement>(".resize-dead")!;
    // From the 17-track edge to the grid's right edge.
    expect(dead.style.left).toBe(`${41 * 17 - 16}px`);
    expect(dead.style.width).toBe(`${41 * 7}px`);
    move(41 * 22 - 16, 400);
    expect(tile.style.getPropertyValue("--col-span")).toBe("24");
    up();
    expect(onCommit).toHaveBeenCalledWith("/a", { w: 24 });
    expect(document.querySelector(".resize-dead")).toBeNull();
  });

  it("holds the dragged tile at the width it is given and lets the packer flex it again after", () => {
    const { tile } = setup("x");
    move(476 + 41 * 3, 400);
    expect([tile.dataset.spanMin, tile.dataset.spanMax]).toEqual(["15", "15"]);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect([tile.dataset.spanMin, tile.dataset.spanMax]).toEqual(["7", "24"]);
  });

  it("leaves a tile the packer narrowed as it is on a press, and starts the drag from the width shown", () => {
    const { onCommit, tile } = setup("x", 6);
    // Nothing the packer reads changes until the width does, so the board doesn't repack under the press.
    expect([tile.dataset.spanMin, tile.dataset.spanMax]).toEqual(["7", "24"]);
    expect(tile.style.getPropertyValue("--col-span")).toBe("12");
    up();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits a narrowed tile dragged out to its own col-span", () => {
    const { onCommit, tile } = setup("x", 6);
    move(41 * 6 - 16 + 41, 400);
    expect(tile.style.getPropertyValue("--col-span")).toBe("7");
    move(41 * 12 - 16, 400);
    expect([tile.dataset.spanMin, tile.dataset.spanMax]).toEqual(["12", "12"]);
    up();
    expect(onCommit).toHaveBeenCalledWith("/a", { w: 12 });
  });

  it("draws no hatching for a height drag", () => {
    setup("y");
    move(476, 600);
    expect(document.querySelector(".resize-dead")).toBeNull();
  });
});
