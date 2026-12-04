import { describe, expect, it } from "vitest";
import { activeTheme, appearanceOf, autoChoice, diffFontHint, editorFont, normalizeChoice, type Editors } from "./editorTheme";
import type { EditorTheme } from "./git";

const editor = (over: Partial<EditorTheme> = {}): EditorTheme => ({
  app: "code", installed: true, setting: "Dark 2026", label: "Dark 2026", theme: { name: "Dark 2026", type: "dark", colors: {}, tokenColors: [] }, problem: null,
  fontFamily: "D2Coding ligature, Menlo, Monaco, 'Courier New', monospace", fontSize: null, fontLigatures: true, ...over,
});

describe("theme choice", () => {
  it("accepts only known choices", () => {
    expect(normalizeChoice("code")).toBe("code");
    expect(normalizeChoice("monokai")).toBe("monokai");
    expect(normalizeChoice("solarized")).toBeNull();
    expect(normalizeChoice(3)).toBeNull();
  });

  it("follows VS Code, then Cursor, then the built-in Dark Modern", () => {
    expect(autoChoice({ code: editor(), cursor: editor({ app: "cursor" }) })).toBe("code");
    expect(autoChoice({ code: editor({ installed: false }), cursor: editor({ app: "cursor" }) })).toBe("cursor");
    expect(autoChoice({ code: null, cursor: editor({ app: "cursor", installed: false }) })).toBe("dark-modern");
  });
});

describe("activeTheme", () => {
  it("uses a built-in Shiki theme as is", () => {
    const t = activeTheme("github-dark", {});
    expect(t.spec).toEqual({ kind: "builtin", id: "github-dark" });
    expect(t.note).toBeNull();
  });

  it("passes the editor's resolved theme under a name that changes with its contents", () => {
    const a = activeTheme("code", { code: editor() });
    const b = activeTheme("code", { code: editor({ theme: { name: "Dark 2026", tokenColors: [{ scope: "comment" }] } }) });
    expect(a.spec.kind).toBe("raw");
    expect(a.label).toBe("VS Code · Dark 2026");
    expect(a.key).not.toBe(b.key);
    expect(a.spec.kind === "raw" && a.spec.name).toBe(a.key);
  });

  it("falls back to Dark Modern and says why", () => {
    const missing = activeTheme("code", { code: editor({ theme: null, problem: "‘Nope’ 테마 파일을 찾지 못했습니다" }) });
    expect(missing.spec).toEqual({ kind: "builtin", id: "dark-modern" });
    expect(missing.note).toContain("Nope");
    expect(missing.note).toContain("Dark Modern");
    expect(activeTheme("cursor", { cursor: editor({ app: "cursor", installed: false, theme: null }) }).note).toContain("Cursor가 설치되어 있지 않아");
    expect(activeTheme("cursor", { cursor: null }).note).toContain("읽지 못해");
  });

  it("keeps a partial problem as a note next to the editor theme", () => {
    expect(activeTheme("code", { code: editor({ problem: "tmTheme 형식은 지원하지 않습니다" }) }).note).toContain("tmTheme");
  });
});

describe("editor font", () => {
  it("turns editor settings into CSS values", () => {
    expect(editorFont(editor())).toEqual({ family: "D2Coding ligature, Menlo, Monaco, 'Courier New', monospace, var(--mono)", size: null, features: '"liga" on, "calt" on' });
    expect(editorFont(editor({ fontLigatures: false, fontSize: 14 }))).toMatchObject({ size: 14, features: '"liga" off, "calt" off' });
    expect(editorFont(editor({ fontLigatures: "'ss01', 'calt'" }))!.features).toBe("'ss01', 'calt'");
    expect(editorFont(editor({ fontFamily: "Evil; } body { color: red" }))!.family).not.toMatch(/[;{}]/);
    expect(editorFont(editor({ fontFamily: null, fontSize: null }))).toBeNull();
    expect(editorFont(null)).toBeNull();
  });

  it("describes the font in one line", () => {
    expect(diffFontHint(editor())).toBe("VS Code: D2Coding ligature 합자 켬");
    expect(diffFontHint(editor({ fontFamily: "'Fira Code', monospace", fontSize: 13, fontLigatures: false }))).toBe("VS Code: Fira Code 13px 합자 끔");
    expect(diffFontHint(editor({ fontFamily: null }))).toContain("앱 기본 글꼴");
    expect(diffFontHint(null)).toContain("앱 기본 글꼴");
    expect(diffFontHint(editor(), false)).toBe("앱 기본 글꼴 사용 중 · 켜면 VS Code: D2Coding ligature 합자 켬");
  });
});

describe("appearanceOf", () => {
  const editors: Editors = { code: editor(), cursor: editor({ app: "cursor", installed: false, theme: null }) };

  it("waits for the editors before following one, but not for a built-in theme", () => {
    expect(appearanceOf({ choice: null, followFont: true, editors: {}, loaded: false }).theme).toBeNull();
    expect(appearanceOf({ choice: "monokai", followFont: true, editors: {}, loaded: false }).theme?.key).toBe("builtin:monokai");
  });

  it("turns no choice into the installed editor and takes the font from it", () => {
    const look = appearanceOf({ choice: null, followFont: true, editors, loaded: true });
    expect(look.choice).toBe("code");
    expect(look.theme?.label).toBe("VS Code · Dark 2026");
    expect(look.font?.family).toContain("D2Coding");
    expect(appearanceOf({ choice: null, followFont: false, editors, loaded: true }).font).toBeNull();
  });

  it("borrows the installed editor's font for a built-in theme", () => {
    expect(appearanceOf({ choice: "dark-plus", followFont: true, editors, loaded: true }).fontSource?.app).toBe("code");
  });

  it("takes the other editor's font when the chosen one has none", () => {
    const gone: Editors = { code: editor(), cursor: editor({ app: "cursor", installed: false, theme: null, fontFamily: null, fontSize: null }) };
    const look = appearanceOf({ choice: "cursor", followFont: true, editors: gone, loaded: true });
    expect(look.theme?.key).toBe("builtin:dark-modern");
    expect(look.fontSource?.app).toBe("code");
    expect(look.font?.family).toContain("D2Coding");
    const none = appearanceOf({ choice: "cursor", followFont: true, editors: { cursor: gone.cursor }, loaded: true });
    expect(none.fontSource?.app).toBe("cursor");
    expect(none.font).toBeNull();
  });
});
