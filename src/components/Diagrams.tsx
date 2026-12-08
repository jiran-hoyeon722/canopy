import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "./Icon";
import { CLAUDE_INSTALL_COMMAND, CLAUDE_SETUP_URL } from "../lib/claude";
import { DIAGRAM_KINDS, openDiagram, revealDiagram, type DiagramKindHint, type DiagramMeta } from "../lib/diagrams";
import {
  canCreate, chooseBaseRef, chipLabel, activeJobs, failureCopy, findSimilar, formatDay, formatDuration, formatElapsed, freshness, gateStep, isOcRepo,
  kindHint, kindLabel, KIND_LABELS, refOptions, STAGES, SUGGESTIONS, type GateStep, type JobView,
} from "../lib/diagramUi";
import type { ClaudeStatusState } from "../hooks/useClaudeStatus";
import type { DiagramsState } from "../hooks/useDiagrams";
import type { LogState } from "../hooks/useBoard";
import type { RepoInfo } from "../lib/git";
import type { ClaudeLaunch } from "../lib/terminal";

export interface DiagramPrefill {
  text?: string;
  kind?: DiagramKindHint;
  baseRef?: string;
}

/** What the board, the toolbar and ⌘K reach the diagram panels through. */
export interface DiagramApi {
  step: GateStep;
  count: (path: string) => number;
  jobsFor: (path: string) => JobView[];
  openFor: string | null | undefined;
  /** The tile's button (or the toolbar's, with no repo): the setup checklist, the list, or the create panel. */
  toggle: (path: string | null, anchor: HTMLElement) => void;
  /** Straight to the create panel, from ⌘K or a failed run. */
  openCreate: (path: string | null, prefill?: DiagramPrefill) => void;
  cancel: (jobId: string) => void;
  dismiss: (jobId: string) => void;
  retry: (job: JobView) => void;
  login: (path: string | null) => void;
  view: (id: string) => void;
}

const Ctx = createContext<DiagramApi | null>(null);
// Static (on or off) so a tile can make room for its button without re-rendering on every job event.
export const DiagramsOn = createContext(false);

export const useDiagramApi = () => useContext(Ctx);

const RECENT_MAX = 5;

const tileButton = (path: string) => [...document.querySelectorAll<HTMLElement>("[data-path]")].find((t) => t.dataset.path === path)?.querySelector<HTMLElement>("[data-diagram-btn]") ?? null;
const globalButton = () => document.querySelector<HTMLElement>("[data-diagram-global]");

interface Pop {
  mode: "gate" | "create" | "list";
  repo: string | null;
  anchor: HTMLElement | null;
  prefill?: DiagramPrefill;
}

interface ProviderProps {
  claude: ClaudeStatusState;
  diagrams: DiagramsState;
  repos: RepoInfo[];
  logs: Record<string, LogState | undefined>;
  repoName: (path: string) => string;
  onTerminal: (path: string | null, launch: ClaudeLaunch) => void;
  onSettings: () => void;
  onError: (text: string) => void;
  recent: string[];
  onRecent: (paths: string[]) => void;
  apiRef?: { current: DiagramApi | null };
  children: ReactNode;
}

