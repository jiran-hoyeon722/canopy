import { describe, expect, it } from "vitest";
import { rankCommands, scoreText, type PaletteCommand } from "./palette";

const cmd = (id: string, label: string, extra: Partial<PaletteCommand> = {}): PaletteCommand => ({ id, label, group: "g", run: () => {}, ...extra });

describe("scoreText", () => {
  it("prefers a prefix, then a word start, then a substring, then letters in order", () => {
    expect(scoreText("동기화", "동기")).toBe(4);
    expect(scoreText("repo board", "board")).toBe(3);
    expect(scoreText("repoboard", "board")).toBe(2);
    expect(scoreText("repo-graph-board", "rgb")).toBe(1);
    expect(scoreText("fetch", "xyz")).toBe(0);
  });
});

describe("rankCommands", () => {
  const list = [
    cmd("sync", "동기화", { hint: "⌘R" }),
    cmd("fetch", "모든 레포 fetch", { keywords: ["원격", "pull"] }),
    cmd("repo:web", "web-app", { group: "레포", keywords: ["/w/web-app"] }),
    cmd("finder:web", "Finder에서 열기 · web-app", { searchOnly: true, keywords: ["web-app"] }),
  ];

  it("lists everything except search-only commands when the query is empty", () => {
    expect(rankCommands(list, "  ").map((c) => c.id)).toEqual(["sync", "fetch", "repo:web"]);
  });

  it("matches keywords and needs every term to hit", () => {
    expect(rankCommands(list, "원격").map((c) => c.id)).toEqual(["fetch"]);
    expect(rankCommands(list, "finder web").map((c) => c.id)).toEqual(["finder:web"]);
    expect(rankCommands(list, "finder zzz")).toEqual([]);
  });

  it("ranks a label hit above a keyword-only hit and keeps the original order on ties", () => {
    expect(rankCommands(list, "web").map((c) => c.id)).toEqual(["repo:web", "finder:web"]);
  });
});

describe("rankCommands with a repo alias", () => {
  it("finds a repo by its alias label or its real name keyword", () => {
    const list = [cmd("repo:web", "🚀 프론트", { keywords: ["web-app", "프론트", "/w/web-app"] }), cmd("sync", "동기화")];
    expect(rankCommands(list, "프론트").map((c) => c.id)).toEqual(["repo:web"]);
    expect(rankCommands(list, "web").map((c) => c.id)).toEqual(["repo:web"]);
  });
});
