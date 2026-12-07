// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiffDrawer } from "./DiffDrawer";
import type { FileChange } from "../lib/git";
import { EXIT_FALLBACK_MS, usePresence } from "../hooks/usePresence";

const file = (path: string): FileChange => ({
  path, oldPath: null, status: "M", additions: 1, deletions: 1, binary: false, truncated: false, missing: false, patch: `@@ -1 +1 @@\n-old ${path}\n+new ${path}\n`,
});
const req = { repoName: "sample", range: "aaa ↔ bbb", path: "src/a.ts", files: [file("src/a.ts"), file("b.md")] };

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe("DiffDrawer", () => {
  it("lays a long file out in blocks the browser can skip off screen", () => {
    const patch = `@@ -0,0 +1,450 @@\n${Array.from({ length: 450 }, (_, i) => `+line ${i}`).join("\n")}\n`;
    const { container } = render(<DiffDrawer req={{ ...req, files: [{ ...req.files[0], patch }] }} onClose={() => {}} />);
    const blocks = [...container.querySelectorAll<HTMLElement>(".diff-block")];
    expect(blocks.map((b) => b.querySelectorAll(".ln").length)).toEqual([200, 200, 51]);
    expect(blocks[2].style.getPropertyValue("--blk-n")).toBe("51");
    expect(blocks[2].style.getPropertyValue("--blk-cols")).toBe("8");
  });

  it("says why a file the diff left unread has no lines", () => {
    render(<DiffDrawer req={{ ...req, files: [{ ...req.files[0], omitted: true, patch: "" }] }} onClose={() => {}} />);
    expect(screen.getByText("변경된 파일이 많아 이 파일의 내용은 읽지 않았습니다.")).toBeTruthy();
    expect(screen.queryByText("표시할 변경 줄이 없습니다.")).toBeNull();
  });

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

  it("says a partial clone's unfetched file has no local content instead of showing no lines", () => {
    const gone: FileChange = { ...file("big.bin"), additions: null, deletions: null, missing: true, patch: "" };
    render(<DiffDrawer req={{ ...req, path: "big.bin", files: [gone] }} onClose={() => {}} />);
    expect(screen.getByText("partial clone이라 이 파일 내용이 로컬에 없습니다.")).toBeTruthy();
    expect(screen.queryByText("표시할 변경 줄이 없습니다.")).toBeNull();
    expect(screen.queryByText("+")).toBeNull();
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

  it("plays the exit before unmounting on Esc, giving focus back as it starts", () => {
    vi.useFakeTimers();
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const Host = () => {
      const [open, setOpen] = useState(true);
      const p = usePresence(open && req);
      return p.value ? <DiffDrawer req={p.value} onClose={() => setOpen(false)} closing={p.closing} exitProps={p.exitProps} /> : null;
    };
    const { container } = render(<Host />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    const drawer = container.querySelector(".drawer")!;
    expect(drawer.className).toContain("closing");
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(opener);
    // A second Esc mid-exit belongs to the board, not the leaving drawer.
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
    act(() => vi.advanceTimersByTime(EXIT_FALLBACK_MS));
    expect(container.querySelector(".drawer")).toBeNull();
    expect(document.activeElement).toBe(opener);
    opener.remove();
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
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("toggles fullscreen and wrap from header buttons and remembers them", () => {
    render(<DiffDrawer req={req} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    const full = screen.getByRole("button", { name: "전체 화면" });
    const wrap = screen.getByRole("button", { name: "줄바꿈" });
    expect(full.getAttribute("aria-pressed")).toBe("false");
    expect(wrap.getAttribute("aria-pressed")).toBe("false");
    expect(dialog.className).not.toContain("full");
    expect(dialog.querySelector(".diff")!.className).not.toContain("wrap");

    fireEvent.click(full);
    fireEvent.click(wrap);
    expect(full.getAttribute("aria-pressed")).toBe("true");
    expect(wrap.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.className).toContain("full");
    expect(dialog.querySelector(".diff")!.className).toContain("wrap");
    expect((dialog.querySelector(".ln.add .code") as HTMLElement).style.getPropertyValue("--hang")).toBe("2ch");

    cleanup();
    render(<DiffDrawer req={req} onClose={() => {}} />);
    expect(screen.getByRole("dialog").className).toContain("full");
    expect(screen.getByRole("button", { name: "줄바꿈" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "전체 화면" }));
    expect(screen.getByRole("dialog").className).not.toContain("full");
    expect(localStorage.getItem("rgb.diffFullscreen")).toBe("false");
  });
});
