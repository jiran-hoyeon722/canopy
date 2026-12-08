import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "./Icon";
import { AccountFooter, limitNotice, UsageStrip } from "./ClaudeUsage";
import { Composer, DiagramLibrary, DiagramReadyHint, EMPTY_DRAFT, GateChecklist, JobRow, type Draft } from "./Diagrams";
import { openDiagram, type DiagramMeta } from "../lib/diagrams";
import { chooseBaseRef, gateStep, kindHint, type FailAction, type JobView } from "../lib/diagramUi";
import type { RepoLabels } from "../lib/alias";
import { inTerminal, type ClaudeLaunch } from "../lib/terminal";
import { useOverlayFocus, type Presence } from "../hooks/usePresence";
import type { ClaudeStatusState } from "../hooks/useClaudeStatus";
import { useClaudeAccount, useClaudeUsage } from "../hooks/useClaudeUsage";
import type { DiagramsState } from "../hooks/useDiagrams";
import type { LogState } from "../hooks/useBoard";
import type { RepoInfo } from "../lib/git";

export interface PickerRepo {
  info: RepoInfo;
  /** Hidden from the board: still listed, muted. */
  hidden: boolean;
}

interface PageProps {
  repos: PickerRepo[];
  labels: RepoLabels;
  logs: Record<string, LogState | undefined>;
  claude: ClaudeStatusState;
  diagrams: DiagramsState;
  selected: string | null;
  onSelect: (path: string) => void;
  recent: string[];
  onCreated: (path: string) => void;
  /** Requests being written, per repo: kept by the app so closing the page (Esc) loses none. */
  drafts: Record<string, Draft | undefined>;
  onDraft: (path: string, draft: Draft) => void;
  /** Bumped to move focus to the request box (⌘K "다이어그램 만들기: <repo>"). */
  focusComposer: number;
  hintSeen: boolean;
  onHintSeen: () => void;
  onTerminal: (path: string | null, launch: ClaudeLaunch) => void;
  onSettings: () => void;
  onError: (text: string) => void;
  onClose: () => void;
  /** Another page (환경설정) is open over this one: it answers the keys. */
  covered: boolean;
  /** A dialog (⌘K) is open over the page: its keys are the dialog's. */
  paused?: boolean;
  closing?: boolean;
  exitProps?: Presence<unknown>["exitProps"];
}

// The folder the repo sits in, which tells same-named checkouts apart; the full path is in the tooltip.
const parentOf = (p: string) => p.replace(/\/[^/]*$/, "");
export const tildePath = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");
export const shortPath = (p: string) => {
  const parts = tildePath(p).split("/");
  return parts.length > 3 ? `…/${parts.slice(-3, -1).join("/")}` : parts.slice(0, -1).join("/") || "/";
};

const identity = ({ kind, linkedTo }: RepoInfo) => {
  if (kind === "repo" || !linkedTo) return null;
  const host = linkedTo.split(/[\\/]/).filter(Boolean).pop() ?? linkedTo;
  return kind === "submodule" ? { label: "서브모듈", tip: `${host} 저장소에 포함된 서브모듈 사본입니다` } : { label: "worktree", tip: `${host}의 linked worktree입니다` };
};

/** Recently used first (in that order), then the rest by name, hidden ones last; a query filters by name, alias or path. */
export function orderRepos(repos: PickerRepo[], labels: RepoLabels, recent: string[], query: string): { recent: PickerRepo[]; rest: PickerRepo[] } {
  const q = query.trim().toLowerCase();
  const name = (r: PickerRepo) => labels[r.info.path]?.alias ?? r.info.name;
  const hits = q
    ? repos.filter((r) => [r.info.name, labels[r.info.path]?.alias ?? "", r.info.path].some((s) => s.toLowerCase().includes(q)))
    : repos;
  const byName = (a: PickerRepo, b: PickerRepo) => Number(a.hidden) - Number(b.hidden) || name(a).localeCompare(name(b));
  if (q) return { recent: [], rest: [...hits].sort(byName) };
  const at = new Map(recent.map((p, i) => [p, i]));
  return {
    recent: hits.filter((r) => at.has(r.info.path)).sort((a, b) => at.get(a.info.path)! - at.get(b.info.path)!),
    rest: hits.filter((r) => !at.has(r.info.path)).sort(byName),
  };
}

