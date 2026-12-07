const LABELS: Record<string, string> = { Terminal: "터미널(Terminal)", iTerm: "iTerm2" };

export const appLabel = (app: string) => LABELS[app] ?? app;

// The saved choice while that app is still installed, otherwise the first one found.
export const pickApp = (saved: string | null, installed: string[]) => (saved && installed.includes(saved) ? saved : installed[0] ?? null);

export const normalizeApp = (v: unknown) => (typeof v === "string" && v ? v : null);
