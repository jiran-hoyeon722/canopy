import { describe, expect, it, vi } from "vitest";
import { fixtureDiagrams, diagramHandlers } from "./diagrams";
import { generateRepos } from "./fixtures";

const NOW = Date.UTC(2026, 11, 1);
const sorted = () => generateRepos({ count: 20, now: NOW }).sort((a, b) => a.info.name.localeCompare(b.info.name));

describe("QA diagram store", () => {
  it("has fresh, stale and unknown-base fixtures with ids the Rust store would accept", () => {
    const repos = sorted();
    const h = diagramHandlers(() => repos, NOW);
    const list = h.diagram_list({});
    expect(list).toHaveLength(4);
    expect(list.map((d) => d.createdAt)).toEqual([...list.map((d) => d.createdAt)].sort((a, b) => b - a));
    for (const d of list) expect(d.id).toMatch(/^[0-9a-f]{11}-[0-9a-f]{8}$/);
    const counts = list.map((d) => h.diagram_staleness({ ...d }));
    expect(counts.filter((n) => n === 0)).toHaveLength(2);
    expect(counts.filter((n) => n === null)).toHaveLength(1);
    expect(counts.some((n) => n !== null && n >= 3)).toBe(true);
  });

  it("counts commits fetched after a diagram was drawn", () => {
    const repos = sorted();
    const h = diagramHandlers(() => repos, NOW);
    const fresh = h.diagram_list({}).find((d) => h.diagram_staleness({ ...d }) === 0)!;
    const repo = repos.find((r) => r.info.path === fresh.repoPath)!;
    const ref = repo.refs.find((r) => r.name === fresh.baseRef)!;
    for (const sha of ["f".repeat(40), "e".repeat(40)]) {
      repo.commits.set(sha, { sha, parents: [ref.sha], author: "QA", email: "qa@example.com", time: NOW / 1000, subject: "원격 커밋" });
      ref.sha = sha;
    }
    expect(h.diagram_staleness({ ...fresh })).toBe(2);
  });

  it("filters by repo, renames and deletes", () => {
    const repos = sorted();
    const h = diagramHandlers(() => repos, NOW);
    const [d] = h.diagram_list({});
    expect(h.diagram_list({ repoPath: d.repoPath }).every((x) => x.repoPath === d.repoPath)).toBe(true);
    expect(h.diagram_rename({ id: d.id, title: "  새 이름\n" }).title).toBe("새 이름");
    expect(() => h.diagram_rename({ id: d.id, title: " " })).toThrow();
    h.diagram_delete({ id: d.id });
    expect(h.diagram_list({}).some((x) => x.id === d.id)).toBe(false);
    expect(() => h.diagram_delete({ id: d.id })).toThrow();
    expect(fixtureDiagrams([], NOW)).toEqual([]);
  });

  it("opens a stored diagram's window and refuses an unknown id", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const h = diagramHandlers(sorted, NOW);
    const [d] = h.diagram_list({});
    h.diagram_open({ id: d.id });
    expect(info).toHaveBeenCalledWith(expect.stringContaining(d.title));
    expect(() => h.diagram_open({ id: "../x" })).toThrow();
    info.mockRestore();
  });
});
