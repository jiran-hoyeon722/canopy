// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachHangulIme } from "./hangulIme";

let host: HTMLDivElement;
let ta: HTMLTextAreaElement;
let sent: string[];
let shown: string;
let xterm: string[];
let detach: () => void;

beforeEach(() => {
  host = document.createElement("div");
  ta = document.createElement("textarea");
  host.appendChild(ta);
  document.body.appendChild(host);
  sent = [];
  shown = "";
  xterm = [];
  // Stands in for xterm's own listeners on its textarea.
  for (const t of ["keydown", "input"]) ta.addEventListener(t, (e) => xterm.push(`${t}:${(e as KeyboardEvent).key ?? (e as InputEvent).data}`));
  detach = attachHangulIme(host, { send: (t) => sent.push(t), show: (t) => (shown = t) });
});
afterEach(() => {
  detach();
  host.remove();
});

const input = (inputType: string, data: string | null) =>
  ta.dispatchEvent(new InputEvent("input", { inputType, data, bubbles: true }));
const key = (k: string, keyCode: number) => ta.dispatchEvent(new KeyboardEvent("keydown", { key: k, keyCode, bubbles: true }));

// What WebKit's 2-set Korean IME emits, in its order: the text change first, then a keydown with keyCode 229.
const ime = (jamo: string, change: () => void) => {
  change();
  key(jamo, 229);
};

describe("attachHangulIme", () => {
  it("sends whole syllables, not the first jamo of each", () => {
    ime("ㅇ", () => input("insertText", "ㅇ"));
    ime("ㅏ", () => input("insertReplacementText", "아"));
    ime("ㄴ", () => input("insertReplacementText", "안"));
    expect(sent).toEqual([]);
    expect(shown).toBe("안");
    ime("ㄴ", () => input("insertText", "ㄴ"));
    expect(sent).toEqual(["안"]);
    ime("ㅕ", () => input("insertReplacementText", "녀"));
    ime("ㅇ", () => input("insertReplacementText", "녕"));
    key(" ", 32);
    expect(sent).toEqual(["안", "녕"]);
    expect(shown).toBe("");
    // xterm never saw the IME's events, only the Space it turns into a keystroke itself.
    expect(xterm).toEqual(["keydown: "]);
  });

  it("Backspace consumed by the IME edits the held syllable; on an empty one it deletes in the shell", () => {
    ime("ㄷ", () => input("insertText", "ㄷ"));
    ime("ㅏ", () => input("insertReplacementText", "다"));
    ime("Backspace", () => input("insertReplacementText", "ㄷ"));
    ime("Backspace", () => input("deleteContentBackward", null));
    expect(sent).toEqual([]);
    expect(shown).toBe("");
    ime("Backspace", () => input("deleteContentBackward", null));
    expect(sent).toEqual(["\x7f"]);
  });

  it("Shift for a double consonant does not cut the syllable; Enter, blur and other keys commit it first", () => {
    ime("ㅇ", () => input("insertText", "ㅇ"));
    ime("ㅣ", () => input("insertReplacementText", "이"));
    key("Shift", 16);
    ime("ㅆ", () => input("insertReplacementText", "있"));
    expect(sent).toEqual([]);
    key("Enter", 13);
    expect(sent).toEqual(["있"]);
    expect(xterm).toEqual(["keydown:Shift", "keydown:Enter"]);

    ime("ㄱ", () => input("insertText", "ㄱ"));
    ta.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(sent).toEqual(["있", "ㄱ"]);
  });

  it("leaves Latin text and real composition events to xterm", () => {
    key("a", 65);
    input("insertText", "a");
    // A rewrite of text that was already sent is not resent.
    input("insertReplacementText", "아");
    ta.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    key("k", 229);
    input("insertText", "か");
    ta.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(sent).toEqual([]);
    expect(xterm).toEqual(["keydown:a", "input:a", "keydown:k", "input:か"]);
  });
});
