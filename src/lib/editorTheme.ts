import { useSyncExternalStore } from "react";
import { editorTheme, type EditorApp, type EditorTheme } from "./git";
import type { ThemeSpec } from "./highlight";
import { hashText } from "./tokens";

export const BUILTIN_THEMES = [
  { id: "dark-modern", label: "Dark Modern" },
  { id: "dark-plus", label: "Dark+" },
  { id: "github-dark", label: "GitHub Dark" },
  { id: "one-dark-pro", label: "One Dark Pro" },
  { id: "monokai", label: "Monokai" },
] as const;

export type BuiltinTheme = (typeof BUILTIN_THEMES)[number]["id"];
export type ThemeChoice = EditorApp | BuiltinTheme;
export const FALLBACK_THEME: BuiltinTheme = "dark-modern";

export const APP_NAMES: Record<EditorApp, string> = { code: "VS Code", cursor: "Cursor" };

const isBuiltin = (v: unknown): v is BuiltinTheme => BUILTIN_THEMES.some((t) => t.id === v);

export const normalizeChoice = (v: unknown): ThemeChoice | null => (v === "code" || v === "cursor" || isBuiltin(v) ? v : null);

// Undecided, the diff follows an installed editor: VS Code first, then Cursor, else the built-in Dark Modern.
export function autoChoice(editors: Editors): ThemeChoice {
  if (editors.code?.installed) return "code";
  if (editors.cursor?.installed) return "cursor";
  return FALLBACK_THEME;
}

export interface ActiveTheme {
  key: string;
  spec: ThemeSpec;
  label: string;
  // Shown under the setting when the editor's theme could not be used as is.
  note: string | null;
}

const builtinTheme = (id: BuiltinTheme, note: string | null = null): ActiveTheme => ({
  key: `builtin:${id}`,
  spec: { kind: "builtin", id },
  label: BUILTIN_THEMES.find((t) => t.id === id)!.label,
  note,
});

export function activeTheme(choice: ThemeChoice, editors: Editors): ActiveTheme {
  if (isBuiltin(choice)) return builtinTheme(choice);
  const app = APP_NAMES[choice];
  const found = editors[choice];
  const fallback = BUILTIN_THEMES.find((t) => t.id === FALLBACK_THEME)!.label;
  if (!found) return builtinTheme(FALLBACK_THEME, `${app} 설정을 읽지 못해 ${fallback} 테마를 씁니다`);
  if (!found.theme) {
    const why = !found.installed ? `${app}가 설치되어 있지 않아` : found.problem ? `${found.problem}.` : `${app} 테마를 찾지 못해`;
    return builtinTheme(FALLBACK_THEME, `${why} ${fallback} 테마를 씁니다`);
  }
  const json = JSON.stringify(found.theme);
  const name = `${choice}:${hashText(json)}`;
  return { key: name, spec: { kind: "raw", name, theme: found.theme }, label: `${app} · ${found.label ?? found.setting ?? "테마"}`, note: found.problem };
}

export interface EditorFont {
  family: string;
  size: number | null;
  features: string;
}

// From editor.fontFamily / fontSize / fontLigatures; the app's monospace stack stays behind it for missing glyphs.
export function editorFont(t: EditorTheme | null | undefined): EditorFont | null {
  if (!t || (!t.fontFamily && !t.fontSize)) return null;
  const family = (t.fontFamily ?? "").replace(/[;{}<>\\]/g, "").trim();
  const lig = t.fontLigatures;
  const features = typeof lig === "string" && lig.trim() ? lig.replace(/[;{}<>\\]/g, "") : lig === true ? '"liga" on, "calt" on' : '"liga" off, "calt" off';
  return { family: family ? `${family}, var(--mono)` : "var(--mono)", size: t.fontSize, features };
}

export interface Editors {
  code?: EditorTheme | null;
  cursor?: EditorTheme | null;
}

const THEME_KEY = "rgb.diffTheme";
const FONT_KEY = "rgb.diffEditorFont";

function readStored<T>(key: string, normalize: (v: unknown) => T): T {
  try {
    const raw = localStorage.getItem(key);
    return normalize(raw ? JSON.parse(raw) : null);
  } catch {
    return normalize(null);
  }
}

