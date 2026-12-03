import { describe, expect, it } from "vitest";
import { formatAgo, formatCommitAgo } from "./time";

describe("formatAgo", () => {
  const now = Date.UTC(2026, 0, 1);
  it.each([
    [10_000, "방금"],
    [5 * 60_000, "5분 전"],
    [3 * 3600_000, "3시간 전"],
    [2 * 86400_000, "2일 전"],
    [65 * 86400_000, "2개월 전"],
    [800 * 86400_000, "2년 전"],
  ])("%d ms ago reads %s", (ago, label) => {
    expect(formatAgo(now - ago, now)).toBe(label);
  });

  it("takes commit times in seconds", () => {
    expect(formatCommitAgo(now / 1000 - 7200, now)).toBe("2시간 전");
  });
});
