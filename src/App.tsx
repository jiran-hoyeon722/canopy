import { lazy, startTransition, Suspense, type CSSProperties, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useBoard, useStored } from "./hooks/useBoard";
import { HEAD_EVENT, RepoTile, REVEAL_EVENT, type DiffRequest, type TileSearch } from "./components/RepoTile";
import { DiffDrawer } from "./components/DiffDrawer";
import { ErrorBoundary, TileCrash } from "./components/ErrorBoundary";
import { CommandPalette } from "./components/CommandPalette";
import { Icon } from "./components/Icon";
import { Overflow } from "./components/Overflow";
import { SearchField } from "./components/SearchField";
import { ThemePanel } from "./components/ThemePanel";
import { TooltipLayer } from "./components/Tooltip";
import { APP_NAMES, BUILTIN_THEMES, diffFontHint, ensureEditors, normalizeChoice, refreshEditors, setFollowFont, setThemeChoice, useDiffAppearance } from "./lib/editorTheme";
import { aboutSection, FontSizeControl, ModalDialog, SettingsPage, UpdateActions, type SettingSection } from "./components/Settings";
import { useUpdateCheck } from "./hooks/useUpdateCheck";
import { useClaudeStatus } from "./hooks/useClaudeStatus";
import { claudeSection } from "./components/ClaudeSettings";
import { DiagramToolbar, type Draft } from "./components/Diagrams";
import { DiagramPage, type PickerRepo } from "./components/DiagramPage";
import { useDiagrams } from "./hooks/useDiagrams";
import { openDiagram, type DiagramMeta } from "./lib/diagrams";
import { chipLabel, kindLabel, type JobView } from "./lib/diagramUi";
import { INSTALL_COMMAND } from "./lib/update";
import { particle } from "./lib/josa";
import { formatAgo } from "./lib/time";
import { applyOrder, normalizeTimes, openingOrder, rememberTimes, sortPaths, type SortMode } from "./lib/order";
import {
  GRID_GAP, mergeOrder, minSpan, MIN_SPAN, moveBy, moveTo, normalizeCustom, normalizePaths, resolveTile, sameOrder, normalizeSizes, PACK_UNIT, stepTile, SUB_COLS, TILE_SIZES, withCustom,
  type CustomPatch, type DropSide, type TileCustom, type TileSize,
} from "./lib/layout";
import { useTileDrag } from "./hooks/useTileDrag";
import { useTileResize } from "./hooks/useTileResize";
import { packedSpan, repackNow, usePackedGrid } from "./hooks/usePackedGrid";
import { FETCH_INTERVALS, intervalLabel } from "./lib/schedule";
import { freshView, isDirty, isUnsynced, normalizeFilter, type Filter } from "./lib/filter";
import { appLabel, normalizeApp, pickApp } from "./lib/apps";
import { gitIdentity, installedApps, openIn, type Identity, type InstalledApps, type OpenTarget, type RepoLog } from "./lib/git";
import type { PaletteCommand } from "./lib/palette";
import { branchCompareLink, compareLabel, hostLabel, openRepoLabel, openWebLink } from "./lib/weblinks";
import { armFlip, freezeFlip, measureSeen, playFade, playFlip, stopFade, stopFlip, type Box } from "./lib/flip";
import { normalizeDensity, normalizeZoom, stepZoom, zoomLabel, type Density } from "./lib/zoom";
import { FONT_MAX, FONT_MIN, fontScale, rowHeight } from "./lib/font";
import { useFontSize } from "./hooks/useFontSize";
import { usePresence } from "./hooks/usePresence";
import { findTrunk, nameCommits } from "./lib/graph";
import { isTypingTarget, nextChanged, type ChangedStep } from "./lib/nav";
import { normalizeLabels, repoSearchText, repoTitle, withLabel, type RepoLabel, type RepoLabels } from "./lib/alias";
import { DEFAULT_THEME, laneVars, normalizeLaneTheme, themeColors, type LaneTheme } from "./lib/theme";
import { addTab, clampHeight, EMPTY_TERMS, folderTitle, inTerminal, isTerminalToggle, normalizeHeight, removeTab, TERM_DEFAULT_H, togglePanel, type ClaudeLaunch, type TermState } from "./lib/terminal";
import { isEmptyQuery, keepUnchanged, matchRepo, matchTargets, parseQuery, stepIndex, type ParsedQuery, type RepoMatch } from "./lib/search";
import "./styles.css";

// xterm is about half the bundle; load it only once a terminal is opened.
const TerminalPanel = lazy(() => import("./components/TerminalPanel").then((m) => ({ default: m.TerminalPanel })));

const WEEK_S = 7 * 24 * 3600;
const STATUS_BATCH_MS = 1_000;
const STATUS_CLEAR_MS = 5_000;
const OFFLINE_NOTE = "오프라인이라 fetch하지 않았습니다";
const TOAST_MS = 6_000;
const MINUTE_MS = 60_000;
// The longest the board holds its tiles back on a first launch, for the logs that decide their order.
const OPEN_WAIT_MS = 1_500;

const SHORTCUTS: [string, string][] = [
  ["⌘K", "명령 팔레트 (레포 이동, 필터, 열 수, 동기화…)"],
  ["↑ ↓  /  j k", "커밋 이동 (상세가 열려 있으면 따라감)"],
  ["⌘↑ ⌘↓", "같은 브랜치의 자식 · 부모 커밋으로"],
  ["Enter", "커밋 상세 펼치기 · 접기"],
  ["x  /  Space", "비교할 커밋 표시 (처음은 기준, 다음은 비교)"],
  ["⇧F10", "커밋 메뉴"],
  ["h", "현재 브랜치 위치(HEAD)로 이동 (타일 안에서)"],
  ["e", "에디터에서 열기 (타일 안에서)"],
  ["[  ]", "이전 · 다음 레포 (화면 배치가 아닌 저장된 순서)"],
  ["/  ⌘F", "검색"],
  ["Enter  ⌘G", "다음 검색 결과 (⇧ 이전)"],
  ["⌘R", "동기화"],
  ["⠿ 끌기  /  ← →", "타일 순서 바꾸기 (손잡이에서)"],
  ["가장자리 끌기", "타일 너비 · 높이 조절 (더블클릭하면 기본 크기)"],
  ["⌘+  ⌘−  ⌘0", "화면 확대 · 축소 · 원래 크기"],
  ["⇧ 클릭", "선택한 커밋부터 범위 비교"],
  ["Esc", "메뉴 → diff → 환경설정(검색어가 있으면 검색어 먼저) → 상세 → 크게 보기 순으로 닫기"],
  ["⌘ ,", "환경설정"],
  ["⌃`", "터미널 패널 열기 · 숨기기"],
  ["?", "이 도움말"],
];

const DG_RECENT_MAX = 5;
const DIAGRAM_WORDS = ["다이어그램", "diagram", "claude", "archify", "그리기", "흐름", "구조"];

const SEARCH_HELP = "커밋 제목·해시·레포 이름. author:이름  branch:이름  since:7d  @me";
const COACH_TIP = "클릭: 커밋 상세 · ⌘ 클릭: 두 커밋 비교 · ⇧ 클릭: 범위 비교 · 우클릭: 커밋 메뉴\n모든 명령은 ⌘K · 누르면 단축키 목록 (?)";
const CHIP_TIPS: Record<Filter, string> = {
  all: "모든 레포 보기",
  fresh: "아직 확인하지 않은 새 커밋이 있는 레포만 보기",
  week: "최근 7일 안에 커밋한 레포만 보기",
  dirty: "커밋하지 않은 변경이 있는 레포만 보기",
  unsynced: "원격 브랜치보다 앞서거나(push 필요) 뒤처졌거나(pull 필요), push된 적 없는 브랜치에 커밋이 있는 레포만 보기",
};

const EMPTY_FILTER: Record<Exclude<Filter, "all">, string> = {
  fresh: "새 커밋이 있는 레포가 없습니다.",
  week: "최근 7일 동안 커밋한 레포가 없습니다.",
  dirty: "커밋하지 않은 변경이 있는 레포가 없습니다.",
  unsynced: "push·pull이 필요한 레포가 없습니다.",
};

const reduced = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Tiles far from view hold no rows; revealing builds them so a row can be focused or scrolled to right away.
const reveal = (tile: HTMLElement, sha?: string) => {
  tile.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: sha }));
  return tile;
};

// The repo's title as the tiles show it; two repos with the same title fall back to their paths so they can be told apart.
const unwatchedNames = (list: string[], repos: { path: string; name: string }[], labels: RepoLabels) => {
  const titles = list.map((p) => {
    const r = repos.find((x) => x.path === p);
    return r ? repoTitle(r.name, labels[p]) : p.split("/").pop() ?? p;
  });
  return titles.map((t, i) => (titles.indexOf(t) !== titles.lastIndexOf(t) ? list[i] : t));
};

const inTermPanel = (el: Element) => !!el.closest(".term-panel");

