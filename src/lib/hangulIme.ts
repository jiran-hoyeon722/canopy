// WebKit's Korean IME on macOS fires no composition events: it inserts a syllable's first jamo as plain text and then
// rewrites that syllable in place (insertReplacementText) as more keys arrive. xterm only knows composition events, so
// it sent the bare first jamo and dropped every rewrite: "안녕" reached the shell as "ㅇㄴ".
// This holds the syllable back until it is final, the way a native terminal treats marked text.

const HANGUL = /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-퟿]/;
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS"]);
const IME_KEY = 229;

export interface HangulImeHooks {
  send: (text: string) => void;
  show: (pending: string) => void;
}

/** Listens in the capture phase on an ancestor of xterm's textarea, so it runs before xterm's own listeners. */
export function attachHangulIme(host: HTMLElement, { send, show }: HangulImeHooks) {
  let pending = "";
  // Real composition events (Japanese, Chinese, dead keys) are left to xterm.
  let composing = false;

  const set = (text: string) => {
    pending = text;
    show(text);
  };
  const flush = () => {
    if (!pending) return;
    const text = pending;
    set("");
    send(text);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (composing || e.isComposing) return;
    // The IME owns this key; xterm would otherwise diff the textarea and send the half-built syllable.
    if (e.keyCode === IME_KEY) {
      e.stopPropagation();
      return;
    }
    if (MODIFIERS.has(e.key)) return;
    // Space, Enter, Backspace, arrows, shortcuts: the syllable is final and must reach the shell before the key does.
    flush();
  };

  const onInput = (ev: Event) => {
    const e = ev as InputEvent;
    if (composing || e.isComposing) return;
    const data = e.data ?? "";
    if (e.inputType === "insertText" && HANGUL.test(data)) {
      flush();
      set(data);
    } else if (e.inputType === "insertReplacementText") {
      // With nothing held back the IME is rewriting text that was already sent; resending it would duplicate it.
      if (pending) set(data);
    } else if (e.inputType === "deleteContentBackward") {
      // Only fires when the IME consumed Backspace; xterm cancels the keydown of a plain one before any input event.
      if (pending) set(pending.slice(0, -1));
      else send("\x7f");
    } else return;
    e.stopPropagation();
  };

  const onCompositionStart = () => {
    flush();
    composing = true;
  };
  const onCompositionEnd = () => {
    composing = false;
  };

  const opts = { capture: true } as const;
  host.addEventListener("keydown", onKeyDown, opts);
  host.addEventListener("input", onInput, opts);
  host.addEventListener("compositionstart", onCompositionStart, opts);
  host.addEventListener("compositionend", onCompositionEnd, opts);
  host.addEventListener("focusout", flush, opts);
  return () => {
    host.removeEventListener("keydown", onKeyDown, opts);
    host.removeEventListener("input", onInput, opts);
    host.removeEventListener("compositionstart", onCompositionStart, opts);
    host.removeEventListener("compositionend", onCompositionEnd, opts);
    host.removeEventListener("focusout", flush, opts);
  };
}
