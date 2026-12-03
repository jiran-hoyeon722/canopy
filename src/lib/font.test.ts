import { describe, expect, it } from "vitest";
import { FONT_DEFAULT, FONT_MAX, FONT_MIN, fontScale, normalizeFontSize, rowHeight } from "./font";

describe("normalizeFontSize", () => {
  it("keeps integers in range", () => {
    expect(normalizeFontSize(FONT_MIN)).toBe(FONT_MIN);
    expect(normalizeFontSize(16)).toBe(16);
    expect(normalizeFontSize(FONT_MAX)).toBe(FONT_MAX);
  });
  it("falls back to the default for anything else", () => {
    for (const v of [FONT_MIN - 1, FONT_MAX + 1, 14.5, "16", null, undefined, NaN]) expect(normalizeFontSize(v)).toBe(FONT_DEFAULT);
  });
});

describe("rowHeight", () => {
  it("matches the density heights at the default size", () => {
    expect(fontScale(FONT_DEFAULT)).toBe(1);
    expect(rowHeight("comfortable", FONT_DEFAULT)).toBe(26);
    expect(rowHeight("compact", FONT_DEFAULT)).toBe(20);
  });
  it("grows and shrinks with the font in whole pixels", () => {
    expect(rowHeight("comfortable", FONT_MAX)).toBe(33);
    expect(rowHeight("compact", FONT_MAX)).toBe(26);
    expect(rowHeight("comfortable", FONT_MIN)).toBe(20);
    expect(rowHeight("compact", FONT_MIN)).toBe(16);
  });
  it("leaves room for the scaled 12px row text at every size", () => {
    for (let px = FONT_MIN; px <= FONT_MAX; px++) {
      const text = 12 * fontScale(px) * 1.4;
      expect(rowHeight("compact", px)).toBeGreaterThanOrEqual(Math.ceil(text));
    }
  });
});
