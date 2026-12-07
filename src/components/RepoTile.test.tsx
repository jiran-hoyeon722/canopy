// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { HEAD_EVENT, moveView, RepoTile, REVEAL_EVENT } from "./RepoTile";
import type { FileChange, RepoLog } from "../lib/git";
import type { LogState } from "../hooks/useBoard";
import { commit, repoLog } from "../lib/fixtures";
import { GRID_GAP, packSpan, TILE_CHROME } from "../lib/layout";
import { EASE_STD, FLIP_MS, SETTLE_MS } from "../lib/flip";
import { formatCommitAgo } from "../lib/time";
import { Icon } from "./Icon";
import { straightRuns } from "../lib/graph";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../lib/time", async (load) => {
  const real = await load<typeof import("../lib/time")>();
  return { ...real, formatCommitAgo: vi.fn(real.formatCommitAgo) };
});

vi.mock("../lib/graph", async (load) => {
  const real = await load<typeof import("../lib/graph")>();
  return { ...real, straightRuns: vi.fn(real.straightRuns) };
});

vi.mock("./Icon", async (load) => {
  const real = await load<typeof import("./Icon")>();
  return { ...real, Icon: vi.fn(real.Icon) };
});

const invokeMock = vi.mocked(invoke);

const file = (path: string): FileChange => ({
  path, oldPath: null, status: "M", additions: 2, deletions: 1, binary: false, truncated: false, missing: false, patch: "@@ -1 +1 @@\n-a\n+b\n",
});

const main = { name: "main", kind: "local" as const, isHead: true };
const base = repoLog([
  commit("ccccccc1", ["bbbbbbb1"], 300, [main], "세 번째 커밋"),
  commit("bbbbbbb1", ["aaaaaaa1"], 200, [], "두 번째 커밋"),
  commit("aaaaaaa1", [], 100, [], "첫 커밋"),
]);

const state = (data: RepoLog): LogState => ({ data, loading: false });

function setup(log: LogState | undefined = state(base)) {
  const props = {
    repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null },
    maxed: false,
    showRemote: true,
    freshCount: 0,
    fetching: false,
    onToggleMax: vi.fn(),
    onMarkSeen: vi.fn(),
    onRefresh: vi.fn(),
    onFetch: vi.fn(),
    onOpenDiff: vi.fn(),
  };
  const view = render(<RepoTile {...props} log={log} />);
  const rerender = (next: LogState) => view.rerender(<RepoTile {...props} log={next} />);
  return { props, view, rerender };
}

