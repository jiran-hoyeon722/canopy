import type { DiffLine } from "./diff";

// [text, color, fontStyle bits (1 italic, 2 bold, 4 underline, 8 strikethrough)]
export type Token = [string, string, number];

const BY_EXT: Record<string, string> = {
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  json: "json", jsonc: "jsonc", json5: "jsonc", code_workspace: "jsonc",
  md: "markdown", markdown: "markdown", mdx: "mdx",
  css: "css", scss: "scss", less: "less", html: "html", htm: "html", vue: "vue", svelte: "svelte", astro: "astro",
  rs: "rust", toml: "toml", yaml: "yaml", yml: "yaml",
  py: "python", go: "go", java: "java", kt: "kotlin", kts: "kotlin", swift: "swift", dart: "dart", scala: "scala",
  c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", m: "objective-c", cs: "csharp",
  rb: "ruby", php: "php", lua: "lua", ex: "elixir", exs: "elixir",
  sh: "shellscript", bash: "shellscript", zsh: "shellscript", fish: "fish",
  sql: "sql", xml: "xml", svg: "xml", plist: "xml", graphql: "graphql", gql: "graphql", prisma: "prisma", proto: "proto",
  ini: "ini", cfg: "ini", env: "dotenv", diff: "diff", patch: "diff", zig: "zig", nix: "nix", tf: "terraform",
};

const BY_NAME: Record<string, string> = {
  dockerfile: "docker", makefile: "make", gnumakefile: "make", "cargo.lock": "toml", ".env": "dotenv",
  ".zshrc": "shellscript", ".bashrc": "shellscript", ".bash_profile": "shellscript", ".zprofile": "shellscript",
  "tsconfig.json": "jsonc", "jsconfig.json": "jsonc", ".eslintrc.json": "jsonc", "settings.json": "jsonc", "keybindings.json": "jsonc",
};

export const LANGS = [...new Set([...Object.values(BY_EXT), ...Object.values(BY_NAME)])];

/** The Shiki language for a file path, or null to leave it as plain text. */
export function langFor(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith("dockerfile.") || name.endsWith(".dockerfile")) return "docker";
  if (name.startsWith(".env.")) return "dotenv";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  return BY_EXT[name.slice(dot + 1).replace("-", "_")] ?? null;
}

const EMBED_ALIAS: Record<string, string> = {
  shell: "shellscript", js: "javascript", ts: "typescript", py: "python", rb: "ruby", golang: "go",
  "c++": "cpp", objc: "objective-c", "c#": "csharp", dockerfile: "docker", makefile: "make", gql: "graphql",
};

