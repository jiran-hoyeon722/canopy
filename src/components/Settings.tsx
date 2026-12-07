import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon, type IconName } from "./Icon";
import { FONT_DEFAULT, FONT_MAX, FONT_MIN } from "../lib/font";
import { markParts, searchSettings, searchTerms } from "../lib/settings";
import { inTerminal } from "../lib/terminal";
import { formatAgo } from "../lib/time";
import { INSTALL_COMMAND, releaseUrl, type UpdateInfo } from "../lib/update";
import type { UpdateNote } from "../hooks/useUpdateCheck";
import { useOverlayFocus, type Presence } from "../hooks/usePresence";

export const APP_NAME = "Canopy";
export const REPO_URL = "https://github.com/jiran-hoyeon722/canopy";

const FOCUSABLE = "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea, [tabindex]:not([tabindex='-1'])";

export interface SettingItem {
  id: string;
  label: string;
  hint?: string;
  // Extra words the search should find this row by (English names, synonyms).
  keywords?: string[];
  control?: ReactNode;
  // Full-width content under the label, e.g. the color list.
  body?: ReactNode;
}

export interface SettingSection {
  id: string;
  // The sidebar heading the category is listed under.
  nav: string;
  title: string;
  description: string;
  icon: IconName;
  groups: { title: string; hint?: string; items: SettingItem[] }[];
}

// `control` sits on the right of the label; `children` gets the full width below it (e.g. the color list).
export function SettingsRow({ id, flash, label, hint, control, children }: { id?: string; flash?: boolean; label: string; hint?: string; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`set-row${hint ? "" : " tight"}${flash ? " flash" : ""}`} data-setting={id} tabIndex={id ? -1 : undefined}>
      <div className="set-label">
        <span>{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </div>
      {control && <div className="set-control">{control}</div>}
      {children && <div className="set-row-body">{children}</div>}
    </div>
  );
}

export function FontSizeControl({ value, onChange }: { value: number; onChange: (px: number) => void }) {
  return (
    <div className="font-size-control">
      <div role="group" aria-label="글자 크기" className="seg-group">
        <button className="seg" aria-label="글자 작게" data-tip="글자 작게 (1px씩)" disabled={value <= FONT_MIN} onClick={() => onChange(Math.max(FONT_MIN, value - 1))}>−</button>
        <output className="seg" aria-live="polite" aria-label="현재 글자 크기">{value}px</output>
        <button className="seg" aria-label="글자 크게" data-tip="글자 크게 (1px씩)" disabled={value >= FONT_MAX} onClick={() => onChange(Math.min(FONT_MAX, value + 1))}>+</button>
      </div>
      <button className="link-btn" data-tip={`기본 크기 (${FONT_DEFAULT}px)로 되돌리기`} disabled={value === FONT_DEFAULT} onClick={() => onChange(FONT_DEFAULT)}>기본값</button>
    </div>
  );
}

export function AppVersion() {
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    getVersion().then((v) => live && setVersion(v), () => live && setVersion(null));
    return () => {
      live = false;
    };
  }, []);
  return <span className="set-value mono">{version === undefined ? "…" : version ?? "알 수 없음"}</span>;
}

export interface UpdateControls {
  available: UpdateInfo | null;
  auto: boolean;
  setAuto: (on: boolean) => void;
  lastCheck: number;
  checking: boolean;
  note: UpdateNote | null;
  check: () => void;
  onCopyInstall: () => void;
}

export function UpdateActions({ info, onCopyInstall }: { info: UpdateInfo; onCopyInstall: () => void }) {
  return (
    <div className="row gap6">
      <button className="btn" data-tip={`브라우저에서 v${info.latest} 릴리스 노트 열기`} onClick={() => openUrl(releaseUrl(info.url)).catch(() => {})}>릴리스 노트 열기</button>
      <button className="btn" data-tip={`터미널에 붙여 넣을 설치 명령 복사\n${INSTALL_COMMAND}`} onClick={onCopyInstall}>설치 명령 복사</button>
    </div>
  );
}

