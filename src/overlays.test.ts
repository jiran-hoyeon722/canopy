// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css: string = readFileSync("src/styles.css", "utf8");
const rule = (sel: string) => css.match(new RegExp(`^\\${sel} \\{([^}]*)\\}`, "m"))?.[1] ?? "";

describe("overlay sizing under the CSS-zoom fallback", () => {
  it.each([".palette", ".help", ".settings"])("%s divides every viewport unit by --zoom", (sel) => {
    const body = rule(sel);
    expect(body).not.toBe("");
    const units = body.match(/[\d.]+v[wh]\b[^;]*/g) ?? [];
    expect(units.length).toBeGreaterThan(0);
    for (const u of units) expect(u).toMatch(/\/ var\(--zoom, 1\)/);
  });
});
