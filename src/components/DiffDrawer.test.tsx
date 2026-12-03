// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiffDrawer } from "./DiffDrawer";
import type { FileChange } from "../lib/git";

const file = (path: string): FileChange => ({
  path, oldPath: null, status: "M", additions: 1, deletions: 1, binary: false, truncated: false, patch: `@@ -1 +1 @@\n-old ${path}\n+new ${path}\n`,
});
const req = { repoName: "sample", range: "aaa ↔ bbb", path: "src/a.ts", files: [file("src/a.ts"), file("b.md")] };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DiffDrawer", () => {
  it("takes focus on open and gives it back on close", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<DiffDrawer req={req} onClose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "닫기" }));
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("moves between files with j and k and shows the directory next to the name", () => {
    render(<DiffDrawer req={req} onClose={() => {}} />);
    expect(screen.getByText("new src/a.ts")).toBeTruthy();
    expect(screen.getByText("src")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "j" });
    expect(screen.getByText("new b.md")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "k" });
    expect(screen.getByText("new src/a.ts")).toBeTruthy();
  });

  it("keeps Tab inside the drawer", () => {
    render(<DiffDrawer req={req} onClose={() => {}} />);
    const buttons = screen.getByRole("dialog").querySelectorAll("button");
    const last = buttons[buttons.length - 1] as HTMLButtonElement;
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("plays the exit animation before closing on Esc", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<DiffDrawer req={req} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog").className).toContain("closing");
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still answers Esc, j/k and Tab after focus falls back to the page body", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<DiffDrawer req={req} onClose={onClose} />);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "j" });
    expect(screen.getByText("new b.md")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    act(() => vi.advanceTimersByTime(200));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
