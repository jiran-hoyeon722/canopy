// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pillMoved, splitPills, toPills } from "./pills";
import type { GitRef } from "./git";

const r = (name: string, kind: GitRef["kind"] = "local", isHead = false): GitRef => ({ name, kind, isHead });

describe("toPills", () => {
  it("folds a remote branch at the same commit into its local pill", () => {
    const pills = toPills([r("main", "local", true), r("origin/main", "remote")], true);
    expect(pills).toEqual([{ key: "main", label: "main", remote: "origin/main", kind: "branch", isHead: true }]);
  });

  it("keeps remote-only branches unless remotes are hidden", () => {
    expect(toPills([r("origin/dev", "remote")], true).map((p) => p.label)).toEqual(["origin/dev"]);
    expect(toPills([r("origin/dev", "remote")], false)).toEqual([]);
  });

  it("puts the HEAD branch first, then branches, remotes and tags", () => {
    const pills = toPills([r("v1", "tag"), r("origin/x", "remote"), r("feat"), r("main", "local", true)], true);
    expect(pills.map((p) => p.label)).toEqual(["main", "feat", "origin/x", "v1"]);
  });

  it("marks a detached HEAD with its own pill ahead of the branches", () => {
    const pills = toPills([r("main"), r("origin/main", "remote")], true, true);
    expect(pills.map((p) => [p.label, p.isHead])).toEqual([["HEAD", true], ["main", false]]);
    expect(toPills([], true, true).map((p) => p.label)).toEqual(["HEAD"]);
  });
});

describe("splitPills", () => {
  const many = toPills([r("a"), r("b"), r("c"), r("d")], true);

  it("shows two pills and folds the rest", () => {
    const { shown, hidden } = splitPills(many);
    expect(shown.map((p) => p.label)).toEqual(["a", "b"]);
    expect(hidden.map((p) => p.label)).toEqual(["c", "d"]);
  });

  it("never shows more than two, even when only one would be folded", () => {
    const { shown, hidden } = splitPills(many.slice(0, 3));
    expect(shown.map((p) => p.label)).toEqual(["a", "b"]);
    expect(hidden.map((p) => p.label)).toEqual(["c"]);
    expect(splitPills(many.slice(0, 2)).hidden).toEqual([]);
  });
});

describe("pillMoved", () => {
  it("flashes a folded pill when either the local or the remote ref moved", () => {
    const [p] = toPills([r("main"), r("origin/main", "remote")], true);
    expect(pillMoved(p, new Set(["origin/main"]))).toBe(true);
    expect(pillMoved(p, new Set(["main"]))).toBe(true);
    expect(pillMoved(p, new Set(["dev"]))).toBe(false);
  });
});

describe("pill sizing in a crowded row", () => {
  const css: string = readFileSync("src/styles.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (sel: string): Record<string, string> => {
    const decls: Record<string, string> = {};
    for (const [, sels, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!sels.split(",").some((s) => s.trim() === sel)) continue;
      for (const d of body.split(";")) {
        const i = d.indexOf(":");
        if (i > 0) decls[d.slice(0, i).trim()] = d.slice(i + 1).trim().replace(/\s+/g, " ");
      }
    }
    return decls;
  };
  const flex = (v: string | undefined) => {
    const [grow, shrink, basis] = (v ?? "").split(" ");
    return { grow: Number(grow), shrink: Number(shrink), basis: basis?.replace(/^0(px|%)?$/, "0") };
  };

  // Shrinking by flex-shrink weighs each pill by its full width, so a 446px name capped at 200px
  // squeezed the short pill beside it down to a single letter.
  it("shares the width evenly and caps each pill at its own text", () => {
    const pill = rule(".pill");
    const f = flex(pill.flex);
    expect(f.grow).toBeGreaterThan(0);
    expect(f.basis).toBe("0");
    expect(pill["max-width"]).toBe("max-content");
    // No fixed cap on the name: a maximised tile shows it whole, a narrow one cuts it by flex shrinking.
    expect(rule(".pill-label")["max-width"]).toBeUndefined();
    expect(rule(".pill-label")["text-overflow"]).toBe("ellipsis");
  });

  it("keeps short pills whole and lets popover pills size to their text", () => {
    expect(rule(".pill.short").flex).toBe("none");
    expect(rule(".pill-pop .pill").flex).toBe("none");
  });

  it("sizes the label and its icon cell from the row height, so density and font size carry them", () => {
    expect(rule(".pill").height).toMatch(/var\(--row-h/);
    expect(rule(".pill-icon").width).toMatch(/var\(--row-h/);
    expect(rule(".tile.dense .pill")).toEqual({});
  });

  it("keeps a few letters of the name, past the icon cell and its padding, in a narrow tile", () => {
    const cell = "var(--row-h, 26px) * 0.74";
    const pad = "9px * var(--fs)";
    expect(rule(".pill-icon").width).toBe(`calc(${cell})`);
    expect(rule(".pill")["min-width"]).toBe(`min(calc(${cell} + ${pad} + 4ch), calc(100% - 8ch - 7px * var(--fs)))`);
    expect(rule(".pill.head")["min-width"]).toBe(`min(calc(${cell} + ${pad} + 7ch), 50%)`);
    const twin = flex(rule(".pill-twin").flex);
    expect(twin.shrink).toBeGreaterThan(1);
    expect(rule(".pill-twin")["min-width"]).toBe("0");
  });

  it("does not override the shared pill flex elsewhere", () => {
    for (const sel of [".pill.head", ".tile.dense .pill"]) {
      const r = rule(sel);
      expect(r.flex ?? r["flex-grow"] ?? r["flex-basis"] ?? r["max-width"]).toBeUndefined();
    }
  });
});
