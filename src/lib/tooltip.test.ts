import { describe, expect, it } from "vitest";
import { clippedOut, placeTip, TIP_GAP, TIP_MARGIN, unzoom, withDescribedBy } from "./tooltip";

const view = { width: 800, height: 600 };
const tip = { width: 100, height: 24 };

describe("placeTip", () => {
  it("centers the tip below the anchor when there is room", () => {
    const p = placeTip({ left: 300, top: 100, width: 40, height: 20 }, tip, view);
    expect(p).toEqual({ side: "bottom", left: 270, top: 100 + 20 + TIP_GAP });
  });

  it("flips above an anchor near the bottom edge", () => {
    const p = placeTip({ left: 300, top: 580, width: 40, height: 16 }, tip, view);
    expect(p.side).toBe("top");
    expect(p.top).toBe(580 - TIP_GAP - tip.height);
  });

  it("stays below when neither side fits but below has more room", () => {
    const p = placeTip({ left: 300, top: 2, width: 40, height: 20 }, { width: 100, height: 700 }, view);
    expect(p.side).toBe("bottom");
    expect(p.top).toBe(TIP_MARGIN);
  });

  it("keeps the tip inside the left and right edges", () => {
    expect(placeTip({ left: 0, top: 100, width: 20, height: 20 }, tip, view).left).toBe(TIP_MARGIN);
    expect(placeTip({ left: 790, top: 100, width: 10, height: 20 }, tip, view).left).toBe(800 - TIP_MARGIN - tip.width);
  });
});

describe("unzoom", () => {
  it("divides the screen-pixel position by the root CSS zoom so it is not scaled twice", () => {
    expect(unzoom({ left: 860, top: 87, side: "bottom" }, 1.4)).toEqual({ left: 614, top: 62, side: "bottom" });
    const same = { left: 10, top: 20, side: "top" as const };
    expect(unzoom(same, 1)).toBe(same);
  });
});

describe("withDescribedBy", () => {
  it("adds and removes the tooltip id without touching other ids", () => {
    expect(withDescribedBy(null, "t", true)).toBe("t");
    expect(withDescribedBy("note", "t", true)).toBe("note t");
    expect(withDescribedBy("note t", "t", true)).toBe("note t");
    expect(withDescribedBy("note t", "t", false)).toBe("note");
    expect(withDescribedBy("t", "t", false)).toBeNull();
  });
});

describe("clippedOut", () => {
  const box = { left: 100, top: 100, width: 400, height: 400 };
  it("keeps an anchor that is inside or only partly cut off", () => {
    expect(clippedOut({ left: 120, top: 120, width: 30, height: 30 }, [box])).toBe(false);
    expect(clippedOut({ left: 120, top: 90, width: 30, height: 30 }, [box])).toBe(false);
  });
  it("flags an anchor scrolled wholly out of any clipping box", () => {
    expect(clippedOut({ left: 120, top: -80, width: 30, height: 30 }, [box])).toBe(true);
    expect(clippedOut({ left: 120, top: 120, width: 30, height: 30 }, [box, { left: 0, top: 300, width: 800, height: 300 }])).toBe(true);
  });
});
