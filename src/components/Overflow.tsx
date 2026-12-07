import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Props {
  label: string;
  tip: string;
  className: string;
  trigger: ReactNode;
  children: ReactNode;
}

// A button that opens the controls that did not fit beside it. They stay the same controls (same handlers, tooltips and
// keyboard behavior), shown in a panel under the button; using one closes the panel and hands focus back to the button
// unless it moved focus itself.
export function Overflow({ label, tip, className, trigger, children }: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus({ preventScroll: true });
  };
  // A used control may send focus on itself (an editor's input, now or in a frame); only focus left nowhere comes back.
  const closeUsed = () => {
    setOpen(false);
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || !at.isConnected) btn.current?.focus({ preventScroll: true });
    });
  };

  const focusable = () => [...(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled), select, input") ?? [])];

  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const r = btn.current!.getBoundingClientRect();
    setPos({ top: Math.round(r.bottom + 6), right: Math.max(8, Math.round(window.innerWidth - r.right)) });
  }, [open]);
  // Only once placed: a control in the still hidden panel cannot take focus.
  const placed = !!pos;
  useLayoutEffect(() => {
    if (placed) focusable()[0]?.focus({ preventScroll: true });
  }, [placed]);

  // Fixed to where the button was: once the button moves (the board scrolls, the window resizes) the panel goes.
  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && panel.current?.contains(e.target))) setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return (
    <>
      <button ref={btn} className={className} aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
        data-tip={tip} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !open) return;
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }}>
        {trigger}
      </button>
      {open && createPortal(
        <>
          <button className="scrim-clear" aria-label={`${label} 닫기`} tabIndex={-1} onClick={() => close(false)} />
          <div id={id} ref={panel} role="group" aria-label={label} className="overflow-panel" style={pos ?? { visibility: "hidden" }}
            onKeyDown={(e) => {
              // The panel sits at the end of the page, so Tab past either end goes back to the button instead.
              const list = focusable();
              const edge = e.shiftKey ? list[0] : list[list.length - 1];
              if (e.key !== "Escape" && !(e.key === "Tab" && document.activeElement === edge)) return;
              e.preventDefault();
              e.stopPropagation();
              close(true);
            }}
            onClick={(e) => {
              if ((e.target as Element).closest("button")) closeUsed();
            }}
            onChange={closeUsed}
            onBlur={(e) => {
              const to = e.relatedTarget;
              if (to instanceof Node && !panel.current?.contains(to) && to !== btn.current) setOpen(false);
            }}>
            {children}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