/** A full-window page in place of the board: pick a registered repo on the left, make and manage its diagrams on the right. */
export function DiagramPage(props: PageProps) {
  const { repos, labels, logs, claude, diagrams, selected, onSelect, recent, onCreated, drafts, onDraft, focusComposer, hintSeen, onHintSeen, onTerminal, onSettings, onError, onClose, covered, paused = false, closing = false, exitProps } = props;
  const pageRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const listId = useId();
  const step = gateStep(claude.status);
  const ready = step === "ready";
  const repo = repos.find((r) => r.info.path === selected) ?? null;
  const path = repo?.info.path ?? null;
  const nameOf = (p: string) => {
    const r = repos.find((x) => x.info.path === p);
    return r ? (labels[p]?.alias ?? r.info.name) : p.split("/").pop() ?? p;
  };
  const fingerprintOf = (p: string) => logs[p]?.data?.fingerprint ?? "";
  const accountState = useClaudeAccount(claude.status?.checkedAt);
  // 다시 확인 re-runs the status check: one `claude auth status` refreshes the checklist, the probe button and (through
  // checkedAt) the footer together.
  const account = { ...accountState, checking: claude.checking, recheck: claude.recheck };
  const usage = useClaudeUsage(diagrams.jobs);
  const strip = <UsageStrip state={usage} diagrams={diagrams.list} step={step} />;
  const limited = limitNotice(usage.usage);

  const [query, setQuery] = useState("");
  const { recent: recentRows, rest } = useMemo(() => orderRepos(repos, labels, recent, query), [repos, labels, recent, query]);
  const rows = useMemo(() => [...recentRows, ...rest], [recentRows, rest]);
  // The cursor is a repo, not a row number, so it stays on it when the list reorders (a repo moving into 최근 사용).
  // None: the first match while searching, else the picked repo.
  const [cursorPath, setCursorPath] = useState<string | null>(selected);
  const atPath = rows.findIndex((r) => r.info.path === cursorPath);
  const at = atPath >= 0 ? atPath : query ? 0 : Math.max(0, rows.findIndex((r) => r.info.path === selected));
  const setCursor = (i: number) => setCursorPath(rows[i]?.info.path ?? null);
  // The folder most repos sit in goes unsaid: a row names its folder only when it is somewhere else (a submodule, a second root).
  const mainRoot = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of repos) n.set(parentOf(r.info.path), (n.get(parentOf(r.info.path)) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  }, [repos]);

  const draft = (path && drafts[path]) || EMPTY_DRAFT;
  const latest = useRef({ query, onClose, covered, paused });
  latest.current = { query, onClose, covered, paused };

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of diagrams.list) m.set(d.repoPath, (m.get(d.repoPath) ?? 0) + 1);
    return m;
  }, [diagrams.list]);
  const busyPaths = useMemo(() => new Set(diagrams.jobs.filter((j) => j.state === "queued" || j.state === "running").map((j) => j.repoPath)), [diagrams.jobs]);

  // Now if the box is there, and again next frame for one a repo switch is about to mount.
  const areaFrame = useRef(0);
  const focusArea = () => {
    areaRef.current?.focus();
    cancelAnimationFrame(areaFrame.current);
    areaFrame.current = requestAnimationFrame(() => areaRef.current?.focus());
  };

  const reopened = useRef(false);
  useOverlayFocus(closing, pageRef, () => {
    if (reopened.current) setQuery("");
    reopened.current = true;
    // A frame still pending from before a close (reopened mid-exit) must not pull focus back to the request box.
    cancelAnimationFrame(areaFrame.current);
    if (focusComposer && path && ready) focusArea();
    else searchRef.current?.focus();
  });
  // A bump while the page is already open (⌘K over it); at mount the enter callback above has it.
  const seenFocus = useRef(focusComposer);
  useEffect(() => {
    if (focusComposer === seenFocus.current) return;
    seenFocus.current = focusComposer;
    if (focusComposer && !closing) focusArea();
  }, [focusComposer]);

  // Logging in happens in the app's own terminal, which no window focus follows: opening the page asks again.
  useEffect(() => {
    if (!ready) claude.recheck();
  }, []);

  // The list's cursor follows a repo picked from elsewhere (⌘K, the toolbar chip).
  useEffect(() => {
    if (path) setCursorPath(path);
  }, [path]);

  // Esc goes back to the board unless something inside (the branch list, a menu, a rename) took it first; ⌘F finds a repo.
  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (latest.current.covered || latest.current.paused || e.defaultPrevented || e.isComposing || inTerminal(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") latest.current.onClose();
      else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closing]);

  const cursorKey = `${at}:${rows[at]?.info.path ?? ""}`;
  useEffect(() => {
    document.getElementById(`${listId}-${at}`)?.scrollIntoView?.({ block: "nearest" });
  }, [cursorKey, listId]);

  // Picking ends the search, so the whole list is back with the pick marked in it.
  const choose = (p: string) => {
    onSelect(p);
    setCursorPath(p);
    setQuery("");
    if (ready) focusArea();
  };

  const onListKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length) setCursor((at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === "Home" && e.currentTarget.getAttribute("role") === "listbox") {
      e.preventDefault();
      setCursor(0);
    } else if (e.key === "End" && e.currentTarget.getAttribute("role") === "listbox") {
      e.preventDefault();
      setCursor(rows.length - 1);
    } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      if (rows[at]) choose(rows[at].info.path);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };

  const view = (id: string) => {
    openDiagram(id).catch((e) => onError(`다이어그램을 열지 못했습니다: ${String(e)}`));
  };
  const redo = (d: DiagramMeta) => {
    diagrams.create({ repoPath: d.repoPath, request: d.request, kind: kindHint(d.kind), baseRef: d.baseRef }).catch((e) => onError(`다시 만들지 못했습니다: ${String(e)}`));
  };
  const onAction = (job: JobView, action: FailAction) => {
    if (action === "login") return onTerminal(job.repoPath, { kind: "login" });
    // Retrying or editing waits for the checklist above: no new job while Claude Code is not ready.
    if (!ready) return;
    diagrams.dismiss(job.jobId);
    if (action === "retry") {
      const req = { repoPath: job.repoPath, request: job.request, kind: job.kind ?? "auto", baseRef: job.baseRef ?? chooseBaseRef(logs[job.repoPath]?.data) };
      diagrams.create(req).catch((e) => onError(`다시 만들지 못했습니다: ${String(e)}`));
    } else {
      onSelect(job.repoPath);
      onDraft(job.repoPath, { text: job.request, kind: job.kind ?? "auto", baseRef: job.baseRef ?? null });
      focusArea();
    }
  };

  const mine = path ? diagrams.jobs.filter((j) => j.repoPath === path) : [];
  const elsewhere = diagrams.jobs.filter((j) => j.repoPath !== path && j.repoPath && (j.state === "queued" || j.state === "running"));
  const otherRepos = [...new Set(elsewhere.map((j) => j.repoPath))];
  const log = path ? logs[path]?.data : undefined;
  const ident = repo ? identity(repo.info) : null;
  const label = path ? labels[path] : undefined;

  const option = (r: PickerRepo, i: number) => {
    const p = r.info.path;
    const l = labels[p];
    const n = counts.get(p) ?? 0;
    const id = identity(r.info);
    const away = parentOf(p) !== mainRoot;
    const sub = away || id || r.hidden;
    return (
      <li key={p} id={`${listId}-${i}`} role="option" aria-selected={p === selected}
        data-tip={`${l?.alias ? `${l.alias} (${r.info.name})` : r.info.name}\n${tildePath(p)}`}
        className={`dgp-repo${i === at ? " cursor" : ""}${r.hidden ? " muted" : ""}`}
        onMouseDown={(e) => e.preventDefault()} onMouseMove={() => i !== at && setCursor(i)} onClick={() => choose(p)}>
        <span className="dgp-repo-line">
          {l?.emoji && <span className="dgp-emoji" aria-hidden="true">{l.emoji}</span>}
          <span className="dgp-repo-name trunc">{l?.alias ?? r.info.name}</span>
          {l?.alias && <span className="dgp-repo-real trunc">{r.info.name}</span>}
          {busyPaths.has(p) && <Icon name="arc" size={12} className="spin dg-accent dgp-busy" />}
          {n > 0 && <span className="dgp-repo-count" aria-label={`다이어그램 ${n}개`}>{n}</span>}
        </span>
        {sub && (
          <span className="dgp-repo-sub">
            {away && <span className="trunc">{shortPath(p)}</span>}
            {id && <span className="repo-kind">{id.label}</span>}
            {r.hidden && <span className="dgp-hidden">숨김</span>}
          </span>
        )}
      </li>
    );
  };

  const recentCount = recentRows.length;

  return (
    <div ref={pageRef} className={`settings-page dg-page${closing ? " closing" : ""}`} role="region" aria-labelledby={titleId}
      inert={closing || covered} aria-hidden={closing || undefined} {...exitProps}>
      <aside className="set-side dgp-side">
        <div className="set-side-top">
          <button className="set-back" onClick={onClose} data-tip="보드로 돌아가기 (Esc)"><Icon name="back" size={16} />보드로 돌아가기</button>
        </div>
        <div className="set-search">
          <Icon name="search" size={16} className="set-search-icon" />
          <input
            ref={searchRef} type="text" placeholder="저장소 찾기" aria-label="저장소 찾기 (이름·별칭·경로)" spellCheck={false} autoComplete="off"
            role="combobox" aria-expanded={rows.length > 0} aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={rows[at] ? `${listId}-${at}` : undefined}
            value={query} onChange={(e) => { setQuery(e.target.value); setCursorPath(null); }} onKeyDown={onListKey}
          />
          {query ? (
            <button className="icon-btn sm set-search-clear" aria-label="검색어 지우기" data-tip="검색어 지우기 (Esc)"
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}><Icon name="close" size={12} /></button>
          ) : <span className="kbd set-search-kbd" aria-hidden="true">⌘F</span>}
        </div>
        <div className="set-side-scroll dgp-side-scroll">
          {rows.length ? (
            <ul id={listId} role="listbox" aria-label="저장소" tabIndex={-1} className="dgp-repos" onKeyDown={onListKey}>
              {recentCount > 0 && <li role="presentation" className="set-nav-label dgp-group">최근 사용</li>}
              {recentRows.map((r, i) => option(r, i))}
              {recentCount > 0 && rest.length > 0 && <li role="presentation" className="set-nav-label dgp-group">모든 저장소</li>}
              {rest.map((r, i) => option(r, recentCount + i))}
            </ul>
          ) : (
            <p role="status" className="set-results-none">{repos.length ? `‘${query.trim()}’와 일치하는 저장소가 없습니다` : "등록한 저장소가 없습니다"}</p>
          )}
        </div>
        <AccountFooter state={account} step={step} onTerminal={() => onTerminal(path, { kind: "login" })} />
      </aside>

      <div className="set-main">
        <header className="set-head">
          <nav aria-label="위치" className="set-crumbs">
            <span id={titleId} className={path ? "dim" : undefined}>다이어그램</span>
            {path && <><span className="dim" aria-hidden="true">/</span><span aria-current="page" className="trunc">{nameOf(path)}</span></>}
          </nav>
          <button className="icon-btn push" aria-label="다이어그램 페이지 닫기" data-tip="보드로 돌아가기 (Esc)" onClick={onClose}><Icon name="close" size={16} /></button>
        </header>
        <div className="set-body">
          <div className="dgp-inner">
            {!path ? (
              <>
              {strip}
              <div className="dgp-none">
                <Icon name="diagram" size={28} className="dg-accent" />
                <h2>왼쪽에서 저장소를 고르세요</h2>
                <p>고른 저장소의 코드를 이 Mac의 Claude Code가 읽고 흐름·호출 순서·구조를 그려 둡니다.</p>
              </div>
              </>
            ) : (
              <>
                <header className="dgp-repo-head">
                  <h2>{label?.emoji && <span aria-hidden="true">{label.emoji} </span>}{nameOf(path)}{label?.alias && <span className="dgp-repo-real">{repo!.info.name}</span>}</h2>
                  <div className="dgp-repo-meta">
                    <span className="trunc mono" data-tip={path}>{tildePath(path)}</span>
                    {log?.branch && <span className="branch-chip">{log.branch}</span>}
                    {ident && <span className="repo-kind" tabIndex={0} data-tip={ident.tip}>{ident.label}</span>}
                    {repo!.hidden && <span className="dgp-hidden" data-tip="보드에서 숨긴 저장소입니다 (환경설정 › 숨긴 레포)">숨김</span>}
                  </div>
                </header>

                {strip}
                {ready && limited && <p className="dg-limit-note" role="status"><Icon name="warn" size={13} />{limited}</p>}
                {ready ? (
                  <Composer key={path} repo={path} name={nameOf(path)} log={log} diagrams={diagrams} fingerprintOf={fingerprintOf}
                    draft={draft} onDraft={(d) => onDraft(path, d)} areaRef={areaRef} onOpen={view}
                    note={!hintSeen ? <DiagramReadyHint onDismiss={onHintSeen} /> : undefined}
                    onCreated={(p) => { onDraft(p, EMPTY_DRAFT); onCreated(p); }} />
                ) : (
                  <GateChecklist step={step} claude={claude} onLogin={() => onTerminal(path, { kind: "login" })} onSettings={onSettings} />
                )}

                {(mine.length > 0 || otherRepos.length > 0) && (
                  <section className="dgp-jobs" aria-label="진행 중인 작업">
                    {mine.length > 0 && (
                      <ul className="dg-jobs">
                        {mine.map((j) => (
                          <JobRow key={j.jobId} job={j} name={nameOf(j.repoPath)} locked={!ready} onCancel={diagrams.cancel} onDismiss={diagrams.dismiss} onAction={onAction} onView={view} />
                        ))}
                      </ul>
                    )}
                    {otherRepos.length > 0 && (
                      <p className="dgp-elsewhere">
                        <Icon name="arc" size={12} className="spin dg-accent" />
                        <span>다른 저장소에서 만드는 중:</span>
                        {otherRepos.map((p) => <button key={p} className="link-btn" onClick={() => choose(p)}>{nameOf(p)}</button>)}
                      </p>
                    )}
                  </section>
                )}

                <DiagramLibrary repo={path} diagrams={diagrams} fingerprint={fingerprintOf(path)} locked={!ready} onOpen={view} onRedo={redo}
                  onRefine={(d) => onTerminal(d.repoPath, { kind: "refine", id: d.id })} onError={onError} />
              </>
            )}
            {!path && otherRepos.length > 0 && (
              <p className="dgp-elsewhere center">
                <Icon name="arc" size={12} className="spin dg-accent" />
                <span>만드는 중:</span>
                {otherRepos.map((p) => <button key={p} className="link-btn" onClick={() => choose(p)}>{nameOf(p)}</button>)}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