const FENCE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*\{?\.?([\w+#.-]+)/gm;
const LANG_ATTR = /\blang=["']([\w-]+)["']/g;

/**
 * Languages that Markdown fences or `<style lang="scss">`-style attributes in `code` name, as grammar ids `known`
 * accepts. Those grammars load the embedded ones only when asked, so the worker loads these first.
 */
export function embeddedLangs(code: string, known: (id: string) => boolean): string[] {
  const out = new Set<string>();
  for (const re of [FENCE, LANG_ATTR]) {
    for (const m of code.matchAll(re)) {
      const name = m[1].toLowerCase();
      const id = [name, EMBED_ALIAS[name], BY_EXT[name], BY_NAME[name]].find((v) => v && known(v));
      if (id) out.add(id);
      if (out.size >= 12) return [...out];
    }
  }
  return [...out];
}

/** What to tokenize for one side of a diff: `code`, then the tokens of lines `want` go to patch lines `at`. */
export interface SidePlan {
  code: string;
  want: number[];
  at: number[];
  full: boolean;
}

const strip = (s: string) => (s.endsWith("\r") ? s.slice(0, -1) : s);

/**
 * Plans the old ("del") or new ("add") side. With the full file text, tokens come from the whole file so a hunk that
 * starts inside a comment or template string is colored right. If the text is missing or does not match the patch
 * (line endings, filters, a changed working tree), only the patch lines of that side are tokenized, in order.
 */
export function planSide(lines: DiffLine[], side: "old" | "new", text?: string | null): SidePlan | null {
  const own = side === "old" ? "del" : "add";
  const rows: { idx: number; no: number; text: string; want: boolean }[] = [];
  lines.forEach((l, idx) => {
    if (l.kind !== own && l.kind !== "ctx") return;
    const no = side === "old" ? l.oldNo : l.newNo;
    // Context lines are colored from the new side; the old side still reads them to keep its state.
    if (no !== undefined) rows.push({ idx, no, text: strip(l.text), want: l.kind === own || side === "new" });
  });
  if (!rows.some((r) => r.want)) return null;

  if (text != null) {
    const doc = text.split("\n");
    if (rows.every((r) => r.no >= 1 && doc[r.no - 1] !== undefined && strip(doc[r.no - 1]) === r.text)) {
      const last = Math.max(...rows.map((r) => r.no));
      const wanted = rows.filter((r) => r.want);
      return { code: doc.slice(0, last).map(strip).join("\n"), want: wanted.map((r) => r.no - 1), at: wanted.map((r) => r.idx), full: true };
    }
  }
  const want: number[] = [];
  const at: number[] = [];
  rows.forEach((r, i) => {
    if (!r.want) return;
    want.push(i);
    at.push(r.idx);
  });
  return { code: rows.map((r) => r.text).join("\n"), want, at, full: false };
}

/**
 * Tokens of one tokenized text, packed so the worker can transfer them instead of cloning thousands of small arrays:
 * line i owns `data[offsets[i]..offsets[i+1]]` as (length, palette index, fontStyle) triples. The text itself is not
 * sent back; the viewer slices it from the patch line.
 */
export interface PackedTokens {
  palette: string[];
  data: Uint32Array;
  offsets: Uint32Array;
}

export function packTokens(lines: { length: number; color: string; style: number }[][]): PackedTokens {
  const palette: string[] = [];
  const index = new Map<string, number>();
  const data: number[] = [];
  const offsets = new Uint32Array(lines.length + 1);
  lines.forEach((line, i) => {
    offsets[i] = data.length;
    for (const t of line) {
      let c = index.get(t.color);
      if (c === undefined) {
        c = palette.push(t.color) - 1;
        index.set(t.color, c);
      }
      data.push(t.length, c, t.style);
    }
  });
  offsets[lines.length] = data.length;
  return { palette, data: Uint32Array.from(data), offsets };
}

/** One line's tokens with their text cut from `text`; null if the lengths do not add up to the line. */
export function unpackLine(packed: PackedTokens, line: number, text: string): Token[] | null {
  const from = packed.offsets[line];
  const to = packed.offsets[line + 1];
  if (from === undefined || to === undefined) return null;
  const body = strip(text);
  const out: Token[] = [];
  let at = 0;
  for (let k = from; k < to; k += 3) {
    const len = packed.data[k];
    out.push([body.slice(at, at + len), packed.palette[packed.data[k + 1]], packed.data[k + 2]]);
    at += len;
  }
  return at === body.length ? out : null;
}

/** For each patch line, which tokenized doc and which of its wanted lines colors it. The new side is placed last so it wins for context lines. */
export function placeTokens(count: number, plans: (SidePlan | null)[], ok: boolean[]): (readonly [number, number] | undefined)[] {
  const out = new Array<readonly [number, number] | undefined>(count);
  plans.forEach((plan, p) => {
    if (!plan || !ok[p]) return;
    plan.at.forEach((idx, i) => {
      out[idx] = [p, i];
    });
  });
  return out;
}

function parseHex(color: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3,8})$/i.exec(color.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map((c) => c + c).join("");
  if (h.length !== 6 && h.length !== 8) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

function luminance([r, g, b]: number[]) {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

export function contrast(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return 21;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The theme's color, moved toward white or black just enough to read on `bg`. The diff keeps the app's own background,
 * so a theme meant for another background (a light theme, or a very dim comment color) would otherwise vanish.
 */
export function readableColor(color: string, bg: string, min = 3): string {
  const c = parseHex(color);
  const b = parseHex(bg);
  if (!c || !b) return color;
  if (contrast(toHex(c), toHex(b)) >= min) return color;
  const target = luminance(b) < 0.5 ? 255 : 0;
  for (let t = 0.1; t <= 1.0001; t += 0.1) {
    const mixed = toHex(c.map((v) => v + (target - v) * t));
    if (contrast(mixed, toHex(b)) >= min) return mixed;
  }
  return toHex([target, target, target]);
}

/** FNV-1a, for cache keys only. */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