const row = (subject: string) => screen.getByRole("option", { name: new RegExp(subject) });
const body = (container: HTMLElement) => container.querySelector(".tile-body") as HTMLDivElement;

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "commit_diff") return [file("src/app.ts"), file("README.md")];
    throw new Error(`unexpected ${cmd}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RepoTile interactions", () => {
  it("expands a row on click and collapses it on a second click", async () => {
    setup();
    fireEvent.click(row("두 번째 커밋"));
    expect(row("두 번째 커밋").getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("app.ts")).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "bbbbbbb1", compareTo: null });

    fireEvent.click(row("두 번째 커밋"));
    expect(row("두 번째 커밋").getAttribute("aria-selected")).toBe("false");
    await waitFor(() => expect(screen.queryByText("app.ts")).toBeNull());
  });

  it("compares two commits with a Cmd-click", async () => {
    setup();
    fireEvent.click(row("세 번째 커밋"));
    fireEvent.click(row("첫 커밋"), { metaKey: true });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "ccccccc1", compareTo: "aaaaaaa1" }),
    );
    expect(row("첫 커밋").className).toContain("cmp");
    expect(screen.getByText(/ccccccc ↔ aaaaaaa 비교/)).toBeTruthy();
  });

  it("opens the context menu on right-click and keeps it inside the window", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 400 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
    setup();
    fireEvent.contextMenu(row("두 번째 커밋"), { clientX: 390, clientY: 40 });
    const menu = screen.getByRole("menu");
    expect(menu.style.left).toBe("170px");
    expect(menu.style.top).toBe("40px");
    expect(screen.getByRole("menuitem", { name: "커밋 해시 복사" })).toBeTruthy();
    expect((screen.getByRole("menuitem", { name: "선택한 커밋과 비교" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "메뉴 닫기" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("compares through the context menu once a commit is selected", async () => {
    setup();
    fireEvent.click(row("세 번째 커밋"));
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "선택한 커밋과 비교" }));
    expect(row("첫 커밋").className).toContain("cmp");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "ccccccc1", compareTo: "aaaaaaa1" }),
    );
  });

  it("asks the board to open the diff drawer when a file is clicked", async () => {
    const { props } = setup();
    fireEvent.click(row("두 번째 커밋"));
    fireEvent.click(await screen.findByRole("button", { name: /README\.md/ }));
    expect(props.onOpenDiff).toHaveBeenCalledWith(
      expect.objectContaining({ repoName: "sample", path: "README.md", range: "bbbbbbb ↔ 부모 aaaaaaa" }),
    );
    expect(props.onOpenDiff.mock.calls[0][0].files).toHaveLength(2);
  });
});

describe("RepoTile live updates", () => {
  const withNew = repoLog([commit("ddddddd1", ["ccccccc1"], 400, [main], "추가된 커밋"), ...base.commits.map((c) => ({ ...c, refs: [] }))]);

  it("keeps the expanded row and the compare pick when a new log arrives", async () => {
    const { rerender } = setup();
    fireEvent.click(row("세 번째 커밋"));
    fireEvent.click(row("첫 커밋"), { metaKey: true });
    rerender(state(withNew));
    expect(row("추가된 커밋")).toBeTruthy();
    expect(row("세 번째 커밋").getAttribute("aria-selected")).toBe("true");
    expect(row("첫 커밋").className).toContain("cmp");
    expect(screen.queryByText("선택한 커밋이 히스토리에서 사라졌습니다")).toBeNull();
    await screen.findByText("app.ts");
  });

  it("announces only the rewrite message and keeps focus in the tile when its banners are dismissed", () => {
    const { rerender } = setup();
    fireEvent.click(row("세 번째 커밋"));
    rerender(state(repoLog([commit("eeeeeee1", ["bbbbbbb1"], 300, [main], "고친 커밋"), ...base.commits.slice(1)])));
    expect(screen.getByRole("status").textContent).toBe("히스토리가 다시 쓰였습니다");
    const ok = screen.getByRole("button", { name: "확인" });
    ok.focus();
    fireEvent.click(ok);
    expect(screen.queryByText("히스토리가 다시 쓰였습니다")).toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("option");
    const close = screen.getByRole("button", { name: "닫기" });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement?.getAttribute("role")).toBe("option");
  });

  it("drops the selection and says so when the commit left the history", () => {
    const { rerender } = setup();
    fireEvent.click(row("세 번째 커밋"));
    const amended = repoLog([commit("eeeeeee1", ["bbbbbbb1"], 300, [main], "고친 커밋"), ...base.commits.slice(1)]);
    rerender(state(amended));
    expect(screen.getByText("선택한 커밋이 히스토리에서 사라졌습니다")).toBeTruthy();
    expect(screen.getByText("히스토리가 다시 쓰였습니다")).toBeTruthy();
    expect(screen.getAllByRole("option").filter((b) => b.getAttribute("aria-selected") === "true")).toHaveLength(0);
  });

  it("holds the scroll position and shows a new-commit pill when scrolled down", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    el.scrollTop = 52;
    rerender(state(withNew));
    expect(el.scrollTop).toBe(78);
    fireEvent.click(screen.getByRole("button", { name: "↑ 새 커밋 1" }));
    expect(screen.queryByRole("button", { name: /↑ 새 커밋/ })).toBeNull();
  });

  it("highlights rows from the pill only after the smooth scroll ends, without sliding them in again", () => {
    vi.useFakeTimers();
    const { view, rerender } = setup();
    const el = body(view.container);
    el.scrollTop = 52;
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo as unknown as typeof el.scrollTo;
    rerender(state(withNew));
    fireEvent.click(screen.getByRole("button", { name: "↑ 새 커밋 1" }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    expect(row("추가된 커밋").className).not.toMatch(/row-(hi|new)/);
    act(() => {
      el.dispatchEvent(new Event("scrollend"));
    });
    expect(row("추가된 커밋").className).toContain("row-hi");
    expect(row("추가된 커밋").className).not.toContain("row-new");
  });

  it("falls back to a timer when the webview never fires scrollend", () => {
    vi.useFakeTimers();
    const { view, rerender } = setup();
    const el = body(view.container);
    el.scrollTop = 52;
    el.scrollTo = vi.fn() as unknown as typeof el.scrollTo;
    rerender(state(withNew));
    fireEvent.click(screen.getByRole("button", { name: "↑ 새 커밋 1" }));
    act(() => vi.advanceTimersByTime(500));
    expect(row("추가된 커밋").className).toContain("row-hi");
  });

  it("inserts new commits at the top with a highlight when the tile is at the top", () => {
    const { view, rerender } = setup();
    rerender(state(withNew));
    expect(body(view.container).scrollTop).toBe(0);
    expect(row("추가된 커밋").className).toContain("row-new");
    expect(screen.queryByRole("button", { name: /↑ 새 커밋/ })).toBeNull();
  });

  it("shows the previous branch next to the chip after a checkout", () => {
    const { rerender } = setup();
    rerender(state(repoLog(base.commits, { branch: "feat" })));
    expect(screen.getByText("feat")).toBeTruthy();
    expect(screen.getByText("← main")).toBeTruthy();
  });

  it("clears the previous-branch note when the user types into the tile", () => {
    const { view, rerender } = setup();
    rerender(state(repoLog(base.commits, { branch: "feat" })));
    expect(screen.getByText("← main")).toBeTruthy();
    fireEvent.keyDown(view.container.querySelector(".rows") as HTMLElement, { key: "j" });
    expect(screen.queryByText("← main")).toBeNull();
  });

  it("under reduced motion keeps the new-row bar until a keyboard acknowledge", () => {
    // The row-flash stagger is module-wide; start a fresh burst so earlier tests' flashes can't use up its slots.
    vi.useFakeTimers({ now: Date.now() + 60_000 });
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      const { view, rerender } = setup();
      rerender(state(withNew));
      expect(row("추가된 커밋").className).toContain("row-new");
      fireEvent.keyDown(view.container.querySelector(".rows") as HTMLElement, { key: "j" });
      expect(row("추가된 커밋").className).not.toContain("row-new");
    } finally {
      window.matchMedia = original;
    }
  });

  it("crossfades the branch chip: the old label fades out over the new one", () => {
    vi.useFakeTimers();
    const { view, rerender } = setup();
    rerender(state(repoLog(base.commits, { branch: "feat" })));
    const out = view.container.querySelector(".chip-out");
    expect(out?.textContent).toBe("main");
    expect(out?.getAttribute("aria-hidden")).toBe("true");
    act(() => vi.advanceTimersByTime(150));
    expect(view.container.querySelector(".chip-out")).toBeNull();
  });
});

describe("RepoTile loading and errors", () => {
  it("shows a skeleton only when the first load takes over 300ms", () => {
    vi.useFakeTimers();
    const { view } = setup({ loading: false });
    expect(view.container.querySelector(".skeleton")).toBeNull();
    act(() => vi.advanceTimersByTime(300));
    expect(view.container.querySelector(".skeleton")).not.toBeNull();
    expect(view.container.querySelector(".skeleton")!.classList.contains("shimmer")).toBe(true);
  });

  it("keeps the last graph and moves a refresh error into the header", () => {
    setup({ data: base, error: "git 실행 실패", loading: false });
    expect(row("세 번째 커밋")).toBeTruthy();
    expect(screen.getByRole("img", { name: "갱신 실패" }).getAttribute("title")).toContain("git 실행 실패");
  });

  it("puts the error in the body when nothing ever loaded", () => {
    setup({ error: "git 레포가 아닙니다", loading: false });
    expect(screen.getByText("git 레포가 아닙니다")).toBeTruthy();
  });

  it("calls back with the repo path so the board can pass stable handlers", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    fireEvent.click(screen.getByRole("button", { name: "git fetch" }));
    fireEvent.click(screen.getByRole("button", { name: "크게 보기" }));
    expect(props.onRefresh).toHaveBeenCalledWith("/w/sample");
    expect(props.onFetch).toHaveBeenCalledWith("/w/sample");
    expect(props.onToggleMax).toHaveBeenCalledWith("/w/sample");
  });
});

describe("RepoTile keyboard", () => {
  const key = (el: Element, k: string, extra: Record<string, unknown> = {}) => fireEvent.keyDown(el, { key: k, ...extra });

  it("is one tab stop and moves focus with arrows and j/k", () => {
    setup();
    const tabbable = screen.getAllByRole("option").filter((o) => o.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    row("세 번째 커밋").focus();
    key(row("세 번째 커밋"), "ArrowDown");
    expect(document.activeElement).toBe(row("두 번째 커밋"));
    key(row("두 번째 커밋"), "j");
    expect(document.activeElement).toBe(row("첫 커밋"));
    key(row("첫 커밋"), "k");
    expect(document.activeElement).toBe(row("두 번째 커밋"));
    expect(row("두 번째 커밋").tabIndex).toBe(0);
  });

  it("opens with Enter, lets the detail follow the cursor, and closes with Esc", async () => {
    setup();
    row("세 번째 커밋").focus();
    key(row("세 번째 커밋"), "Enter");
    expect(row("세 번째 커밋").getAttribute("aria-selected")).toBe("true");
    key(row("세 번째 커밋"), "ArrowDown");
    expect(row("두 번째 커밋").getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "bbbbbbb1", compareTo: null }));
    key(row("두 번째 커밋"), "Escape");
    expect(row("두 번째 커밋").getAttribute("aria-selected")).toBe("false");
    expect(document.activeElement).toBe(row("두 번째 커밋"));
  });

  it("reads the diff only for the row the arrow keys stop on, and ignores answers for rows left behind", async () => {
    vi.useFakeTimers();
    setup();
    row("세 번째 커밋").focus();
    key(row("세 번째 커밋"), "Enter");
    expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "ccccccc1", compareTo: null });
    invokeMock.mockClear();
    key(row("세 번째 커밋"), "ArrowDown");
    act(() => vi.advanceTimersByTime(60));
    key(row("두 번째 커밋"), "ArrowDown");
    expect(row("첫 커밋").getAttribute("aria-selected")).toBe("true");
    expect(invokeMock).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(130));
    expect(invokeMock.mock.calls).toEqual([["commit_diff", { path: "/w/sample", sha: "aaaaaaa1", compareTo: null }]]);
  });

  it("says when the diff had too many files to read every patch", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "commit_diff") return [file("a.ts"), file("b.ts"), { ...file("c.ts"), omitted: true, patch: "" }];
      throw new Error(`unexpected ${cmd}`);
    });
    setup();
    fireEvent.click(row("두 번째 커밋"));
    expect(await screen.findByText("파일이 많아 일부만 표시합니다 (2/3)")).toBeTruthy();
  });

  it("jumps to the first parent with ⌘↓ and marks a comparison with x", () => {
    setup();
    row("세 번째 커밋").focus();
    key(row("세 번째 커밋"), "x");
    key(row("세 번째 커밋"), "ArrowDown", { metaKey: true });
    expect(document.activeElement).toBe(row("두 번째 커밋"));
    key(row("두 번째 커밋"), "ArrowDown");
    key(row("첫 커밋"), "x");
    expect(row("세 번째 커밋").className).toContain("on");
    expect(row("첫 커밋").className).toContain("cmp");
  });

  it("goes to the HEAD row with h", () => {
    setup(state(repoLog(base.commits, { head: "bbbbbbb1" })));
    row("세 번째 커밋").focus();
    key(row("세 번째 커밋"), "h");
    expect(document.activeElement).toBe(row("두 번째 커밋"));
  });
});

describe("RepoTile context menu", () => {
  it("opens from the keyboard, focuses the first item, and returns focus on Esc", () => {
    setup();
    row("두 번째 커밋").focus();
    fireEvent.keyDown(row("두 번째 커밋"), { key: "F10", shiftKey: true });
    const copy = screen.getByRole("menuitem", { name: "커밋 해시 복사" });
    expect(document.activeElement).toBe(copy);
    fireEvent.keyDown(copy, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(row("두 번째 커밋"));
  });

  it("explains why comparing is disabled", () => {
    setup();
    fireEvent.contextMenu(row("두 번째 커밋"), { clientX: 10, clientY: 10 });
    const cmp = screen.getByRole("menuitem", { name: "선택한 커밋과 비교" });
    expect(document.getElementById(cmp.getAttribute("aria-describedby")!)?.textContent).toBe("먼저 다른 커밋을 선택하세요");
  });

  it("confirms a copy in place for 800ms before closing", () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    setup();
    fireEvent.contextMenu(row("두 번째 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "커밋 해시 복사" }));
    expect(writeText).toHaveBeenCalledWith("bbbbbbb1");
    expect(screen.getByRole("menuitem", { name: "복사됨 ✓" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(800));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("RepoTile header, pills and search", () => {
  it("shows ahead/behind, uncommitted count and the last commit age", () => {
    setup(state(repoLog(base.commits, { ahead: 2, behind: 1, uncommitted: 3 })));
    expect(screen.getByText("↑2")).toBeTruthy();
    expect(screen.getByText("↓1")).toBeTruthy();
    expect(screen.getByText("● 3")).toBeTruthy();
    expect(screen.queryByText("원격 없음")).toBeNull();
    expect(screen.queryByText(/^stash/)).toBeNull();
  });

  it("marks branches never pushed and counts stashes, with tooltips", () => {
    setup(state(repoLog(base.commits, { hasUpstream: false, unpushedBranches: ["main", "wip"], stashes: 2 })));
    expect(screen.getByText("원격 없음").getAttribute("title")).toBe("push된 적 없는 브랜치 2개: main (현재), wip · 원격 추적 브랜치 없음");
    expect(screen.getByText("stash 2").getAttribute("title")).toBe("stash에 보관한 변경 2개 (git stash list)");
  });

  it("folds a local branch and its remote twin into one pill and collapses extras into +N", () => {
    const refs = [
      { name: "main", kind: "local" as const, isHead: true },
      { name: "origin/main", kind: "remote" as const, isHead: false },
      { name: "a", kind: "local" as const, isHead: false },
      { name: "b", kind: "local" as const, isHead: false },
      { name: "c", kind: "local" as const, isHead: false },
    ];
    const { view } = setup(state(repoLog([commit("ccccccc1", [], 1, refs, "많은 ref")])));
    const pills = [...view.container.querySelectorAll(".commit-row .pill")].map((p) => p.textContent);
    expect(pills).toEqual(["mainorigin", "a", "+2"]);
    expect(view.container.querySelector(".commit-row .pill-twin")?.getAttribute("aria-label")).toBe("origin/main과 같은 커밋");
    expect(view.container.querySelectorAll(".commit-row .pill-icon svg")).toHaveLength(2);
    expect(screen.getByLabelText("외 2개: b, c")).toBeTruthy();
  });

  it("highlights matching rows without hiding the others", () => {
    const { view } = setup();
    view.rerender(
      <RepoTile repo={{ path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }} log={state(base)} maxed={false} showRemote freshCount={0} fetching={false}
        search={{ shas: new Set(["bbbbbbb1"]), terms: ["두 번째"] }}
        onToggleMax={vi.fn()} onMarkSeen={vi.fn()} onRefresh={vi.fn()} onFetch={vi.fn()} onOpenDiff={vi.fn()} />,
    );
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(row("두 번째 커밋").className).toContain("match");
    expect(row("세 번째 커밋").className).not.toContain("match");
    expect(row("두 번째 커밋").querySelector("mark")?.textContent).toBe("두 번째");
  });

  it("marks a refined search in the rows without rendering the tile's header again", () => {
    const log = state(base);
    const { props, view } = setup(log);
    const headerRenders = () => vi.mocked(Icon).mock.calls.filter(([p]) => p.name === "expand").length;
    const at = (search: { shas: Set<string>; terms: string[] }) => view.rerender(<RepoTile {...props} log={log} search={search} />);
    at({ shas: new Set(["bbbbbbb1", "ccccccc1"]), terms: ["번"] });
    const before = headerRenders();
    expect(before).toBeGreaterThan(0);
    at({ shas: new Set(["bbbbbbb1"]), terms: ["두 번"] });
    expect(row("두 번째 커밋").querySelector("mark")?.textContent).toBe("두 번");
    expect(row("세 번째 커밋").className).not.toContain("match");
    expect(row("세 번째 커밋").querySelector("mark")).toBeNull();
    expect(headerRenders()).toBe(before);
  });

  it("keeps the graph drawing when only the searched words change", () => {
    const log = state(base);
    const { props, view } = setup(log);
    const at = (search: { shas: Set<string>; terms: string[] }) => view.rerender(<RepoTile {...props} log={log} search={search} />);
    at({ shas: new Set(["bbbbbbb1", "ccccccc1"]), terms: ["번"] });
    const builds = vi.mocked(straightRuns).mock.calls.length;
    expect(builds).toBeGreaterThan(0);
    at({ shas: new Set(["bbbbbbb1"]), terms: ["두 번"] });
    expect(vi.mocked(straightRuns).mock.calls.length).toBe(builds);
    expect(row("두 번째 커밋").querySelector("mark")?.textContent).toBe("두 번");
  });

  it("draws every row at full strength unless muting is turned on in settings", () => {
    const log = state(repoLog([
      commit("fffffff1", ["aaaaaaa1"], 400, [{ name: "feature", kind: "local", isHead: false }], "다른 브랜치"),
      commit("mmmmmmm1", ["bbbbbbb1", "aaaaaaa1"], 300, [main], "머지 커밋"),
      commit("eeeeeee1", ["bbbbbbb1"], 250, [], "옛 머지"),
      commit("bbbbbbb1", ["aaaaaaa1"], 200, [], "두 번째 커밋"),
      commit("aaaaaaa1", [], 100, [], "첫 커밋"),
    ], { head: "eeeeeee1", uncommitted: 1 }));
    const { view, props } = setup(log);
    expect(view.container.querySelectorAll(".commit-row.faint")).toHaveLength(0);

    view.rerender(<RepoTile {...props} log={log} muteMerges />);
    expect(row("머지 커밋").className).toContain("faint");
    expect(row("다른 브랜치").className).not.toContain("faint");

    view.rerender(<RepoTile {...props} log={log} muteNonAncestors />);
    expect(row("다른 브랜치").className).toContain("faint");
    expect(row("옛 머지").className).not.toContain("faint");
    expect(row("두 번째 커밋").className).not.toContain("faint");
    const wt = view.container.querySelector(".commit-row .subject.wt")!.closest(".commit-row")!;
    expect(wt.className).not.toContain("faint");
  });

  it("acknowledges new commits when a fresh row is opened or the badge is pressed", () => {
    const { view, props } = setup();
    view.rerender(<RepoTile {...props} log={state(base)} freshCount={1} />);
    fireEvent.click(screen.getByRole("button", { name: "새 커밋 1" }));
    expect(props.onMarkSeen).toHaveBeenCalledWith("/w/sample");
    props.onMarkSeen.mockClear();
    fireEvent.click(row("세 번째 커밋"));
    expect(props.onMarkSeen).toHaveBeenCalledWith("/w/sample");
  });

  it("moves keyboard focus to the tile's current row when the badge removes itself", () => {
    const { view, props } = setup();
    view.rerender(<RepoTile {...props} log={state(base)} freshCount={1} />);
    const badge = screen.getByRole("button", { name: "새 커밋 1" });
    badge.focus();
    fireEvent.click(badge);
    expect(props.onMarkSeen).toHaveBeenCalledWith("/w/sample");
    expect(document.activeElement?.getAttribute("role")).toBe("option");
  });
});

describe("RepoTile review fixes", () => {
  it("pins an already open row with x so the next pick becomes B", () => {
    setup();
    row("세 번째 커밋").focus();
    fireEvent.keyDown(row("세 번째 커밋"), { key: "Enter" });
    fireEvent.keyDown(row("세 번째 커밋"), { key: "x" });
    fireEvent.keyDown(row("세 번째 커밋"), { key: "ArrowDown" });
    expect(row("세 번째 커밋").className).toContain("on");
    fireEvent.keyDown(row("두 번째 커밋"), { key: "x" });
    expect(row("세 번째 커밋").className).toContain("on");
    expect(row("두 번째 커밋").className).toContain("cmp");
  });

  it("does not scroll when the grown body will hold the opened row and its detail", () => {
    const many = repoLog(Array.from({ length: 16 }, (_, i) => commit(`s${String(15 - i).padStart(7, "0")}`, i < 15 ? [`s${String(14 - i).padStart(7, "0")}`] : [], 1000 - i, [], `커밋 ${i}번`)));
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    const { view } = setup(state(many));
    const el = body(view.container);
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 320 });
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo as unknown as typeof el.scrollTo;
    fireEvent.click(row("커밋 10번"));
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.click(row("커밋 10번"));
    fireEvent.click(row("커밋 15번"));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 15 * 26 + 26 + 220 - (12 * 26 + 220 + 8) }));
    raf.mockRestore();
  });

  it("closes a menu with no enabled item on Esc", () => {
    setup(state(repoLog(base.commits, { uncommitted: 2 })));
    fireEvent.contextMenu(row("작업 중 변경"), { clientX: 10, clientY: 10 });
    const menu = screen.getByRole("menu");
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the open detail and its file buttons out of the listbox", async () => {
    setup();
    fireEvent.click(row("두 번째 커밋"));
    await screen.findByRole("button", { name: /app\.ts/ });
    const listbox = screen.getByRole("listbox");
    const owned = listbox.getAttribute("aria-owns")!.split(" ");
    expect(screen.getAllByRole("option").map((o) => o.id)).toEqual(owned);
    expect(listbox.contains(screen.getByRole("region", { name: "커밋 상세" }))).toBe(false);
  });

  it("takes the newest IntersectionObserver entry when several arrive at once", () => {
    let fire: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {};
    const IO = vi.fn(function (this: unknown, cb: typeof fire) {
      fire = cb;
      return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
    });
    vi.stubGlobal("IntersectionObserver", IO);
    const onVisible = vi.fn();
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(), onVisible,
    };
    const view = render(<RepoTile {...props} log={state(base)} />);
    const target = view.container.querySelector("article")!;
    act(() => fire([{ isIntersecting: true, target }, { isIntersecting: false, target }]));
    expect(onVisible).toHaveBeenLastCalledWith("/w/sample", false);
    vi.unstubAllGlobals();
  });
});

describe("RepoTile far from view", () => {
  const props = {
    repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
    onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
  };
  // The observer with a rootMargin watches for the tile nearing the viewport; the other tracks plain visibility.
  // `cb` answers for the tile it last observed, as the shared observer routes entries by target.
  const stubIO = () => {
    const observers: { cb: (e: { isIntersecting: boolean }[]) => void; opts?: IntersectionObserverInit }[] = [];
    vi.stubGlobal("IntersectionObserver", vi.fn(function (this: unknown, cb: (e: { isIntersecting: boolean; target: Element }[]) => void, opts?: IntersectionObserverInit) {
      let target: Element | null = null;
      observers.push({ cb: (e) => cb(e.map((x) => ({ ...x, target: target! }))), opts });
      return { observe: vi.fn((el: Element) => (target = el)), unobserve: vi.fn(), disconnect: vi.fn() };
    }));
    return observers;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("builds no rows until the tile nears the board's viewport", () => {
    const observers = stubIO();
    const view = render(<RepoTile {...props} log={state(base)} />);
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(view.container.querySelector(".tile-name")?.textContent).toBe("sample");
    const near = observers.find((o) => o.opts?.rootMargin)!;
    act(() => near.cb([{ isIntersecting: true }]));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("builds its rows at once on the reveal event, and when maxed", () => {
    stubIO();
    const view = render(<RepoTile {...props} log={state(base)} />);
    view.container.querySelector("article")!.dispatchEvent(new Event(REVEAL_EVENT));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    cleanup();
    render(<RepoTile {...props} maxed log={state(base)} />);
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("drops its rows again when it leaves the near margin, showing a busy placeholder", () => {
    const observers = stubIO();
    const view = render(<RepoTile {...props} log={state(base)} />);
    const body = view.container.querySelector(".tile-body")!;
    expect(body.getAttribute("aria-busy")).toBe("true");
    expect(view.container.querySelector(".skeleton")).toBeTruthy();
    // Loaded but far: a still placeholder, so an idle board keeps no shimmer running.
    expect(view.container.querySelector(".skeleton.shimmer")).toBeNull();
    const near = observers.find((o) => o.opts?.rootMargin)!;
    act(() => near.cb([{ isIntersecting: true }]));
    expect(body.getAttribute("aria-busy")).toBeNull();
    expect(view.container.querySelector(".skeleton")).toBeNull();
    act(() => near.cb([{ isIntersecting: false }]));
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(view.container.querySelector(".skeleton")).toBeTruthy();
    expect(view.container.querySelector(".skeleton.shimmer")).toBeNull();
  });

  it("shares one observer per root margin across tiles", () => {
    const observers = stubIO();
    render(<><RepoTile {...props} log={state(base)} /><RepoTile {...props} repo={{ ...props.repo, path: "/w/other", name: "other" }} log={state(base)} /></>);
    expect(observers).toHaveLength(2);
    expect(observers.filter((o) => o.opts?.rootMargin)).toHaveLength(1);
  });

  it("keeps its rows while a commit is selected", () => {
    const observers = stubIO();
    render(<RepoTile {...props} log={state(base)} />);
    const near = observers.find((o) => o.opts?.rootMargin)!;
    act(() => near.cb([{ isIntersecting: true }]));
    fireEvent.click(screen.getAllByRole("option")[0]);
    act(() => near.cb([{ isIntersecting: false }]));
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("builds rows for the active search match, not for every tile with hits", () => {
    stubIO();
    const hits = { shas: new Set(["bbbbbbb1"]), terms: [] };
    const view = render(<RepoTile {...props} log={state(base)} search={hits} />);
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    view.rerender(<RepoTile {...props} log={state(base)} search={hits} activeMatch="bbbbbbb1" />);
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });
});

describe("RepoTile P2 interactions", () => {
  it("diffs a Shift-click range from the older end's parent to the newer end", async () => {
    setup();
    fireEvent.click(row("세 번째 커밋"));
    fireEvent.click(row("두 번째 커밋"), { shiftKey: true });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "aaaaaaa1", compareTo: "ccccccc1" }),
    );
    expect(screen.getByText(/범위 bbbbbbb … ccccccc · 커밋 2개/)).toBeTruthy();
    expect(row("두 번째 커밋").className).toContain("cmp");
  });

  it("starts a range at a root commit from the empty tree", async () => {
    setup();
    fireEvent.click(row("첫 커밋"));
    fireEvent.click(row("세 번째 커밋"), { shiftKey: true });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", compareTo: "ccccccc1" }),
    );
    expect(row("두 번째 커밋").className).toContain("rng");
  });

  it("compares a commit with the working tree from the menu, even with nothing uncommitted", async () => {
    setup();
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "작업 트리와 비교" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "aaaaaaa1", compareTo: "WORKTREE" }),
    );
    expect(row("첫 커밋").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("이 커밋 이후 작업 디렉터리까지의 변경입니다.")).toBeTruthy();
  });

  it("thickens the selected commit's history and, when asked, fades commits HEAD cannot reach", () => {
    const side = { name: "side", kind: "local" as const, isHead: false };
    const log = repoLog([commit("eeeeeee1", ["aaaaaaa1"], 400, [side], "옆 브랜치"), ...base.commits], { head: "ccccccc1" });
    const { view, props } = setup(state(log));
    expect(row("옆 브랜치").className).not.toContain("faint");
    view.rerender(<RepoTile {...props} log={state(log)} muteNonAncestors />);
    expect(row("옆 브랜치").className).toContain("faint");
    expect(row("세 번째 커밋").className).not.toContain("faint");
    const thick = () => view.container.querySelectorAll("path[stroke-width='4']:not([pointer-events='none'])").length;
    expect(thick()).toBe(0);
    fireEvent.click(row("세 번째 커밋"));
    expect(thick()).toBeGreaterThan(0);
  });

  it("applies and clears a path filter from the tile", () => {
    const onPathFilter = vi.fn();
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(), onPathFilter,
    };
    const view = render(<RepoTile {...props} log={state(base)} />);
    fireEvent.click(screen.getByRole("button", { name: "경로 필터" }));
    fireEvent.change(screen.getByLabelText("경로 필터", { selector: "input" }), { target: { value: " src/lib " } });
    fireEvent.click(screen.getByRole("button", { name: "적용" }));
    expect(onPathFilter).toHaveBeenCalledWith("/w/sample", "src/lib");

    view.rerender(<RepoTile {...props} log={{ ...state(repoLog(base.commits.slice(1))), filter: "src/lib" }} />);
    expect(screen.getByText(/을 바꾼 커밋만 표시 중/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "필터 해제" }));
    expect(onPathFilter).toHaveBeenLastCalledWith("/w/sample", null);
  });

  it("drops a selection the path filter hid without the 'disappeared' banner or new-commit flashes", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(), onPathFilter: vi.fn(),
    };
    const view = render(<RepoTile {...props} log={state(base)} />);
    fireEvent.click(row("세 번째 커밋"));
    view.rerender(<RepoTile {...props} log={{ ...state(repoLog([commit("bbbbbbb1", [], 200, [], "두 번째 커밋")])), filter: "b.txt" }} />);
    expect(screen.queryByText("선택한 커밋이 히스토리에서 사라졌습니다")).toBeNull();
    expect(screen.queryByText("히스토리가 다시 쓰였습니다")).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("offers 'only this path' next to each changed file", async () => {
    const onPathFilter = vi.fn();
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(), onPathFilter,
    };
    render(<RepoTile {...props} log={state(base)} />);
    fireEvent.click(row("두 번째 커밋"));
    fireEvent.click(await screen.findByRole("button", { name: "이 경로만 보기: src/app.ts" }));
    expect(onPathFilter).toHaveBeenCalledWith("/w/sample", "src/app.ts");
  });

  it("sets the row height from the density and names the tile for view transitions", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
    };
    const view = render(<RepoTile {...props} rowH={20} log={state(base)} />);
    const tile = view.container.querySelector("article")!;
    expect(tile.style.getPropertyValue("--row-h")).toBe("20px");
    expect(tile.className).toContain("dense");
  });

  it("scales the body with the font and keeps density, not font size, deciding dense", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
    };
    const tall = repoLog(Array.from({ length: 16 }, (_, k) => commit(`t${String(15 - k).padStart(7, "0")}`, k < 15 ? [`t${String(14 - k).padStart(7, "0")}`] : [], 1000 - k, [], `커밋 ${k}번`)));
    const view = render(<RepoTile {...props} rowH={33} fontScale={18 / 14} bodyH={12 * 26 + 8} log={state(tall)} />);
    const tile = view.container.querySelector("article")!;
    expect(tile.style.getPropertyValue("--row-h")).toBe("33px");
    expect(tile.className).not.toContain("dense");
    expect(tile.style.getPropertyValue("--body-h")).toBe(`${12 * 33 + 8}px`);
    view.rerender(<RepoTile {...props} rowH={26} fontScale={18 / 14} bodyH={12 * 26 + 8} log={state(tall)} />);
    expect(tile.className).toContain("dense");
    view.rerender(<RepoTile {...props} rowH={20} fontScale={11 / 14} bodyH={12 * 26 + 8} log={state(tall)} />);
    expect(tile.className).not.toContain("dense");
    expect(tile.style.getPropertyValue("--body-h")).toBe(`${12 * 20 + 8}px`);
  });

  it("fits a preset height to few commits, keeping a row for the working tree, but never a dragged height", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(), rowH: 26, bodyH: 12 * 26 + 8,
    };
    const seven = repoLog(Array.from({ length: 7 }, (_, k) => commit(`u${String(6 - k).padStart(7, "0")}`, k < 6 ? [`u${String(5 - k).padStart(7, "0")}`] : [], 1000 - k, [], `커밋 ${k}번`)));
    const view = render(<RepoTile {...props} log={state(seven)} />);
    const bodyH = () => view.container.querySelector("article")!.style.getPropertyValue("--body-h");
    expect(bodyH()).toBe(`${8 * 26 + 8}px`);
    // Uncommitted changes take the row kept for them: the height holds.
    view.rerender(<RepoTile {...props} log={state({ ...seven, uncommitted: 2 })} />);
    expect(bodyH()).toBe(`${8 * 26 + 8}px`);
    view.rerender(<RepoTile {...props} log={state(base)} />);
    expect(bodyH()).toBe(`${4 * 26 + 8}px`);
    view.rerender(<RepoTile {...props} log={{ error: "git 레포가 아닙니다", loading: false }} />);
    expect(bodyH()).toBe(`${4 * 26 + 8}px`);
    // Still loading: the preset the skeleton fills.
    view.rerender(<RepoTile {...props} log={{ loading: true }} />);
    expect(bodyH()).toBe(`${12 * 26 + 8}px`);
    view.rerender(<RepoTile {...props} log={state(base)} customH />);
    expect(bodyH()).toBe(`${12 * 26 + 8}px`);
  });

  it("widens the text columns with the font and scales the graph column with the row", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
    };
    const cols = (c: HTMLElement) => (c.querySelector(".head-row") as HTMLElement).style.gridTemplateColumns.split(" ");
    const view = render(<RepoTile {...props} rowH={26} fontScale={1} log={state(base)} />);
    const graphW = (c: HTMLElement) => (c.querySelector(".tile") as HTMLElement).style.getPropertyValue("--graph-w");
    const [first1, ...rest1] = cols(view.container);
    // Every row takes the graph column from the tile, so a column that follows the scroll writes no row's style.
    expect(first1).toBe("var(--graph-w)");
    const graph1 = graphW(view.container);
    expect(rest1.slice(-3)).toEqual(["64px", "96px", "62px"]);
    view.rerender(<RepoTile {...props} rowH={33} fontScale={18 / 14} log={state(base)} />);
    const [, ...rest2] = cols(view.container);
    const graph2 = graphW(view.container);
    // One lane: the dot at laneW plus its radius and a 4px tail (17 + 4.5 + 4, then 22 + 5.5 + 4), rounded up.
    expect([graph1, graph2]).toEqual(["26px", "32px"]);
    expect(rest2.slice(-3)).toEqual(["82px", "123px", "80px"]);
  });
});

describe("RepoTile P2 review fixes", () => {
  const props = () => ({
    repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
    onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
  });
  const side = { name: "side", kind: "local" as const, isHead: false };
  const withSide = repoLog([commit("eeeeeee1", ["aaaaaaa1"], 400, [side], "옆 브랜치"), ...base.commits], { head: "ccccccc1" });

  it("anchors a live update with the row height on screen after a density switch", () => {
    const p = props();
    const view = render(<RepoTile {...p} rowH={26} log={state(base)} />);
    view.rerender(<RepoTile {...p} rowH={20} log={state(base)} />);
    const el = body(view.container);
    el.scrollTop = 40;
    const withNew = repoLog([commit("ddddddd1", ["ccccccc1"], 400, [main], "추가된 커밋"), ...base.commits.map((c) => ({ ...c, refs: [] }))]);
    view.rerender(<RepoTile {...p} rowH={20} log={state(withNew)} />);
    expect(el.scrollTop).toBe(60);
  });

  it("keeps a working-tree comparison's file list on screen while the status refreshes", async () => {
    const p = props();
    const view = render(<RepoTile {...p} log={state(base)} />);
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "작업 트리와 비교" }));
    await screen.findByText("app.ts");
    invokeMock.mockImplementation(() => new Promise(() => {}));
    view.rerender(<RepoTile {...p} log={state({ ...base, uncommitted: 2 })} />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText("app.ts")).toBeTruthy();
    expect(screen.queryByLabelText("파일 목록 불러오는 중")).toBeNull();
  });

  it("shimmers the file list placeholder while the files load", async () => {
    invokeMock.mockImplementation(() => new Promise(() => {}));
    render(<RepoTile {...props()} log={state(base)} />);
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "작업 트리와 비교" }));
    expect((await screen.findByLabelText("파일 목록 불러오는 중")).classList.contains("shimmer")).toBe(true);
  });

  it("fades a row but never its dot, and never a search hit, a range row or a merge HEAD", () => {
    const p = props();
    const view = render(<RepoTile {...p} muteMerges muteNonAncestors log={state(withSide)} search={{ shas: new Set(["eeeeeee1"]), terms: [] }} />);
    const dot = (i: number) => view.container.querySelectorAll("circle.dot")[i];
    expect(row("옆 브랜치").className).not.toContain("faint");
    expect(dot(0).getAttribute("opacity")).toBeNull();
    view.rerender(<RepoTile {...p} muteMerges muteNonAncestors log={state(withSide)} />);
    expect(row("옆 브랜치").className).toContain("faint");
    expect(dot(0).getAttribute("opacity")).toBeNull();

    const merge = repoLog([commit("mmmmmmm1", ["ccccccc1", "eeeeeee1"], 500, [main], "병합"), ...withSide.commits.map((c) => ({ ...c, refs: [] }))]);
    view.rerender(<RepoTile {...p} muteMerges muteNonAncestors log={state(merge)} />);
    expect(row("병합").className).not.toContain("faint");
  });

  it("falls back to a two-point compare when Shift-clicked commits are on different branches", async () => {
    setup(state(withSide));
    fireEvent.click(row("옆 브랜치"));
    fireEvent.click(row("두 번째 커밋"), { shiftKey: true });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("commit_diff", { path: "/w/sample", sha: "eeeeeee1", compareTo: "bbbbbbb1" }),
    );
    expect(screen.getByText("두 커밋이 같은 줄기에 있지 않아 두 지점 비교로 표시합니다.")).toBeTruthy();
    expect(screen.queryByText(/범위 /)).toBeNull();
  });

  it("labels the working-changes row as the plan words it, and as repo-wide under a path filter", () => {
    const p = props();
    const view = render(<RepoTile {...p} log={state({ ...base, uncommitted: 2 })} />);
    expect(row("작업 중 변경 2개").textContent).not.toContain("레포 전체");
    view.rerender(<RepoTile {...p} log={{ ...state({ ...base, uncommitted: 2 }), filter: "src" }} />);
    expect(row("작업 중 변경 2개 \\(레포 전체\\)")).toBeTruthy();
  });
});

describe("RepoTile alias and emoji", () => {
  const props = () => ({
    repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null },
    log: state(base),
    maxed: false,
    showRemote: true,
    freshCount: 0,
    fetching: false,
    onToggleMax: vi.fn(),
    onMarkSeen: vi.fn(),
    onRefresh: vi.fn(),
    onFetch: vi.fn(),
    onOpenDiff: vi.fn(),
    onLabel: vi.fn(),
  });

  it("shows the emoji and alias with the real name still visible", () => {
    render(<RepoTile {...props()} label={{ alias: "메인 웹", emoji: "🚀" }} />);
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("🚀메인 웹 (실제 이름: sample)");
    expect(heading.querySelector(".tile-emoji")?.getAttribute("aria-hidden")).toBe("true");
    expect(heading.querySelector(".tile-real")?.textContent).toBe(" (실제 이름: sample)");
    expect(heading.title).toContain("메인 웹 (sample)");
  });

  it("saves an alias and a preset emoji from the editor", () => {
    const p = props();
    render(<RepoTile {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "별칭·이모지 편집" }));
    const alias = screen.getByLabelText("별칭");
    expect(document.activeElement).toBe(alias);
    fireEvent.change(alias, { target: { value: "  사이드 " } });
    fireEvent.click(screen.getByRole("button", { name: "이모지 🔥" }));
    expect(screen.getByRole("button", { name: "이모지 🔥" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(p.onLabel).toHaveBeenCalledWith("/w/sample", { alias: "  사이드 ", emoji: "🔥" });
    expect(screen.queryByLabelText("별칭")).toBeNull();
  });

  it("keeps only the last emoji typed into the free input", () => {
    render(<RepoTile {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "별칭·이모지 편집" }));
    const emoji = screen.getByLabelText("이모지") as HTMLInputElement;
    fireEvent.change(emoji, { target: { value: "🚀🐳" } });
    expect(emoji.value).toBe("🐳");
    fireEvent.change(emoji, { target: { value: "🔥🐳" } });
    expect(emoji.value).toBe("🔥");
  });

  it("opens on a double-click of the name, cancels with Escape and clears with 지우기", () => {
    const p = props();
    const { rerender } = render(<RepoTile {...p} label={{ alias: "웹" }} />);
    const heading = screen.getByRole("heading", { level: 2 });
    expect(fireEvent.mouseDown(heading, { detail: 1 })).toBe(true);
    expect(fireEvent.mouseDown(heading, { detail: 2 })).toBe(false);
    fireEvent.doubleClick(heading);
    const alias = screen.getByLabelText("별칭") as HTMLInputElement;
    expect(alias.value).toBe("웹");
    fireEvent.keyDown(alias, { key: "Escape" });
    expect(screen.queryByLabelText("별칭")).toBeNull();
    expect(p.onLabel).not.toHaveBeenCalled();

    rerender(<RepoTile {...p} label={{ alias: "웹" }} />);
    fireEvent.click(screen.getByRole("button", { name: "별칭·이모지 편집" }));
    fireEvent.click(screen.getByRole("button", { name: "지우기" }));
    expect(p.onLabel).toHaveBeenCalledWith("/w/sample", null);
  });
});

describe("RepoTile layout controls", () => {
  const renderTile = (extra: Record<string, unknown>) => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
      onDragStart: vi.fn(), onMove: vi.fn(), onResize: vi.fn(), ...extra,
    };
    const view = render(<RepoTile {...props} log={state(base)} />);
    return { props, view };
  };

  it("moves the tile with arrow keys on the handle", () => {
    const { props } = renderTile({});
    const handle = screen.getByRole("button", { name: "sample 옮기기" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    fireEvent.keyDown(handle, { key: "a" });
    expect(props.onMove.mock.calls).toEqual([["/w/sample", -1], ["/w/sample", 1]]);
  });

  it("starts a drag from the handle and cycles the size", () => {
    const { props } = renderTile({ size: "large" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "sample 옮기기" }));
    expect(props.onDragStart).toHaveBeenCalledWith("/w/sample", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "타일 크기 바꾸기 (현재 크게)" }));
    expect(props.onResize).toHaveBeenCalledWith("/w/sample", "wide");
  });

  it("spans grid cells by size", () => {
    const { view } = renderTile({ size: "wide", colSpan: 36, bodyH: 320, customH: true });
    const tile = view.container.querySelector("article") as HTMLElement;
    expect(tile.style.gridColumn).toBe("var(--pack-col, auto) / span var(--pack-span, var(--col-span))");
    expect(tile.style.getPropertyValue("--col-span")).toBe("36");
    // Until the packer has measured it, the tile spans its estimated height: body, header and the gap under it.
    expect(tile.style.gridRow).toBe(`var(--pack-row, auto) / span var(--row-span, ${packSpan(320 + TILE_CHROME, GRID_GAP)})`);
    expect(tile.className).toContain("size-wide");
  });

  it("hides layout controls and spans while maximized", () => {
    const { view } = renderTile({ maxed: true, colSpan: 2 });
    expect(screen.queryByRole("button", { name: "sample 옮기기" })).toBeNull();
    expect(screen.queryByRole("button", { name: /타일 크기/ })).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
    expect((view.container.querySelector("article") as HTMLElement).style.gridColumn).toBe("");
  });

  it("resizes from the edge handles with the keyboard and resets on double-click", () => {
    const onResizeFree = vi.fn();
    const onResizeStart = vi.fn();
    const { view } = renderTile({ colSpan: 12, bodyH: 320, gridCols: 2, customH: true, onResizeFree, onResizeStart });
    const width = screen.getByRole("separator", { name: "sample 너비" });
    const height = screen.getByRole("separator", { name: "sample 높이" });
    expect(width.getAttribute("aria-valuemax")).toBe("24");
    fireEvent.keyDown(width, { key: "ArrowRight" });
    fireEvent.keyDown(height, { key: "ArrowUp" });
    fireEvent.doubleClick(height);
    fireEvent.doubleClick(view.container.querySelector(".resize-xy")!);
    expect(onResizeFree.mock.calls).toEqual([
      ["/w/sample", { w: 13 }], ["/w/sample", { h: 268 }], ["/w/sample", { h: null }], ["/w/sample", { w: null, h: null }],
    ]);
    fireEvent.pointerDown(width);
    expect(onResizeStart).toHaveBeenCalledWith("/w/sample", "x", expect.anything(), { cols: 2, span: 12, bodyH: 320 });
    const tile = view.container.querySelector("article") as HTMLElement;
    expect(tile.className).toContain("sized");
    expect(tile.style.getPropertyValue("--body-h")).toBe("320px");
    expect(body(view.container).style.height).toBe("calc(var(--body-h) + var(--detail-h))");
    expect(tile.style.getPropertyValue("--detail-h")).toBe("0px");
    expect(width.tabIndex).toBe(-1);
    expect(height.tabIndex).toBe(-1);
    // Out of the Tab order, so the tips must not promise arrow keys; the palette commands are the keyboard path.
    expect(width.dataset.tip).not.toMatch(/[←→]/);
    expect(height.dataset.tip).not.toMatch(/[↑↓]/);
    expect(width.dataset.tip).toContain("타일 넓히기");
    expect(height.dataset.tip).toContain("타일 높이기");
  });

  it("stops keyboard narrowing at the pixel floor the board passes down", () => {
    const onResizeFree = vi.fn();
    renderTile({ colSpan: 7, gridCols: 2, minColSpan: 7, customW: true, onResizeFree, onResizeStart: vi.fn() });
    const width = screen.getByRole("separator", { name: "sample 너비" });
    expect(width.getAttribute("aria-valuemin")).toBe("7");
    fireEvent.keyDown(width, { key: "ArrowLeft" });
    fireEvent.keyDown(width, { key: "ArrowRight" });
    expect(onResizeFree.mock.calls).toEqual([["/w/sample", { w: 7 }], ["/w/sample", { w: 8 }]]);
  });

  it("steps the width with the keyboard over widths that would leave a strip no tile fits in", () => {
    const onResizeFree = vi.fn();
    const { view } = renderTile({ colSpan: 17, gridCols: 2, minColSpan: 7, customW: true, onResizeFree, onResizeStart: vi.fn() });
    fireEvent.keyDown(screen.getByRole("separator", { name: "sample 너비" }), { key: "ArrowRight" });
    expect(onResizeFree).toHaveBeenCalledWith("/w/sample", { w: 24 });
    view.unmount();
    renderTile({ colSpan: 24, gridCols: 2, minColSpan: 7, customW: true, onResizeFree, onResizeStart: vi.fn() });
    fireEvent.keyDown(screen.getByRole("separator", { name: "sample 너비" }), { key: "ArrowLeft" });
    expect(onResizeFree).toHaveBeenLastCalledWith("/w/sample", { w: 17 });
  });

  it("steps the width with the keyboard from the width the packer shows", () => {
    const onResizeFree = vi.fn();
    const { view } = renderTile({ colSpan: 12, gridCols: 2, minColSpan: 6, onResizeFree, onResizeStart: vi.fn() });
    (view.container.querySelector("article") as HTMLElement).style.setProperty("--pack-span", "6");
    fireEvent.keyDown(screen.getByRole("separator", { name: "sample 너비" }), { key: "ArrowRight" });
    expect(onResizeFree).toHaveBeenCalledWith("/w/sample", { w: 7 });
  });

  it("tells the packer how far a tile may be narrowed or widened to fill a strip", () => {
    const span = (props: object) => {
      const { view } = renderTile({ gridCols: 2, minColSpan: 6, ...props });
      const el = view.container.querySelector("article") as HTMLElement;
      const out = [el.dataset.spanMin, el.dataset.spanMax];
      view.unmount();
      return out;
    };
    expect(span({ size: "normal", colSpan: 12 })).toEqual(["6", "24"]);
    expect(span({ size: "large", colSpan: 24 })).toEqual(["24", "24"]);
    // The width the user chose is kept as it is.
    expect(span({ size: "normal", colSpan: 18, customW: true })).toEqual(["18", "18"]);
  });

  it("cycles the preset size from an icon button like the other tools, naming the size in its label", () => {
    const onResize = vi.fn();
    const { view } = renderTile({ size: "normal", onResize, onResizeStart: vi.fn() });
    const btn = screen.getByRole("button", { name: "타일 크기 바꾸기 (현재 보통)" });
    expect(btn.className).toBe("icon-btn");
    expect(btn.textContent).toBe("");
    expect([...view.container.querySelectorAll(".tile-tools button")].some((b) => b.textContent === "보통")).toBe(false);
    fireEvent.click(btn);
    expect(onResize).toHaveBeenCalledWith("/w/sample", "large");
  });

  it("shows a manual size on the size button and clears it on the first click", () => {
    const onResizeFree = vi.fn();
    const onResize = vi.fn();
    renderTile({ size: "normal", customW: true, onResize, onResizeFree, onResizeStart: vi.fn() });
    const btn = screen.getByRole("button", { name: /직접 조절한 크기 되돌리기/ });
    // An icon as quiet as the other tools, marked by a dot rather than lit in the accent colour.
    expect(btn.className).toBe("icon-btn custom-size");
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(btn.textContent).toBe("");
    fireEvent.click(btn);
    expect(onResizeFree).toHaveBeenCalledWith("/w/sample", { w: null, h: null });
    expect(onResize).not.toHaveBeenCalled();
  });
});

describe("RepoTile row text columns", () => {
  it("sets date, author and hash in one size, drops a bot's [bot] suffix and keeps the full name in the tooltip", () => {
    const bot = { ...commit("ddddddd1", ["ccccccc1"], 400, [], "chore(deps): bump"), author: "dependabot[bot]" };
    const { view } = setup(state(repoLog([bot, ...base.commits])));
    const cells = [...row("chore\\(deps\\)").children].slice(2) as HTMLElement[];
    expect(cells.map((c) => c.className)).toEqual(["meta dim", "meta muted", "meta mono dim"]);
    expect(cells[1].textContent).toBe("dependabot");
    expect(cells[1].title).toBe("dependabot[bot]");
    expect(cells[2].textContent).toBe("ddddddd");
    expect(view.container.querySelectorAll(".small")).toHaveLength(0);
  });

  it("leaves the working-tree row's date and hash cells empty", () => {
    setup(state(repoLog(base.commits, { uncommitted: 2 })));
    const wt = row("작업 중 변경");
    const cells = [...wt.children].slice(2).map((c) => c.textContent);
    expect(cells).toEqual(["", "", ""]);
  });
});

describe("RepoTile detail height", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sizes the open detail to the taller of its two sides, never past the old fixed height", async () => {
    let need = { meta: 120, files: 70 };
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("detail-meta") ? need.meta : this.classList.contains("detail-files") ? need.files : 0;
    });
    // A 1px border on each side of the panel.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("detail") ? 2 : 0;
    });
    const { view, props } = setup();
    const tile = view.container.querySelector("article") as HTMLElement;
    fireEvent.click(row("두 번째 커밋"));
    await waitFor(() => expect(view.container.querySelector(".file-row")).not.toBeNull());
    expect(tile.style.getPropertyValue("--detail-h")).toBe(`${120 + 2 + 8}px`);
    expect((view.container.querySelector(".detail") as HTMLElement).style.height).toBe(`${120 + 2}px`);
    // A longer file list grows it, up to the 220px it used to always take.
    need = { meta: 120, files: 400 };
    view.rerender(<RepoTile {...props} log={state(base)} fontScale={1} />);
    fireEvent.click(row("세 번째 커밋"));
    await waitFor(() => expect(tile.style.getPropertyValue("--detail-h")).toBe("220px"));
  });

  it("settles once the file list arrives and only grows while it stays open", async () => {
    let need = { meta: 120, files: 40 };
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("detail-meta") ? need.meta : this.classList.contains("detail-files") ? need.files : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("detail") ? 2 : 0;
    });
    const pending: (() => void)[] = [];
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd !== "commit_diff") throw new Error(`unexpected ${cmd}`);
      return new Promise((resolve) => pending.push(() => resolve([file("src/app.ts")])));
    });
    const { view } = setup();
    const tile = view.container.querySelector("article") as HTMLElement;
    const h = () => tile.style.getPropertyValue("--detail-h");
    const arrive = async () => {
      await waitFor(() => expect(pending.length).toBeGreaterThan(0));
      await act(async () => pending.splice(0).forEach((r) => r()));
      await waitFor(() => expect(view.container.querySelector(".files-skeleton")).toBeNull());
    };

    // While the list loads the panel keeps its height (the cap, on the first open) rather than sizing to the skeleton.
    fireEvent.click(row("두 번째 커밋"));
    expect(view.container.querySelector(".files-skeleton")).not.toBeNull();
    expect(h()).toBe("220px");
    await arrive();
    expect(h()).toBe(`${120 + 2 + 8}px`);

    // Stepping to a commit that needs less leaves the rows below where they are.
    need = { meta: 60, files: 40 };
    fireEvent.click(row("세 번째 커밋"));
    expect(h()).toBe("130px");
    await arrive();
    expect(h()).toBe("130px");

    // Opened afresh, it fits the smaller commit.
    fireEvent.click(row("세 번째 커밋"));
    await waitFor(() => expect(h()).toBe("0px"));
    fireEvent.click(row("세 번째 커밋"));
    await arrive();
    expect(h()).toBe(`${60 + 2 + 8}px`);
  });
});

describe("RepoTile terminal", () => {
  it("opens an in-app terminal from the header and the commit menu", () => {
    const onTerminal = vi.fn();
    render(<RepoTile repo={{ path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }} maxed={false} showRemote freshCount={0} fetching={false}
      onToggleMax={vi.fn()} onMarkSeen={vi.fn()} onRefresh={vi.fn()} onFetch={vi.fn()} onOpenDiff={vi.fn()} onTerminal={onTerminal} log={state(base)} />);
    fireEvent.click(screen.getByRole("button", { name: "이 레포에서 터미널 열기" }));
    fireEvent.contextMenu(screen.getAllByRole("option")[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "이 레포에서 터미널 열기" }));
    expect(onTerminal.mock.calls).toEqual([["/w/sample"], ["/w/sample"]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("RepoTile narrow layout", () => {
  const props = {
    repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
    onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
  };
  const heads = (c: HTMLElement) => [...c.querySelectorAll(".head-row > span")].map((s) => s.textContent);
  let width = 0;
  beforeEach(() => {
    width = 0;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("tile-body") ? width : 0;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("picks its columns from its own width, not the board's column count", () => {
    width = 540;
    const { container } = render(<RepoTile {...props} log={state(base)} />);
    // The hash goes first, so the subject keeps its 24 letters beside a ref name.
    expect(heads(container)).toEqual(["", "설명", "날짜", "작성자"]);
    expect(container.querySelector(".commit-row")!.children).toHaveLength(4);
    cleanup();
    width = 362;
    const narrow = render(<RepoTile {...props} log={state(base)} />);
    expect(heads(narrow.container)).toEqual(["", "설명"]);
  });

  it("keeps every column in a wide tile", () => {
    width = 700;
    const { container } = render(<RepoTile {...props} log={state(base)} />);
    expect(heads(container).slice(1)).toEqual(["설명", "날짜", "작성자", "커밋"]);
  });

  it("leaves the graph header blank instead of wrapping it in a one-lane column", () => {
    width = 700;
    const { container } = render(<RepoTile {...props} log={state(base)} />);
    expect(heads(container)[0]).toBe("");
    cleanup();
    // An octopus merge puts three lanes side by side, wide enough for the label.
    const octopus = repoLog([
      commit("ddddddd1", ["ccccccc1", "eeeeeee1", "fffffff1"], 400, [main], "merge"),
      commit("fffffff1", ["aaaaaaa1"], 380, [], "f"),
      commit("eeeeeee1", ["aaaaaaa1"], 350, [], "e"),
      commit("ccccccc1", ["aaaaaaa1"], 300, [], "c"),
      commit("aaaaaaa1", [], 100, [], "a"),
    ]);
    const wide = render(<RepoTile {...props} log={state(octopus)} />);
    expect(heads(wide.container)[0]).toBe("그래프");
  });

  it("folds extra pills into +N in a very narrow tile", () => {
    width = 232;
    const refs = [main, { name: "feature/long-name", kind: "local" as const, isHead: false }];
    const log = repoLog([commit("ccccccc1", [], 300, refs, "one")]);
    const { container } = render(<RepoTile {...props} log={state(log)} />);
    const row = container.querySelector(".commit-row")!;
    expect([...row.querySelectorAll(".pill:not(.pill-more)")].map((p) => p.textContent)).toEqual(["main"]);
    expect(row.querySelector(".pill-more")?.textContent).toBe("+1");
  });

  it("keeps a short pill whole and lets the long HEAD pill give way", () => {
    width = 800;
    const refs = [{ name: "feature/JIRA-1234-long-name", kind: "local" as const, isHead: true }, { ...main, isHead: false }];
    const log = repoLog([commit("ccccccc1", [], 300, refs, "one")]);
    const { container } = render(<RepoTile {...props} log={state(log)} />);
    const pills = [...container.querySelectorAll(".commit-row .pill")];
    expect(pills.map((p) => p.classList.contains("short"))).toEqual([false, true]);
  });

  it("folds header tools behind 더보기 by the tile's width alone, so a new-commit badge does not move them", () => {
    const lineW = { v: 0 };
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("tile-body")) return lineW.v + 24;
      return this.classList.contains("tile-line") ? lineW.v : 0;
    });
    const tools = (c: HTMLElement) => [...c.querySelectorAll(".tile-tools > button")].map((b) => b.getAttribute("aria-label"));
    lineW.v = 300;
    const narrow = render(<RepoTile {...props} log={state(base)} />);
    // 300 - 200 for the title leaves four 28px slots: two tools, 더보기, 크게 보기.
    expect(tools(narrow.container)).toEqual(["git fetch", "도구 더보기", "크게 보기"]);
    narrow.rerender(<RepoTile {...props} freshCount={3} log={state(base)} />);
    expect(tools(narrow.container)).toEqual(["git fetch", "도구 더보기", "크게 보기"]);
    // The folded tools open under it with their names, and using one closes the panel.
    fireEvent.click(screen.getByRole("button", { name: "도구 더보기" }));
    const panel = screen.getByRole("group", { name: "도구 더보기" });
    expect([...panel.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["현재 브랜치로 이동", "새로고침"]);
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    expect(props.onRefresh).toHaveBeenCalledWith("/w/sample");
    expect(screen.queryByRole("group", { name: "도구 더보기" })).toBeNull();
    cleanup();
    lineW.v = 600;
    const wide = render(<RepoTile {...props} log={state(base)} />);
    expect(wide.container.querySelector(".tile-more")).toBeNull();
    wide.rerender(<RepoTile {...props} freshCount={3} log={state(base)} />);
    expect(wide.container.querySelector(".tile-more")).toBeNull();
    expect(wide.container.querySelector(".tile-title .badge")).not.toBeNull();
  });

  it("does not give a remote-only pill the icon's no-shrink class", () => {
    width = 800;
    const refs = [
      { ...main }, { name: "origin/main", kind: "remote" as const, isHead: false },
      { name: "origin/feature", kind: "remote" as const, isHead: false },
    ];
    const log = repoLog([commit("ccccccc1", [], 300, refs, "one")]);
    const { container } = render(<RepoTile {...props} log={state(log)} />);
    const row = container.querySelector(".commit-row")!;
    expect(row.querySelectorAll(".pill-twin")).toHaveLength(1);
    expect(row.querySelector(".pill-twin")!.closest(".pill")!.textContent).toContain("main");
    expect(row.querySelector(".pill.pill-remote")!.classList.contains("pill")).toBe(true);
  });

  it("marks the checked-out commit when HEAD is detached", () => {
    const log = repoLog([
      commit("ccccccc1", ["bbbbbbb1"], 300, [{ ...main, isHead: false }], "세 번째 커밋"),
      commit("bbbbbbb1", ["aaaaaaa1"], 200, [], "두 번째 커밋"),
      commit("aaaaaaa1", [], 100, [], "첫 커밋"),
    ], { branch: null, head: "bbbbbbb1" });
    const { container } = render(<RepoTile {...props} log={state(log)} />);
    const heads = container.querySelectorAll(".pill.head");
    expect(heads).toHaveLength(1);
    expect(heads[0].textContent).toBe("HEAD");
    expect(heads[0].closest(".commit-row")!.getAttribute("data-sha")).toBe("bbbbbbb1");
  });

  it("names the filtered path with the right object particle", () => {
    const { container } = render(<RepoTile {...props} log={{ ...state(base), filter: "src/lib" }} />);
    expect(container.querySelector(".path-bar")!.textContent).toContain("경로 src/lib을 바꾼 커밋만 표시 중");
  });

  it("picks 과 or 와 by how the remote name ends", () => {
    width = 800;
    const refs = [
      { ...main }, { name: "origin/main", kind: "remote" as const, isHead: false },
      { name: "release/2.4", kind: "local" as const, isHead: false }, { name: "origin/release/2.4", kind: "remote" as const, isHead: false },
    ];
    const log = repoLog([commit("ccccccc1", [], 300, refs, "one")]);
    const { container } = render(<RepoTile {...props} log={state(log)} />);
    const labels = [...container.querySelectorAll(".pill-twin")].map((el) => el.getAttribute("aria-label"));
    expect(labels).toEqual(["origin/main과 같은 커밋", "origin/release/2.4와 같은 커밋"]);
    expect(container.querySelector(".pill-twin")!.closest(".pill")!.getAttribute("title")).toBe("main · origin/main과 같은 커밋");
  });
});

describe("RepoTile row window", () => {
  const sha = (n: number) => `w${String(n).padStart(7, "0")}`;
  // Newest first: commit k (0-based from the top) is sha(199 - k).
  const long = repoLog(Array.from({ length: 200 }, (_, k) => commit(sha(199 - k), k < 199 ? [sha(198 - k)] : [], 10_000 - k, [], `줄 ${k}번`)));
  const shown = () => screen.getAllByRole("option").flatMap((o) => o.textContent!.match(/줄 (\d+)번/)?.[1] ?? []).map(Number);

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("tile-body") ? 320 : 0;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("builds only the rows in and near the body's viewport, with the graph to match", () => {
    const { view } = setup(state(long));
    // 320px shows rows 0-12; ten more below.
    expect(shown()).toEqual(Array.from({ length: 23 }, (_, i) => i));
    expect(view.container.querySelectorAll(".graph .dot")).toHaveLength(23);
    const gap = view.container.querySelector<HTMLElement>(".row-gap")!;
    expect(gap.style.height).toBe(`${(200 - 23) * 26}px`);
    expect(row("줄 0번").getAttribute("aria-setsize")).toBe("200");
    expect(screen.getByRole("listbox").getAttribute("aria-owns")!.split(" ")).toHaveLength(23);
  });

  it("moves the window with the scroll and keeps the tab stop row built", () => {
    const { view } = setup(state(long));
    const el = body(view.container);
    el.scrollTop = 100 * 26;
    fireEvent.scroll(el);
    const rows = shown();
    expect(rows).toContain(100);
    expect(rows).toContain(90);
    expect(rows).not.toContain(85);
    expect(rows).not.toContain(5);
    // Row 0 is the roving tab stop, so Tab still lands on a row.
    expect(rows[0]).toBe(0);
    const gaps = [...view.container.querySelectorAll<HTMLElement>(".row-gap")].map((g) => g.style.height);
    expect(gaps).toEqual([`${89 * 26}px`, `${(200 - 123) * 26}px`]);
  });

  it("moves the window without rendering the tile's header and tools again", () => {
    const { view } = setup(state(long));
    const el = body(view.container);
    const headerRenders = () => vi.mocked(Icon).mock.calls.filter(([p]) => p.name === "expand").length;
    const before = headerRenders();
    expect(before).toBeGreaterThan(0);
    for (const r of [40, 80, 120]) {
      el.scrollTop = r * 26;
      fireEvent.scroll(el);
      expect(shown()).toContain(r);
    }
    expect(headerRenders()).toBe(before);
  });

  it("builds and focuses a row outside the window on End", () => {
    setup(state(long));
    row("줄 0번").focus();
    fireEvent.keyDown(row("줄 0번"), { key: "End" });
    expect((document.activeElement as HTMLElement).dataset.sha).toBe(sha(0));
  });

  it("builds the row a reveal event names, so the board can scroll to it", () => {
    const { view } = setup(state(long));
    expect(shown()).not.toContain(150);
    act(() => {
      view.container.querySelector("article")!.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: sha(199 - 150) }));
    });
    expect(shown()).toContain(150);
  });

  it("lets go of a revealed row once the search cursor has moved on", () => {
    const { props, view } = setup(state(long));
    const at = (activeMatch: string | null) => view.rerender(<RepoTile {...props} log={state(long)} activeMatch={activeMatch} />);
    act(() => {
      view.container.querySelector("article")!.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: sha(199 - 150) }));
    });
    at(sha(199 - 150));
    expect(shown()).toContain(150);
    at(null);
    expect(shown()).not.toContain(150);
  });

  it("keeps a live update's anchored scroll inside the built window", () => {
    const { view, rerender } = setup(state(long));
    const el = body(view.container);
    el.scrollTop = 100 * 26;
    fireEvent.scroll(el);
    const added = Array.from({ length: 40 }, (_, i) => commit(`n${String(i).padStart(7, "0")}`, [i < 39 ? `n${String(i + 1).padStart(7, "0")}` : sha(199)], 20_000 - i, [], `새 ${i}번`));
    rerender(state(repoLog([...added, ...long.commits])));
    expect(el.scrollTop).toBe(140 * 26);
    expect(shown()).toContain(100);
    expect(screen.queryByRole("option", { name: /새 5번/ })).toBeNull();
  });
});

describe("RepoTile jump to HEAD", () => {
  const sha = (n: number) => `w${String(n).padStart(7, "0")}`;
  const long = repoLog(Array.from({ length: 200 }, (_, k) => commit(sha(199 - k), k < 199 ? [sha(198 - k)] : [], 10_000 - k, [], `줄 ${k}번`)), { head: sha(199 - 150), branch: "feature" });
  const shown = () => screen.getAllByRole("option").flatMap((o) => o.textContent!.match(/줄 (\d+)번/)?.[1] ?? []).map(Number);
  const note = (container: HTMLElement) => container.querySelector(".head-note")?.textContent;

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("tile-body") ? 320 : 0;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("builds the HEAD row outside the row window, centers it, highlights it and puts the cursor on it", () => {
    const { view } = setup(state(long));
    expect(shown()).not.toContain(150);
    fireEvent.click(screen.getByRole("button", { name: "현재 브랜치 위치로 이동" }));
    const head = row("줄 150번");
    expect(document.activeElement).toBe(head);
    expect(head.getAttribute("tabindex")).toBe("0");
    expect(head.className).toContain("row-hi");
    expect(body(view.container).scrollTop).toBe(150 * 26 + 13 - 160);
    expect(shown()).toContain(150);
  });

  it("jumps from the branch chip, the h key anywhere in the tile and the board's event", () => {
    const { view } = setup(state(long));
    const el = body(view.container);
    fireEvent.click(screen.getByRole("button", { name: "feature: 현재 브랜치 위치로 이동" }));
    expect(el.scrollTop).toBe(3753);

    el.scrollTop = 0;
    fireEvent.scroll(el);
    fireEvent.keyDown(screen.getByRole("button", { name: "새로고침" }), { key: "h" });
    expect(el.scrollTop).toBe(3753);

    el.scrollTop = 0;
    fireEvent.scroll(el);
    act(() => {
      view.container.querySelector("article")!.dispatchEvent(new CustomEvent(HEAD_EVENT));
    });
    expect(el.scrollTop).toBe(3753);
    expect(document.activeElement).toBe(row("줄 150번"));
  });

  it("leaves h alone while typing in the tile's path filter", () => {
    const { props, view } = setup(state(long));
    view.rerender(<RepoTile {...props} log={state(long)} onPathFilter={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "경로 필터" }));
    fireEvent.keyDown(screen.getByLabelText("경로 필터", { selector: "input" }), { key: "h" });
    expect(body(view.container).scrollTop).toBe(0);
    expect(view.container.querySelector(".row-hi")).toBeNull();
  });

  it("moves an open detail along to HEAD and keeps it in view under the row", () => {
    const { view } = setup(state(long));
    fireEvent.click(row("줄 0번"));
    fireEvent.keyDown(row("줄 0번"), { key: "h" });
    expect(row("줄 150번").getAttribute("aria-selected")).toBe("true");
    // The row and its 220px detail are centered together.
    expect(body(view.container).scrollTop).toBe(150 * 26 + 13 + 110 - 160);
  });

  it("works on a detached HEAD", () => {
    setup(state(repoLog(base.commits, { head: "bbbbbbb1", branch: null })));
    fireEvent.click(screen.getByRole("button", { name: /분리된 HEAD|HEAD.*현재 브랜치 위치로 이동/ }));
    expect(document.activeElement).toBe(row("두 번째 커밋"));
  });

  it("says so when the path filter hides HEAD", () => {
    const filtered = repoLog(base.commits.filter((c) => c.sha !== "bbbbbbb1"), { head: "bbbbbbb1" });
    const { view } = setup({ data: filtered, loading: false, filter: "src/" });
    fireEvent.keyDown(row("세 번째 커밋"), { key: "h" });
    expect(note(view.container)).toBe("HEAD 커밋은 경로 필터에 걸러져 보이지 않습니다 · bbbbbbb");
    expect(document.activeElement).not.toBe(row("첫 커밋"));
  });

  it("says so when HEAD is older than the loaded commits", () => {
    const { view } = setup(state(repoLog(base.commits, { head: "0000000f" })));
    fireEvent.click(screen.getByRole("button", { name: "현재 브랜치 위치로 이동" }));
    expect(note(view.container)).toBe("HEAD 커밋이 불러온 최근 커밋 3개 범위 밖에 있습니다 · 0000000");
  });

  it("does not blame the path filter alone when a full filtered log may have cut HEAD off", () => {
    const full = repoLog(long.commits.filter((c) => c.sha !== sha(150)), { head: sha(150) });
    const { view } = setup({ data: { ...full, commits: [...full.commits, commit("x0000000", [], 1, [], "끝")] }, loading: false, filter: "src/" });
    fireEvent.click(screen.getByRole("button", { name: "현재 브랜치 위치로 이동" }));
    expect(note(view.container)).toBe("HEAD 커밋이 경로 필터에 걸러졌거나 불러온 최근 커밋 200개 범위 밖에 있습니다 · w000015");
  });

  it("shows a failed log as a short summary with retry and terminal, keeping git's own words folded away", () => {
    const onTerminal = vi.fn();
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null },
      maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(), onTerminal,
    };
    const view = render(<RepoTile {...props} log={{ loading: false, error: "fatal: bad object HEAD" }} />);
    const card = screen.getByRole("alert");
    expect(card.querySelector(".tile-fail-title")!.textContent).toMatch(/손상/);
    expect(card.querySelector("details:not([open]) pre")!.textContent).toBe("fatal: bad object HEAD");
    fireEvent.click(screen.getByRole("button", { name: "다시 읽기" }));
    expect(props.onRefresh).toHaveBeenCalledWith("/w/sample");
    fireEvent.click(screen.getByRole("button", { name: "터미널 열기" }));
    expect(onTerminal).toHaveBeenCalledWith("/w/sample");
    view.unmount();
  });

  it("says the graph failed to load instead of still loading when the log errored", () => {
    const { view } = setup({ loading: false, error: "fatal: bad object HEAD" });
    act(() => {
      view.container.querySelector("article")!.dispatchEvent(new CustomEvent(HEAD_EVENT));
    });
    expect(note(view.container)).toBe("그래프를 읽지 못해 HEAD로 이동할 수 없습니다");
  });

  it("keeps an empty live region mounted so the note is announced when it appears", () => {
    const { view } = setup(state(repoLog(base.commits, { head: "0000000f" })));
    const region = view.container.querySelector(".head-note-wrap[aria-live=polite]")!;
    expect(region.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "현재 브랜치 위치로 이동" }));
    expect(view.container.querySelector(".head-note-wrap[aria-live=polite]")).toBe(region);
    expect(region.textContent).toMatch(/범위 밖/);
  });

  it("keeps the sub line's native path tooltip off the branch chip", () => {
    setup(state(long));
    expect(screen.getByRole("button", { name: "feature: 현재 브랜치 위치로 이동" }).getAttribute("title")).toBe("");
  });

  it("waits for the board to finish scrolling to the tile before highlighting HEAD", () => {
    vi.useFakeTimers();
    const main = document.body.appendChild(document.createElement("main"));
    main.className = "main";
    const view = render(
      <RepoTile repo={{ path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }} maxed={false} showRemote freshCount={0} fetching={false} log={state(long)}
        onToggleMax={vi.fn()} onMarkSeen={vi.fn()} onRefresh={vi.fn()} onFetch={vi.fn()} onOpenDiff={vi.fn()} />,
      { container: main },
    );
    act(() => {
      view.container.querySelector("article")!.dispatchEvent(new CustomEvent(HEAD_EVENT, { detail: { board: true } }));
    });
    expect(document.activeElement).toBe(row("줄 150번"));
    expect(row("줄 150번").className).not.toContain("row-hi");
    act(() => vi.advanceTimersByTime(100));
    fireEvent.scroll(main);
    act(() => vi.advanceTimersByTime(100));
    expect(row("줄 150번").className).not.toContain("row-hi");
    act(() => vi.advanceTimersByTime(100));
    expect(row("줄 150번").className).toContain("row-hi");
    view.unmount();
    main.remove();
    vi.useRealTimers();
  });
});

describe("RepoTile live updates with an open detail", () => {
  const withNew = repoLog([commit("ddddddd1", ["ccccccc1"], 400, [main], "추가된 커밋"), ...base.commits.map((c) => ({ ...c, refs: [] }))]);

  // The flash stagger is shared by every tile in the module: give each test its own burst, an hour apart from any other,
  // so neither these tests nor the ones around them depend on which ran first.
  let hour = 0;
  let now: { mockRestore: () => void } | undefined;
  beforeEach(() => {
    now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + ++hour * 3_600_000);
  });
  afterEach(() => now?.mockRestore());

  // jsdom has no layout: give the body a fixed viewport whose content is only as tall as its bottom padding allows,
  // and clamp scrollTop the way a browser does, so a short tile with no scroll room can be modelled.
  const shortBody = (el: HTMLDivElement, content: number, view = content) => {
    let top = 0;
    const height = () => content + (parseFloat(el.style.paddingBottom) || 0);
    const max = () => Math.max(0, height() - view);
    const rows = el.querySelector(".rows") as HTMLElement;
    Object.defineProperty(rows, "offsetHeight", { configurable: true, get: () => content - 8 });
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => view });
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: height });
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => Math.min(top, max()), set: (v: number) => (top = Math.max(0, Math.min(v, max()))) });
  };

  it("keeps an open detail anchored in a tile that cannot scroll by adding room below", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    shortBody(el, 300);
    fireEvent.click(row("두 번째 커밋"));
    rerender(state(withNew));
    expect(el.scrollTop).toBe(26);
    expect(el.style.paddingBottom).toBe("34px");
    expect(screen.getByRole("button", { name: "↑ 새 커밋 1" })).toBeTruthy();
  });

  it("drops the pill and the extra room when the detail closes and the new rows are back on screen", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    shortBody(el, 300);
    row("두 번째 커밋").focus();
    fireEvent.keyDown(row("두 번째 커밋"), { key: "Enter" });
    rerender(state(withNew));
    expect(screen.getByRole("button", { name: "↑ 새 커밋 1" })).toBeTruthy();
    fireEvent.keyDown(row("두 번째 커밋"), { key: "Escape" });
    expect(el.style.paddingBottom).toBe("");
    expect(el.scrollTop).toBe(0);
    expect(screen.queryByRole("button", { name: /↑ 새 커밋/ })).toBeNull();
  });

  it("shows no pill when an update lands while a detail is open but the new rows stay in view", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    let top = 0;
    // A webview that ignores the anchored scrollTop: the new row is inserted on screen.
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => top, set: () => (top = 0) });
    fireEvent.click(row("두 번째 커밋"));
    rerender(state(withNew));
    expect(el.scrollTop).toBe(0);
    expect(screen.queryByRole("button", { name: /↑ 새 커밋/ })).toBeNull();
    expect(row("추가된 커밋").className).toContain("row-new");
  });

  it("renders the pill outside the scrolling rows so it never covers one", () => {
    const { view, rerender } = setup();
    body(view.container).scrollTop = 52;
    rerender(state(withNew));
    const pill = screen.getByRole("button", { name: "↑ 새 커밋 1" });
    expect(body(view.container).contains(pill)).toBe(false);
  });

  it("counts only the new rows that landed above the viewport; the others flash in place", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    el.scrollTop = 52;
    const mixed = repoLog([
      commit("ddddddd1", ["ccccccc1"], 400, [main], "추가된 커밋"),
      ...base.commits.map((c) => ({ ...c, refs: [] })),
      commit("eeeeeee1", [], 50, [], "아래에 들어온 커밋"),
    ]);
    rerender(state(mixed));
    expect(el.scrollTop).toBe(78);
    expect(screen.getByRole("button", { name: "↑ 새 커밋 1" })).toBeTruthy();
    expect(row("아래에 들어온 커밋").className).toContain("row-new");
    expect(row("추가된 커밋").className).not.toContain("row-new");
  });
});

describe("RepoTile identity badge", () => {
  const renderAs = (repo: { path: string; name: string; kind: "repo" | "submodule" | "worktree"; linkedTo: string | null }) => {
    const { props } = setup();
    cleanup();
    return render(<RepoTile {...props} repo={repo} log={state(base)} />).container;
  };

  it("names the superproject of a submodule copy and explains it with full paths", () => {
    const el = renderAs({ path: "/w/client/packages/survey", name: "survey", kind: "submodule", linkedTo: "/w/client" }).querySelector(".tile-sub .repo-kind")!;
    expect(el.textContent).toBe("서브모듈 · client");
    expect(el.getAttribute("data-tip")).toBe("client 저장소에 포함된 서브모듈 사본입니다 (/w/client). 원본 저장소의 로컬 브랜치·작업 내용은 여기 보이지 않습니다.");
    expect(el.getAttribute("title")).toBe("");
    expect(el.getAttribute("tabindex"), "keyboard focus opens the tip with the full path").toBe("0");
  });

  it("names the main checkout of a linked worktree", () => {
    const el = renderAs({ path: "/w/survey-wt", name: "survey-wt", kind: "worktree", linkedTo: "/w/oc-survey-front" }).querySelector(".repo-kind")!;
    expect(el.textContent).toBe("worktree · oc-survey-front");
    expect(el.getAttribute("data-tip")).toBe("oc-survey-front의 linked worktree입니다 (/w/oc-survey-front). 브랜치는 원본 저장소와 공유합니다.");
  });

  it("shows nothing for a plain repo", () => {
    expect(renderAs({ path: "/w/sample", name: "sample", kind: "repo", linkedTo: null }).querySelector(".repo-kind")).toBeNull();
  });
});

describe("RepoTile rows pushed down by a live update", () => {
  const withNew = repoLog([commit("ddddddd1", ["ccccccc1"], 400, [main], "추가된 커밋"), ...base.commits.map((c) => ({ ...c, refs: [] }))]);
  let animate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    animate = vi.fn(() => ({ playState: "running", cancel: vi.fn() }));
    (Element.prototype as unknown as { animate: unknown }).animate = animate;
  });
  afterEach(() => {
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });

  it("slides the rows and their graph down as one layer from where they were", () => {
    const { view, rerender } = setup();
    rerender(state(withNew));
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, opts] = animate.mock.calls[0];
    expect(animate.mock.contexts[0]).toBe(view.container.querySelector(".rows"));
    expect(view.container.querySelector(".rows .graph")).toBeTruthy();
    expect(frames).toEqual([{ transform: "translateY(-26px)" }, { transform: "none" }]);
    expect(opts).toEqual({ duration: FLIP_MS, easing: EASE_STD });
  });

  it("continues from the offset on screen when more commits land mid-slide", () => {
    const { view, rerender } = setup();
    rerender(state(withNew));
    // 10px of the 26px slide still to go.
    (view.container.querySelector(".rows") as HTMLElement).getBoundingClientRect = () => ({ top: -10 }) as DOMRect;
    const first = animate.mock.results[0].value as { cancel: ReturnType<typeof vi.fn> };
    rerender(state(repoLog([commit("eeeeeee1", ["ddddddd1"], 500, [main], "또 추가된 커밋"), ...withNew.commits.map((c) => ({ ...c, refs: [] }))])));
    expect(first.cancel).toHaveBeenCalled();
    expect(animate.mock.calls[1][0][0]).toEqual({ transform: "translateY(-36px)" });
  });

  it("keeps a scrolled tile's content still and does not slide it", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    el.scrollTop = 52;
    rerender(state(withNew));
    expect(el.scrollTop).toBe(78);
    expect(animate).not.toHaveBeenCalled();
  });

  it("holds a working-tree row on top in place while the commits under it slide", () => {
    const { view, rerender } = setup(state({ ...base, uncommitted: 2 }));
    rerender(state({ ...withNew, uncommitted: 2 }));
    const targets = animate.mock.contexts as Element[];
    expect(targets[0]).toBe(view.container.querySelector(".rows"));
    expect(animate.mock.calls[0][0][0]).toEqual({ transform: "translateY(-26px)" });
    const held = targets.slice(1);
    // The row, its dot and the dashed connector down to the new commit.
    expect(held.map((el) => el.tagName.toLowerCase()).sort()).toEqual(["circle", "div", "path"]);
    expect(held.every((el) => el.hasAttribute("data-wt"))).toBe(true);
    for (const [frames, opts] of animate.mock.calls.slice(1)) {
      expect(frames).toEqual([{ transform: "translateY(26px)" }, { transform: "none" }]);
      expect(opts).toEqual({ duration: FLIP_MS, easing: EASE_STD });
    }
  });

  it("closes the slot of a working-tree row that went away, after leaving it open a moment", () => {
    const { rerender } = setup(state({ ...base, uncommitted: 2 }));
    rerender(state(base));
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0][0][0]).toEqual({ transform: "translateY(26px)" });
    expect(animate.mock.calls[0][1]).toEqual({ duration: FLIP_MS, easing: EASE_STD, delay: SETTLE_MS, fill: "backwards" });
  });

  it("leaves the rows still when the commit that cleared the working tree lands in its slot", () => {
    const { view, rerender } = setup(state({ ...base, uncommitted: 2 }));
    // The status update comes first: the slot is still held open on screen when the log brings the commit.
    rerender(state(base));
    (view.container.querySelector(".rows") as HTMLElement).getBoundingClientRect = () => ({ top: 26 }) as DOMRect;
    const first = animate.mock.results[0].value as { cancel: ReturnType<typeof vi.fn> };
    rerender(state(withNew));
    expect(first.cancel).toHaveBeenCalled();
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("still slides a tile scrolled less than a row, which reads as the top", () => {
    const { view, rerender } = setup();
    const el = body(view.container);
    el.scrollTop = 10;
    rerender(state(withNew));
    expect(el.scrollTop).toBe(10);
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("does not slide under reduced motion", () => {
    vi.useFakeTimers({ now: Date.now() + 120_000 });
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      const { rerender } = setup();
      rerender(state(withNew));
      expect(animate).not.toHaveBeenCalled();
      expect(row("추가된 커밋").className).toContain("row-new");
    } finally {
      window.matchMedia = original;
    }
  });

  it("redraws a graph it kept from the last render once the selection changes, and its dots still pick", () => {
    const { view, rerender } = setup();
    rerender(state(withNew));
    const dots = () => [...view.container.querySelectorAll(".graph .dot")];
    fireEvent.click(dots()[2]);
    expect(row("두 번째 커밋").className).toContain("on");
    expect(dots()[2].getAttribute("r")).toBe("5.5");
    expect(dots()[1].getAttribute("r")).toBe("4.5");
  });

  it("rebuilds only the rows whose content changed, not the ones pushed down", () => {
    const { rerender } = setup();
    rerender(state(withNew));
    const ago = vi.mocked(formatCommitAgo);
    ago.mockClear();
    rerender(state(repoLog([commit("eeeeeee1", ["ddddddd1"], 500, [main], "또 추가된 커밋"), ...withNew.commits.map((c) => ({ ...c, refs: [] }))])));
    // 500 is the new row (and the header's last-commit age); 400 lost its branch pill. The rows below are untouched.
    expect(new Set(ago.mock.calls.map(([t]) => t))).toEqual(new Set([400, 500]));
  });
});

describe("RepoTile hidden by the search", () => {
  it("measures nothing while hidden or when shown again, so typing in the search forces no layout per tile", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null },
      maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
    };
    const view = render(<RepoTile {...props} log={state(base)} />);
    const el = body(view.container);
    const reads = { scrollTop: 0, clientHeight: 0, clientWidth: 0 };
    for (const key of Object.keys(reads) as (keyof typeof reads)[]) {
      Object.defineProperty(el, key, { configurable: true, get: () => (reads[key]++, 0) });
    }
    view.rerender(<RepoTile {...props} log={state(base)} hidden />);
    view.rerender(<RepoTile {...props} log={state(base)} />);
    expect(reads).toEqual({ scrollTop: 0, clientHeight: 0, clientWidth: 0 });
  });

  it("reads the row window again on reveal when the log changed while hidden", () => {
    const props = {
      repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null },
      maxed: false, showRemote: true, freshCount: 0, fetching: false,
      onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
    };
    const view = render(<RepoTile {...props} log={state(base)} />);
    const el = body(view.container);
    let top = 0;
    let reads = 0;
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => (reads++, top), set: (v: number) => (top = v) });
    view.rerender(<RepoTile {...props} log={state(base)} hidden />);
    // Fewer commits while hidden: the restored position is clamped to the top and no scroll event says so.
    const shorter = repoLog([commit("aaaaaaa1", [], 100, [main], "첫 커밋")]);
    view.rerender(<RepoTile {...props} log={state(shorter)} hidden />);
    reads = 0;
    view.rerender(<RepoTile {...props} log={state(shorter)} />);
    expect(reads).toBeGreaterThan(0);
  });
});

describe("RepoTile measured by the shared ResizeObserver", () => {
  let deliver: (entries: unknown[]) => void = () => {};
  const reads = { clientWidth: 0, offsetWidth: 0, scrollTop: 0, clientHeight: 0 };
  const props = {
    repo: { path: "/w/sample", name: "sample", kind: "repo" as const, linkedTo: null }, maxed: false, showRemote: true, freshCount: 0, fetching: false,
    onToggleMax: vi.fn(), onMarkSeen: vi.fn(), onRefresh: vi.fn(), onFetch: vi.fn(), onOpenDiff: vi.fn(),
  };
  const heads = (c: HTMLElement) => [...c.querySelectorAll(".head-row > span")].map((s) => s.textContent);
  const size = (target: Element | null, w: number, h = 32, bw = w) => ({
    target, contentRect: { width: w, height: h }, contentBoxSize: [{ inlineSize: w, blockSize: h }], borderBoxSize: [{ inlineSize: bw, blockSize: h }],
  });
  const report = (c: HTMLElement, { body: w, line }: { body: number; line: number }) =>
    act(() => deliver([size(c.querySelector(".tile-body"), w, 312, w), size(c.querySelector(".tile-line"), line)]));

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: (entries: unknown[]) => void) {
        deliver = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    for (const k of Object.keys(reads) as (keyof typeof reads)[]) {
      reads[k] = 0;
      vi.spyOn(HTMLElement.prototype, k, "get").mockImplementation(() => (reads[k]++, 0));
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("picks its columns and header tools from the reported sizes without reading the DOM", () => {
    const view = render(<RepoTile {...props} log={state(base)} />);
    report(view.container, { body: 316, line: 300 });
    expect(heads(view.container)).toEqual(["", "설명"]);
    expect(view.container.querySelector(".tile-more")).not.toBeNull();
    report(view.container, { body: 700, line: 684 });
    expect(heads(view.container).slice(1)).toEqual(["설명", "날짜", "작성자", "커밋"]);
    expect(view.container.querySelector(".tile-more")).toBeNull();
    expect(reads).toEqual({ clientWidth: 0, offsetWidth: 0, scrollTop: 0, clientHeight: 0 });
  });

  it("fades the body's bottom edge until it is scrolled to the end, flipping the class only when that changes", () => {
    const sha = (n: number) => `f${String(n).padStart(7, "0")}`;
    const long = repoLog(Array.from({ length: 40 }, (_, k) => commit(sha(39 - k), k < 39 ? [sha(38 - k)] : [], 10_000 - k, [], `줄 ${k}번`)));
    const view = render(<RepoTile {...props} log={state(long)} />);
    const el = view.container.querySelector(".tile-body") as HTMLElement;
    report(view.container, { body: 700, line: 684 });
    expect(el.classList.contains("at-end")).toBe(false);
    const toggle = vi.spyOn(el.classList, "toggle");
    let top = 0;
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => top });
    top = 100;
    fireEvent.scroll(el);
    expect(toggle).not.toHaveBeenCalled();
    // 40 rows of 26px and the 8px bottom padding, seen through the 312px the observer reported.
    top = 40 * 26 + 8 - 312;
    fireEvent.scroll(el);
    expect(el.classList.contains("at-end")).toBe(true);
    fireEvent.scroll(el);
    expect(toggle).toHaveBeenCalledTimes(1);
    top = 0;
    fireEvent.scroll(el);
    expect(el.classList.contains("at-end")).toBe(false);
    expect(reads.clientHeight).toBe(0);
  });

  it("drops the fade when every row fits", () => {
    const view = render(<RepoTile {...props} log={state(base)} />);
    report(view.container, { body: 700, line: 684 });
    expect(view.container.querySelector(".tile-body")!.classList.contains("at-end")).toBe(true);
  });

  it("windows its rows by the reported height, and by its styled height before the first report", () => {
    const sha = (n: number) => `w${String(n).padStart(7, "0")}`;
    const long = repoLog(Array.from({ length: 200 }, (_, k) => commit(sha(199 - k), k < 199 ? [sha(198 - k)] : [], 10_000 - k, [], `줄 ${k}번`)));
    const view = render(<RepoTile {...props} log={state(long)} />);
    const built = () => view.container.querySelectorAll(".commit-row").length;
    expect(built()).toBeLessThan(60);
    report(view.container, { body: 700, line: 684 });
    expect(built()).toBeLessThan(60);
    expect(built()).toBeGreaterThan(10);
  });

  it("gives a far tile, whose contents the browser skips laying out, the columns and header of a laid-out one as wide", () => {
    const near = render(<RepoTile {...props} log={state(base)} />);
    const tileOf = (c: HTMLElement) => c.querySelector("article")!;
    act(() => deliver([size(tileOf(near.container), 332), size(near.container.querySelector(".tile-body"), 316, 312), size(near.container.querySelector(".tile-line"), 300)]));
    const far = render(<RepoTile {...props} repo={{ ...props.repo, path: "/w/far" }} log={state(base)} />);
    // Only its own box is laid out.
    act(() => deliver([size(tileOf(far.container), 332)]));
    expect(heads(far.container)).toEqual(["", "설명"]);
    expect(far.container.querySelector(".tile-more")).not.toBeNull();
    // Widened while still far: it follows its own width.
    act(() => deliver([size(tileOf(far.container), 716)]));
    expect(heads(far.container).slice(1)).toEqual(["설명", "날짜", "작성자", "커밋"]);
    expect(far.container.querySelector(".tile-more")).toBeNull();
    expect(reads.clientWidth + reads.offsetWidth).toBe(0);
  });

  it("builds the rows of tiles that come near together one tile per frame", () => {
    let io: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {};
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: typeof io, opts?: IntersectionObserverInit) {
        if (opts?.rootMargin) io = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const view = render(<><RepoTile {...props} log={state(base)} /><RepoTile {...props} repo={{ ...props.repo, path: "/w/two", name: "two" }} log={state(base)} /></>);
    const [one, two] = [...view.container.querySelectorAll("article")];
    const rows = (t: Element) => t.querySelectorAll(".commit-row").length;
    act(() => io([{ isIntersecting: true, target: one }, { isIntersecting: true, target: two }]));
    expect([rows(one), rows(two)]).toEqual([3, 0]);
    act(() => frames.shift()!(0));
    expect([rows(one), rows(two)]).toEqual([3, 3]);
    act(() => frames.shift()!(0));
    expect(frames).toHaveLength(0);
  });

  it("reads no scroll offset for a new log while it sits at the top", () => {
    const view = render(<RepoTile {...props} log={state(base)} />);
    report(view.container, { body: 700, line: 684 });
    const next = repoLog([commit("ddddddd1", ["ccccccc1"], 400, [main], "네 번째 커밋"), ...base.commits.map((c) => ({ ...c, refs: [] }))]);
    view.rerender(<RepoTile {...props} log={state(next)} />);
    expect(screen.getByRole("option", { name: /네 번째 커밋/ })).toBeTruthy();
    expect(reads.scrollTop).toBe(0);
    expect(reads.clientHeight).toBe(0);
  });
});

describe("moveView", () => {
  // Every live update re-syncs the row window from a layout effect; a set there with the same top still cost a
  // sync re-render, and a burst of updates stacked those into React's nested update limit.
  it("only calls the row window's setter when the top actually moves", () => {
    const set = vi.fn();
    const view = { top: 0, set };
    moveView(view, 0);
    expect(set).not.toHaveBeenCalled();
    moveView(view, 48);
    expect(set).toHaveBeenCalledTimes(1);
    expect(view.top).toBe(48);
    moveView(view, 48);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("keeps the top for a row window mounted later when none is listening", () => {
    const view = { top: 0, set: null };
    moveView(view, 72);
    expect(view.top).toBe(72);
  });
});

describe("RepoTile web links and copy items", () => {
  const feat = { name: "feat/x", kind: "local" as const, isHead: false };
  const upstream = { name: "upstream/fix", kind: "remote" as const, isHead: false };
  const withWeb = (webUrl?: string, extra: { webRemote?: string; defaultBranch?: string } = {}) => state({ ...repoLog([
    commit("ccccccc1", ["bbbbbbb1"], 300, [main], "세 번째 커밋"),
    commit("bbbbbbb1", ["aaaaaaa1"], 200, [feat, upstream], "두 번째 커밋"),
    commit("aaaaaaa1", [], 100, [], "첫 커밋"),
  ]), ...(webUrl ? { webUrl, ...extra } : {}) });
  const renderTile = (log: LogState) => {
    const onOpenWeb = vi.fn();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<RepoTile repo={{ path: "/w/sample", name: "sample", kind: "repo", linkedTo: null }} maxed={false} showRemote freshCount={0} fetching={false}
      onToggleMax={vi.fn()} onMarkSeen={vi.fn()} onRefresh={vi.fn()} onFetch={vi.fn()} onOpenDiff={vi.fn()} onOpenWeb={onOpenWeb} log={log} />);
    return { onOpenWeb, writeText };
  };
  const items = () => screen.getAllByRole("menuitem").map((b) => b.textContent);
  const pill = (name: string) => [...document.querySelectorAll<HTMLElement>(".pill")].find((p) => p.textContent?.startsWith(name))!;

  it("opens the repo page from the header with a host-named label", () => {
    const { onOpenWeb } = renderTile(withWeb("https://gitlab.com/g/repo"));
    fireEvent.click(screen.getByRole("button", { name: "GitLab에서 열기" }));
    expect(onOpenWeb).toHaveBeenCalledWith("https://gitlab.com/g/repo", "https://gitlab.com/g/repo");
  });

  it("offers copy items and the commit page on a commit", () => {
    const { onOpenWeb, writeText } = renderTile(withWeb("https://github.com/me/repo"));
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    expect(items()).toEqual(expect.arrayContaining(["커밋 해시 복사", "짧은 해시 복사", "커밋 메시지 복사", "커밋 링크 복사", "이 커밋을 웹에서 열기"]));
    fireEvent.click(screen.getByRole("menuitem", { name: "커밋 메시지 복사" }));
    expect(writeText).toHaveBeenLastCalledWith("첫 커밋");
    expect(screen.getByRole("menuitem", { name: "복사됨 ✓" })).toBeTruthy();
    cleanup();

    const again = renderTile(withWeb("https://github.com/me/repo"));
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "짧은 해시 복사" }));
    expect(again.writeText).toHaveBeenLastCalledWith("aaaaaaa");
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "커밋 링크 복사" }));
    expect(again.writeText).toHaveBeenLastCalledWith("https://github.com/me/repo/commit/aaaaaaa1");
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "이 커밋을 웹에서 열기" }));
    expect(again.onOpenWeb).toHaveBeenCalledWith("https://github.com/me/repo/commit/aaaaaaa1", "https://github.com/me/repo");
    expect(onOpenWeb).not.toHaveBeenCalled();
  });

  it("leaves out link items when the remote has no web page", () => {
    renderTile(withWeb());
    expect(screen.queryByRole("button", { name: /에서 열기$/ })).toBeNull();
    fireEvent.contextMenu(row("첫 커밋"), { clientX: 10, clientY: 10 });
    expect(items()).not.toContain("커밋 링크 복사");
    expect(items()).not.toContain("이 커밋을 웹에서 열기");
    expect(items()).toContain("커밋 메시지 복사");
  });

  it("gives a branch pill its own menu with copy and compare", () => {
    const { onOpenWeb, writeText } = renderTile(withWeb("https://github.com/me/repo"));
    fireEvent.contextMenu(pill("feat/x"), { clientX: 10, clientY: 10 });
    expect(screen.getByRole("menu").querySelector(".menu-head")?.textContent).toBe("feat/x · bbbbbbb");
    expect(items().slice(0, 2)).toEqual(["브랜치 이름 복사", "브랜치 비교·PR 만들기"]);
    expect(items()).toContain("커밋 해시 복사");
    fireEvent.click(screen.getByRole("menuitem", { name: "브랜치 비교·PR 만들기" }));
    expect(onOpenWeb).toHaveBeenCalledWith("https://github.com/me/repo/compare/feat/x?expand=1", "https://github.com/me/repo");
    fireEvent.contextMenu(pill("feat/x"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "브랜치 이름 복사" }));
    expect(writeText).toHaveBeenLastCalledWith("feat/x");
  });

  it("hides compare for another remote's branch and for an unknown host", () => {
    renderTile(withWeb("https://github.com/me/repo"));
    fireEvent.contextMenu(pill("upstream/fix"), { clientX: 10, clientY: 10 });
    expect(items()).toContain("브랜치 이름 복사");
    expect(items()).not.toContain("브랜치 비교·PR 만들기");
    cleanup();
    renderTile(withWeb("https://git.example.com/me/repo"));
    fireEvent.contextMenu(pill("feat/x"), { clientX: 10, clientY: 10 });
    expect(items()).not.toContain("브랜치 비교·PR 만들기");
  });

  it("maps the pills of the remote the page comes from, even when it is not origin", () => {
    const { onOpenWeb } = renderTile(withWeb("https://github.com/up/repo", { webRemote: "upstream" }));
    fireEvent.contextMenu(pill("upstream/fix"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "브랜치 비교·PR 만들기" }));
    expect(onOpenWeb).toHaveBeenCalledWith("https://github.com/up/repo/compare/fix?expand=1", "https://github.com/up/repo");
  });

  it("hides compare on the default branch", () => {
    renderTile(withWeb("https://github.com/me/repo"));
    fireEvent.contextMenu(pill("main"), { clientX: 10, clientY: 10 });
    expect(items()).toContain("브랜치 이름 복사");
    expect(items()).not.toContain("브랜치 비교·PR 만들기");
    cleanup();
    renderTile(withWeb("https://github.com/me/repo", { defaultBranch: "feat/x" }));
    fireEvent.contextMenu(pill("feat/x"), { clientX: 10, clientY: 10 });
    expect(items()).not.toContain("브랜치 비교·PR 만들기");
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.contextMenu(pill("main"), { clientX: 10, clientY: 10 });
    expect(items()).toContain("브랜치 비교·PR 만들기");
  });

  it("copies a branch name on ⌥-click without selecting the row", () => {
    const { writeText } = renderTile(withWeb("https://github.com/me/repo"));
    fireEvent.click(pill("feat/x"), { altKey: true });
    expect(writeText).toHaveBeenLastCalledWith("feat/x");
    expect(screen.getByText("브랜치 이름을 복사했습니다: feat/x")).toBeTruthy();
    expect(row("두 번째 커밋").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(pill("feat/x"));
    expect(row("두 번째 커밋").getAttribute("aria-selected")).toBe("true");
  });
});