interface Snapshot {
  choice: ThemeChoice | null;
  followFont: boolean;
  editors: Editors;
  loaded: boolean;
}

let snap: Snapshot = {
  choice: readStored(THEME_KEY, normalizeChoice),
  followFont: readStored(FONT_KEY, (v) => v !== false),
  editors: {},
  loaded: false,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<Snapshot>) => {
  snap = { ...snap, ...patch };
  for (const l of listeners) l();
};

let pending: Promise<void> | null = null;

const prefersDark = () => typeof window.matchMedia !== "function" || !window.matchMedia("(prefers-color-scheme: light)").matches;

/** Reads both editors' settings and theme files again (the settings page calls this each time it opens). */
export function refreshEditors(): Promise<void> {
  const dark = prefersDark();
  const read = (app: EditorApp) => editorTheme(app, dark).catch(() => null);
  const run = Promise.all([read("code"), read("cursor")]).then(([code, cursor]) => {
    set({ editors: { code, cursor }, loaded: true });
    if (pending === run) pending = null;
  });
  pending = run;
  return run;
}

export function ensureEditors() {
  if (!snap.loaded && !pending) void refreshEditors();
}

export function setThemeChoice(choice: ThemeChoice) {
  localStorage.setItem(THEME_KEY, JSON.stringify(choice));
  set({ choice });
}

export function setFollowFont(on: boolean) {
  localStorage.setItem(FONT_KEY, JSON.stringify(on));
  set({ followFont: on });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export interface DiffAppearance {
  // What the user picked, or what "auto" turned into.
  choice: ThemeChoice;
  editors: Editors;
  loaded: boolean;
  // Null while the editor's theme is still being read: the diff stays plain until then.
  theme: ActiveTheme | null;
  followFont: boolean;
  font: EditorFont | null;
  fontSource: EditorTheme | null;
}

export function appearanceOf(s: Snapshot): DiffAppearance {
  const choice = s.choice ?? (s.loaded ? autoChoice(s.editors) : "code");
  const needsEditors = choice === "code" || choice === "cursor";
  const theme = needsEditors && !s.loaded ? null : activeTheme(choice, s.editors);
  const first: EditorApp = needsEditors ? choice : autoChoice(s.editors) === "cursor" ? "cursor" : "code";
  // The chosen editor may have no font settings (Cursor gone, say); the other editor's are the next best guess.
  const order: EditorApp[] = first === "code" ? ["code", "cursor"] : ["cursor", "code"];
  const fontSource = order.map((app) => s.editors[app]).find((t) => editorFont(t)) ?? s.editors[first] ?? null;
  return { choice, editors: s.editors, loaded: s.loaded, theme, followFont: s.followFont, font: s.followFont ? editorFont(fontSource) : null, fontSource };
}

let lastSnap: Snapshot | null = null;
let lastAppearance: DiffAppearance | null = null;
const getAppearance = () => {
  if (snap !== lastSnap) {
    lastSnap = snap;
    lastAppearance = appearanceOf(snap);
  }
  return lastAppearance!;
};

export function useDiffAppearance(): DiffAppearance {
  return useSyncExternalStore(subscribe, getAppearance);
}

/** One line for the settings page: which font the diff takes from the editor. */
export function diffFontHint(t: EditorTheme | null, on = true): string {
  if (!t?.fontFamily && !t?.fontSize) return `${t ? APP_NAMES[t.app] : "에디터"} 글꼴 설정이 없어 앱 기본 글꼴을 씁니다`;
  const first = t.fontFamily?.split(",")[0].trim().replace(/^['"]|['"]$/g, "");
  const lig = t.fontLigatures === true || (typeof t.fontLigatures === "string" && t.fontLigatures.trim()) ? "합자 켬" : "합자 끔";
  const desc = [`${APP_NAMES[t.app]}:`, first ?? "기본 글꼴", t.fontSize ? `${t.fontSize}px` : null, lig].filter(Boolean).join(" ");
  return on ? desc : `앱 기본 글꼴 사용 중 · 켜면 ${desc}`;
}