export function DiagramProvider({ claude, diagrams, repos, logs, repoName, onTerminal, onSettings, onError, recent, onRecent, apiRef, children }: ProviderProps) {
  const step = gateStep(claude.status);
  const [pop, setPop] = useState<Pop | null>(null);
  const popRef = useRef(pop);
  popRef.current = pop;

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of diagrams.list) m.set(d.repoPath, (m.get(d.repoPath) ?? 0) + 1);
    return m;
  }, [diagrams.list]);

  const close = useCallback((refocus: boolean) => {
    const anchor = popRef.current?.anchor;
    setPop(null);
    if (refocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
  }, []);

  const view = useCallback((id: string) => {
    openDiagram(id).catch((e) => onError(`다이어그램을 열지 못했습니다: ${String(e)}`));
  }, [onError]);

  const openCreate = useCallback((path: string | null, prefill?: DiagramPrefill) => {
    const anchor = (path && tileButton(path)) || globalButton();
    setPop({ mode: step === "ready" ? "create" : "gate", repo: path, anchor, prefill });
  }, [step]);

  const toggle = useCallback((path: string | null, anchor: HTMLElement) => {
    const cur = popRef.current;
    if (cur && cur.anchor === anchor) return close(true);
    const mode = step !== "ready" ? "gate" : path && (counts.get(path) ?? 0) > 0 ? "list" : "create";
    setPop({ mode, repo: path, anchor });
  }, [step, counts, close]);

  // The checklist re-checks as it opens: logging in happens in the app's own terminal, which no window focus follows.
  const gateOpen = pop?.mode === "gate";
  useEffect(() => {
    if (gateOpen) claude.recheck();
  }, [gateOpen]);
  // Finishing the last step turns the open checklist into what the button opens when ready.
  useEffect(() => {
    if (step !== "ready" || popRef.current?.mode !== "gate") return;
    setPop((p) => p && { ...p, mode: p.repo && (counts.get(p.repo) ?? 0) > 0 && !p.prefill ? "list" : "create" });
  }, [step]);

  const login = useCallback((path: string | null) => {
    close(false);
    onTerminal(path, { kind: "login" });
  }, [close, onTerminal]);

  const retry = useCallback((job: JobView) => {
    diagrams.dismiss(job.jobId);
    const req = { repoPath: job.repoPath, request: job.request, kind: job.kind ?? "auto", baseRef: job.baseRef ?? chooseBaseRef(logs[job.repoPath]?.data) };
    diagrams.create(req).catch((e) => onError(`다시 만들지 못했습니다: ${String(e)}`));
  }, [diagrams, logs, onError]);

  const jobsFor = useCallback((path: string) => diagrams.jobs.filter((j) => j.repoPath === path), [diagrams.jobs]);

  const api = useMemo<DiagramApi>(() => ({
    step, count: (p) => counts.get(p) ?? 0, jobsFor, openFor: pop ? pop.repo : undefined, toggle, openCreate,
    cancel: diagrams.cancel, dismiss: diagrams.dismiss, retry, login, view,
  }), [step, counts, jobsFor, pop, toggle, openCreate, diagrams.cancel, diagrams.dismiss, retry, login, view]);
  if (apiRef) apiRef.current = api;

  const remember = (path: string) => onRecent([path, ...recent.filter((p) => p !== path)].slice(0, RECENT_MAX));

  return (
    <Ctx.Provider value={api}>
      <DiagramsOn.Provider value={true}>
        {children}
        {pop && (
          <Anchored key={`${pop.mode}:${pop.repo ?? ""}`} anchor={pop.anchor} width={pop.mode === "create" ? 456 : pop.mode === "list" ? 420 : 360}
            role={pop.mode === "list" ? "menu" : "dialog"}
            label={pop.mode === "gate" ? "다이어그램 준비" : pop.mode === "list" ? `${pop.repo ? repoName(pop.repo) : ""} 다이어그램` : `${pop.repo ? `${repoName(pop.repo)} ` : ""}다이어그램 만들기`}
            onClose={close}>
            {pop.mode === "gate" && <GatePanel step={step} claude={claude} onLogin={() => login(pop.repo)} onSettings={() => { close(false); onSettings(); }} />}
            {pop.mode === "list" && pop.repo && (
              <ListPanel repo={pop.repo} diagrams={diagrams} fingerprint={logs[pop.repo]?.data?.fingerprint ?? ""}
                onOpen={(id) => { close(false); view(id); }}
                onNew={() => setPop({ ...pop, mode: "create" })}
                onRefine={(d) => { close(false); onTerminal(d.repoPath, { kind: "refine", id: d.id }); }}
                onRedo={(d) => {
                  close(true);
                  diagrams.create({ repoPath: d.repoPath, request: d.request, kind: kindHint(d.kind), baseRef: d.baseRef }).catch((e) => onError(`다시 만들지 못했습니다: ${String(e)}`));
                }}
                onError={onError} />
            )}
            {pop.mode === "create" && (
              <CreatePanel initialRepo={pop.repo} prefill={pop.prefill} repos={repos} logs={logs} repoName={repoName} recent={recent} diagrams={diagrams}
                onOpen={(id) => { close(false); view(id); }}
                onCreated={(path) => { remember(path); close(true); }} />
            )}
          </Anchored>
        )}
      </DiagramsOn.Provider>
    </Ctx.Provider>
  );
}

// ---------- anchored panel ----------

const focusables = (el: HTMLElement | null) =>
  [...(el?.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled), input:not(:disabled), [tabindex='0']") ?? [])].filter((n) => !n.closest("[hidden]"));

// Fixed under the button it belongs to (above it when there is no room below), following it while the board scrolls.
// Focus stays inside until it closes; Esc or a click outside closes it and hands focus back to the button.
function Anchored({ anchor, width, role, label, onClose, children }: { anchor: HTMLElement | null; width: number; role: "dialog" | "menu"; label: string; onClose: (refocus: boolean) => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; arrow: number; above: boolean } | null>(null);

  const place = useCallback(() => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(width, vw - 16);
    const h = panel.current?.offsetHeight ?? 0;
    if (!anchor?.isConnected) return setPos({ left: Math.round((vw - w) / 2), top: 72, arrow: -100, above: false });
    const r = anchor.getBoundingClientRect();
    const center = r.left + r.width / 2;
    const left = Math.round(Math.max(8, Math.min(center - w * 0.62, vw - w - 8)));
    const above = r.bottom + 8 + h > vh - 8 && r.top - 8 - h > 8;
    // With room on neither side it stays whole on screen, over its button if need be.
    const top = above ? r.top - 8 - h : Math.max(8, Math.min(r.bottom + 8, vh - h - 8));
    setPos({ left, top: Math.round(top), arrow: top === r.bottom + 8 || above ? Math.round(center - left) : -100, above });
  }, [anchor, width]);

  useLayoutEffect(() => {
    anchor?.scrollIntoView?.({ block: "nearest" });
  }, [anchor]);
  useLayoutEffect(place, [place]);
  useEffect(() => {
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    window.addEventListener("scroll", later, true);
    window.addEventListener("resize", later);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    if (panel.current) ro?.observe(panel.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", later, true);
      window.removeEventListener("resize", later);
      ro?.disconnect();
    };
  }, [place]);

  const placed = !!pos;
  useLayoutEffect(() => {
    if (!placed) return;
    const el = panel.current;
    const first = el?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el)[0];
    first?.focus({ preventScroll: true });
  }, [placed]);

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // The board's own shortcuts (Esc to unmaximize, ? for help, j/k) must not see keys typed here.
    e.stopPropagation();
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      onClose(true);
    } else if (e.key === "Tab") {
      const list = focusables(panel.current);
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && i === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
    }
  };

  return createPortal(
    <>
      <button className="scrim-clear" aria-label={`${label} 닫기`} tabIndex={-1} onClick={() => onClose(false)} />
      <div ref={panel} role={role} aria-label={label} aria-modal={role === "dialog" ? true : undefined} className={`dg-pop${pos?.above ? " above" : ""}`}
        style={pos ? { left: pos.left, top: pos.top, width: Math.min(width, window.innerWidth - 16) } : { visibility: "hidden", width }} onKeyDown={onKey}>
        {pos && pos.arrow > 12 && pos.arrow < width - 12 && <span className="dg-arrow" style={{ left: pos.arrow - 5 }} aria-hidden="true" />}
        {children}
      </div>
    </>,
    document.body,
  );
}

