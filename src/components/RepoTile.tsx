import {
  createContext, memo, startTransition, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useOptimistic, useReducer, useRef, useState,
  type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { gitErrorSummary } from "../lib/gitError";
import { unpushedTip } from "../lib/filter";
import { commitDiff, LOG_LIMIT, shortSha, WORKTREE, type Commit, type FileChange, type RepoInfo, type RepoLog } from "../lib/git";
import { ancestorEdges, faintRows, laneColor, layoutRepo, maxLaneIn, straightRuns, type GraphEdge } from "../lib/graph";
import { DETACHED, diffLogs, hasChange } from "../lib/logdiff";
import { childRow, clampRow, isTypingTarget, parentRow } from "../lib/nav";
import { HEAD_PILL, pillMoved, shortenRef, splitPills, textWidth, toPills, type Pill } from "../lib/pills";
import { rangeDiff } from "../lib/range";
import { createFrameQueue, createStagger } from "../lib/schedule";
import { FAST_MS } from "../lib/flip";
import { minuteClock, useClockWhile } from "../lib/clock";
import { observeIntersection, setNearView } from "../lib/intersection";
import { canObserveSize, observeSize } from "../lib/resize";
import { anchorSlack, anchoredScrollTop, centerScrollTop, clampMenu, glideFrom, graphRows, revealScrollTop, rowAnchoredScrollTop, rowRuns, rowTop, rowWindow, trimSlack, type RowLayout } from "../lib/scroll";
import { EMOJI_PRESETS, nextEmoji, type RepoLabel } from "../lib/alias";
import { josa, particle } from "../lib/josa";
import { ALL_COLUMNS, AUTHOR_COL, bodyPx, DATE_COL, fitBody, fitSpan, GRAPH_MAX_LANES, graphColumn, graphWidth, GRID_GAP, HEIGHT_STEP, MAX_BODY, MIN_BODY, MIN_SPAN, nextSize, packSpan, pillRoom, SHORT_PILL, ROW_PX, rowColumns, sameColumns, SHA_COL, SUB_COLS, sizeLabel, TILE_CHROME, toolsShown, type CustomPatch, type RowColumns, type TileSize } from "../lib/layout";
import type { ResizeAxis } from "../hooks/useTileResize";
import { packedSpan } from "../hooks/usePackedGrid";
import { highlightRanges, type TileHits } from "../lib/search";
import { formatClock, formatCommitAgo, formatFull } from "../lib/time";
import type { LogState } from "../hooks/useBoard";
import { Overflow } from "./Overflow";
import { DiagramsOn, DiagramTileButton, DiagramTileJobs } from "./Diagrams";
import { Icon, RefIcon } from "./Icon";
import { EASE_STD, FLIP_MS, SETTLE_MS as FLIP_SETTLE_MS } from "../lib/flip";
import { branchCompareLink, commitLink, compareLabel, openRepoLabel, webBranch } from "../lib/weblinks";

const BASE_ROW = ROW_PX;
const DETAIL_H = 220;
// .detail's bottom margin, inside the detail's slot.
const DETAIL_GAP = 8;
const VISIBLE_ROWS = 12;
const MENU_W = 220;
const ROW_FLASH_MS = 3_000;
const REF_FLASH_MS = 3_000;
const SKELETON_DELAY_MS = 300;
const SETTLE_MS = 2_000;
const CHIP_FADE_MS = 150;
// .detail-wrap.closing runs --dur-fast.
const DETAIL_CLOSE_MS = FAST_MS;
const COPIED_MS = 800;
const HEAD_NOTE_MS = 4_000;
// WebKit has no scrollend event; a smooth scroll of one tile body is over well within this.
const SCROLL_SETTLE_MS = 500;
// The board's smooth scroll can cross many tiles and take over a second: it is over once no scroll event came for a while.
const BOARD_QUIET_MS = 150;
const BOARD_SETTLE_MAX_MS = 2_500;
const VIRTUAL_COLOR = "#8B93A1";
// How far outside the board's scroll area a tile starts building its rows.
const NEAR_MARGIN = "800px 0px";
// How long the open detail waits on a row reached by keyboard before reading its diff.
const KEY_DIFF_MS = 130;
// Rows built above and below the body's viewport; a near tile builds about 35 rows instead of all ~200.
const OVERSCAN = 10;
// How long scrolling has to rest before the graph column narrows to the lanes now in view.
const GRAPH_SHRINK_MS = 300;

// Dispatched on a tile element to build its rows at once, before the board scrolls to or focuses one of them.
// A CustomEvent whose detail is a sha also builds that row when it is outside the tile body's viewport.
export const REVEAL_EVENT = "rgb-reveal";
// Dispatched on a tile element to scroll its body to the checked-out commit, as its h key does.
// A detail of { board: true } says the board is still scrolling to the tile, so the highlight waits for that too.
export const HEAD_EVENT = "rgb-head";

// Shared by every tile: a fetch-all that updates many repos animates at most three of them.
const rowSlots = createStagger(3, 80, 1_000);
// Tiles coming near together (the board opening with its logs already read, a jump down the board) build their rows
// one tile per frame: all at once made one long task of every tile's rows, layout and paint.
const nearTurns = createFrameQueue();
// .tile-body's padding-bottom in styles.css.
const BODY_PAD = 8;
// How much narrower than its tile a tile's body and header line are, learned from the tiles laid out on screen: every
// tile has the same frame. content-visibility skips laying out a far tile's contents, so the observer reports only its
// outer box; this turns that width into its columns and the header tools it keeps.
const learned = { body: NaN, line: NaN };

const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface DiffRequest {
  repoName: string;
  range: string;
  files: FileChange[];
  path: string;
  // The commitDiff arguments behind `files`, so the viewer can read each file's full text for coloring.
  source?: { repo: string; sha: string; compareTo: string | null };
}

export type TileSearch = TileHits;

interface Props {
  repo: RepoInfo;
  label?: RepoLabel;
  onLabel?: (path: string, label: RepoLabel | null) => void;
  log?: LogState;
  maxed: boolean;
  showRemote: boolean;
  freshCount: number;
  periodic?: boolean;
  fetching: boolean;
  fetchError?: string;
  // When the auto fetch tries again after fetchError; absent when auto fetch is off.
  fetchRetryAt?: number;
  search?: TileSearch | null;
  // The search match Enter stepped to; marked without taking focus from the search box.
  activeMatch?: string | null;
  hidden?: boolean;
  seen?: boolean;
  // Opt-in row muting (Settings); both off by default so every commit reads at full contrast.
  muteMerges?: boolean;
  muteNonAncestors?: boolean;
  // Row height in px: 26 comfortable, 20 compact, times fontScale.
  rowH?: number;
  // The 글자 크기 setting over its 14px default; the comfortable row height and the body grow with it.
  fontScale?: number;
  onPathFilter?: (path: string, filter: string | null) => void;
  onToggleMax: (path: string) => void;
  onMarkSeen: (path: string) => void;
  onRefresh: (path: string) => void;
  onFetch: (path: string) => void;
  onOpenDiff: (req: DiffRequest) => void;
  onVisible?: (path: string, visible: boolean) => void;
  onChange?: (path: string, offscreen: boolean) => void;
  onSettled?: (path: string) => void;
  size?: TileSize;
  // In grid tracks, SUB_COLS per column.
  colSpan?: number;
  // The body's height in px with the detail closed; it is the same in both densities, the compact one fits more rows.
  bodyH?: number;
  gridCols?: number;
  // The narrowest width in grid tracks the board allows right now (MIN_TILE_PX on the current grid).
  minColSpan?: number;
  customW?: boolean;
  customH?: boolean;
  onDragStart?: (path: string, e: ReactPointerEvent) => void;
  onMove?: (path: string, dir: 1 | -1) => void;
  onResize?: (path: string, size: TileSize) => void;
  onResizeStart?: (path: string, axis: ResizeAxis, e: ReactPointerEvent, at: { cols: number; span: number; bodyH: number }) => void;
  onResizeFree?: (path: string, patch: CustomPatch) => void;
  onTerminal?: (path: string) => void;
  /** Opens the repo in the editor chosen in settings; `editorName` is that editor's display name. */
  onEditor?: (path: string) => void;
  editorName?: string;
  // Left out of the timed and on-focus fetches; the fetch button still works.
  autoFetchOff?: boolean;
  onToggleAutoFetch?: (path: string) => void;
  onHide?: (path: string) => void;
  /** Opens a page of the repo's remote in the browser; `webUrl` is the repo's own page the url was made from. */
  onOpenWeb?: (url: string, webUrl: string) => void;
}


interface Selection {
  a: string | null;
  b: string | null;
  // Set with x/Space: the cursor moves on to pick B instead of dragging the open detail along.
  pinned?: boolean;
  // Shift-click: everything from the older end through the newer end, not just the two snapshots.
  range?: boolean;
}

// The count comes from git status over the whole repo; under a path filter it says so instead of claiming the changes touch that path.
const wtLabel = (n: number, filtered: boolean) => `작업 중 변경 ${n}개${filtered ? " (레포 전체)" : ""}`;

function identityBadge({ kind, linkedTo }: RepoInfo): { label: string; tip: string } | null {
  if (kind === "repo" || !linkedTo) return null;
  const host = linkedTo.split(/[\\/]/).filter(Boolean).pop() ?? linkedTo;
  return kind === "submodule"
    ? { label: `서브모듈 · ${host}`, tip: `${host} 저장소에 포함된 서브모듈 사본입니다 (${linkedTo}). 원본 저장소의 로컬 브랜치·작업 내용은 여기 보이지 않습니다.` }
    : { label: `worktree · ${host}`, tip: `${host}의 linked worktree입니다 (${linkedTo}). 브랜치는 원본 저장소와 공유합니다.` };
}

const selKey = (a: string, b: string | null, range?: boolean) => `${a}|${b ?? ""}${range ? "|range" : ""}`;

// Only a first load shimmers; a tile far from view holds a still placeholder, so an idle board runs no animations.
function Skeleton({ cols, shimmer }: { cols: string; shimmer: boolean }) {
  return (
    <div className={shimmer ? "skeleton shimmer" : "skeleton"} aria-hidden="true">
      {Array.from({ length: VISIBLE_ROWS }, (_, i) => (
        <div key={i} className="grow-row sk-row" style={{ gridTemplateColumns: cols }}>
          <span className="sk-dot" />
          <span className="sk-bar" style={{ width: i % 2 ? "20%" : "60%" }} />
          <span className="sk-bar" style={{ gridColumn: "-2", width: "70%" }} />
        </div>
      ))}
    </div>
  );
}

// A bot account's '[bot]' suffix takes room the name needs; the row's tooltip keeps the full name.
export const authorLabel = (name: string) => name.replace(/\s*\[bot\]$/, "");

// The header's 다이어그램 button: labeled from this line width (at 14px), icon and count only below it.
const DIAGRAM_WIDE_AT = 520;
const DIAGRAM_W = 112;
const DIAGRAM_NARROW_W = 52;

const NO_TERMS: string[] = [];
const NO_FLASH = new Set<string>();

interface RowContentProps {
  c: Commit;
  isWt: boolean;
  showRemote: boolean;
  detached: boolean;
  fit: RowColumns;
  cutRef: CutRef;
  rowRoom: RowRoom;
  color: string;
  flashRefs: Set<string>;
  terms: string[];
  shaHit: boolean;
  nowMs: number;
  onPill: (sha: string, p: Pill, e: MouseEvent) => void;
  onMore: (sha: string, pills: Pill[], color: string, el: Element) => void;
  onLess: (sha: string) => void;
}

// The name as it fits a cap of `room` px, and whether the remote's name still fits whole beside it.
type CutRef = (p: Pill, room: number) => { text: string; twin: boolean };
const keepRef: CutRef = (p) => ({ text: p.label, twin: true });
// The cap for each of a row's n ref names, given what else the row holds.
type RowRoom = (n: number, more: boolean, subject: string) => number;
let sansFamily = "";
// The family ref names are set in, read once: canvas measuring takes no CSS variables.
const pillFamily = () => (sansFamily ||= getComputedStyle(document.body).fontFamily || "sans-serif");

const sameRefs = (a: Commit["refs"], b: Commit["refs"]) =>
  a === b || (a.length === b.length && a.every((r, i) => r.name === b[i].name && r.kind === b[i].kind && r.isHead === b[i].isHead));
const sameCommit = (a: Commit, b: Commit) =>
  a === b || (a.sha === b.sha && a.subject === b.subject && a.author === b.author && a.time === b.time && sameRefs(a.refs, b.refs));

// The lane-coloured icon cell, the name, and the remote's name when local and remote sit on one commit.
function PillBody({ p, showRemote, cutRef = keepRef, room = Infinity }: { p: Pill; showRemote: boolean; cutRef?: CutRef; room?: number }) {
  const cut = cutRef(p, room);
  return (
    <>
      <span className="pill-icon" aria-hidden="true"><RefIcon name={p.kind === "tag" ? "tag" : "branch"} /></span>
      <span className="pill-text" style={Number.isFinite(room) ? { maxWidth: room } : undefined}>
        <span className="pill-label">{cut.text}</span>
        {p.remote && showRemote && cut.twin && (
          <span className="pill-twin" aria-label={`${josa(p.remote, "와/과")} 같은 커밋`}>{p.remote.slice(0, p.remote.indexOf("/"))}</span>
        )}
      </span>
    </>
  );
}

// What a row shows, apart from where it sits in the list: a new log brings new commit objects and shifts every index,
// and only the rows whose own content changed should be built again.
const RowContent = memo(function RowContent({ c, isWt, showRemote, detached, fit, cutRef, rowRoom, color, flashRefs, terms, shaHit, nowMs, onPill, onMore, onLess }: RowContentProps) {
  const { shown, hidden } = splitPills(toPills(c.refs, showRemote, detached), fit.pills);
  const room = shown.length ? rowRoom(shown.length, hidden.length > 0, c.subject) : Infinity;
  return (
    <>
      <span />
      <span className="desc">
        {shown.map((p) => (
          <span key={p.key} title={p.key === HEAD_PILL ? "분리된 HEAD: 지금 체크아웃된 커밋" : p.remote && showRemote ? `${p.label} · ${josa(p.remote, "와/과")} 같은 커밋` : p.label}
            className={`pill pill-${p.kind}${p.isHead ? " head" : ""}${p.label.length <= SHORT_PILL ? " short" : ""}${shown.length > 1 ? " pair" : ""}${pillMoved(p, flashRefs) ? " pill-flash" : ""}`} style={{ ["--c" as string]: color }}
            onClick={p.key === HEAD_PILL ? undefined : (e) => onPill(c.sha, p, e)} onContextMenu={p.key === HEAD_PILL ? undefined : (e) => onPill(c.sha, p, e)}>
            <PillBody p={p} showRemote={showRemote} cutRef={cutRef} room={room} />
          </span>
        ))}
        {hidden.length > 0 && (
          <span className={`pill pill-more${hidden.some((p) => pillMoved(p, flashRefs)) ? " pill-flash" : ""}`}
            aria-label={`외 ${hidden.length}개: ${hidden.map((p) => p.label).join(", ")}`}
            onMouseEnter={(e) => onMore(c.sha, hidden, color, e.currentTarget)}
            onMouseLeave={() => onLess(c.sha)}>
            +{hidden.length}
          </span>
        )}
        <span className={`subject trunc${isWt ? " wt" : ""}`}><Highlight text={c.subject} terms={terms} /></span>
      </span>
      {fit.date && <span className="meta dim">{isWt ? "" : formatCommitAgo(c.time, nowMs)}</span>}
      {fit.author && <span className="meta muted" title={c.author || undefined}>{authorLabel(c.author)}</span>}
      {fit.sha && (
        <span className="meta mono dim">
          {isWt ? "" : shaHit ? <mark className="hit">{shortSha(c.sha)}</mark> : shortSha(c.sha)}
        </span>
      )}
    </>
  );
}, (a, b) => {
  for (const k of Object.keys(a) as (keyof RowContentProps)[]) {
    if (k === "c" ? !sameCommit(a.c, b.c) : k === "terms" ? a.terms.join("\0") !== b.terms.join("\0") : !Object.is(a[k], b[k])) return false;
  }
  return true;
});

// How far the first commit kept from the old list moved; the working-tree row on top is not a commit and does not
// move when one lands under it, but its coming and going moves every commit.
function slideDistance(prev: RowLayout, next: RowLayout): number {
  for (let k = 0; k < prev.shas.length; k++) {
    if (prev.shas[k] === WORKTREE) continue;
    const j = next.shas.indexOf(prev.shas[k]);
    if (j >= 0) return rowTop(next, j) - rowTop(prev, k);
  }
  return 0;
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const ranges = terms.length ? highlightRanges(text, terms) : [];
  if (!ranges.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark key={i} className="hit">{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

export interface RowView {
  top: number;
  set: ((top: number) => void) | null;
}

// Every live update re-syncs the window from a layout effect, where a set state is a sync re-render even for the same
// value; under a burst of updates those stack up into React's nested update limit.
export function moveView(view: RowView, top: number) {
  if (view.top === top) return;
  view.top = top;
  view.set?.(top);
}

// The tile's search hits reach its rows through context, so a keystroke re-renders the rows of the tiles on screen
// and nothing of the tiles away from it, whose rows are not built.
const SearchHits = createContext<TileSearch | null>(null);

// Owns the scroll offset the row window is cut at, so crossing a row while scrolling re-renders the rows and their
// graph but not the tile's header, tools and bars around them.
function RowWindow({ view, render }: { view: RowView; render: (viewTop: number, search: TileSearch | null) => ReactNode }) {
  const [viewTop, setViewTop] = useState(view.top);
  const search = useContext(SearchHits);
  useLayoutEffect(() => {
    view.set = setViewTop;
    return () => {
      view.set = null;
    };
  }, [view]);
  return render(viewTop, search);
}

function RepoTileImpl({
  repo, label, onLabel, log, maxed, showRemote, freshCount, periodic, fetching, fetchError, fetchRetryAt, activeMatch, hidden: searchHidden = false, seen, muteMerges = false, muteNonAncestors = false, rowH = BASE_ROW, fontScale = 1,
  onPathFilter, onToggleMax, onMarkSeen, onRefresh, onFetch, onOpenDiff, onVisible, onChange, onSettled,
  size = "normal", colSpan = SUB_COLS, bodyH: givenBodyH = bodyPx(VISIBLE_ROWS), gridCols = 1, minColSpan = MIN_SPAN, customW, customH, onDragStart, onMove, onResize,
  onResizeStart, onResizeFree, onTerminal, onEditor, editorName, autoFetchOff = false, onToggleAutoFetch, onHide, onOpenWeb,
}: Omit<Props, "search">) {
  const [sel, setSel] = useState<Selection>({ a: null, b: null });
  // The next selection change came from the arrow keys, so its file list waits KEY_DIFF_MS.
  const keyedSel = useRef(false);
  const [files, setFiles] = useState<{ key: string; data?: FileChange[]; error?: string } | null>(null);
  // `pill`: opened on a ref pill, so the menu starts with that ref's own items.
  const [menu, setMenu] = useState<{ sha: string; x: number; y: number; pill?: Pill } | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  // Which copy item in the open menu just copied.
  const [copied, setCopied] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const [rewritten, setRewritten] = useState(false);
  const [branchFrom, setBranchFrom] = useState<string | null>(null);
  const [chipFlash, setChipFlash] = useState(0);
  const [chipOut, setChipOut] = useState<{ key: number; label: string } | null>(null);
  // enter: the row just arrived and slides in; otherwise it was already there and only gets highlighted.
  const [flashRows, setFlashRows] = useState<Record<string, { delay: number; enter: boolean }>>({});
  const [flashRefs, setFlashRefs] = useState<Set<string>>(() => new Set());
  const [pendingNew, setPendingNew] = useState<string[]>([]);
  const [offscreenMark, setOffscreenMark] = useState(false);
  const [skeleton, setSkeleton] = useState(false);
  const [focusSha, setFocusSha] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [morePop, setMorePop] = useState<{ sha: string; pills: Pill[]; color: string; left: number; top: number } | null>(null);
  const [shownFresh, setShownFresh] = useOptimistic(freshCount);
  const [filterDraft, setFilterDraft] = useState<string | null>(null);
  // The body's scrollTop, rounded down to a row so scrolling within a row does not re-render; RowWindow holds it as state.
  const view = useRef<RowView>({ top: 0, set: null }).current;
  // The body's height; 0 until measured.
  const [viewH, setViewH] = useState(0);
  const [revealSha, setRevealSha] = useState<string | null>(null);
  const [headNote, setHeadNote] = useState<{ text: string; id: number } | null>(null);
  const headNoteId = useRef(0);
  const ROW = rowH;
  const rowPx = useRef(ROW);
  rowPx.current = ROW;
  const baseRow = Math.round(BASE_ROW * fontScale);
  // The detail is as tall as the taller of its two sides (measured below), up to DETAIL_H; null until first measured.
  const [detailFit, setDetailFit] = useState<number | null>(null);
  const detailCap = Math.round(DETAIL_H * fontScale);
  const px = (n: number) => `${Math.round(n * fontScale)}px`;
  // A preset height is in rows, so it grows with 글자 크기; a dragged height stays the px the user chose.
  const presetH = customH ? givenBodyH : Math.round(((givenBodyH - 8) / BASE_ROW) * baseRow) + 8;
  const pathFilter = log?.filter;
  // Fitted to the commits plus one row always kept for the working-tree row: a commit clears that row and adds the
  // commit in two separate updates, and fitting to the rows shown would shrink the tile and grow it straight back.
  // Still loading, it keeps the preset the skeleton fills.
  const bodyH = customH ? givenBodyH
    : log?.data ? fitBody(presetH, log.data.commits.length + 1, ROW)
    : log?.error ? fitBody(presetH, 0, ROW) : presetH;
  const noteId = useId();
  const rowId = (sha: string) => `${noteId}-row-${sha}`;

  const articleRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Sizes the open commit detail to its content; set further down, where the detail's inputs are known.
  const measureDetail = useRef<() => void>(() => {});
  const menuRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const rowsRef = useRef<HTMLDivElement>(null);
  const graphCache = useRef(new Map<number, { deps: unknown[]; svg: ReactNode }>());
  const slideRef = useRef<Animation[]>([]);
  const visibleRef = useRef(true);
  const offscreenRef = useRef(false);
  const prevDataRef = useRef<RepoLog | undefined>(undefined);
  const layoutRef = useRef<RowLayout | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const prevFilterRef = useRef(pathFilter);
  const quietDrop = useRef(false);
  const slackRef = useRef(0);
  const filterInput = useRef<HTMLInputElement>(null);
  const [labelDraft, setLabelDraft] = useState<{ alias: string; emoji: string } | null>(null);
  const labelBtn = useRef<HTMLButtonElement>(null);
  const menuNow = useRef(menu);
  menuNow.current = menu;
  // A tile far below the fold renders no rows until it nears the viewport; 62 tiles x 200 rows is ~160k DOM nodes.
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  // Where the observer last saw the tile; a turn to build rows that comes after it left again is skipped.
  const wantNear = useRef(false);
  // Offscreen tiles skip the minute tick; their relative times catch up when they scroll back in.
  const [nowMs, refreshClock] = useClockWhile(minuteClock, visibleRef);
  // Maxed, or holding the search match the board steps to: it will scroll to its rows.
  if (!near && (maxed || activeMatch)) setNear(true);
  // A revealed row only needs holding until the board's search cursor names it; activeMatch pins it from then on.
  if (revealSha && activeMatch === revealSha) setRevealSha(null);
  // Rows the user is working in stay built when the tile leaves the near margin.
  const holdRows = useRef(false);
  holdRows.current = !!(maxed || activeMatch || sel.a || menu || closing);
  const keptScroll = useRef(0);
  // A jump to HEAD that moves the open detail along scrolls for itself.
  const skipReveal = useRef(false);
  // display:none drops the body's scroll offset, so a tile the search hides keeps it here until it is shown again.
  // Taken from the last scroll event rather than read here, where reading scrollTop would force a layout mid-render.
  const hiddenScroll = useRef<number | null>(null);
  const scrolledTo = useRef(0);
  const searchHiddenRef = useRef(searchHidden);
  if (searchHidden && hiddenScroll.current === null) hiddenScroll.current = scrolledTo.current;
  searchHiddenRef.current = searchHidden;
  const [fitCols, setFitCols] = useState<RowColumns>(ALL_COLUMNS);
  // Side by side, the panel fits its content; stacked (a narrow tile) it keeps the full height for both parts.
  const detailH = detailFit !== null && (fitCols.date || fitCols.author) ? Math.min(detailCap, detailFit) : detailCap;
  const fitInput = useRef({ graphW: 0, pillGraphW: 0, fontScale });
  const [shownTools, setShownTools] = useState(Infinity);
  const dgOn = useContext(DiagramsOn);
  const dgOnRef = useRef(dgOn);
  dgOnRef.current = dgOn;
  const [dgWide, setDgWide] = useState(true);
  const lineRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  // Widths the column and header decisions are made from, and the body's height for the row window, as the shared
  // ResizeObserver last reported them (0 until then): a commit reads none of them from the DOM.
  // bodyAt / lineAt: the tile width each was measured at.
  const box = useRef({ tileW: 0, bodyW: 0, bodyAt: 0, viewH: 0, lineW: 0, lineAt: 0 });
  const hasGrip = !maxed && !!onDragStart;
  const gripRef = useRef(hasGrip);
  gripRef.current = hasGrip;

  const later = useCallback((fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  }, []);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => clearTimeout(t));
  }, []);

  const data = log?.data;
  const items: Commit[] = useMemo(() => {
    if (!data) return [];
    // Under a path filter HEAD may be filtered out; the uncommitted row would then hang from nothing.
    const headShown = !pathFilter || data.commits.some((c) => c.sha === data.head);
    if (data.uncommitted > 0 && data.head && headShown) {
      const wt: Commit & { virtual: boolean } = { virtual: true, sha: WORKTREE, parents: [data.head], author: "", email: "", time: 0, subject: wtLabel(data.uncommitted, !!pathFilter), refs: [] };
      return [wt, ...data.commits];
    }
    return data.commits;
  }, [data, pathFilter]);
  // Branch colors outlive one layout, so a branch that appears later never repaints one already on screen.
  const colorMemo = useRef(new Map<string, number>());
  const graph = useMemo(() => {
    const g = layoutRepo(items, colorMemo.current);
    colorMemo.current = new Map([...colorMemo.current, ...g.colors]);
    return g;
  }, [items]);
  const bySha = useMemo(() => new Map(items.map((c) => [c.sha, c])), [items]);
  const indexOf = useMemo(() => new Map(items.map((c, i) => [c.sha, i])), [items]);

  const openRow = sel.a ? indexOf.get(sel.a) ?? -1 : -1;
  const detailOpen = openRow >= 0;
  const detailSha = detailOpen ? sel.a : closing && indexOf.has(closing) ? closing : null;
  const detailIdx = detailSha ? indexOf.get(detailSha)! : -1;
  const freshFrom = items[0]?.sha === WORKTREE ? 1 : 0;
  const isFresh = (sha: string) => sha !== WORKTREE && (indexOf.get(sha) ?? Infinity) - freshFrom < freshCount;

  const range = useMemo(() => (sel.range && sel.a && sel.b ? rangeDiff(items, sel.a, sel.b) : null), [sel.range, sel.a, sel.b, items]);
  // "Compare with working tree" works even when the tree is clean and there is no uncommitted row.
  const wtStub = useMemo<Commit | undefined>(
    () => (data?.head ? { sha: WORKTREE, parents: [data.head], author: "", email: "", time: 0, subject: "작업 디렉터리", refs: [] } : undefined),
    [data?.head],
  );
  const commitOf = (sha: string) => bySha.get(sha) ?? (sha === WORKTREE ? wtStub : undefined);
  const hot = useMemo(() => (sel.a && !sel.b && indexOf.has(sel.a) ? ancestorEdges(items, graph.edges, sel.a) : null), [sel.a, sel.b, items, graph, indexOf]);
  const faint = useMemo(
    () => faintRows(items, data?.head ?? null, { merges: muteMerges, nonAncestors: muteNonAncestors }),
    [items, data?.head, muteMerges, muteNonAncestors],
  );
  // One rule for the row text and its dot: whatever the user picked or searched for stays at full strength.
  const isFaint = (sha: string, search: TileSearch | null) =>
    faint.has(sha) && sha !== sel.a && sha !== sel.b && !range?.shas.has(sha) && !search?.shas.has(sha);

  const selExists = !!sel.a && bySha.has(sel.a);
  const reloadToken = sel.a === WORKTREE || sel.b === WORKTREE ? data : null;
  const diffBase = range ? range.base : sel.a;
  const diffTarget = range ? range.to : sel.b;
  const activeSha = (focusSha && indexOf.has(focusSha) ? focusSha : null) ?? (selExists ? sel.a : null) ?? items[0]?.sha ?? null;

  useEffect(() => {
    const keyed = keyedSel.current;
    keyedSel.current = false;
    // Keep the last file list while the detail plays its close animation.
    if (!selExists || !sel.a || !diffBase) return;
    const key = selKey(sel.a, sel.b, !!range);
    let alive = true;
    // Same comparison re-read (a working-tree compare after git add): keep the list on screen instead of flashing the skeleton.
    setFiles((prev) => (prev?.key === key ? prev : { key }));
    const load = () =>
      commitDiff(repo.path, diffBase, diffTarget ?? undefined)
        .then((d) => alive && setFiles({ key, data: d }))
        .catch((e) => alive && setFiles({ key, error: String(e) }));
    // Holding ↓ walks the detail through a commit per keystroke: only the one it stops on is read.
    const timer = keyed ? setTimeout(load, KEY_DIFF_MS) : undefined;
    if (!keyed) load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [sel.a, sel.b, diffBase, diffTarget, repo.path, selExists, reloadToken]);

  // A rebase or amend can take the selected commit away; drop what no longer exists instead of pointing at nothing.
  useEffect(() => {
    if (!data) return;
    // A path filter just changed: the rows left on purpose, so no "disappeared" banner.
    const quiet = quietDrop.current;
    quietDrop.current = false;
    const gone = (s: string | null) => !!s && !bySha.has(s) && !(s === sel.b && s === WORKTREE && data.head);
    if (menu && gone(menu.sha)) setMenu(null);
    if (!gone(sel.a) && !gone(sel.b)) return;
    const real = [sel.a, sel.b].some((s) => gone(s) && s !== WORKTREE);
    setSel(gone(sel.a) ? { a: null, b: null } : { a: sel.a, b: null });
    if (real && !quiet) setLost(true);
  }, [data, bySha, sel.a, sel.b, menu]);

  // A live update can move or unmount the row under the pointer without a mouseleave; the +N popover would then hang in place.
  useEffect(() => setMorePop(null), [data, showRemote]);

  const flash = useCallback(
    (shas: string[], delay: number, enter = true) => {
      if (!shas.length) return;
      const entries: Record<string, { delay: number; enter: boolean }> = Object.fromEntries(shas.map((s) => [s, { delay, enter }]));
      setFlashRows((prev) => ({ ...prev, ...entries }));
      if (reducedMotion()) return;
      // A row flashed again in the meantime keeps its newer highlight.
      later(() => setFlashRows((prev) => {
        const next = { ...prev };
        shas.forEach((s) => { if (next[s] === entries[s]) delete next[s]; });
        return next;
      }), ROW_FLASH_MS + delay);
    },
    [later],
  );

  // Where the body is scrolled to, as the last scroll event or scroll set from code left it: reading scrollTop in a
  // commit would force a layout. Without ResizeObserver (jsdom) the body is read as before.
  const scrollNow = () => (canObserveSize() ? scrolledTo.current : bodyRef.current?.scrollTop ?? 0);
  const scrollBody = (body: HTMLElement, top: number) => {
    body.scrollTop = top;
    scrolledTo.current = top;
  };
  // Set on the element directly: it must land before paint, in the same layout pass that sets scrollTop.
  const setSlack = useCallback((px: number) => {
    slackRef.current = px;
    const body = bodyRef.current;
    if (body) body.style.paddingBottom = px ? `${BODY_PAD + px}px` : "";
  }, []);
  // scrollHeight cannot be used: it never drops below clientHeight, hiding the empty space under a short list.
  const contentH = (body: HTMLElement) => {
    const rows = body.querySelector<HTMLElement>(".rows");
    return rows ? rows.offsetTop + rows.offsetHeight + BODY_PAD : body.scrollHeight - slackRef.current;
  };

  // Rows pushed down by commits landing on top slide there from where they were, as one layer with their graph.
  // Capped to the overscan: rows further down are not built, and would show as a blank band while it plays.
  // A working-tree row that stays on top is held in place against the layer, its dot and connector with it.
  // One that goes away leaves its slot open a moment first: a commit clears it and fills it again in two separate
  // updates, and closing the slot in between would bounce every row up and back down.
  const slideRows = (dy: number, holdWt: boolean, waitForFill: boolean) => {
    const rows = rowsRef.current;
    const body = bodyRef.current;
    const runs = slideRef.current;
    slideRef.current = [];
    let from = 0;
    let held = 0;
    if (rows && body && runs.some((a) => a.playState === "running")) {
      const rowsTop = rows.getBoundingClientRect().top;
      from = rowsTop - body.getBoundingClientRect().top - body.clientTop - rows.offsetTop + body.scrollTop;
      const wt = rowRefs.current.get(WORKTREE);
      if (wt) held = wt.getBoundingClientRect().top - rowsTop - wt.offsetTop;
    }
    for (const a of runs) a.cancel();
    if (!rows || typeof rows.animate !== "function" || reducedMotion()) return;
    const start = Math.max(-OVERSCAN * ROW, Math.min(OVERSCAN * ROW, from - dy));
    if (Math.abs(start) < 1) return;
    const timing: KeyframeAnimationOptions = waitForFill && start > 0
      ? { duration: FLIP_MS, easing: EASE_STD, delay: FLIP_SETTLE_MS, fill: "backwards" }
      : { duration: FLIP_MS, easing: EASE_STD };
    const slide = (el: Element, y: number) => slideRef.current.push(el.animate([{ transform: `translateY(${y}px)` }, { transform: "none" }], timing));
    slide(rows, start);
    if (!holdWt) return;
    // Same timing, so layer + held cancel to wherever the row already was on screen, every frame.
    const back = from + held - start;
    if (Math.abs(back) < 1) return;
    for (const el of rows.querySelectorAll("[data-wt]")) slide(el, back);
  };

  // Closing the detail ends the anchoring the slack was for; a pill for rows already on screen would only cover them.
  useLayoutEffect(() => {
    if (sel.a) return;
    if (slackRef.current) setSlack(0);
    // pendingNew is read as it is when the detail closes.
    if (pendingNew.length && scrollNow() < ROW) setPendingNew([]);
  }, [sel.a, ROW, setSlack]);

  // A density or 글자 크기 switch changes the row height; the next live update must anchor against the height on screen.
  useLayoutEffect(() => {
    if (layoutRef.current) layoutRef.current = { ...layoutRef.current, openSha: sel.a, row: ROW, detail: detailH };
  }, [sel.a, ROW, detailH]);

  // Runs before paint: keep the row under the user's eyes still, then decide how to announce what changed.
  useLayoutEffect(() => {
    const next: RowLayout = { shas: items.map((c) => c.sha), openSha: sel.a, row: ROW, detail: detailH };
    const prev = layoutRef.current;
    layoutRef.current = next;
    const prevData = prevDataRef.current;
    prevDataRef.current = data;
    const body = bodyRef.current;
    const filterChanged = prevFilterRef.current !== pathFilter;
    prevFilterRef.current = pathFilter;
    if (!prev || !body || !prevData || !data || prevData === data) return;
    // A different path filter is a different list, not news: start from the top and announce nothing.
    if (filterChanged) {
      quietDrop.current = true;
      setSlack(0);
      scrollBody(body, 0);
      setPendingNew([]);
      return;
    }

    // Less than a row down still reads as the top: the new row slides in there instead of hiding behind a pill.
    // The common case (at the top, nothing open) reads no layout; only an anchoring correction measures the body,
    // all of it at once before the writes, and reads back where the webview actually put it.
    const atTop = scrollNow() < ROW;
    const calm = atTop && !sel.a && !menu;
    let top: number;
    if (!calm) {
      const was = body.scrollTop;
      const viewH = body.clientHeight;
      const content = contentH(body);
      const want = (sel.a ? rowAnchoredScrollTop(prev, next, was, viewH, sel.a) : null) ?? anchoredScrollTop(prev, next, was);
      setSlack(anchorSlack(want, content, viewH, slackRef.current));
      body.scrollTop = want;
      top = scrolledTo.current = body.scrollTop;
    } else {
      if (visibleRef.current) {
        const wtWas = prev.shas[0] === WORKTREE;
        const wtIs = next.shas[0] === WORKTREE;
        slideRows(slideDistance(prev, next), wtWas && wtIs, wtWas && !wtIs);
      }
      top = scrollNow();
    }
    // Only rows that landed above the viewport get the "↑ 새 커밋" pill; the rest are on screen (or below) and just flash.
    const above = (sha: string) => {
      const j = next.shas.indexOf(sha);
      return j >= 0 && rowTop(next, j) < top;
    };

    const ch = diffLogs(prevData, data);
    if (!hasChange(ch)) return;
    const visible = visibleRef.current;
    onChange?.(repo.path, !visible);
    if (!visible) {
      offscreenRef.current = true;
      setOffscreenMark(true);
    }
    if (ch.added.length) {
      const hidden = calm || top < ROW ? [] : ch.added.filter(above);
      const shown = ch.added.filter((s) => !hidden.includes(s));
      if (hidden.length) setPendingNew((p) => [...p, ...hidden.filter((s) => !p.includes(s))]);
      if (shown.length && visible) {
        const delay = rowSlots();
        if (delay !== null) flash(shown, delay);
      }
    }
    if (ch.branchFrom) {
      const cur = data.branch;
      setBranchFrom((f) => (f === null ? ch.branchFrom : f === cur ? null : f));
      setChipFlash((k) => k + 1);
      // Crossfade: the old label stays on top of the new one while it fades out.
      const oldLabel = prevData.branch ?? (prevData.head ? DETACHED : null);
      if (oldLabel && !reducedMotion()) {
        const out = { key: Date.now(), label: oldLabel };
        setChipOut(out);
        later(() => setChipOut((c) => (c === out ? null : c)), CHIP_FADE_MS);
      }
    }
    if (ch.rewritten) setRewritten(true);
    if (ch.movedRefs.length && visible) {
      const moved = new Set(ch.movedRefs);
      setFlashRefs(moved);
      later(() => setFlashRefs((c) => (c === moved ? new Set() : c)), REF_FLASH_MS);
    }
    // Only a new log drives this effect; selection and menu are read as they are at that moment.
  }, [data]);

  useEffect(() => {
    const el = articleRef.current;
    if (!el) return;
    const reveal = (e: Event) => flushSync(() => {
      setNear(true);
      const sha = (e as CustomEvent).detail;
      if (typeof sha === "string") setRevealSha(sha);
    });
    el.addEventListener(REVEAL_EVENT, reveal);
    const head = (e: Event) => jumpRef.current((e as CustomEvent<{ board?: boolean } | null>).detail?.board === true);
    el.addEventListener(HEAD_EVENT, head);
    // Rooted at the board's scroller: a margin on the viewport would still be clipped by it.
    const stop = observeIntersection(
      el,
      (entry) => {
        wantNear.current = entry.isIntersecting;
        setNearView(el, entry.isIntersecting);
        // Where nothing is laid out (jsdom) there is no frame to spread over.
        if (entry.isIntersecting) return canObserveSize() ? nearTurns(() => wantNear.current && setNear(true)) : setNear(true);
        // A tile set aside while another is maxed keeps its rows for when the board comes back.
        if (holdRows.current || searchHiddenRef.current || el.parentElement?.classList.contains("has-max") || el.contains(document.activeElement)) return;
        keptScroll.current = scrolledTo.current;
        setNear(false);
      },
      { root: el.closest(".main"), rootMargin: NEAR_MARGIN },
    );
    return () => {
      el.removeEventListener(REVEAL_EVENT, reveal);
      el.removeEventListener(HEAD_EVENT, head);
      stop();
    };
  }, []);

  // Columns follow the tile's real width, so a narrow tile in any column count keeps its subject readable.
  // A tile the search hides measures 0 x 0, so it keeps its last columns and view (the ResizeObserver catches up on reveal);
  // hiding and showing it then re-renders nothing and forces no layout.
  // Pure: the widths come from the ResizeObserver (read from the DOM only where there is none, as in jsdom).
  const measureCols = useCallback(() => {
    const el = bodyRef.current;
    if (!el || searchHiddenRef.current) return;
    const line = lineRef.current;
    const m = box.current;
    if (!canObserveSize()) {
      m.bodyW = el.clientWidth;
      m.lineW = line?.clientWidth ?? 0;
    }
    // A part not measured at the tile's current width (never laid out, or skipped since) is taken from the tile's.
    const fresh = (w: number, at: number, inset: number) => (at === m.tileW || !(m.tileW > 0) || Number.isNaN(inset) ? w : m.tileW - inset);
    const bodyW = fresh(m.bodyW, m.bodyAt, learned.body);
    const lineW = fresh(m.lineW, m.lineAt, learned.line);
    const next = rowColumns(bodyW, fitInput.current.graphW, fitInput.current.fontScale, fitInput.current.pillGraphW);
    setFitCols((cur) => (sameColumns(cur, next) ? cur : next));
    if (!line) return;
    // The labeled 다이어그램 button stands outside the folding tools; a narrow line keeps only its icon.
    const scale = fitInput.current.fontScale;
    const wide = lineW >= Math.round(DIAGRAM_WIDE_AT * scale);
    const reserved = dgOnRef.current ? Math.round((wide ? DIAGRAM_W : DIAGRAM_NARROW_W) * scale) : 0;
    setDgWide(wide);
    setShownTools(toolsShown(lineW - reserved, toolCount.current, scale, gripRef.current));
  }, []);
  // Graph geometry scales with the row, in Git Graph's proportions (lane 16, line 2, dot radius 4 at a 24px row).
  // Whole-pixel lane spacing keeps the 2px verticals sharp.
  const laneW = Math.round((ROW * 2) / 3);
  const strokeW = Math.max(2, Math.round(ROW / 12));
  const dotR = Math.round(ROW / 3) / 2;
  // The graph column is as wide as the lanes drawn in the rows on screen need (a row counts the lines into and out of
  // it), so a repo whose wide part is scrolled away leaves that width to the text. A lane scrolling in widens it in the
  // same render, so no line is ever cut off; it then widens for a screen above and below too, since every change
  // re-lays out the rows. Once scrolling has rested it narrows back to the rows on screen.
  // Rows are counted the way the row window counts them, past an open detail wherever it sits.
  const viewNow = viewH > 0 ? viewH : !maxed && canObserveSize() ? bodyH + (detailOpen ? detailH : 0) : 0;
  const detailAfter = detailSha ? detailIdx : -1;
  const graphNeed = (top: number) => {
    const { near, ahead } = graphRows(items.length, ROW, top, viewNow, detailAfter, detailH);
    return { near: graphWidth(maxLaneIn(graph.rowLanes, ...near), laneW, dotR).width, ahead: graphWidth(maxLaneIn(graph.rowLanes, ...ahead), laneW, dotR).width };
  };
  // The row window owns the scroll offset; the tile reads the one it last set and re-renders only when the column changes.
  const need = graphNeed(view.top);
  const nearW = need.near;
  // The width last committed, kept in a ref so taking it costs no second render; only narrowing re-renders, once.
  const heldGraphW = useRef(0);
  const [, settleGraph] = useReducer((n: number) => n + 1, 0);
  const graphW = graphColumn(heldGraphW.current, nearW, need.ahead);
  const graphAt = useRef(graphNeed);
  graphAt.current = graphNeed;
  const graphCapped = graphW >= laneW * GRAPH_MAX_LANES;
  // The whole log's column, which the ref name cap is figured against so that it holds while scrolling.
  const fullGraphW = useMemo(() => graphWidth(maxLaneIn(graph.rowLanes, 0, graph.rowLanes.length - 1), laneW, dotR).width, [graph, laneW, dotR]);
  const shrinkTimer = useRef(0);
  const lastScrollAt = useRef(0);
  const nearGraphW = useRef(nearW);
  useLayoutEffect(() => {
    heldGraphW.current = graphW;
    nearGraphW.current = nearW;
    window.clearTimeout(shrinkTimer.current);
    if (nearW >= graphW) return;
    const settle = () => {
      const wait = lastScrollAt.current + GRAPH_SHRINK_MS - performance.now();
      if (wait > 0) shrinkTimer.current = window.setTimeout(settle, wait);
      else {
        heldGraphW.current = nearGraphW.current;
        settleGraph();
      }
    };
    shrinkTimer.current = window.setTimeout(settle, GRAPH_SHRINK_MS);
    return () => window.clearTimeout(shrinkTimer.current);
  }, [graphW, nearW]);
  // How many header tools the tile has (see the tools list below), which decides how many fit beside its name.
  const toolTotal = 4 + [onPathFilter, onLabel, onEditor, onOpenWeb && data?.webUrl, onTerminal, !maxed && onResize].filter(Boolean).length;
  const toolCount = useRef(toolTotal);
  toolCount.current = toolTotal;
  useLayoutEffect(() => {
    fitInput.current = { graphW, pillGraphW: fullGraphW, fontScale };
    measureCols();
  }, [graphW, fullGraphW, fontScale, hasGrip, maxed, toolTotal, measureCols]);
  // The row window follows the scroll offset last seen (a scroll event, or a scroll set from code) and the height the
  // ResizeObserver reported; `read` takes the offset from the body instead, for a restored position the browser may clamp.
  const syncView = useCallback((read = false) => {
    const el = bodyRef.current;
    if (!el || searchHiddenRef.current) return;
    const live = canObserveSize();
    if (read || !live) scrolledTo.current = el.scrollTop;
    moveView(view, Math.floor(scrolledTo.current / rowPx.current) * rowPx.current);
    const n = graphAt.current(view.top);
    if (n.near !== nearGraphW.current || graphColumn(heldGraphW.current, n.near, n.ahead) !== heldGraphW.current) settleGraph();
    if (!live) setViewH(el.clientHeight);
  }, [view]);
  // Observed before the first paint: the first report then lands (flushed) in that same frame, not one frame after with every header tool shown.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const line = lineRef.current;
    if (!body) return;
    const m = box.current;
    // A tile the search hides measures 0 x 0; it keeps its last sizes, and the observer reports them again on reveal.
    const shown = (w: number) => w > 0 && !searchHiddenRef.current;
    // The tile under a resize handle follows its own width in the same frame, as it did when measured in the commit.
    const urgent = () => !!articleRef.current?.dataset.resizing;
    // A maxed tile has no width handle beside its body, so it teaches the other tiles nothing.
    const teaches = () => !articleRef.current?.classList.contains("maxed");
    // Observed first, so in a batch that resizes the tile and its parts the parts are measured against its new width.
    const article = articleRef.current;
    const stops = [
      article && observeSize(article, (s) => {
        if (!shown(s.borderWidth)) return;
        m.tileW = Math.round(s.borderWidth);
        measureCols();
      }, urgent),
      observeSize(body, (s) => {
        if (!shown(s.width)) return;
        const widthChanged = m.bodyW !== Math.round(s.width);
        m.bodyW = Math.round(s.width);
        m.bodyAt = m.tileW;
        // A narrower tile wraps the open detail's text taller.
        if (widthChanged) measureDetail.current();
        if (m.tileW > 0 && teaches()) learned.body = m.tileW - m.bodyW;
        m.viewH = Math.round(s.borderHeight);
        measureCols();
        setViewH(m.viewH);
      }, urgent),
      line && observeSize(line, (s) => {
        if (!shown(s.width)) return;
        m.lineW = Math.round(s.width);
        m.lineAt = m.tileW;
        if (m.tileW > 0 && teaches()) learned.line = m.tileW - m.lineW;
        measureCols();
      }, urgent),
    ];
    return () => stops.forEach((stop) => stop?.());
  }, [measureCols]);

  // Rows rebuilt after the tile comes back near pick up the scroll position they were dropped at. Only a restored
  // position moves the row window: reading it for every tile a search or a scroll brings near forced a layout of all
  // their new rows in the middle of the commit.
  useLayoutEffect(() => {
    const restore = near && keptScroll.current && bodyRef.current;
    if (restore) bodyRef.current!.scrollTop = keptScroll.current;
    keptScroll.current = 0;
    if (restore) syncView(true);
  }, [near, syncView]);

  // Set when what the row window depends on changed while the tile was hidden: the restored scroll may then be clamped
  // without a scroll event, so the window is read again on reveal.
  const viewStale = useRef(false);
  useLayoutEffect(() => {
    if (searchHidden) return;
    if (hiddenScroll.current && bodyRef.current) scrollBody(bodyRef.current, hiddenScroll.current);
    hiddenScroll.current = null;
    if (viewStale.current) {
      viewStale.current = false;
      syncView(true);
    }
  }, [searchHidden, syncView]);

  // A scroll set from code (live-update anchoring, a restored position) moves the row window before paint, not a frame later.
  useLayoutEffect(() => {
    if (searchHiddenRef.current) viewStale.current = true;
    else syncView();
  }, [data, ROW, maxed, syncView]);

  useEffect(() => {
    const el = articleRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const stop = observeIntersection(el, (entry) => {
      const v = entry.isIntersecting;
      visibleRef.current = v;
      if (v) refreshClock();
      onVisible?.(repo.path, v);
      if (settle) clearTimeout(settle);
      if (v && offscreenRef.current) {
        settle = setTimeout(() => {
          offscreenRef.current = false;
          setOffscreenMark(false);
          onSettled?.(repo.path);
        }, SETTLE_MS);
      }
    });
    return () => {
      stop();
      if (settle) clearTimeout(settle);
      onVisible?.(repo.path, false);
    };
  }, [repo.path, onVisible, onSettled, refreshClock]);

  const firstLoad = !log?.data && !log?.error;
  useEffect(() => {
    if (!firstLoad) {
      setSkeleton(false);
      return;
    }
    // Loads under 300ms never show a skeleton: a flash of placeholder is worse than a short blank.
    const t = setTimeout(() => setSkeleton(true), SKELETON_DELAY_MS);
    return () => clearTimeout(t);
  }, [firstLoad]);

  useLayoutEffect(() => {
    if (!menu) {
      setMenuPos(null);
      return;
    }
    const r = menuRef.current?.getBoundingClientRect();
    const w = r?.width || MENU_W;
    const h = r?.height || 0;
    setMenuPos(clampMenu(menu.x, menu.y, w, h, window.innerWidth, window.innerHeight));
    // With every item disabled the menu itself takes focus, so Esc still reaches onMenuKey.
    const first = menuRef.current?.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)") ?? menuRef.current;
    first?.focus({ preventScroll: true });
  }, [menu]);

  // An opened detail near the bottom would sit outside the scroll area; bring all of it into view.
  useEffect(() => {
    const body = bodyRef.current;
    const skip = skipReveal.current;
    skipReveal.current = false;
    if (skip || !sel.a || !body || !body.clientHeight) return;
    const i = indexOf.get(sel.a);
    if (i === undefined) return;
    const raf = requestAnimationFrame(() => {
      const top = i * ROW;
      // The body is still growing toward its open height (CSS transition); measure against where it ends up.
      const viewH = maxed ? body.clientHeight : Math.max(body.clientHeight, bodyH + detailH);
      const target = revealScrollTop(body.scrollTop, viewH, top, top + ROW + detailH);
      if (target === body.scrollTop) return;
      if (typeof body.scrollTo === "function") body.scrollTo({ top: target, behavior: reducedMotion() ? "auto" : "smooth" });
      else scrollBody(body, target);
    });
    return () => cancelAnimationFrame(raf);
    // Only a user opening a row should scroll, not a new log.
  }, [sel.a]);

  const pendingCount = pendingNew.filter((s) => bySha.has(s)).length;

  // The fade under the last row in view goes once nothing is left below. Worked out from the row count, the scroll offset
  // last seen and the measured height (no layout read), and set on the element only when it flips.
  const fadeOff = useRef<boolean | null>(null);
  const syncFade = () => {
    const body = bodyRef.current;
    if (!body || searchHiddenRef.current) return;
    const rowsH = near ? items.length * ROW + (detailOpen ? detailH : 0) : 0;
    const off = !(viewH > 0) || scrolledTo.current + viewH >= rowsH + BODY_PAD + slackRef.current - 1;
    if (fadeOff.current === off) return;
    fadeOff.current = off;
    body.classList.toggle("at-end", off);
  };
  useLayoutEffect(syncFade);

  const onScroll = () => {
    lastScrollAt.current = performance.now();
    syncView(true);
    if (morePop) setMorePop(null);
    const body = bodyRef.current;
    scrolledTo.current = body?.scrollTop ?? 0;
    if (body && slackRef.current) setSlack(trimSlack(body.scrollTop, contentH(body), body.clientHeight, slackRef.current));
    if (pendingNew.length && (body?.scrollTop ?? 0) < ROW) setPendingNew([]);
    syncFade();
  };

  const jumpToNew = () => {
    const body = bodyRef.current;
    const shas = pendingNew.filter((s) => bySha.has(s));
    setPendingNew([]);
    onMarkSeen(repo.path);
    if (!body || body.scrollTop === 0 || reducedMotion() || typeof body.scrollTo !== "function") {
      if (body) scrollBody(body, 0);
      flash(shas, 0, false);
      return;
    }
    // Highlight once the rows are in view, or half of the fade would play during the scroll.
    afterScroll(body, () => flash(shas, 0, false));
    body.scrollTo({ top: 0, behavior: "smooth" });
  };

  const afterScroll = (scroller: HTMLElement, fn: () => void) => {
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      scroller.removeEventListener("scrollend", run);
      fn();
    };
    scroller.addEventListener("scrollend", run);
    later(run, SCROLL_SETTLE_MS);
  };

  const afterBoardScroll = (scroller: HTMLElement, fn: () => void) => {
    let done = false;
    let gen = 0;
    const run = () => {
      if (done) return;
      done = true;
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("scrollend", run);
      fn();
    };
    const onScroll = () => {
      const mine = ++gen;
      later(() => { if (mine === gen) run(); }, BOARD_QUIET_MS);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", run);
    onScroll();
    later(run, BOARD_SETTLE_MAX_MS);
  };

  const noteHead = (text: string) => {
    const note = { text, id: ++headNoteId.current };
    setHeadNote(note);
    later(() => setHeadNote((n) => (n === note ? null : n)), HEAD_NOTE_MS);
  };

  // Restarts the highlight when the row still has one from an earlier jump.
  const flashAgain = (sha: string) => {
    flushSync(() => setFlashRows((prev) => {
      if (!prev[sha]) return prev;
      const next = { ...prev };
      delete next[sha];
      return next;
    }));
    void rowRefs.current.get(sha)?.offsetWidth;
    flash([sha], 0, false);
  };

  // Centers the checked-out commit in the body, highlights it and moves the row cursor there.
  const jumpToHead = (boardScrolling = false) => {
    const head = data?.head;
    if (!data) return noteHead(log?.error ? "그래프를 읽지 못해 HEAD로 이동할 수 없습니다" : "그래프를 불러오는 중입니다");
    if (!head) return noteHead("아직 커밋이 없어 HEAD가 없습니다");
    const i = indexOf.get(head);
    if (i === undefined) {
      const sha = shortSha(head);
      // A filtered log shorter than the limit holds every matching commit, so HEAD was filtered out, not cut off.
      if (pathFilter && data.commits.length < LOG_LIMIT) return noteHead(`HEAD 커밋은 경로 필터에 걸러져 보이지 않습니다 · ${sha}`);
      if (pathFilter) return noteHead(`HEAD 커밋이 경로 필터에 걸러졌거나 불러온 최근 커밋 ${data.commits.length}개 범위 밖에 있습니다 · ${sha}`);
      return noteHead(`HEAD 커밋이 불러온 최근 커밋 ${data.commits.length}개 범위 밖에 있습니다 · ${sha}`);
    }
    setHeadNote(null);
    // The open detail follows the cursor, as with j/k; a comparison stays put.
    const follow = !!sel.a && !sel.b && !sel.pinned && sel.a !== head;
    if (follow) skipReveal.current = true;
    flushSync(() => {
      setFocusSha(head);
      if (follow) select({ a: head, b: null });
    });
    const el = rowRefs.current.get(head);
    el?.focus({ preventScroll: true });
    const body = bodyRef.current;
    const smooth = !reducedMotion();
    const board = articleRef.current?.closest<HTMLElement>(".main");
    // Highlight once every scroll that brings the row into view has landed, or half of the fade plays off screen.
    const waits: ((done: () => void) => void)[] = [];
    if (smooth && board && (boardScrolling || maxed || !body)) waits.push((done) => afterBoardScroll(board, done));
    if (maxed || !body) {
      // A maxed body grows to fit its rows and the board scrolls instead.
      el?.scrollIntoView?.({ block: "center", behavior: smooth ? "smooth" : "auto" });
    } else {
      const open = follow ? head : sel.a;
      const top = rowTop({ shas: items.map((c) => c.sha), openSha: open, row: ROW, detail: detailH }, i);
      const target = centerScrollTop(top, open === head ? ROW + detailH : ROW, body.clientHeight);
      if (!smooth || Math.abs(target - body.scrollTop) < 1 || typeof body.scrollTo !== "function") {
        scrollBody(body, target);
      } else {
        scrollBody(body, glideFrom(body.scrollTop, target, body.clientHeight));
        waits.push((done) => afterScroll(body, done));
        body.scrollTo({ top: target, behavior: "smooth" });
      }
    }
    let left = waits.length;
    if (!left) return flashAgain(head);
    waits.forEach((wait) => wait(() => { if (--left === 0) flashAgain(head); }));
  };
  const jumpRef = useRef(jumpToHead);
  jumpRef.current = jumpToHead;

  const onTileKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || (e.key !== "h" && e.key !== "e") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (isTypingTarget(e.target) || (e.target as HTMLElement).closest?.("[role=menu]")) return;
    if (e.key === "e" && !onEditor) return;
    e.preventDefault();
    // Each repeat would spawn another `open -a` for the editor.
    if (e.key === "e" && e.repeat) return;
    if (e.key === "e") onEditor?.(repo.path);
    else jumpToHead();
  };
  const onJumpClick = () => jumpToHead();

  // Touching the tile counts as having seen what changed in it.
  const acknowledge = () => {
    if (branchFrom) setBranchFrom(null);
    if (reducedMotion() && Object.keys(flashRows).length) setFlashRows({});
  };

  // A control that removes itself on use would drop keyboard focus to <body>; hand it to the tile's current row (or its tools) first.
  const handOff = (from: HTMLElement) => {
    if (document.activeElement !== from) return;
    const next = articleRef.current?.querySelector<HTMLElement>("[role=option][tabindex='0']")
      ?? toolsRef.current?.querySelector<HTMLElement>("button:not(:disabled)");
    next?.focus({ preventScroll: true });
  };

  const markSeen = () => {
    startTransition(() => {
      setShownFresh(0);
      setBranchFrom(null);
      if (reducedMotion()) setFlashRows({});
      onMarkSeen(repo.path);
    });
  };

  const select = (next: Selection) => {
    if (!next.a && sel.a && !reducedMotion()) {
      const was = sel.a;
      setClosing(was);
      later(() => setClosing((c) => (c === was ? null : c)), DETAIL_CLOSE_MS);
    } else if (next.a) {
      setClosing(null);
    }
    setSel(next);
    if (next.a && next.a !== sel.a && isFresh(next.a)) onMarkSeen(repo.path);
  };

  const focusRow = (sha: string) => {
    // The row may lie outside the built window (End, h, ⌘↓); build it before focusing it.
    flushSync(() => setFocusSha(sha));
    const el = rowRefs.current.get(sha);
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "nearest" });
  };

  const toggle = (sha: string) => select(sel.a === sha ? { a: null, b: null } : { a: sha, b: null });

  const markCompare = (sha: string) => {
    if (!sel.a) select({ a: sha, b: null, pinned: true });
    else if (sel.a !== sha) setSel({ a: sel.a, b: sel.b === sha ? null : sha });
    else if (!sel.pinned) setSel({ ...sel, pinned: true });
  };

  const pick = (sha: string) => (e: MouseEvent) => {
    setMenu(null);
    if (e.shiftKey && sel.a && sel.a !== sha) setSel({ a: sel.a, b: sha, range: true });
    else if ((e.metaKey || e.ctrlKey) && sel.a && sel.a !== sha) setSel({ a: sel.a, b: sha });
    else toggle(sha);
  };

  const openMenu = (sha: string) => (e: MouseEvent) => {
    e.preventDefault();
    setCopied(null);
    setMenu({ sha, x: e.clientX, y: e.clientY });
  };

  const dotActions = useRef({ pick, openMenu });
  dotActions.current = { pick, openMenu };

  // Right-click opens the ref's menu; ⌥-click copies its name. A plain click falls through to the row.
  const pillActions = useRef<(sha: string, p: Pill, e: MouseEvent) => void>(() => {});
  pillActions.current = (sha, p, e) => {
    if (e.type === "contextmenu") {
      e.preventDefault();
      e.stopPropagation();
      setCopied(null);
      setMenu({ sha, x: e.clientX, y: e.clientY, pill: p });
    } else if (e.altKey) {
      e.stopPropagation();
      navigator.clipboard?.writeText(p.label).catch(() => {});
      noteHead(`${p.kind === "tag" ? "태그" : "브랜치"} 이름을 복사했습니다: ${p.label}`);
    }
  };
  const onPill = useCallback((sha: string, p: Pill, e: MouseEvent) => pillActions.current(sha, p, e), []);

  const closeMenu = (refocus = true) => {
    const sha = menu?.sha;
    setMenu(null);
    setCopied(null);
    if (refocus && sha) rowRefs.current.get(sha)?.focus({ preventScroll: true });
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)") ?? [])];
    const i = list.indexOf(document.activeElement as HTMLElement);
    const go = (k: number) => list[(k + list.length) % list.length]?.focus();
    if (e.key === "Escape" || e.key === "Tab") closeMenu();
    else if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? -1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && menu) {
      closeMenu();
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      if (!sel.a) return;
      const was = sel.a;
      select({ a: null, b: null });
      focusRow(was);
      e.preventDefault();
      return;
    }
    const t = e.target as HTMLElement;
    const sha = t.getAttribute("role") === "option" ? t.dataset.sha : undefined;
    const i = sha ? indexOf.get(sha) : undefined;
    if (!sha || i === undefined) return;
    const mod = e.metaKey || e.ctrlKey;
    let to = -1;
    if (e.key === "ArrowDown" || (e.key === "j" && !mod)) to = mod ? parentRow(items, i) : clampRow(i + 1, items.length);
    else if (e.key === "ArrowUp" || (e.key === "k" && !mod)) to = mod ? childRow(items, i) : clampRow(i - 1, items.length);
    else if (e.key === "Home" && !mod) to = 0;
    else if (e.key === "End" && !mod) to = items.length - 1;
    else if (e.key === "Enter" && !mod) toggle(sha);
    else if ((e.key === " " || e.key === "x") && !mod) markCompare(sha);
    else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      const r = t.getBoundingClientRect();
      setCopied(null);
      setMenu({ sha, x: r.left + 40, y: r.top + ROW });
    } else return;
    e.preventDefault();
    if (to < 0 || to === i) return;
    const next = items[to].sha;
    focusRow(next);
    // The open detail follows the cursor, as in Git Graph; a comparison stays put.
    if (sel.a && !sel.b && !sel.pinned) {
      // Landing on the row already selected changes nothing, so no diff effect would clear the flag.
      if (next !== sel.a) keyedSel.current = true;
      select({ a: next, b: null });
    }
  };

  const showMore = useCallback((sha: string, pills: Pill[], color: string, el: Element) => {
    const r = el.getBoundingClientRect();
    setMorePop({ sha, pills, color, left: r.left, top: r.bottom + 4 });
  }, []);
  const hideMore = useCallback((sha: string) => setMorePop((m) => (m?.sha === sha ? null : m)), []);

  // An odd stroke width sits on a half pixel so its edges stay on whole pixels.
  const lx = (lane: number) => laneW * (lane + 1) + (strokeW % 2) / 2;
  const fit = fitCols;
  const dense = ROW < baseRow;
  // A ref name that would overflow its cap is cut in the middle by the width its text really takes (as measured by a
  // canvas, in the font it is set in), at every tile width; only where nothing can be measured does CSS's trailing
  // ellipsis cut it.
  const cutRef = useMemo((): CutRef => {
    if (!Number.isFinite(fit.pillPx)) return keepRef;
    const size = (dense ? 12 : 13) * fontScale;
    const pad = 9 * fontScale + 1;
    return (p, cap) => {
      const font = `${p.isHead ? 600 : 400} ${size}px ${pillFamily()}`;
      const room = cap - pad;
      const text = shortenRef(p.label, (t) => (textWidth(t, font) ?? 0) <= room, p.kind === "remote");
      if (!p.remote) return { text, twin: false };
      // The remote's name shows whole or not at all: only when the name was not cut and it still fits beside it.
      const twinW = textWidth(p.remote.slice(0, p.remote.indexOf("/")), `400 ${size}px ${pillFamily()}`);
      return { text, twin: twinW === null || (text === p.label && (textWidth(text, font) ?? 0) + twinW + pad + 1 <= room) };
    };
  }, [fit.pillPx, fontScale, dense]);
  const rowRoom = useMemo((): RowRoom => {
    const font = `400 ${(dense ? 12 : 13) * fontScale}px ${pillFamily()}`;
    const floorW = textWidth("0".repeat(8), font) ?? 0;
    return (n, more, subject) => pillRoom(fit, n, more, textWidth(subject, font), fontScale, floorW);
  }, [fit, fontScale, dense]);
  const stacked = !fit.date && !fit.author;
  // Read once per change to what the open detail shows, not per frame: each side is laid out at its own height
  // (.detail-meta / .detail-files), so their scroll heights are what they need. While the file list loads the panel keeps
  // its height, so it settles once when the list arrives; while it stays open it only grows, so stepping through commits
  // (j/k) does not move the rows under it up and down. It may shrink again the next time it opens.
  const detailGrowOnly = useRef(false);
  measureDetail.current = () => {
    if (!detailOpen || stacked) return;
    const panel = bodyRef.current?.querySelector<HTMLElement>(".detail-wrap:not(.closing) .detail");
    if (!panel || panel.querySelector(".files-skeleton")) return;
    const sides = [...panel.querySelectorAll<HTMLElement>(".detail-meta, .detail-files")];
    const content = Math.max(0, ...sides.map((el) => el.scrollHeight));
    // Not laid out (a test DOM): keep the full height.
    if (!(content > 0)) return;
    const need = content + panel.offsetHeight - panel.clientHeight + DETAIL_GAP;
    const grow = detailGrowOnly.current;
    detailGrowOnly.current = true;
    setDetailFit((h) => (h === need || (grow && h !== null && h > need) ? h : need));
  };
  useLayoutEffect(() => {
    if (!detailOpen) detailGrowOnly.current = false;
    measureDetail.current();
  }, [detailOpen, detailSha, sel.b, stacked, files, fontScale, range]);
  // The text columns grow with 글자 크기 so their text keeps fitting; the graph column keeps its lane geometry.
  const cols = ["var(--graph-w)", "minmax(0,1fr)", fit.date && px(DATE_COL), fit.author && px(AUTHOR_COL), fit.sha && px(SHA_COL)].filter(Boolean).join(" ");
  // '그래프' needs about 32px of text past the 10px padding; a one- or two-lane column leaves the header blank instead of wrapping it.
  const graphLabel = graphW >= 10 + Math.round(32 * fontScale);

  const endLabel = (sha: string) => (sha === WORKTREE ? "작업 디렉터리" : shortSha(sha));
  const rangeLabel = (aSha: string, bSha: string | null) => {
    const a = bySha.get(aSha);
    if (!a) return "";
    if (bSha && range) return `${shortSha(range.from)}^ ↔ ${endLabel(range.to)}`;
    if (bSha) return `${aSha === WORKTREE ? "작업 디렉터리" : shortSha(aSha)} ↔ ${bSha === WORKTREE ? "작업 디렉터리" : shortSha(bSha)}`;
    if (a.sha === WORKTREE) return "작업 디렉터리 ↔ HEAD";
    return `${shortSha(a.sha)} ↔ 부모 ${a.parents[0] ? shortSha(a.parents[0]) : "없음"}`;
  };

  const renderDetail = (aSha: string, bSha: string | null) => {
    const a = bySha.get(aSha)!;
    const b = bSha ? commitOf(bSha) : undefined;
    const r = b ? range : null;
    const key = selKey(aSha, bSha, !!r);
    const cur = files?.key === key ? files : null;
    const list = cur?.data ?? [];
    const ready = !!cur?.data;
    const adds = list.reduce((n, f) => n + (f.additions ?? 0), 0);
    const dels = list.reduce((n, f) => n + (f.deletions ?? 0), 0);
    const omitted = list.filter((f) => f.omitted).length;
    const label = rangeLabel(aSha, bSha);
    return (
      <div className={`detail${stacked ? " stacked" : ""}`} style={{ marginLeft: stacked ? 24 : "var(--graph-w)", height: detailH - DETAIL_GAP }}>
        <div className="detail-meta">
          <div className="detail-title">{r ? `범위 ${endLabel(r.from)} … ${endLabel(r.to)} · 커밋 ${r.shas.size}개` : b ? `${label} 비교` : a.subject}</div>
          <dl>
            {r ? (
              <>
                <dt>시작</dt><dd className="trunc">{`${shortSha(r.from)} · ${bySha.get(r.from)?.subject ?? ""}`}</dd>
                <dt>끝</dt><dd className="trunc">{r.to === WORKTREE ? "작업 디렉터리" : `${shortSha(r.to)} · ${bySha.get(r.to)?.subject ?? ""}`}</dd>
              </>
            ) : b ? (
              <>
                <dt>기준</dt><dd className="trunc">{a.sha === WORKTREE ? "작업 디렉터리" : `${shortSha(a.sha)} · ${a.subject}`}</dd>
                <dt>비교</dt><dd className="trunc">{b.sha === WORKTREE ? "작업 디렉터리" : `${shortSha(b.sha)} · ${b.subject}`}</dd>
              </>
            ) : a.sha === WORKTREE ? (
              <>
                <dt>기준</dt><dd className="mono">HEAD ({shortSha(a.parents[0])})</dd>
                <dt>참고</dt><dd>추적되지 않은 새 파일은 목록에 나오지 않습니다.</dd>
              </>
            ) : (
              <>
                <dt>커밋</dt><dd className="mono trunc">{a.sha}</dd>
                <dt>부모</dt><dd className="mono">{a.parents.length ? a.parents.map(shortSha).join(", ") : "없음"}</dd>
                <dt>작성자</dt><dd className="trunc">{a.author} &lt;{a.email}&gt;</dd>
                <dt>날짜</dt><dd>{formatFull(a.time)}</dd>
              </>
            )}
          </dl>
          {r ? <p className="hint">⇧ 클릭으로 고른 범위의 변경을 합쳐 보여 줍니다 (시작 커밋 포함).</p>
            : b && <p className="hint">{sel.range ? "두 커밋이 같은 줄기에 있지 않아 두 지점 비교로 표시합니다." : b.sha === WORKTREE ? "이 커밋 이후 작업 디렉터리까지의 변경입니다." : "⌘ 클릭으로 고른 두 커밋 사이의 변경입니다."}</p>}
        </div>
        <div className="detail-files">
          {ready && (
            <div className="files-head">
              <span>변경된 파일 {list.length}</span>
              <span className="add">+{adds}</span>
              <span className="del">−{dels}</span>
            </div>
          )}
          {!ready && !cur?.error && (
            <div className="files-skeleton shimmer" aria-label="파일 목록 불러오는 중">
              {[70, 45, 60].map((w) => <span key={w} className="sk-bar" style={{ width: `${w}%` }} />)}
            </div>
          )}
          {cur?.error && <p className="error pad">{cur.error}</p>}
          {omitted > 0 && <p className="hint pad">파일이 많아 일부만 표시합니다 ({list.length - omitted}/{list.length})</p>}
          {list.map((f) => (
            <div key={f.path} className="file-row">
              <button className="file-item" data-tip={`${f.path} diff 보기`} onClick={() => onOpenDiff({ repoName: repo.name, range: label, files: list, path: f.path, source: diffBase ? { repo: repo.path, sha: diffBase, compareTo: diffTarget ?? null } : undefined })}>
                <span className={`st st-${f.status}`}>{f.status}</span>
                <span className="trunc grow">
                  <span className="dim">{f.path.slice(0, f.path.lastIndexOf("/") + 1)}</span>
                  {f.path.slice(f.path.lastIndexOf("/") + 1)}
                </span>
                {f.missing ? <span className="dim small" data-tip="partial clone이라 이 파일 내용이 로컬에 없습니다">내용 없음</span> : f.binary ? <span className="dim small">바이너리</span> : (
                  <>
                    <span className="add small">+{f.additions}</span>
                    <span className="del small">−{f.deletions}</span>
                  </>
                )}
              </button>
              {onPathFilter && (
                <button className="icon-btn sm file-filter" aria-label={`이 경로만 보기: ${f.path}`} data-tip="이 파일을 바꾼 커밋만 보기"
                  onClick={() => onPathFilter(repo.path, f.path)}>
                  <Icon name="filter" size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  // Edges from the open row into the next one pass through the detail; they are drawn in three pieces
  // (into the bottom of the row, along the detail, out of the top of the next row) so the detail can animate its height.
  const crosses = (e: GraphEdge) => detailIdx >= 0 && e.fromRow === detailIdx && e.toRow === detailIdx + 1 && e.toRow < items.length;

  const renderRow = (c: Commit, i: number, search: TileSearch | null) => {
    const isWt = c.sha === WORKTREE;
    const cls = c.sha === sel.a ? "on" : c.sha === sel.b ? "cmp" : range?.shas.has(c.sha) ? "rng" : !isWt && i - freshFrom < freshCount ? "fresh" : "";
    const flashRow = flashRows[c.sha];
    const delay = flashRow?.delay;
    const hit = !!search?.shas.has(c.sha);
    const terms = hit ? search!.terms : NO_TERMS;
    const shaHit = hit && terms.some((t) => c.sha.toLowerCase().startsWith(t));
    const color = laneColor(graph.rows[i].color);
    const detached = !isWt && !!data && !data.branch && c.sha === data.head;
    return (
      <div
        key={c.sha}
        data-wt={isWt ? "" : undefined}
        ref={(el) => {
          if (el) rowRefs.current.set(c.sha, el);
          else rowRefs.current.delete(c.sha);
        }}
        role="option"
        id={rowId(c.sha)}
        data-sha={c.sha}
        tabIndex={c.sha === activeSha ? 0 : -1}
        aria-setsize={items.length}
        aria-posinset={i + 1}
        aria-selected={c.sha === sel.a || c.sha === sel.b}
        title={isWt ? undefined : `${formatFull(c.time)} · ${c.author}\n${c.subject}`}
        className={`grow-row commit-row ${cls}${isFaint(c.sha, search) ? " faint" : ""}${hit ? " match" : ""}${hit && c.sha === activeMatch ? " match-active" : ""}${flashRow ? (flashRow.enter ? " row-new" : " row-hi") : ""}`}
        style={{ gridTemplateColumns: cols, ...(delay ? { animationDelay: `${delay}ms` } : undefined) }}
        onClick={pick(c.sha)}
        onContextMenu={openMenu(c.sha)}
        onFocus={(e) => {
          setFocusSha(c.sha);
          const more = e.currentTarget.querySelector(".pill-more");
          let keyboard = false;
          try {
            keyboard = e.currentTarget.matches(":focus-visible");
          } catch {
            keyboard = false;
          }
          if (more && keyboard) showMore(c.sha, splitPills(toPills(c.refs, showRemote, detached), fit.pills).hidden, color, more);
        }}
        onBlur={() => hideMore(c.sha)}
      >
        <RowContent c={c} isWt={isWt} showRemote={showRemote} detached={detached} fit={fit} cutRef={cutRef} rowRoom={rowRoom} color={color} flashRefs={c.refs.length ? flashRefs : NO_FLASH}
          terms={terms} shaHit={shaHit} nowMs={fit.date ? nowMs : 0} onPill={onPill} onMore={showMore} onLess={hideMore} />
      </div>
    );
  };

  // Only rows in and near the body's viewport are built; unmeasured (no layout, as in jsdom) builds them all.
  // A maxed body grows to fit and .main scrolls instead, so its window covers every row; maxed tiles are left unwindowed on purpose.
  // Until the observer has reported, a sized body is as tall as its style says, so a tile that mounts with its log
  // already loaded builds a window, not all 200 rows, for the one commit before the measurement.
  // Rows that hold focus, the roving tab stop, a selection, the menu or a search target stay built when scrolled away.
  const pinned = [activeSha, focusSha, sel.a, sel.b, menu?.sha, activeMatch, revealSha].map((sha) => (sha ? indexOf.get(sha) ?? -1 : -1));
  const builtAt = (viewTop: number) => rowRuns(items.length, viewNow > 0
    ? rowWindow(items.length, ROW, viewTop, viewNow, detailAfter, detailH, OVERSCAN)
    : [0, items.length - 1], pinned);

  const renderSegment = (s: number, e: number, built: [number, number][], search: TileSearch | null) => {
    const h = (e - s + 1) * ROW;
    const ly = (row: number) => (row - s) * ROW + ROW / 2;
    const spans = built.flatMap(([a, b]): [number, number][] => (a > e || b < s ? [] : [[Math.max(a, s), Math.min(b, e)]]));
    const isBuilt = (row: number) => spans.some(([a, b]) => row >= a && row <= b);
    const buildGraph = () => {
      const inSegment = graph.edges.flatMap((ed, k) => {
        const inFromDetail = crosses(ed) && ed.toRow === s;
        // Every edge joins row r to r + 1; draw the ones that touch a built row.
        const skip = !inFromDetail && (ed.fromRow < s || ed.fromRow > e || !(isBuilt(ed.fromRow) || isBuilt(ed.toRow)));
        return skip ? [] : [{ ed, k, inFromDetail }];
      });
      // Grey (uncommitted) lines join only one another.
      const runs = straightRuns(inSegment, (t) => t.ed, ({ ed, k, inFromDetail }) =>
        inFromDetail || crosses(ed) ? null : `${ed.virtual ? "v" : ed.color}|${ed.name ?? ""}|${hot?.has(k) ? 1 : 0}`);
      const straight: ReactNode[] = [];
      const curved: ReactNode[] = [];
      type Pt = [number, number];
      const mix = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      // De Casteljau: the part of a cubic between t0 and t1.
      const subCurve = (p: Pt[], t0: number, t1: number): Pt[] => {
        const split = (q: Pt[], t: number) => {
          const [a, b, c] = [mix(q[0], q[1], t), mix(q[1], q[2], t), mix(q[2], q[3], t)];
          const [ab, bc] = [mix(a, b, t), mix(b, c, t)];
          const m = mix(ab, bc, t);
          return { left: [q[0], a, ab, m], right: [m, bc, c, q[3]] };
        };
        return split(split(p, t0).right, (t1 - t0) / (1 - t0)).left;
      };
      for (const { first: { ed, k, inFromDetail }, toRow } of runs) {
        const x1 = lx(ed.fromLane);
        const x2 = lx(ed.toLane);
        let d: string;
        let bend: Pt[] | null = null;
        if (inFromDetail) {
          bend = x1 === x2 ? null : [[x1, 0], [x1, (0.75 * ROW) / 2], [x2, (0.25 * ROW) / 2], [x2, ROW / 2]];
          d = `M${x1} 0C${x1} ${(0.75 * ROW) / 2} ${x2} ${(0.25 * ROW) / 2} ${x2} ${ROW / 2}`;
        }
        else if (crosses(ed)) d = `M${x1} ${ly(ed.fromRow)}V${h}`;
        else {
          const y1 = ly(ed.fromRow);
          const y2 = toRow <= e ? ly(toRow) : h;
          if (x1 !== x2) bend = [[x1, y1], [x1, y1 + 0.75 * ROW], [x2, y1 + 0.25 * ROW], [x2, y1 + ROW]];
          d = x1 === x2
            ? `M${x1} ${y1}V${y2}`
            : `M${x1} ${y1}C${x1} ${y1 + 0.75 * ROW} ${x2} ${y1 + 0.25 * ROW} ${x2} ${y1 + ROW}${y2 > y1 + ROW ? `V${y2}` : ""}`;
        }
        const w = hot?.has(k) ? strokeW * 2 : strokeW;
        const line = (
          <path key={k} data-wt={ed.fromRow === 0 && items[0]?.sha === WORKTREE ? "" : undefined} d={d} className={ed.name ? "lane-path" : undefined} style={{ stroke: ed.virtual ? VIRTUAL_COLOR : laneColor(ed.color) }} strokeWidth={w} strokeLinecap="round" fill="none">
            {ed.name && <title>{ed.name}</title>}
          </path>
        );
        if (!bend) {
          straight.push(line);
          continue;
        }
        // A bend cuts a gap in the lines it passes over, but only once it is clear of the lanes it leaves and enters,
        // so a fork or a join never shows a notch beside its own dot.
        const gapW = w + 3;
        const share = (gapW / 2 + strokeW) / Math.abs(x2 - x1);
        if (share < 0.5) {
          let lo = 0;
          let hi = 0.5;
          for (let n = 0; n < 20; n++) {
            const t = (lo + hi) / 2;
            if (3 * t * t - 2 * t * t * t < share) lo = t;
            else hi = t;
          }
          const [a, b, c, q] = subCurve(bend, hi, 1 - hi);
          curved.push(<path key={`h${k}`} d={`M${a[0]} ${a[1]}C${b[0]} ${b[1]} ${c[0]} ${c[1]} ${q[0]} ${q[1]}`} stroke="var(--card)" strokeWidth={gapW} fill="none" pointerEvents="none" />);
        }
        curved.push(line);
      }
      let wtDot: ReactNode = null;
      const dots = graph.rows.slice(s, e + 1).map((r, k) => {
        const i = s + k;
        if (!isBuilt(i)) return null;
        const c = items[i];
        const handlers = {
          onClick: (ev: MouseEvent<SVGCircleElement>) => dotActions.current.pick(c.sha)(ev),
          onContextMenu: (ev: MouseEvent<SVGCircleElement>) => dotActions.current.openMenu(c.sha)(ev),
        };
        const title = r.name && <title>{r.name}</title>;
        if (c.sha === WORKTREE) {
          wtDot = (
            <circle key={c.sha} data-wt="" className="dot" cx={lx(r.lane)} cy={ly(i)} r={dotR} fill="var(--card)" stroke={VIRTUAL_COLOR} strokeWidth={strokeW} {...handlers}>
              {title}
            </circle>
          );
          return null;
        }
        const on = c.sha === sel.a || c.sha === sel.b;
        return (
          <circle key={c.sha} className="dot" cx={lx(r.lane)} cy={ly(i)} r={on ? dotR + 1 : dotR}
            style={{ fill: laneColor(r.color) }} stroke="var(--card)" strokeWidth={1.5} {...handlers}>
            {title}
          </circle>
        );
      });
      return (
        <svg className="graph" height={h}>
          {straight}
          {curved}
          {dots}
          {wtDot}
        </svg>
      );
    };
    // A live update re-renders the tile a few times over (flashes, pills); the graph only changes with what it draws.
    const deps = [graph, items, spans.flat().join(), detailIdx, hot, ROW, sel.a, sel.b, e];
    const cached = graphCache.current.get(s);
    const svg = cached && cached.deps.every((d, k) => Object.is(d, deps[k])) ? cached.svg : buildGraph();
    graphCache.current.set(s, { deps, svg });
    // Rows stay flat siblings across segments so opening a detail never remounts (and unfocuses) a row;
    // each segment's graph hangs from a zero-height anchor placed before its first row.
    return [
      <div className="seg-anchor" key={`anchor-${s === 0 ? 0 : 1}`} aria-hidden="true">
        {svg}
      </div>,
      ...spans.flatMap(([a, b], k) => {
        const from = k ? spans[k - 1][1] + 1 : s;
        return [...(a > from ? [gap(from, a)] : []), ...items.slice(a, b + 1).map((c, j) => renderRow(c, a + j, search))];
      }),
      ...(spans.length ? (spans[spans.length - 1][1] < e ? [gap(spans[spans.length - 1][1] + 1, e + 1)] : []) : [gap(s, e + 1)]),
    ];
  };

  // Stands in for rows [from, to) that are not built, so the built ones and the graph keep their offsets.
  const gap = (from: number, to: number) => <div key={`gap-${from}`} className="row-gap" aria-hidden="true" style={{ height: (to - from) * ROW }} />;

  const segments: [number, number][] = !items.length
    ? []
    : detailIdx >= 0 && detailIdx < items.length - 1
      ? [[0, detailIdx], [detailIdx + 1, items.length - 1]]
      : [[0, items.length - 1]];

  const renderRows = (viewTop: number, search: TileSearch | null) => {
    const built = builtAt(viewTop);
    return (
      <>
        {/* The listbox owns the rows by id: in the DOM they share a parent with the detail, whose file buttons a listbox may not contain. */}
        <div role="listbox" aria-label={`${repo.name} 커밋`} aria-owns={built.flatMap(([a, b]) => items.slice(a, b + 1).map((c) => rowId(c.sha))).join(" ")} />
        <div ref={rowsRef} className="rows" onKeyDown={onListKey}>
          {segments.flatMap(([s, e], k) => [...renderSegment(s, e, built, search), ...(k === 0 ? [renderDetailWrap()] : [])])}
        </div>
      </>
    );
  };

  const renderDetailWrap = () => {
    if (!detailSha) return null;
    const closingNow = !detailOpen;
    return (
      <div className={`detail-wrap${closingNow ? " closing" : ""}`} role="region" aria-label="커밋 상세" key={`detail-${detailSha}`}>
        <div className="detail-lanes" aria-hidden="true">
          {graph.edges.map((ed, k) => [ed, k] as const).filter(([ed]) => crosses(ed)).map(([ed, k]) => {
            const w = hot?.has(k) ? strokeW * 2 : strokeW;
            return (
              <span key={k} className={hot?.has(k) ? "hot" : undefined}
                style={{ width: w, left: lx(ed.fromLane) - w / 2, marginLeft: 0, background: "var(--c)", ["--c" as string]: ed.virtual ? VIRTUAL_COLOR : laneColor(ed.color) }} />
            );
          })}
        </div>
        <div className="detail-clip">{renderDetail(detailSha, detailOpen ? sel.b : null)}</div>
      </div>
    );
  };

  const branchLabel = data ? data.branch ?? (data.head ? DETACHED : null) : null;
  const identity = identityBadge(repo);
  const top = data?.commits[0];
  const webUrl = data?.webUrl;
  const cmpDisabled = !!menu && (!sel.a || sel.a === menu.sha);
  const wtCmpDisabled = !!menu && (menu.sha === WORKTREE || !data?.head);

  const menuCommit = menu && menu.sha !== WORKTREE ? bySha.get(menu.sha) : undefined;
  // Copies, shows 복사됨 on the item for a moment, then closes the menu.
  const copyItem = (key: string, label: string, text: string) => (
    <button key={key} role="menuitem" tabIndex={-1} className={`menu-item${copied === key ? " done" : ""}`} onClick={() => {
      if (copied) return;
      navigator.clipboard?.writeText(text).catch(() => {});
      setCopied(key);
      const open = menu;
      later(() => menuNow.current === open && closeMenu(), COPIED_MS);
    }}>
      {copied === key ? "복사됨 ✓" : label}
    </button>
  );

  const applyFilter = () => {
    if (filterDraft === null) return;
    onPathFilter?.(repo.path, filterDraft.trim() || null);
    setFilterDraft(null);
  };

  const openLabel = () => {
    if (onLabel) setLabelDraft({ alias: label?.alias ?? "", emoji: label?.emoji ?? "" });
  };
  const closeLabel = (next?: RepoLabel | null) => {
    if (next !== undefined) onLabel?.(repo.path, next);
    setLabelDraft(null);
    // A folded edit button lives in the closed 더보기 panel; its 더보기 button takes the focus instead.
    requestAnimationFrame(() => (labelBtn.current ?? toolsRef.current?.querySelector<HTMLElement>(".tile-more"))?.focus());
  };

  // Header tools in the order they appear; `rank` is the order they give way in when the name's line is too short for
  // all of them (크게 보기 last of all), the rest going behind a 더보기 button.
  const toolList: { rank: number; on?: boolean; node: (inMenu: boolean) => ReactNode }[] = [
    { rank: 2, node: (m) => (
      <button key="locate" className="icon-btn" aria-label="현재 브랜치 위치로 이동" aria-keyshortcuts="h" data-tip="현재 브랜치 위치(HEAD)로 이동 · h" onClick={onJumpClick} disabled={!data?.head}>
        <Icon name="locate" />{m && <span className="tool-label">현재 브랜치로 이동</span>}
      </button>
    ) },
    { rank: 1, on: !!fetchError, node: (m) => (
      <button key="fetch" className={`icon-btn${fetchError ? " danger" : ""}`} aria-label="git fetch" data-tip={fetchError ? `fetch 실패: ${fetchError}${fetchRetryAt ? `\n다음 자동 재시도 ${formatClock(fetchRetryAt)}` : ""}` : "이 레포에서 git fetch로 원격 변경 확인"} onClick={() => onFetch(repo.path)} disabled={fetching}>
        <Icon name="fetch" className={fetching ? "pulse" : ""} />{m && <span className="tool-label">git fetch</span>}
      </button>
    ) },
    ...(onPathFilter ? [{ rank: 6, on: !!pathFilter, node: (m: boolean) => (
      <button key="filter" className={`icon-btn${pathFilter ? " on" : ""}`} aria-label="경로 필터" aria-pressed={!!pathFilter} data-tip="경로·패턴을 바꾼 커밋만 보기"
        onClick={() => {
          setFilterDraft((d) => (d === null ? pathFilter ?? "" : null));
          requestAnimationFrame(() => filterInput.current?.focus());
        }}>
        <Icon name="filter" />{m && <span className="tool-label">경로 필터</span>}
      </button>
    ) }] : []),
    ...(onLabel ? [{ rank: 7, on: !!labelDraft, node: (m: boolean) => (
      <button key="label" ref={labelBtn} className={`icon-btn${labelDraft ? " on" : ""}`} aria-label="별칭·이모지 편집" aria-expanded={!!labelDraft} data-tip="별칭·이모지 편집 (이름 더블클릭)"
        onClick={() => (labelDraft ? closeLabel() : openLabel())}>
        <Icon name="edit" />{m && <span className="tool-label">별칭·이모지 편집</span>}
      </button>
    ) }] : []),
    ...(onEditor ? [{ rank: 4, node: (m: boolean) => (
      <button key="editor" className="icon-btn" aria-label="에디터에서 열기" aria-keyshortcuts="e" data-tip={`${editorName ?? "에디터"}에서 열기 · e`} onClick={() => onEditor(repo.path)}>
        <Icon name="code" />{m && <span className="tool-label">{editorName ?? "에디터"}에서 열기</span>}
      </button>
    ) }] : []),
    ...(onOpenWeb && webUrl ? [{ rank: 9, node: (m: boolean) => (
      <button key="web" className="icon-btn" aria-label={openRepoLabel(webUrl)} data-tip={`${openRepoLabel(webUrl)} · ${webUrl.replace(/^https:\/\//, "")}`} onClick={() => onOpenWeb(webUrl, webUrl)}>
        <Icon name="external" />{m && <span className="tool-label">{openRepoLabel(webUrl)}</span>}
      </button>
    ) }] : []),
    ...(onTerminal ? [{ rank: 5, node: (m: boolean) => (
      <button key="terminal" className="icon-btn" aria-label="이 레포에서 터미널 열기" data-tip="이 레포에서 터미널 열기" onClick={() => onTerminal(repo.path)}>
        <Icon name="terminal" />{m && <span className="tool-label">터미널 열기</span>}
      </button>
    ) }] : []),
    { rank: 3, node: (m: boolean) => (
      <button key="refresh" className="icon-btn" aria-label="새로고침" data-tip="이 레포의 그래프 다시 읽기" onClick={() => onRefresh(repo.path)} disabled={log?.loading}>
        <Icon name="refresh" className={log?.loading ? "spin" : ""} />{m && <span className="tool-label">새로고침</span>}
      </button>
    ) },
    ...(!maxed && onResize ? [{ rank: 8, node: (m: boolean) => customW || customH ? (
      <button key="size" className="icon-btn custom-size" aria-label={`직접 조절한 크기 되돌리기 (현재 직접, 기본 ${sizeLabel(size)})`} data-tip={`직접 조절한 크기를 ${josa(sizeLabel(size), "로/으로")} 되돌리기`}
        onClick={() => onResizeFree ? onResizeFree(repo.path, { w: null, h: null }) : onResize(repo.path, size)}>
        <Icon name="tileSize" />{m && <span className="tool-label">크기 되돌리기</span>}
      </button>
    ) : (
      <button key="size" className="icon-btn" aria-label={`타일 크기 바꾸기 (현재 ${sizeLabel(size)})`} data-tip={`타일 크기 바꾸기: 지금 ${sizeLabel(size)} (작게 → 보통 → 크게 → 넓게)`}
        onClick={() => onResize(repo.path, nextSize(size))}>
        <Icon name="tileSize" />{m && <span className="tool-label">타일 크기 바꾸기</span>}
      </button>
    ) }] : []),
    { rank: 0, node: () => (
      <button key="max" className="icon-btn" data-max-toggle aria-label={maxed ? "바둑판으로 복원" : "크게 보기"} data-tip={maxed ? "바둑판으로 돌아가기 (Esc)" : "이 레포만 크게 보기"} onClick={() => onToggleMax(repo.path)}>
        <Icon name={maxed ? "shrink" : "expand"} />
      </button>
    ) },
  ];
  const keptRanks = toolList.map((t) => t.rank).sort((a, b) => a - b).slice(0, shownTools);
  const inlineTools = toolList.filter((t) => keptRanks.includes(t.rank)).map((t) => t.node(false));
  const folded = toolList.filter((t) => !keptRanks.includes(t.rank));
  const foldedTools = folded.map((t) => t.node(true));
  const foldedOn = folded.some((t) => t.on);

  // The height an offscreen tile is packed by until it renders; the header is always one line.
  const chromeH = Math.round(TILE_CHROME * fontScale);

  return (
    <article ref={articleRef} data-path={repo.path} hidden={searchHidden}
      data-span-min={customW || size === "large" || size === "wide" ? colSpan : Math.min(minColSpan, colSpan)}
      data-span-max={customW ? colSpan : gridCols * SUB_COLS}
      style={{
        ["--row-h" as string]: `${ROW}px`,
        ["--graph-w" as string]: `${graphW}px`,
        ...(Number.isFinite(fit.pillPx) ? { ["--pill-max" as string]: `${fit.pillPx}px`, ["--pill-pair-max" as string]: `${fit.pairPx}px` } : {}),
        ...(maxed ? {} : {
          ["--col-span" as string]: colSpan, ["--body-h" as string]: `${bodyH}px`, ["--detail-h" as string]: `${detailOpen ? detailH : 0}px`,
          gridColumn: "var(--pack-col, auto) / span var(--pack-span, var(--col-span))",
          gridRow: `var(--pack-row, auto) / span var(--row-span, ${packSpan(bodyH + chromeH, GRID_GAP)})`,
          containIntrinsicSize: `auto ${bodyH + chromeH - 2}px`,
        }),
      }}
      className={`tile size-${size}${customH ? " sized" : ""}${dense ? " dense" : ""}${graphCapped ? " graph-capped" : ""}${maxed ? " maxed" : ""}${offscreenMark ? " changed" : ""}${seen ? " seen" : ""}`}
      onPointerDown={acknowledge} onKeyDownCapture={acknowledge} onKeyDown={onTileKey}>
      <header className="tile-head">
        <div ref={lineRef} className="tile-line">
          <div className="tile-title">
          {hasGrip && (
            <button className="icon-btn drag-handle" aria-label={`${repo.name} 옮기기`} data-tip="끌어서 순서 바꾸기 · ← → 키로 한 칸씩"
              aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
              onPointerDown={(e) => onDragStart(repo.path, e)}
              onKeyDown={(e) => {
                const dir = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
                if (!dir || !onMove) return;
                e.preventDefault();
                e.stopPropagation();
                onMove(repo.path, dir);
              }}>
              <Icon name="grip" />
            </button>
          )}
          <h2 className="tile-name grow" onDoubleClick={openLabel}
            onMouseDown={(e) => { if (onLabel && e.detail > 1) e.preventDefault(); }}
            title={onLabel ? `${label?.alias ? `${label.alias} (${repo.name})` : repo.name} · 더블클릭해 별칭·이모지 편집` : undefined}>
            {label?.emoji && <span className="tile-emoji" aria-hidden="true">{label.emoji}</span>}
            <span className="trunc">{label?.alias ?? repo.name}</span>
            {label?.alias && <span className="tile-real"><span className="sr"> (실제 이름: </span>{repo.name}<span className="sr">)</span></span>}
          </h2>
          {log?.slow && <span className="slow-dot" title="갱신 중" aria-label="갱신 중" />}
          {log?.error && data && (
            <span className="warn-icon" role="img" aria-label="갱신 실패" title={`마지막 갱신 실패: ${log.error}`}>
              <Icon name="warn" />
            </span>
          )}
          {shownFresh > 0 && (
            <button className="badge" onClick={(e) => { handOff(e.currentTarget); markSeen(); }} data-tip="새 커밋을 확인한 것으로 표시">새 커밋 {shownFresh}</button>
          )}
          </div>
          <div ref={toolsRef} className="tile-tools">
            {dgOn && <DiagramTileButton path={repo.path} name={label?.alias ?? repo.name} wide={dgWide} />}
            {inlineTools.slice(0, -1)}
            {foldedTools.length > 0 && (
              <Overflow className={`icon-btn tile-more${foldedOn ? " on" : ""}`} label="도구 더보기" tip="이 레포의 다른 도구"
                trigger={<Icon name="more" size={16} />}>
                <div className="tile-tools-menu">{foldedTools}</div>
              </Overflow>
            )}
            {inlineTools[inlineTools.length - 1]}
          </div>
        </div>
        <div className="tile-sub" title={repo.path}>
          {branchLabel ? (
            <>
              {/* An empty title keeps the sub line's native path tooltip from stacking on this one. */}
              <button type="button" className="chip-swap chip-jump" title="" aria-label={`${branchLabel}: 현재 브랜치 위치로 이동`} aria-keyshortcuts="h"
                data-tip="현재 브랜치 위치(HEAD)로 이동 · h" onClick={onJumpClick}>
                {chipOut && <span key={`out-${chipOut.key}`} className="branch-chip chip-out" aria-hidden="true">{chipOut.label}</span>}
                <span key={chipFlash} className={`branch-chip${chipFlash ? " flash" : ""}`}>{branchLabel}</span>
              </button>
              {branchFrom && <span className="dim trunc branch-from">← {branchFrom}</span>}
            </>
          ) : (
            <span className="trunc">{repo.path}</span>
          )}
          {!!data?.ahead && <span className="stat" title={`원격보다 커밋 ${data.ahead}개 앞섬 (push 안 함)`}>↑{data.ahead}</span>}
          {!!data?.behind && <span className="stat" title={`원격보다 커밋 ${data.behind}개 뒤처짐 (pull 필요)`}>↓{data.behind}</span>}
          {!!data?.unpushedBranches.length && <span className="no-upstream" title={unpushedTip(data.unpushedBranches, data.branch, data.hasRemote)}>원격 없음</span>}
          {!!data?.stashes && <span className="stash-chip" title={`stash에 보관한 변경 ${data.stashes}개 (git stash list)`}>stash {data.stashes}</span>}
          {!!data?.uncommitted && <span className="stat dirty" title={`커밋되지 않은 변경 ${data.uncommitted}개`}>● {data.uncommitted}</span>}
          {top && <span className="stat dim" title={`마지막 커밋 ${formatFull(top.time)}`}>{formatCommitAgo(top.time, nowMs)}</span>}
          {periodic && <span className="periodic" title="이 레포는 파일 감시를 하지 못해 2분마다 확인합니다">주기 갱신</span>}
          {autoFetchOff && <span className="no-autofetch" title="자동 fetch에서 뺀 레포입니다. 로컬 변경은 그대로 반영되고, fetch 버튼으로 직접 확인할 수 있습니다">자동 fetch 끔</span>}
          {identity && <span className="repo-kind-slot"><span className="repo-kind" tabIndex={0} title="" data-tip={identity.tip}>{identity.label}</span></span>}
        </div>
      </header>

      {dgOn && <DiagramTileJobs path={repo.path} name={label?.alias ?? repo.name} />}

      {labelDraft && (
        <form className="label-bar" aria-label="별칭·이모지 편집"
          onSubmit={(e) => { e.preventDefault(); closeLabel(labelDraft); }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            closeLabel();
          }}>
          <div className="label-fields">
            <label className="sr" htmlFor={`${noteId}-emoji`}>이모지</label>
            <input id={`${noteId}-emoji`} className="path-input label-emoji" value={labelDraft.emoji} placeholder="🙂" data-tip="이모지 (⌃⌘Space로 입력기 열기)"
              onChange={(e) => setLabelDraft({ ...labelDraft, emoji: nextEmoji(labelDraft.emoji, e.target.value) })} />
            <label className="sr" htmlFor={`${noteId}-alias`}>별칭</label>
            <input id={`${noteId}-alias`} className="path-input" value={labelDraft.alias} placeholder={`별칭 (실제 이름: ${repo.name})`} maxLength={60} autoFocus
              onChange={(e) => setLabelDraft({ ...labelDraft, alias: e.target.value })} />
          </div>
          <div className="emoji-grid" role="group" aria-label="자주 쓰는 이모지">
            {EMOJI_PRESETS.map((em) => (
              <button key={em} type="button" className={`emoji-btn${labelDraft.emoji === em ? " on" : ""}`} aria-label={`이모지 ${em}`} aria-pressed={labelDraft.emoji === em}
                onClick={() => setLabelDraft({ ...labelDraft, emoji: labelDraft.emoji === em ? "" : em })}>
                {em}
              </button>
            ))}
          </div>
          <div className="label-actions">
            {(label?.alias || label?.emoji) && <button type="button" className="link-btn" data-tip="별칭과 이모지를 지우고 원래 이름으로" onClick={() => closeLabel(null)}>지우기</button>}
            <span className="grow" />
            <button type="button" className="link-btn" onClick={() => closeLabel()}>취소</button>
            <button type="submit" className="link-btn">저장</button>
          </div>
        </form>
      )}
      {filterDraft !== null && (
        <form className="path-bar" onSubmit={(e) => { e.preventDefault(); applyFilter(); }}>
          <label className="sr" htmlFor={`${noteId}-path`}>경로 필터</label>
          <input id={`${noteId}-path`} ref={filterInput} className="path-input mono" value={filterDraft} placeholder="경로 또는 패턴 (예: src/lib, *.css)"
            onChange={(e) => setFilterDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              e.stopPropagation();
              setFilterDraft(null);
            }} />
          <button type="submit" className="link-btn">적용</button>
          <button type="button" className="link-btn" onClick={() => setFilterDraft(null)}>취소</button>
        </form>
      )}
      {pathFilter && filterDraft === null && (
        <div className="path-bar">
          <Icon name="filter" size={12} />
          <span className="grow trunc">경로 <span className="mono">{pathFilter}</span>{particle(pathFilter, "을/를")} 바꾼 커밋만 표시 중</span>
          {onPathFilter && <button className="link-btn" data-tip="경로 필터를 풀고 모든 커밋 보기" onClick={() => onPathFilter(repo.path, null)}>필터 해제</button>}
        </div>
      )}
      {rewritten && (
        <div className="tile-banner">
          <span className="grow" role="status">히스토리가 다시 쓰였습니다</span>
          <button className="link-btn" onClick={(e) => { handOff(e.currentTarget); setRewritten(false); }}>확인</button>
        </div>
      )}
      {lost && (
        <div className="tile-banner">
          <span className="grow">선택한 커밋이 히스토리에서 사라졌습니다</span>
          <button className="link-btn" onClick={(e) => { handOff(e.currentTarget); setLost(false); }}>닫기</button>
        </div>
      )}

      <div className="grow-row head-row" style={{ gridTemplateColumns: cols }} aria-hidden="true">
        <span className="pl">{graphLabel ? "그래프" : ""}</span>
        <span>설명</span>
        {fit.date && <span>날짜</span>}
        {fit.author && <span>작성자</span>}
        {fit.sha && <span>커밋</span>}
      </div>

      {/* Over the end of the 설명 header cell: it hides no commit and no other column label. */}
      {pendingCount > 0 && (
        <div className="new-pill-wrap" style={{ gridTemplateColumns: cols }}>
          <button className="new-pill" data-tip="맨 위의 새 커밋으로 이동" onClick={jumpToNew}>↑ 새 커밋 {pendingCount}</button>
        </div>
      )}
      <div ref={bodyRef} className="tile-body" onScroll={onScroll} aria-busy={items.length > 0 && !near ? true : undefined} style={maxed ? undefined : { height: "calc(var(--body-h) + var(--detail-h))" }}>
        {!data && log?.error && (
          <div className="tile-fail" role="alert">
            <p className="tile-fail-title">{gitErrorSummary(log.error)}</p>
            <div className="row gap6">
              <button className="btn" onClick={() => onRefresh(repo.path)} disabled={log.loading} data-tip="이 레포의 그래프를 다시 읽기">다시 읽기</button>
              {onTerminal && <button className="btn" onClick={() => onTerminal(repo.path)} data-tip="이 레포 폴더에서 터미널을 열어 직접 확인">터미널 열기</button>}
            </div>
            <details className="tile-fail-raw">
              <summary>git 오류 원문</summary>
              <pre className="error">{log.error}</pre>
            </details>
          </div>
        )}
        {((firstLoad && skeleton) || (items.length > 0 && !near)) && <Skeleton cols={cols} shimmer={firstLoad} />}
        {data && items.length === 0 && <p className="hint pad">{pathFilter ? "이 경로를 바꾼 커밋이 없습니다." : "아직 커밋이 없습니다."}</p>}
        {items.length > 0 && near && <RowWindow view={view} render={renderRows} />}
      </div>

      {/* Mounted empty so screen readers announce the text when it appears. */}
      <div className="head-note-wrap" aria-live="polite" aria-atomic="true">
        {headNote && <span key={headNote.id} className="head-note">{headNote.text}</span>}
      </div>

      {!maxed && onResizeStart && onResizeFree && (
        <>
          <div className="resize-x" role="separator" aria-orientation="vertical" tabIndex={-1}
            aria-label={`${repo.name} 너비`} aria-valuemin={Math.min(minColSpan, colSpan)} aria-valuemax={gridCols * SUB_COLS} aria-valuenow={colSpan}
            aria-valuetext={`${+(colSpan / SUB_COLS).toFixed(2)}열`}
            data-tip="끌어서 너비 조절 · 더블클릭하면 기본 너비 · 키보드: 명령 팔레트의 타일 넓히기/좁히기"
            onPointerDown={(e) => onResizeStart(repo.path, "x", e, { cols: gridCols, span: colSpan, bodyH })}
            onDoubleClick={() => onResizeFree(repo.path, { w: null })}
            onKeyDown={(e) => {
              const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
              if (!dir) return;
              e.preventDefault();
              e.stopPropagation();
              // From the width shown, which the packer may have narrowed or widened from colSpan to fill a strip.
              const from = packedSpan(articleRef.current) ?? colSpan;
              onResizeFree(repo.path, { w: fitSpan(Math.min(gridCols * SUB_COLS, Math.max(minColSpan, from + dir)), gridCols * SUB_COLS, minColSpan, dir) });
            }} />
          <div className="resize-y" role="separator" aria-orientation="horizontal" tabIndex={-1}
            aria-label={`${repo.name} 높이`} aria-valuemin={MIN_BODY} aria-valuemax={MAX_BODY} aria-valuenow={bodyH}
            aria-valuetext={`${bodyH}px`}
            data-tip="끌어서 높이 조절 · 더블클릭하면 기본 높이 · 키보드: 명령 팔레트의 타일 높이기/낮추기"
            onPointerDown={(e) => onResizeStart(repo.path, "y", e, { cols: gridCols, span: colSpan, bodyH })}
            onDoubleClick={() => onResizeFree(repo.path, { h: null })}
            onKeyDown={(e) => {
              const dir = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
              if (!dir) return;
              e.preventDefault();
              e.stopPropagation();
              onResizeFree(repo.path, { h: bodyH + dir * HEIGHT_STEP });
            }} />
          <div className="resize-xy" aria-hidden="true" data-tip="끌어서 크기 조절 · 더블클릭하면 기본 크기"
            onPointerDown={(e) => onResizeStart(repo.path, "xy", e, { cols: gridCols, span: colSpan, bodyH })}
            onDoubleClick={() => onResizeFree(repo.path, { w: null, h: null })} />
        </>
      )}

      {morePop && createPortal(
        <div className="pill-pop" role="tooltip" style={{ left: morePop.left, top: morePop.top, ["--row-h" as string]: `${ROW}px` }}>
          {morePop.pills.map((p) => (
            <span key={p.key} className={`pill pill-${p.kind}${p.isHead ? " head" : ""}`} style={{ ["--c" as string]: morePop.color }}>
              <PillBody p={p} showRemote={showRemote} />
            </span>
          ))}
        </div>,
        document.body,
      )}

      {/* Portaled: .tile uses content-visibility, which would otherwise become the containing block of this fixed menu. */}
      {menu && createPortal(
        <>
          <button className="scrim-clear" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => closeMenu(false)} onContextMenu={(e) => { e.preventDefault(); closeMenu(false); }} />
          <div ref={menuRef} role="menu" aria-label={`${shortSha(menu.sha)} 커밋 메뉴`} className="menu" tabIndex={-1} style={menuPos ?? { left: menu.x, top: menu.y }} onKeyDown={onMenuKey}>
            <div className="menu-head mono">{menu.pill ? `${menu.pill.label} · ${shortSha(menu.sha)}` : `${shortSha(menu.sha)} · ${repo.name}`}</div>
            {menu.pill && (() => {
              const branch = webBranch(menu.pill.label, menu.pill.kind, data?.webRemote);
              const compare = webUrl && onOpenWeb && branch ? branchCompareLink(webUrl, branch, data?.defaultBranch) : null;
              return (
                <>
                  {copyItem("ref", menu.pill.kind === "tag" ? "태그 이름 복사" : "브랜치 이름 복사", menu.pill.label)}
                  {compare && webUrl && (
                    <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { closeMenu(false); onOpenWeb?.(compare, webUrl); }}>
                      {compareLabel(webUrl)}
                    </button>
                  )}
                  <div className="menu-sep" role="separator" />
                </>
              );
            })()}
            {menu.sha !== WORKTREE && copyItem("sha", "커밋 해시 복사", menu.sha)}
            {menu.sha !== WORKTREE && copyItem("short", "짧은 해시 복사", shortSha(menu.sha))}
            {menuCommit && copyItem("subject", "커밋 메시지 복사", menuCommit.subject)}
            {menu.sha !== WORKTREE && webUrl && copyItem("link", "커밋 링크 복사", commitLink(webUrl, menu.sha))}
            {menu.sha !== WORKTREE && webUrl && onOpenWeb && (
              <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { closeMenu(false); onOpenWeb(commitLink(webUrl, menu.sha), webUrl); }}>
                이 커밋을 웹에서 열기
              </button>
            )}
            <button role="menuitem" tabIndex={-1} className="menu-item" disabled={cmpDisabled} aria-describedby={cmpDisabled ? noteId : undefined}
              onClick={() => { setSel({ a: sel.a, b: menu.sha }); closeMenu(); }}>
              선택한 커밋과 비교
            </button>
            {cmpDisabled && <div id={noteId} className="menu-note">먼저 다른 커밋을 선택하세요</div>}
            {!wtCmpDisabled && (
              <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { select({ a: menu.sha, b: WORKTREE }); closeMenu(); }}>
                작업 트리와 비교
              </button>
            )}
            {onTerminal && (
              <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { closeMenu(false); onTerminal(repo.path); }}>
                이 레포에서 터미널 열기
              </button>
            )}
            {onEditor && (
              <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { closeMenu(false); onEditor(repo.path); }}>
                {editorName ?? "에디터"}에서 열기
              </button>
            )}
            {onToggleAutoFetch && (
              <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { closeMenu(); onToggleAutoFetch(repo.path); }}>
                {autoFetchOff ? "자동 fetch에 다시 넣기" : "자동 fetch에서 빼기"}
              </button>
            )}
            {onHide && (
              <button role="menuitem" tabIndex={-1} className="menu-item" onClick={() => { closeMenu(false); onHide(repo.path); }}>
                이 레포 숨기기
              </button>
            )}
          </div>
        </>,
        document.body,
      )}
    </article>
  );
}

const Tile = memo(RepoTileImpl);

export const RepoTile = memo(function RepoTile({ search = null, ...props }: Props) {
  return (
    <SearchHits.Provider value={search}>
      <Tile {...props} />
    </SearchHits.Provider>
  );
});
