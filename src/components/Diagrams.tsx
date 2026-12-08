import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "./Icon";
import { CLAUDE_INSTALL_COMMAND, CLAUDE_SETUP_URL } from "../lib/claude";
import { diagramRunLines, LIST_PRICE_TIP } from "../lib/claudeUsage";
import { DIAGRAM_KINDS, revealDiagram, type DiagramKindHint, type DiagramMeta } from "../lib/diagrams";
import {
  activeJobs, canCreate, chipLabel, chooseBaseRef, failureCopy, findSimilar, formatDay, formatDuration, formatElapsed, freshness, isOcRepo,
  kindLabel, KIND_LABELS, refOptions, STAGES, SUGGESTIONS, type FailAction, type GateStep, type JobView,
} from "../lib/diagramUi";
import type { ClaudeStatusState } from "../hooks/useClaudeStatus";
import type { DiagramsState } from "../hooks/useDiagrams";
import type { RepoLog } from "../lib/git";

// ---------- setup checklist ----------

const GATE_STEPS: { id: Exclude<GateStep, "checking" | "ready">; title: string; body: string; action: string }[] = [
  { id: "cli", title: "Claude Code 설치", body: "터미널에 아래 명령을 붙여 넣어 설치하세요.", action: "설치 가이드 열기" },
  { id: "login", title: "Claude 계정 로그인", body: "Canopy 안의 터미널에서 claude를 열고 안내에 따라 로그인합니다.", action: "터미널에서 로그인" },
  { id: "skill", title: "다이어그램 스킬", body: "Archify 스킬이 ~/.claude/skills에 있어야 합니다.", action: "설치 안내 열기" },
];
const GATE_TITLES: Record<GateStep, string> = {
  checking: "Claude Code 상태를 확인하는 중…", cli: "Claude Code가 필요합니다", login: "Claude Code에 로그인해 주세요", skill: "다이어그램 스킬이 필요합니다", ready: "다이어그램을 만들 수 있습니다",
};

/** The steps left before diagrams can be made, the one to do now opened up with its single action. */
export function GateChecklist({ step, claude, onLogin, onSettings }: { step: GateStep; claude: ClaudeStatusState; onLogin: () => void; onSettings: () => void }) {
  const titleId = useId();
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
    <section className="dg-gate" aria-labelledby={titleId}>
      <div className="dg-head">
        <h3 id={titleId} className="dg-title"><Icon name="lock" size={13} className="dg-lock" />{GATE_TITLES[step]}</h3>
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
                    <div><button className="btn sm primary" onClick={() => act(s.id)}>{s.action}</button></div>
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
    </section>
  );
}

// ---------- composer ----------

export interface Draft {
  text: string;
  kind: DiagramKindHint;
  /** null: the repo's default base (chooseBaseRef). */
  baseRef: string | null;
  /** The suggestion that set `kind`: once the text no longer holds it, the kind goes back to 자동. */
  suggested?: string;
}
export const EMPTY_DRAFT: Draft = { text: "", kind: "auto", baseRef: null };

interface ComposerProps {
  repo: string;
  name: string;
  log: RepoLog | undefined;
  diagrams: DiagramsState;
  fingerprintOf: (path: string) => string;
  draft: Draft;
  onDraft: (d: Draft) => void;
  areaRef: RefObject<HTMLTextAreaElement | null>;
  onOpen: (id: string) => void;
  onCreated: (path: string) => void;
  /** Above the form, e.g. the one-time note on whose account it draws with. */
  note?: ReactNode;
}

