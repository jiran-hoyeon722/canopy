import { describe, expect, it } from "vitest";
import { LANE_COLORS, laneColor } from "./graph";
import {
  colorDistance, contrastRatio, CUSTOM, DEFAULT_THEME, LANE_PRESETS, laneVars, lowContrast, MIN_CONTRAST, MIN_DISTANCE,
  normalizeLaneTheme, pickPreset, resetCustom, setCustomColor, themeColors, TILE_BG,
} from "./theme";

describe("lane presets", () => {
  it("keeps the pastel palette as the default", () => {
    expect(DEFAULT_THEME.preset).toBe("pastel");
    expect(themeColors(DEFAULT_THEME)).toEqual(LANE_COLORS);
  });

  it.each(LANE_PRESETS.map((p) => [p.id, p] as const))("%s has one valid color per lane", (_, p) => {
    expect(p.colors).toHaveLength(LANE_COLORS.length);
    for (const c of p.colors) expect(c).toMatch(/^#[0-9A-F]{6}$/);
  });

  // The default copies Git Graph's own palette as-is, so only the alternatives promise 4.5:1.
  it.each(LANE_PRESETS.filter((p) => p.id !== DEFAULT_THEME.preset).map((p) => [p.id, p] as const))("%s reads at 4.5:1 or better on the tile background", (_, p) => {
    for (const c of p.colors) expect(contrastRatio(c, TILE_BG)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(lowContrast(p.colors)).toBe(0);
  });

  it("high-contrast preset reaches 7:1", () => {
    const hc = LANE_PRESETS.find((p) => p.id === "contrast")!;
    for (const c of hc.colors) expect(contrastRatio(c, TILE_BG)).toBeGreaterThanOrEqual(7);
  });

  it.each(LANE_PRESETS.map((p) => [p.id, p] as const))("%s keeps every pair of lanes apart", (_, p) => {
    for (let i = 0; i < p.colors.length; i++)
      for (let j = i + 1; j < p.colors.length; j++) expect(colorDistance(p.colors[i], p.colors[j])).toBeGreaterThanOrEqual(MIN_DISTANCE);
  });

  it.each(["protan", "deutan"] as const)("color-blind preset keeps every pair apart for %s", (cvd) => {
    const { colors } = LANE_PRESETS.find((p) => p.id === "okabe")!;
    for (let i = 0; i < colors.length; i++)
      for (let j = i + 1; j < colors.length; j++) expect(colorDistance(colors[i], colors[j], cvd)).toBeGreaterThanOrEqual(MIN_DISTANCE);
  });

  it("has unique preset ids that do not collide with custom", () => {
    const ids = LANE_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(CUSTOM);
  });
});

describe("color math", () => {
  it("matches known WCAG ratios", () => {
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#123456", "#123456")).toBe(1);
  });

  it("measures identical colors as zero distance", () => {
    expect(colorDistance("#4DA8FF", "#4DA8FF")).toBe(0);
    expect(colorDistance("#000000", "#FFFFFF")).toBeCloseTo(1, 3);
  });

  it("collapses red and green for red-green color blindness", () => {
    expect(colorDistance("#FF0000", "#00FF00")).toBeGreaterThan(0.4);
    expect(colorDistance("#CC3333", "#888800", "deutan")).toBeLessThan(colorDistance("#CC3333", "#888800") / 3);
    expect(colorDistance("#FFFFFF", "#FFFFFF", "protan")).toBe(0);
  });

  it("counts custom colors that are too dark for the tile", () => {
    expect(lowContrast(["#222222", "#FFFFFF", "#333333"])).toBe(2);
  });
});

describe("theme state", () => {
  it("falls back to the default for anything stored that is not a theme", () => {
    for (const v of [null, 3, "vivid", {}, { preset: "nope" }]) expect(normalizeLaneTheme(v)).toEqual(DEFAULT_THEME);
  });

  it("keeps a stored preset and drops a broken custom list", () => {
    expect(normalizeLaneTheme({ preset: "vivid", custom: ["#fff"] })).toEqual({ preset: "vivid", custom: null });
  });

  it("restores stored custom colors, upper-cased", () => {
    const custom = LANE_COLORS.map((c) => c.toLowerCase());
    expect(normalizeLaneTheme({ preset: CUSTOM, custom })).toEqual({ preset: CUSTOM, custom: [...LANE_COLORS] });
  });

  it("does not select custom without colors", () => {
    expect(normalizeLaneTheme({ preset: CUSTOM, custom: null }).preset).toBe("pastel");
  });

  it("starts custom from the colors on screen, then keeps the user's edits", () => {
    const vivid = pickPreset(DEFAULT_THEME, "vivid");
    const custom = pickPreset(vivid, CUSTOM);
    expect(custom.custom).toEqual(themeColors(vivid));
    const edited = setCustomColor(custom, 2, "#abcdef");
    expect(themeColors(edited)[2]).toBe("#ABCDEF");
    const back = pickPreset(pickPreset(edited, "warm"), CUSTOM);
    expect(themeColors(back)[2]).toBe("#ABCDEF");
  });

  it("does not mutate the preset when editing a color", () => {
    const t = setCustomColor(DEFAULT_THEME, 0, "#000000");
    expect(t.preset).toBe(CUSTOM);
    expect(LANE_COLORS[0]).toBe("#0085D9");
  });

  it("ignores invalid colors and lanes", () => {
    const t = pickPreset(DEFAULT_THEME, CUSTOM);
    expect(setCustomColor(t, 0, "red")).toBe(t);
    expect(setCustomColor(t, 12, "#000000")).toBe(t);
  });

  it("resets custom colors to the default palette", () => {
    expect(resetCustom()).toEqual({ preset: CUSTOM, custom: [...LANE_COLORS] });
  });
});

describe("CSS variables", () => {
  it("maps each lane to a variable that laneColor reads", () => {
    const vars = laneVars(LANE_PRESETS[1].colors);
    expect(Object.keys(vars)).toHaveLength(12);
    expect(vars["--lane-3"]).toBe(LANE_PRESETS[1].colors[3]);
    expect(laneColor(3)).toBe(`var(--lane-3, ${LANE_COLORS[3]})`);
    expect(laneColor(15)).toBe(laneColor(3));
    expect(laneColor(-1)).toBe(laneColor(11));
  });
});
