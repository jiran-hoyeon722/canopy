import { Channel, invoke } from "@tauri-apps/api/core";

export type TermEvent = { kind: "data"; data: string } | { kind: "exit"; code: number | null };

/** Starts claude in the tab's shell: plain (to log in), or on a saved diagram, whose prompt the backend writes. */
export type ClaudeLaunch = { kind: "login" } | { kind: "refine"; id: string };

export const openTerminal = (cwd: string | null, cols: number, rows: number, onEvent: (e: TermEvent) => void, claude: ClaudeLaunch | null = null) => {
  const channel = new Channel<TermEvent>();
  channel.onmessage = onEvent;
  return invoke<string>("terminal_open", { cwd, cols, rows, onEvent: channel, claude });
};
export const writeTerminal = (id: string, data: string) => invoke<void>("terminal_write", { id, data });
export const resizeTerminal = (id: string, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows });
// Tells the backend the webview has drawn `count` more output messages, so it may send that many again.
export const ackTerminal = (id: string, count: number) => invoke<void>("terminal_ack", { id, count });
export const closeTerminal = (id: string) => invoke<void>("terminal_close", { id });

export interface TermTab {
  key: number;
  // null opens in the home folder.
  cwd: string | null;
  title: string;
  claude?: ClaudeLaunch;
}

export interface TermState {
  tabs: TermTab[];
  active: number | null;
  shown: boolean;
  // Where the + button opens: the last repo a terminal was opened for.
  lastCwd: string | null;
  seq: number;
}

export const EMPTY_TERMS: TermState = { tabs: [], active: null, shown: false, lastCwd: null, seq: 0 };

export const folderTitle = (cwd: string | null) => (cwd ? cwd.replace(/\/+$/, "").split("/").pop() || "/" : "~");

export function addTab(s: TermState, cwd: string | null, title = folderTitle(cwd), claude?: ClaudeLaunch): TermState {
  const key = s.seq + 1;
  return { tabs: [...s.tabs, { key, cwd, title, ...(claude ? { claude } : {}) }], active: key, shown: true, lastCwd: cwd ?? s.lastCwd, seq: key };
}

// Closing the active tab activates its right neighbour (or the left one at the end); the last tab hides the panel.
export function removeTab(s: TermState, key: number): TermState {
  const i = s.tabs.findIndex((t) => t.key === key);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t.key !== key);
  const active = s.active !== key ? s.active : (tabs[i] ?? tabs[i - 1])?.key ?? null;
  return { ...s, tabs, active, shown: s.shown && tabs.length > 0 };
}

// With no tab yet, showing the panel starts one so it never opens empty.
export function togglePanel(s: TermState): TermState {
  if (s.shown) return { ...s, shown: false };
  return s.tabs.length ? { ...s, shown: true } : addTab(s, s.lastCwd);
}

export const TERM_MIN_H = 120;
export const TERM_DEFAULT_H = 280;

export const clampHeight = (h: number, viewport: number) => Math.round(Math.max(TERM_MIN_H, Math.min(h, viewport - 160)));

export const normalizeHeight = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= TERM_MIN_H ? v : TERM_DEFAULT_H);

// Ctrl+` (Backquote by physical key, so it also works on layouts where ` sits elsewhere).
export const isTerminalToggle = (e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "code" | "key">) =>
  e.ctrlKey && !e.metaKey && !e.altKey && (e.code === "Backquote" || e.key === "`");

export const TERMINAL_ATTR = "data-terminal";

export const inTerminal = (t: EventTarget | null) => t instanceof Element && !!t.closest(`[${TERMINAL_ATTR}]`);

// Colours from the app's own palette (styles.css) so the shell output looks like the rest of the board.
export const XTERM_THEME = {
  background: "#111318",
  foreground: "#e6e8ec",
  cursor: "#7aa2ff",
  cursorAccent: "#111318",
  selectionBackground: "#3b5ba880",
  black: "#22262e",
  red: "#ff8a80",
  green: "#8be0ae",
  yellow: "#e5c07b",
  blue: "#7aa2ff",
  magenta: "#b9a3ff",
  cyan: "#4fd1a5",
  white: "#c9ced6",
  brightBlack: "#8b93a1",
  brightRed: "#ffa39c",
  brightGreen: "#a8f0c6",
  brightYellow: "#f2d29b",
  brightBlue: "#a9c1ff",
  brightMagenta: "#d0c2ff",
  brightCyan: "#7fe3c3",
  brightWhite: "#ffffff",
};
