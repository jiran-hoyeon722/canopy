import { describe, expect, it } from "vitest";
import { claudeStatusFor } from "../qa/handlers";
import { normalizeClaudeStatus } from "./claude";
import type { DiagramMeta } from "./diagrams";
import type { Commit, GitRef, RepoLog } from "./git";
import {
  applyJobEvent, canCreate, chipLabel, chooseBaseRef, failureCopy, findSimilar, formatDuration, formatElapsed, freshness, gateStep, isOcRepo, jobFromRequest, kindHint, overlap, refOptions, type JobView,
} from "./diagramUi";

const status = (s: Parameters<typeof claudeStatusFor>[0]) => normalizeClaudeStatus(claudeStatusFor(s));

describe("gateStep", () => {
  it("walks install, login, skill, then ready", () => {
    expect(gateStep(null)).toBe("checking");
    expect(gateStep(status("none"))).toBe("cli");
    expect(gateStep(status("login"))).toBe("login");
    expect(gateStep(status("skill"))).toBe("skill");
    expect(gateStep(status("ready"))).toBe("ready");
  });

  it("does not lock on a login it could not read", () => {
    const s = { ...status("ready")!, login: "unknown" as const };
    expect(gateStep(s)).toBe("ready");
  });
});

const meta = (over: Partial<DiagramMeta>): DiagramMeta => ({
  id: "x", repoPath: "/w/a", title: "", kind: "workflow", request: "", baseRef: "origin/main", baseSha: "a".repeat(40), tool: "archify", createdAt: 0, durationMs: 0, file: "/s/x/diagram.html", ...over,
});

describe("similar diagrams", () => {
  it("matches a request inside a longer title, ignoring particles and draw-me words", () => {
    expect(overlap("로그인 요청 흐름 그려줘", "로그인 요청이 서버까지 가는 흐름")).toBe(1);
    expect(overlap("Login flow", "login FLOW")).toBe(1);
  });

  it("does not call two requests alike for sharing only a kind word", () => {
    expect(overlap("로그인 흐름", "데이터 흐름")).toBe(0);
  });

  it("offers the newest match in the same repo only", () => {
    const list = [
      meta({ id: "old", title: "로그인 화면 흐름", createdAt: 1 }),
      meta({ id: "new", title: "다른 것", request: "로그인 화면", createdAt: 2 }),
      meta({ id: "other", repoPath: "/w/b", title: "로그인 화면", createdAt: 3 }),
      meta({ id: "far", title: "결제 모듈 구조", createdAt: 4 }),
    ];
    expect(findSimilar("로그인 화면", list, "/w/a")?.id).toBe("new");
    expect(findSimilar("로그인 화면", list, null)).toBeNull();
    expect(findSimilar("  ", list, "/w/a")).toBeNull();
    expect(findSimilar("웹소켓 재연결", list, "/w/a")).toBeNull();
  });
});

const ref = (name: string, kind: GitRef["kind"] = "remote"): GitRef => ({ name, kind, isHead: false });
const log = (refs: GitRef[], over: Partial<RepoLog> = {}): RepoLog => ({
  head: "h", branch: "feature/x", uncommitted: 0, fingerprint: "", ahead: null, behind: null, hasUpstream: null, unpushedBranches: [], hasRemote: true, stashes: 0,
  commits: [{ sha: "h", parents: [], author: "", email: "", time: 0, subject: "", refs } as Commit], ...over,
});

describe("base ref", () => {
  it("prefers origin/develop, then what origin/HEAD names, then the current branch", () => {
    expect(chooseBaseRef(log([ref("origin/develop"), ref("origin/main")], { defaultBranch: "main", webRemote: "origin" }))).toBe("origin/develop");
    expect(chooseBaseRef(log([ref("origin/main")], { defaultBranch: "main", webRemote: "origin" }))).toBe("origin/main");
    expect(chooseBaseRef(log([ref("origin/main")]))).toBe("feature/x");
    expect(chooseBaseRef(log([], { branch: null }))).toBe("HEAD");
    expect(chooseBaseRef(undefined)).toBe("HEAD");
  });

  it("lists local then remote branches with the default first, leaving out tags and <remote>/HEAD", () => {
    const l = log([ref("origin/main"), ref("origin/HEAD"), ref("v1.0", "tag"), ref("main", "local"), ref("origin/develop")]);
    expect(refOptions(l)).toEqual(["origin/develop", "feature/x", "main", "origin/main"]);
  });

  it("uses git's full branch list over the loaded commits' decorations when the log carries it", () => {
    const l = log([ref("origin/main")], { defaultBranch: "main", webRemote: "origin", branches: { local: ["feature/x", "old"], remote: ["origin/develop", "origin/main"] } });
    expect(chooseBaseRef(l)).toBe("origin/develop");
    expect(refOptions(l)).toEqual(["origin/develop", "feature/x", "old", "origin/main"]);
  });
});

