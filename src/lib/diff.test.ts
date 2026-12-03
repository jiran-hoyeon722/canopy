import { describe, expect, it } from "vitest";
import { hangingIndent, parsePatch } from "./diff";

describe("parsePatch", () => {
  it("numbers old and new lines across a hunk", () => {
    const patch = ["diff --git a/x b/x", "index 1..2 100644", "--- a/x", "+++ b/x", "@@ -10,3 +10,3 @@", " keep", "-old", "+new", " end", ""].join("\n");
    const lines = parsePatch(patch);
    expect(lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text])).toEqual([
      ["hunk", undefined, undefined, "@@ -10,3 +10,3 @@"],
      ["ctx", 10, 10, "keep"],
      ["del", 11, undefined, "old"],
      ["add", undefined, 11, "new"],
      ["ctx", 12, 12, "end"],
    ]);
  });

  it("reports binary files", () => {
    expect(parsePatch("diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n")[0].kind).toBe("meta");
  });
});

describe("parsePatch trailing context", () => {
  it("keeps real blank context lines at the end of a hunk", () => {
    const lines = parsePatch("@@ -1,2 +1,3 @@\n a\n+b\n \n");
    expect(lines.map((l) => l.kind)).toEqual(["hunk", "ctx", "add", "ctx"]);
  });
});

describe("hangingIndent", () => {
  it("indents continuation rows two columns past the line's own indentation", () => {
    expect(hangingIndent("foo")).toBe(2);
    expect(hangingIndent("    foo")).toBe(6);
    expect(hangingIndent("")).toBe(2);
  });

  it("expands tabs to the next 8-column stop", () => {
    expect(hangingIndent("\tfoo")).toBe(10);
    expect(hangingIndent("  \tfoo")).toBe(10);
  });

  it("caps very deep indentation", () => {
    expect(hangingIndent(" ".repeat(100) + "x")).toBe(42);
  });
});
