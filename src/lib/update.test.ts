import { describe, expect, it } from "vitest";
import { dueForCheck, normalizeUpdate, RELEASES_URL, releaseUrl, UPDATE_EVERY_MS } from "./update";

const NOW = 1_800_000_000_000;

describe("dueForCheck", () => {
  it("checks when it never has", () => {
    expect(dueForCheck(0, NOW)).toBe(true);
    expect(dueForCheck(Number.NaN, NOW)).toBe(true);
  });

  it("checks at most once a day", () => {
    expect(dueForCheck(NOW - 1000, NOW)).toBe(false);
    expect(dueForCheck(NOW - UPDATE_EVERY_MS + 1, NOW)).toBe(false);
    expect(dueForCheck(NOW - UPDATE_EVERY_MS, NOW)).toBe(true);
    expect(dueForCheck(NOW - 3 * UPDATE_EVERY_MS, NOW)).toBe(true);
  });

  it("checks when the last check is in the future (the clock was set back)", () => {
    expect(dueForCheck(NOW + 60_000, NOW)).toBe(true);
  });
});

describe("releaseUrl", () => {
  it("keeps this repo's release pages", () => {
    const tag = "https://github.com/jiran-hoyeon722/canopy/releases/tag/v0.6.0";
    expect(releaseUrl(tag)).toBe(tag);
  });

  it("sends anything else to the releases list", () => {
    for (const url of [
      "http://github.com/jiran-hoyeon722/canopy/releases/tag/v1",
      "https://github.com.evil.example/jiran-hoyeon722/canopy/releases/tag/v1",
      "https://user@github.com/jiran-hoyeon722/canopy/releases/tag/v1",
      "https://github.com/other/canopy/releases/tag/v1",
      "https://github.com/jiran-hoyeon722/canopy/issues",
      "https://github.com/jiran-hoyeon722/canopy/releases/../../../other/repo",
      "javascript:alert(1)",
      "not a url",
    ]) expect(releaseUrl(url), url).toBe(RELEASES_URL);
  });
});

describe("normalizeUpdate", () => {
  it("accepts a stored result and refuses anything malformed", () => {
    const ok = { current: "0.5.2", latest: "0.6.0", newer: true, url: RELEASES_URL };
    expect(normalizeUpdate(ok)).toEqual(ok);
    expect(normalizeUpdate(null)).toBeNull();
    expect(normalizeUpdate({ ...ok, newer: "yes" })).toBeNull();
    expect(normalizeUpdate({ current: "0.5.2" })).toBeNull();
  });
});
