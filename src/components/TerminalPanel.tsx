import { useEffect, useRef, type RefObject, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { Icon } from "./Icon";
import { attachHangulIme } from "../lib/hangulIme";
import {
  ackTerminal, clampHeight, closeTerminal, isTerminalToggle, openTerminal, resizeTerminal, writeTerminal, TERMINAL_ATTR, TERM_MIN_H, XTERM_THEME,
  type TermState, type TermTab,
} from "../lib/terminal";

const FIT_DEBOUNCE_MS = 60;
const DRAG_FIT_MS = 100;
const HEIGHT_STEP = 24;

const monoFont = () =>
  (typeof getComputedStyle === "function" && getComputedStyle(document.documentElement).getPropertyValue("--mono").trim()) ||
  "SF Mono, ui-monospace, Menlo, monospace";

interface ViewProps {
  tab: TermTab;
  visible: boolean;
  onDismiss: (key: number) => void;
  dragging: RefObject<boolean>;
  fits: Map<number, () => void>;
}

function TerminalView({ tab, visible, onDismiss, dragging, fits }: ViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<{ term: Terminal; fit: () => void } | null>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;

  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({
      fontFamily: monoFont(),
      fontSize: 13,
      theme: XTERM_THEME,
      cursorBlink: true,
      scrollback: 5000,
      macOptionIsMeta: true,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon((_e, uri) => { openUrl(uri).catch(() => {}); }));
    term.open(el);
    // A hidden panel measures 0×0; fitting then would shrink the shell to its minimum.
    const fit = () => {
      if (!el.offsetWidth || !el.offsetHeight) return;
      try {
        fitAddon.fit();
      } catch {
        // Renderer not ready yet; the next resize fits.
      }
    };
    fit();
    live.current = { term, fit };

    let id: string | null = null;
    let disposed = false;
    let exited = false;
    // Keys typed while the session is still opening are sent once it is open instead of being dropped.
    let early = "";
    let unacked = 0;
    let ackQueued = false;
    const flushAcks = () => {
      ackQueued = false;
      if (!id || disposed || !unacked) return;
      ackTerminal(id, unacked).catch(() => {});
      unacked = 0;
    };
    // Acked only once xterm has parsed the chunk, so a flood of output waits for the renderer instead of piling up.
    const drawn = () => {
      unacked++;
      if (!ackQueued) {
        ackQueued = true;
        queueMicrotask(flushAcks);
      }
    };

    term.attachCustomKeyEventHandler((e) => {
      // Let the toggle reach the app; xterm would otherwise send it to the shell as NUL.
      if (isTerminalToggle(e)) return false;
      if (e.type !== "keydown" || !e.metaKey) return true;
      const key = e.key.toLowerCase();
      if (key === "c") {
        if (term.hasSelection()) navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
        return false;
      }
      // The browser's paste event still fires and xterm pastes from it (bracketed paste included).
      if (key === "v") return false;
      return true;
    });
    term.onData((d) => {
      if (exited) dismiss.current(tab.key);
      else if (id) writeTerminal(id, d).catch(() => {});
      else early += d;
    });

    const preedit = document.createElement("span");
    preedit.className = "term-preedit";
    preedit.hidden = true;
    preedit.setAttribute("aria-hidden", "true");
    el.appendChild(preedit);
    const detachIme = attachHangulIme(el, {
      send: (text) => term.input(text, true),
      show: (text) => {
        preedit.textContent = text;
        preedit.hidden = !text;
        if (!text) return;
        const { theme, fontFamily, fontSize } = term.options;
        preedit.style.color = theme?.foreground ?? "";
        preedit.style.background = theme?.background ?? "";
        preedit.style.fontFamily = fontFamily ?? "";
        preedit.style.fontSize = fontSize ? `${fontSize}px` : "";
        // Drawn over the cursor cell, as xterm draws its own composition view.
        const screen = el.querySelector<HTMLElement>(".xterm-screen");
        if (!screen) return;
        const buf = term.buffer.active;
        const cw = screen.clientWidth / term.cols;
        const ch = screen.clientHeight / term.rows;
        const box = el.getBoundingClientRect();
        const s = screen.getBoundingClientRect();
        preedit.style.left = `${s.left - box.left + buf.cursorX * cw}px`;
        preedit.style.top = `${s.top - box.top + (buf.baseY - buf.viewportY + buf.cursorY) * ch}px`;
        preedit.style.lineHeight = preedit.style.height = `${ch}px`;
      },
    });
    term.onResize(({ cols, rows }) => {
      if (id) resizeTerminal(id, cols, rows).catch(() => {});
    });

    const opened = { cols: term.cols, rows: term.rows };
    openTerminal(tab.cwd, opened.cols, opened.rows, (ev) => {
      if (disposed) return;
      if (ev.kind === "data") term.write(ev.data, drawn);
      else {
        exited = true;
        const code = ev.code ? ` (코드 ${ev.code})` : "";
        term.write(`\r\n\x1b[2m[셸이 종료되었습니다${code} · 아무 키나 누르면 탭을 닫습니다]\x1b[0m\r\n`);
      }
    }, tab.claude ?? null).then(
      (sid) => {
        // StrictMode or a fast close can unmount before the session id arrives.
        if (disposed) {
          closeTerminal(sid).catch(() => {});
          return;
        }
        id = sid;
        flushAcks();
        if (early) writeTerminal(sid, early).catch(() => {});
        early = "";
        // A fit that ran while the session was opening never reached the pty.
        if (term.cols !== opened.cols || term.rows !== opened.rows) resizeTerminal(sid, term.cols, term.rows).catch(() => {});
      },
      (err) => {
        if (!disposed) term.write(`\x1b[31m터미널을 열지 못했습니다: ${String(err)}\x1b[0m\r\n`);
      },
    );

    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastFit = 0;
    const fitNow = () => {
      clearTimeout(timer);
      timer = undefined;
      lastFit = performance.now();
      fit();
    };
    fits.set(tab.key, fitNow);
    // While the panel edge is dragged the shell reflows at most every DRAG_FIT_MS; the drop fits once more.
    const ro = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
        if (!dragging.current) {
          clearTimeout(timer);
          timer = setTimeout(fitNow, FIT_DEBOUNCE_MS);
        } else if (timer === undefined) {
          timer = setTimeout(fitNow, Math.max(0, lastFit + DRAG_FIT_MS - performance.now()));
        }
      })
      : null;
    ro?.observe(el);

    return () => {
      disposed = true;
      clearTimeout(timer);
      if (fits.get(tab.key) === fitNow) fits.delete(tab.key);
      ro?.disconnect();
      detachIme();
      if (id) closeTerminal(id).catch(() => {});
      live.current = null;
      term.dispose();
    };
  }, []);

  useEffect(() => {
    if (!visible || !live.current) return;
    live.current.fit();
    live.current.term.focus();
  }, [visible]);

  return <div ref={host} className="term-host" {...{ [TERMINAL_ATTR]: "" }} />;
}