const updateItems = (u: UpdateControls): SettingItem[] => [
  ...(u.available ? [{
    id: "about.update", label: `새 버전 v${u.available.latest}`, hint: `지금 쓰는 버전은 v${u.available.current}입니다. 설치 명령을 터미널에서 실행하면 업데이트됩니다`,
    keywords: ["update", "업데이트", "release", "릴리스", "설치", "install"],
    control: <UpdateActions info={u.available} onCopyInstall={u.onCopyInstall} />,
  }] : []),
  {
    id: "about.autoUpdate", label: "업데이트 자동 확인", hint: "앱을 켤 때 하루 한 번 GitHub에서 새 릴리스가 있는지 확인합니다", keywords: ["update", "업데이트", "release", "릴리스"],
    control: <input type="checkbox" className="set-check" aria-label="업데이트 자동 확인" checked={u.auto} onChange={(e) => u.setAuto(e.target.checked)} />,
  },
  {
    id: "about.checkNow", label: "새 버전 확인", hint: u.lastCheck > 0 ? `마지막 확인: ${formatAgo(u.lastCheck)}` : "아직 확인하지 않았습니다", keywords: ["update", "업데이트", "지금 확인"],
    control: <button className="btn" disabled={u.checking} data-tip="GitHub에서 최신 릴리스를 지금 확인" onClick={u.check}>{u.checking ? "확인 중…" : "지금 확인"}</button>,
    body: u.note && <p className={u.note.error ? "error set-note" : "dim small set-note"} role={u.note.error ? "alert" : "status"}>{u.note.text}</p>,
  },
];

export const aboutSection = (update?: UpdateControls): SettingSection => ({
  id: "about", nav: "앱", title: "정보", icon: "info", description: `${APP_NAME} 버전과 소스 코드`,
  groups: [{
    title: APP_NAME,
    items: [
      { id: "about.app", label: "앱", keywords: ["이름", "name"], control: <span className="set-value">{APP_NAME}</span> },
      { id: "about.version", label: "버전", keywords: ["version", "업데이트"], control: <AppVersion /> },
      ...(update ? updateItems(update) : []),
      { id: "about.source", label: "소스 코드", hint: REPO_URL.replace("https://", ""), keywords: ["github", "저장소", "repo"],
        control: <button className="btn" data-tip="브라우저에서 소스 저장소 열기" onClick={() => openUrl(REPO_URL).catch(() => {})}>GitHub에서 보기</button> },
    ],
  }],
});

// A modal with a close button: focus starts on the button, Tab stays inside, Esc closes, focus returns where it was.
export function ModalDialog({ className, title, scrimLabel, onClose, closing = false, exitProps, children }: { className: string; title: string; scrimLabel: string; onClose: () => void; closing?: boolean; exitProps?: Presence<unknown>["exitProps"]; children: ReactNode }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useOverlayFocus(closing, dialogRef, () => closeRef.current?.focus());

  // Capture on window so Esc and Tab are answered even when focus has fallen to <body>, before the board's own shortcuts see them.
  // Leaving, it lets every key through to the board.
  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (e.key === "Escape") onCloseRef.current();
      else if (e.key === "Tab") {
        const nodes = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!nodes.length) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const active = document.activeElement;
        if (!active || !dialog.contains(active)) (e.shiftKey ? last : first).focus();
        else if (e.shiftKey && active === first) last.focus();
        else if (!e.shiftKey && active === last) first.focus();
        else return;
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closing]);

  const leaving = closing ? " closing" : "";
  return (
    <>
      <button className={`scrim${leaving}`} aria-label={scrimLabel} tabIndex={-1} inert={closing} onClick={onClose} />
      <div ref={dialogRef} className={`${className}${leaving}`} role="dialog" aria-modal="true" aria-labelledby={titleId}
        inert={closing} aria-hidden={closing || undefined} {...exitProps}>
        <div className="row settings-head">
          <h2 id={titleId} className="help-title grow">{title}</h2>
          <button ref={closeRef} className="icon-btn" aria-label="닫기" data-tip="닫기 (Esc)" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <div className="settings-body">{children}</div>
      </div>
    </>
  );
}

const FLASH_MS = 1_600;

