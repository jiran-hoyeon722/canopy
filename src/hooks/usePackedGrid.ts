import { useCallback, useEffect, useRef } from "react";
import { GRID_GAP, packSpan, packTiles, restackTiles, type PackItem, type PackSlot } from "../lib/layout";
import { flipArmed, measure, playFlip } from "../lib/flip";

const isTile = (n: Node): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.path;
const px = (el: HTMLElement, name: string) => parseFloat(el.style.getPropertyValue(name)) || 0;
const num = (v: string | undefined) => (v ? Number(v) || undefined : undefined);

const previews = new WeakMap<HTMLElement, string[]>();
const repackers = new WeakMap<HTMLElement, (quiet?: boolean) => void>();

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
// Re-packs only when tiles shown, their order, their widths or the column count change. Anything that changes only a
// height (a height drag or step, the detail panel, a banner, an offscreen tile rendering) restacks: tiles under the one
// that changed move up or down, none moves sideways.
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
    const tiles = () => {
      const list = [...grid.children].filter(isTile);
      const order = previews.get(grid);
      if (!order) return list;
      const at = new Map(order.map((p, i) => [p, i]));
      const rank = (el: HTMLElement) => at.get(el.dataset.path!) ?? order.length;
      return list.map((el, i) => ({ el, i })).sort((a, b) => rank(a.el) - rank(b.el) || a.i - b.i).map((x) => x.el);
    };
    const gap = () => {
      const g = parseFloat(getComputedStyle(grid).columnGap);
      return Number.isFinite(g) ? g : GRID_GAP;
    };
    const write = (el: HTMLElement, name: string, v: number) => {
      const next = String(v);
      if (el.style.getPropertyValue(name) !== next) el.style.setProperty(name, next);
    };

    const restack = () => {
      const list = tiles().filter((el) => slots.has(el));
      const g = gap();
      const spans = list.map((el) => packSpan(el.offsetHeight, g));
      const at = list.map((el) => slots.get(el)!);
      const first = !quiet && flipArmed() ? measure(list) : null;
      restackTiles(at, spans).forEach((top, i) => {
        write(list[i], "--pack-col", at[i].x + 1);
        write(list[i], "--pack-span", at[i].w);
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
      if (next === shape) return restack();
      shape = next;
      const g = gap();
      // The detail panel is passing, so it is left out of the height a tile is packed by.
      const items = list.map((el) => ({
        w: px(el, "--col-span") || tracks,
        span: packSpan(el.offsetHeight - px(el, "--detail-h"), g),
        min: num(el.dataset.spanMin),
        max: num(el.dataset.spanMax),
      }));
      const at = packTiles(items, tracks);
      slots = new Map(list.map((el, i) => [el, { ...items[i], ...at[i] }]));
      restack();
    };

    const ro = new ResizeObserver(() => (shape ? restack() : pack()));
    const watch = (el: HTMLElement) => {
      ro.observe(el);
      mo.observe(el, { attributes: true, attributeFilter: ["style", "data-span-min", "data-span-max"] });
    };
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach((n) => isTile(n) && watch(n));
        // ResizeObserver holds its targets, so a tile a filter or search took away would otherwise stay in memory.
        r.removedNodes.forEach((n) => isTile(n) && n.parentNode !== grid && ro.unobserve(n));
      }
      pack();
    });
    mo.observe(grid, { childList: true, attributes: true, attributeFilter: ["class", "data-tracks"] });
    tiles().forEach(watch);
    pack();
    repackers.set(grid, (q = false) => {
      quiet = q;
      try {
        pack();
      } finally {
        quiet = false;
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
