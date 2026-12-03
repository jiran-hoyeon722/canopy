export interface RepoLabel {
  alias?: string;
  emoji?: string;
}

export type RepoLabels = Record<string, RepoLabel>;

export const EMOJI_PRESETS = ["🚀", "🔥", "⭐", "🧪", "🛠️", "📦", "🎨", "📱", "🌐", "🔒", "📝", "🐛"];

const MAX_ALIAS = 60;

// Intl.Segmenter is newer than this project's TS lib setting.
type Segmenter = new () => { segment(s: string): Iterable<{ segment: string }> };
const Seg = (Intl as unknown as { Segmenter?: Segmenter }).Segmenter;

const graphemes = (s: string): string[] => (Seg ? [...new Seg().segment(s)].map((g) => g.segment) : [...s]);

// The emoji field keeps one character: whatever the macOS picker just inserted replaces the previous one.
export const lastGrapheme = (s: string) => graphemes(s.trim()).pop() ?? "";

// The picker inserts at the caret, so the new emoji may land before the old one: keep the one that is not the previous value.
export function nextEmoji(prev: string, value: string) {
  const gs = graphemes(value.trim());
  return gs.filter((g) => g !== prev).pop() ?? gs.pop() ?? "";
}

function cleanLabel(v: unknown): RepoLabel | null {
  if (!v || typeof v !== "object") return null;
  const { alias, emoji } = v as Record<string, unknown>;
  const out: RepoLabel = {};
  const a = typeof alias === "string" ? alias.trim().slice(0, MAX_ALIAS) : "";
  const e = typeof emoji === "string" ? lastGrapheme(emoji) : "";
  if (a) out.alias = a;
  if (e) out.emoji = e;
  return a || e ? out : null;
}

export function normalizeLabels(v: unknown): RepoLabels {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: RepoLabels = {};
  for (const [path, label] of Object.entries(v)) {
    const l = cleanLabel(label);
    if (l) out[path] = l;
  }
  return out;
}

// An empty label removes the entry, so cleared repos leave nothing behind in storage.
export function withLabel(labels: RepoLabels, path: string, label: RepoLabel | null): RepoLabels {
  const l = cleanLabel(label);
  const { [path]: _, ...rest } = labels;
  return l ? { ...rest, [path]: l } : rest;
}

// Name shown in lists: emoji, then the alias or the real name.
export function repoTitle(name: string, label?: RepoLabel) {
  const main = label?.alias ?? name;
  return label?.emoji ? `${label.emoji} ${main}` : main;
}

// Text a repo search term may hit: the real name and the alias.
export const repoSearchText = (name: string, label?: RepoLabel) => (label?.alias ? `${name}\n${label.alias}` : name);
