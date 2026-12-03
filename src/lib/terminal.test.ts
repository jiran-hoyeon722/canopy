// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { addTab, clampHeight, EMPTY_TERMS, folderTitle, inTerminal, isTerminalToggle, normalizeHeight, removeTab, TERM_DEFAULT_H, TERM_MIN_H, togglePanel } from "./terminal";

describe("terminal tabs", () => {
  it("adds a tab, activates it and shows the panel", () => {
    const s = addTab(EMPTY_TERMS, "/w/web", "웹");
    expect(s.tabs).toEqual([{ key: 1, cwd: "/w/web", title: "웹" }]);
    expect(s.active).toBe(1);
    expect(s.shown).toBe(true);
    expect(s.lastCwd).toBe("/w/web");
    const home = addTab(s, null);
    expect(home.tabs[1]).toEqual({ key: 2, cwd: null, title: "~" });
    expect(home.lastCwd).toBe("/w/web");
  });

  it("closing the active tab activates a neighbour; closing the last hides the panel", () => {
    let s = addTab(addTab(addTab(EMPTY_TERMS, "/a"), "/b"), "/c");
    s = { ...s, active: 2 };
    s = removeTab(s, 2);
    expect(s.tabs.map((t) => t.key)).toEqual([1, 3]);
    expect(s.active).toBe(3);
    s = removeTab(s, 3);
    expect(s.active).toBe(1);
    s = removeTab(s, 1);
    expect(s.tabs).toEqual([]);
    expect(s.active).toBeNull();
    expect(s.shown).toBe(false);
    expect(removeTab(s, 99)).toBe(s);
  });

  it("closing an inactive tab keeps the active one", () => {
    const s = removeTab(addTab(addTab(EMPTY_TERMS, "/a"), "/b"), 1);
    expect(s.active).toBe(2);
  });

  it("toggling hides and shows without dropping tabs, and starts one when there is none", () => {
    const first = togglePanel({ ...EMPTY_TERMS, lastCwd: "/w/api" });
    expect(first.tabs).toHaveLength(1);
    expect(first.tabs[0].cwd).toBe("/w/api");
    const hidden = togglePanel(first);
    expect(hidden.shown).toBe(false);
    expect(hidden.tabs).toBe(first.tabs);
    expect(togglePanel(hidden).shown).toBe(true);
  });

  it("names a tab after its folder", () => {
    expect(folderTitle("/Users/me/code/canopy/")).toBe("canopy");
    expect(folderTitle(null)).toBe("~");
    expect(folderTitle("/")).toBe("/");
  });

  it("keeps the panel height sane", () => {
    expect(clampHeight(10, 900)).toBe(TERM_MIN_H);
    expect(clampHeight(2000, 900)).toBe(740);
    expect(normalizeHeight("x")).toBe(TERM_DEFAULT_H);
    expect(normalizeHeight(300)).toBe(300);
  });

  it("recognises Ctrl+` and targets inside a terminal", () => {
    expect(isTerminalToggle(new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true }))).toBe(true);
    expect(isTerminalToggle(new KeyboardEvent("keydown", { key: "`", code: "Backquote", metaKey: true }))).toBe(false);
    expect(isTerminalToggle(new KeyboardEvent("keydown", { key: "`", code: "Backquote" }))).toBe(false);
  });
});

describe("inTerminal", () => {
  it("is true only under a terminal host", () => {
    const host = document.createElement("div");
    host.setAttribute("data-terminal", "");
    const input = document.createElement("textarea");
    host.appendChild(input);
    expect(inTerminal(input)).toBe(true);
    expect(inTerminal(host)).toBe(true);
    expect(inTerminal(document.body)).toBe(false);
    expect(inTerminal(null)).toBe(false);
  });
});
