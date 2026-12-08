export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  // Shortcut shown next to the label so the palette teaches it.
  hint?: string;
  keywords?: string[];
  // Listed only once the query matches it (per-repo actions would otherwise flood the empty list).
  searchOnly?: boolean;
  // With these, some query term must also hit one of them: '다이어그램' alone would list one '다이어그램 만들기: <repo>' per repo.
  requires?: string[];
  run: () => void;
}

// 0 = no match. Higher is better: whole-word prefix, then substring, then letters in order.
export function scoreText(text: string, term: string): number {
  const t = text.toLowerCase();
  if (!term) return 1;
  if (t.startsWith(term)) return 4;
  const at = t.indexOf(term);
  if (at > 0 && /[\s/:·\-_.]/.test(t[at - 1])) return 3;
  if (at >= 0) return 2;
  let k = 0;
  for (const ch of t) if (ch === term[k]) k++;
  return k === term.length ? 1 : 0;
}

// Every space-separated term must hit the label or a keyword; the label counts double.
export function rankCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return commands.filter((c) => !c.searchOnly);
  const scored: { c: PaletteCommand; s: number; i: number }[] = [];
  commands.forEach((c, i) => {
    if (c.requires && !terms.some((t) => c.requires!.some((k) => scoreText(k, t) >= 2))) return;
    let total = 0;
    for (const term of terms) {
      const best = Math.max(scoreText(c.label, term) * 2, ...(c.keywords ?? []).map((k) => scoreText(k, term)));
      if (!best) return;
      total += best;
    }
    scored.push({ c, s: total, i });
  });
  return scored.sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.c);
}
