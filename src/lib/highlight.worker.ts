import { createHighlighterCore, type GrammarState, type HighlighterCore, type ThemedToken, type ThemeRegistrationAny } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { LANG_LOADERS, THEME_LOADERS } from "./shikiLoaders";
import { embeddedLangs, packTokens, readableColor } from "./tokens";
import type { CancelRequest, HighlightRequest, HighlightResponse } from "./highlight";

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

// Grammars that embed others (Markdown fences, Vue/Svelte/Astro blocks) leave them uncolored unless they are loaded.
const EMBEDDING = new Set(["markdown", "mdx", "vue", "svelte", "astro", "html"]);

async function loadLangs(h: HighlighterCore, req: HighlightRequest) {
  const wanted = [req.lang];
  if (EMBEDDING.has(req.lang)) {
    for (const doc of req.docs) if (doc) wanted.push(...embeddedLangs(doc.code, (id) => id in LANG_LOADERS));
  }
  const loaded = h.getLoadedLanguages();
  for (const id of new Set(wanted)) {
    if (!loaded.includes(id)) await h.loadLanguage(LANG_LOADERS[id]() as never);
  }
}

const cancelled = new Set<number>();
// Lets a cancel message that arrived during tokenizing be handled before the next slice starts.
const yieldTask = () => new Promise((r) => setTimeout(r, 0));

// A file is tokenized a slice at a time, carrying the grammar state across, so a cancel stops a big file within one slice.
const SLICE_LINES = 200;

async function tokenizeDoc(h: HighlighterCore, code: string, lang: string, theme: string, id: number): Promise<ThemedToken[][] | null> {
  const lines = code.split(/\r?\n/);
  const out: ThemedToken[][] = [];
  let grammarState: GrammarState | undefined;
  for (let i = 0; i < lines.length; i += SLICE_LINES) {
    await yieldTask();
    if (cancelled.has(id)) return null;
    const res = h.codeToTokens(lines.slice(i, i + SLICE_LINES).join("\n"), { lang, theme, grammarState, tokenizeMaxLineLength: 2000, tokenizeTimeLimit: 500 });
    out.push(...res.tokens);
    grammarState = res.grammarState;
  }
  return out;
}

async function handle(req: HighlightRequest): Promise<HighlightResponse | null> {
  const h = await getCore();
  const name = req.theme.kind === "builtin" ? req.theme.id : req.theme.name;
  if (!h.getLoadedThemes().includes(name)) {
    await h.loadTheme(req.theme.kind === "builtin" ? await builtin(req.theme.id) : ({ ...req.theme.theme, name } as ThemeRegistrationAny));
  }
  if (!LANG_LOADERS[req.lang]) return { id: req.id, ok: false, docs: [], fg: "" };
  await loadLangs(h, req);

  const theme = h.getTheme(name);
  const fg = readableColor(theme.fg, req.bg);
  const fix = new Map<string, string>();
  const color = (c: string | undefined) => {
    if (!c) return fg;
    let v = fix.get(c);
    if (v === undefined) fix.set(c, (v = readableColor(c, req.bg)));
    return v;
  };
  const docs = [];
  for (const doc of req.docs) {
    if (!doc) {
      docs.push(null);
      continue;
    }
    const tokens = await tokenizeDoc(h, doc.code, req.lang, name, req.id);
    if (!tokens) return null;
    docs.push(packTokens(doc.want.map((i) => (tokens[i] ?? []).map((t) => ({ length: t.content.length, color: color(t.color), style: t.fontStyle && t.fontStyle > 0 ? t.fontStyle : 0 })))));
  }
  return { id: req.id, ok: true, docs, fg };
}

const port = self as unknown as Worker;
const queue: HighlightRequest[] = [];
let busy = false;
let current = -1;

// One job at a time, oldest first; a job cancelled while it waits is dropped without being tokenized.
async function drain() {
  if (busy) return;
  busy = true;
  await yieldTask();
  let job: HighlightRequest | undefined;
  while ((job = queue.shift())) {
    const req = job;
    if (cancelled.delete(req.id)) continue;
    current = req.id;
    try {
      const res = await handle(req);
      if (res) port.postMessage(res, res.docs.flatMap((d) => (d ? [d.data.buffer as ArrayBuffer, d.offsets.buffer as ArrayBuffer] : [])));
    } catch (err) {
      port.postMessage({ id: req.id, ok: false, docs: [], fg: "", error: String(err) } satisfies HighlightResponse);
    }
    cancelled.delete(req.id);
    current = -1;
  }
  busy = false;
}

port.onmessage = (e: MessageEvent<HighlightRequest | CancelRequest>) => {
  const msg = e.data;
  if ("cancel" in msg) {
    // Only ids still queued or running are kept, so the set never grows.
    if (msg.cancel === current || queue.some((q) => q.id === msg.cancel)) cancelled.add(msg.cancel);
    return;
  }
  queue.push(msg);
  void drain();
};
