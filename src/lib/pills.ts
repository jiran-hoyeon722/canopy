import type { GitRef } from "./git";

export interface Pill {
  key: string;
  label: string;
  // Remote branch at the same commit as this local one, folded into it.
  remote?: string;
  kind: "branch" | "remote" | "tag";
  isHead: boolean;
}

export const MAX_PILLS = 2;

const rank = (p: Pill) => (p.isHead ? 0 : p.kind === "branch" ? 1 : p.kind === "remote" ? 2 : 3);

export const HEAD_PILL = "HEAD";

// `main` and `origin/main` on one commit become one pill; HEAD's branch comes first.
// A detached HEAD has no branch to carry the marker, so it gets a pill of its own.
export function toPills(refs: GitRef[], showRemote: boolean, detachedHead = false): Pill[] {
  const locals = refs.filter((r) => r.kind === "local");
  const remotes = refs.filter((r) => r.kind === "remote");
  const used = new Set<string>();
  const pills: Pill[] = detachedHead ? [{ key: HEAD_PILL, label: HEAD_PILL, kind: "branch", isHead: true }] : [];
  locals.forEach((l) => {
    const twin = remotes.find((r) => r.name.slice(r.name.indexOf("/") + 1) === l.name);
    if (twin) used.add(twin.name);
    pills.push({ key: l.name, label: l.name, remote: twin?.name, kind: "branch", isHead: l.isHead });
  });
  if (showRemote) {
    remotes.filter((r) => !used.has(r.name)).forEach((r) => pills.push({ key: r.name, label: r.name, kind: "remote", isHead: false }));
  }
  refs.filter((r) => r.kind === "tag").forEach((t) => pills.push({ key: `tag:${t.name}`, label: t.name, kind: "tag", isHead: false }));
  return pills.map((p, i) => [p, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([p]) => p);
}

// A hard cap: a third pill would eat the width the subject's 8ch minimum is there to keep.
export function splitPills(pills: Pill[], max = MAX_PILLS) {
  if (pills.length <= max) return { shown: pills, hidden: [] as Pill[] };
  return { shown: pills.slice(0, max), hidden: pills.slice(max) };
}

export const pillMoved = (p: Pill, moved: Set<string>) => moved.has(p.label) || (!!p.remote && moved.has(p.remote));

// A long ref name that does not fit is cut once, always in the middle, so every cut name reads the same way: the start
// says where it lives, the end what it is about. Inner folders go first, from the inside out:
// origin/dependabot/npm_and_yarn/npm-security-678b280d76 → origin/dependabot/…/npm-security-678b280d76 → origin/…/npm-….
// Then a local name's first folder shortens down to a letter (feature/task-12 → feat…/task-12 → f…/task-12); a remote
// always keeps its remote. Past that the name keeps as much of both ends as fits (a remote still keeping its remote when
// it can): feature/offline-mode → featur…e-mode.
// `fits` says whether a candidate fits the room, so the cut follows the width the text really takes.
export function shortenRef(name: string, fits: (s: string) => boolean, remote = false): string {
  if (fits(name)) return name;
  const segs = name.split("/");
  const last = segs[segs.length - 1];
  for (let k = segs.length - 2; k >= 1; k--) {
    const cut = `${segs.slice(0, k).join("/")}/…/${last}`;
    if (fits(cut)) return cut;
  }
  const longest = (make: (n: number) => string, min: number, max: number) => {
    let lo = min;
    let hi = max;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(make(mid))) lo = mid;
      else hi = mid - 1;
    }
    return make(lo);
  };
  if (!remote && segs.length > 1 && fits(`${segs[0][0]}…/${last}`)) {
    return longest((n) => `${segs[0].slice(0, n)}…/${last}`, 1, segs[0].length - 1);
  }
  const both = (head: string, rest: string) => (n: number) => `${head}${rest.slice(0, Math.ceil(n / 2))}…${rest.slice(rest.length - Math.floor(n / 2))}`;
  const lead = `${segs[0]}/`;
  if (remote && segs.length > 1 && fits(both(lead, name.slice(lead.length))(2))) {
    return longest(both(lead, name.slice(lead.length)), 2, name.length - lead.length - 1);
  }
  return longest(both("", name), 1, name.length - 1);
}

let measureCtx: OffscreenCanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();

// The width of text in a CSS font, or null where there is no canvas to measure with (jsdom).
export function textWidth(text: string, font: string): number | null {
  if (measureCtx === undefined) measureCtx = typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");
  if (!measureCtx) return null;
  const key = `${font}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (widths.size > 4000) widths.clear();
    measureCtx.font = font;
    w = measureCtx.measureText(text).width;
    widths.set(key, w);
  }
  return w;
}
