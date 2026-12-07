import { invoke } from "@tauri-apps/api/core";

export interface UpdateInfo {
  current: string;
  latest: string;
  newer: boolean;
  url: string;
}

export const checkUpdate = () => invoke<UpdateInfo>("check_update");

export const UPDATE_EVERY_MS = 24 * 3600 * 1000;
export const RELEASES_URL = "https://github.com/jiran-hoyeon722/canopy/releases/latest";
export const INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/jiran-hoyeon722/canopy/main/install.sh | bash";

// A clock set back (last check "in the future") counts as due, so a bad timestamp cannot stop checks for good.
export const dueForCheck = (last: number, now: number) => !(last > 0) || now - last >= UPDATE_EVERY_MS || now < last;

// Opened only on this repo's own release pages; anything else goes to the releases list.
export function releaseUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" && u.host === "github.com" && !u.username && !u.password && u.pathname.startsWith("/jiran-hoyeon722/canopy/releases/")) return u.href;
  } catch {
    // Not a URL at all.
  }
  return RELEASES_URL;
}

export function normalizeUpdate(v: unknown): UpdateInfo | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.current !== "string" || typeof o.latest !== "string" || typeof o.newer !== "boolean" || typeof o.url !== "string") return null;
  return { current: o.current, latest: o.latest, newer: o.newer, url: o.url };
}
