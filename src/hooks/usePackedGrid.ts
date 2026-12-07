import { useCallback, useEffect, useRef } from "react";
import { GRID_GAP, packSpan, packTiles, restackTiles, SUB_COLS, type PackItem, type PackSlot } from "../lib/layout";
import { flipArmed, measure, playFlip, type Box } from "../lib/flip";
import { nearView } from "../lib/intersection";

const isTile = (n: Node): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.path;
const px = (el: HTMLElement, name: string) => parseFloat(el.style.getPropertyValue(name)) || 0;
const num = (v: string | undefined) => (v ? Number(v) || undefined : undefined);

// The width in tracks the packer shows a tile at, which can differ from its --col-span when it fills a strip.
export const packedSpan = (el: HTMLElement | null | undefined) => num(el?.style.getPropertyValue("--pack-span"));

const previews = new WeakMap<HTMLElement, string[]>();
// The observer hands over each tile's border box, so packing reads no layout. jsdom has neither; there the heights are
// read from the elements as before.
const boxSizes = () => typeof ResizeObserverEntry !== "undefined" && "borderBoxSize" in ResizeObserverEntry.prototype;
const blockSize = (e: ResizeObserverEntry) => {
  const b = e.borderBoxSize as ResizeObserverSize | readonly ResizeObserverSize[] | undefined;
  return (Array.isArray(b) ? b[0] : (b as ResizeObserverSize | undefined))?.blockSize;
};
const repackers = new WeakMap<HTMLElement, (quiet?: boolean) => void>();
// Boxes a caller measured before its own write this task, so the pass that write triggers needs no forced layout to
// know where the tiles start their slide from.
const primed = new WeakMap<HTMLElement, Map<HTMLElement, Box>>();

// Tiles near the board's viewport: the only ones a slide is played for, so the only ones measured for one.
const nearTiles = (list: HTMLElement[]) => list.filter(nearView);

// Measures the tiles now, before the caller writes the change that makes the grid pack again (a resize step); the pass
// that follows in this task slides them from these boxes.
export function primeFlip(grid: HTMLElement) {
  if (!flipArmed()) return;
  const tiles = nearTiles([...grid.children].filter((n): n is HTMLElement => isTile(n) && !n.hidden));
  primed.set(grid, measure(tiles));
  setTimeout(() => primed.delete(grid), 0);
}

// Packs the grid as if its tiles were in this order (a drag in progress) without React or the saved order hearing of
// it; null goes back to the DOM order. `repack: false` leaves the tiles where they are, for a commit that is about to
// put the DOM in the same order.
export function previewOrder(grid: HTMLElement, order: string[] | null, repack = true) {
  if (order) previews.set(grid, order);
  else previews.delete(grid);
  if (repack) repackers.get(grid)?.();
}

// Packs the grid now, before paint, without sliding anything: for a caller that measured the tiles before its own
// change and plays the slide itself.
export function repackNow(grid: HTMLElement) {
  repackers.get(grid)?.(true);
}