/** What to draw in the picked repo: the request, an optional kind, the base branch, then 만들기 (⌘↵). */
export function Composer({ repo, name, log, diagrams, fingerprintOf, draft, onDraft, areaRef, onOpen, onCreated, note }: ComposerProps) {
  const id = useId();
  const { text, kind } = draft;
  const baseRef = draft.baseRef ?? chooseBaseRef(log);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const similar = useMemo(() => findSimilar(text, diagrams.list, repo), [text, diagrams.list, repo]);
  const ok = canCreate(repo, text) && !busy;

  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await diagrams.create({ repoPath: repo, request: text.trim(), kind, baseRef });
      onCreated(repo);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="dg-create" aria-labelledby={`${id}-label`} onSubmit={(e) => { e.preventDefault(); void submit(); }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void submit();
        }
      }}>
      {note}
      <div className="dg-create-body">
        <label id={`${id}-label`} htmlFor={`${id}-req`} className="dg-title">{`${name}에서 무엇을 그릴까요?`}</label>
        <textarea id={`${id}-req`} ref={areaRef} className="dg-textarea" rows={3} value={text} placeholder="예: 로그인부터 첫 화면까지 흐름" maxLength={2000}
          onChange={(e) => {
            const t = e.target.value;
            const keep = !draft.suggested || t.includes(draft.suggested);
            onDraft({ ...draft, text: t, ...(keep ? {} : { kind: "auto", suggested: undefined }) });
          }} />
        <div className="dg-kinds" role="group" aria-label="다이어그램 종류 (선택)">
          {DIAGRAM_KINDS.map((k) => (
            <button key={k} type="button" className={`chip dg-kind${kind === k ? " on" : ""}`} aria-pressed={kind === k} onClick={() => onDraft({ ...draft, kind: k, suggested: undefined })}>{KIND_LABELS[k]}</button>
          ))}
        </div>
      </div>

      {!text.trim() && (
        <div className="dg-suggest">
          <div className="dg-meta">이런 요청이 잘 됩니다</div>
          {SUGGESTIONS.map((s) => (
            <button key={s.text} type="button" className="dg-suggest-item" onClick={() => { onDraft({ ...draft, text: s.text, kind: s.kind, suggested: s.text }); areaRef.current?.focus(); }}>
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
              <span className="dg-meta">{formatDay(similar.createdAt)} · <Fresh d={similar} diagrams={diagrams} fingerprint={fingerprintOf(similar.repoPath)} /></span>
            </div>
            <button type="button" className="btn sm" onClick={() => onOpen(similar.id)}>열기</button>
          </div>
        </div>
      )}

      {error && <p className="error dg-error" role="alert">{error}</p>}

      <div className="dg-create-foot">
        <RefPicker value={baseRef} options={refOptions(log)} disabled={false} onPick={(ref) => onDraft({ ...draft, baseRef: ref })} />
        <span className="dg-meta grow" data-tip={isOcRepo(repo) ? "oc 저장소라 /oc-diagram 스킬로 그립니다" : "Archify 스킬로 그립니다"}>약 3–6분 · 저장소는 읽기만</span>
        <button type="submit" className="btn sm primary dg-submit" disabled={!ok} aria-keyshortcuts="Meta+Enter">
          {similar ? "그래도 새로 만들기" : "만들기"}<span className="dg-kbd" aria-hidden="true">⌘↵</span>
        </button>
      </div>
    </form>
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
          <input className="dg-input" role="combobox" aria-expanded aria-controls={`${id}-refs`} aria-label="기준 브랜치 찾기" autoFocus autoComplete="off" spellCheck={false}
            aria-activedescendant={list[cursor] ? `${id}-r${cursor}` : undefined} placeholder="브랜치 찾기 또는 직접 입력" value={query}
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
            onBlur={(e) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) setOpen(false); }}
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

/** Shown once diagrams can be made, until dismissed: whose account it draws with. */
export function DiagramReadyHint({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="dg-hint" role="note">
      <Icon name="diagram" size={16} className="dg-accent" />
      <p><b>이제 다이어그램을 만들 수 있습니다.</b> 이 Mac의 Claude Code 계정으로 그리며, 사용량은 그 계정에서 차감됩니다.</p>
      <button type="button" className="btn sm" onClick={onDismiss}>알겠어요</button>
    </div>
  );
}

// ---------- saved diagrams ----------

/** What making the diagram took: its list-price cost, then turns, tokens and time. */
function RunFacts({ d }: { d: DiagramMeta }) {
  const lines = diagramRunLines(d);
  if (!lines.length) return null;
  return (
    <div className="menu-head dg-run-facts" data-tip={d.costUsd !== undefined ? LIST_PRICE_TIP : undefined}>
      {lines.map((l) => <div key={l}>{l}</div>)}
    </div>
  );
}

interface LibraryProps {
  repo: string;
  diagrams: DiagramsState;
  fingerprint: string;
  /** Claude Code is not ready: redrawing and refining wait, opening and managing do not. */
  locked: boolean;
  onOpen: (id: string) => void;
  onRefine: (d: DiagramMeta) => void;
  onRedo: (d: DiagramMeta) => void;
  onError: (text: string) => void;
}

/** The repo's saved diagrams, newest first: a click opens one; the row's menu redraws, refines, renames, reveals or deletes it. */
export function DiagramLibrary({ repo, diagrams, fingerprint, locked, onOpen, onRefine, onRedo, onError }: LibraryProps) {
  const titleId = useId();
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
    // The delete confirm starts on 취소, so a stray Enter keeps the diagram.
    if (ctx) ctxRef.current?.querySelector<HTMLElement>(ctx.confirm ? "[data-cancel]" : "button:not(:disabled)")?.focus();
  }, [ctx?.id, ctx?.confirm]);

  const openCtx = (d: DiagramMeta, el: HTMLElement, at?: { x: number; y: number }) => {
    const r = el.getBoundingClientRect();
    setCtx({ id: d.id, x: at?.x ?? r.right - 220, y: at?.y ?? r.bottom + 4 });
  };

  const onItemKey = (e: ReactKeyboardEvent<HTMLElement>, d: DiagramMeta) => {
    const all = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-dg-id]") ?? [])];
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

  const reveal = (id: string) => revealDiagram(id).catch((e) => onError(`열지 못했습니다: ${String(e)}`));

  return (
    <section className="dg-lib" aria-labelledby={titleId} ref={listRef}>
      <div className="dg-lib-head">
        <h3 id={titleId} className="dg-section-title">저장한 다이어그램{items.length > 0 && <span className="dg-count">{items.length}</span>}</h3>
        {items[0] && <button className="link-btn dim-link" onClick={() => void reveal(items[0].id)}>Finder에서 보기</button>}
      </div>
      {items.length > 0 ? (
        <ul className="dg-items" aria-labelledby={titleId}>
          {items.map((d) => {
            const f = freshness(diagrams.staleness(d, fingerprint));
            const metaEl = (
              <span className="dg-item-meta">
                <span className="dg-item-kind">{kindLabel(d.kind)}</span>
                <span className="dg-item-date tabular">{formatDay(d.createdAt)}</span>
                <span className={`dg-fresh ${f.tone}`}>{f.label}</span>
              </span>
            );
            return renaming?.id === d.id ? (
              <li key={d.id} className="dg-row renaming">
                <form className="dg-item dg-rename" onSubmit={(e) => { e.preventDefault(); void saveRename(); }}>
                  <Icon name="diagram" size={15} className="dg-item-icon" />
                  <input className="dg-input" aria-label="새 이름" autoFocus value={renaming.title} maxLength={120}
                    onChange={(e) => setRenaming({ id: d.id, title: e.target.value })}
                    onBlur={() => void saveRename()}
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return;
                      e.preventDefault();
                      e.stopPropagation();
                      setRenaming(null);
                      requestAnimationFrame(() => itemEl(d.id)?.focus());
                    }} />
                  {metaEl}
                </form>
              </li>
            ) : (
              <li key={d.id} className="dg-row">
                <button data-dg-id={d.id} className="dg-item" onClick={() => onOpen(d.id)} aria-label={`${d.title} 열기 · ${kindLabel(d.kind)} · ${formatDay(d.createdAt)} · ${f.label}`}
                  onContextMenu={(e) => { e.preventDefault(); openCtx(d, e.currentTarget, { x: e.clientX, y: e.clientY }); }}
                  onKeyDown={(e) => onItemKey(e, d)}>
                  <Icon name="diagram" size={15} className="dg-item-icon" />
                  <span className="dg-item-title">{d.title}</span>
                  {metaEl}
                </button>
                <span className="dg-row-actions">
                  {f.tone === "stale" && !locked && (
                    <button className="btn sm" data-tip={`${d.baseRef}의 최신 코드로 같은 요청을 다시 그립니다`} onClick={() => onRedo(d)}>다시 만들기</button>
                  )}
                  <button className="icon-btn sm dg-row-menu" aria-label={`${d.title} 메뉴`} aria-haspopup="menu" aria-expanded={ctx?.id === d.id}
                  data-tip="다시 만들기·다듬기·이름 바꾸기·삭제 (우클릭)" onClick={(e) => openCtx(d, e.currentTarget)}>
                    <Icon name="more" size={16} />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="dg-empty">
          <div className="dg-empty-title">아직 다이어그램이 없습니다</div>
          <div className="dg-sub">흐름, 호출 순서, 구조처럼 이 저장소에서 궁금한 것을 한 줄로 적으면 Claude가 코드를 읽고 그려 둡니다.</div>
        </div>
      )}

      {ctx && target && (
        <>
          <button className="scrim-clear dg-ctx-scrim" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => closeCtx(false)} />
          <div ref={ctxRef} role="menu" aria-label={`${target.title} 메뉴`} className="menu dg-ctx"
            style={{ left: Math.max(8, Math.min(ctx.x, window.innerWidth - 228)), top: Math.max(8, Math.min(ctx.y, window.innerHeight - 280)) }}
            onKeyDown={(e) => {
              const btns = [...(ctxRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
              const i = btns.indexOf(document.activeElement as HTMLElement);
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                closeCtx();
              } else if (e.key === "Tab") {
                e.preventDefault();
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
                  // Focus moves on to the next one once the item is gone.
                  diagrams.remove(gone).catch((e) => onError(`삭제하지 못했습니다: ${String(e)}`))
                    .finally(() => requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-dg-id]:not([data-dg-id="${CSS.escape(gone)}"])`)?.focus()));
                }}>삭제</button>
                <button role="menuitem" className="menu-item" data-cancel onClick={() => closeCtx()}>취소</button>
              </>
            ) : (
              <>
                <RunFacts d={target} />
                <button role="menuitem" className="menu-item" disabled={locked} onClick={() => { closeCtx(); onRedo(target); }}>최신 코드로 다시 만들기</button>
                <button role="menuitem" className="menu-item" disabled={locked} onClick={() => { setCtx(null); onRefine(target); }}>대화로 다듬기</button>
                <button role="menuitem" className="menu-item" onClick={() => { setCtx(null); saved.current = null; setRenaming({ id: target.id, title: target.title }); }}>이름 바꾸기</button>
                <button role="menuitem" className="menu-item" onClick={() => { closeCtx(); void reveal(target.id); }}>Finder에서 보기</button>
                <div className="menu-sep" role="separator" />
                <button role="menuitem" className="menu-item danger" onClick={() => setCtx({ ...ctx, confirm: true })}>삭제…</button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ---------- progress ----------

function useTicker(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export interface JobHandlers {
  onCancel: (jobId: string) => void;
  onDismiss: (jobId: string) => void;
  /** A failed job's one next step: retry, log in, or edit the request. */
  onAction: (job: JobView, action: FailAction) => void;
  onView: (id: string) => void;
}

/** One job: queued, running (4-stage bar, elapsed, last files read), just done, or failed with its one next step. */
export function JobRow({ job, name, locked = false, onCancel, onDismiss, onAction, onView }: { job: JobView; name: string; locked?: boolean } & JobHandlers) {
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
  return (
    <li className={`dg-job ${job.state}`} aria-label={`${name} 다이어그램 ${queued ? "대기 중" : running ? "만드는 중" : job.state === "done" ? "완료" : "실패"}`}>
      <div className="dg-job-line">
        {(queued || running) && <Icon name="arc" size={14} className={`dg-job-icon${running ? " spin" : ""}`} />}
        {job.state === "done" && <Icon name="check" size={14} className="dg-job-icon ok" />}
        {fail && <Icon name="alert" size={14} className="dg-job-icon bad" />}
        <span className="dg-job-title" title={job.request}>{title}</span>
        {meta && <span className="dg-meta tabular">{meta}</span>}
        {job.state === "failed" && <button className="icon-btn sm" aria-label="이 알림 닫기" onClick={() => onDismiss(job.jobId)}><Icon name="close" size={12} /></button>}
      </div>
      {(queued || fail) && <div className="dg-job-req" title={job.request}>{job.request}</div>}
      {(queued || running) && (
        <div className="dg-stages" role="img" aria-label={running ? `${STAGES[cur]?.label ?? "준비"} 단계 (${cur + 1}/4)` : "대기 중"}>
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
      {running && (log ? (
        <pre className="dg-log" tabIndex={0} aria-label="진행 로그 전체">{job.logs.join("\n") || "아직 로그가 없습니다"}</pre>
      ) : recent.length > 0 && (
        <div className="dg-log dg-log-tail" aria-label="최근 진행">
          {recent.map((l, i) => <div key={i} className={i === recent.length - 1 ? "last" : undefined}>{l}</div>)}
        </div>
      ))}
      <div className="dg-job-actions">
        {running && <button className="btn sm" aria-expanded={log} onClick={() => setLog((l) => !l)}>{log ? "로그 접기" : "로그"}</button>}
        {(queued || running) && <button className="btn sm" onClick={() => onCancel(job.jobId)}>취소</button>}
        {job.state === "done" && job.meta && <button className="btn sm primary" onClick={() => onView(job.meta!.id)}>열기</button>}
        {fail && (
          <button className={`btn sm${fail.primary ? " primary" : ""}`} disabled={locked && fail.action !== "login"} onClick={() => onAction(job, fail.action)}
            data-tip={locked && fail.action !== "login" ? "위의 남은 단계를 마치면 다시 시도할 수 있습니다" : undefined}>{fail.actionLabel}</button>
        )}
        {fail && <button className="btn sm" aria-expanded={more} onClick={() => setMore((m) => !m)}>{more ? "접기" : "자세히"}</button>}
      </div>
    </li>
  );
}

// ---------- toolbar ----------

/** Only while a job is queued or running: the toolbar chip that opens the diagram page on that repo. Narrow windows drop its words, then its repo (styles.css). */
export function DiagramToolbar({ jobs, repoName, onOpen }: { jobs: JobView[]; repoName: (p: string) => string; onOpen: (path: string) => void }) {
  const chip = chipLabel(jobs, repoName);
  const active = activeJobs(jobs);
  const first = active.find((j) => j.state === "running") ?? active[0];
  if (!chip || !first) return null;
  return (
    <button className="chip dg-chip" aria-label={chip} onClick={() => onOpen(first.repoPath)}
      data-tip={`누르면 다이어그램 페이지에서 ${repoName(first.repoPath)} 보기\n${active.map((j) => `${repoName(j.repoPath)} · ${j.state === "running" ? "만드는 중" : "대기"} · ${j.request}`).join("\n")}`}>
      <Icon name="arc" size={13} className={active.some((j) => j.state === "running") ? "spin dg-accent" : "dg-accent"} /><span className="trunc" aria-hidden="true"><span className="dg-chip-lead">{`다이어그램 ${first.state === "running" ? "만드는 중" : "대기"} · `}</span>{chip.slice(`다이어그램 ${first.state === "running" ? "만드는 중" : "대기"} · `.length)}</span>
    </button>
  );
}
