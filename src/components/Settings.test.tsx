// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getVersion = vi.fn();
const openUrl = vi.fn();
vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => getVersion() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));

import { AboutSection, REPO_URL, SettingsDialog, SettingsRow, SettingsSection } from "./Settings";

beforeEach(() => {
  getVersion.mockReset().mockResolvedValue("0.2.0");
  openUrl.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

const renderDialog = (onClose = vi.fn()) => {
  render(
    <>
      <button>열기</button>
      <SettingsDialog onClose={onClose}>
        <SettingsSection title="그래프">
          <SettingsRow label="원격 브랜치 표시" hint="설명" control={<input type="checkbox" aria-label="원격 브랜치 표시" />} />
        </SettingsSection>
        <SettingsSection title="동기화">
          <SettingsRow label="자동 fetch" control={<select aria-label="자동 fetch"><option>5분</option></select>} />
        </SettingsSection>
      </SettingsDialog>
    </>,
  );
  return onClose;
};

describe("SettingsDialog", () => {
  it("is a labelled modal dialog with named sections", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog", { name: "환경설정" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("region", { name: "그래프" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "동기화" })).toBeTruthy();
    expect(screen.getByText("설명")).toBeTruthy();
  });

  it("moves focus in on open and back to the opener on close", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<SettingsDialog onClose={vi.fn()}><span /></SettingsDialog>);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "닫기" }));
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("closes on Escape before the board's shortcuts see it", () => {
    const onClose = renderDialog();
    const board = vi.fn();
    window.addEventListener("keydown", board);
    fireEvent.keyDown(document.body, { key: "Escape" });
    window.removeEventListener("keydown", board);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(board).not.toHaveBeenCalled();
  });

  it("closes from the close button and the scrim", () => {
    const onClose = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.click(screen.getByRole("button", { name: "환경설정 닫기" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("keeps Tab inside the dialog", () => {
    renderDialog();
    const close = screen.getByRole("button", { name: "닫기" });
    const last = screen.getByRole("combobox", { name: "자동 fetch" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    screen.getByRole("button", { name: "열기" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(close);
  });
});

describe("AboutSection", () => {
  it("shows the app name and the version from Tauri", async () => {
    render(<AboutSection />);
    expect(screen.getByText("Canopy")).toBeTruthy();
    expect(screen.getByText("…")).toBeTruthy();
    await act(async () => {});
    expect(screen.getByText("0.2.0")).toBeTruthy();
  });

  it("says the version is unknown when it can't be read", async () => {
    getVersion.mockRejectedValue(new Error("no tauri"));
    render(<AboutSection />);
    await act(async () => {});
    expect(screen.getByText("알 수 없음")).toBeTruthy();
  });

  it("opens the GitHub repo through the opener plugin", () => {
    render(<AboutSection />);
    fireEvent.click(screen.getByRole("button", { name: "GitHub에서 보기" }));
    expect(openUrl).toHaveBeenCalledWith(REPO_URL);
  });
});
