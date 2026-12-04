// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getVersion = vi.fn();
const openUrl = vi.fn();
vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => getVersion() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));

import { aboutSection, REPO_URL, SettingsPage, type SettingSection } from "./Settings";
import { TooltipLayer } from "./Tooltip";

beforeEach(() => {
  getVersion.mockReset().mockResolvedValue("0.2.0");
  openUrl.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

const sections = (): SettingSection[] => [
  {
    id: "general", nav: "보드", title: "일반", icon: "gear", description: "일반 설명",
    groups: [{ title: "화면", items: [{ id: "font", label: "글자 크기", hint: "UI 글자", keywords: ["font"], control: <button data-tip="크게">+</button> }] }],
  },
  {
    id: "graph", nav: "보드", title: "그래프", icon: "branch", description: "그래프 설명",
    groups: [{
      title: "표시",
      items: [
        { id: "remote", label: "원격 브랜치 표시", hint: "origin 라벨", keywords: ["remote"], control: <input type="checkbox" aria-label="원격 브랜치 표시" /> },
        { id: "merges", label: "머지 커밋 흐리게", control: <input type="checkbox" aria-label="머지 커밋 흐리게" /> },
      ],
    }],
  },
  {
    id: "sync", nav: "보드", title: "동기화", icon: "refresh", description: "동기화 설명",
    groups: [{ title: "원격 확인", items: [{ id: "fetch", label: "자동 fetch", hint: "원격 push 확인 주기", control: <select aria-label="자동 fetch"><option>5분</option></select> }] }],
  },
  aboutSection(),
];

const renderPage = (onClose = vi.fn()) => {
  render(<SettingsPage sections={sections()} onClose={onClose} />);
  return onClose;
};
const search = () => screen.getByRole("combobox", { name: "설정 검색" }) as HTMLInputElement;
const nav = () => screen.getByRole("navigation", { name: "설정 분류" });

describe("SettingsPage", () => {
  it("is a full page that shows one category at a time, picked from the sidebar", () => {
    renderPage();
    expect(screen.getByRole("region", { name: "환경설정" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "일반" })).toBeTruthy();
    expect(screen.queryByText("원격 브랜치 표시")).toBeNull();
    fireEvent.click(within(nav()).getByRole("button", { name: "그래프" }));
    expect(screen.getByRole("heading", { level: 2, name: "그래프" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "표시" })).toBeTruthy();
    expect(screen.getByText("origin 라벨")).toBeTruthy();
    expect(within(nav()).getByRole("button", { name: "그래프" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByText("글자 크기")).toBeNull();
  });

  it("moves through the categories with the arrow keys, Home and End", () => {
    renderPage();
    const items = within(nav()).getAllByRole("button");
    expect(items.map((b) => b.textContent)).toEqual(["일반", "그래프", "동기화", "정보"]);
    items[0].focus();
    fireEvent.keyDown(items[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    expect(screen.getByRole("heading", { level: 2, name: "그래프" })).toBeTruthy();
    fireEvent.keyDown(items[1], { key: "End" });
    expect(document.activeElement).toBe(items[3]);
    expect(screen.getByRole("heading", { level: 2, name: "정보" })).toBeTruthy();
    fireEvent.keyDown(items[3], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(items[3], { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
  });

  it("focuses the search box on open, and ↓ from it reaches the current category", () => {
    renderPage();
    expect(document.activeElement).toBe(search());
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(nav()).getByRole("button", { name: "일반" }));
  });

  it("search filters rows across every category and lists the hits in the sidebar", () => {
    renderPage();
    fireEvent.change(search(), { target: { value: "원격" } });
    expect(screen.queryByRole("navigation", { name: "설정 분류" })).toBeNull();
    const list = screen.getByRole("listbox", { name: "검색 결과" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["원격 브랜치 표시그래프 · 표시", "자동 fetch동기화 · 원격 확인"]);
    expect(within(list).getAllByRole("option")[0].querySelector("mark")?.textContent).toBe("원격");
    // The page shows the matching rows of both categories and nothing else.
    expect(screen.getByRole("heading", { level: 2, name: "그래프" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "동기화" })).toBeTruthy();
    expect(screen.queryByText("머지 커밋 흐리게")).toBeNull();
    expect(screen.queryByText("글자 크기")).toBeNull();
    expect(screen.getByText("검색 결과")).toBeTruthy();
  });

  it("finds rows by their keywords and says so when nothing matches", () => {
    renderPage();
    fireEvent.change(search(), { target: { value: "github" } });
    expect(within(screen.getByRole("listbox")).getByRole("option").textContent).toContain("소스 코드");
    fireEvent.change(search(), { target: { value: "없는설정" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getAllByText("‘없는설정’와 일치하는 설정이 없습니다")).toHaveLength(2);
    expect(search().getAttribute("aria-expanded")).toBe("false");
    expect(search().hasAttribute("aria-controls")).toBe(false);
    expect(screen.getByRole("status").textContent).toContain("일치하는 설정이 없습니다");
  });

  it("↑ ↓ pick a hit and Enter opens its category with that row focused", () => {
    renderPage();
    const input = search();
    fireEvent.change(input, { target: { value: "원격" } });
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[0].id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("");
    expect(screen.getByRole("heading", { level: 2, name: "동기화" })).toBeTruthy();
    const row = document.querySelector<HTMLElement>("[data-setting='fetch']")!;
    expect(document.activeElement).toBe(row);
    expect(row.classList.contains("flash")).toBe(true);
  });

  it("clicking a hit keeps focus in the search box", () => {
    renderPage();
    fireEvent.change(search(), { target: { value: "머지" } });
    const opt = screen.getByRole("option");
    expect(fireEvent.mouseDown(opt)).toBe(false);
    fireEvent.click(opt);
    expect(screen.getByRole("heading", { level: 2, name: "그래프" })).toBeTruthy();
    expect(document.activeElement).toBe(search());
  });

  it("Esc clears the search first, then closes; ⌘F returns to the search box", () => {
    const onClose = renderPage();
    const board = vi.fn((e: KeyboardEvent) => e.defaultPrevented);
    window.addEventListener("keydown", board);
    fireEvent.change(search(), { target: { value: "원격" } });
    const row = screen.getByRole("checkbox", { name: "원격 브랜치 표시" });
    row.focus();
    fireEvent.keyDown(row, { key: "f", metaKey: true });
    expect(document.activeElement).toBe(search());
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(search().value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search(), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", board);
    // The board's own handler sees each handled key as already taken.
    expect(board.mock.results.filter((r) => r.value === false)).toHaveLength(1);
  });

  it("one Esc closes the page even while a control's tooltip is showing", () => {
    const onClose = vi.fn();
    // As in the app, the tooltip layer is listening before the page opens.
    const { rerender } = render(<TooltipLayer />);
    rerender(<><TooltipLayer /><SettingsPage sections={sections()} onClose={onClose} /></>);
    const back = screen.getByRole("button", { name: "보드로 돌아가기" });
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => back.focus());
    expect(document.querySelector("[role=tooltip]:not([hidden])")?.textContent).toBe("보드로 돌아가기 (Esc · ⌘,)");
    fireEvent.keyDown(back, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves Esc to a focused terminal", () => {
    const onClose = vi.fn();
    render(<><div data-terminal=""><textarea aria-label="셸" /></div><SettingsPage sections={sections()} onClose={onClose} /></>);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "셸" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes from the back button and the close button", () => {
    const onClose = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "보드로 돌아가기" }));
    fireEvent.click(screen.getByRole("button", { name: "환경설정 닫기" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("reopened mid-exit, starts over on the first category with an empty search", () => {
    const { rerender } = render(<SettingsPage sections={sections()} onClose={vi.fn()} />);
    fireEvent.click(within(nav()).getByRole("button", { name: "그래프" }));
    fireEvent.change(search(), { target: { value: "remote" } });
    rerender(<SettingsPage sections={sections()} onClose={vi.fn()} closing />);
    rerender(<SettingsPage sections={sections()} onClose={vi.fn()} />);
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(search());
    expect(screen.getByRole("heading", { level: 2, name: "일반" })).toBeTruthy();
  });

  it("gives focus back to what had it before opening", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const { unmount } = render(<SettingsPage sections={sections()} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(search());
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("about section", () => {
  const openAbout = () => {
    renderPage();
    fireEvent.click(within(nav()).getByRole("button", { name: "정보" }));
  };

  it("shows the app name and the version from Tauri", async () => {
    openAbout();
    expect(screen.getAllByText("Canopy").length).toBeGreaterThan(0);
    expect(screen.getByText("…")).toBeTruthy();
    await act(async () => {});
    expect(screen.getByText("0.2.0")).toBeTruthy();
  });

  it("says the version is unknown when it can't be read", async () => {
    getVersion.mockRejectedValue(new Error("no tauri"));
    openAbout();
    await act(async () => {});
    expect(screen.getByText("알 수 없음")).toBeTruthy();
  });

  it("opens the GitHub repo through the opener plugin", () => {
    openAbout();
    fireEvent.click(screen.getByRole("button", { name: "GitHub에서 보기" }));
    expect(openUrl).toHaveBeenCalledWith(REPO_URL);
  });
});
