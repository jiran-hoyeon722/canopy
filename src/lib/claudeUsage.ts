import { invoke } from "@tauri-apps/api/core";
import type { DiagramMeta } from "./diagrams";
import { formatDuration } from "./diagramUi";

/** Who `claude auth status` says is logged in. Held in memory only. */
export interface ClaudeAccount {
  loggedIn: boolean;
  authMethod: string;
  email?: string;
  orgName?: string;
  /** subscriptionType: pro, max, team, enterprise, … */
  plan?: string;
  /** ISO time. */
  loginExpiresAt?: string;
  checkedAt: number;
}

export interface UsageWindow {
  /** 0..1 */
  utilization: number;
  /** Unix seconds. */
  resetsAt?: number;
  status?: string;
}

/** The last rate_limit_event a claude run reported. */
export interface UsageSnapshot {
  /** Epoch ms. */
  observedAt: number;
  /** allowed, allowed_warning or rejected. */
  status: string;
  rateLimitType?: string;
  resetsAt?: number;
  isUsingOverage: boolean;
  overageStatus?: string;
  windows: { fiveHour?: UsageWindow; sevenDay?: UsageWindow };
}

export const claudeAccount = (force: boolean) => invoke<ClaudeAccount | null>("claude_account", { force });
export const claudeUsage = () => invoke<UsageSnapshot | null>("claude_usage");
/** Spends one tiny haiku call: only ever on the user's click. */
export const probeClaudeUsage = () => invoke<UsageSnapshot>("claude_usage_probe");

/** What one [지금 확인] costs at list prices, measured: shown before the click. */
export const PROBE_COST_HINT = "확인에 아주 적은 사용량(약 $0.004)이 듭니다";

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function normalizeAccount(v: unknown): ClaudeAccount | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.loggedIn !== "boolean") return null;
  return {
    loggedIn: o.loggedIn,
    authMethod: str(o.authMethod) ?? "none",
    email: str(o.email),
    orgName: str(o.orgName),
    plan: str(o.plan),
    loginExpiresAt: str(o.loginExpiresAt),
    checkedAt: num(o.checkedAt) ?? 0,
  };
}

function normalizeWindow(v: unknown): UsageWindow | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const utilization = num(o.utilization);
  if (utilization === undefined) return undefined;
  return { utilization, resetsAt: num(o.resetsAt), status: str(o.status) };
}

export function normalizeUsage(v: unknown): UsageSnapshot | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const status = str(o.status);
  const observedAt = num(o.observedAt);
  if (!status || observedAt === undefined) return null;
  const w = (o.windows ?? {}) as Record<string, unknown>;
  return {
    observedAt, status, rateLimitType: str(o.rateLimitType), resetsAt: num(o.resetsAt), isUsingOverage: o.isUsingOverage === true, overageStatus: str(o.overageStatus),
    windows: { fiveHour: normalizeWindow(w.fiveHour), sevenDay: normalizeWindow(w.sevenDay) },
  };
}

const PLAN_LABELS: Record<string, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise", free: "Free" };
export const planLabel = (plan?: string) => (plan ? (PLAN_LABELS[plan.toLowerCase()] ?? plan) : undefined);

const AUTH_LABELS: Record<string, string> = { "claude.ai": "Claude 계정 (claude.ai)", console: "Anthropic Console", api_key: "API 키", apiKey: "API 키", none: "없음" };
export const authLabel = (method: string) => AUTH_LABELS[method] ?? method;

/** "dev@example.com" → "D"; the org or "C" when there is no email. */
export function initialOf(a: Pick<ClaudeAccount, "email" | "orgName">): string {
  const s = a.email ?? a.orgName ?? "Claude";
  return (s.match(/[\p{L}\p{N}]/u)?.[0] ?? "C").toUpperCase();
}

/** The second line under the email: "Example Org · Team", either half alone when the other is missing. */
export const accountSubline = (a: Pick<ClaudeAccount, "orgName" | "plan">) => [a.orgName, planLabel(a.plan)].filter(Boolean).join(" · ");

