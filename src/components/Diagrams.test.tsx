// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, listeners, FakeChannel } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  FakeChannel: class<T> {
    onmessage: (m: T) => void = () => {};
  },
}));
type FakeChannel<T> = { onmessage: (m: T) => void };
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args: unknown) => invoke(cmd, args), Channel: FakeChannel }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, fn: (e: { payload: unknown }) => void) => {
    listeners.set(name, fn);
    return () => listeners.delete(name);
  },
  emit: async () => {},
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));

import { useRef, useState } from "react";
import { DiagramProvider, DiagramTileButton, DiagramTileJobs, DiagramToolbar, type DiagramApi } from "./Diagrams";
import { useDiagrams } from "../hooks/useDiagrams";
import { claudeStatusFor } from "../qa/handlers";
import { normalizeClaudeStatus } from "../lib/claude";
import type { ClaudeStatusState } from "../hooks/useClaudeStatus";
import type { RepoInfo } from "../lib/git";
import type { DiagramJob } from "../lib/diagrams";

const REPOS: RepoInfo[] = [
  { path: "/w/client", name: "client", kind: "repo", linkedTo: null },
  { path: "/w/api", name: "api", kind: "repo", linkedTo: null },
];
const claudeReady: ClaudeStatusState = { status: normalizeClaudeStatus(claudeStatusFor("ready")), checking: false, error: null, recheck: () => {} };

function Harness({ claude = claudeReady, onTerminal = () => {} }: { claude?: ClaudeStatusState; onTerminal?: (p: string | null, l: unknown) => void }) {
  const diagrams = useDiagrams(true, () => {}, () => {});
  const [recent, setRecent] = useState<string[]>([]);
  const api = useRef<DiagramApi | null>(null);
  lastApi = api;
  return (
    <DiagramProvider claude={claude} diagrams={diagrams} repos={REPOS} logs={{}} repoName={(p) => p.split("/").pop()!} onTerminal={onTerminal}
      onSettings={() => {}} onError={() => {}} recent={recent} onRecent={setRecent} apiRef={api}>
      <DiagramToolbar jobs={diagrams.jobs} repoName={(p) => p} onJump={() => {}} />
      {REPOS.map((r) => (
        <article key={r.path} data-path={r.path}>
          <DiagramTileButton path={r.path} name={r.name} wide />
          <DiagramTileJobs path={r.path} name={r.name} />
        </article>
      ))}
    </DiagramProvider>
  );
}

let lastApi: { current: DiagramApi | null } = { current: null };
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
let jobs: DiagramJob[] = [];

beforeEach(() => {
  jobs = [];
  listeners.clear();
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "diagram_list") return [];
    if (cmd === "diagram_jobs") return jobs;
    if (cmd === "diagram_create") return "job-1";
    return null;
  });
});
afterEach(cleanup);

describe("diagram panels", () => {
  it("locks the button and opens the setup checklist at the current step", async () => {
    const claude = { ...claudeReady, status: normalizeClaudeStatus(claudeStatusFor("login")) };
    const onTerminal = vi.fn();
    render(<Harness claude={claude} onTerminal={onTerminal} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "client 다이어그램 — 준비 필요" }));
    const dialog = screen.getByRole("dialog", { name: "다이어그램 준비" });
    expect(dialog.textContent).toContain("Claude Code에 로그인해 주세요");
    fireEvent.click(screen.getByRole("button", { name: "터미널에서 로그인" }));
    expect(onTerminal).toHaveBeenCalledWith("/w/client", { kind: "login" });
  });

  it("from ⌘K with no repo, keeps 만들기 off until a repo is picked, and always sends one", async () => {
    render(<Harness />);
    await settle();
    act(() => lastApi.current!.openCreate(null));
    const area = screen.getByLabelText("무엇을 그릴까요?");
    fireEvent.change(area, { target: { value: "로그인 흐름" } });
    const submit = document.querySelector(".dg-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText("저장소를 먼저 고르세요")).toBeTruthy();
    fireEvent.keyDown(area, { key: "Enter", metaKey: true });
    await settle();
    expect(invoke.mock.calls.some(([c]) => c === "diagram_create")).toBe(false);

    const combo = screen.getByRole("combobox", { name: /저장소/ });
    fireEvent.focus(combo);
    fireEvent.change(combo, { target: { value: "api" } });
    fireEvent.keyDown(combo, { key: "Enter" });
    expect(screen.getByLabelText("api에서 무엇을 그릴까요?")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("api에서 무엇을 그릴까요?"), { key: "Enter", metaKey: true });
    await settle();
    const create = invoke.mock.calls.find(([c]) => c === "diagram_create");
    expect(create?.[1]).toMatchObject({ repoPath: "/w/api", request: "로그인 흐름", kind: "auto", baseRef: "HEAD" });
  });

  it("from a tile, starts on that repo and shows the job's progress there", async () => {
    render(<Harness />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "client 다이어그램 만들기" }));
    const area = screen.getByLabelText("client에서 무엇을 그릴까요?");
    expect(document.activeElement).toBe(area);
    expect(screen.queryByRole("combobox", { name: /저장소/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "호출 순서" }));
    fireEvent.change(area, { target: { value: "메시지 전송 순서" } });
    fireEvent.keyDown(area, { key: "Enter", metaKey: true });
    await settle();
    const create = invoke.mock.calls.find(([c]) => c === "diagram_create")!;
    expect(create[1]).toMatchObject({ repoPath: "/w/client", kind: "sequence" });
    const channel = (create[1] as { onEvent: FakeChannel<unknown> }).onEvent;
    await act(async () => channel.onmessage({ type: "stage", stage: "read" }));
    await act(async () => channel.onmessage({ type: "log", line: "읽음 src/a.ts" }));
    expect(screen.getByRole("status", { name: "client 다이어그램 만드는 중" }).textContent).toContain("읽음 src/a.ts");
    expect(screen.getByText("다이어그램 만드는 중 1")).toBeTruthy();
    await act(async () => channel.onmessage({ type: "failed", reason: "timeout", message: "15분" }));
    fireEvent.click(screen.getByRole("button", { name: "요청 고치기" }));
    expect((screen.getByLabelText("client에서 무엇을 그릴까요?") as HTMLTextAreaElement).value).toBe("메시지 전송 순서");
  });

  it("re-attaches to a job already running after a reload, through the global event", async () => {
    jobs = [{ jobId: "j-old", repoPath: "/w/api", request: "구조", state: "running", stage: "draw", startedAt: Date.now() }];
    render(<Harness />);
    await settle();
    expect(screen.getByRole("status", { name: "api 다이어그램 만드는 중" })).toBeTruthy();
    await act(async () => listeners.get("diagram-job")!({ payload: { jobId: "j-old", type: "stage", stage: "verify" } }));
    expect(document.querySelector(".dg-stage.now")?.textContent).toBe("검증");
  });
});
