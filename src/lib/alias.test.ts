import { describe, expect, it } from "vitest";
import { lastGrapheme, nextEmoji, normalizeLabels, repoSearchText, repoTitle, withLabel } from "./alias";

describe("normalizeLabels", () => {
  it("keeps valid entries, trims them and drops empty or broken ones", () => {
    expect(
      normalizeLabels({
        "/a": { alias: "  웹 ", emoji: "🚀" },
        "/b": { alias: "", emoji: "" },
        "/c": "nope",
        "/d": { emoji: 3, alias: "api" },
      }),
    ).toEqual({ "/a": { alias: "웹", emoji: "🚀" }, "/d": { alias: "api" } });
    expect(normalizeLabels(null)).toEqual({});
    expect(normalizeLabels([1])).toEqual({});
  });
});

describe("withLabel", () => {
  it("sets, replaces and clears a label without touching the others", () => {
    const one = withLabel({}, "/a", { alias: "웹", emoji: "🔥" });
    expect(one).toEqual({ "/a": { alias: "웹", emoji: "🔥" } });
    const two = withLabel(one, "/b", { alias: "앱" });
    expect(withLabel(two, "/a", { emoji: "⭐" })).toEqual({ "/a": { emoji: "⭐" }, "/b": { alias: "앱" } });
    expect(withLabel(two, "/a", { alias: " ", emoji: "" })).toEqual({ "/b": { alias: "앱" } });
    expect(withLabel(two, "/a", null)).toEqual({ "/b": { alias: "앱" } });
  });
});

describe("lastGrapheme", () => {
  it("keeps the last whole character, including joined emoji", () => {
    expect(lastGrapheme("🚀🔥")).toBe("🔥");
    expect(lastGrapheme("👨‍👩‍👧")).toBe("👨‍👩‍👧");
    expect(lastGrapheme("🛠️")).toBe("🛠️");
    expect(lastGrapheme("  ")).toBe("");
  });
});

describe("nextEmoji", () => {
  it("keeps the newly inserted emoji wherever the caret was", () => {
    expect(nextEmoji("🚀", "🚀🔥")).toBe("🔥");
    expect(nextEmoji("🚀", "🔥🚀")).toBe("🔥");
    expect(nextEmoji("", "🛠️")).toBe("🛠️");
    expect(nextEmoji("🚀", "🚀")).toBe("🚀");
    expect(nextEmoji("🚀", "")).toBe("");
  });
});

describe("repoTitle / repoSearchText", () => {
  it("prefers the alias and puts the emoji first", () => {
    expect(repoTitle("web-app", { alias: "웹", emoji: "🚀" })).toBe("🚀 웹");
    expect(repoTitle("web-app", { emoji: "🚀" })).toBe("🚀 web-app");
    expect(repoTitle("web-app")).toBe("web-app");
  });

  it("lets a search hit the real name or the alias", () => {
    expect(repoSearchText("web-app", { alias: "프론트" })).toBe("web-app\n프론트");
    expect(repoSearchText("web-app", { emoji: "🚀" })).toBe("web-app");
  });
});
