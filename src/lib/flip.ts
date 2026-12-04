// Tiles moving between grid slots slide there (FLIP: measure, change the layout, play the difference back as a transform)
// instead of a View Transition, which swaps the page for a frozen snapshot and jumps when a second one interrupts it.
export const EASE_STD = "cubic-bezier(0.2, 0, 0, 1)";
export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
// --ease-in and --dur-fast in styles.css, for tiles fading out or back in around a layout change.
export const EASE_IN = "cubic-bezier(0.3, 0, 0.8, 0.15)";
// --dur-instant: hover/press feedback and the tooltip fading out.
export const INSTANT_MS = 100;
export const FAST_MS = 150;
export const FLIP_MS = 220;
export const SETTLE_MS = 200;
const FLIP_ID = "flip";

export const reducedMotion = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
let armedUntil = 0;
let holds = 0;

// The next layout changes within `ms` animate: a React commit lands a frame or so after the call that caused it.
export function armFlip(ms = 500) {
  armedUntil = Math.max(armedUntil, now() + ms);
}

// Keeps layout changes animating for the length of a gesture; call the returned function once when it ends.
export function holdFlip(): () => void {
  holds++;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    holds--;
    armFlip();
  };
}

export const flipArmed = () => (holds > 0 || now() < armedUntil) && !reducedMotion();

export function resetFlip() {
  armedUntil = 0;
  holds = 0;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

// Where the layout puts `el` in viewport coordinates, ignoring any transform an animation has on it. Offsets are whole
// pixels, so this can be up to half a pixel off a fractional layout.
export function layoutRect(el: HTMLElement, parentBox?: Box): Box {
  const parent = el.parentElement;
  if (!parent) return el.getBoundingClientRect();
  const p = parentBox ?? parent.getBoundingClientRect();
  const own = el.offsetParent === parent;
  const x = own ? el.offsetLeft + parent.clientLeft : el.offsetLeft - parent.offsetLeft;
  const y = own ? el.offsetTop + parent.clientTop : el.offsetTop - parent.offsetTop;
  return { left: p.left + x, top: p.top + y, width: el.offsetWidth, height: el.offsetHeight };
}

// Where each element is seen now, running animations included, so an interrupted slide continues from where it is.
export function measure(els: HTMLElement[]): Map<HTMLElement, Box> {
  return new Map(els.map((el) => [el, el.getBoundingClientRect()]));
}

// The elements whose box crosses `view` (the board's scroller), measured as in `measure`; the rest are left alone.
export function measureSeen(els: HTMLElement[], view: { top: number; bottom: number }): Map<HTMLElement, Box> {
  const seen = new Map<HTMLElement, Box>();
  for (const el of els) {
    const b = el.getBoundingClientRect();
    if (b.height > 0 && b.top < view.bottom && b.top + b.height > view.top) seen.set(el, b);
  }
  return seen;
}

const canAnimate = (el: HTMLElement) => typeof el.animate === "function";
const fades = new WeakMap<HTMLElement, Animation>();

// Fades `el` out or back in from the opacity it shows now, so reversing a fade halfway continues instead of jumping.
// `done` runs only if the fade finishes; a later fade on the same element cancels it.
export function playFade(el: HTMLElement, to: 0 | 1, done?: () => void) {
  if (!canAnimate(el)) return void done?.();
  const run = fades.get(el);
  const from = run && run.playState === "running" ? getComputedStyle(el).opacity : String(1 - to);
  run?.cancel();
  // Back in, up to the tile's own resting opacity (a seen tile rests dimmed).
  const rest = to ? getComputedStyle(el).opacity : "0";
  const anim = el.animate([{ opacity: from }, { opacity: rest }], { duration: FAST_MS, easing: to ? EASE_OUT : EASE_IN, fill: to ? "none" : "forwards" });
  fades.set(el, anim);
  anim.onfinish = () => {
    if (fades.get(el) !== anim) return;
    fades.delete(el);
    done?.();
    // Held at 0 only until `done` has hidden the element some other way.
    if (!to) anim.cancel();
  };
}

export function stopFade(el: HTMLElement) {
  fades.get(el)?.cancel();
  fades.delete(el);
}
// Where each element's running slide ends, as layout offsets (scroll-independent).
const heading = new WeakMap<HTMLElement, { x: number; y: number; anim: Animation }>();

// Drops `el` at its layout slot, for a caller that has measured it already and is about to scroll to it: a running
// slide's transform would otherwise count as where it is.
export function stopFlip(el: HTMLElement) {
  heading.get(el)?.anim.cancel();
  heading.delete(el);
}

// Holds `el`'s running slide where it is now, for a caller that has just measured it and plays its own slide from that
// box once its change commits; otherwise the slide would move on meanwhile and the new one would start behind it.
export function freezeFlip(el: HTMLElement) {
  const run = heading.get(el);
  if (!run || run.anim.playState !== "running") return;
  const t = run.anim.currentTime;
  run.anim.pause();
  // pause() alone takes hold on the next frame, a frame further along than what was just measured.
  run.anim.currentTime = t;
}

// Plays each element from its `first` box to wherever the layout now puts it. Reads all boxes before writing any.
// An element already sliding to the slot it still has keeps going instead of starting over.
export function playFlip(els: HTMLElement[], first: Map<HTMLElement, Box>, opts: { duration?: number; skip?: HTMLElement } = {}) {
  const moving = els.filter((el) => first.has(el) && el !== opts.skip && canAnimate(el));
  if (!moving.length) return;
  const parentBox = moving[0].parentElement?.getBoundingClientRect();
  const last = moving.map((el) => layoutRect(el, el.parentElement === moving[0].parentElement ? parentBox : undefined));
  const offs = moving.map((el) => ({ x: el.offsetLeft, y: el.offsetTop }));
  const viewH = typeof window === "undefined" ? Infinity : window.innerHeight;
  const seen = (b: Box) => b.top + b.height > -viewH * 0.5 && b.top < viewH * 1.5;
  moving.forEach((el, i) => {
    const run = heading.get(el);
    const live = run && run.anim.playState === "running";
    if (live && run.x === offs[i].x && run.y === offs[i].y) return;
    const f = first.get(el)!;
    const dx = f.left - last[i].left;
    const dy = f.top - last[i].top;
    run?.anim.cancel();
    heading.delete(el);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    // Tiles that start and end far off screen just move; nobody would see the slide.
    if (!seen(f) && !seen(last[i])) return;
    const anim = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
      duration: opts.duration ?? FLIP_MS,
      easing: EASE_STD,
    });
    anim.id = FLIP_ID;
    heading.set(el, { ...offs[i], anim });
  });
}
