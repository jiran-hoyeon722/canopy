// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette";
import type { PaletteCommand } from "../lib/palette";

afterEach(cleanup);

const make = () => {
  const sync = vi.fn();
  const fetch = vi.fn();
  const commands: PaletteCommand[] = [
    { id: "sync", group: "동작", label: "동기화", hint: "⌘R", run: sync },
    { id: "fetch", group: "동작", label: "모든 레포 fetch", keywords: ["원격"], run: fetch },
    { id: "repo", group: "레포로 이동", label: "web-app", run: vi.fn() },
  ];
  return { commands, sync, fetch };
};

describe("CommandPalette", () => {
  it("keeps Tab inside the modal dialog", () => {
    const { commands } = make();
    render(<CommandPalette commands={commands} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox");
    const ev = fireEvent.keyDown(input, { key: "Tab" });
    expect(ev).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("filters as you type and runs the highlighted command on Enter after closing", async () => {
    const { commands, fetch } = make();
    const onClose = vi.fn();
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    render(<CommandPalette commands={commands} onClose={onClose} />);
    const input = screen.getByRole("combobox");
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText("⌘R")).toBeTruthy();

    fireEvent.change(input, { target: { value: "원격" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["모든 레포 fetch"]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalled();
    raf.mockRestore();
  });

  it("moves the highlight with arrows, wraps, and closes on Esc", () => {
    const { commands } = make();
    const onClose = vi.fn();
    render(<CommandPalette commands={commands} onClose={onClose} />);
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: /web-app/ }).getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { name: /web-app/ }).id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /동기화/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("says so when nothing matches", () => {
    render(<CommandPalette commands={make().commands} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzzz" } });
    expect(screen.getByText("일치하는 명령이 없습니다.")).toBeTruthy();
  });

  it("reopened mid-exit, starts over with an empty query and the first command highlighted", () => {
    const { commands } = make();
    const reopen = () => {
      rerender(<CommandPalette commands={commands} onClose={vi.fn()} closing />);
      rerender(<CommandPalette commands={commands} onClose={vi.fn()} />);
    };
    const { rerender } = render(<CommandPalette commands={commands} onClose={vi.fn()} />);
    const input = screen.getByRole("combobox") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "ArrowDown" });
    reopen();
    expect(screen.getByRole("option", { name: /동기화/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.change(input, { target: { value: "web" } });
    reopen();
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
  });
});
