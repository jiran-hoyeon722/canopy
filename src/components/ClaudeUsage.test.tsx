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
import { DiagramPage, type PickerRepo } from "./DiagramPage";
import type { Draft } from "./Diagrams";
import { useDiagrams } from "../hooks/useDiagrams";
import { claudeAccountFor, claudeStatusFor, usageFor, type ClaudeState, type UsageState } from "../qa/handlers";
import { normalizeClaudeStatus } from "../lib/claude";
import type { DiagramEvent, DiagramMeta } from "../lib/diagrams";

const REPOS: PickerRepo[] = [{ info: { path: "/w/api", name: "api", kind: "repo", linkedTo: null }, hidden: false }];

function Harness({ claude, start = null, onTerminal = () => {}, recheck = () => {} }: { claude: ClaudeState; start?: string | null; onTerminal?: (p: string | null, l: unknown) => void; recheck?: () => void }) {
  const diagrams = useDiagrams(true, () => {}, () => {});
  const [selected, setSelected] = useState<string | null>(start);
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({});
  const status = { status: normalizeClaudeStatus(claudeStatusFor(claude)), checking: false, error: null, recheck };
  return (
    <DiagramPage repos={REPOS} labels={{}} logs={{}} claude={status} diagrams={diagrams} selected={selected} onSelect={setSelected}
      recent={[]} onCreated={() => {}} drafts={drafts} onDraft={(p, d) => setDrafts((all) => ({ ...all, [p]: d }))} focusComposer={0} hintSeen onHintSeen={() => {}}
      onTerminal={onTerminal} onSettings={() => {}} onError={() => {}} onClose={() => {}} covered={false} />
  );
}

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const calls = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd);
let claudeState: ClaudeState = "ready";
let usageState: UsageState = "normal";
let saved: DiagramMeta[] = [];
let probeResult: () => Promise<unknown> = async () => usageFor("normal", Date.now());

const meta = (id: string, extra: Partial<DiagramMeta> = {}): DiagramMeta => ({
  id, repoPath: "/w/api", title: `다이어그램 ${id}`, kind: "sequence", request: "r", baseRef: "origin/main", baseSha: "a".repeat(40), tool: "archify",
  createdAt: Date.now() - 60_000, durationMs: 252_000, file: `/x/${id}.html`, ...extra,
});

beforeEach(() => {
  claudeState = "ready";
  usageState = "normal";
  saved = [];
  probeResult = async () => usageFor("normal", Date.now());
  listeners.clear();
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "diagram_list") return saved;
    if (cmd === "diagram_jobs") return [];
    if (cmd === "diagram_create") return "job-1";
    if (cmd === "diagram_staleness") return 0;
    if (cmd === "claude_account") return claudeAccountFor(claudeState);
    if (cmd === "claude_usage") return usageFor(usageState);
    if (cmd === "claude_usage_probe") return probeResult();
    return null;
  });
});
afterEach(cleanup);

describe("account footer", () => {
  it("shows who is logged in, and the details and where to change them on click", async () => {
    const onTerminal = vi.fn();
    const recheck = vi.fn();
    render(<Harness claude="ready" start="/w/api" onTerminal={onTerminal} recheck={recheck} />);
    await settle();
    const btn = screen.getByRole("button", { name: /^Claude 계정: dev@example.com · Example Org · Team · 로그인됨/ });
    expect(btn.querySelector(".dgp-avatar")!.textContent).toBe("D");
    expect(btn.querySelector(".dgp-account-name")!.hasAttribute("data-tip")).toBe(false);
    expect(calls("claude_account")[0][1]).toEqual({ force: false });

    fireEvent.click(btn);
    const pop = screen.getByRole("dialog", { name: "Claude 계정 정보" });
    expect(pop.textContent).not.toContain("dev@example.com");
    expect(pop.textContent).toContain("Claude 계정 (claude.ai)");
    expect(pop.textContent).toContain("2027년 1월 6일");
    expect(pop.textContent).toContain("계정 전환·로그아웃은 터미널의 claude에서 합니다");
    const accountCalls = calls("claude_account").length;
    fireEvent.click(within(pop).getByRole("button", { name: "다시 확인" }));
    await settle();
    // One status check refreshes the checklist and, through checkedAt, the footer.
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(calls("claude_account")).toHaveLength(accountCalls);

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "터미널 열기" }));
    expect(onTerminal).toHaveBeenCalledWith("/w/api", { kind: "login" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on Esc without closing the page", async () => {
    render(<Harness claude="ready" />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Claude 계정/ }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "왼쪽에서 저장소를 고르세요" })).toBeTruthy();
  });

  it("offers the login when no account is connected", async () => {
    claudeState = "login";
    const onTerminal = vi.fn();
    render(<Harness claude="login" onTerminal={onTerminal} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Claude 계정 연결 안 됨 · 로그인 필요/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "터미널에서 로그인" }));
    expect(onTerminal).toHaveBeenCalledWith(null, { kind: "login" });
  });

  it("says installation is what is missing when there is no Claude Code", async () => {
    claudeState = "none";
    render(<Harness claude="none" />);
    await settle();
    const btn = screen.getByRole("button", { name: /Claude Code 없음 · 설치가 필요합니다 · 설치 필요$/ });
    expect(btn.querySelector(".dgp-status-dot")!.getAttribute("data-tip")).toBe("설치 필요");
  });

  it("asks again when the window regains focus", async () => {
    render(<Harness claude="ready" />);
    await settle();
    const before = calls("claude_account").length;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(calls("claude_account").length).toBeGreaterThan(before);
  });
});

