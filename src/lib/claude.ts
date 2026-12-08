import { invoke } from "@tauri-apps/api/core";

export type ClaudeLogin = "ok" | "missing" | "unknown";

export interface ClaudeStatus {
  cli: { found: boolean; path?: string; version?: string };
  login: ClaudeLogin;
  skills: { archify: boolean; ocDiagram: boolean };
  ready: boolean;
  checkedAt: number;
}

export const CLAUDE_SETUP_URL = "https://code.claude.com/docs/en/setup";
export const CLAUDE_INSTALL_COMMAND = "curl -fsSL https://claude.ai/install.sh | bash";

export const claudeStatus = (force: boolean) => invoke<ClaudeStatus>("claude_status", { force });

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export function normalizeClaudeStatus(v: unknown): ClaudeStatus | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const cli = o.cli as Record<string, unknown> | undefined;
  const skills = o.skills as Record<string, unknown> | undefined;
  if (!cli || typeof cli.found !== "boolean" || !skills) return null;
  const login: ClaudeLogin = o.login === "ok" || o.login === "missing" ? o.login : "unknown";
  return {
    cli: { found: cli.found, path: str(cli.path), version: str(cli.version) },
    login,
    skills: { archify: skills.archify === true, ocDiagram: skills.ocDiagram === true },
    ready: o.ready === true,
    checkedAt: typeof o.checkedAt === "number" ? o.checkedAt : 0,
  };
}
