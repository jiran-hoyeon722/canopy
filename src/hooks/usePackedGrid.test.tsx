// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewOrder, repackNow, usePackedGrid } from "./usePackedGrid";
import { armFlip, holdFlip, resetFlip } from "../lib/flip";

let fire: () => void = () => {};
const observed = new Set<Element>();
class FakeResizeObserver {
  constructor(cb: () => void) {
    fire = cb;
  }
  observe(el: Element) {
    observed.add(el);
  }
  unobserve(el: Element) {
    observed.delete(el);
  }
  disconnect() {
    observed.clear();
  }
}

const heights = new Map<string, number>();

function Board({ tiles, packed = true }: { tiles: { path: string; w: number; bodyH?: number; min?: number; max?: number; hidden?: boolean }[]; packed?: boolean }) {
  const ref = usePackedGrid();
  return (
    <section ref={ref} className={packed ? "grid packed" : "grid"} data-tracks={24}>
      {tiles.map((t) => (
        <article key={t.path} data-path={t.path} hidden={t.hidden} data-span-min={t.min} data-span-max={t.max} style={{ ["--col-span" as string]: t.w, ["--body-h" as string]: `${t.bodyH ?? 320}px` }}>
          <div className="resize-x" aria-valuenow={t.w} />
        </article>
      ))}
    </section>
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const at = (c: HTMLElement, path: string) => {
  const el = c.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
  return ["--pack-col", "--pack-row", "--row-span"].map((v) => el.style.getPropertyValue(v)).join(" ");
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  heights.clear();
  observed.clear();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return heights.get(this.dataset.path ?? "") ?? 0;
  });
});

