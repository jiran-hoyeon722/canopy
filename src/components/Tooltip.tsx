import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeTip, withDescribedBy, type TipPlacement } from "../lib/tooltip";

export const TIP_DELAY_MS = 500;

const tipTarget = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("[data-tip]") : null);

const describe = (el: HTMLElement, id: string, on: boolean) => {
  const next = withDescribedBy(el.getAttribute("aria-describedby"), id, on);
  if (next) el.setAttribute("aria-describedby", next);
  else el.removeAttribute("aria-describedby");
};

// One tooltip for the whole app: any element with a data-tip attribute gets it, so tiles and dialogs only add the text.
// Rendered into <body> so a tile's containment and overflow never clip it.
export function TooltipLayer() {
  const id = useId();
  const [shown, setShown] = useState<{ el: HTMLElement; text: string } | null>(null);
  const [place, setPlace] = useState<TipPlacement | null>(null);
  const [tick, setTick] = useState(0);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: HTMLElement | null = null;
    let hovered: HTMLElement | null = null;
    // Focus that follows a click shows nothing; only keyboard focus does, like :focus-visible.
    let pointerFocus = false;

    const hide = () => {
      clearTimeout(timer);
      if (current) describe(current, id, false);
      current = null;
      setShown(null);
    };
    const show = (el: HTMLElement) => {
      clearTimeout(timer);
      const text = el.dataset.tip?.trim();
      if (!text || !el.isConnected) return hide();
      if (current && current !== el) describe(current, id, false);
      current = el;
      // A label that already says the same thing would be read twice.
      if ((el.getAttribute("aria-label") ?? el.textContent?.trim()) !== text) describe(el, id, true);
      setShown({ el, text });
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = tipTarget(e.target);
      if (el === hovered) return;
      hovered = el;
      clearTimeout(timer);
      if (!el) return hide();
      if (el === current || e.buttons) return;
      timer = setTimeout(() => show(el), current ? 0 : TIP_DELAY_MS);
    };
    const onOut = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      hovered = null;
      hide();
    };
    const onDown = () => {
      pointerFocus = true;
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
      if (e.key === "Escape") hide();
    };
    const onScroll = () => {
      if (current && current === document.activeElement) setTick((t) => t + 1);
      else if (current) hide();
    };

    const opts = { capture: true } as const;
    document.addEventListener("pointerover", onOver, opts);
    document.addEventListener("pointerout", onOut, opts);
    document.addEventListener("pointerdown", onDown, opts);
    document.addEventListener("focusin", onFocusIn, opts);
    document.addEventListener("focusout", onFocusOut, opts);
    document.addEventListener("keydown", onKey, opts);
    document.addEventListener("input", hide, opts);
    window.addEventListener("scroll", onScroll, opts);
    window.addEventListener("resize", onScroll);
    return () => {
      clearTimeout(timer);
      if (current) describe(current, id, false);
      document.removeEventListener("pointerover", onOver, opts);
      document.removeEventListener("pointerout", onOut, opts);
      document.removeEventListener("pointerdown", onDown, opts);
      document.removeEventListener("focusin", onFocusIn, opts);
      document.removeEventListener("focusout", onFocusOut, opts);
      document.removeEventListener("keydown", onKey, opts);
      document.removeEventListener("input", hide, opts);
      window.removeEventListener("scroll", onScroll, opts);
      window.removeEventListener("resize", onScroll);
    };
  }, [id]);

  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!shown || !tip) return setPlace(null);
    const a = shown.el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    setPlace(placeTip(a, t, { width: window.innerWidth, height: window.innerHeight }));
  }, [shown, tick]);

  if (!shown) return null;
  return createPortal(
    <div ref={tipRef} id={id} role="tooltip" className="tooltip" data-side={place?.side}
      style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: "hidden" }}>
      {shown.text}
    </div>,
    document.body,
  );
}
