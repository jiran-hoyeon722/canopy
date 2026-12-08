// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

import { useState } from "react";
import { DiagramPage, orderRepos, type PickerRepo } from "./DiagramPage";
import { DiagramToolbar, type Draft } from "./Diagrams";
import { useDiagrams } from "../hooks/useDiagrams";
import { claudeStatusFor } from "../qa/handlers";
import { normalizeClaudeStatus } from "../lib/claude";
import type { ClaudeStatusState } from "../hooks/useClaudeStatus";
import type { DiagramJob, DiagramMeta } from "../lib/diagrams";
import type { RepoLabels } from "../lib/alias";

const repo = (path: string, extra: Partial<PickerRepo["info"]> = {}, hidden = false): PickerRepo => ({ info: { path, name: path.split("/").pop()!, kind: "repo", linkedTo: null, ...extra }, hidden });
const REPOS: PickerRepo[] = [
  repo("/w/client"),
  repo("/w/api"),
  repo("/w/wt-api", { kind: "worktree", linkedTo: "/w/api" }),
  repo("/w/old", {}, true),
];
const LABELS: RepoLabels = { "/w/client": { alias: "메신저", emoji: "🚀" } };
const claudeAt = (s: Parameters<typeof claudeStatusFor>[0]): ClaudeStatusState => ({ status: normalizeClaudeStatus(claudeStatusFor(s)), checking: false, error: null, recheck: vi.fn() });

interface HarnessProps {
  claude?: ClaudeStatusState;
  start?: string | null;
  onTerminal?: (p: string | null, l: unknown) => void;
  onClose?: () => void;
  focusComposer?: number;
}

function Harness({ claude = claudeAt("ready"), start = null, onTerminal = () => {}, onClose = () => {}, focusComposer = 0 }: HarnessProps) {
  const diagrams = useDiagrams(true, () => {}, () => {});
  const [selected, setSelected] = useState<string | null>(start);
  const [recent, setRecent] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({});
  lastSelected = selected;
  return (
    <>
      <DiagramToolbar jobs={diagrams.jobs} repoName={(p) => p.split("/").pop()!} onOpen={(p) => setSelected(p)} />
      <DiagramPage repos={REPOS} labels={LABELS} logs={{}} claude={claude} diagrams={diagrams} selected={selected} onSelect={setSelected}
        recent={recent} onCreated={(p) => setRecent([p, ...recent.filter((x) => x !== p)])} drafts={drafts} onDraft={(p, d) => setDrafts((all) => ({ ...all, [p]: d }))} focusComposer={focusComposer} hintSeen onHintSeen={() => {}}
        onTerminal={onTerminal} onSettings={() => {}} onError={() => {}} onClose={onClose} covered={false} />
    </>
  );
}

let lastSelected: string | null = null;
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
let jobs: DiagramJob[] = [];
let saved: DiagramMeta[] = [];
const created = () => invoke.mock.calls.filter(([c]) => c === "diagram_create");

const meta = (id: string, repoPath: string, title: string, createdAt: number): DiagramMeta => ({
  id, repoPath, title, kind: "sequence", request: title, baseRef: "origin/main", baseSha: "a".repeat(40), tool: "archify", createdAt, durationMs: 1000, file: `/x/${id}.html`,
});

beforeEach(() => {
  jobs = [];
  saved = [];
  listeners.clear();
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "diagram_list") return saved;
    if (cmd === "diagram_jobs") return jobs;
    if (cmd === "diagram_create") return "job-1";
    if (cmd === "diagram_staleness") return 0;
    return null;
  });
});
afterEach(cleanup);

