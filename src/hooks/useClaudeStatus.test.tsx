// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const openUrl = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args: unknown) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.6.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));

import { SettingsPage } from "../components/Settings";
import { claudeSection } from "../components/ClaudeSettings";
import { CLAUDE_SETUP_URL, normalizeClaudeStatus } from "../lib/claude";
import { claudeStatusFor } from "../qa/handlers";
import { useClaudeStatus } from "./useClaudeStatus";

function Harness() {
  const c = useClaudeStatus();
  return (
    <>
      <output data-testid="ready">{c.status ? String(c.status.ready) : "none"}</output>
      <SettingsPage sections={[claudeSection(c)]} onClose={() => {}} />
    </>
  );
}

const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-setting="${id}"]`)!;

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(claudeStatusFor("ready"));
  openUrl.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("useClaudeStatus", () => {
  it("loads the cached status on start and forces a re-check when the window regains focus", async () => {
    render(<Harness />);
    await settle();
    expect(invoke).toHaveBeenCalledWith("claude_status", { force: false });
    expect(screen.getByTestId("ready").textContent).toBe("true");

    invoke.mockResolvedValue(claudeStatusFor("login"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(invoke).toHaveBeenLastCalledWith("claude_status", { force: true });
    expect(screen.getByTestId("ready").textContent).toBe("false");
  });

  it("shows each step's state in Settings", async () => {
    invoke.mockResolvedValue(claudeStatusFor("none"));
    render(<Harness />);
    await settle();
    expect(within(row("claude.cli")).getByText("없음")).toBeTruthy();
    expect(within(row("claude.login")).getByText("대기")).toBeTruthy();
    expect(within(row("claude.skill")).getByText("대기")).toBeTruthy();

    invoke.mockResolvedValue(claudeStatusFor("login"));
    fireEvent.click(screen.getByRole("button", { name: "지금 다시 확인" }));
    await settle();
    expect(invoke).toHaveBeenLastCalledWith("claude_status", { force: true });
    expect(within(row("claude.cli")).getByText("2.1.339")).toBeTruthy();
    expect(within(row("claude.login")).getByText("필요")).toBeTruthy();

    invoke.mockResolvedValue(claudeStatusFor("skill"));
    fireEvent.click(screen.getByRole("button", { name: "지금 다시 확인" }));
    await settle();
    expect(within(row("claude.login")).getByText("로그인됨")).toBeTruthy();
    expect(within(row("claude.skill")).getByText("필요")).toBeTruthy();

    invoke.mockResolvedValue(claudeStatusFor("ready"));
    fireEvent.click(screen.getByRole("button", { name: "지금 다시 확인" }));
    await settle();
    expect(within(row("claude.skill")).getByText("Archify")).toBeTruthy();
    expect(within(row("claude.ocSkill")).getByText("oc-diagram")).toBeTruthy();
    expect(screen.getByText("로그인 정보는 Canopy가 읽거나 저장하지 않습니다.")).toBeTruthy();
  });

  it("opens the official install docs", async () => {
    render(<Harness />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "설치 방법 보기" }));
    expect(openUrl).toHaveBeenCalledWith(CLAUDE_SETUP_URL);
  });

  it("reports a failed check without claiming a state", async () => {
    invoke.mockRejectedValue("boom");
    render(<Harness />);
    await settle();
    expect(screen.getByTestId("ready").textContent).toBe("none");
    expect(within(row("claude.cli")).getByText("확인 실패")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("boom");
  });
});

describe("normalizeClaudeStatus", () => {
  it("rejects malformed answers and treats an unknown login as unknown", () => {
    expect(normalizeClaudeStatus(null)).toBeNull();
    expect(normalizeClaudeStatus({ cli: {} })).toBeNull();
    const s = normalizeClaudeStatus({ cli: { found: true, version: 3 }, login: "weird", skills: { archify: true }, ready: true, checkedAt: 5 });
    expect(s).toEqual({ cli: { found: true, path: undefined, version: undefined }, login: "unknown", skills: { archify: true, ocDiagram: false }, ready: true, checkedAt: 5 });
  });
});
