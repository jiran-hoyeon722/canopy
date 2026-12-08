// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
let emit: ((e: { payload: unknown }) => void) | null = null;
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args: unknown) => invoke(cmd, args), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (_: string, cb: (e: { payload: unknown }) => void) => { emit = cb; return () => {}; } }));

import { useDiagrams } from "./useDiagrams";

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

beforeEach(() => {
  emit = null;
  invoke.mockReset().mockImplementation(async (cmd: string) => (cmd === "diagram_jobs" || cmd === "diagram_list" ? [] : null));
});
afterEach(cleanup);

describe("useDiagrams", () => {
  it("still tells a failure of a job that ended before diagram_jobs could name it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onFailed = vi.fn();
    function H() { useDiagrams(true, () => {}, onFailed); return null; }
    render(<H />);
    await settle();
    act(() => emit!({ payload: { jobId: "j1", type: "failed", reason: "auth", message: "로그인 필요" } }));
    act(() => emit!({ payload: { jobId: "j2", type: "failed", reason: "cancelled", message: "" } }));
    await act(async () => { vi.advanceTimersByTime(60); });
    await settle();
    vi.useRealTimers();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0][0]).toMatchObject({ jobId: "j1", repoPath: "", reason: "auth", message: "로그인 필요" });
  });
});
