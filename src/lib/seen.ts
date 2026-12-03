interface SeenLog {
  data?: { commits: { sha: string }[] };
  // The path filter the commits were read with; a filtered list leaves out most commits.
  filter?: string;
  // Newest commit of the last unfiltered read.
  top?: string;
}

// The commit to remember as "seen up to here". Under a path filter the list's first row is only the newest commit
// touching that path, so the last unfiltered top is used instead; otherwise clearing the filter would bring every newer
// commit back as new.
export function seenAnchor(log: SeenLog | undefined): string | undefined {
  if (!log) return undefined;
  return log.filter ? log.top : log.data?.commits[0]?.sha ?? log.top;
}

// Commits above the remembered one. A filtered list cannot be counted against it, so it reports none.
export function freshCountOf(log: SeenLog | undefined, seen: string | undefined): number {
  if (!log?.data || log.filter) return 0;
  const idx = log.data.commits.findIndex((c) => c.sha === seen);
  return idx > 0 ? idx : 0;
}
