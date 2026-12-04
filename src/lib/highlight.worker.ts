import { createHighlighterCore, type HighlighterCore, type ThemeRegistrationAny } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { LANG_LOADERS, THEME_LOADERS } from "./shikiLoaders";
import { packTokens, readableColor } from "./tokens";
import type { HighlightRequest, HighlightResponse } from "./highlight";

let core: Promise<HighlighterCore> | null = null;
const getCore = () =>
  (core ??= createHighlighterCore({ themes: [], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) }));

// VS Code's Dark Modern changes only the editor chrome of Dark+; its token colors are Dark+'s.
async function builtin(id: string): Promise<ThemeRegistrationAny> {
  if (id === "dark-modern") {
    const plus = (await THEME_LOADERS["dark-plus"]()).default as ThemeRegistrationAny;
    return { ...plus, name: "dark-modern", displayName: "Dark Modern", colors: { ...plus.colors, "editor.background": "#1F1F1F", "editor.foreground": "#CCCCCC" } };
  }
  const load = THEME_LOADERS[id];
  if (!load) throw new Error(`unknown theme ${id}`);
  return { ...((await load()).default as ThemeRegistrationAny), name: id };
}

async function handle(req: HighlightRequest): Promise<HighlightResponse> {
  const h = await getCore();
  const name = req.theme.kind === "builtin" ? req.theme.id : req.theme.name;
  if (!h.getLoadedThemes().includes(name)) {
    await h.loadTheme(req.theme.kind === "builtin" ? await builtin(req.theme.id) : ({ ...req.theme.theme, name } as ThemeRegistrationAny));
  }
  const loader = LANG_LOADERS[req.lang];
  if (!loader) return { id: req.id, ok: false, docs: [], fg: "" };
  if (!h.getLoadedLanguages().includes(req.lang)) await h.loadLanguage(loader() as never);

  const theme = h.getTheme(name);
  const fg = readableColor(theme.fg, req.bg);
  const fix = new Map<string, string>();
  const color = (c: string | undefined) => {
    if (!c) return fg;
    let v = fix.get(c);
    if (v === undefined) fix.set(c, (v = readableColor(c, req.bg)));
    return v;
  };
  const docs = req.docs.map((doc) => {
    if (!doc) return null;
    const { tokens } = h.codeToTokens(doc.code, { lang: req.lang, theme: name, tokenizeMaxLineLength: 2000, tokenizeTimeLimit: 500 });
    return packTokens(doc.want.map((i) => (tokens[i] ?? []).map((t) => ({ length: t.content.length, color: color(t.color), style: t.fontStyle && t.fontStyle > 0 ? t.fontStyle : 0 }))));
  });
  return { id: req.id, ok: true, docs, fg };
}

const port = self as unknown as Worker;

port.onmessage = (e: MessageEvent<HighlightRequest>) => {
  handle(e.data).then(
    (res) => port.postMessage(res, res.docs.flatMap((d) => (d ? [d.data.buffer as ArrayBuffer, d.offsets.buffer as ArrayBuffer] : []))),
    (err) => port.postMessage({ id: e.data.id, ok: false, docs: [], fg: "", error: String(err) } satisfies HighlightResponse),
  );
};