describe("freshness and times", () => {
  it("labels how far the base moved", () => {
    expect(freshness(0)).toEqual({ label: "최신", tone: "ok" });
    expect(freshness(14)).toEqual({ label: "그 뒤 커밋 14개", tone: "stale" });
    expect(freshness(null).tone).toBe("unknown");
    expect(freshness(undefined).label).toBe("확인 중…");
  });

  it("formats durations and the running clock", () => {
    expect(formatDuration(252_000)).toBe("4분 12초");
    expect(formatDuration(180_000)).toBe("3분");
    expect(formatDuration(45_400)).toBe("45초");
    expect(formatElapsed(84_900)).toBe("1:24");
  });
});

describe("job events", () => {
  const start = jobFromRequest("j1", { repoPath: "/w/a", request: "흐름", kind: "auto", baseRef: "origin/main" });

  it("moves queued → running stage by stage, never backwards, and keeps the log", () => {
    let j: JobView = applyJobEvent(start, { type: "queued", position: 2 });
    expect(j).toMatchObject({ state: "queued", position: 2 });
    j = applyJobEvent(j, { type: "stage", stage: "prepare" }, 1000);
    expect(j).toMatchObject({ state: "running", stage: "prepare", startedAt: 1000, position: undefined });
    j = applyJobEvent(j, { type: "stage", stage: "draw" }, 2000);
    j = applyJobEvent(j, { type: "stage", stage: "read" }, 3000);
    expect(j.stage).toBe("draw");
    expect(j.startedAt).toBe(1000);
    j = applyJobEvent(j, { type: "log", line: "읽음 a.ts" });
    j = applyJobEvent(j, { type: "log", line: "읽음 b.ts" });
    expect(j.logs).toEqual(["읽음 a.ts", "읽음 b.ts"]);
    const m = meta({ id: "d1" });
    j = applyJobEvent(j, { type: "done", meta: m }, 5000);
    expect(j).toMatchObject({ state: "done", meta: m, endedAt: 5000 });
    expect(applyJobEvent(j, { type: "failed", reason: "error", message: "late" })).toBe(j);
  });

  it("records why it failed", () => {
    const j = applyJobEvent(start, { type: "failed", reason: "limit", message: "한도" });
    expect(j).toMatchObject({ state: "failed", reason: "limit", message: "한도" });
  });

  it("says on the chip whether one runs or all wait", () => {
    const running = { ...start, jobId: "a", state: "running" as const };
    const queued = { ...start, jobId: "b", state: "queued" as const };
    const failed = { ...start, jobId: "c", state: "failed" as const };
    const name = (p: string) => p.split("/").pop()!;
    expect(chipLabel([queued, running, failed], name)).toBe(`다이어그램 만드는 중 · ${name(running.repoPath)} 외 1`);
    expect(chipLabel([queued], name)).toBe(`다이어그램 대기 · ${name(queued.repoPath)}`);
    expect(chipLabel([failed], name)).toBeNull();
  });
});

describe("failure copy", () => {
  it("gives each reason one next step", () => {
    expect(failureCopy("limit")).toMatchObject({ action: "retry", actionLabel: "한도가 풀렸으면 다시 시도", primary: false });
    expect(failureCopy("auth")).toMatchObject({ action: "login", actionLabel: "터미널에서 로그인" });
    expect(failureCopy("timeout")).toMatchObject({ action: "edit", actionLabel: "요청 고치기" });
    expect(failureCopy("error", "결과 파일이 없습니다").body).toBe("결과 파일이 없습니다");
  });
});

describe("misc", () => {
  it("needs a repo and a request to create", () => {
    expect(canCreate(null, "흐름")).toBe(false);
    expect(canCreate("", "흐름")).toBe(false);
    expect(canCreate("/w/a", "   ")).toBe(false);
    expect(canCreate("/w/a", "흐름")).toBe(true);
  });

  it("takes a saved kind back as a chip, or auto", () => {
    expect(kindHint("sequence")).toBe("sequence");
    expect(kindHint("timeline")).toBe("auto");
  });

  it("guesses the oc repos the runner sends to /oc-diagram", () => {
    expect(isOcRepo("/Users/me/Documents/Workspaces/client")).toBe(true);
    expect(isOcRepo("/Users/me/Documents/Workspaces/oc-ui-kit-date-poll")).toBe(true);
    expect(isOcRepo("/Users/me/Documents/Workspaces/client/sub")).toBe(false);
    expect(isOcRepo("/elsewhere/client")).toBe(false);
  });
});
