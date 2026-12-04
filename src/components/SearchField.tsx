import { startTransition, useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";

interface Props {
  value: string;
  onValue: (v: string) => void;
  onEnter: (back: boolean) => void;
  inputRef?: Ref<HTMLInputElement>;
  // Called before the first character of a new search goes up.
  onStart?: () => void;
  placeholder?: string;
  tip?: string;
}

// The box keeps what was typed itself and hands it up after the keystroke has painted, in a transition: filtering the
// board (tiles hiding, rows built for tiles that come into view) never holds a typed character back, and keys typed
// faster than the board keeps up go up as one.
export function SearchField({ value, onValue, onEnter, inputRef, onStart, placeholder, tip }: Props) {
  const [draft, setDraft] = useState(value);
  // Values sent up that haven't come back yet; one coming back is ours, anything else was set from outside (a clear).
  const sent = useRef<string[]>([]);
  // What a keystroke typed, waiting for its paint before it goes up.
  const later = useRef<{ frame: number; timer?: ReturnType<typeof setTimeout>; v: string } | null>(null);
  const up = useRef({ value, onValue });
  up.current = { value, onValue };
  const cancel = () => {
    if (!later.current) return;
    cancelAnimationFrame(later.current.frame);
    clearTimeout(later.current.timer);
    later.current = null;
  };
  useEffect(() => cancel, []);
  useLayoutEffect(() => {
    const i = sent.current.indexOf(value);
    if (i >= 0) {
      sent.current.splice(0, i + 1);
      return;
    }
    sent.current = [];
    cancel();
    setDraft(value);
  }, [value]);

  const flush = () => {
    const pending = later.current;
    if (!pending) return;
    cancel();
    if (pending.v === up.current.value && !sent.current.length) return;
    sent.current.push(pending.v);
    startTransition(() => up.current.onValue(pending.v));
  };
  const send = (v: string) => {
    if (!draft && v) onStart?.();
    setDraft(v);
    cancel();
    const pending: NonNullable<typeof later.current> = { v, frame: 0 };
    pending.frame = requestAnimationFrame(() => (pending.timer = setTimeout(flush, 0)));
    later.current = pending;
  };

  return (
    <input
      id="q" ref={inputRef} type="search" placeholder={placeholder} data-tip={tip}
      value={draft} onChange={(e) => send(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          flush();
          onEnter(e.shiftKey);
        } else if (e.key === "Escape" && draft) {
          e.preventDefault();
          send("");
        }
      }}
    />
  );
}
