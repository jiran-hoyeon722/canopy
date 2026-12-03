import { describe, expect, it } from "vitest";
import { normalizeDensity, normalizeZoom, stepZoom, zoomLabel } from "./zoom";

describe("zoom", () => {
  it("steps through the fixed scale list and stops at both ends", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.4, 1)).toBe(1.4);
    expect(stepZoom(0.8, -1)).toBe(0.8);
  });

  it("snaps an off-list value to the next step in the direction pressed", () => {
    expect(stepZoom(1.05, 1)).toBe(1.1);
    expect(stepZoom(1.05, -1)).toBe(1);
  });

  it("restores only values it could have saved", () => {
    expect(normalizeZoom(1.25)).toBe(1.25);
    expect(normalizeZoom(3)).toBe(1);
    expect(normalizeZoom("1.1")).toBe(1);
    expect(normalizeDensity("compact")).toBe("compact");
    expect(normalizeDensity("tiny")).toBe("comfortable");
    expect(zoomLabel(1.25)).toBe("125%");
  });
});