// Places the tiles of a `.grid.packed` on its PACK_UNIT rows through --pack-col / --pack-span / --pack-row / --row-span,
// written straight to the elements so React never re-renders for it. A tile may be packed narrower or wider than its
// --col-span, within its data-span-min / data-span-max, to fill a strip a custom width left.
// While a tile's width is being dragged, the other tiles keep the widths they were packed at (they still move), so
// their graphs aren't re-laid out at a new width on every step; releasing packs once more with the flex back.
// Re-packs only when tiles shown, their order, their widths or the column count change. Anything that changes only a
// height (a height drag or step, the detail panel, a banner, an offscreen tile rendering) restacks: tiles under the one
// that changed move up or down, none moves sideways.
// Every pass reads first (heights the observer reported, the gap cached until the grid's width changes) and writes
// after, so packing 62 tiles forces no layout; only repackNow reads the tiles, for a caller that changed them just now.
export function usePackedGrid() {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return useCallback((grid: HTMLElement | null) => {
    stop.current?.();
    stop.current = null;
    if (!grid || typeof ResizeObserver === "undefined") return;
    let slots = new Map<HTMLElement, PackItem & PackSlot>();
    let shape = "";
    let quiet = false;
    let frozen = false;
    const live = boxSizes();
    // Border-box heights as offsetHeight would give them. A tile the search hides reports 0 and keeps its last height.
    const heights = new Map<HTMLElement, number>();
    // A pass asked for before every tile shown had reported its height (just added or shown again) waits for the
    // observer, which reports those tiles before this frame paints.
    let waiting: "pack" | "restack" | null = null;
    let fresh = false;
    let gapPx: number | null = null;
    let gridW = -1;
    // A tile the search hides takes no slot, so the results pack among themselves; a keystroke that leaves the same
    // tiles shown changes nothing here.
    const tiles = () => {
      const list = [...grid.children].filter((n): n is HTMLElement => isTile(n) && !n.hidden);
      const order = previews.get(grid);
      if (!order) return list;
      const at = new Map(order.map((p, i) => [p, i]));
      const rank = (el: HTMLElement) => at.get(el.dataset.path!) ?? order.length;
      return list.map((el, i) => ({ el, i })).sort((a, b) => rank(a.el) - rank(b.el) || a.i - b.i).map((x) => x.el);
    };
    const gap = () => {
      if (gapPx === null) {
        const g = parseFloat(getComputedStyle(grid).columnGap);
        gapPx = Number.isFinite(g) ? g : GRID_GAP;
      }
      return gapPx;
    };
    const heightOf = (el: HTMLElement) => {
      if (live && !fresh) return heights.get(el) ?? 0;
      const h = el.offsetHeight;
      heights.set(el, h);
      return h;
    };
    const known = (list: HTMLElement[]) => !live || fresh || list.every((el) => heights.has(el));
    const write = (el: HTMLElement, name: string, v: number) => {
      const next = String(v);
      if (el.style.getPropertyValue(name) !== next) el.style.setProperty(name, next);
    };

    const restack = () => {
      const list = tiles().filter((el) => slots.has(el));
      if (!known(list)) {
        waiting ??= "restack";
        return;
      }
      const g = gap();
      const spans = list.map((el) => packSpan(heightOf(el), g));
      const at = list.map((el) => slots.get(el)!);
      const ready = primed.get(grid);
      primed.delete(grid);
      const first = !quiet && flipArmed() ? ready ?? measure(nearTiles(list)) : null;
      restackTiles(at, spans).forEach((top, i) => {
        write(list[i], "--pack-col", at[i].x + 1);
        write(list[i], "--pack-span", at[i].w);
        // The width handle reports the width the tile is shown at; React renders --col-span there.
        const handle = list[i].querySelector<HTMLElement>(":scope > .resize-x");
        if (handle && handle.getAttribute("aria-valuenow") !== String(at[i].w)) {
          handle.setAttribute("aria-valuenow", String(at[i].w));
          handle.setAttribute("aria-valuetext", `${+(at[i].w / SUB_COLS).toFixed(2)}열`);
        }
        write(list[i], "--pack-row", top + 1);
        write(list[i], "--row-span", spans[i]);
      });
      if (first) playFlip(list, first);
      // Our own writes are not a reason to pack again.
      mo.takeRecords();
    };
    const pack = () => {
      const tracks = Number(grid.dataset.tracks) || 1;
      const list = tiles();
      const next = [tracks, ...list.map((el) => `${el.dataset.path}|${px(el, "--col-span")}|${el.dataset.spanMin}|${el.dataset.spanMax}`)].join("\n");
      if (!grid.classList.contains("packed")) {
        shape = "";
        slots.clear();
        return;
      }
      if (!known(list)) {
        waiting = "pack";
        return;
      }
      waiting = null;
      const widening = list.some((el) => el.dataset.resizing === "x" || el.dataset.resizing === "xy");
      // Pressing a handle changes nothing yet; only the first width step freezes the others, and release lets them go.
      if (next === shape && (widening || !frozen)) return restack();
      shape = next;
      frozen = widening;
      const g = gap();
      const items = list.map((el) => {
        const held = widening && !el.dataset.resizing ? slots.get(el)?.w : undefined;
        return {
          w: held ?? (px(el, "--col-span") || tracks),
          // The detail panel is passing, so it is left out of the height a tile is packed by.
          span: packSpan(heightOf(el) - px(el, "--detail-h"), g),
          min: held ?? num(el.dataset.spanMin),
          max: held ?? num(el.dataset.spanMax),
        };
      });
      const at = packTiles(items, tracks);
      slots = new Map(list.map((el, i) => [el, { ...items[i], ...at[i] }]));
      restack();
    };

    const ro = new ResizeObserver((entries) => {
      let tile = !live;
      for (const e of entries ?? []) {
        const el = e.target as HTMLElement;
        if (el === grid) {
          // Only a width change can come with a new gap (a zoom, a window resize); its height follows our own packing.
          if (e.contentRect.width !== gridW) gapPx = null;
          gridW = e.contentRect.width;
          continue;
        }
        tile = true;
        const h = blockSize(e);
        if (h) heights.set(el, Math.round(h));
      }
      if (!tile) return;
      const next = waiting;
      waiting = null;
      if (next === "pack" || !shape) pack();
      else restack();
    });
    const watch = (el: HTMLElement) => {
      ro.observe(el);
      mo.observe(el, { attributes: true, attributeFilter: ["style", "hidden", "data-span-min", "data-span-max", "data-resizing"] });
    };
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach((n) => isTile(n) && watch(n));
        // ResizeObserver holds its targets, so a tile a filter or search took away would otherwise stay in memory.
        r.removedNodes.forEach((n) => {
          if (!isTile(n) || n.parentNode === grid) return;
          ro.unobserve(n);
          heights.delete(n);
        });
      }
      pack();
    });
    mo.observe(grid, { childList: true, attributes: true, attributeFilter: ["class", "data-tracks"] });
    if (live) ro.observe(grid);
    tiles().forEach(watch);
    pack();
    repackers.set(grid, (q = false) => {
      quiet = q;
      // Called right after the caller changed the tiles (a column count, the search clearing): the observer has not
      // seen their new heights yet, so this pass reads them.
      fresh = true;
      try {
        pack();
      } finally {
        quiet = false;
        fresh = false;
      }
    });
    stop.current = () => {
      mo.disconnect();
      ro.disconnect();
      repackers.delete(grid);
      previews.delete(grid);
    };
  }, []);
}
