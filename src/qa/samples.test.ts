import { describe, expect, it } from "vitest";
import { parsePatch } from "../lib/diff";
import { planSide } from "../lib/tokens";
import { createHandlers } from "./handlers";
import { BIG_FILE, SAMPLES, unifiedPatch } from "./samples";
import { generateRepos } from "./fixtures";

describe("QA sample diffs", () => {
  it("map every patch line to its line in the full file on both sides", () => {
    for (const [path, sample] of Object.entries(SAMPLES)) {
      const lines = parsePatch(unifiedPatch(path, sample).patch);
      expect(lines.length, path).toBeGreaterThan(1);
      const neu = planSide(lines, "new", sample.new);
      expect(neu?.full, path).toBe(true);
      const old = planSide(lines, "old", sample.old);
      if (sample.old !== null && lines.some((l) => l.kind === "del")) expect(old?.full, path).toBe(true);
    }
  });

  it("include a 2,000-line file", () => {
    expect(parsePatch(unifiedPatch(BIG_FILE, SAMPLES[BIG_FILE]).patch).filter((l) => l.kind === "add")).toHaveLength(2000);
  });

  it("serve file contents only for files in the diff", async () => {
    const world = { kind: "synthetic" as const, root: "/qa", repos: generateRepos({ count: 8 }), unwatched: [] };
    const handlers = createHandlers(world);
    const repo = world.repos.find((r) => !r.error && r.head)!;
    const files = (await handlers.commit_diff({ path: repo.info.path, sha: repo.head, compareTo: null })) as { path: string; binary: boolean }[];
    const text = files.find((f) => !f.binary)!;
    const sides = (await handlers.diff_sides({ path: repo.info.path, sha: repo.head, compareTo: null, file: text.path })) as { new: string | null };
    expect(sides.new).toBe(SAMPLES[text.path].new);
    await expect(Promise.resolve().then(() => handlers.diff_sides({ path: repo.info.path, sha: repo.head, compareTo: null, file: "../secret" }))).rejects.toMatch("diff에 없는");
  });
});
