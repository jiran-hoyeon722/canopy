import type { GraphInput } from "./graph";

// The parent on the same branch line, for ⌘↓.
export function parentRow(items: GraphInput[], i: number) {
  const p = items[i]?.parents[0];
  return p ? items.findIndex((c) => c.sha === p) : -1;
}

// The nearest newer commit that continues this one's line (it is its first parent), for ⌘↑.
export function childRow(items: GraphInput[], i: number) {
  const sha = items[i]?.sha;
  if (!sha) return -1;
  for (let k = i - 1; k >= 0; k--) if (items[k].parents[0] === sha) return k;
  for (let k = i - 1; k >= 0; k--) if (items[k].parents.includes(sha)) return k;
  return -1;
}

export const clampRow = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));

export function isTypingTarget(t: EventTarget | null) {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  return t instanceof HTMLInputElement && !["checkbox", "radio", "button"].includes(t.type);
}
