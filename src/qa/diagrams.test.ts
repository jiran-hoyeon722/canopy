import type { Channel } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiagramEvent, DiagramJobEvent } from "../lib/diagrams";
import { fixtureDiagrams, diagramHandlers, type DiagramFailReason } from "./diagrams";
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

describe("QA diagram runner", () => {
  afterEach(() => vi.useRealTimers());

  function setup() {
    vi.useFakeTimers();
    const repos = sorted();
    const repo = repos.find((r) => r.refs.some((x) => x.name === "origin/main"))!;
    const global: DiagramJobEvent[] = [];
    let failure: DiagramFailReason | null = null;
    const authFailures = vi.fn();
    const h = diagramHandlers(() => repos, NOW, {
      takeFailure: () => {
        const f = failure;
        failure = null;
        return f;
      },
      onAuthFailure: authFailures,
      broadcast: (e) => global.push(e),
    });
    const events = new Map<string, DiagramEvent[]>();
    const create = (request: string, baseRef = "origin/main") => {
      const seen: DiagramEvent[] = [];
      const channel = { onmessage: (e: DiagramEvent) => seen.push(e) } as unknown as Channel<DiagramEvent>;
      const id = h.diagram_create({ repoPath: repo.info.path, request, kind: "auto", baseRef, onEvent: channel });
      events.set(id, seen);
      return id;
    };
    const last = (id: string) => events.get(id)![events.get(id)!.length - 1];
    return { h, repo, global, events, create, last, authFailures, fail: (r: DiagramFailReason) => (failure = r) };
  }

  it("walks the four stages over about six seconds and saves the diagram", () => {
    const { h, repo, global, events, create, last } = setup();
    const before = h.diagram_list({ repoPath: repo.info.path }).length;
    const id = create("로그인 흐름 그려줘");
    vi.advanceTimersByTime(5000);
    expect(events.get(id)!.filter((e) => e.type === "stage").map((e) => e.type === "stage" && e.stage)).toEqual(["prepare", "read", "draw", "verify"]);
    expect(h.diagram_jobs()).toMatchObject([{ jobId: id, state: "running", stage: "verify" }]);
    vi.advanceTimersByTime(1100);
    const done = last(id);
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.meta).toMatchObject({ repoPath: repo.info.path, request: "로그인 흐름 그려줘", baseRef: "origin/main", kind: "architecture" });
    expect(done.meta.id).toMatch(/^[0-9a-f]{11}-[0-9a-f]{8}$/);
    expect(h.diagram_list({ repoPath: repo.info.path })).toHaveLength(before + 1);
    expect(global.filter((e) => e.jobId === id)).toHaveLength(events.get(id)!.length);
    expect(h.diagram_jobs()).toEqual([]);
  });

  it("queues jobs in order and lets one be cancelled while waiting", () => {
    const { h, events, create, last } = setup();
    const [a, b, c] = ["하나", "둘", "셋"].map((r) => create(r));
    vi.advanceTimersByTime(0);
    expect(events.get(b)).toEqual([{ type: "queued", position: 1 }]);
    expect(h.diagram_jobs().map((j) => [j.jobId, j.state, j.position])).toEqual([[a, "running", undefined], [b, "queued", 1], [c, "queued", 2]]);
    h.diagram_cancel({ jobId: b });
    expect(last(b)).toMatchObject({ type: "failed", reason: "cancelled" });
    expect(events.get(c)!.filter((e) => e.type === "queued")).toEqual([{ type: "queued", position: 2 }, { type: "queued", position: 1 }]);
    vi.advanceTimersByTime(6100);
    expect(last(a).type).toBe("done");
    expect(h.diagram_jobs()).toMatchObject([{ jobId: c, state: "running" }]);
    h.diagram_cancel({ jobId: c });
    expect(last(c)).toMatchObject({ type: "failed", reason: "cancelled" });
    expect(() => h.diagram_cancel({ jobId: c })).toThrow();
  });

  it("fails the running job the way __qa.diagramFail asks", () => {
    const { create, last, fail, authFailures } = setup();
    for (const reason of ["limit", "auth", "timeout"] as const) {
      const id = create("구조");
      vi.advanceTimersByTime(1000);
      fail(reason);
      vi.advanceTimersByTime(1000);
      expect(last(id)).toMatchObject({ type: "failed", reason });
    }
    expect(authFailures).toHaveBeenCalledTimes(1);
  });

  it("rejects bad input and fails an unknown base ref", () => {
    const { h, repo, create, last } = setup();
    const ch = { onmessage: () => {} };
    expect(() => h.diagram_create({ repoPath: "/nope", request: "x", kind: "auto", baseRef: "main", onEvent: ch })).toThrow();
    expect(() => h.diagram_create({ repoPath: repo.info.path, request: "  ", kind: "auto", baseRef: "main", onEvent: ch })).toThrow();
    expect(() => h.diagram_create({ repoPath: repo.info.path, request: "x", kind: "pie", baseRef: "main", onEvent: ch })).toThrow();
    const id = create("x", "origin/gone");
    vi.advanceTimersByTime(500);
    expect(last(id)).toMatchObject({ type: "failed", reason: "error" });
  });
});