// ---------- setup checklist ----------

const GATE_STEPS: { id: Exclude<GateStep, "checking" | "ready">; title: string; body: string; action: string }[] = [
  { id: "cli", title: "Claude Code 설치", body: "터미널에 아래 명령을 붙여 넣어 설치하세요.", action: "설치 가이드 열기" },
  { id: "login", title: "Claude 계정 로그인", body: "Canopy 안의 터미널에서 claude를 열고 안내에 따라 로그인합니다.", action: "터미널에서 로그인" },
  { id: "skill", title: "다이어그램 스킬", body: "Archify 스킬이 ~/.claude/skills에 있어야 합니다.", action: "설치 안내 열기" },
];
const GATE_TITLES: Record<GateStep, string> = {
  checking: "Claude Code 상태를 확인하는 중…", cli: "Claude Code가 필요합니다", login: "Claude Code에 로그인해 주세요", skill: "다이어그램 스킬이 필요합니다", ready: "다이어그램을 만들 수 있습니다",
};

function GatePanel({ step, claude, onLogin, onSettings }: { step: GateStep; claude: ClaudeStatusState; onLogin: () => void; onSettings: () => void }) {
  const [copied, setCopied] = useState(false);
  const at = GATE_STEPS.findIndex((s) => s.id === step);
  const copy = () => {
    navigator.clipboard?.writeText(CLAUDE_INSTALL_COMMAND).then(() => setCopied(true), () => {});
  };
  const act = (id: string) => {
    if (id === "cli") openUrl(CLAUDE_SETUP_URL).catch(() => {});
    else if (id === "login") onLogin();
    else onSettings();
  };
  return (
    <div className="dg-gate">
      <div className="dg-head">
        <div className="dg-title">{GATE_TITLES[step]}</div>
        <div className="dg-sub">다이어그램은 이 Mac의 Claude Code가 그립니다. 남은 단계를 마치면 바로 쓸 수 있습니다.</div>
      </div>
      <ol className="dg-steps">
        {GATE_STEPS.map((s, i) => {
          const done = at < 0 ? step === "ready" : i < at;
          const current = i === at;
          return (
            <li key={s.id} className={`dg-step${done ? " done" : current ? " current" : ""}`} aria-current={current ? "step" : undefined}>
              <span className="dg-dot" aria-hidden="true">{done ? <Icon name="check" size={10} /> : i + 1}</span>
              <div className="dg-step-body">
                <div className="dg-step-line">
                  <span className="dg-step-title">{s.title}<span className="sr">{done ? " (완료)" : current ? " (지금 할 단계)" : " (대기)"}</span></span>
                  {done && s.id === "cli" && claude.status?.cli.version && <span className="dg-meta">{claude.status.cli.version}</span>}
                </div>
                {current && (
                  <>
                    <p className="dg-step-text">{s.body}</p>
                    {s.id === "cli" && (
                      <div className="dg-cmd">
                        <code>{CLAUDE_INSTALL_COMMAND}</code>
                        <button className="btn sm" onClick={copy} aria-label="설치 명령 복사">{copied ? "복사됨" : "복사"}</button>
                      </div>
                    )}
                    <div><button className="btn sm primary" data-autofocus onClick={() => act(s.id)}>{s.action}</button></div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="dg-foot">
        <span className="dg-meta">창으로 돌아오면 자동으로 다시 확인합니다</span>
        <button className="btn sm" disabled={claude.checking} onClick={claude.recheck}>{claude.checking ? "확인 중…" : "지금 확인"}</button>
      </div>
    </div>
  );
}

// ---------- create panel ----------

interface CreateProps {
  initialRepo: string | null;
  prefill?: DiagramPrefill;
  repos: RepoInfo[];
  logs: Record<string, LogState | undefined>;
  repoName: (path: string) => string;
  recent: string[];
  diagrams: DiagramsState;
  onOpen: (id: string) => void;
  onCreated: (path: string) => void;
}

// The folder the repo sits in, which tells same-named checkouts apart; the full path is in the title.
const shortPath = (p: string) => {
  const parts = p.replace(/^\/Users\/[^/]+/, "~").split("/");
  return parts.length > 3 ? `…/${parts.slice(-3, -1).join("/")}` : parts.slice(0, -1).join("/") || "/";
};

function CreatePanel({ initialRepo, prefill, repos, logs, repoName, recent, diagrams, onOpen, onCreated }: CreateProps) {
  const id = useId();
  const [repo, setRepo] = useState<string | null>(initialRepo);
  const [text, setText] = useState(prefill?.text ?? "");
  const [kind, setKind] = useState<DiagramKindHint>(prefill?.kind ?? "auto");
  const log = repo ? logs[repo]?.data : undefined;
  const [refPick, setRefPick] = useState<string | null>(prefill?.baseRef ?? null);
  const baseRef = refPick ?? chooseBaseRef(log);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const name = repo ? repoName(repo) : null;
  const similar = useMemo(() => findSimilar(text, diagrams.list, repo), [text, diagrams.list, repo]);
  const ok = canCreate(repo, text) && !busy;

  const pickRepo = (p: string) => {
    if (p !== repo) setRefPick(null);
    setRepo(p);
    requestAnimationFrame(() => area.current?.focus());
  };

  const submit = async () => {
    if (!ok || !repo) return;
    setBusy(true);
    setError(null);
    try {
      await diagrams.create({ repoPath: repo, request: text.trim(), kind, baseRef });
      onCreated(repo);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <form className="dg-create" onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void submit();
        }
      }}>
      <div className="dg-create-body">
        <RepoPicker repo={repo} repos={repos} recent={recent} repoName={repoName} onPick={pickRepo} autoFocus={!initialRepo} />
        <label htmlFor={`${id}-req`} className="dg-title">{name ? `${name}에서 무엇을 그릴까요?` : "무엇을 그릴까요?"}</label>
        <textarea id={`${id}-req`} ref={area} className="dg-textarea" rows={3} value={text} placeholder="예: 로그인부터 첫 화면까지 흐름" maxLength={2000}
          data-autofocus={initialRepo ? "" : undefined} onChange={(e) => setText(e.target.value)} />
        <div className="dg-kinds" role="group" aria-label="다이어그램 종류 (선택)">
          {DIAGRAM_KINDS.map((k) => (
            <button key={k} type="button" className={`chip dg-kind${kind === k ? " on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABELS[k]}</button>
          ))}
        </div>
      </div>

      {!text.trim() && (
        <div className="dg-suggest">
          <div className="dg-meta">이런 요청이 잘 됩니다</div>
          {SUGGESTIONS.map((s) => (
            <button key={s.text} type="button" className="dg-suggest-item" onClick={() => { setText(s.text); setKind(s.kind); area.current?.focus(); }}>
              <span>{s.text}</span><span className="dg-meta">{KIND_LABELS[s.kind]}</span>
            </button>
          ))}
        </div>
      )}

      {similar && (
        <div className="dg-similar" role="status">
          <div className="dg-meta">비슷한 다이어그램이 이미 있습니다</div>
          <div className="dg-similar-row">
            <div className="dg-similar-text">
              <span className="dg-similar-title">{similar.title}</span>
              <span className="dg-meta">{formatDay(similar.createdAt)} · <Fresh d={similar} diagrams={diagrams} fingerprint={logs[similar.repoPath]?.data?.fingerprint ?? ""} /></span>
            </div>
            <button type="button" className="btn sm" onClick={() => onOpen(similar.id)}>열기</button>
          </div>
        </div>
      )}

      {error && <p className="error dg-error" role="alert">{error}</p>}

      <div className="dg-create-foot">
        <RefPicker value={baseRef} options={refOptions(log)} disabled={!repo} onPick={setRefPick} />
        <span className="dg-meta grow" data-tip={repo ? (isOcRepo(repo) ? "oc 저장소라 /oc-diagram 스킬로 그립니다" : "Archify 스킬로 그립니다") : undefined}>
          {repo ? "약 3–6분 · 저장소는 읽기만" : "저장소를 먼저 고르세요"}
        </span>
        <button type="submit" className="btn sm primary dg-submit" disabled={!ok} aria-keyshortcuts="Meta+Enter">
          {similar ? "그래도 새로 만들기" : "만들기"}<span className="dg-kbd">⌘↵</span>
        </button>
      </div>
    </form>
  );
}

function RepoPicker({ repo, repos, recent, repoName, onPick, autoFocus }: { repo: string | null; repos: RepoInfo[]; recent: string[]; repoName: (p: string) => string; onPick: (p: string) => void; autoFocus: boolean }) {
  const id = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const open = query !== null;
  const options = useMemo(() => {
    const q = (query ?? "").trim().toLowerCase();
    const rank = (p: string) => {
      const i = recent.indexOf(p);
      return i < 0 ? recent.length : i;
    };
    return repos
      .filter((r) => !q || repoName(r.path).toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
      .sort((a, b) => rank(a.path) - rank(b.path) || repoName(a.path).localeCompare(repoName(b.path)))
      .slice(0, 50);
  }, [query, repos, recent, repoName]);
  const choose = (p: string) => {
    setQuery(null);
    onPick(p);
  };
  const tool = repo ? (isOcRepo(repo) ? "/oc-diagram" : "Archify") : null;
  return (
    <div className="dg-repo">
      <label htmlFor={`${id}-repo`} className="dg-meta">저장소<span className="sr"> (필수)</span></label>
      <div className="dg-repo-box">
        <input id={`${id}-repo`} className="dg-repo-input" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" aria-required
          aria-activedescendant={open && options[cursor] ? `${id}-o${cursor}` : undefined} autoComplete="off" spellCheck={false}
          placeholder="저장소 이름·경로로 찾기" data-autofocus={autoFocus ? "" : undefined}
          value={open ? query : repo ? repoName(repo) : ""}
          onFocus={() => { setQuery(""); setCursor(0); }}
          onBlur={() => setTimeout(() => setQuery(null), 120)}
          onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) setQuery("");
              setCursor((c) => Math.max(0, Math.min(options.length - 1, c + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter" && open && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              if (options[cursor]) choose(options[cursor].path);
            } else if (e.key === "Escape" && open) {
              e.preventDefault();
              setQuery(null);
            }
          }} />
        {!open && repo && <span className="dg-repo-path" title={repo}>{shortPath(repo)}</span>}
        {!open && tool && <span className="dg-meta dg-tool">{tool}</span>}
      </div>
      {open && (
        <ul id={`${id}-list`} role="listbox" aria-label="저장소" className="dg-options">
          {options.length === 0 && <li className="dg-meta dg-empty-opt">일치하는 저장소가 없습니다</li>}
          {options.map((r, i) => (
            <li key={r.path} id={`${id}-o${i}`} role="option" aria-selected={i === cursor} className={`dg-option${i === cursor ? " on" : ""}`}
              onMouseDown={(e) => { e.preventDefault(); choose(r.path); }} onMouseEnter={() => setCursor(i)}>
              <span className="dg-option-name">{repoName(r.path)}</span>
              {r.kind !== "repo" && <span className="repo-kind">{r.kind === "submodule" ? "서브모듈" : "worktree"}</span>}
              {recent.includes(r.path) && <span className="dg-meta">최근</span>}
              <span className="dg-option-path" title={r.path}>{shortPath(r.path)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const validRef = (s: string) => !!s && !s.startsWith("-") && !/[\s~^:?*[\\]|\.\.|@\{/.test(s);

function RefPicker({ value, options, disabled, onPick }: { value: string; options: string[]; disabled: boolean; onPick: (ref: string) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const list = options.filter((o) => o.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 60);
  const done = (ref?: string) => {
    if (ref) onPick(ref);
    setOpen(false);
    setQuery("");
    btn.current?.focus();
  };
  return (
    <div className="dg-ref">
      <button ref={btn} type="button" className="dg-ref-btn" disabled={disabled} aria-haspopup="listbox" aria-expanded={open}
        aria-label={`기준 코드: ${value}`} data-tip="이 브랜치의 최신 커밋을 기준으로 그립니다" onClick={() => setOpen((o) => !o)}>
        <Icon name="branch" size={13} /><span className="mono">{value}</span><Icon name="down" size={10} />
      </button>
      {open && (
        <div className="dg-ref-pop">
          <input className="dg-repo-input" role="combobox" aria-expanded aria-controls={`${id}-refs`} aria-label="기준 브랜치 찾기" autoFocus autoComplete="off" spellCheck={false}
            aria-activedescendant={list[cursor] ? `${id}-r${cursor}` : undefined} placeholder="브랜치 찾기 또는 직접 입력" value={query}
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(0, Math.min(list.length - 1, c + (e.key === "ArrowDown" ? 1 : -1))));
              } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
                e.preventDefault();
                const typed = query.trim();
                done(list[cursor] ?? (validRef(typed) ? typed : undefined));
              } else if (e.key === "Escape") {
                e.preventDefault();
                done();
              }
            }} />
          <ul id={`${id}-refs`} role="listbox" aria-label="기준 브랜치" className="dg-options">
            {list.length === 0 && <li className="dg-meta dg-empty-opt">{validRef(query.trim()) ? `Enter: ${query.trim()} 사용` : "일치하는 브랜치가 없습니다"}</li>}
            {list.map((o, i) => (
              <li key={o} id={`${id}-r${i}`} role="option" aria-selected={o === value} className={`dg-option mono${i === cursor ? " on" : ""}`}
                onMouseDown={(e) => { e.preventDefault(); done(o); }} onMouseEnter={() => setCursor(i)}>
                {o}{i === 0 && !query && <span className="dg-meta"> 기본</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Fresh({ d, diagrams, fingerprint }: { d: DiagramMeta; diagrams: DiagramsState; fingerprint: string }) {
  const f = freshness(diagrams.staleness(d, fingerprint));
  return <span className={`dg-fresh ${f.tone}`}>{f.label}</span>;
}

// ---------- list menu ----------

interface ListProps {
  repo: string;
  diagrams: DiagramsState;
  fingerprint: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRefine: (d: DiagramMeta) => void;
  onRedo: (d: DiagramMeta) => void;
  onError: (text: string) => void;
}

function ListPanel({ repo, diagrams, fingerprint, onOpen, onNew, onRefine, onRedo, onError }: ListProps) {
  const items = diagrams.list.filter((d) => d.repoPath === repo).sort((a, b) => b.createdAt - a.createdAt);
  const [ctx, setCtx] = useState<{ id: string; x: number; y: number; confirm?: boolean } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<HTMLDivElement>(null);
  const target = ctx ? items.find((d) => d.id === ctx.id) : undefined;

  const itemEl = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-dg-id="${CSS.escape(id)}"]`);
  const closeCtx = (back = true) => {
    const id = ctx?.id;
    setCtx(null);
    if (back && id) requestAnimationFrame(() => itemEl(id)?.focus());
  };
  useLayoutEffect(() => {
    if (ctx) ctxRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [ctx?.id, ctx?.confirm]);

  const openCtx = (d: DiagramMeta, el: HTMLElement, at?: { x: number; y: number }) => {
    const r = el.getBoundingClientRect();
    setCtx({ id: d.id, x: at?.x ?? r.right - 200, y: at?.y ?? r.top + 8 });
  };

  const onItemKey = (e: ReactKeyboardEvent<HTMLElement>, d: DiagramMeta) => {
    const all = [...(listRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = all.indexOf(e.currentTarget);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      openCtx(d, e.currentTarget);
    } else if (e.key === "F2") {
      e.preventDefault();
      saved.current = null;
      setRenaming({ id: d.id, title: d.title });
    }
  };

  // Enter submits and the input's blur follows as it unmounts; only the first one saves.
  const saved = useRef<string | null>(null);
  const saveRename = async () => {
    if (!renaming || saved.current === renaming.id) return;
    saved.current = renaming.id;
    const { id, title } = renaming;
    const t = title.trim();
    setRenaming(null);
    requestAnimationFrame(() => itemEl(id)?.focus());
    if (!t || t === items.find((d) => d.id === id)?.title) return;
    await diagrams.rename(id, t).catch((e) => onError(`이름을 바꾸지 못했습니다: ${String(e)}`));
  };

  return (
    <div className="dg-list" ref={listRef}>
      {items.length > 0 ? (
        <div className="dg-items">
          {items.map((d) => renaming?.id === d.id ? (
            <form key={d.id} className="dg-rename" onSubmit={(e) => { e.preventDefault(); void saveRename(); }}>
              <input className="dg-repo-input" aria-label="새 이름" autoFocus value={renaming.title} maxLength={120}
                onChange={(e) => setRenaming({ id: d.id, title: e.target.value })}
                onBlur={() => void saveRename()}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  e.stopPropagation();
                  setRenaming(null);
                  requestAnimationFrame(() => itemEl(d.id)?.focus());
                }} />
            </form>
          ) : (
            <div key={d.id} className="dg-item-row">
              <button role="menuitem" data-dg-id={d.id} className="dg-item" onClick={() => onOpen(d.id)}
                onContextMenu={(e) => { e.preventDefault(); openCtx(d, e.currentTarget, { x: e.clientX, y: e.clientY }); }}
                onKeyDown={(e) => onItemKey(e, d)}>
                <span className="dg-item-line">
                  <span className="dg-item-title">{d.title}</span>
                  <span className="dg-meta">{kindLabel(d.kind)}</span>
                </span>
                <span className="dg-item-sub">
                  <span className="dg-meta">{formatDay(d.createdAt)}</span>
                  <span className="dg-sep" aria-hidden="true" />
                  <Fresh d={d} diagrams={diagrams} fingerprint={fingerprint} />
                </span>
              </button>
              <button className="icon-btn sm dg-item-more" tabIndex={-1} aria-label={`${d.title} 메뉴`} data-tip="이름 바꾸기·다시 만들기·삭제 (우클릭)"
                onClick={(e) => openCtx(d, e.currentTarget)}>
                <Icon name="more" size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="dg-empty">
          <div className="dg-empty-title">아직 다이어그램이 없습니다</div>
          <div className="dg-sub">흐름, 호출 순서, 구조처럼 이 저장소에서 궁금한 것을 한 줄로 적으면 Claude가 코드를 읽고 그려 둡니다.</div>
        </div>
      )}
      <div className="dg-list-foot">
        <button className="dg-new" onClick={onNew}><Icon name="plus" size={13} />새 다이어그램</button>
        {items[0] && <button className="link-btn dim-link" onClick={() => revealDiagram(items[0].id).catch((e) => onError(`열지 못했습니다: ${String(e)}`))}>Finder에서 보기</button>}
      </div>

      {ctx && target && (
        <>
          <button className="scrim-clear dg-ctx-scrim" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => closeCtx(false)} />
          <div ref={ctxRef} role="menu" aria-label={`${target.title} 메뉴`} className="menu dg-ctx"
            style={{ left: Math.max(8, Math.min(ctx.x, window.innerWidth - 228)), top: Math.max(8, Math.min(ctx.y, window.innerHeight - 220)) }}
            onKeyDown={(e) => {
              const btns = [...(ctxRef.current?.querySelectorAll<HTMLElement>("button") ?? [])];
              const i = btns.indexOf(document.activeElement as HTMLElement);
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeCtx();
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                btns[(i + (e.key === "ArrowDown" ? 1 : btns.length - 1)) % btns.length]?.focus();
              }
            }}>
            {ctx.confirm ? (
              <>
                <div className="menu-head">‘{target.title}’ 다이어그램을 삭제할까요? 되돌릴 수 없습니다.</div>
                <button role="menuitem" className="menu-item danger" onClick={() => {
                  setCtx(null);
                  const gone = target.id;
                  // Focus moves on once the item is gone, to the next one or to 새 다이어그램.
                  diagrams.remove(gone).catch((e) => onError(`삭제하지 못했습니다: ${String(e)}`))
                    .finally(() => requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[role=menuitem]:not([data-dg-id="${CSS.escape(gone)}"]), .dg-new`)?.focus()));
                }}>삭제</button>
                <button role="menuitem" className="menu-item" onClick={() => closeCtx()}>취소</button>
              </>
            ) : (
              <>
                <button role="menuitem" className="menu-item" onClick={() => { setCtx(null); saved.current = null; setRenaming({ id: target.id, title: target.title }); }}>이름 바꾸기</button>
                <button role="menuitem" className="menu-item" onClick={() => onRefine(target)}>대화로 다듬기</button>
                <button role="menuitem" className="menu-item" onClick={() => onRedo(target)}>최신 코드로 다시 만들기</button>
                <button role="menuitem" className="menu-item" onClick={() => { closeCtx(); revealDiagram(target.id).catch((e) => onError(`열지 못했습니다: ${String(e)}`)); }}>Finder에서 보기</button>
                <div className="menu-sep" role="separator" />
                <button role="menuitem" className="menu-item danger" onClick={() => setCtx({ ...ctx, confirm: true })}>삭제…</button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ---------- tile parts ----------

/** The tile header's 다이어그램 button: a lock until Claude Code is ready, then the saved count. */
export function DiagramTileButton({ path, name, wide }: { path: string; name: string; wide: boolean }) {
  const api = useDiagramApi();
  if (!api) return null;
  const locked = api.step !== "ready";
  const n = api.count(path);
  const open = api.openFor === path;
  const label = locked ? `${name} 다이어그램 — 준비 필요` : n ? `${name} 다이어그램 ${n}개` : `${name} 다이어그램 만들기`;
  return (
    <button className={`btn dg-btn${open ? " on" : ""}${locked ? " locked" : ""}${wide ? "" : " narrow"}`} data-diagram-btn aria-label={label} aria-expanded={open} aria-haspopup="dialog"
      data-tip={locked ? "Claude Code 준비가 필요합니다" : n ? "저장한 다이어그램 보기 · 새로 만들기" : "Claude Code로 이 저장소의 다이어그램 만들기"}
      onClick={(e) => api.toggle(path, e.currentTarget)}>
      <Icon name="diagram" size={14} />
      {wide && <span>다이어그램</span>}
      {!locked && n > 0 && <span className="dg-count">{n}</span>}
      {locked && <Icon name="lock" size={11} />}
    </button>
  );
}

function useTicker(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

function JobRow({ job, api, name }: { job: JobView; api: DiagramApi; name: string }) {
  const [log, setLog] = useState(false);
  const [more, setMore] = useState(false);
  const running = job.state === "running";
  const now = useTicker(running);
  const queued = job.state === "queued";
  const cur = queued ? -1 : job.state === "running" ? STAGES.findIndex((s) => s.id === (job.stage ?? "prepare")) : STAGES.length;
  const fail = job.state === "failed" ? failureCopy(job.reason, job.message) : null;
  const ahead = job.position ?? 0;
  const title = queued ? (ahead > 0 ? `대기 중 · 앞에 ${ahead}개` : "대기 중") : fail ? fail.title : (job.meta?.title ?? job.request);
  const meta = running && job.startedAt ? formatElapsed(now - job.startedAt) : job.state === "done" && job.meta ? formatDuration(job.meta.durationMs) : "";
  const recent = job.logs.slice(-3);
  const primary = () => {
    if (!fail) return;
    if (fail.action === "retry") api.retry(job);
    else if (fail.action === "login") api.login(job.repoPath);
    else {
      api.dismiss(job.jobId);
      api.openCreate(job.repoPath, { text: job.request, kind: job.kind, baseRef: job.baseRef });
    }
  };
  return (
    <div className={`dg-job ${job.state}`} role="status" aria-label={`${name} 다이어그램 ${queued ? "대기 중" : running ? "만드는 중" : job.state === "done" ? "완료" : "실패"}`}>
      <div className="dg-job-line">
        {(queued || running) && <Icon name="arc" size={14} className={`dg-job-icon${running ? " spin" : ""}`} />}
        {job.state === "done" && <Icon name="check" size={14} className="dg-job-icon ok" />}
        {fail && <Icon name="alert" size={14} className="dg-job-icon bad" />}
        <span className="dg-job-title" title={job.request}>{title}</span>
        {meta && <span className="dg-meta tabular">{meta}</span>}
        {job.state === "failed" && <button className="icon-btn sm" aria-label="이 알림 닫기" onClick={() => api.dismiss(job.jobId)}><Icon name="close" size={12} /></button>}
      </div>
      {queued && <div className="dg-job-req" title={job.request}>{job.request}</div>}
      {(queued || running) && (
        <div className="dg-stages" aria-label={running ? `${STAGES[cur]?.label ?? "준비"} 단계 (${cur + 1}/4)` : "대기 중"}>
          {STAGES.map((s, i) => (
            <div key={s.id} className={`dg-stage${i < cur ? " past" : i === cur ? " now" : ""}`}>
              <span className="dg-bar" />
              <span className="dg-stage-label">{s.label}</span>
            </div>
          ))}
        </div>
      )}
      {fail && <p className="dg-job-body">{fail.body}</p>}
      {fail && more && <pre className="dg-log">{[`요청: ${job.request}`, job.message ?? "", ...job.logs.slice(-20)].filter(Boolean).join("\n")}</pre>}
      <div className="dg-job-actions">
        {running && <button className="btn sm" aria-expanded={log} onClick={() => setLog((l) => !l)}>{log ? "로그 접기" : "로그"}</button>}
        {(queued || running) && <button className="btn sm" onClick={() => api.cancel(job.jobId)}>취소</button>}
        {job.state === "done" && job.meta && <button className="btn sm primary" onClick={() => api.view(job.meta!.id)}>열기</button>}
        {fail && <button className="btn sm primary" onClick={primary}>{fail.actionLabel}</button>}
        {fail && <button className="btn sm" aria-expanded={more} onClick={() => setMore((m) => !m)}>{more ? "접기" : "자세히"}</button>}
      </div>
      {running && (log ? (
        <pre className="dg-log" tabIndex={0} aria-label="진행 로그 전체">{job.logs.join("\n") || "아직 로그가 없습니다"}</pre>
      ) : recent.length > 0 && (
        <div className="dg-log dg-log-tail" aria-label="최근 진행">
          {recent.map((l, i) => <div key={i} className={i === recent.length - 1 ? "last" : undefined}>{l}</div>)}
        </div>
      ))}
    </div>
  );
}

/** The tile's progress rows: queued, running, just done (fading), or failed with its one next step. */
export function DiagramTileJobs({ path, name }: { path: string; name: string }) {
  const api = useDiagramApi();
  const jobs = api?.jobsFor(path) ?? [];
  if (!api || !jobs.length) return null;
  return <div className="dg-jobs">{jobs.map((j) => <JobRow key={j.jobId} job={j} api={api} name={name} />)}</div>;
}

// ---------- toolbar ----------

/** The toolbar's 다이어그램 button (pick any repo) and, while jobs run, the chip that goes to the running one's tile. */
export function DiagramToolbar({ jobs, repoName, onJump }: { jobs: JobView[]; repoName: (p: string) => string; onJump: (path: string) => void }) {
  const api = useDiagramApi();
  if (!api) return null;
  const chip = chipLabel(jobs);
  const active = activeJobs(jobs);
  const first = active.find((j) => j.state === "running") ?? active[0];
  const locked = api.step !== "ready";
  const open = api.openFor === null;
  return (
    <>
      {chip && first && (
        <button className="chip dg-chip" onClick={() => onJump(first.repoPath)}
          data-tip={`누르면 ${repoName(first.repoPath)} 타일로 이동\n${active.map((j) => `${repoName(j.repoPath)} · ${j.state === "running" ? "만드는 중" : "대기"} · ${j.request}`).join("\n")}`}>
          <Icon name="arc" size={13} className={active.some((j) => j.state === "running") ? "spin dg-accent" : "dg-accent"} />{chip}
        </button>
      )}
      <button className={`btn${open ? " on" : ""}`} data-diagram-global aria-expanded={open} aria-haspopup="dialog"
        aria-label={locked ? "다이어그램 — 준비 필요" : "다이어그램 만들기 (저장소 고르기)"}
        data-tip={locked ? "Claude Code 준비가 필요합니다" : "저장소를 골라 다이어그램 만들기"}
        onClick={(e) => api.toggle(null, e.currentTarget)}>
        <Icon name="diagram" size={14} />다이어그램{locked && <Icon name="lock" size={11} />}
      </button>
    </>
  );
}

/** Shown once the feature is ready, until dismissed: whose account it draws with. */
export function DiagramReadyHint({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="dg-hint" role="note">
      <Icon name="diagram" size={16} className="dg-accent" />
      <p><b>이제 다이어그램을 만들 수 있습니다.</b> 이 Mac의 Claude Code 계정으로 그리며, 사용량은 그 계정에서 차감됩니다.</p>
      <button className="btn sm" onClick={onDismiss}>알겠어요</button>
    </div>
  );
}
