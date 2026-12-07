import { describe, expect, it } from "vitest";
import { appLabel, normalizeApp, pickApp } from "./apps";

describe("pickApp", () => {
  it("keeps the saved app while it is installed", () => {
    expect(pickApp("Cursor", ["Visual Studio Code", "Cursor"])).toBe("Cursor");
  });

  it("falls back to the first installed app, or none", () => {
    expect(pickApp("Zed", ["Visual Studio Code", "Cursor"])).toBe("Visual Studio Code");
    expect(pickApp(null, ["Warp"])).toBe("Warp");
    expect(pickApp("Cursor", [])).toBeNull();
  });
});

describe("app names", () => {
  it("labels iTerm as iTerm2 and keeps other names", () => {
    expect(appLabel("iTerm")).toBe("iTerm2");
    expect(appLabel("Ghostty")).toBe("Ghostty");
  });

  it("ignores stored values that are not names", () => {
    expect(normalizeApp("Cursor")).toBe("Cursor");
    expect(normalizeApp(3)).toBeNull();
    expect(normalizeApp("")).toBeNull();
  });
});
