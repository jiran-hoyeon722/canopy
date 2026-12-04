// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_FALLBACK_MS, useOverlayFocus, usePresence } from "./usePresence";

function Panel({ value, closing, exitProps }: { value: string; closing: boolean; exitProps: ReturnType<typeof usePresence>["exitProps"] }) {
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useOverlayFocus(closing, ref, () => input.current?.focus());
  return (
    <div ref={ref} className={`panel${closing ? " closing" : ""}`} {...exitProps}>
      <span className="child">{value}</span>
      <input ref={input} aria-label="field" />
    </div>
  );
}

function Host({ open }: { open: string | null }) {
  const p = usePresence(open);
  return p.value ? <Panel value={p.value} closing={p.closing} exitProps={p.exitProps} /> : null;
}

const reduce = (on: boolean) => {
  window.matchMedia = ((q: string) => ({ matches: on && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // @ts-expect-error jsdom has no matchMedia of its own
  delete window.matchMedia;
});

describe("usePresence", () => {
  it("keeps the last value mounted as closing until its own exit transition ends", () => {
    const { container, rerender } = render(<Host open="a" />);
    rerender(<Host open={null} />);
    const panel = container.querySelector(".panel")!;
    expect(panel.className).toContain("closing");
    expect(panel.textContent).toContain("a");
    // A child's transition bubbling up does not end it.
    fireEvent.transitionEnd(container.querySelector(".child")!);
    expect(container.querySelector(".panel")).not.toBeNull();
    fireEvent.transitionEnd(panel);
    expect(container.querySelector(".panel")).toBeNull();
  });

  it("unmounts after a fallback when no end event arrives", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Host open="a" />);
    rerender(<Host open={null} />);
    act(() => vi.advanceTimersByTime(EXIT_FALLBACK_MS - 1));
    expect(container.querySelector(".panel")).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector(".panel")).toBeNull();
  });

  it("cancels the exit in place when reopened mid-exit, on the same node", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Host open="a" />);
    const node = container.querySelector(".panel");
    rerender(<Host open={null} />);
    act(() => vi.advanceTimersByTime(50));
    rerender(<Host open="b" />);
    expect(container.querySelectorAll(".panel")).toHaveLength(1);
    expect(container.querySelector(".panel")).toBe(node);
    expect(node!.className).not.toContain("closing");
    expect(node!.textContent).toContain("b");
    expect(document.activeElement).toBe(container.querySelector("input"));
    act(() => vi.advanceTimersByTime(EXIT_FALLBACK_MS * 2));
    expect(container.querySelector(".panel")).toBe(node);
  });

  it("unmounts at once under reduced motion", () => {
    reduce(true);
    const { container, rerender } = render(<Host open="a" />);
    rerender(<Host open={null} />);
    expect(container.querySelector(".panel")).toBeNull();
  });
});

describe("useOverlayFocus", () => {
  it("gives focus back to the opener when the exit starts, and leaves it alone if moved before unmount", () => {
    vi.useFakeTimers();
    const opener = document.createElement("button");
    const other = document.createElement("button");
    document.body.append(opener, other);
    opener.focus();
    const { container, rerender } = render(<Host open="a" />);
    expect(document.activeElement).toBe(container.querySelector("input"));
    rerender(<Host open={null} />);
    expect(document.activeElement).toBe(opener);
    other.focus();
    act(() => vi.advanceTimersByTime(EXIT_FALLBACK_MS));
    expect(container.querySelector(".panel")).toBeNull();
    expect(document.activeElement).toBe(other);
    opener.remove();
    other.remove();
  });
});
