// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePackedGrid } from "./usePackedGrid";

let fire: () => void = () => {};
class FakeResizeObserver {
  constructor(cb: () => void) {
    fire = cb;
  }
  observe() {}
  disconnect() {}
}

const heights = new Map<string, number>();

function Board({ tiles, packed = true }: { tiles: { path: string; w: number; bodyH?: number }[]; packed?: boolean }) {
  const ref = usePackedGrid();
  return (
    <section ref={ref} className={packed ? "grid packed" : "grid"} data-tracks={24}>
      {tiles.map((t) => (
        <article key={t.path} data-path={t.path} style={{ ["--col-span" as string]: t.w, ["--body-h" as string]: `${t.bodyH ?? 320}px` }} />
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
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return heights.get(this.dataset.path ?? "") ?? 0;
  });
});

afterEach(() => {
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

  it("leaves the grid alone while it is not packed", () => {
    const { container } = render(<Board tiles={tiles} packed={false} />);
    expect(at(container, "/a")).toBe("  ");
  });
});
