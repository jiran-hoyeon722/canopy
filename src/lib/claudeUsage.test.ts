import { describe, expect, it } from "vitest";
import {
  accountSubline, diagramRunLines, formatCost, formatDate, formatReset, formatResetFull, initialOf, isPast, meterTone, monthSummary, normalizeAccount,
  normalizeUsage, percent, planLabel,
} from "./claudeUsage";
import { claudeAccountFor, usageFor } from "../qa/handlers";
import type { DiagramMeta } from "./diagrams";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const sec = (ms: number) => Math.floor(ms / 1000);

describe("account", () => {
  it("maps what claude_account sends, dropping blanks and refusing junk", () => {
    const a = normalizeAccount({ loggedIn: true, authMethod: "claude.ai", email: "dev@example.com", orgName: "Example Org", plan: "team", loginExpiresAt: "2027-01-06T04:28:00.690Z", checkedAt: 5 });
    expect(a).toEqual({ loggedIn: true, authMethod: "claude.ai", email: "dev@example.com", orgName: "Example Org", plan: "team", loginExpiresAt: "2027-01-06T04:28:00.690Z", checkedAt: 5 });
    expect(normalizeAccount({ loggedIn: false, authMethod: "none", email: " " })).toEqual({ loggedIn: false, authMethod: "none", checkedAt: 0 });
    expect(normalizeAccount({ loggedIn: false })?.authMethod).toBe("none");
    expect(normalizeAccount(null)).toBeNull();
    expect(normalizeAccount({ email: "x" })).toBeNull();
    expect(normalizeAccount(claudeAccountFor("ready"))?.email).toBe("dev@example.com");
    expect(normalizeAccount(claudeAccountFor("login"))?.loggedIn).toBe(false);
    expect(claudeAccountFor("none")).toBeNull();
  });

  it("names plans the way Anthropic does and keeps unknown ones as they are", () => {
    expect(["pro", "max", "team", "enterprise", "Team"].map(planLabel)).toEqual(["Pro", "Max", "Team", "Enterprise", "Team"]);
    expect(planLabel("max_20x")).toBe("max_20x");
    expect(planLabel(undefined)).toBeUndefined();
    expect(accountSubline({ orgName: "Example Org", plan: "team" })).toBe("Example Org · Team");
    expect(accountSubline({ plan: "pro" })).toBe("Pro");
    expect(accountSubline({})).toBe("");
  });

  it("draws the avatar from the email's first letter", () => {
    expect(initialOf({ email: "dev@example.com" })).toBe("D");
    expect(initialOf({ email: "_x@y" })).toBe("X");
    expect(initialOf({ orgName: "한글 조직" })).toBe("한");
    expect(initialOf({})).toBe("C");
  });

  it("formats the login expiry as a local date", () => {
    expect(formatDate(new Date(2027, 0, 6, 13).toISOString())).toBe("2027년 1월 6일");
    expect(formatDate("not a date")).toBeUndefined();
  });
});

