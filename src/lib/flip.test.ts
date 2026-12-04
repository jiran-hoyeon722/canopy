// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EASE_IN, EASE_OUT, FAST_MS, freezeFlip, measureSeen, playFade, playFlip, stopFlip } from "./flip";

const box = (top: number, height = 100) => ({ left: 0, top, width: 100, height, right: 100, bottom: top + height, x: 0, y: top }) as DOMRect;

function fakeAnim() {
  const a = {
    id: "",
    playState: "running",
    cancel: vi.fn(() => (a.playState = "idle")),
    pause: vi.fn(() => (a.playState = "paused")),
    onfinish: null as null | (() => void),
  };
  return a;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
});

describe("measureSeen", () => {
  it("measures only the elements crossing the view, skipping hidden ones", () => {
    const els = [0, 400, 900, -300, 100].map(() => document.createElement("article"));
    const tops = [0, 400, 900, -300, 100];
    els.forEach((el, i) => (el.getBoundingClientRect = () => box(tops[i], i === 4 ? 0 : 100)));
    const seen = measureSeen(els, { top: 50, bottom: 800 });
    expect([...seen.keys()]).toEqual([els[0], els[1]]);
    expect(seen.get(els[1])!.top).toBe(400);
  });
});

describe("playFade", () => {
  it("fades out on --ease-in, back in on --ease-out, and reverses from where the fade is", () => {
    const anims: ReturnType<typeof fakeAnim>[] = [];
    const animate = vi.fn(() => {
      const a = fakeAnim();
      anims.push(a);
      return a;
    });
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    const el = document.createElement("article");
    document.body.append(el);
    const done = vi.fn();
    playFade(el, 0, done);
    expect(animate.mock.calls[0]).toEqual([[{ opacity: "1" }, { opacity: "0" }], expect.objectContaining({ duration: FAST_MS, easing: EASE_IN })]);

    // Reopened halfway: the exit is dropped (its `done` never runs) and the entry starts at the opacity shown now.
    vi.spyOn(window, "getComputedStyle").mockReturnValueOnce({ opacity: "0.4" } as CSSStyleDeclaration);
    playFade(el, 1);
    expect(anims[0].cancel).toHaveBeenCalled();
    expect(animate.mock.calls[1]).toEqual([[{ opacity: "0.4" }, { opacity: "1" }], expect.objectContaining({ duration: FAST_MS, easing: EASE_OUT })]);
    anims[0].onfinish?.();
    expect(done).not.toHaveBeenCalled();
    el.remove();
  });

  it("finishes at once where the engine cannot animate", () => {
    const done = vi.fn();
    playFade(document.createElement("article"), 0, done);
    expect(done).toHaveBeenCalledOnce();
  });
});

describe("stopFlip", () => {
  it("cancels a running slide so the element is measured at its slot", () => {
    const a = fakeAnim();
    HTMLElement.prototype.animate = vi.fn(() => a) as unknown as HTMLElement["animate"];
    const grid = document.createElement("section");
    const el = document.createElement("article");
    grid.append(el);
    document.body.append(grid);
    playFlip([el], new Map([[el, { left: 50, top: 80, width: 100, height: 100 }]]));
    expect(a.playState).toBe("running");
    stopFlip(el);
    expect(a.cancel).toHaveBeenCalled();
    grid.remove();
  });
});

describe("freezeFlip", () => {
  it("holds a running slide until the next playFlip, which starts from the box measured while it was held", () => {
    const anims: ReturnType<typeof fakeAnim>[] = [];
    const animate = vi.fn(() => {
      const a = fakeAnim();
      anims.push(a);
      return a;
    });
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    const grid = document.createElement("section");
    const el = document.createElement("article");
    grid.append(el);
    document.body.append(grid);
    playFlip([el], new Map([[el, { left: 0, top: 300, width: 100, height: 100 }]]));
    freezeFlip(el);
    expect(anims[0].pause).toHaveBeenCalled();

    // Measured while held (say 120px down its slide); the layout has not moved, so a slot-only check would keep the old slide going.
    playFlip([el], new Map([[el, { left: 0, top: 120, width: 100, height: 100 }]]));
    expect(anims[0].cancel).toHaveBeenCalled();
    expect((animate.mock.calls as unknown[][])[1][0]).toEqual([{ transform: "translate(0px, 120px)" }, { transform: "none" }]);
    grid.remove();
  });

  it("leaves an element with no running slide alone", () => {
    expect(() => freezeFlip(document.createElement("article"))).not.toThrow();
  });
});
