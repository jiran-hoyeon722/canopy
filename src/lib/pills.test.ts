// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pillMoved, shortenRef, splitPills, toPills } from "./pills";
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
    // The name is capped at 40% of the description column (.desc is the size container), not at a fixed width.
    // The cap is the tile's --pill-max (none in a narrow tile), the same width its names are cut to fit; no size
    // container on every row, which re-resolved every row's style whenever the graph column moved.
    expect(rule(".desc")["container-type"]).toBeUndefined();
    expect(rule(".pill-text")["max-width"]).toBe("var(--pill-max, none)");
    expect(rule(".pill.pair > .pill-text")["max-width"]).toBe("var(--pill-pair-max, var(--pill-max, none))");
    // A short name holds its width; the remote's name beside it is what gives way.
    expect(rule(".pill.short .pill-label")["flex-shrink"]).toBe("0");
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
    // The icon cell and the label's height land on whole pixels, so the label's edges stay sharp.
    const cell = "round(calc(var(--row-h, 26px) * 0.74), 1px)";
    const pad = "9px * var(--fs)";
    expect(rule(".pill-icon").width).toBe(cell);
    expect(rule(".pill").height).toBe("round(calc(var(--row-h, 26px) * 0.82), 1px)");
    expect(rule(".pill")["min-width"]).toBe(`min(calc(${cell} + ${pad} + 4ch), calc(100% - 8ch - 7px * var(--fs)))`);
    // A short HEAD name (develop) is as wide as its text; only a long one keeps 7ch.
    expect(rule(".pill.head")["min-width"]).toBeUndefined();
    expect(rule(".pill.head:not(.short)")["min-width"]).toBe(`min(calc(${cell} + ${pad} + 7ch), 50%)`);
    expect(rule(".pill.head.short")["min-width"]).toBe("0");
    // The remote's name never shows in part: it does not shrink, and wraps onto a line the pill's height hides.
    expect(rule(".pill-twin").flex).toBe("none");
    expect(rule(".pill-text")["flex-wrap"]).toBe("wrap");
    expect(rule(".pill-text").overflow).toBe("hidden");
    // The remote's name reads as secondary even beside a bold HEAD name.
    expect(rule(".pill-twin")["font-weight"]).toBe("400");
  });

  it("does not override the shared pill flex elsewhere", () => {
    for (const sel of [".pill.head", ".tile.dense .pill"]) {
      const r = rule(sel);
      expect(r.flex ?? r["flex-grow"] ?? r["flex-basis"] ?? r["max-width"]).toBeUndefined();
    }
  });
});

describe("shortenRef", () => {
  const dep = "origin/dependabot/npm_and_yarn/npm-security-678b280d76";
  const upTo = (n: number) => (t: string) => t.length <= n;

  it("leaves a name that fits alone", () => {
    expect(shortenRef("develop", upTo(10))).toBe("develop");
    expect(shortenRef(dep, upTo(dep.length), true)).toBe(dep);
    // Fitting by a single letter still keeps it whole: the cut follows what fits, not a letter estimate.
    expect(shortenRef("feat/slider-commit-latest-value", upTo(31))).toBe("feat/slider-commit-latest-value");
  });

  it("drops inner folders, keeping the remote, the first folder and the last segment", () => {
    expect(shortenRef(dep, upTo(44), true)).toBe("origin/dependabot/…/npm-security-678b280d76");
    expect(shortenRef(dep, upTo(40), true)).toBe("origin/…/npm-security-678b280d76");
  });

  it("keeps the words at the start of a last segment too long to keep whole, not its hash", () => {
    expect(shortenRef(dep, upTo(20), true)).toBe("origin/…/npm-securi…");
    // A narrow tile cuts by the same rule: the remote and the last segment's start, never the folders' start.
    const s = shortenRef(dep, upTo(16), true);
    expect(s).toBe("origin/…/npm-se…");
    expect(s).not.toMatch(/dependab|678b|80d76/);
  });

  it("cuts both ends of the whole name only when not even the remote and a letter fit", () => {
    expect(shortenRef(dep, upTo(9), true)).toBe("orig…0d76");
  });

  it("keeps the slash before a cut last segment", () => {
    expect(shortenRef("origin/feat/provider-sso", upTo(18), true)).toBe("origin/…/provider…");
    expect(shortenRef("origin/feat/provider", upTo(16), true)).toBe("origin/…/provid…");
    expect(shortenRef("origin/feat/provider", upTo(17), true)).toBe("origin/…/provider");
  });

  it("drops a local name's first folder before cutting its last segment, but never a remote", () => {
    expect(shortenRef("feature/task-12", upTo(10))).toBe("…/task-12");
    expect(shortenRef("origin/task-12", upTo(10), true)).toBe("origin/ta…");
    // Fewer than four letters after the first folder: the folder goes instead.
    expect(shortenRef("feature/task-12", upTo(8))).toBe("…/task-…");
  });

  it("marks no dropped folder in a name with only one", () => {
    expect(shortenRef("feat/responsive-2c-files-notify", upTo(25))).toBe("feat/responsive-2c-files…");
  });

  it("cuts a name without folders in the middle", () => {
    const s = shortenRef("a-very-long-branch-name-without-folders", upTo(15));
    expect(s).toHaveLength(15);
    expect(s).toBe("a-very-…folders");
  });

  it("measures with the given fit, so wide letters cut sooner than narrow ones", () => {
    const px = (t: string) => [...t].reduce((w, ch) => w + (ch === "m" || ch === "w" ? 11 : 6), 0);
    const room = (n: number) => (t: string) => px(t) <= n;
    expect(shortenRef("origin/main", room(71))).toBe("origin/main");
    expect(shortenRef("origin/jiran-dotdotot/kit-raw", room(px("origin/jiran-dotdotot/kit-raw")))).toBe("origin/jiran-dotdotot/kit-raw");
    expect(shortenRef("origin/jiran-dotdotot/kit-raw", room(110))).toBe("origin/…/kit-raw");
  });
});