afterEach(() => {
  resetFlip();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("usePackedGrid", () => {
  // With the 16px gap a 184px tile spans 50 rows of 4px, a 584px one 150.
  const tiles = [{ path: "/a", w: 12 }, { path: "/b", w: 12 }, { path: "/c", w: 12 }];
  beforeEach(() => {
    heights.set("/a", 184).set("/b", 584).set("/c", 184);
  });

  it("puts a tile under its short neighbour instead of below the tall one", () => {
    const { container } = render(<Board tiles={tiles} />);
    expect(at(container, "/a")).toBe("1 1 50");
    expect(at(container, "/b")).toBe("13 1 150");
    expect(at(container, "/c")).toBe("1 51 50");
  });

  it("moves only the tiles under one that grew or shrank", () => {
    const { container } = render(<Board tiles={tiles} />);
    heights.set("/a", 384);
    fire();
    expect(at(container, "/a")).toBe("1 1 100");
    expect(at(container, "/c")).toBe("1 101 50");
    expect(at(container, "/b")).toBe("13 1 150");
    heights.set("/a", 104);
    fire();
    expect(at(container, "/c")).toBe("1 31 50");
    expect(at(container, "/b")).toBe("13 1 150");
  });

  it("packs the tiles a search leaves shown among themselves, and puts the board back when it clears", async () => {
    const view = render(<Board tiles={tiles} />);
    const full = ["/a", "/b", "/c"].map((p) => at(view.container, p));
    view.rerender(<Board tiles={[{ ...tiles[0], hidden: true }, tiles[1], tiles[2]]} />);
    await flush();
    // /c takes the first column /a left, rather than staying under an empty slot.
    expect(at(view.container, "/b")).toBe("1 1 150");
    expect(at(view.container, "/c")).toBe("13 1 50");
    view.rerender(<Board tiles={tiles} />);
    await flush();
    expect(["/a", "/b", "/c"].map((p) => at(view.container, p))).toEqual(full);
  });

  it("doesn't widen a tile for the tiles a search hid after it", async () => {
    const preset = { path: "/a", w: 12, min: 6, max: 24 };
    const full = { path: "/b", w: 24, min: 24, max: 24 };
    const span = (c: HTMLElement) => c.querySelector<HTMLElement>(`[data-path="/a"]`)!.style.getPropertyValue("--pack-span");
    const view = render(<Board tiles={[preset, full]} />);
    // Only the full-width /b comes after /a's leftover, so /a takes the whole row.
    expect(span(view.container)).toBe("24");
    view.rerender(<Board tiles={[preset, { ...full, hidden: true }]} />);
    await flush();
    expect(span(view.container)).toBe("12");
    view.rerender(<Board tiles={[preset, full]} />);
    await flush();
    expect(span(view.container)).toBe("24");
  });

  it("re-packs when the order or a width changes", async () => {
    const view = render(<Board tiles={tiles} />);
    view.rerender(<Board tiles={[tiles[1], tiles[0], tiles[2]]} />);
    await flush();
    expect(at(view.container, "/b")).toBe("1 1 150");
    expect(at(view.container, "/a")).toBe("13 1 50");
    expect(at(view.container, "/c")).toBe("13 51 50");
    view.rerender(<Board tiles={[tiles[1], { path: "/a", w: 24 }, tiles[2]]} />);
    await flush();
    expect(at(view.container, "/a")).toBe("1 151 50");
  });

  it("narrows a preset tile into the strip a custom width left, and gives it its width back when the strip goes", async () => {
    const custom = { path: "/a", w: 18, min: 18, max: 18 };
    const preset = (path: string) => ({ path, w: 12, min: 6, max: 24 });
    const span = (c: HTMLElement, path: string) => c.querySelector<HTMLElement>(`[data-path="${path}"]`)!.style.getPropertyValue("--pack-span");
    heights.set("/a", 584).set("/b", 184);
    const view = render(<Board tiles={[custom, preset("/b"), preset("/c")]} />);
    expect(at(view.container, "/b")).toBe("19 1 50");
    expect(at(view.container, "/c")).toBe("19 51 50");
    expect(span(view.container, "/b")).toBe("6");
    expect(span(view.container, "/a")).toBe("18");
    view.rerender(<Board tiles={[{ path: "/a", w: 12, min: 6, max: 24 }, preset("/b"), preset("/c")]} />);
    await flush();
    expect(at(view.container, "/b")).toBe("13 1 50");
    expect(span(view.container, "/b")).toBe("12");
  });

  it("keeps the other tiles' widths while a width is dragged, and lets them fill the strip again on release", async () => {
    const preset = (path: string) => ({ path, w: 12, min: 6, max: 24 });
    const el = (c: HTMLElement, path: string) => c.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
    heights.set("/a", 584).set("/b", 184);
    const view = render(<Board tiles={[{ path: "/a", w: 18, min: 18, max: 18 }, preset("/b"), preset("/c")]} />);
    const a = el(view.container, "/a");
    const b = el(view.container, "/b");
    expect(b.style.getPropertyValue("--pack-span")).toBe("6");
    // The width handle reports the width shown, not the 12 React rendered.
    expect(b.querySelector(".resize-x")!.getAttribute("aria-valuenow")).toBe("6");
    // A press alone moves nothing.
    a.dataset.resizing = "x";
    await flush();
    expect(at(view.container, "/b")).toBe("19 1 50");
    // A step to 12 tracks leaves a 12-track strip, but /b keeps 6 tracks until release.
    a.dataset.spanMin = a.dataset.spanMax = "12";
    a.style.setProperty("--col-span", "12");
    await flush();
    expect(b.style.getPropertyValue("--pack-span")).toBe("6");
    delete a.dataset.resizing;
    await flush();
    expect(b.style.getPropertyValue("--pack-span")).toBe("12");
    expect(at(view.container, "/b")).toBe("13 1 50");
  });

  it("keeps every column through a resize press and a height-only change", async () => {
    const view = render(<Board tiles={tiles} />);
    const cols = () => ["/a", "/b", "/c"].map((p) => at(view.container, p).split(" ")[0]);
    const before = cols();
    // Heights measured now would pack /c beside /a, so any re-pack shows up as a column change.
    heights.set("/a", 784);
    const a = view.container.querySelector<HTMLElement>('[data-path="/a"]')!;
    a.dataset.resizing = "y";
    await flush();
    delete a.dataset.resizing;
    await flush();
    expect(cols()).toEqual(before);
    view.rerender(<Board tiles={[{ ...tiles[0], bodyH: 520 }, tiles[1], tiles[2]]} />);
    await flush();
    expect(cols()).toEqual(before);
    expect(at(view.container, "/c")).toBe("1 201 50");
  });

  it("stops watching tiles that left the grid", async () => {
    const view = render(<Board tiles={tiles} />);
    const b = view.container.querySelector('[data-path="/b"]')!;
    expect(observed.has(b)).toBe(true);
    view.rerender(<Board tiles={[tiles[2], tiles[0]]} />);
    await flush();
    expect(observed.has(b)).toBe(false);
    expect([...observed].map((el) => (el as HTMLElement).dataset.path).sort()).toEqual(["/a", "/c"]);
  });

  it("leaves the grid alone while it is not packed", () => {
    const { container } = render(<Board tiles={tiles} packed={false} />);
    expect(at(container, "/a")).toBe("  ");
  });

  it("packs a drag preview order without touching the DOM order, and goes back on null", () => {
    const { container } = render(<Board tiles={tiles} />);
    const grid = container.querySelector<HTMLElement>(".grid")!;
    previewOrder(grid, ["/b", "/a", "/c"]);
    expect(at(container, "/b")).toBe("1 1 150");
    expect(at(container, "/a")).toBe("13 1 50");
    expect([...grid.children].map((el) => (el as HTMLElement).dataset.path)).toEqual(["/a", "/b", "/c"]);
    // A commit about to apply the same order keeps the tiles where they are.
    previewOrder(grid, null, false);
    expect(at(container, "/b")).toBe("1 1 150");
    previewOrder(grid, null);
    expect(at(container, "/a")).toBe("1 1 50");
    expect(at(container, "/b")).toBe("13 1 150");
  });

  describe("sliding tiles to new slots", () => {
    const animate = vi.fn(() => ({ id: "", playState: "running", cancel: vi.fn() }));
    beforeEach(() => {
      animate.mockClear();
      HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
      // Each tile's box follows the row the packer gave it: 4px a row.
      const top = (el: HTMLElement) => ((parseInt(el.style.getPropertyValue("--pack-row")) || 1) - 1) * 4;
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
        return this.dataset.path ? top(this) : 0;
      });
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return { left: 0, top: this.dataset.path ? top(this) : 0, width: 100, height: 100 } as DOMRect;
      });
    });
    afterEach(() => {
      delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    });

    it("slides the tiles a change moved, only while motion is armed", () => {
      render(<Board tiles={tiles} />);
      heights.set("/a", 384);
      fire();
      expect(animate).not.toHaveBeenCalled();

      armFlip();
      heights.set("/a", 184);
      fire();
      // /c moved up 200px (50 rows): it starts where it was seen and slides to its new slot.
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.calls[0]).toEqual([[{ transform: "translate(0px, 200px)" }, { transform: "none" }], expect.objectContaining({ duration: 220 })]);
    });

    it("packs at once without sliding on repackNow, for a caller that plays the slide itself", () => {
      const view = render(<Board tiles={tiles} />);
      const grid = view.container.querySelector<HTMLElement>(".grid")!;
      armFlip();
      heights.set("/a", 384);
      repackNow(grid);
      expect(at(view.container, "/c")).toBe("1 101 50");
      expect(animate).not.toHaveBeenCalled();
      // Only that call is quiet: the next change while armed slides as before.
      heights.set("/a", 184);
      fire();
      expect(animate).toHaveBeenCalledTimes(1);
    });

    it("keeps sliding through a gesture and stays still for reduced motion", () => {
      render(<Board tiles={tiles} />);
      const release = holdFlip();
      heights.set("/a", 384);
      fire();
      expect(animate).toHaveBeenCalledTimes(1);
      release();
      resetFlip();

      vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") }));
      armFlip();
      heights.set("/a", 184);
      fire();
      expect(animate).toHaveBeenCalledTimes(1);
    });
  });

  describe("with the sizes the observer reports", () => {
    let deliver: (entries: unknown[]) => void = () => {};
    let offsetReads = 0;
    beforeEach(() => {
      vi.stubGlobal("ResizeObserverEntry", class { get borderBoxSize() { return []; } });
      vi.stubGlobal("ResizeObserver", class {
        constructor(cb: (entries: unknown[]) => void) {
          deliver = cb;
        }
        observe(el: Element) {
          observed.add(el);
        }
        unobserve(el: Element) {
          observed.delete(el);
        }
        disconnect() {
          observed.clear();
        }
      });
      offsetReads = 0;
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        offsetReads++;
        return heights.get(this.dataset.path ?? "") ?? 0;
      });
    });
    const tileEl = (c: HTMLElement, path: string) => c.querySelector<HTMLElement>(`[data-path="${path}"]`)!;
    const report = (c: HTMLElement, sizes: Record<string, number>) =>
      deliver(Object.entries(sizes).map(([path, h]) => ({ target: tileEl(c, path), borderBoxSize: [{ inlineSize: 300, blockSize: h }], contentRect: { width: 300, height: h } })));

    it("packs from the reported heights and reads none from the tiles", () => {
      const { container } = render(<Board tiles={tiles} />);
      // Nothing is placed before the first report, which comes before the first paint.
      expect(at(container, "/a")).toBe("  ");
      report(container, { "/a": 183.6, "/b": 584, "/c": 184 });
      expect(at(container, "/a")).toBe("1 1 50");
      expect(at(container, "/b")).toBe("13 1 150");
      expect(at(container, "/c")).toBe("1 51 50");
      report(container, { "/a": 384 });
      expect(at(container, "/c")).toBe("1 101 50");
      expect(offsetReads).toBe(0);
    });

    it("reads the gap once, and again only after the grid's width changed", () => {
      const style = vi.spyOn(window, "getComputedStyle");
      const { container } = render(<Board tiles={tiles} />);
      const grid = container.querySelector<HTMLElement>(".grid")!;
      report(container, { "/a": 184, "/b": 584, "/c": 184 });
      report(container, { "/a": 384 });
      const reads = () => style.mock.calls.filter(([el]) => el === grid).length;
      expect(reads()).toBe(1);
      deliver([{ target: grid, contentRect: { width: 900, height: 600 } }, { target: tileEl(container, "/a"), borderBoxSize: [{ inlineSize: 300, blockSize: 184 }] }]);
      expect(reads()).toBe(2);
      // Its height growing from our own packing is no reason to read it again.
      deliver([{ target: grid, contentRect: { width: 900, height: 800 } }, { target: tileEl(container, "/a"), borderBoxSize: [{ inlineSize: 300, blockSize: 384 }] }]);
      expect(reads()).toBe(2);
    });

    it("waits for a new tile's height before packing it", async () => {
      const view = render(<Board tiles={tiles} />);
      report(view.container, { "/a": 184, "/b": 584, "/c": 184 });
      view.rerender(<Board tiles={[...tiles, { path: "/d", w: 12 }]} />);
      await flush();
      expect(at(view.container, "/d")).toBe("  ");
      report(view.container, { "/d": 184 });
      expect(at(view.container, "/d")).toBe("1 101 50");
      expect(offsetReads).toBe(0);
    });

    it("keeps a hidden tile's height for when the search shows it again", async () => {
      const view = render(<Board tiles={tiles} />);
      report(view.container, { "/a": 184, "/b": 584, "/c": 184 });
      const full = ["/a", "/b", "/c"].map((p) => at(view.container, p));
      view.rerender(<Board tiles={[{ ...tiles[0], hidden: true }, tiles[1], tiles[2]]} />);
      await flush();
      report(view.container, { "/a": 0 });
      view.rerender(<Board tiles={tiles} />);
      await flush();
      expect(["/a", "/b", "/c"].map((p) => at(view.container, p))).toEqual(full);
    });

    it("reads the tiles on repackNow, whose caller changed them just now", () => {
      const view = render(<Board tiles={tiles} />);
      report(view.container, { "/a": 184, "/b": 584, "/c": 184 });
      heights.set("/a", 384).set("/b", 584).set("/c", 184);
      repackNow(view.container.querySelector<HTMLElement>(".grid")!);
      expect(offsetReads).toBeGreaterThan(0);
      expect(at(view.container, "/c")).toBe("1 101 50");
    });
  });
});
