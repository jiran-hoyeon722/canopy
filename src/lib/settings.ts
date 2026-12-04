import { scoreText } from "./palette";

export interface SearchableSetting {
  id: string;
  label: string;
  hint?: string;
  keywords?: string[];
}

export interface SearchableSection<I extends SearchableSetting = SearchableSetting> {
  id: string;
  title: string;
  groups: { title: string; items: I[] }[];
}

export interface SettingHit<I extends SearchableSetting, S extends SearchableSection<I>> {
  section: S;
  item: I;
  score: number;
}

export const searchTerms = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

const has = (text: string | undefined, term: string) => !!text && text.toLowerCase().includes(term);

// Letters-in-order matching is allowed on the short label only; on hints it would match almost anything.
function scoreItem(item: SearchableSetting, context: string[], terms: string[]): number {
  let total = 0;
  for (const term of terms) {
    const best = Math.max(
      scoreText(item.label, term) * 2,
      ...(item.keywords ?? []).map((k) => (scoreText(k, term) >= 2 ? scoreText(k, term) : 0)),
      has(item.hint, term) ? 1 : 0,
      context.some((c) => has(c, term)) ? 1 : 0,
    );
    if (!best) return 0;
    total += best;
  }
  return total;
}

// Every term must hit the row's label, hint, keywords, or its section/group title. Best first, ties in page order.
export function searchSettings<I extends SearchableSetting, S extends SearchableSection<I>>(sections: S[], query: string): SettingHit<I, S>[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const hits: (SettingHit<I, S> & { order: number })[] = [];
  for (const section of sections) {
    for (const group of section.groups) {
      for (const item of group.items) {
        const score = scoreItem(item, [section.title, group.title], terms);
        if (score) hits.push({ section, item, score, order: hits.length });
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.order - b.order).map(({ section, item, score }) => ({ section, item, score }));
}

// Splits text so every case-insensitive occurrence of a term can be marked.
export function markParts(text: string, terms: string[]): { text: string; hit: boolean }[] {
  const lower = text.toLowerCase();
  const mask = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    for (let at = lower.indexOf(term); term && at >= 0; at = lower.indexOf(term, at + term.length)) mask.fill(true, at, at + term.length);
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === mask[i]) last.text += text[i];
    else parts.push({ text: text[i], hit: mask[i] });
  }
  return parts;
}