function Marked({ text, terms }: { text: string; terms: string[] }) {
  return <>{markParts(text, terms).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>;
}

function SectionView({ section, flash }: { section: SettingSection; flash: string | null }) {
  const titleId = useId();
  return (
    <section className="set-section" aria-labelledby={titleId}>
      <header className="set-section-head">
        <h2 id={titleId}>{section.title}</h2>
        <p>{section.description}</p>
      </header>
      {section.groups.map((g) => (
        <div key={g.title} className="set-group">
          <div className="set-group-head">
            <h3>{g.title}</h3>
            {g.hint && <p>{g.hint}</p>}
          </div>
          <div className="set-card">
            <div className="set-rows">
              {g.items.map((item) => (
                <SettingsRow key={item.id} id={item.id} flash={flash === item.id} label={item.label} hint={item.hint} control={item.control}>{item.body}</SettingsRow>
              ))}
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}

// A full-window page in place of the board: categories and search on the left, one category (or every search hit) on the right.
export function SettingsPage({ sections, initialSection, onClose, closing = false, exitProps }: { sections: SettingSection[]; initialSection?: string; onClose: () => void; closing?: boolean; exitProps?: Presence<unknown>["exitProps"] }) {
  const pageRef = useRef<HTMLDivElement>(null);
  const startAt = sections.some((s) => s.id === initialSection) ? initialSection! : sections[0]?.id ?? "";
  const [active, setActive] = useState(startAt);
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState(0);
  const pending = useRef<{ id: string; focus: boolean } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const pageTitleId = useId();
  const latest = useRef({ query, onClose });
  latest.current = { query, onClose };

  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const results = searchSettings(sections, query);
  const current = sections.find((s) => s.id === active) ?? sections[0];
  const hitIds = new Set(results.map((r) => r.item.id));
  const shown = searching
    ? sections
      .map((s) => ({ ...s, groups: s.groups.map((g) => ({ ...g, items: g.items.filter((i) => hitIds.has(i.id)) })).filter((g) => g.items.length) }))
      .filter((s) => s.groups.length)
    : current ? [current] : [];
  const picked = Math.min(pick, results.length - 1);

  const reopened = useRef(false);
  // Reopening mid-exit keeps this instance; start it over like a fresh open.
  useOverlayFocus(closing, pageRef, () => {
    if (reopened.current) {
      setQuery("");
      setPick(0);
      setActive(startAt);
    }
    reopened.current = true;
    searchRef.current?.focus();
  });

  // Captured so Esc and ⌘F are answered before the board's own shortcuts; a focused terminal keeps every key. Leaving, the board gets them.
  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || inTerminal(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") {
        if (latest.current.query) setQuery("");
        else latest.current.onClose();
      } else if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closing]);

  // A new category starts at its top; a picked search hit is scrolled to, flashed, and (from the keyboard) focused.
  // Picking a hit always ends the search, so this runs for every pick.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const target = pending.current;
    pending.current = null;
    if (!body) return;
    if (!target) {
      body.scrollTop = 0;
      return;
    }
    const row = [...body.querySelectorAll<HTMLElement>("[data-setting]")].find((n) => n.dataset.setting === target.id);
    row?.scrollIntoView?.({ block: "center" });
    // The row, not its control: a <select> focused straight from a key press can swallow the next Esc. Tab reaches the control.
    if (target.focus) row?.focus({ preventScroll: true });
    setFlash(target.id);
  }, [active, searching]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    if (!searching) return;
    const opt = listRef.current?.querySelector<HTMLElement>("[aria-selected=true]");
    opt?.scrollIntoView?.({ block: "nearest" });
  }, [picked, searching]);

  const choose = (hit: (typeof results)[number], focus: boolean) => {
    setQuery("");
    setPick(0);
    setActive(hit.section.id);
    pending.current = { id: hit.item.id, focus };
  };

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (!searching) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        navRef.current?.querySelector<HTMLElement>("[aria-current=page]")?.focus();
      }
      return;
    }
    if (!results.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setPick((picked + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(results[picked], true);
    }
  };

  // Arrow keys move through the categories and open each one; one category renders at a time, so this stays instant.
  const onNavKey = (e: React.KeyboardEvent<HTMLElement>) => {
    const items = [...(navRef.current?.querySelectorAll<HTMLButtonElement>("button[data-section]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    let next: number;
    if (e.key === "ArrowDown") next = (at + 1) % items.length;
    else if (e.key === "ArrowUp") next = (at - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else return;
    e.preventDefault();
    items[next].focus();
    setActive(items[next].dataset.section!);
  };

  const navGroups: { name: string; sections: SettingSection[] }[] = [];
  for (const s of sections) {
    const last = navGroups[navGroups.length - 1];
    if (last?.name === s.nav) last.sections.push(s);
    else navGroups.push({ name: s.nav, sections: [s] });
  }

  return (
    <div ref={pageRef} className={`settings-page${closing ? " closing" : ""}`} role="region" aria-labelledby={pageTitleId}
      inert={closing} aria-hidden={closing || undefined} {...exitProps}>
      <aside className="set-side">
        <div className="set-side-top">
          <button className="set-back" onClick={onClose} data-tip="보드로 돌아가기 (Esc · ⌘,)"><Icon name="back" size={16} />보드로 돌아가기</button>
        </div>
        <div className="set-search">
          <Icon name="search" size={16} className="set-search-icon" />
          <input
            ref={searchRef} type="text" placeholder="설정 검색" aria-label="설정 검색" spellCheck={false} autoComplete="off"
            role="combobox" aria-expanded={searching && results.length > 0} aria-controls={searching && results.length ? listId : undefined} aria-autocomplete="list"
            aria-activedescendant={searching && results.length ? `${listId}-${picked}` : undefined}
            value={query} onChange={(e) => { setQuery(e.target.value); setPick(0); }} onKeyDown={onSearchKey}
          />
          {query ? (
            <button className="icon-btn sm set-search-clear" aria-label="검색어 지우기" data-tip="검색어 지우기 (Esc)"
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}><Icon name="close" size={12} /></button>
          ) : <span className="kbd set-search-kbd" aria-hidden="true">⌘F</span>}
        </div>
        <div className="set-side-scroll">
          {searching ? (
            results.length ? (
              <div ref={listRef} id={listId} role="listbox" aria-label="검색 결과" className="set-results">
                {results.map((r, i) => (
                  <div key={r.item.id} id={`${listId}-${i}`} role="option" aria-selected={i === picked} className="set-result"
                    onMouseDown={(e) => e.preventDefault()} onMouseMove={() => i !== picked && setPick(i)} onClick={() => choose(r, false)}>
                    <Icon name={r.section.icon} size={16} />
                    <span className="min0">
                      <span className="set-result-title trunc"><Marked text={r.item.label} terms={terms} /></span>
                      <span className="set-result-sub trunc">{r.section.title} · {sectionGroup(r.section, r.item.id)}</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : <p role="status" className="set-results-none">‘{query.trim()}’와 일치하는 설정이 없습니다</p>
          ) : (
            <nav ref={navRef} aria-label="설정 분류" className="set-nav" onKeyDown={onNavKey}>
              {navGroups.map((g) => (
                <div key={g.name} className="set-nav-group" role="group" aria-label={g.name}>
                  <div className="set-nav-label" aria-hidden="true">{g.name}</div>
                  {g.sections.map((s) => (
                    <button key={s.id} data-section={s.id} className="set-nav-item" aria-current={s.id === current?.id ? "page" : undefined}
                      onClick={() => setActive(s.id)}>
                      <Icon name={s.icon} size={16} /><span className="trunc">{s.title}</span>
                    </button>
                  ))}
                </div>
              ))}
            </nav>
          )}
        </div>
      </aside>
      <div className="set-main">
        <header className="set-head">
          <nav aria-label="위치" className="set-crumbs">
            <span id={pageTitleId} className="dim">환경설정</span>
            <span className="dim" aria-hidden="true">/</span>
            <span aria-current="page">{searching ? "검색 결과" : current?.title}</span>
          </nav>
          <button className="icon-btn push" aria-label="환경설정 닫기" data-tip="보드로 돌아가기 (Esc)" onClick={onClose}><Icon name="close" size={16} /></button>
        </header>
        <div ref={bodyRef} className="set-body">
          <div className="set-body-inner">
            {shown.map((s) => <SectionView key={s.id} section={s} flash={flash} />)}
            {searching && !shown.length && <div className="set-none">‘{query.trim()}’와 일치하는 설정이 없습니다</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

const sectionGroup = (section: SettingSection, id: string) => section.groups.find((g) => g.items.some((i) => i.id === id))?.title ?? "";

