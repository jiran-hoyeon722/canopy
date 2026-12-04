// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css: string = readFileSync("src/styles.css", "utf8");
const rule = (sel: string) => css.match(new RegExp(`^\\${sel} \\{([^}]*)\\}`, "m"))?.[1] ?? "";

describe("overlay sizing under the CSS-zoom fallback", () => {
  it.each([".palette", ".help"])("%s divides every viewport unit by --zoom", (sel) => {
    const body = rule(sel);
    expect(body).not.toBe("");
    const units = body.match(/[\d.]+v[wh]\b[^;]*/g) ?? [];
    expect(units.length).toBeGreaterThan(0);
    for (const u of units) expect(u).toMatch(/\/ var\(--zoom, 1\)/);
  });
});

describe("overlay enter/exit motion", () => {
  it.each([".scrim", ".drawer", ".palette", ".help", ".toast", ".settings-page"])("%s enters from @starting-style and leaves with --ease-in on opacity/transform", (sel) => {
    expect(css).toMatch(new RegExp(`@starting-style \\{ \\${sel} \\{`));
    const leave = css.match(new RegExp(`^\\${sel}\\.closing \\{([^}]*)\\}`, "m"))?.[1] ?? "";
    expect(leave).toContain("var(--ease-in)");
    const props = [...leave.matchAll(/([a-z-]+):/g)].map((m) => m[1]).filter((p) => !p.startsWith("transition"));
    for (const p of props) expect(["opacity", "transform", "pointer-events"]).toContain(p);
  });

  it.each([".scrim", ".drawer", ".palette", ".help", ".toast", ".settings-page"])("%s has a keyframe enter where @starting-style is unsupported", (sel) => {
    expect(css).toMatch(new RegExp(`\\.no-starting-style \\${sel} \\{ animation: ov-[a-z]+ var\\(--dur-[a-z]+\\) var\\(--ease-out\\); \\}`));
  });

  it("uses motion tokens rather than literal millisecond durations", () => {
    const literal = css.replace(/^\s*--dur-[a-z]+: \d+ms;$/gm, "").match(/\d+ms\b/g) ?? [];
    expect(literal).toEqual([]);
  });
});

describe("board scrolling", () => {
  // Without it Chromium layerizes every row against every scrolling tile body each frame, and scrolling the board drops frames.
  it("keeps each tile's painting grouped with a view-transition-name", () => {
    expect(rule(".tile")).toMatch(/view-transition-name: match-element;/);
  });
});

describe("skeleton shimmer", () => {
  const reducedAt = css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("Last so it wins"));
  const reducedBlock = css.slice(reducedAt, css.indexOf("\n}", reducedAt));

  it("animates only under .shimmer, by transform, and the bar itself stays still", () => {
    const animated = css.match(/^\.shimmer \.sk-bar::after \{([^}]*)\}/m)?.[1] ?? "";
    expect(animated).toContain("animation: shimmer");
    expect(css).toMatch(/@keyframes shimmer \{ to \{ transform: translateX\(100%\); \} \}/);
    expect(rule(".sk-bar")).not.toContain("animation");
  });

  it("is stopped under reduced motion by a selector as specific as the animated one, placed after it", () => {
    expect(reducedAt).toBeGreaterThan(css.indexOf(".shimmer .sk-bar::after {"));
    const stopRule = reducedBlock.match(/^\s*([^{]+)\{ animation: none; \}/m)?.[1] ?? "";
    expect(stopRule.split(/,\s*/).map((x) => x.trim())).toContain(".shimmer .sk-bar::after");
  });
});
