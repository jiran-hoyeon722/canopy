import { describe, expect, it } from "vitest";
import { parsePatch } from "./diff";
import { LANG_LOADERS } from "./shikiLoaders";
import { contrast, embeddedLangs, hashText, LANGS, langFor, packTokens, placeTokens, planSide, readableColor, unpackLine } from "./tokens";

const PATCH = [
  "@@ -2,3 +2,3 @@",
  " b",
  "-c",
  "+C",
  " d",
  "@@ -8,2 +8,3 @@",
  " h",
  "+i2",
  " i",
].join("\n");
const OLD = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].join("\n");
const NEW = ["a", "b", "C", "d", "e", "f", "g", "h", "i2", "i", "j"].join("\n");

describe("langFor", () => {
  it("picks a language by extension or file name", () => {
    expect(langFor("src/App.tsx")).toBe("tsx");
    expect(langFor("src-tauri/src/git.rs")).toBe("rust");
    expect(langFor("docs/아키텍처.md")).toBe("markdown");
    expect(langFor("a/B.JSON")).toBe("json");
    expect(langFor("tsconfig.json")).toBe("jsonc");
    expect(langFor("Dockerfile")).toBe("docker");
    expect(langFor("Makefile")).toBe("make");
    expect(langFor("x.code-workspace")).toBe("jsonc");
  });

  it("leaves unknown files plain", () => {
    expect(langFor("LICENSE")).toBeNull();
    expect(langFor("image.png")).toBeNull();
  });

  it("has a grammar loader for every language it can pick", () => {
    for (const lang of LANGS) expect(LANG_LOADERS, lang).toHaveProperty([lang]);
  });
});

describe("embeddedLangs", () => {
  const known = (id: string) => ["shellscript", "typescript", "json", "scss", "rust"].includes(id);
  it("finds the grammars Markdown fences and lang attributes name", () => {
    const md = "# x\n\n```sh\npnpm i\n```\n\n  ~~~ts title=a\nlet a\n~~~\n```{.json}\n{}\n```\n```\nplain\n```\n```cobol\n```\n";
    expect(embeddedLangs(md, known)).toEqual(["shellscript", "typescript", "json"]);
    expect(embeddedLangs('<style lang="scss">\n</style>', known)).toEqual(["scss"]);
    expect(embeddedLangs("```Rust\n```\n```rs\n```", known)).toEqual(["rust"]);
    expect(embeddedLangs("no fences", known)).toEqual([]);
  });
});

describe("planSide", () => {
  const lines = parsePatch(PATCH);

  it("tokenizes the whole file up to the last needed line and maps lines by number", () => {
    const old = planSide(lines, "old", OLD)!;
    expect(old.full).toBe(true);
    expect(old.code.split("\n")).toEqual(["a", "b", "c", "d", "e", "f", "g", "h", "i"]);
    expect(old.want).toEqual([2]);
    expect(lines[old.at[0]].text).toBe("c");

    const neu = planSide(lines, "new", NEW)!;
    expect(neu.full).toBe(true);
    expect(neu.want).toEqual([1, 2, 3, 7, 8, 9]);
    expect(neu.at.map((i) => lines[i].text)).toEqual(["b", "C", "d", "h", "i2", "i"]);
  });

  it("falls back to the patch lines alone when the file is missing or does not match", () => {
    for (const text of [null, undefined, NEW.replace("i2", "changed since")]) {
      const plan = planSide(lines, "new", text)!;
      expect(plan.full).toBe(false);
      expect(plan.code).toBe("b\nC\nd\nh\ni2\ni");
      expect(plan.want).toEqual([0, 1, 2, 3, 4, 5]);
    }
    const old = planSide(lines, "old", null)!;
    expect(old.code).toBe("b\nc\nd\nh\ni");
    expect(old.want).toEqual([1]);
  });

  it("ignores CRLF line endings when matching", () => {
    expect(planSide(lines, "new", NEW.replace(/\n/g, "\r\n"))!.full).toBe(true);
  });

  it("has nothing to do for a side without lines of its own", () => {
    expect(planSide(parsePatch("@@ -0,0 +1,2 @@\n+x\n+y\n"), "old", null)).toBeNull();
  });
});

describe("placeTokens", () => {
  it("points each patch line at its side's tokens, with the new side winning for context", () => {
    const lines = parsePatch(PATCH);
    const old = planSide(lines, "old", OLD)!;
    const neu = planSide(lines, "new", NEW)!;
    const out = placeTokens(lines.length, [old, neu], [true, true]);
    expect(out).toEqual([undefined, [1, 0], [0, 0], [1, 1], [1, 2], undefined, [1, 3], [1, 4], [1, 5]]);
  });

  it("leaves lines plain when a side failed", () => {
    const lines = parsePatch(PATCH);
    const out = placeTokens(lines.length, [planSide(lines, "old", OLD), planSide(lines, "new", NEW)], [true, false]);
    expect(out.filter(Boolean)).toEqual([[0, 0]]);
  });
});

describe("packed tokens", () => {
  const packed = packTokens([
    [{ length: 5, color: "#569cd6", style: 0 }, { length: 1, color: "#d4d4d4", style: 0 }, { length: 1, color: "#4fc1ff", style: 2 }],
    [],
    [{ length: 3, color: "#569cd6", style: 1 }],
  ]);

  it("shares one palette entry per color", () => {
    expect(packed.palette).toEqual(["#569cd6", "#d4d4d4", "#4fc1ff"]);
  });

  it("cuts each line's text by token lengths", () => {
    expect(unpackLine(packed, 0, "const a\r")).toEqual([["const", "#569cd6", 0], [" ", "#d4d4d4", 0], ["a", "#4fc1ff", 2]]);
    expect(unpackLine(packed, 1, "")).toEqual([]);
    expect(unpackLine(packed, 2, "let")).toEqual([["let", "#569cd6", 1]]);
  });

  it("refuses tokens that do not cover the line", () => {
    expect(unpackLine(packed, 2, "let x")).toBeNull();
    expect(unpackLine(packed, 9, "x")).toBeNull();
  });
});

describe("readableColor", () => {
  const BG = "#14161b";

  it("keeps colors that already read well", () => {
    expect(readableColor("#569CD6", BG)).toBe("#569CD6");
    expect(readableColor("#6A9955", BG)).toBe("#6A9955");
  });

  it("lifts colors too close to the background", () => {
    const fixed = readableColor("#333333", BG);
    expect(fixed).not.toBe("#333333");
    expect(contrast(fixed, BG)).toBeGreaterThanOrEqual(3);
    expect(contrast(readableColor("#eeeeee", "#ffffff"), "#ffffff")).toBeGreaterThanOrEqual(3);
  });

  it("handles short and alpha hex, and leaves other syntax alone", () => {
    expect(contrast(readableColor("#123", BG), BG)).toBeGreaterThanOrEqual(3);
    expect(contrast(readableColor("#12345680", BG), BG)).toBeGreaterThanOrEqual(3);
    expect(readableColor("rebeccapurple", BG)).toBe("rebeccapurple");
  });
});

it("hashes text into a short stable key", () => {
  expect(hashText("abc")).toBe(hashText("abc"));
  expect(hashText("abc")).not.toBe(hashText("abd"));
});
