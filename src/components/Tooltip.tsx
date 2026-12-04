import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { INSTANT_MS, reducedMotion } from "../lib/flip";
import { clippedOut, placeTip, TIP_SCROLL_QUIET_MS, TIP_WARM_MS, unzoom, withDescribedBy, type Box, type TipPlacement } from "../lib/tooltip";

export const TIP_DELAY_MS = 400;

const tipTarget = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("[data-tip]") : null);

const describe = (el: HTMLElement, id: string, on: boolean) => {
  const next = withDescribedBy(el.getAttribute("aria-describedby"), id, on);
  if (next) el.setAttribute("aria-describedby", next);
  else el.removeAttribute("aria-describedby");
};

// About half a second of frames: long enough for a CSS transition started by the same change to finish.
const SETTLE_FRAMES = 30;

const rectKey = (r: DOMRect) => `${r.left},${r.top},${r.width},${r.height}`;

const scrollClips = (el: HTMLElement) => {
  const out: Box[] = [];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(p);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const r = p.getBoundingClientRect();
    // A box with no size (display: contents, or no layout at all) clips nothing it could be measured against.
    if (r.width || r.height) out.push(r);
  }
  return out;
};

// One tooltip for the whole app: any element with a data-tip attribute gets it, so tiles and dialogs only add the text.
// Rendered into <body> so a tile's containment and overflow never clip it.
export function TooltipLayer() {
  const id = useId();
  const [shown, setShown] = useState<{ el: HTMLElement; text: string } | null>(null);
  const [place, setPlace] = useState<TipPlacement | null>(null);
  const [tick, setTick] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    let warmUntil = 0;
    let scrolledAt = -Infinity;
    let current: HTMLElement | null = null;
    let hovered: HTMLElement | null = null;
    // Focus that follows a click shows nothing; only keyboard focus does, like :focus-visible.
    let pointerFocus = false;

    // Re-reads the anchor's data-tip while it is open: toggles like 줄바꿈 change their text under a focused tip.
    const watch = new MutationObserver(() => {
      if (current) show(current);
    });
    let checkTimer: ReturnType<typeof setTimeout> | undefined;
    let quietTimer: ReturnType<typeof setTimeout> | undefined;

    // Fades out over --dur-instant unless `now`; the tip is already gone for assistive tech and the next show cancels the fade.
    const hide = (now = false) => {
      clearTimeout(timer);
      watch.disconnect();
      const wasOpen = current !== null;
      if (current) describe(current, id, false);
      current = null;
      clearTimeout(leaveTimer);
      if (!wasOpen || now || reducedMotion()) {
        setLeaving(false);
        setShown(null);
        return;
      }
      setLeaving(true);
      leaveTimer = setTimeout(() => {
        setLeaving(false);
        setShown(null);
      }, INSTANT_MS);
    };
    const scrolling = () => Date.now() - scrolledAt < TIP_SCROLL_QUIET_MS;
    const show = (el: HTMLElement) => {
      clearTimeout(timer);
      const text = el.dataset.tip?.trim();
      if (!text || !el.isConnected) return hide();
      clearTimeout(leaveTimer);
      setLeaving(false);
      if (current !== el) {
        if (current) describe(current, id, false);
        watch.disconnect();
        watch.observe(el, { attributes: true, attributeFilter: ["data-tip"] });
      }
      current = el;
      setShown({ el, text });
      // A label that already says the same thing would be read twice.
      describe(el, id, (el.getAttribute("aria-label") ?? el.textContent?.trim()) !== text);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = tipTarget(e.target);
      if (el === hovered) return;
      hovered = el;
      clearTimeout(timer);
      if (current && !current.isConnected) hide(true);
      if (!el) return leave();
      if (el === current || e.buttons) return;
      const warm = !scrolling() && (current !== null || Date.now() < warmUntil);
      timer = setTimeout(() => show(el), warm ? 0 : TIP_DELAY_MS);
    };
    // The pointer left every tip: close, and let the next one within TIP_WARM_MS open without the delay.
    const leave = () => {
      if (current) warmUntil = Date.now() + TIP_WARM_MS;
      hide();
    };
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      hovered = null;
      leave();
    };
    const onDown = () => {
      pointerFocus = true;
      warmUntil = 0;
      hide();
    };
    const onFocusIn = (e: FocusEvent) => {
      const el = tipTarget(e.target);
      if (el && !pointerFocus) show(el);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (current && tipTarget(e.target) === current) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      pointerFocus = false;
      if (e.key === "Escape" && current) {
        // On a dialog, the settings page or the maximized tile's restore button the same Esc does what the tip says; elsewhere it only dismisses the tip.
        if (current.closest("[role=dialog], [data-max-toggle], .settings-page")) return hide();
        e.preventDefault();
        e.stopImmediatePropagation();
        return hide();
      }
      // A key can remove the focused control (e.g. Enter on '모두 확인'), and removal fires no focusout.
      clearTimeout(checkTimer);
      checkTimer = setTimeout(() => {
        if (current && !current.isConnected) hide();
        else if (current) setTick((t) => t + 1);
      }, 0);
    };
    // Once the board stops scrolling, a pointer resting on a control gets its tip without having to move.
    const rearm = () => {
      if (hovered || current) return;
      const el = tipTarget([...document.querySelectorAll(":hover")].pop() ?? null);
      if (!el) return;
      hovered = el;
      timer = setTimeout(() => show(el), TIP_DELAY_MS);
    };
    const onScroll = (e: Event) => {
      // Only the board and tile bodies scroll rows under a still pointer; a terminal or a programmatic scroll elsewhere leaves pending tips alone.
      const board = e.type === "scroll" && e.target instanceof Element && e.target.matches(".main, .tile-body");
      if (board) {
        scrolledAt = Date.now();
        warmUntil = 0;
        clearTimeout(timer);
        hovered = null;
        clearTimeout(quietTimer);
        quietTimer = setTimeout(rearm, TIP_SCROLL_QUIET_MS);
      }
      if (current && current === document.activeElement) setTick((t) => t + 1);
      // On the board this also drops a tip already fading because the rows moved out from under the pointer.
      else if (current || board) hide(true);
    };

    const opts = { capture: true } as const;
    document.addEventListener("pointerover", onOver, opts);
    document.addEventListener("pointerout", onOut, opts);
    document.addEventListener("pointerdown", onDown, opts);
    document.addEventListener("focusin", onFocusIn, opts);
    document.addEventListener("focusout", onFocusOut, opts);
    window.addEventListener("keydown", onKey, opts);
    const onInput = () => hide();
    document.addEventListener("input", onInput, opts);
    window.addEventListener("scroll", onScroll, opts);
    window.addEventListener("resize", onScroll);
    return () => {
      clearTimeout(timer);
      clearTimeout(checkTimer);
      clearTimeout(leaveTimer);
      clearTimeout(quietTimer);
      watch.disconnect();
      if (current) describe(current, id, false);
      document.removeEventListener("pointerover", onOver, opts);
      document.removeEventListener("pointerout", onOut, opts);
      document.removeEventListener("pointerdown", onDown, opts);
      document.removeEventListener("focusin", onFocusIn, opts);
      document.removeEventListener("focusout", onFocusOut, opts);
      window.removeEventListener("keydown", onKey, opts);
      document.removeEventListener("input", onInput, opts);
      window.removeEventListener("scroll", onScroll, opts);
      window.removeEventListener("resize", onScroll);
    };
  }, [id]);

  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!shown || !tip) return setPlace(null);
    const a = shown.el.getBoundingClientRect();
    const view = { width: window.innerWidth, height: window.innerHeight };
    // An anchor scrolled out of its dialog or list would leave a tip pinned to the viewport edge over something else.
    if (!shown.el.isConnected || clippedOut(a, [{ left: 0, top: 0, ...view }, ...scrollClips(shown.el)])) return setPlace(null);
    const t = tip.getBoundingClientRect();
    const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("zoom")) || 1;
    setPlace(unzoom(placeTip(a, t, view), zoom));
  }, [shown, tick]);

  // Layout can move the anchor without any scroll or resize (a reorder, a toolbar line appearing). Measure per frame only
  // while the page is changing: a DOM mutation or a finished transition starts it, and it stops once the anchor holds still.
  useEffect(() => {
    if (!shown || typeof requestAnimationFrame === "undefined") return;
    let last = rectKey(shown.el.getBoundingClientRect());
    let raf = 0;
    let still = 0;
    const check = () => {
      raf = 0;
      const key = rectKey(shown.el.getBoundingClientRect());
      if (key !== last) {
        last = key;
        still = 0;
        setTick((t) => t + 1);
      } else still++;
      if (still < SETTLE_FRAMES) raf = requestAnimationFrame(check);
    };
    const kick = () => {
      still = 0;
      if (!raf) raf = requestAnimationFrame(check);
    };
    const moves = new MutationObserver((records) => {
      if (records.some((r) => !tipRef.current?.contains(r.target))) kick();
    });
    moves.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    document.addEventListener("transitionend", kick, true);
    document.addEventListener("animationend", kick, true);
    kick();
    return () => {
      cancelAnimationFrame(raf);
      moves.disconnect();
      document.removeEventListener("transitionend", kick, true);
      document.removeEventListener("animationend", kick, true);
    };
  }, [shown]);

  // Always mounted, so an aria-describedby pointing here never names a missing element.
  return createPortal(
    <div ref={tipRef} id={id} role="tooltip" className={`tooltip${leaving ? " leaving" : ""}`} data-side={place?.side} hidden={!shown}
      aria-hidden={leaving || undefined}
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: "hidden" }}>
      {shown?.text}
    </div>,
    document.body,
  );
}
