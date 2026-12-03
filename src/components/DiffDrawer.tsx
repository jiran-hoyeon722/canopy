import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { hangingIndent, parsePatch } from "../lib/diff";
import { useStored } from "../hooks/useBoard";
import type { DiffRequest } from "./RepoTile";
import { Icon } from "./Icon";

const CLOSE_MS = 200;

const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const FOCUSABLE = "button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

export function DiffDrawer({ req, onClose }: { req: DiffRequest; onClose: () => void }) {
  const [path, setPath] = useState(req.path);
  const [closing, setClosing] = useState(false);
  const [full, setFull] = useStored<boolean>("rgb.diffFullscreen", false, (v) => v === true);
  const [wrap, setWrap] = useStored<boolean>("rgb.diffWrap", false, (v) => v === true);
  const drawerRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => setPath(req.path), [req]);

  // Focus moves into the drawer on open and goes back to what opened it on close.
  useEffect(() => {
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      const back = returnTo.current;
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  const close = () => {
    if (closing) return;
    if (reducedMotion()) return onClose();
    setClosing(true);
    setTimeout(onClose, CLOSE_MS);
  };

  const idx = Math.max(0, req.files.findIndex((f) => f.path === path));
  const file = req.files[idx];
  const lines = useMemo(() => (file ? parsePatch(file.patch) : []), [file]);

  const onKey = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey || e.altKey;
    const drawer = drawerRef.current;
    if (e.key === "Escape") close();
    else if ((e.key === "j" || e.key === "k") && !mod) {
      const next = req.files[idx + (e.key === "j" ? 1 : -1)];
      if (next) setPath(next.path);
    } else if (e.key === "Tab") {
      const nodes = [...(drawer?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      const inside = !!active && !!drawer?.contains(active);
      if (!inside) (e.shiftKey ? last : first).focus();
      else if (e.shiftKey && (active === first || active === drawer)) last.focus();
      else if (!e.shiftKey && active === last) first.focus();
      else return;
    } else return;
    // Handled here: the board's own shortcuts must not also act on this key.
    e.preventDefault();
    e.stopPropagation();
  };
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;

  // On window, not the aside: a click on diff text (or a WebKit button click) can leave focus on <body>, and the modal must still answer Esc, Tab and j/k.
  useEffect(() => {
    const h = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  return (
    <>
      <button className={`scrim${closing ? " closing" : ""}`} aria-label="diff 닫기" tabIndex={-1} onClick={close} />
      <aside ref={drawerRef} className={`drawer${full ? " full" : ""}${closing ? " closing" : ""}`} role="dialog" aria-modal="true" aria-label={`${req.repoName} diff`} tabIndex={-1}>
        <header className="drawer-head">
          <div className="grow min0">
            <div className="tile-sub">{req.repoName} · {req.range}</div>
            <div className="mono trunc drawer-path">{file?.oldPath ? `${file.oldPath} → ${file.path}` : file?.path}</div>
          </div>
          {file && !file.binary && (
            <span className="small"><span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span></span>
          )}
          <span className="dim small" aria-hidden="true">j/k 파일 이동</span>
          <button className={`icon-btn${wrap ? " on" : ""}`} aria-label="줄바꿈" aria-pressed={wrap} data-tip={wrap ? "줄바꿈 끄기" : "긴 줄을 화면 너비에 맞춰 줄바꿈"} onClick={() => setWrap((v) => !v)}><Icon name="wrap" size={16} /></button>
          <button className={`icon-btn${full ? " on" : ""}`} aria-label="전체 화면" aria-pressed={full} data-tip={full ? "원래 크기로" : "diff를 전체 화면으로 보기"} onClick={() => setFull((v) => !v)}><Icon name={full ? "shrink" : "expand"} size={16} /></button>
          <button ref={closeRef} className="icon-btn" aria-label="닫기" data-tip="닫기 (Esc)" onClick={close}><Icon name="close" size={16} /></button>
        </header>
        <div className="drawer-body">
          <nav className="drawer-files" aria-label="파일">
            {req.files.map((f) => {
              const cut = f.path.lastIndexOf("/") + 1;
              return (
                <button key={f.path} className={`file-item${f.path === file?.path ? " on" : ""}`} aria-current={f.path === file?.path ? "true" : undefined} onClick={() => setPath(f.path)} title={f.path}>
                  <span className={`st st-${f.status}`}>{f.status}</span>
                  <span className="trunc grow">
                    {f.path.slice(cut)}
                    {cut > 0 && <span className="dim file-dir"> {f.path.slice(0, cut - 1)}</span>}
                  </span>
                </button>
              );
            })}
          </nav>
          {/* Keyed by file so switching files starts at the top instead of keeping the old scroll offset. */}
          <div className={`diff${wrap ? " wrap" : ""}`} key={file?.path ?? ""} tabIndex={-1}>
            {file?.truncated && <p className="hint pad">파일이 커서 앞부분만 보여 줍니다.</p>}
            {lines.length === 0 && <p className="hint pad">표시할 변경 줄이 없습니다.</p>}
            {lines.map((l, i) => (
              <div key={i} className={`ln ${l.kind}`}>
                <span className="no">{l.oldNo ?? ""}</span>
                <span className="no">{l.newNo ?? ""}</span>
                <span className="mk">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
                <span className="code" style={wrap ? ({ "--hang": `${hangingIndent(l.text)}ch` } as CSSProperties) : undefined}>{l.text}</span>
              </div>
            ))}
          </div>
        </div>
      </aside>
    </>
  );
}
