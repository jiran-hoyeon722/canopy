import { useCallback, useEffect, useRef } from "react";
import { GRID_GAP, packSpan, packTiles, restackTiles, type PackItem, type PackSlot } from "../lib/layout";

const isTile = (n: Node): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.path;
const px = (el: HTMLElement, name: string) => parseFloat(el.style.getPropertyValue(name)) || 0;

// Places the tiles of a `.grid.packed` on its PACK_UNIT rows through --pack-col / --pack-row / --row-span, written straight
// to the elements so React never re-renders for it.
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
    const tiles = () => [...grid.children].filter(isTile);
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
      restackTiles(at, spans).forEach((top, i) => {
        write(list[i], "--pack-col", at[i].x + 1);
        write(list[i], "--pack-row", top + 1);
        write(list[i], "--row-span", spans[i]);
      });
      // Our own writes are not a reason to pack again.
      mo.takeRecords();
    };
    const pack = () => {
      const tracks = Number(grid.dataset.tracks) || 1;
      const list = tiles();
      const next = [tracks, ...list.map((el) => `${el.dataset.path}|${px(el, "--col-span")}`)].join("\n");
      if (!grid.classList.contains("packed")) {
        shape = "";
        slots.clear();
        return;
      }
      if (next === shape) return restack();
      shape = next;
      const g = gap();
      // The detail panel is passing, so it is left out of the height a tile is packed by.
      const items = list.map((el) => ({ w: px(el, "--col-span") || tracks, span: packSpan(el.offsetHeight - px(el, "--detail-h"), g) }));
      const at = packTiles(items, tracks);
      slots = new Map(list.map((el, i) => [el, { ...items[i], ...at[i], w: Math.min(tracks, Math.max(1, items[i].w)) }]));
      restack();
    };

    const ro = new ResizeObserver(() => (shape ? restack() : pack()));
    const watch = (el: HTMLElement) => {
      ro.observe(el);
      mo.observe(el, { attributes: true, attributeFilter: ["style"] });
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
    stop.current = () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, []);
}
