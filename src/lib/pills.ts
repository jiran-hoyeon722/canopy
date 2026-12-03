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

// `main` and `origin/main` on one commit become one pill; HEAD's branch comes first.
export function toPills(refs: GitRef[], showRemote: boolean): Pill[] {
  const locals = refs.filter((r) => r.kind === "local");
  const remotes = refs.filter((r) => r.kind === "remote");
  const used = new Set<string>();
  const pills: Pill[] = locals.map((l) => {
    const twin = remotes.find((r) => r.name.slice(r.name.indexOf("/") + 1) === l.name);
    if (twin) used.add(twin.name);
    return { key: l.name, label: l.name, remote: twin?.name, kind: "branch", isHead: l.isHead };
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