export type MeterTone = "normal" | "warn" | "over";
export const WARN_AT = 0.8;

export function meterTone(w: UsageWindow): MeterTone {
  if (w.status === "rejected" || w.utilization >= 1) return "over";
  if (w.status === "allowed_warning" || w.utilization >= WARN_AT) return "warn";
  return "normal";
}

export const percent = (u: number) => `${Math.max(0, Math.round(u * 100))}%`;

/** The window has rolled over since claude reported it: its number no longer says anything. */
export const isPast = (w: UsageWindow, now = Date.now()) => w.resetsAt !== undefined && w.resetsAt * 1000 <= now;

const pad = (n: number) => String(n).padStart(2, "0");
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Local time: "15:00" today, "내일 03:00", else "12월 11일(목)". */
export function formatReset(unixSec: number, now = Date.now()): string {
  const d = new Date(unixSec * 1000), n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay(d, n)) return hm;
  const tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1);
  if (sameDay(d, tomorrow)) return `내일 ${hm}`;
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${WEEKDAYS[d.getDay()]})`;
}

/** The full local time for a tooltip: "12월 11일(목) 09:00". */
export function formatResetFull(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  return `${d.getMonth() + 1}월 ${d.getDate()}일(${WEEKDAYS[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "2027년 1월 6일" for the login expiry. */
export function formatDate(iso: string): string | undefined {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/** "$0.004", "$0.84", "$12.40". */
export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export interface MonthSummary {
  count: number;
  /** Sum over the diagrams that recorded a cost; undefined when none did. */
  costUsd?: number;
  /** How many of `count` recorded a cost. */
  costed: number;
  /** Average run time over this month's diagrams, ms. */
  avgMs?: number;
}

/** This calendar month (local time) of the saved diagrams. */
export function monthSummary(list: DiagramMeta[], now = Date.now()): MonthSummary {
  const n = new Date(now);
  const mine = list.filter((d) => {
    const c = new Date(d.createdAt);
    return c.getFullYear() === n.getFullYear() && c.getMonth() === n.getMonth();
  });
  const costed = mine.filter((d) => typeof d.costUsd === "number");
  const timed = mine.filter((d) => d.durationMs > 0);
  return {
    count: mine.length,
    costed: costed.length,
    costUsd: costed.length ? costed.reduce((s, d) => s + d.costUsd!, 0) : undefined,
    avgMs: timed.length ? timed.reduce((s, d) => s + d.durationMs, 0) / timed.length : undefined,
  };
}

/**
 * One diagram's run as menu lines: ["만드는 데 4분 12초 · 38턴", "약 $0.84 (정가 환산)", "입력 토큰 1.4M · 출력 토큰 9K"];
 * parts it did not record are left out.
 */
export function diagramRunLines(d: Pick<DiagramMeta, "costUsd" | "numTurns" | "inputTokens" | "outputTokens" | "durationMs">): string[] {
  const took = [d.durationMs > 0 && formatDuration(d.durationMs), d.numTurns !== undefined && `${d.numTurns}턴`].filter(Boolean).join(" · ");
  const tokens = [
    d.inputTokens !== undefined && `입력 토큰 ${formatTokens(d.inputTokens)}`,
    d.outputTokens !== undefined && `출력 토큰 ${formatTokens(d.outputTokens)}`,
  ].filter(Boolean).join(" · ");
  return [took && `만드는 데 ${took}`, d.costUsd !== undefined && `약 ${formatCost(d.costUsd)} (정가 환산)`, tokens].filter((x): x is string => !!x);
}

export const LIST_PRICE_TIP =
  "정가 환산: 같은 사용량을 API 정가로 계산한 금액입니다. Pro·Max·Team 같은 구독은 호출마다 청구되지 않고 5시간·주간 한도에서 차감됩니다.";