describe("usage strip", () => {
  const meter = (name: string) => screen.getByRole("meter", { name });

  it("shows the 5-hour and weekly meters with their resets, even before a repo is picked", async () => {
    render(<Harness claude="ready" />);
    await settle();
    expect(meter("5시간 사용량").getAttribute("aria-valuenow")).toBe("42");
    expect(meter("주간 사용량").getAttribute("aria-valuenow")).toBe("55");
    const strip = meter("5시간 사용량").closest("section")!;
    expect(strip.textContent).toMatch(/재설정 (내일 )?\d\d:00/);
    expect(strip.textContent).toContain("마지막 확인 12분 전");
    expect(within(strip).getByRole("button", { name: "사용량 확인" }).getAttribute("data-tip")).toBe("확인에 아주 적은 사용량(약 $0.004)이 듭니다");
    expect(within(strip).getByRole("heading").textContent).toBe("Claude 계정 사용량 · 모든 저장소");
    expect(strip.textContent).not.toContain("추가 사용량");
    expect(strip.textContent).not.toContain("한도");
  });

  it("says the overage when the account draws on extra usage", async () => {
    usageState = "overage";
    render(<Harness claude="ready" start="/w/api" />);
    await settle();
    expect(document.body.textContent).toContain("한도를 넘어 추가 사용량으로 쓰는 중입니다");
    expect(document.querySelector(".dg-limit-note")).toBeNull();
  });

  it("asks for a fresh check once a window has rolled over", async () => {
    usageState = "stale";
    render(<Harness claude="ready" />);
    await settle();
    expect(meter("5시간 사용량").getAttribute("aria-valuenow")).toBeNull();
    expect(document.body.textContent).toContain("재설정됨 · 다시 확인하면 갱신됩니다");
  });

  it("colours a meter by how close it is to the limit", async () => {
    usageState = "limit";
    render(<Harness claude="ready" />);
    await settle();
    expect(meter("5시간 사용량").closest(".dg-meter")!.classList.contains("over")).toBe(true);
    expect(meter("주간 사용량").closest(".dg-meter")!.classList.contains("warn")).toBe(true);
    expect(meter("5시간 사용량").closest(".dg-meter")!.textContent).toMatch(/한도 도달 · (내일 )?\d\d:00에 다시 쓸 수 있습니다/);
    expect(meter("주간 사용량").closest(".dg-meter")!.querySelector(".dg-meter-pct")!.textContent).toBe("한도 임박93%");
  });

  it("warns at the composer when the 5-hour limit is reached", async () => {
    usageState = "limit";
    render(<Harness claude="ready" start="/w/api" />);
    await settle();
    expect(document.querySelector(".dg-limit-note")!.textContent).toMatch(/^5시간 사용량 한도에 도달해 지금 만들면 실패할 수 있습니다\. (내일 )?\d\d:00 이후 다시 쓸 수 있습니다\.$/);
  });

  it("marks the last numbers as stale once logged out or without Claude Code", async () => {
    claudeState = "login";
    render(<Harness claude="login" start="/w/api" />);
    await settle();
    expect(meter("5시간 사용량").closest(".dg-usage-meters")!.classList.contains("stale")).toBe(true);
    expect(document.querySelector(".dg-usage-stale")!.textContent).toBe("로그인 전 마지막 기록");
    expect(document.querySelector(".dg-limit-note")).toBeNull();
    cleanup();
    claudeState = "none";
    render(<Harness claude="none" />);
    await settle();
    expect(document.querySelector(".dg-usage-stale")!.textContent).toBe("Claude Code 없음 · 마지막 기록");
    expect(screen.getByRole("button", { name: "사용량 확인" }).getAttribute("data-tip")).toBe("Claude Code를 설치하고 로그인하면 확인할 수 있습니다");
  });

  it("says where the numbers come from when there are none yet", async () => {
    usageState = "none";
    render(<Harness claude="ready" />);
    await settle();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(document.body.textContent).toContain("아직 사용량 정보가 없습니다 — 다이어그램을 만들거나 사용량 확인을 누르면 표시됩니다");
  });

  it("spends usage only on the explicit click", async () => {
    usageState = "none";
    let resolve!: (v: unknown) => void;
    probeResult = () => new Promise((r) => (resolve = r));
    render(<Harness claude="ready" start="/w/api" />);
    await settle();
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(calls("claude_usage_probe")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "사용량 확인" }));
    expect(calls("claude_usage_probe")).toHaveLength(1);
    // The empty state's sentence gives way to one that reads whole while the check runs.
    expect(screen.getByRole("status").textContent!.trim()).toBe("사용량을 확인하는 중…");
    expect(screen.queryByRole("button", { name: /확인 중|사용량 확인/ })).toBeNull();
    expect(calls("claude_usage_probe")).toHaveLength(1);
    await act(async () => resolve(usageFor("warn", Date.now())));
    await settle();
    expect(meter("5시간 사용량").getAttribute("aria-valuenow")).toBe("86");
    expect(screen.getByText("방금 확인함")).toBeTruthy();
  });

  it("cannot be probed while logged out", async () => {
    claudeState = "login";
    render(<Harness claude="login" />);
    await settle();
    const btn = screen.getByRole("button", { name: "사용량 확인" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("data-tip")).toBe("Claude Code에 로그인하면 확인할 수 있습니다");
  });

  it("reads the stored snapshot again when a diagram job ends, without probing", async () => {
    render(<Harness claude="ready" start="/w/api" />);
    await settle();
    const textbox = screen.getByRole("textbox");
    fireEvent.change(textbox, { target: { value: "로그인 흐름" } });
    fireEvent.keyDown(textbox, { key: "Enter", metaKey: true });
    await settle();
    const channel = calls("diagram_create")[0]?.[1] as { onEvent: { onmessage: (e: DiagramEvent) => void } } | undefined;
    expect(channel).toBeTruthy();
    const before = calls("claude_usage").length;
    usageState = "warn";
    await act(async () => channel!.onEvent.onmessage({ type: "failed", reason: "limit", message: "한도" }));
    await settle();
    expect(calls("claude_usage").length).toBe(before + 1);
    expect(meter("5시간 사용량").getAttribute("aria-valuenow")).toBe("86");
    expect(calls("claude_usage_probe")).toHaveLength(0);
  });

  it("sums this month's diagrams and shows each one's run in its menu, old ones included", async () => {
    saved = [meta("d1", { costUsd: 0.8412, numTurns: 38, inputTokens: 1_380_200, outputTokens: 9_100 }), meta("d2")];
    render(<Harness claude="ready" start="/w/api" />);
    await settle();
    const line = document.querySelector(".dg-usage-month")!;
    expect(line.textContent).toBe("이번 달 Canopy 전체 다이어그램 2개 · 약 $0.84 (정가 환산) · 평균 4분");
    expect(line.querySelector(".dg-usage-cost")!.getAttribute("data-tip")).toContain("구독은 호출마다 청구되지 않고");
    expect(line.querySelector(".dg-usage-cost")!.getAttribute("data-tip")).toContain("빠져 있습니다");

    fireEvent.click(screen.getByRole("button", { name: "다이어그램 d1 메뉴" }));
    expect([...screen.getByRole("menu").querySelectorAll(".dg-run-facts > div")].map((e) => e.textContent)).toEqual(["만드는 데 4분 12초 · 38턴", "약 $0.84 (정가 환산)", "입력 토큰 1.4M · 출력 토큰 9K"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "다이어그램 d2 메뉴" }));
    expect(screen.getByRole("menu").textContent).not.toContain("정가 환산");
    expect(screen.getByRole("menu").querySelector(".dg-run-facts")!.textContent).toBe("만드는 데 4분 12초");
  });
});