interface PanelProps {
  state: TermState;
  height: number;
  onHeight: (h: number) => void;
  onSelect: (key: number) => void;
  onClose: (key: number) => void;
  onNew: () => void;
  onHide: () => void;
}

export function TerminalPanel({ state, height, onHeight, onSelect, onClose, onNew, onHide }: PanelProps) {
  const { tabs, active, shown } = state;
  const tablist = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const fits = useRef(new Map<number, () => void>()).current;

  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);

  // The drag writes the height straight to the DOM each frame; React state and storage change once, on release.
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    endDrag.current?.();
    const handle = e.currentTarget;
    const panel = handle.parentElement!;
    const app = handle.closest<HTMLElement>(".app");
    handle.setPointerCapture?.(e.pointerId);
    const startY = e.clientY;
    const startH = height;
    let h = startH;
    let moved = false;
    let frame = 0;
    const paint = () => {
      frame = 0;
      panel.style.height = `${h}px`;
      app?.style.setProperty("--term-h", `${h}px`);
      handle.setAttribute("aria-valuenow", String(h));
    };
    const move = (ev: PointerEvent) => {
      h = clampHeight(startH + startY - ev.clientY, window.innerHeight);
      if (h !== startH) moved = true;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const stop = () => {
      endDrag.current = null;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      handle.removeEventListener("lostpointercapture", up);
      document.body.classList.remove("term-resizing");
      dragging.current = false;
      cancelAnimationFrame(frame);
    };
    // Also ends on lostpointercapture: hiding the panel mid-drag sends pointerup elsewhere.
    function up() {
      stop();
      paint();
      if (moved && active !== null) fits.get(active)?.();
      if (h !== startH) onHeight(h);
    }
    endDrag.current = stop;
    dragging.current = true;
    document.body.classList.add("term-resizing");
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
    handle.addEventListener("lostpointercapture", up);
  };

  const resizeKey = (e: ReactKeyboardEvent) => {
    const dir = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    onHeight(clampHeight(height + dir * HEIGHT_STEP, window.innerHeight));
  };

  const tabKey = (e: ReactKeyboardEvent, i: number) => {
    if (e.key === "Delete") {
      e.preventDefault();
      onClose(tabs[i].key);
      return;
    }
    const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!dir || !tabs.length) return;
    e.preventDefault();
    const next = tabs[(i + dir + tabs.length) % tabs.length];
    onSelect(next.key);
    tablist.current?.querySelector<HTMLElement>(`[data-tab="${next.key}"]`)?.focus();
  };

  return (
    <section className="term-panel" aria-label="터미널" hidden={!shown} style={{ height }}>
      <div className="term-resize" role="separator" aria-orientation="horizontal" aria-label="터미널 높이 조절" tabIndex={0}
        aria-valuenow={height} aria-valuemin={TERM_MIN_H} data-tip="끌어서 높이 조절 · ↑ ↓"
        onPointerDown={startResize} onKeyDown={resizeKey} />
      <div className="term-bar">
        <div ref={tablist} role="tablist" aria-label="터미널 탭" className="term-tabs">
          {tabs.map((t, i) => (
            // A tablist may only own tabs: the X is mouse-only and keyboard users close the focused tab with Delete.
            <div key={t.key} role="presentation" className={`term-tab${t.key === active ? " on" : ""}`}>
              <button role="tab" id={`term-tab-${t.key}`} data-tab={t.key} aria-selected={t.key === active} aria-controls={`term-panel-${t.key}`}
                aria-keyshortcuts="Delete" tabIndex={t.key === active ? 0 : -1} className="term-tab-label trunc" data-tip={`${t.cwd ?? "홈 폴더"} · Delete로 닫기`}
                onClick={() => onSelect(t.key)} onKeyDown={(e) => tabKey(e, i)}>
                {t.title}
              </button>
              <span className="icon-btn sm term-tab-close" aria-hidden="true" data-tip="닫기 (셸 종료)" data-close={t.key} onClick={() => onClose(t.key)}>
                <Icon name="close" size={12} />
              </span>
            </div>
          ))}
        </div>
        <button className="icon-btn" aria-label="새 터미널" data-tip="새 터미널" onClick={onNew}><Icon name="plus" size={14} /></button>
        <span className="grow" />
        <button className="icon-btn" aria-label="터미널 패널 숨기기" data-tip="숨기기 (⌃`) · 셸은 계속 실행됩니다" onClick={onHide}><Icon name="down" size={14} /></button>
      </div>
      {tabs.map((t) => (
        <div key={t.key} role="tabpanel" id={`term-panel-${t.key}`} aria-labelledby={`term-tab-${t.key}`} className="term-body" hidden={t.key !== active}>
          <TerminalView tab={t} visible={shown && t.key === active} onDismiss={onClose} dragging={dragging} fits={fits} />
        </div>
      ))}
    </section>
  );
}