describe("diagram page: repo picker", () => {
  it("asks for a repo first and offers nothing to create until one is picked", async () => {
    render(<Harness />);
    await settle();
    expect(screen.getByRole("heading", { name: "왼쪽에서 저장소를 고르세요" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /만들기/ })).toBeNull();
    expect(created()).toHaveLength(0);
  });

  it("finds a repo by name, alias or path and picks it from the keyboard", async () => {
    render(<Harness />);
    await settle();
    const search = screen.getByRole("combobox", { name: /저장소 찾기/ });
    expect(document.activeElement).toBe(search);
    const names = () => within(screen.getByRole("listbox", { name: "저장소" })).getAllByRole("option").map((o) => o.querySelector(".dgp-repo-name")!.textContent);

    fireEvent.change(search, { target: { value: "메신저" } });
    expect(names()).toEqual(["메신저"]);
    fireEvent.change(search, { target: { value: "/w/wt" } });
    expect(names()).toEqual(["wt-api"]);
    fireEvent.change(search, { target: { value: "api" } });
    expect(names()).toEqual(["api", "wt-api"]);

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(search.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[1].id);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(lastSelected).toBe("/w/wt-api");
    expect(screen.getByRole("textbox", { name: "wt-api에서 무엇을 그릴까요?" })).toBeTruthy();
    expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
  });

  it("lists hidden repos last, muted and marked, with the identity badge and diagram count", async () => {
    saved = [meta("d1", "/w/api", "로그인 흐름", 2), meta("d2", "/w/api", "구조", 1)];
    render(<Harness />);
    await settle();
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.querySelector(".dgp-repo-name")!.textContent)).toEqual(["api", "wt-api", "메신저", "old"]);
    expect(options[3].classList.contains("muted") && options[3].textContent!.includes("숨김")).toBe(true);
    expect(options[1].textContent).toContain("worktree");
    expect(within(options[0]).getByLabelText("다이어그램 2개")).toBeTruthy();
  });

  it("keeps the cursor on the same repo when the list reorders, and shows full names in a tooltip", async () => {
    const { rerender } = render(<Harness />);
    await settle();
    const search = screen.getByRole("combobox", { name: /저장소 찾기/ });
    fireEvent.change(search, { target: { value: "api" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(lastSelected).toBe("/w/wt-api");
    const active = () => document.getElementById(search.getAttribute("aria-activedescendant")!)!;
    expect(active().querySelector(".dgp-repo-name")!.textContent).toBe("wt-api");
    // Making one moves the repo into 최근 사용; the cursor goes with it.
    fireEvent.change(screen.getByRole("textbox", { name: "wt-api에서 무엇을 그릴까요?" }), { target: { value: "구조" } });
    fireEvent.click(screen.getByRole("button", { name: /^만들기/ }));
    await settle();
    rerender(<Harness />);
    expect(screen.getAllByRole("option")[0].querySelector(".dgp-repo-name")!.textContent).toBe("wt-api");
    expect(active().querySelector(".dgp-repo-name")!.textContent).toBe("wt-api");
    expect(screen.getAllByRole("option").find((o) => o.textContent!.includes("메신저"))!.getAttribute("data-tip")).toBe("메신저 (client)\n/w/client");
  });

  it("puts recently used repos first", () => {
    const { recent, rest } = orderRepos(REPOS, LABELS, ["/w/old", "/w/client"], "");
    expect(recent.map((r) => r.info.path)).toEqual(["/w/old", "/w/client"]);
    expect(rest.map((r) => r.info.path)).toEqual(["/w/api", "/w/wt-api"]);
  });

  it("Esc clears the search first, then goes back to the board", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await settle();
    const search = screen.getByRole("combobox", { name: /저장소 찾기/ });
    fireEvent.change(search, { target: { value: "api" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect((search as HTMLInputElement).value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("diagram page: gating and creating", () => {
  it("shows the setup checklist in place of the composer until Claude Code is ready", async () => {
    const onTerminal = vi.fn();
    const claude = claudeAt("login");
    render(<Harness claude={claude} start="/w/api" onTerminal={onTerminal} />);
    await settle();
    expect(claude.recheck).toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Claude Code에 로그인해 주세요" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("창으로 돌아오면 자동으로 다시 확인합니다")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "터미널에서 로그인" }));
    expect(onTerminal).toHaveBeenCalledWith("/w/api", { kind: "login" });
  });

  it("creates in the picked repo, shows its progress there, and a timeout hands the request back", async () => {
    render(<Harness start="/w/client" focusComposer={1} />);
    await settle();
    const area = screen.getByRole("textbox", { name: "메신저에서 무엇을 그릴까요?" }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(area);
    const submit = screen.getByRole("button", { name: /^만들기/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText("이런 요청이 잘 됩니다")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "호출 순서" }));
    fireEvent.change(area, { target: { value: "메시지 전송 순서" } });
    expect(screen.getByText("약 3–6분 · 저장소는 읽기만")).toBeTruthy();
    fireEvent.keyDown(area, { key: "Enter", metaKey: true });
    await settle();
    expect(created()).toHaveLength(1);
    expect(created()[0][1]).toMatchObject({ repoPath: "/w/client", request: "메시지 전송 순서", kind: "sequence", baseRef: "HEAD" });
    expect(area.value).toBe("");

    const channel = (created()[0][1] as { onEvent: FakeChannel<unknown> }).onEvent;
    await act(async () => channel.onmessage({ type: "stage", stage: "read" }));
    await act(async () => channel.onmessage({ type: "log", line: "읽음 src/a.ts" }));
    const row = screen.getByRole("listitem", { name: "메신저 다이어그램 만드는 중" });
    expect(row.textContent).toContain("읽음 src/a.ts");
    expect(row.querySelector(".dg-stage.now")?.textContent).toBe("코드 읽기");
    expect(screen.getByRole("button", { name: "다이어그램 만드는 중 · client" })).toBeTruthy();

    await act(async () => channel.onmessage({ type: "failed", reason: "timeout", message: "15분" }));
    expect(screen.queryByRole("button", { name: /다이어그램 만드는 중 ·/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "요청 고치기" }));
    expect(area.value).toBe("메시지 전송 순서");
  });

  it("points at jobs running in other repos and goes there on a click", async () => {
    jobs = [{ jobId: "j-old", repoPath: "/w/api", request: "구조", state: "running", stage: "draw", startedAt: Date.now() }];
    render(<Harness start="/w/client" />);
    await settle();
    expect(screen.queryByRole("listitem", { name: /만드는 중/ })).toBeNull();
    fireEvent.click(within(screen.getByText("다른 저장소에서 만드는 중:").parentElement!).getByRole("button", { name: "api" }));
    expect(lastSelected).toBe("/w/api");
    expect(screen.getByRole("listitem", { name: "api 다이어그램 만드는 중" })).toBeTruthy();
    await act(async () => listeners.get("diagram-job")!({ payload: { jobId: "j-old", type: "stage", stage: "verify" } }));
    expect(document.querySelector(".dg-stage.now")?.textContent).toBe("검증");
  });
});

describe("diagram page: gating failures and drafts", () => {
  const failOne = async (reason: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "api에서 무엇을 그릴까요?" }), { target: { value: "구조" } });
    fireEvent.click(screen.getByRole("button", { name: /^만들기/ }));
    await settle();
    const channel = (created()[0][1] as { onEvent: FakeChannel<unknown> }).onEvent;
    await act(async () => channel.onmessage({ type: "failed", reason, message: "깨짐" }));
  };

  it("does not retry a failed job while Claude Code is locked", async () => {
    const { rerender } = render(<Harness start="/w/api" />);
    await settle();
    await failOne("error");
    rerender(<Harness start="/w/api" claude={claudeAt("skill")} />);
    expect(screen.getByRole("heading", { name: "다이어그램 스킬이 필요합니다" })).toBeTruthy();
    const retry = screen.getByRole("button", { name: "다시 시도" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    await settle();
    expect(created()).toHaveLength(1);
  });

  it("offers no primary retry for a usage limit", async () => {
    render(<Harness start="/w/api" />);
    await settle();
    await failOne("limit");
    expect(screen.getByRole("button", { name: "한도가 풀렸으면 다시 시도" }).classList.contains("primary")).toBe(false);
  });

  it("puts the kind back to 자동 once the text leaves the suggestion it came from", async () => {
    render(<Harness start="/w/api" />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /모듈 구조와 의존 관계/ }));
    expect(screen.getByRole("button", { name: "구조", pressed: true })).toBeTruthy();
    const area = screen.getByRole("textbox", { name: "api에서 무엇을 그릴까요?" });
    fireEvent.change(area, { target: { value: "모듈 구조와 의존 관계 중 결제만" } });
    expect(screen.getByRole("button", { name: "구조", pressed: true })).toBeTruthy();
    fireEvent.change(area, { target: { value: "결제 승인 흐름 보여줘" } });
    expect(screen.getByRole("button", { name: "자동", pressed: true })).toBeTruthy();
  });
});

describe("diagram page: saved diagrams", () => {
  it("lists the repo's diagrams newest first and deletes one only after confirming", async () => {
    saved = [meta("d1", "/w/api", "옛 흐름", 1), meta("d2", "/w/api", "새 구조", 2), meta("d3", "/w/client", "다른 저장소", 3)];
    render(<Harness start="/w/api" />);
    await settle();
    const list = screen.getByRole("list", { name: "저장한 다이어그램2" });
    const titles = within(list).getAllByRole("listitem").map((li) => li.querySelector(".dg-item-title")!.textContent);
    expect(titles).toEqual(["새 구조", "옛 흐름"]);
    expect(list.textContent).toContain("최신");

    fireEvent.click(screen.getByRole("button", { name: /^새 구조 열기/ }));
    expect(invoke).toHaveBeenCalledWith("diagram_open", { id: "d2" });

    fireEvent.click(screen.getByRole("button", { name: "옛 흐름 메뉴" }));
    const menu = screen.getByRole("menu", { name: "옛 흐름 메뉴" });
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["최신 코드로 다시 만들기", "대화로 다듬기", "이름 바꾸기", "Finder에서 보기", "삭제…"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "삭제…" }));
    expect(invoke.mock.calls.some(([c]) => c === "diagram_delete")).toBe(false);
    expect(document.activeElement!.textContent).toBe("취소");
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "삭제" }));
    await settle();
    expect(invoke).toHaveBeenCalledWith("diagram_delete", { id: "d1" });
    expect(screen.queryByText("옛 흐름")).toBeNull();
  });

  it("says so when the repo has none", async () => {
    render(<Harness start="/w/client" />);
    await settle();
    expect(screen.getByText("아직 다이어그램이 없습니다")).toBeTruthy();
  });

  it("keeps redrawing and refining off while Claude Code is not ready", async () => {
    saved = [meta("d1", "/w/api", "흐름", 1)];
    render(<Harness start="/w/api" claude={claudeAt("skill")} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "흐름 메뉴" }));
    const menu = screen.getByRole("menu");
    expect((within(menu).getByRole("menuitem", { name: "최신 코드로 다시 만들기" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(menu).getByRole("menuitem", { name: "대화로 다듬기" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
