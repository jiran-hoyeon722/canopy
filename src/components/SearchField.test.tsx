// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchField } from "./SearchField";

const transitionSpy = vi.hoisted(() => vi.fn());
vi.mock("react", async (orig) => {
  const react = await orig<typeof import("react")>();
  return { ...react, startTransition: (fn: () => void) => (transitionSpy.getMockImplementation() ? transitionSpy(fn) : react.startTransition(fn)) };
});

afterEach(() => {
  cleanup();
  transitionSpy.mockReset();
});

const box = () => screen.getByRole("searchbox") as HTMLInputElement;
// Past the next frame's paint, when a keystroke goes up.
const painted = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));

describe("SearchField", () => {
  it("shows a keystroke at once and hands it to the board after it painted, in a transition", async () => {
    let inTransition = false;
    const seen: boolean[] = [];
    transitionSpy.mockImplementation((fn: () => void) => {
      inTransition = true;
      try {
        fn();
      } finally {
        inTransition = false;
      }
    });
    render(<SearchField value="" onValue={() => seen.push(inTransition)} onEnter={() => {}} />);
    fireEvent.change(box(), { target: { value: "a" } });
    expect(box().value).toBe("a");
    expect(seen).toEqual([]);
    await painted();
    expect(seen).toEqual([true]);
  });

  it("sends keys typed within a frame up as one", async () => {
    const onValue = vi.fn();
    render(<SearchField value="" onValue={onValue} onEnter={() => {}} />);
    fireEvent.change(box(), { target: { value: "a" } });
    fireEvent.change(box(), { target: { value: "ab" } });
    await painted();
    expect(onValue.mock.calls).toEqual([["ab"]]);
  });

  it("keeps typing over a value of its own coming back late, and takes one set from outside", async () => {
    const onValue = vi.fn();
    const view = render(<SearchField value="" onValue={onValue} onEnter={() => {}} />);
    fireEvent.change(box(), { target: { value: "a" } });
    await painted();
    fireEvent.change(box(), { target: { value: "ab" } });
    await painted();
    expect(onValue.mock.calls.map((c) => c[0])).toEqual(["a", "ab"]);
    // The board catches up with "a" while "ab" is still on its way.
    view.rerender(<SearchField value="a" onValue={onValue} onEnter={() => {}} />);
    expect(box().value).toBe("ab");
    view.rerender(<SearchField value="ab" onValue={onValue} onEnter={() => {}} />);
    expect(box().value).toBe("ab");
    // A clear from elsewhere (the result bar's button).
    view.rerender(<SearchField value="" onValue={onValue} onEnter={() => {}} />);
    expect(box().value).toBe("");
  });

  it("clears on Escape and steps through matches on Enter", async () => {
    const onValue = vi.fn();
    const onEnter = vi.fn();
    const onStart = vi.fn();
    render(<SearchField value="x" onValue={onValue} onEnter={onEnter} onStart={onStart} />);
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(onEnter).toHaveBeenCalledWith(true);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(box().value).toBe("");
    await painted();
    expect(onValue).toHaveBeenLastCalledWith("");
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: "y" } });
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