describe("usage meters", () => {
  it("is normal below 80%, warning from 80% or when claude says so, over at 100% or rejected", () => {
    expect(meterTone({ utilization: 0.42 })).toBe("normal");
    expect(meterTone({ utilization: 0.79 })).toBe("normal");
    expect(meterTone({ utilization: 0.8 })).toBe("warn");
    expect(meterTone({ utilization: 0.5, status: "allowed_warning" })).toBe("warn");
    expect(meterTone({ utilization: 1 })).toBe("over");
    expect(meterTone({ utilization: 0.97, status: "rejected" })).toBe("over");
    expect([0.42, 0.555, 1, 1.2].map(percent)).toEqual(["42%", "56%", "100%", "120%"]);
  });

  it("says when the 5-hour window resets in local time, and the weekly one by date", () => {
    const now = at(2026, 12, 8, 13, 12);
    expect(formatReset(sec(at(2026, 12, 8, 15, 0)), now)).toBe("15:00");
    expect(formatReset(sec(at(2026, 12, 9, 3, 0)), now)).toBe("내일 03:00");
    expect(formatReset(sec(at(2026, 12, 11, 9, 0)), now)).toBe("12월 11일(금)");
    expect(formatReset(sec(at(2027, 1, 1, 0, 0)), at(2026, 12, 31, 20))).toBe("내일 00:00");
    expect(formatResetFull(sec(at(2026, 12, 11, 9, 0)))).toBe("12월 11일(금) 09:00");
  });

  it("treats a window whose reset has passed as unknown", () => {
    const now = at(2026, 12, 8, 16);
    expect(isPast({ utilization: 0.9, resetsAt: sec(at(2026, 12, 8, 15)) }, now)).toBe(true);
    expect(isPast({ utilization: 0.9, resetsAt: sec(at(2026, 12, 8, 17)) }, now)).toBe(false);
    expect(isPast({ utilization: 0.9 }, now)).toBe(false);
  });

  it("reads the stored snapshot and the QA levels", () => {
    const u = normalizeUsage(usageFor("normal", 1000))!;
    expect(u.windows.fiveHour?.utilization).toBe(0.42);
    expect(u.windows.sevenDay?.utilization).toBe(0.55);
    expect(meterTone(normalizeUsage(usageFor("warn"))!.windows.fiveHour!)).toBe("warn");
    expect(meterTone(normalizeUsage(usageFor("limit"))!.windows.fiveHour!)).toBe("over");
    expect(usageFor("none")).toBeNull();
    expect(normalizeUsage({ observedAt: 1, status: "allowed" })).toEqual({ observedAt: 1, status: "allowed", isUsingOverage: false, windows: {}, rateLimitType: undefined, resetsAt: undefined, overageStatus: undefined });
    expect(normalizeUsage({ observedAt: 1, status: "allowed", windows: { fiveHour: { utilization: "x" } } })?.windows.fiveHour).toBeUndefined();
    expect(normalizeUsage({ status: "allowed" })).toBeNull();
    expect(normalizeUsage(null)).toBeNull();
  });
});

describe("Canopy's own usage", () => {
  const meta = (createdAt: number, extra: Partial<DiagramMeta> = {}): DiagramMeta => ({
    id: String(createdAt), repoPath: "/r", title: "t", kind: "workflow", request: "r", baseRef: "origin/main", baseSha: "a".repeat(40), tool: "archify",
    createdAt, durationMs: 240_000, file: "/x", ...extra,
  });

  it("sums this calendar month's diagrams, counting the ones made before costs were recorded", () => {
    const now = at(2026, 12, 8, 12);
    const list = [
      meta(at(2026, 12, 1, 0, 5), { costUsd: 0.84, durationMs: 180_000 }),
      meta(at(2026, 12, 7), { costUsd: 1.26, durationMs: 300_000 }),
      meta(at(2026, 12, 2), { durationMs: 240_000 }),
      meta(at(2026, 11, 30, 23, 59), { costUsd: 5 }),
      meta(at(2025, 12, 5), { costUsd: 5 }),
    ];
    const m = monthSummary(list, now);
    expect(m.count).toBe(3);
    expect(m.costed).toBe(2);
    expect(m.costUsd).toBeCloseTo(2.1);
    expect(m.avgMs).toBe(240_000);
    expect(monthSummary([meta(at(2026, 12, 2))], now)).toEqual({ count: 1, costed: 0, costUsd: undefined, avgMs: 240_000 });
    expect(monthSummary([], now)).toEqual({ count: 0, costed: 0, costUsd: undefined, avgMs: undefined });
  });

  it("describes one run, leaving out what a diagram from before the record lacks", () => {
    expect(diagramRunLines({ costUsd: 0.8412, numTurns: 38, inputTokens: 1_380_200, outputTokens: 9_100, durationMs: 252_000 })).toEqual(["만드는 데 4분 12초 · 38턴", "약 $0.84 (정가 환산)", "입력 토큰 1.4M · 출력 토큰 9K"]);
    expect(diagramRunLines({ costUsd: 0.0037, durationMs: 0 })).toEqual(["약 $0.004 (정가 환산)"]);
    expect(diagramRunLines({ durationMs: 252_000 })).toEqual(["만드는 데 4분 12초"]);
    expect(diagramRunLines({ durationMs: 0 })).toEqual([]);
    expect([0, 0.0037, 0.5, 12.4].map(formatCost)).toEqual(["$0.00", "$0.004", "$0.50", "$12.40"]);
  });
});
