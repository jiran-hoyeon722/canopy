// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTileDrag } from "./useTileDrag";

function Board({ onDrop }: { onDrop: (path: string, target: string, side: string) => void }) {
  const { drag, start } = useTileDrag(onDrop);
  return (
    <div className="grid">
      {["/a", "/b"].map((p) => (
        <article key={p} data-path={p} data-over={drag?.over === p ? drag.side : undefined}>
          <button onPointerDown={(e) => start(p, e)}>{p}</button>
        </article>
      ))}
    </div>
  );
}

const move = (x: number, y: number) => act(() => { window.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: x, clientY: y })); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useTileDrag", () => {
  const setup = () => {
    const onDrop = vi.fn();
    const view = render(<Board onDrop={onDrop} />);
    const b = view.container.querySelector<HTMLElement>("[data-path='/b']")!;
    vi.spyOn(b, "getBoundingClientRect").mockReturnValue({ left: 100, top: 0, width: 100, height: 100 } as DOMRect);
    document.elementFromPoint = () => b;
    fireEvent.pointerDown(view.getByText("/a"), { button: 0, clientX: 10, clientY: 10 });
    return { onDrop, b };
  };

  it("drops onto the tile under the pointer, on the side the pointer is on", () => {
    const { onDrop, b } = setup();
    move(180, 50);
    expect(b.dataset.over).toBe("after");
    expect(document.body.classList.contains("tile-dragging")).toBe(true);
    act(() => { window.dispatchEvent(new Event("pointerup")); });
    expect(onDrop).toHaveBeenCalledWith("/a", "/b", "after");
    expect(document.body.classList.contains("tile-dragging")).toBe(false);
    expect(b.dataset.over).toBeUndefined();
  });

  it("treats a press without movement as a click and Esc as cancel", () => {
    const { onDrop } = setup();
    move(11, 11);
    act(() => { window.dispatchEvent(new Event("pointerup")); });
    expect(onDrop).not.toHaveBeenCalled();

    fireEvent.pointerDown(document.querySelector("[data-path='/a'] button")!, { button: 0, clientX: 10, clientY: 10 });
    move(120, 50);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    act(() => { window.dispatchEvent(new Event("pointerup")); });
    expect(onDrop).not.toHaveBeenCalled();
  });
});