// While one tile is maxed the others stay mounted, hidden by .grid.has-max, so restoring re-renders only that tile.
// The ones on screen when it was maxed fade out pinned where they stood; restoring cancels that and fades them back in.
const pinned = new Set<HTMLElement>();
const PIN_PROPS = ["position", "left", "top", "width", "height", "margin", "visibility", "pointer-events", "z-index", "clip-path"];
// Fixed, so out of the board's clipping: `view` (where the board now shows, below the toolbar) clips it instead.
const pin = (el: HTMLElement, b: Box, view: { top: number; bottom: number; left: number; right: number }) => {
  const clip = [view.top - b.top, b.left + b.width - view.right, b.top + b.height - view.bottom, view.left - b.left].map((n) => `${Math.max(0, n)}px`);
  Object.assign(el.style, { position: "fixed", left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`, margin: "0", visibility: "visible", pointerEvents: "none", zIndex: "0", clipPath: `inset(${clip.join(" ")})` });
  pinned.add(el);
};
const unpin = (el: HTMLElement) => {
  for (const p of PIN_PROPS) el.style.removeProperty(p);
  pinned.delete(el);
};
const gridTiles = (grid: HTMLElement) => [...grid.children].filter((n): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.path);

const tileEl = (path: string, sha?: string) => {
  const tile = [...document.querySelectorAll<HTMLElement>("[data-path]")].find((n) => n.dataset.path === path);
  return tile && reveal(tile, sha);
};

interface Toast {
  id: number;
  text: string;
  undo?: () => void;
  /** Shown dimmed before the text, as in "client · 로그인 흐름". */
  repo?: string;
  ok?: boolean;
  action?: { label: string; run: () => void };
}

export default function App() {
  const board = useBoard();
  const [query, setQuery] = useStored<string>("rgb.query", "", (v) => (typeof v === "string" ? v : ""));
  const [filter, setFilter] = useStored<Filter>("rgb.filter", "all", normalizeFilter);
  const [cols, setCols] = useStored<number>("rgb.cols", 2, (v) => ([1, 2, 3].includes(v as number) ? (v as number) : 2));
  const [showRemote, setShowRemote] = useStored<boolean>("rgb.showRemote", true, (v) => v !== false);
  const [muteMerges, setMuteMerges] = useStored<boolean>("rgb.muteMerges", true, (v) => v === true);
  const [muteNonAncestors, setMuteNonAncestors] = useStored<boolean>("rgb.muteNonAncestors", false, (v) => v === true);
  const [coachSeen, setCoachSeen] = useStored<boolean>("rgb.coachSeen", false, (v) => v === true);
  const [maxed, setMaxed] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffRequest | null>(null);
  const [sortMode, setSortMode] = useStored<SortMode>("rgb.sort", "recent", (v) => (v === "name" || v === "custom" ? v : "recent"));
  const [customOrder, setCustomOrder] = useStored<string[]>("rgb.customOrder", [], normalizePaths);
  const [sizes, setSizes] = useStored<Record<string, TileSize>>("rgb.tileSizes", {}, normalizeSizes);
  const [custom, setCustom] = useStored<Record<string, TileCustom>>("rgb.tileCustom", {}, normalizeCustom);
  const [order, setOrder] = useState<string[]>([]);
  const [savedTimes, setSavedTimes] = useStored<Record<string, number>>("rgb.lastTimes", {}, normalizeTimes);
  // Whether the opening order is taken; until then a recency board shows no tiles rather than reshuffle them later.
  const [opened, setOpened] = useState(false);
  const [openWaitOver, setOpenWaitOver] = useState(false);
  const [changed, setChanged] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [freshSnap, setFreshSnap] = useState<string[] | null>(null);
  const [help, setHelp] = useState(false);
  const [settings, setSettings] = useState(false);
  // The category the settings page opens on; the toolbar's 숨김 link goes straight to the hidden repos.
  const [settingsAt, setSettingsAt] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!settings) setSettingsAt(undefined);
  }, [settings]);
  const diffLook = useDiffAppearance();
  const [apps, setApps] = useState<InstalledApps>({ editors: [], terminals: [] });
  const [editorPref, setEditorPref] = useStored<string | null>("rgb.editorApp", null, normalizeApp);
  const [terminalPref, setTerminalPref] = useStored<string | null>("rgb.terminalApp", null, normalizeApp);
  const editorApp = pickApp(editorPref, apps.editors);
  const terminalApp = pickApp(terminalPref, apps.terminals);
  // The editor's settings and the installed apps are read again each time this page opens; no file watching.
  useEffect(() => {
    if (settings) void refreshEditors();
    installedApps().then((a) => a && setApps(a)).catch(() => {});
  }, [settings]);
  // Read once the board has settled, so the first diff already opens in the editor's font.
  useEffect(() => {
    const t = setTimeout(ensureEditors, 800);
    return () => clearTimeout(t);
  }, []);
  const [toast, setToast] = useState<Toast | null>(null);
  const update = useUpdateCheck();
  const claude = useClaudeStatus();
  const [dgRecent, setDgRecent] = useStored<string[]>("rgb.diagramRecent", [], normalizePaths);
  const [dgHintSeen, setDgHintSeen] = useStored<boolean>("rgb.diagramHintSeen", false, (v) => v === true);
  // The diagram page: open or not, the repo it shows (kept between launches), and a bump that moves focus to its request box.
  const [dgPage, setDgPage] = useState(false);
  const [dgRepo, setDgRepo] = useStored<string | null>("rgb.diagramRepo", null, (v) => (typeof v === "string" ? v : null));
  const [dgFocus, setDgFocus] = useState(0);
  const [dgDrafts, setDgDrafts] = useState<Record<string, Draft | undefined>>({});
  // Set below once the toast and the repo names exist; the hook keeps the latest through refs.
  const dgEvents = useRef<{ done: (meta: DiagramMeta) => void; failed: (job: JobView) => void }>({ done: () => {}, failed: () => {} });
  const diagrams = useDiagrams(true, (m) => dgEvents.current.done(m), (j) => dgEvents.current.failed(j));
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [cursor, setCursor] = useState(-1);
  const [density, setDensity] = useStored<Density>("rgb.density", "comfortable", normalizeDensity);
  const [zoom, setZoom] = useStored<number>("rgb.zoom", 1, normalizeZoom);
  const [fontSize, setFontSize] = useFontSize();
  const [labels, setLabels] = useStored<RepoLabels>("rgb.labels", {}, normalizeLabels);
  const [terms, setTerms] = useState<TermState>(EMPTY_TERMS);
  const [termHeight, setTermHeight] = useStored<number>("rgb.termHeight", TERM_DEFAULT_H, normalizeHeight);
  const [viewportH, setViewportH] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // A height saved in a taller window must not push the panel's tab bar and drag handle off screen.
  const termH = clampHeight(termHeight, viewportH);
  const [laneTheme, setLaneTheme] = useStored<LaneTheme>("rgb.laneTheme", DEFAULT_THEME, normalizeLaneTheme);
  // Layout effect so a saved theme is in place before the first paint.
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries(laneVars(themeColors(laneTheme)))) root.setProperty(k, v);
  }, [laneTheme]);
  // The tile the palette was opened from (maxed or holding focus), for "Finder에서 열기" and the like;
  // without one, the tile under the pointer still gets "현재 브랜치 위치로 이동".
  const [palette, setPalette] = useState<{ ctx: string | null; hover: string | null; opener: HTMLElement | null } | null>(null);
  const boardRef = useRef(board);
  boardRef.current = board;
  const updated = useRef(new Set<string>());
  const statusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const statusClear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [zoomNote, setZoomNote] = useState("");
  const zoomClear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const changedStep = useRef<ChangedStep | null>(null);
  const failedStep = useRef<ChangedStep | null>(null);
  const [crashed, setCrashed] = useState<ReadonlySet<string>>(() => new Set());
  const markCrashed = useCallback((path: string, on: boolean) => setCrashed((prev) => {
    if (prev.has(path) === on) return prev;
    const next = new Set(prev);
    if (on) next.add(path); else next.delete(path);
    return next;
  }), []);
  const mainRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const [fold, setFold] = useState(0);
  const foldNow = useRef(0);
  const coachRef = useRef<HTMLDivElement>(null);
  const foldKnown = useRef<{ view?: { key: string; w: number }; chips?: { key: string; w: number }; coach?: { key: string; w: number } }>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const matchCache = useRef(new Map<string, { data: RepoLog | undefined; text: string; q: ParsedQuery; identity: Identity | null; clock: number; m: RepoMatch; s: TileSearch | null }>());

  // The grid order is a snapshot: it only changes on a user sync, a sort change, or a finished folder scan, never on a live update.
  const logTime = (p: string) => boardRef.current.logs[p]?.data?.commits[0]?.time;
  // The first snapshot is taken as soon as every repo has a time (its log, or the last session's), in the render that
  // first shows the tiles: sorting them once the first sync ends would move tiles already on screen.
  if (!opened && board.repos.length) {
    const first = openingOrder(board.repos, sortMode, (p) => board.logs[p]?.data?.commits[0]?.time, savedTimes, openWaitOver || board.sortEpoch > 0);
    if (first) {
      setOpened(true);
      setOrder(first);
    }
  }
  const holding = !opened && board.repos.length > 0 && sortMode !== "custom";
  useEffect(() => {
    if (opened || !board.repos.length) return;
    const t = setTimeout(() => setOpenWaitOver(true), OPEN_WAIT_MS);
    return () => clearTimeout(t);
  }, [opened, board.repos.length > 0]);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  useEffect(() => {
    if (board.sortEpoch === 0 && !openedRef.current) return;
    const b = boardRef.current;
    const next = sortPaths(b.repos, (p) => logTime(p) ?? savedTimes[p] ?? 0, sortMode);
    // Tiles already on screen slide to their new slots; the opening order, taken from the last session's times, moves
    // when a repo got commits since.
    if (order.length && !sameOrder(order, next)) armFlip();
    setOrder(next);
    // savedTimes only fills in for a log that failed to load; a new one is no reason to resort.
  }, [board.sortEpoch, sortMode]);
  // Remembered for the next launch's opening order once the first sync is done. A log lands as a transition and can
  // commit after the sync ends, so this follows the logs; the times change only with a new newest commit.
  // Compared here, not in an updater: a live update queued behind a pending log transition is re-run on every App
  // render and hands back new but equal logs, and an unconditional set re-rendered App for it again, endlessly.
  useEffect(() => {
    if (board.sortEpoch === 0) return;
    const next = rememberTimes(boardRef.current.repos, logTime, savedTimes);
    if (JSON.stringify(next) !== JSON.stringify(savedTimes)) setSavedTimes(next);
  }, [board.sortEpoch, board.logs]);

  // A "new commits" filter restored from the last session freezes its tiles once the first sync has counted them.
  // Later syncs keep that snapshot; only pressing the filter again retakes it.
  useEffect(() => {
    if (filter !== "fresh" || board.sortEpoch === 0) return;
    const b = boardRef.current;
    setFreshSnap((prev) => prev ?? b.repos.map((r) => r.path).filter((p) => b.freshCount(p) > 0));
  }, [board.sortEpoch]);

  useEffect(() => {
    gitIdentity().then(setIdentity, () => setIdentity(null));
  }, []);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => window.clearInterval(t);
  }, []);

  const maxedRef = useRef(maxed);
  maxedRef.current = maxed;
  const colsNow = useRef(cols);
  colsNow.current = cols;
  // Where the board was scrolled before maximizing, so restoring puts the user back where they were.
  const gridScroll = useRef(0);
  // Grid ↔ maxed and column changes: the tiles on screen are measured now, and the layout effect below slides them
  // from there once the change has committed (FLIP).
  const morph = useRef<{ maxed: string | null; cols: number; prev: string | null; first: Map<HTMLElement, Box> } | null>(null);
  // Always bumped with a morph, so one that only undoes a pending one still commits and its layout effect still runs.
  const [, bumpMorph] = useState(0);
  const morphTo = useCallback((next: string | null, nextCols: number) => {
    const prev = maxedRef.current;
    const pending = morph.current;
    if ((pending ? pending.maxed : prev) === next && (pending ? pending.cols : colsNow.current) === nextCols) return;
    const main = mainRef.current;
    const grid = main?.querySelector<HTMLElement>(".grid");
    const tiles = grid ? gridTiles(grid) : [];
    const seen = main && !reduced() ? measureSeen(tiles, main.getBoundingClientRect()) : new Map<HTMLElement, Box>();
    for (const el of seen.keys()) freezeFlip(el);
    const first = new Map([...(pending?.first ?? []), ...seen]);
    if (!prev && next && main) {
      gridScroll.current = main.scrollTop;
      // Hidden tiles keep their width, so nothing inside them re-measures or re-renders while one is maxed.
      // All read before any is written, so the writes don't force a layout per tile.
      const widths = tiles.map((el) => el.offsetWidth);
      tiles.forEach((el, i) => el.style.setProperty("--keep-w", `${widths[i]}px`));
    }
    morph.current = { maxed: next, cols: nextCols, prev, first };
    // The grid keeps its width across a column change, so the narrowest tile for the new count is known now: set with
    // the change, the tiles render once at their new spans instead of again from measureGrid's layout effect.
    const minW = grid && nextCols !== colsNow.current ? minSpan(nextCols, grid.clientWidth, parseFloat(getComputedStyle(grid).columnGap) || GRID_GAP) : 0;
    // The click paints its own feedback first; the board's re-render can then yield to input while it builds.
    startTransition(() => {
      setMaxed(next);
      setCols(nextCols);
      if (minW) setMinW(minW);
      bumpMorph((n) => n + 1);
    });
  }, [setCols]);
  useLayoutEffect(() => {
    const m = morph.current;
    if (m && (m.maxed !== maxed || m.cols !== cols)) return;
    morph.current = null;
    if (!maxed) for (const el of [...pinned]) {
      unpin(el);
      if (!m) stopFade(el);
    }
    if (!m) return;
    const main = mainRef.current;
    const grid = main?.querySelector<HTMLElement>(".grid");
    if (grid) repackNow(grid);
    const path = m.maxed ?? m.prev;
    const tile = path ? tileEl(path) : undefined;
    if (m.maxed !== m.prev) {
      if (main) main.scrollTop = m.maxed ? 0 : gridScroll.current;
      if (tile) stopFlip(tile);
      if (!m.maxed) tile?.scrollIntoView?.({ block: "nearest" });
      // The toolbar's 바둑판으로 돌아가기 hides itself once used; keep keyboard users on the tile they were looking at.
      tile?.querySelector<HTMLElement>("[data-max-toggle]")?.focus({ preventScroll: true });
    }
    if (!main || !grid || !m.first.size) return;
    if (m.maxed === m.prev) return playFlip([...m.first.keys()], m.first);
    // The maxed tile only moves (its size snaps); the others fade rather than fly across the board.
    if (tile) playFlip([tile], m.first);
    if (m.maxed) {
      const view = main.getBoundingClientRect();
      const shown = { top: grid.getBoundingClientRect().top, bottom: view.bottom, left: view.left, right: view.right };
      for (const [el, box] of m.first) {
        if (el === tile) continue;
        stopFlip(el);
        pin(el, box, shown);
        playFade(el, 0, () => unpin(el));
      }
    } else {
      for (const el of measureSeen(gridTiles(grid), main.getBoundingClientRect()).keys()) if (el !== tile) playFade(el, 1);
    }
  });
  const setMax = useCallback((next: string | null) => morphTo(next, morph.current ? morph.current.cols : colsNow.current), [morphTo]);
  // What is maxed once a pending morph commits, so a second click or Esc before then acts on it.
  const maxedNow = () => (morph.current ? morph.current.maxed : maxedRef.current);
  const onToggleMax = useCallback((path: string) => setMax(maxedNow() === path ? null : path), [setMax]);
  const onLabel = useCallback((path: string, label: RepoLabel | null) => setLabels((prev) => withLabel(prev, path, label)), [setLabels]);
  const pickCols = (n: number) => morphTo(null, n);
  const unmax = () => setMax(null);

  useEffect(() => {
    const cssZoom = () => {
      const root = document.documentElement.style;
      root.setProperty("zoom", zoom === 1 ? "" : String(zoom));
      root.setProperty("--zoom", zoom === 1 ? "" : String(zoom));
    };
    try {
      getCurrentWebview().setZoom(zoom).catch(cssZoom);
    } catch {
      cssZoom();
    }
  }, [zoom]);
  const { loadLog } = board;
  const onRefresh = useCallback((path: string) => loadLog(path), [loadLog]);

  const onTileChange = useCallback((path: string, offscreen: boolean) => {
    if (offscreen) setChanged((c) => (c.includes(path) ? c : [...c, path]));
    updated.current.add(path);
    if (statusTimer.current) return;
    statusTimer.current = setTimeout(() => {
      const n = updated.current.size;
      updated.current.clear();
      statusTimer.current = undefined;
      if (n < 2) return;
      setStatus(`레포 ${n}개 업데이트됨`);
      clearTimeout(statusClear.current);
      statusClear.current = setTimeout(() => setStatus(""), STATUS_CLEAR_MS);
    }, STATUS_BATCH_MS);
  }, []);
  const onTileSettled = useCallback((path: string) => setChanged((c) => c.filter((p) => p !== path)), []);
  useEffect(() => () => {
    clearTimeout(statusTimer.current);
    clearTimeout(statusClear.current);
    clearTimeout(zoomClear.current);
    clearTimeout(toastTimer.current);
  }, []);

  const unwatched = useMemo(() => new Set(board.unwatched), [board.unwatched]);
  const noAutoFetch = useMemo(() => new Set(board.noAutoFetch), [board.noAutoFetch]);

  const nowS = now / 1000;
  const passes = (path: string, f: Filter) => {
    if (f === "fresh") return board.freshCount(path) > 0;
    if (f === "week") return (board.logs[path]?.data?.commits[0]?.time ?? 0) > nowS - WEEK_S;
    if (f === "dirty") return isDirty(board.logs[path]?.data);
    if (f === "unsynced") return isUnsynced(board.logs[path]?.data);
    return true;
  };

  // Custom order follows the saved list; repos it doesn't know yet go to the end.
  const ordered = holding ? [] : applyOrder(sortMode === "custom" ? customOrder : order, board.repos);
  const freshRows = filter === "fresh" ? freshView(ordered.map((r) => r.path), freshSnap, board.freshCount) : [];
  const seenInFilter = new Set(freshRows.filter((r) => r.seen).map((r) => r.path));
  const inFresh = new Set(freshRows.map((r) => r.path));
  const filtered = ordered.filter((r) => (filter === "fresh" ? inFresh.has(r.path) : passes(r.path, filter)));
  const visible = maxed ? board.repos.filter((r) => r.path === maxed) : filtered;
  const gridRepos = maxed && !filtered.some((r) => r.path === maxed) ? [...filtered, ...visible] : filtered;

  const orderedPaths = ordered.map((r) => r.path);
  const visiblePaths = visible.map((r) => r.path);
  // Read through a ref so the tile callbacks stay stable and don't defeat RepoTile's memo.
  const paths = useRef({ ordered: orderedPaths, visible: visiblePaths, repos: board.repos });
  paths.current = { ordered: orderedPaths, visible: visiblePaths, repos: board.repos };
  const announce = useCallback((msg: string) => {
    setStatus(msg);
    clearTimeout(statusClear.current);
    statusClear.current = setTimeout(() => setStatus(""), STATUS_CLEAR_MS);
  }, []);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const onlineRef = useRef(board.online);
  onlineRef.current = board.online;
  const { fetchOne } = board;
  const fetchOneByUser = useCallback((path: string) => {
    if (!onlineRef.current) announce(OFFLINE_NOTE);
    else void fetchOne(path);
  }, [fetchOne, announce]);
  const openTerminalAt = useCallback((path: string | null, claudeLaunch?: ClaudeLaunch) => {
    const r = path ? paths.current.repos.find((x) => x.path === path) : undefined;
    const title = r ? repoTitle(r.name, labelsRef.current[r.path]) : folderTitle(path);
    setTerms((s) => addTab(s, path, claudeLaunch ? `claude · ${title}` : title, claudeLaunch));
  }, []);
  // The last control outside the terminal panel that had focus: hiding the panel hands focus back to it.
  const beforeTerm = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && !inTermPanel(e.target)) beforeTerm.current = e.target;
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);
  const leaveTerminal = () => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !inTermPanel(active)) return;
    const back = beforeTerm.current;
    if (back?.isConnected) back.focus({ preventScroll: true });
    else active.blur();
  };
  const hideTerminal = () => {
    leaveTerminal();
    setTerms((s) => ({ ...s, shown: false }));
  };
  const toggleTerminal = () => {
    if (terms.shown) leaveTerminal();
    setTerms(togglePanel);
  };
  // Reorders and resizes slide the tiles to their new slots (usePackedGrid) rather than going through a View Transition,
  // which freezes the board into a snapshot for its length.
  const saveOrder = useCallback((next: string[], after?: () => void) => {
    if (sameOrder(next, paths.current.ordered)) return;
    armFlip();
    flushSync(() => {
      setCustomOrder((prev) => mergeOrder(prev, next));
      setSortMode("custom");
    });
    after?.();
  }, []);
  const dropTile = useCallback((path: string, target: string, side: DropSide) => saveOrder(moveTo(paths.current.ordered, path, target, side)), [saveOrder]);
  const moveTile = useCallback((path: string, dir: 1 | -1) => {
    saveOrder(moveBy(paths.current.ordered, paths.current.visible, path, dir), () => {
      // Reordering re-inserts the tile's DOM node, which drops focus; put it back on the handle for the next key press.
      tileEl(path)?.querySelector<HTMLElement>(".drag-handle")?.focus({ preventScroll: true });
      const name = paths.current.repos.find((r) => r.path === path)?.name ?? path;
      announce(`${name} ${paths.current.visible.indexOf(path) + 1}번째로 이동`);
    });
  }, [saveOrder, announce]);
  // A preset replaces any size dragged by hand.
  const resizeTile = useCallback((path: string, size: TileSize) => {
    armFlip();
    setSizes((prev) => {
      const next = { ...prev };
      if (size === "normal") delete next[path];
      else next[path] = size;
      return next;
    });
    setCustom((prev) => withCustom(prev, path, { w: null, h: null }));
  }, [setSizes, setCustom]);
  const resizeFree = useCallback((path: string, patch: CustomPatch) => {
    armFlip();
    setCustom((prev) => withCustom(prev, path, patch));
  }, [setCustom]);
  const startResize = useTileResize(resizeFree);
  // The narrowest a tile may get, in tracks of the grid as it is now wide; keyboard, palette and saved widths all honour it.
  const [minW, setMinW] = useState(MIN_SPAN);
  const gridEl = useRef<HTMLElement | null>(null);
  const gridRo = useRef<ResizeObserver | null>(null);
  const packGrid = usePackedGrid();
  const measureGrid = useCallback(() => {
    const el = gridEl.current;
    if (el) setMinW(minSpan(colsNow.current, el.clientWidth, parseFloat(getComputedStyle(el).columnGap) || GRID_GAP));
  }, []);
  const gridRef = useCallback((el: HTMLElement | null) => {
    gridRo.current?.disconnect();
    gridRo.current = null;
    gridEl.current = el;
    packGrid(el);
    if (!el) return;
    measureGrid();
    if (typeof ResizeObserver === "undefined") return;
    gridRo.current = new ResizeObserver(measureGrid);
    gridRo.current.observe(el);
  }, [measureGrid, packGrid]);
  useLayoutEffect(measureGrid, [cols, measureGrid]);
  const resetSizes = (size?: TileSize) => {
    armFlip();
    setSizes(size ? Object.fromEntries(board.repos.map((r) => [r.path, size])) : {});
    setCustom({});
  };
  const pickSort = (mode: SortMode) => {
    if (mode === "custom" && !customOrder.length) setCustomOrder(orderedPaths);
    setSortMode(mode);
  };
  const { start: startDrag } = useTileDrag(dropTile);

  const deferredQuery = useDeferredValue(query);
  const parsed = useMemo(() => parseQuery(deferredQuery), [deferredQuery]);
  const searching = !isEmptyQuery(parsed);

  // Per repo, recomputed only when that repo's log or the query changed, so untouched tiles keep their memo.
  // since: depends on the clock, so those results are redone on the minute tick; other queries ignore it.
  const clock = parsed.sinceS !== null ? now : 0;
  const matches = useMemo(() => {
    const out = new Map<string, { m: RepoMatch; s: TileSearch | null }>();
    if (!searching) {
      matchCache.current.clear();
      return out;
    }
    for (const r of board.repos) {
      const data = board.logs[r.path]?.data;
      const text = repoSearchText(r.name, labels[r.path]);
      const hit = matchCache.current.get(r.path);
      if (hit && hit.data === data && hit.text === text && hit.q === parsed && hit.identity === identity && hit.clock === clock) {
        out.set(r.path, hit);
        continue;
      }
      const commits = data?.commits ?? [];
      const names = parsed.branches.length ? nameCommits(commits, findTrunk(commits)?.name ?? null) : undefined;
      const { m, s } = keepUnchanged(hit, matchRepo(text, commits, parsed, { nowS: (clock || Date.now()) / 1000, identity, names }), parsed.text);
      const entry = { data, text, q: parsed, identity, clock, m, s };
      matchCache.current.set(r.path, entry);
      out.set(r.path, entry);
    }
    return out;
  }, [searching, parsed, board.repos, board.logs, labels, identity, clock]);

  const targets = useMemo(
    () => (searching ? matchTargets(visible.map((r) => r.path), new Map([...matches].map(([p, v]) => [p, v.m]))) : []),
    // visible is rebuilt every render; its path list is what matters.
    [searching, matches, visible.map((r) => r.path).join("\n")],
  );
  const matchedPaths = new Set(targets.map((t) => t.path));
  // While searching, the filter chips count only the repos the search leaves on the board.
  const hit = (path: string) => {
    const m = matches.get(path)?.m;
    return !!m && (m.shas.length > 0 || m.nameHit);
  };
  const matchedRepos = matchedPaths.size;
  const commitHits = targets.filter((t) => t.sha).length;
  // While searching, tiles that don't match stay mounted but hidden, so clearing the query brings them back as they were.
  const shownPaths = searching ? visiblePaths.filter((p) => matchedPaths.has(p)) : visiblePaths;
  paths.current.visible = shownPaths;
  const shownKey = shownPaths.join("\n");

  // Entering a search starts the results at the top; clearing it puts the board back where it was.
  // The position is tracked while browsing, since by the time the search commits, hiding tiles has already clamped it.
  const boardScroll = useRef(0);
  const searchingRef = useRef(searching);
  const pendingRepo = useRef<string | null>(null);
  const flushBoardScroll = useRef(() => {});
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    // Read once a frame, after it has painted: reading scrollTop in the scroll event itself forced a style and layout
    // pass every frame while rows were being built for tiles scrolling in.
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const record = (typing = !!searchRef.current?.value && document.activeElement === searchRef.current) => {
      frame = 0;
      // Typing in the sticky search box can scroll the board (caret reveal against scroll-padding); that is not a place to return to.
      if (!searchingRef.current && !typing) boardScroll.current = main.scrollTop;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => (timer = setTimeout(() => record(), 0)));
    };
    // A search typed within a frame of scrolling takes the position the scroll left, before its results clamp it.
    flushBoardScroll.current = () => {
      if (!frame) return;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      record(false);
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      main.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  useLayoutEffect(() => {
    const main = mainRef.current;
    const was = searchingRef.current;
    searchingRef.current = searching;
    if (!main || was === searching) return;
    if (searching) {
      main.scrollTop = 0;
      return;
    }
    // The tiles the search hid take their slots back first; packed after the restore, they would push the board down
    // under it and scroll anchoring would carry the position along.
    if (gridEl.current) repackNow(gridEl.current);
    main.scrollTop = boardScroll.current;
    const tile = pendingRepo.current ? tileEl(pendingRepo.current) : undefined;
    pendingRepo.current = null;
    if (!tile) return;
    tile.scrollIntoView?.({ block: "nearest" });
    // A tile that was hidden builds its rows on reveal, a frame later.
    requestAnimationFrame(() => (tile.querySelector<HTMLElement>("[role=option][tabindex='0']") ?? tile).focus({ preventScroll: true }));
  }, [searching]);

  // Tiles that come into view (search narrowed, refined or cleared) fade in rather than popping.
  const prevShown = useRef<{ paths: Set<string>; searching: boolean; maxed: string | null } | null>(null);
  useLayoutEffect(() => {
    const prev = prevShown.current;
    const now = new Set(shownKey ? shownKey.split("\n") : []);
    prevShown.current = { paths: now, searching, maxed };
    // Maximizing and restoring fade the tiles on screen themselves (morphTo).
    if (!prev || reduced() || prev.maxed !== maxed) return;
    const entering = searching && !prev.searching;
    // Only tiles on screen fade: WebKit paints each animating tile into its own layer, and fading every tile a cleared
    // search brought back held up two frames there for 100ms+ each. Every rect is read before the first animate(), which
    // would otherwise invalidate style and make the next read lay out again.
    const view = mainRef.current?.getBoundingClientRect();
    const fading = [...document.querySelectorAll<HTMLElement>(".grid > .tile")].filter((el) => {
      const path = el.dataset.path!;
      if (!now.has(path) || (!entering && prev.paths.has(path))) return false;
      const r = view && el.getBoundingClientRect();
      return !view || !r || (r.bottom >= view.top && r.top <= view.bottom);
    });
    // The end is left implicit, so it lands on the tile's own resting opacity (a seen tile rests dimmed) without
    // a getComputedStyle per tile forcing style in the middle of the commit.
    for (const el of fading) el.animate?.([{ opacity: 0, offset: 0 }], { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }, [shownKey, searching, maxed]);
  const activeTarget = cursor >= 0 ? targets[cursor] ?? null : null;

  useEffect(() => setCursor(-1), [parsed]);

  // Enter in the search box steps with focus kept in the box (so the next Enter steps again); ⌘G hands focus to the row.
  const goToMatch = useCallback(
    (dir: 1 | -1, focusRow = true) => {
      if (!targets.length) return;
      const next = stepIndex(cursor, targets.length, dir);
      setCursor(next);
      const t = targets[next];
      const tile = tileEl(t.path, t.sha ?? undefined);
      if (!tile) return;
      const behavior: ScrollBehavior = reduced() ? "auto" : "smooth";
      const row = t.sha ? [...tile.querySelectorAll<HTMLElement>("[role=option]")].find((n) => n.dataset.sha === t.sha) : tile.querySelector<HTMLElement>("[role=option][tabindex='0']");
      if (!row) return tile.scrollIntoView?.({ block: "nearest", behavior });
      if (focusRow) row.focus({ preventScroll: true });
      row.scrollIntoView?.({ block: "center", behavior });
    },
    [targets, cursor],
  );

  const focusSearch = () => {
    // The box is sticky and always on screen, but WebKit still "reveals" it on focus, scrolling the board ~470px up.
    searchRef.current?.focus({ preventScroll: true });
    searchRef.current?.select();
  };

  const focusTile = (dir: 1 | -1) => {
    const tiles = [...document.querySelectorAll<HTMLElement>(".grid:not(.has-max) [data-path]:not([hidden]), .grid [data-path].maxed")];
    if (!tiles.length) return;
    const cur = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-path]");
    const i = cur ? tiles.indexOf(cur) : -1;
    const next = reveal(tiles[i < 0 ? (dir === 1 ? 0 : tiles.length - 1) : Math.max(0, Math.min(tiles.length - 1, i + dir))]);
    const row = next.querySelector<HTMLElement>("[role=option][tabindex='0']");
    (row ?? next).focus({ preventScroll: true });
    next.scrollIntoView?.({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
  };

  // Shown, not announced: the live region is kept for bulk-change summaries and rewrite warnings.
  const changeZoom = (next: number) => {
    setZoom(next);
    setZoomNote(`화면 크기 ${zoomLabel(next)}`);
    clearTimeout(zoomClear.current);
    zoomClear.current = setTimeout(() => setZoomNote(""), STATUS_CLEAR_MS);
  };

  const openPalette = () => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const hover = document.querySelector<HTMLElement>(".grid [data-path]:hover")?.dataset.path ?? null;
    setPalette({ ctx: maxed ?? opener?.closest<HTMLElement>("[data-path]")?.dataset.path ?? null, hover, opener });
  };
  const closePalette = () => {
    const opener = palette?.opener;
    setPalette(null);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (isTerminalToggle(e)) {
        e.preventDefault();
        toggleTerminal();
        return;
      }
      // The shell owns every key while it has focus, ⌘K and single-key shortcuts included.
      if (inTerminal(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      // ⌘K works everywhere; over the diff drawer it closes the drawer first, whose own keys (j/k, Tab) would otherwise eat the palette's typing.
      if (mod && key === "k" && diff) {
        setDiff(null);
        openPalette();
      } else if (diff) return;
      // ⌘K is ignored under 환경설정 so two modals never stack (over the diagram page it offers only diagram commands); zoom still works there to preview the 화면 크기 row.
      else if (mod && key === "k" && !settings) {
        if (palette) closePalette();
        else openPalette();
      } else if (palette) return;
      else if (mod && e.key === ",") {
        setHelp(false);
        setSettings((s) => !s);
      } else if (mod && (key === "=" || key === "+")) changeZoom(stepZoom(zoom, 1));
      else if (mod && key === "-") changeZoom(stepZoom(zoom, -1));
      else if (mod && key === "0") changeZoom(1);
      else if (settings || dgPage) return;
      else if (mod && key === "f") focusSearch();
      else if (mod && key === "r") boardRef.current.sync();
      else if (mod && key === "g") goToMatch(e.shiftKey ? -1 : 1);
      else if (e.key === "Escape" && help) setHelp(false);
      else if (isTypingTarget(e.target) || mod || e.altKey) return;
      else if (e.key === "/") focusSearch();
      else if (e.key === "?") setHelp((h) => !h);
      else if (e.key === "[") focusTile(-1);
      else if (e.key === "]") focusTile(1);
      else if (e.key === "Escape" && maxedNow()) unmax();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [diff, help, maxed, goToMatch, palette, settings, dgPage, zoom, terms.shown]);

  const showToast = (t: Omit<Toast, "id">) => {
    clearTimeout(toastTimer.current);
    setToast({ ...t, id: Date.now() });
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  const dgRepoName = (p: string) => {
    const r = board.repos.find((x) => x.path === p) ?? board.hiddenRepos.find((x) => x.path === p);
    return r ? repoTitle(r.name, labels[p]) : p.split("/").pop() ?? p;
  };
  dgEvents.current = {
    // The page already shows the finished job, with 열기, for the repo it is on.
    done: (meta) => dgPage && dgRepo === meta.repoPath ? undefined : showToast({ ok: true, repo: dgRepoName(meta.repoPath), text: meta.title, action: { label: "열기", run: () => void openDiagram(meta.id).catch((e) => showToast({ text: `다이어그램을 열지 못했습니다: ${String(e)}` })) } }),
    failed: (job) => {
      if (job.reason === "auth") claude.recheck();
      if (!job.repoPath) return showToast({ text: `다이어그램을 만들지 못했습니다${job.message ? `: ${job.message}` : ""}` });
      // The page already shows the failure, with its next step, for the repo it is on.
      if (dgPage && dgRepo === job.repoPath) return;
      showToast({ repo: dgRepoName(job.repoPath), text: "다이어그램을 만들지 못했습니다", action: { label: "보기", run: () => openDiagramPage(job.repoPath) } });
    },
  };
  const copyInstall = () => {
    const done = () => showToast({ text: "설치 명령을 복사했습니다. 터미널에 붙여 넣어 실행하세요" });
    const failed = () => showToast({ text: "복사하지 못했습니다" });
    if (navigator.clipboard) navigator.clipboard.writeText(INSTALL_COMMAND).then(done, failed);
    else failed();
  };
  const pauseToast = () => clearTimeout(toastTimer.current);
  const resumeToast = () => {
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };

  const removeRoot = (root: string) => {
    const index = board.roots.indexOf(root);
    board.removeRoot(root);
    showToast({ text: `'${root.split("/").pop()}' 폴더를 목록에서 뺐습니다`, undo: () => board.restoreRoot(root, index) });
  };

  const fetchingAny = Object.keys(board.fetching).length > 0;
  const noRepos = board.repos.length === 0;
  const shownChanged = shownPaths.filter((p) => changed.includes(p));
  const freshTotal = board.repos.reduce((n, r) => n + board.freshCount(r.path), 0);

  // Every failed repo counts, even one the filter or search hides, so the toolbar never understates failures.
  const failedPaths = (orderedPaths.length ? orderedPaths : board.repos.map((r) => r.path))
    .filter((p) => (board.online && board.fetchErrors[p]) || board.logs[p]?.error || crashed.has(p));
  // Only the fetch the user asked for is announced; background rounds keep the count on the toolbar line.
  const fetchAll = async () => {
    if (!board.online) return announce(OFFLINE_NOTE);
    const failed = await board.fetchAll();
    if (failed) announce(`레포 ${failed}개 fetch 실패`);
  };

  const statusText = board.scanProgress
    ? `레포 읽는 중 ${board.scanProgress.done}/${board.scanProgress.total}`
    : zoomNote || status || (!board.online ? "오프라인" : fetchingAny ? "원격 확인 중…" : board.fetchedAt ? `${formatAgo(board.fetchedAt, now)} 원격 확인` : "");

  // The toolbar stays one line: what does not fit beside the search (at its narrowest) and the live slot folds into
  // 더보기, first the view controls (fold 1), then the filter chips (fold 2), then the usage hint (fold 3); a window too
  // narrow even for that lets the line wrap (fold 4). A folded group's width is the one it had when last shown at the same font size, so unfolding is
  // decided without showing it first; with none known yet it is shown once and measured, in a layout effect, so nothing
  // is painted in between.
  const fitToolbar = useCallback(() => {
    const bar = toolbarRef.current;
    if (!bar) return;
    const cs = getComputedStyle(bar);
    const avail = bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (!(avail > 0)) return;
    const gap = parseFloat(cs.columnGap) || 0;
    const kids = [...bar.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.offsetWidth > 0);
    // Flexible items count at their minimum: the search and the live slot give way before anything folds.
    const need = kids.reduce((sum, el) => {
      const ks = getComputedStyle(el);
      const min = parseFloat(ks.minWidth);
      return sum + (ks.flexShrink !== "0" && min > 0 ? min : el.offsetWidth);
    }, 0) + gap * (kids.length - 1);
    const slack = avail - need;
    const f = foldNow.current;
    const known = foldKnown.current;
    const key = `${fontSize}|${board.repos.length}`;
    if (f === 0 && viewRef.current) known.view = { key, w: viewRef.current.offsetWidth };
    if (f < 2 && filterRef.current) known.chips = { key, w: filterRef.current.offsetWidth };
    if (f < 3 && coachRef.current) known.coach = { key, w: coachRef.current.offsetWidth };
    let next = f;
    if (slack < 0) next = Math.min(4, f + 1);
    else if (f === 4) next = 3;
    else if (f === 3) {
      if (coachSeen || known.coach?.key !== key || slack >= known.coach.w + gap) next = 2;
    } else if (f === 2) {
      if (known.chips?.key !== key || slack >= known.chips.w + gap) next = 1;
    } else if (f === 1) {
      const endGap = parseFloat(getComputedStyle(bar.querySelector(".toolbar-end")!).columnGap) || 0;
      const leaving = [...bar.querySelectorAll<HTMLElement>(".toolbar-more, [data-fold-only]")].reduce((sum, el) => sum + el.offsetWidth + endGap, 0);
      if (known.view?.key !== key || slack >= known.view.w + endGap - leaving) next = 0;
    }
    if (next !== f) {
      foldNow.current = next;
      setFold(next);
    }
  }, [fontSize, board.repos.length, coachSeen]);
  // The diagram chip comes and goes with its jobs and is as wide as its label.
  const dgChip = chipLabel(diagrams.jobs, dgRepoName);
  useLayoutEffect(fitToolbar, [fitToolbar, fold, noRepos, maxed, dgChip]);
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => fitToolbar());
    ro.observe(bar);
    return () => ro.disconnect();
  }, [fitToolbar]);

  // The toolbar sticks to the top of the board, so scrolling a tile into view must stop below it.
  useEffect(() => {
    const bar = toolbarRef.current, main = mainRef.current;
    if (!bar || !main || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => main.style.setProperty("--toolbar-h", `${bar.offsetHeight}px`));
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  const jumpToChanged = () => {
    if (!shownChanged.length) return;
    const step = nextChanged(shownChanged, changedStep.current);
    if (!step) return;
    changedStep.current = step;
    tileEl(step.path)?.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
  };
  const jumpToFailed = () => {
    const step = nextChanged(failedPaths, failedStep.current);
    if (!step) return;
    failedStep.current = step;
    if (!shownPaths.includes(step.path)) return goToRepo(step.path);
    tileEl(step.path)?.scrollIntoView?.({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
  };
  const failedTip = failedPaths.map((p) => {
    const name = board.repos.find((r) => r.path === p)?.name ?? p;
    return `${name}: ${crashed.has(p) ? "타일 그리기 오류" : board.logs[p]?.error ? "그래프 읽기 실패" : "fetch 실패"}`;
  }).join("\n");
  const fetchLabel = intervalLabel(board.fetchInterval);
  const liveTitle = [
    `로컬 커밋·브랜치 변경: 즉시 반영 · 수정 중인 파일: 화면의 타일은 30초마다 · 원격 push: ${!board.online ? "오프라인이라 멈춤" : board.fetchInterval ? `${fetchLabel}마다 확인` : "자동 확인 꺼짐"}`,
    `마지막 동기화 ${board.syncedAt ? formatAgo(board.syncedAt, now) : "아직 없음"}${board.fetchedAt ? ` · 원격 확인 ${formatAgo(board.fetchedAt, now)}` : ""}`,
    ...(board.unwatched.length ? [`감시하지 못한 레포 (2분마다 확인): ${unwatchedNames(board.unwatched, board.repos, labels).join(", ")}`] : []),
  ].join("\n");

  const pickFilter = (id: Filter) => {
    setFilter(id);
    setMaxed(null);
    // Entering (or pressing again) the new-commits filter takes a fresh snapshot, dropping tiles acknowledged meanwhile.
    setFreshSnap(id === "fresh" ? board.repos.map((r) => r.path).filter((p) => board.freshCount(p) > 0) : null);
  };

  // The button disappears once nothing is new; keep focus in the toolbar on the filter that is in effect.
  const markAllSeen = (e: React.MouseEvent<HTMLElement>) => {
    if (document.activeElement === e.currentTarget) filterRef.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus({ preventScroll: true });
    board.markAllSeen();
  };

  const chips: [Filter, string][] = [["all", "전체"], ["fresh", "새 커밋 있음"], ["week", "최근 7일"], ["dirty", "작업 중"], ["unsynced", "push·pull"]];

  // The same controls render in the toolbar or, when the line is too short for them, in its 더보기 panel.
  const filterChips = (ref?: React.Ref<HTMLDivElement>) => (
    <div ref={ref} role="group" aria-label="필터" className="row gap6 toolbar-filters" style={{ "--count-w": `${String(board.repos.length).length}ch` } as CSSProperties}>
      {chips.map(([id, label]) => (
        <button key={id} className={`chip${filter === id ? " on" : ""}`} aria-pressed={filter === id} data-tip={CHIP_TIPS[id]} onClick={() => pickFilter(id)}>
          {label}
          <span className="count">{board.repos.filter((r) => passes(r.path, id) && (!searching || hit(r.path))).length}</span>
        </button>
      ))}
    </div>
  );
  const colButtons = (
    <div role="group" aria-label="열 수" className={`seg-group${maxed ? " off" : ""}`}>
      {[1, 2, 3].map((n) => (
        <button key={n} className={`seg${cols === n && !maxed ? " on" : ""}`} aria-pressed={cols === n} disabled={!!maxed} data-tip={`한 줄에 레포 ${n}개씩 보기`} onClick={() => pickCols(n)}>{n}열</button>
      ))}
    </div>
  );
  const backButton = (off: string) => (
    <button className={`btn${maxed ? "" : ` ${off}`}`} data-fold-only={off ? undefined : ""} onClick={unmax} data-tip="크게 보기를 닫고 모든 레포 보기 (Esc)">바둑판으로 돌아가기</button>
  );
  const sortSelect = (
    <label className="check">
      <span className="sr">정렬</span>
      <select className="select" value={sortMode} onChange={(e) => pickSort(e.target.value as SortMode)} data-tip="타일 정렬 기준. 타일 손잡이를 끌면 사용자 지정 순서로 바뀝니다">
        <option value="recent">최근 활동순</option>
        <option value="name">이름순</option>
        <option value="custom">사용자 지정</option>
      </select>
    </label>
  );

  const coach = (ref?: React.Ref<HTMLDivElement>) => (
    <div ref={ref} className="coach" role="note" aria-label="사용법 안내">
      <button className="coach-open" onClick={() => setHelp(true)} data-tip={COACH_TIP}><Icon name="info" size={13} />사용법</button>
      <button className="icon-btn sm" aria-label="사용법 안내 닫기" data-tip="알겠습니다: 다시 보이지 않게 닫기" onClick={() => setCoachSeen(true)}><Icon name="close" size={12} /></button>
    </div>
  );

  const goToRepo = (path: string) => {
    const hidden = !visible.some((r) => r.path === path);
    // A repo the search hides: clear the search first, and go there once the board is back.
    // One that matches but sits outside the filter only needs the filter widened, so the query stays.
    if (searching && !hit(path)) {
      if (hidden || maxed) flushSync(() => (hidden ? pickFilter("all") : setMaxed(null)));
      pendingRepo.current = path;
      setQuery("");
      return;
    }
    if (hidden || (maxed && maxed !== path)) flushSync(() => (hidden ? pickFilter("all") : setMaxed(null)));
    const tile = tileEl(path);
    if (!tile) return;
    tile.scrollIntoView?.({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
    (tile.querySelector<HTMLElement>("[role=option][tabindex='0']") ?? tile).focus({ preventScroll: true });
  };

  const jumpToHead = (path: string) => {
    const tile = tileEl(path);
    if (!tile) return;
    const view = mainRef.current?.getBoundingClientRect();
    const r = tile.getBoundingClientRect();
    const board = !!view && !reduced() && (r.top < view.top || r.bottom > view.bottom);
    tile.scrollIntoView?.({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
    tile.dispatchEvent(new CustomEvent(HEAD_EVENT, { detail: { board } }));
  };

  const open = (path: string, target: OpenTarget) =>
    openIn(path, target, target === "editor" ? editorApp : target === "terminal" ? terminalApp : null).catch((e) => showToast({ text: `열지 못했습니다: ${String(e)}` }));
  const openRef = useRef(open);
  openRef.current = open;
  const openEditor = useCallback((path: string) => openRef.current(path, "editor"), []);

  const hideRepo = (path: string) => {
    if (maxedNow() === path) setMaxed(null);
    const name = repoTitle(board.repos.find((r) => r.path === path)?.name ?? path.split("/").pop() ?? path, labels[path]);
    const tiles = [...document.querySelectorAll<HTMLElement>(".grid:not(.has-max) [data-path]:not([hidden]), .grid [data-path].maxed")];
    const i = tiles.findIndex((t) => t.dataset.path === path);
    const next = i < 0 ? undefined : (tiles[i + 1] ?? tiles[i - 1]);
    flushSync(() => board.hideRepo(path));
    showToast({ text: `'${name}' 레포를 숨겼습니다`, undo: () => board.showRepo(path) });
    // The hidden tile took focus with it; keep keyboard users where they were on the board.
    const lost = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
    if (lost && next?.isConnected) (next.querySelector<HTMLElement>("[role=option][tabindex='0']") ?? next).focus({ preventScroll: true });
  };
  const hideRef = useRef(hideRepo);
  hideRef.current = hideRepo;
  const onHideRepo = useCallback((path: string) => hideRef.current(path), []);
  const openHidden = () => {
    setSettingsAt("hidden");
    setSettings(true);
  };
  const openWeb = (url: string, webUrl: string) => openWebLink(url, webUrl).catch((e) => showToast({ text: `열지 못했습니다: ${e instanceof Error ? e.message : String(e)}` }));
  const openWebRef = useRef(openWeb);
  openWebRef.current = openWeb;
  const onOpenWeb = useCallback((url: string, webUrl: string) => void openWebRef.current(url, webUrl), []);
  const terminalName = terminalApp && terminalApp !== "Terminal" ? appLabel(terminalApp) : "터미널";

  // With a repo, the page opens on it; `compose` also puts the cursor in its request box.
  function openDiagramPage(path?: string, compose = false) {
    if (path) setDgRepo(path);
    // A one-shot: a plain open puts focus in the repo search again.
    setDgFocus((n) => (compose ? n + 1 : 0));
    setHelp(false);
    setDgPage(true);
  }
  const createDiagramFor = (path: string) => openDiagramPage(path, true);

  const buildCommands = (ctx: string | null, hover: string | null = null): PaletteCommand[] => {
    const repoName = (p: string) => {
      const r = board.repos.find((x) => x.path === p);
      return r ? repoTitle(r.name, labels[p]) : p.split("/").pop() ?? p;
    };
    const repoWords = (p: string, name: string) => [name, ...(labels[p]?.alias ? [labels[p].alias!] : []), p];
    const webWords = (web: string) => [hostLabel(web), "웹", "브라우저", "browser", "remote", "원격"];
    const webCommands = (p: string, n: string): PaletteCommand[] => {
      const data = board.logs[p]?.data;
      const web = data?.webUrl;
      if (!web) return [];
      const compare = data.branch ? branchCompareLink(web, data.branch, data.defaultBranch) : null;
      return [
        { id: "ctx:web", group: n, label: openRepoLabel(web), keywords: [n, ...webWords(web)], run: () => openWeb(web, web) },
        ...(compare ? [{ id: "ctx:compare", group: n, label: `${data.branch}: ${compareLabel(web)}`, keywords: [n, ...webWords(web), "PR", "MR", "pull request", "비교"], run: () => openWeb(compare, web) }] : []),
      ];
    };
    const list: PaletteCommand[] = [];
    const headCmd = (p: string, n: string): PaletteCommand => (
      { id: "ctx:head", group: n, label: "현재 브랜치 위치로 이동", hint: "h", keywords: [n, "HEAD", "브랜치", "branch", "체크아웃", "현재"], run: () => jumpToHead(p) }
    );
    if (ctx) {
      const n = repoName(ctx);
      list.push(
        headCmd(ctx, n),
        { id: "ctx:finder", group: n, label: `Finder에서 열기`, keywords: [n, "폴더"], run: () => open(ctx, "finder") },
        ...webCommands(ctx, n),
        ...(editorApp ? [{ id: "ctx:editor", group: n, label: `${appLabel(editorApp)}에서 열기`, hint: "e", keywords: [n, "에디터", "editor", "code"], run: () => open(ctx, "editor") }] : []),
        { id: "ctx:terminal", group: n, label: `${terminalName}에서 열기`, keywords: [n, "터미널", "terminal", "shell"], run: () => open(ctx, "terminal") },
        { id: "ctx:term", group: n, label: "이 레포에서 터미널 열기", keywords: [n, "terminal", "shell", "셸", "인앱"], run: () => openTerminalAt(ctx) },
        { id: "ctx:diagram", group: n, label: "다이어그램 만들기", keywords: [n, ...DIAGRAM_WORDS], run: () => createDiagramFor(ctx) },
        { id: "ctx:fetch", group: n, label: `이 레포 fetch`, keywords: [n, "원격"], run: () => fetchOneByUser(ctx) },
        { id: "ctx:max", group: n, label: maxed === ctx ? "바둑판으로 돌아가기" : "크게 보기", keywords: [n], run: () => onToggleMax(ctx) },
      );
      if (!maxed) {
        list.push(
          { id: "ctx:earlier", group: n, label: "앞으로 옮기기", keywords: [n, "순서", "이동"], run: () => moveTile(ctx, -1) },
          { id: "ctx:later", group: n, label: "뒤로 옮기기", keywords: [n, "순서", "이동"], run: () => moveTile(ctx, 1) },
          ...TILE_SIZES.filter((s) => s.id !== (sizes[ctx] ?? "normal") || custom[ctx]).map((s): PaletteCommand => (
            { id: `ctx:size:${s.id}`, group: n, label: `타일 크기: ${s.label}`, keywords: [n, "크기", "size"], run: () => resizeTile(ctx, s.id) }
          )),
          ...([["w", 1, "넓히기"], ["w", -1, "좁히기"], ["h", 1, "높이기"], ["h", -1, "낮추기"]] as const).map(([axis, dir, label]): PaletteCommand => ({
            id: `ctx:grow:${axis}${dir}`, group: n, label: `타일 ${label}`, keywords: [n, "크기", "너비", "높이", "size", "resize"],
            run: () => {
              const el = [...document.querySelectorAll<HTMLElement>(".grid > [data-path]")].find((t) => t.dataset.path === ctx);
              const shownH = parseFloat(el?.style.getPropertyValue("--body-h") ?? "") || undefined;
              resizeFree(ctx, stepTile(sizes[ctx] ?? "normal", cols, custom[ctx], axis, dir, undefined, minW, packedSpan(el), shownH));
            },
          })),
          ...(custom[ctx] ? [{ id: "ctx:size:free-reset", group: n, label: "직접 조절한 크기 되돌리기", keywords: [n, "크기", "초기화"], run: () => resizeFree(ctx, { w: null, h: null }) }] : []),
        );
      }
      if (board.pathFilters[ctx]) list.push({ id: "ctx:unfilter", group: n, label: "경로 필터 해제", keywords: [n, board.pathFilters[ctx]], run: () => board.setPathFilter(ctx, null) });
      list.push(
        board.noAutoFetch.includes(ctx)
          ? { id: "ctx:autofetch", group: n, label: "자동 fetch에 다시 넣기", keywords: [n, "fetch", "원격", "제외"], run: () => board.toggleAutoFetch(ctx) }
          : { id: "ctx:autofetch", group: n, label: "자동 fetch에서 빼기", keywords: [n, "fetch", "원격", "제외"], run: () => board.toggleAutoFetch(ctx) },
        { id: "ctx:hide", group: n, label: "이 레포 숨기기", keywords: [n, "숨김", "hide", "감추기"], run: () => hideRepo(ctx) },
      );
    }
    list.push(
      { id: "sync", group: "동작", label: "동기화", hint: "⌘R", keywords: ["새로고침", "refresh", "sync"], run: () => board.sync() },
      { id: "fetch", group: "동작", label: "모든 레포 fetch", keywords: ["원격", "fetch", "pull"], run: () => { void fetchAll(); } },
      { id: "term:open", group: "동작", label: "터미널 열기", keywords: ["terminal", "shell", "셸", "새 탭"], run: () => openTerminalAt(terms.lastCwd) },
      { id: "diagram:page", group: "동작", label: "다이어그램 페이지 열기", keywords: [...DIAGRAM_WORDS, "저장소 고르기", "만들기", "목록"], run: () => openDiagramPage() },
      { id: "term:toggle", group: "동작", label: "터미널 패널 토글", hint: "⌃`", keywords: ["terminal", "shell", "숨기기", "보이기"], run: toggleTerminal },
      { id: "search", group: "동작", label: "커밋·레포 검색", hint: "/", keywords: ["찾기", "search"], run: focusSearch },
      ...(shownChanged.length ? [{ id: "changed", group: "동작", label: `다음 변경된 레포로 이동 (${shownChanged.length})`, keywords: ["변경", "업데이트", "이동"], run: jumpToChanged }] : []),
      ...(freshTotal > 0 ? [{ id: "seen", group: "동작", label: "새 커밋 모두 확인", keywords: ["읽음"], run: board.markAllSeen }] : []),
      // A pointer resting on a tile should not change what ⌘K then Enter does, so this comes after the global actions.
      ...(!ctx && hover && board.repos.some((r) => r.path === hover) ? [headCmd(hover, repoName(hover))] : []),
      ...chips.map(([id, label]): PaletteCommand => ({ id: `filter:${id}`, group: "필터", label: `필터: ${label}`, keywords: ["보기"], run: () => pickFilter(id) })),
      ...[1, 2, 3].map((n): PaletteCommand => ({ id: `cols:${n}`, group: "보기", label: `${n}열로 보기`, keywords: ["열", "column", "레이아웃"], run: () => morphTo(null, n) })),
      { id: "sizes:reset", group: "보기", label: "레이아웃: 모든 타일 보통 크기", keywords: ["크기", "프리셋", "초기화"], run: () => resetSizes() },
      { id: "sizes:small", group: "보기", label: "레이아웃: 모든 타일 작게", keywords: ["크기", "프리셋", "한눈에"], run: () => resetSizes("small") },
      { id: "remote", group: "보기", label: showRemote ? "원격 브랜치 숨기기" : "원격 브랜치 표시", keywords: ["remote", "origin"], run: () => setShowRemote(!showRemote) },
      { id: "density", group: "보기", label: density === "compact" ? "행 간격: 편안하게" : "행 간격: 촘촘하게", keywords: ["밀도", "density", "compact"], run: () => setDensity(density === "compact" ? "comfortable" : "compact") },
      { id: "zoom-in", group: "보기", label: "화면 확대", hint: "⌘+", keywords: ["zoom", "크게"], run: () => changeZoom(stepZoom(zoom, 1)) },
      { id: "zoom-out", group: "보기", label: "화면 축소", hint: "⌘−", keywords: ["zoom", "작게"], run: () => changeZoom(stepZoom(zoom, -1)) },
      { id: "zoom-reset", group: "보기", label: "화면 원래 크기", hint: "⌘0", keywords: ["zoom", "100%"], run: () => changeZoom(1) },
      { id: "help", group: "보기", label: "키보드 단축키", hint: "?", keywords: ["도움말", "help"], run: () => setHelp(true) },
      { id: "settings", group: "보기", label: "환경설정", hint: "⌘,", keywords: ["설정", "settings", "preferences", "버전"], run: () => setSettings(true) },
      ...(board.hidden.length ? [{ id: "hidden", group: "보기", label: `숨긴 레포 (${board.hidden.length})`, keywords: ["숨김", "hide", "다시 보이기"], run: openHidden }] : []),
      ...diagrams.list.map((d): PaletteCommand => {
        const n = repoName(d.repoPath);
        return { id: `diagram:${d.id}`, group: "다이어그램", label: `다이어그램: ${d.title} (${n})`, keywords: [n, d.request, kindLabel(d.kind), ...DIAGRAM_WORDS], searchOnly: true, run: () => openDiagram(d.id).catch((e) => showToast({ text: `다이어그램을 열지 못했습니다: ${String(e)}` })) };
      }),
      ...board.repos.map((r): PaletteCommand => ({ id: `diagram-new:${r.path}`, group: "다이어그램", label: `다이어그램 만들기: ${repoTitle(r.name, labels[r.path])}`, keywords: [...repoWords(r.path, r.name), ...DIAGRAM_WORDS], searchOnly: true, requires: repoWords(r.path, r.name), run: () => createDiagramFor(r.path) })),
      ...board.repos.map((r): PaletteCommand => ({ id: `repo:${r.path}`, group: "레포로 이동", label: repoTitle(r.name, labels[r.path]), keywords: repoWords(r.path, r.name), run: () => goToRepo(r.path) })),
      ...board.repos.flatMap((r): PaletteCommand[] => {
        if (r.path === ctx) return [];
        const web = board.logs[r.path]?.data?.webUrl;
        return [
          { id: `finder:${r.path}`, group: "열기", label: `Finder에서 열기 · ${repoTitle(r.name, labels[r.path])}`, keywords: [...repoWords(r.path, r.name), "폴더"], searchOnly: true, run: () => open(r.path, "finder") },
          { id: `terminal:${r.path}`, group: "열기", label: `${terminalName}에서 열기 · ${repoTitle(r.name, labels[r.path])}`, keywords: [...repoWords(r.path, r.name), "터미널", "terminal"], searchOnly: true, run: () => open(r.path, "terminal") },
          ...(web ? [{ id: `web:${r.path}`, group: "열기", label: `${openRepoLabel(web)} · ${repoTitle(r.name, labels[r.path])}`, keywords: [...repoWords(r.path, r.name), ...webWords(web)], searchOnly: true, run: () => openWeb(web, web) }] : []),
          ...(editorApp ? [{ id: `editor:${r.path}`, group: "열기", label: `${appLabel(editorApp)}에서 열기 · ${repoTitle(r.name, labels[r.path])}`, keywords: [...repoWords(r.path, r.name), "에디터", "editor"], searchOnly: true, run: () => open(r.path, "editor") }] : []),
        ];
      }),
    );
    return list;
  };
  // Over the diagram page the board's commands would act out of sight: only saved diagrams (listed from the start) and making one in a repo.
  const diagramCommands = (all: PaletteCommand[]) =>
    all.filter((c) => (c.id.startsWith("diagram:") && c.id !== "diagram:page") || c.id.startsWith("diagram-new:")).map((c) => (c.id.startsWith("diagram:") ? { ...c, searchOnly: false } : c));

  const settingSections = (): SettingSection[] => [
    {
      id: "general", nav: "보드", title: "일반", icon: "gear", description: "앱 전체의 확대 비율과 글자 크기, 레포를 열 외부 앱",
      groups: [{
        title: "화면",
        items: [
          {
            id: "zoom", label: "화면 크기", hint: "앱 전체 확대·축소 (⌘+ / ⌘− / ⌘0)", keywords: ["zoom", "확대", "축소", "배율"],
            control: (
              <div role="group" aria-label="화면 크기" className="seg-group">
                <button className="seg" aria-label="화면 축소" data-tip="화면 축소 (⌘−)" onClick={() => changeZoom(stepZoom(zoom, -1))}>−</button>
                <button className="seg" aria-label={`원래 크기로 (현재 ${zoomLabel(zoom)})`} data-tip="원래 크기로 (⌘0)" onClick={() => changeZoom(1)}>{zoomLabel(zoom)}</button>
                <button className="seg" aria-label="화면 확대" data-tip="화면 확대 (⌘+)" onClick={() => changeZoom(stepZoom(zoom, 1))}>+</button>
              </div>
            ),
          },
          {
            id: "font", label: "글자 크기", hint: `UI 글자와 커밋 행 높이를 함께 조절합니다 (${FONT_MIN}\u2060–\u2060${FONT_MAX}px)`, keywords: ["font", "폰트", "텍스트"],
            control: <FontSizeControl value={fontSize} onChange={setFontSize} />,
          },
        ],
      }, {
        title: "외부 앱",
        items: [
          {
            id: "editorApp", label: "에디터", keywords: ["editor", "vscode", "cursor", "열기", "앱"],
            hint: apps.editors.length ? "타일의 에디터 버튼과 e 키, ⌘K의 \"에디터에서 열기\"가 레포 폴더를 이 앱으로 엽니다" : "지원하는 에디터(VS Code, Cursor, Windsurf, Zed, Sublime Text, VSCodium)를 응용 프로그램 폴더에서 찾지 못했습니다",
            control: (
              <select className="select" aria-label="에디터" value={editorApp ?? ""} disabled={!apps.editors.length} onChange={(e) => setEditorPref(e.target.value)}>
                {apps.editors.length ? apps.editors.map((a) => <option key={a} value={a}>{appLabel(a)}</option>) : <option value="">설치된 에디터 없음</option>}
              </select>
            ),
          },
          {
            id: "terminalApp", label: "외부 터미널", keywords: ["terminal", "iterm", "warp", "ghostty", "열기", "앱"],
            hint: "\"터미널에서 열기\"가 쓰는 앱. 앱 안의 터미널 패널(⌃`)과는 별개입니다",
            control: (
              <select className="select" aria-label="외부 터미널" value={terminalApp ?? "Terminal"} disabled={apps.terminals.length < 2} onChange={(e) => setTerminalPref(e.target.value)}>
                {(apps.terminals.length ? apps.terminals : ["Terminal"]).map((a) => <option key={a} value={a}>{appLabel(a)}</option>)}
              </select>
            ),
          },
        ],
      }],
    },
    {
      id: "graph", nav: "보드", title: "그래프", icon: "branch", description: "커밋 그래프를 그리는 방식과 브랜치 색",
      groups: [
        {
          title: "표시",
          items: [
            {
              id: "density", label: "행 간격", keywords: ["density", "밀도", "촘촘", "높이"],
              hint: density === "compact" ? `행 높이 ${rowHeight("compact", fontSize)}px: 한 타일에 더 많은 커밋` : `행 높이 ${rowHeight("comfortable", fontSize)}px`,
              control: (
                <div role="group" aria-label="행 간격" className="seg-group">
                  {(["comfortable", "compact"] as const).map((d) => (
                    <button key={d} className={`seg${density === d ? " on" : ""}`} aria-pressed={density === d} data-tip={d === "compact" ? "행 높이를 줄여 한 타일에 커밋을 더 많이" : "행 사이를 넉넉하게"} onClick={() => setDensity(d)}>
                      {d === "compact" ? "촘촘함" : "편안함"}
                    </button>
                  ))}
                </div>
              ),
            },
            {
              id: "remote", label: "원격 브랜치 표시", hint: "origin/… 같은 원격 브랜치 라벨을 그래프에 함께 그립니다", keywords: ["remote", "origin"],
              control: <input type="checkbox" className="set-check" aria-label="원격 브랜치 표시" checked={showRemote} onChange={(e) => setShowRemote(e.target.checked)} />,
            },
            {
              id: "muteMerges", label: "머지 커밋 흐리게", hint: "머지 커밋의 설명 글자를 옅게 표시합니다. 그래프 점·선과 브랜치 라벨, HEAD 행은 그대로 둡니다", keywords: ["merge"],
              control: <input type="checkbox" className="set-check" aria-label="머지 커밋 흐리게" checked={muteMerges} onChange={(e) => setMuteMerges(e.target.checked)} />,
            },
            {
              id: "muteNonAncestors", label: "HEAD 밖 커밋 흐리게", keywords: ["ancestor", "조상"],
              hint: "현재 HEAD의 조상이 아닌 커밋(다른 브랜치에만 있는 커밋)을 옅게 그립니다. HEAD가 불러온 목록 안에 있을 때만 적용됩니다",
              control: <input type="checkbox" className="set-check" aria-label="HEAD 밖 커밋 흐리게" checked={muteNonAncestors} onChange={(e) => setMuteNonAncestors(e.target.checked)} />,
            },
          ],
        },
        {
          title: "색상",
          items: [{
            id: "laneTheme", label: "그래프 색상", hint: "브랜치 레인마다 쓰는 색", keywords: ["theme", "테마", "color", "팔레트", "레인"],
            body: <ThemePanel theme={laneTheme} onChange={setLaneTheme} />,
          }],
        },
      ],
    },
    {
      id: "diff", nav: "보드", title: "코드 보기", icon: "code", description: "diff 창의 구문 강조 색과 글꼴",
      groups: [{
        title: "구문 강조",
        items: [
          {
            id: "diffTheme", label: "색 테마", keywords: ["theme", "테마", "vscode", "cursor", "syntax", "highlight", "하이라이트", "색상"],
            hint: diffLook.theme?.note ?? (diffLook.theme ? `지금 쓰는 테마: ${diffLook.theme.label}` : "에디터 테마를 읽는 중…"),
            control: (
              <select className="select" aria-label="구문 강조 테마" value={diffLook.choice} onChange={(e) => { const v = normalizeChoice(e.target.value); if (v) setThemeChoice(v); }}>
                {(["code", "cursor"] as const).map((app) => (
                  <option key={app} value={app}>{APP_NAMES[app]} 테마 따르기{diffLook.loaded && !diffLook.editors[app]?.installed ? " (설치 안 됨)" : ""}</option>
                ))}
                {BUILTIN_THEMES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            ),
          },
          {
            id: "diffFont", label: "에디터 글꼴 따르기", keywords: ["font", "글꼴", "폰트", "ligature", "합자", "vscode"],
            hint: diffFontHint(diffLook.fontSource, diffLook.followFont),
            control: <input type="checkbox" className="set-check" aria-label="에디터 글꼴 따르기" checked={diffLook.followFont} onChange={(e) => setFollowFont(e.target.checked)} />,
          },
        ],
      }],
    },
    {
      id: "sync", nav: "보드", title: "동기화", icon: "refresh", description: "원격 저장소의 변경을 확인하는 방식",
      groups: [{
        title: "원격 확인",
        items: [{
          id: "fetchInterval", label: "자동 fetch", hint: "원격 push를 확인하는 주기. 레포마다 0~30초씩 어긋나게 git fetch를 실행합니다", keywords: ["fetch", "원격", "주기", "interval", "pull"],
          control: (
            <select className="select" aria-label="자동 fetch" data-tip="원격 변경을 확인하려고 git fetch를 자동 실행할 주기" value={board.fetchInterval} onChange={(e) => board.setFetchInterval(Number(e.target.value))}>
              {FETCH_INTERVALS.map((o) => <option key={o.ms} value={o.ms}>{o.label}</option>)}
            </select>
          ),
        }],
      }],
    },
    {
      id: "hidden", nav: "보드", title: "숨긴 레포", icon: "folder", description: "보드에서 숨긴 레포. 숨겨 둔 동안에는 읽거나 감시하거나 fetch하지 않습니다",
      groups: [{
        title: "레포 목록",
        hint: board.hidden.length ? undefined : "타일에서 우클릭하거나 ⌘K에서 ‘이 레포 숨기기’를 고르면 여기에 모입니다",
        items: board.hidden.length
          ? board.hidden.map((r) => ({
            id: `hidden:${r.path}`, label: repoTitle(r.name, labels[r.path]), hint: r.path, keywords: ["숨김", "hide", r.name, r.path],
            control: <button className="btn" data-tip="이 레포를 보드에 다시 보이기" onClick={() => board.showRepo(r.path)}>다시 보이기</button>,
          }))
          : [{ id: "hidden.none", label: "숨긴 레포 없음", keywords: ["숨김", "hide"] }],
      }],
    },
    claudeSection(claude),
    aboutSection({ ...update, onCopyInstall: copyInstall }),
  ];

  const renderEmpty = () => {
    if (board.roots.length === 0) {
      return (
        <div className="empty first-run">
          <Icon name="folder" size={28} />
          <p>레포가 들어 있는 폴더를 추가하면 그 안의 git 레포를 찾아 바둑판으로 보여 줍니다.<br />
            고른 폴더부터 두 단계 아래(예: 작업폴더/팀/레포)까지 찾습니다.</p>
          <button className="btn primary" onClick={() => board.addRoot()} data-tip="레포가 들어 있는 폴더를 골라 스캔 목록에 추가"><Icon name="plus" size={14} />폴더 추가</button>
        </div>
      );
    }
    if (board.syncing && !board.repos.length) return <div className="empty"><p>레포를 찾는 중입니다…</p></div>;
    if (holding) return <div className="empty"><p>레포를 읽는 중입니다…</p></div>;
    if (!board.repos.length && board.hidden.length) {
      return (
        <div className="empty">
          <p>모든 레포를 숨겼습니다.</p>
          <button className="btn" onClick={openHidden} data-tip="숨긴 레포 목록 보기 (환경설정)">숨긴 레포 보기</button>
        </div>
      );
    }
    if (!board.repos.length) {
      return (
        <div className="empty">
          <p>추가한 폴더에서 git 레포를 찾지 못했습니다.<br />고른 폴더부터 두 단계 아래(예: 작업폴더/팀/레포)까지만 찾으니, 레포에 더 가까운 폴더를 골라 주세요.</p>
          <button className="btn primary" onClick={() => board.addRoot(true)} data-tip="스캔할 폴더를 다른 폴더로 바꾸기"><Icon name="folder" size={14} />폴더 바꾸기</button>
        </div>
      );
    }
    return (
      <div className="empty">
        <p>{filter === "all" ? "" : EMPTY_FILTER[filter]}</p>
        <button className="btn" onClick={() => pickFilter("all")} data-tip={CHIP_TIPS.all}>전체 보기</button>
      </div>
    );
  };

  // Overlays stay mounted through their exit: the state says open or not, these hold the last value while it plays.
  const diffP = usePresence(diff);
  const paletteP = usePresence(palette);
  const settingsP = usePresence(settings);
  const dgPageP = usePresence(dgPage);
  const dgActive = diagrams.jobs.filter((j) => j.state === "queued" || j.state === "running").length;
  const dgRepos: PickerRepo[] = [
    ...board.repos.map((info) => ({ info, hidden: false })),
    ...board.hiddenRepos.map((info) => ({ info, hidden: true })),
  ];
  const helpP = usePresence(help);
  const toastP = usePresence(toast);

  return (
    <div className={`app${terms.shown ? " term-open" : ""}${settings || dgPage ? " settings-open" : ""}${dgPage && !settings ? " dg-open" : ""}`} style={{ ["--term-h" as string]: `${termH}px` }}>
      <aside className="sidebar" inert={settings || dgPage}>
        <div className="brand">
          <img src="/canopy-mark.svg" width="26" height="26" alt="" />
          <span>Canopy</span>
        </div>
        <nav aria-label="폴더" className="nav-group">
          <div className="nav-label">스캔할 폴더 · 레포 {board.repos.length}</div>
          {board.roots.map((root) => (
            <div key={root} className="root-item">
              <Icon name="folder" size={14} />
              <span className="grow trunc" title={root}>{root.split("/").pop()}</span>
              <button className="icon-btn sm" aria-label={`${root} 제거`} data-tip="스캔 목록에서 이 폴더 빼기" onClick={() => removeRoot(root)}><Icon name="close" size={12} /></button>
            </div>
          ))}
          <button className="nav dim" onClick={() => board.addRoot()} data-tip="레포가 들어 있는 폴더를 골라 스캔 목록에 추가"><Icon name="plus" size={14} />폴더 추가</button>
        </nav>
        {board.scanErrors.length > 0 && <div className="error small">{board.scanErrors.join("\n")}</div>}
        <div className="nav-group push-bottom" role="group" aria-label="앱">
          <button className="nav dim" onClick={() => openDiagramPage()} data-tip="저장소를 골라 Claude Code로 흐름·구조 다이어그램을 만들고 모아 보기">
            <Icon name="diagram" size={14} />다이어그램
            {dgActive > 0 && <Icon name="arc" size={12} className="spin dg-accent push" />}
          </button>
          <button className="nav dim" onClick={() => setSettings(true)} data-tip="화면·글자 크기, 그래프 색상, 동기화 설정과 버전 정보 (⌘,)"><Icon name="gear" size={14} />환경설정</button>
          <button className="nav dim" onClick={() => setHelp(true)} data-tip="키보드 단축키 목록 보기 (?)"><span className="kbd">?</span>단축키</button>
        </div>
      </aside>

      <main className="main" ref={mainRef} inert={settings || dgPage}>
        <header className={`toolbar${fold === 4 ? " wrap" : ""}`} ref={toolbarRef}>
          <div className={`search${searching ? " searching" : ""}`}>
            <label htmlFor="q" className="sr">커밋·레포 검색</label>
            <Icon name="search" size={16} className="search-icon" />
            <SearchField
              inputRef={searchRef} placeholder="커밋·레포 검색  (author: since:7d @me)" tip={`${SEARCH_HELP} (/ 또는 ⌘F)`}
              value={query} onValue={setQuery} onStart={() => flushBoardScroll.current()}
              onEnter={(back) => goToMatch(back ? -1 : 1, false)}
            />
            {searching && (
              <span className="search-count" aria-live="polite">
                {targets.length ? `${cursor >= 0 ? `${cursor + 1}/` : ""}${targets.length}` : "없음"}
              </span>
            )}
          </div>
          {!coachSeen && !noRepos && fold < 3 && coach(coachRef)}
          {!noRepos && fold < 2 && filterChips(filterRef)}
          <div className="toolbar-live">
            {freshTotal > 0 && <button className="chip" onClick={markAllSeen} data-tip="모든 레포의 새 커밋을 확인한 것으로 표시">모두 확인</button>}
            {shownChanged.length > 0 && (
              <button className="chip on" onClick={jumpToChanged} data-tip="화면 밖에서 바뀐 레포로 차례로 이동">변경 {shownChanged.length}</button>
            )}
            {failedPaths.length > 0 && (
              <button className="chip fail" onClick={jumpToFailed} data-tip={`실패한 레포로 차례로 이동\n${failedTip}`}>
                <Icon name="warn" size={12} />{failedPaths.length}개 실패
              </button>
            )}
            {board.hidden.length > 0 && (
              <button className="link-btn dim-link" onClick={openHidden} data-tip="숨긴 레포 목록 보기 (환경설정)">숨김 {board.hidden.length}</button>
            )}
            {statusText && <span className="toolbar-status dim small" title={statusText}>{statusText}</span>}
            <span className="sr" role="status">{status}</span>
          </div>
          <div className="row push toolbar-end">
            {!noRepos && fold === 0 && (
              <div ref={viewRef} className="row toolbar-view">
                <div className="stack">
                  {colButtons}
                  {backButton("off")}
                </div>
                {sortSelect}
              </div>
            )}
            {!noRepos && fold > 0 && <>
              {maxed && backButton("")}
              <Overflow className={`btn toolbar-more${fold >= 2 && filter !== "all" ? " on" : ""}`}
                label={fold >= 2 && filter !== "all" ? `더보기 (필터: ${chips.find(([id]) => id === filter)?.[1]})` : "더보기"}
                tip={`${fold >= 3 && !coachSeen ? "사용법·" : ""}${fold >= 2 ? "필터·" : ""}열 수·정렬: 툴바에 다 들어가지 않아 여기로 모았습니다`}
                trigger={<><Icon name="more" size={16} />더보기</>}>
                {fold >= 3 && !coachSeen && <div className="overflow-section">{coach()}</div>}
                {fold >= 2 && <div className="overflow-section"><div className="overflow-label">필터</div>{filterChips()}</div>}
                <div className="overflow-section"><div className="overflow-label">보기</div><div className="row overflow-view">{colButtons}{sortSelect}</div></div>
              </Overflow>
            </>}
            <span className="live" tabIndex={0} role="note" data-tip={liveTitle}
              aria-label={board.unwatched.length ? `실시간 · 감시하지 못한 레포 ${board.unwatched.length}개` : "실시간"}>
              <span className={`live-dot${board.unwatched.length ? " warn" : ""}`} />실시간
            </span>
            {!noRepos && <DiagramToolbar jobs={diagrams.jobs} repoName={dgRepoName} onOpen={(p) => openDiagramPage(p)} />}
            {!noRepos && (
              <button className="btn" onClick={() => void fetchAll()} disabled={fetchingAny} data-tip="모든 레포에서 git fetch로 원격 변경 확인">
                <Icon name="fetch" size={14} className={fetchingAny ? "pulse" : ""} />Fetch
              </button>
            )}
            <button className="btn" onClick={openPalette} data-tip="명령 팔레트: 레포 이동·필터·보기 전환 등 모든 명령 (⌘K)" aria-label="명령 팔레트 (⌘K)">
              <span className="kbd">⌘K</span>
            </button>
            <button className="btn" onClick={() => board.sync()} disabled={board.syncing} data-tip="폴더를 다시 스캔하고 모든 그래프를 새로 읽기 (⌘R)">
              <Icon name="refresh" size={14} className={board.syncing ? "spin" : ""} />동기화
            </button>
          </div>
        </header>

        {update.banner && (
          <div className="update-banner" role="note">
            <span><b>새 버전 v{update.banner.latest}</b>{particle(update.banner.latest, "이/가")} 나왔습니다 · 지금 쓰는 버전 v{update.banner.current}</span>
            <UpdateActions info={update.banner} onCopyInstall={copyInstall} />
            <button className="icon-btn sm" aria-label="새 버전 알림 닫기" data-tip="이 버전 알림 다시 보지 않기 (환경설정 › 정보에서 계속 볼 수 있습니다)" onClick={update.dismiss}><Icon name="close" size={12} /></button>
          </div>
        )}

        {searching && visible.length > 0 && (
          <div className={targets.length > 0 ? "search-summary" : "sr"} role="status">
            {targets.length > 0
              ? <span><b>{matchedRepos}개 레포 일치</b>{commitHits > 0 && ` · 커밋 ${commitHits}건`}</span>
              : "일치하는 레포 없음"}
            {targets.length > 0 && <button className="link-btn" onClick={() => setQuery("")} data-tip="검색어를 지우고 모든 레포 다시 보기 (Esc)">검색 지우기</button>}
          </div>
        )}
        {searching && targets.length === 0 && visible.length > 0 && (
          <div className="empty search-empty">
            <Icon name="search" size={24} />
            <p>‘{deferredQuery.trim()}’와 일치하는 커밋이나 레포가 없습니다.</p>
            <button className="btn" onClick={() => setQuery("")} data-tip="검색어를 지우고 모든 레포 다시 보기 (Esc)">검색 지우기</button>
          </div>
        )}

        {visible.length === 0 ? renderEmpty() : (
          <section ref={gridRef} className={`grid${maxed ? " has-max" : " packed"}`} aria-label="레포 그래프" data-tracks={maxed ? 1 : cols * SUB_COLS} style={{ gridTemplateColumns: `repeat(${maxed ? 1 : cols * SUB_COLS}, minmax(0, 1fr))`, gridAutoRows: maxed ? undefined : `${PACK_UNIT}px` }}>
            {gridRepos.map((r) => {
              const m = matches.get(r.path);
              const size = sizes[r.path] ?? "normal";
              const span = resolveTile(size, cols, custom[r.path], minW);
              return (
                <ErrorBoundary key={r.path} onError={() => markCrashed(r.path, true)} onReset={() => markCrashed(r.path, false)} fallback={(error, retry) => <TileCrash path={r.path} name={r.name} colSpan={span.col} error={error} retry={retry} />}>
                <RepoTile
                  repo={r}
                  label={labels[r.path]}
                  onLabel={onLabel}
                  log={board.logs[r.path]}
                  maxed={maxed === r.path}
                  showRemote={showRemote}
                  freshCount={board.freshCount(r.path)}
                  periodic={unwatched.has(r.path)}
                  search={m?.s ?? null}
                  activeMatch={activeTarget?.path === r.path ? activeTarget.sha : null}
                  hidden={searching && !matchedPaths.has(r.path)}
                  seen={seenInFilter.has(r.path)}
                  muteMerges={muteMerges}
                  muteNonAncestors={muteNonAncestors}
                  rowH={rowHeight(density, fontSize)}
                  fontScale={fontScale(fontSize)}
                  onPathFilter={board.setPathFilter}
                  onToggleMax={onToggleMax}
                  onMarkSeen={board.markSeen}
                  onRefresh={onRefresh}
                  fetching={!!board.fetching[r.path]}
                  fetchError={board.fetchErrors[r.path]}
                  fetchRetryAt={noAutoFetch.has(r.path) ? undefined : board.fetchRetryAt[r.path]}
                  onFetch={fetchOneByUser}
                  onOpenDiff={setDiff}
                  onVisible={board.markVisible}
                  onChange={onTileChange}
                  onSettled={onTileSettled}
                  size={size}
                  colSpan={span.col}
                  bodyH={span.bodyH}
                  gridCols={cols}
                  minColSpan={minW}
                  customW={span.customW}
                  customH={span.customH}
                  onDragStart={startDrag}
                  onMove={moveTile}
                  onResize={resizeTile}
                  onResizeStart={startResize}
                  onResizeFree={resizeFree}
                  onTerminal={openTerminalAt}
                  onEditor={editorApp ? openEditor : undefined}
                  editorName={editorApp ? appLabel(editorApp) : undefined}
                  autoFetchOff={noAutoFetch.has(r.path)}
                  onToggleAutoFetch={board.toggleAutoFetch}
                  onHide={onHideRepo}
                  onOpenWeb={onOpenWeb}
                />
                </ErrorBoundary>
              );
            })}
          </section>
        )}
      </main>

      {terms.tabs.length > 0 && (
        <Suspense fallback={null}>
          <TerminalPanel state={terms} height={termH} onHeight={setTermHeight}
            onSelect={(key) => setTerms((s) => ({ ...s, active: key }))}
            onClose={(key) => setTerms((s) => removeTab(s, key))}
            onNew={() => openTerminalAt(terms.lastCwd)}
            onHide={hideTerminal} />
        </Suspense>
      )}

      {diffP.value && <DiffDrawer req={diffP.value} onClose={() => setDiff(null)} closing={diffP.closing} exitProps={diffP.exitProps} />}

      {paletteP.value && <CommandPalette commands={dgPage ? diagramCommands(buildCommands(null)) : buildCommands(paletteP.value.ctx, paletteP.value.hover)} onClose={closePalette} closing={paletteP.closing} exitProps={paletteP.exitProps} />}

      {dgPageP.value && (
        <DiagramPage repos={dgRepos} labels={labels} logs={board.logs} claude={claude} diagrams={diagrams}
          selected={dgRepo} onSelect={setDgRepo} recent={dgRecent}
          onCreated={(p) => { setDgRecent([p, ...dgRecent.filter((x) => x !== p)].slice(0, DG_RECENT_MAX)); setDgHintSeen(true); }}
          drafts={dgDrafts} onDraft={(p, d) => setDgDrafts((all) => ({ ...all, [p]: d }))}
          focusComposer={dgFocus} hintSeen={dgHintSeen} onHintSeen={() => setDgHintSeen(true)}
          onTerminal={openTerminalAt} onSettings={() => { setSettingsAt("claude"); setSettings(true); }} onError={(text) => showToast({ text })}
          onClose={() => setDgPage(false)} covered={settings} paused={!!palette} closing={dgPageP.closing} exitProps={dgPageP.exitProps} />
      )}

      {settingsP.value && <SettingsPage sections={settingSections()} initialSection={settingsAt} onClose={() => setSettings(false)} closing={settingsP.closing} exitProps={settingsP.exitProps} />}

      {helpP.value && (
        <ModalDialog className="help" title="키보드 단축키" scrimLabel="도움말 닫기" onClose={() => setHelp(false)} closing={helpP.closing} exitProps={helpP.exitProps}>
          <dl className="help-list">
            {SHORTCUTS.map(([k, v]) => (
              <div key={k} className="help-row"><dt className="kbd">{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
          <p className="hint">검색: {SEARCH_HELP}</p>
        </ModalDialog>
      )}

      <TooltipLayer />

      {toastP.value && (
        <div className={`toast${toastP.closing ? " closing" : ""}`} role="status" key={toastP.value.id} inert={toastP.closing} aria-hidden={toastP.closing || undefined} {...toastP.exitProps}
          onMouseEnter={pauseToast} onMouseLeave={resumeToast} onFocus={pauseToast} onBlur={resumeToast}>
          {toastP.value.ok && <Icon name="check" size={14} className="toast-ok" />}
          <span>{toastP.value.repo && <span className="toast-repo">{toastP.value.repo} · </span>}{toastP.value.text}</span>
          {toastP.value.action && (
            <button className="btn sm primary" onClick={() => { toastP.value?.action?.run(); clearTimeout(toastTimer.current); setToast(null); }}>{toastP.value.action.label}</button>
          )}
          {toastP.value.undo && (
            <button className="link-btn" onClick={() => { toastP.value?.undo?.(); clearTimeout(toastTimer.current); setToast(null); }}>되돌리기</button>
          )}
        </div>
      )}
    </div>
  );
}
