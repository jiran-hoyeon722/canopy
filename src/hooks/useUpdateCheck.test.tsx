// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const openUrl = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.5.2" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));

import { aboutSection, SettingsPage } from "../components/Settings";
import { UPDATE_EVERY_MS } from "../lib/update";
import { AUTO_CHECK_DELAY_MS, useUpdateCheck } from "./useUpdateCheck";

const NEWER = { current: "0.5.2", latest: "0.6.0", newer: true, url: "https://github.com/jiran-hoyeon722/canopy/releases/tag/v0.6.0" };
const SAME = { ...NEWER, latest: "0.5.2", newer: false };
const copy = vi.fn();

function Harness() {
  const u = useUpdateCheck();
  return (
    <>
      {u.banner && <div role="note">banner v{u.banner.latest}<button onClick={u.dismiss}>닫기</button></div>}
      <SettingsPage sections={[aboutSection({ ...u, onCopyInstall: copy })]} onClose={() => {}} />
    </>
  );
}

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const mount = async () => {
  render(<Harness />);
  await settle();
  await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS); });
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  invoke.mockReset().mockResolvedValue(NEWER);
  openUrl.mockReset().mockResolvedValue(undefined);
  copy.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useUpdateCheck", () => {
  it("checks on the first launch, remembers when, and offers the new version", async () => {
    await mount();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("check_update");
    expect(Number(localStorage.getItem("rgb.updateLastCheck"))).toBeGreaterThan(0);
    expect(screen.getByRole("note").textContent).toContain("banner v0.6.0");
    expect(screen.getByText("새 버전 v0.6.0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "릴리스 노트 열기" }));
    expect(openUrl).toHaveBeenCalledWith(NEWER.url);
    fireEvent.click(screen.getByRole("button", { name: "설치 명령 복사" }));
    expect(copy).toHaveBeenCalled();
  });

  it("does not check again within a day, but shows the saved result", async () => {
    localStorage.setItem("rgb.updateLastCheck", String(Date.now() - 1000));
    localStorage.setItem("rgb.updateInfo", JSON.stringify(NEWER));
    await mount();
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByText("새 버전 v0.6.0")).toBeTruthy();
  });

  it("checks again once a day has passed", async () => {
    localStorage.setItem("rgb.updateLastCheck", String(Date.now() - UPDATE_EVERY_MS - 1));
    await mount();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("re-checks a result saved by another app version instead of showing it", async () => {
    localStorage.setItem("rgb.updateLastCheck", String(Date.now() - 1000));
    localStorage.setItem("rgb.updateInfo", JSON.stringify({ ...NEWER, current: "0.4.0", latest: "0.5.2" }));
    invoke.mockResolvedValue(SAME);
    await mount();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByText(/^새 버전 v/)).toBeNull();
  });

  it("waits until the first load is past before checking", async () => {
    render(<Harness />);
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTO_CHECK_DELAY_MS - 100); });
    expect(invoke).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "지금 확인" }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("never checks on its own when turned off", async () => {
    localStorage.setItem("rgb.updateAuto", "false");
    await mount();
    expect(invoke).not.toHaveBeenCalled();
    expect((screen.getByRole("checkbox", { name: "업데이트 자동 확인" }) as HTMLInputElement).checked).toBe(false);
  });

  it("fails silently on its own, records nothing, and tries again next launch", async () => {
    invoke.mockRejectedValue("네트워크에 연결하지 못했습니다");
    await mount();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(localStorage.getItem("rgb.updateLastCheck")).toBe("0");
  });

  it("shows the error or the result of a manual check", async () => {
    localStorage.setItem("rgb.updateAuto", "false");
    await mount();
    invoke.mockRejectedValueOnce("네트워크에 연결하지 못했습니다");
    fireEvent.click(screen.getByRole("button", { name: "지금 확인" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("네트워크에 연결하지 못했습니다");
    invoke.mockResolvedValueOnce(SAME);
    fireEvent.click(screen.getByRole("button", { name: "지금 확인" }));
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("최신 버전입니다 (v0.5.2)");
  });

  it("hides the banner for good once dismissed, keeping the row in 정보", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("note")).toBeNull();
    cleanup();
    localStorage.setItem("rgb.updateLastCheck", String(Date.now()));
    await mount();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByText("새 버전 v0.6.0")).toBeTruthy();
  });
});
