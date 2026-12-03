import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "./Icon";
import { FONT_DEFAULT, FONT_MAX, FONT_MIN } from "../lib/font";

export const APP_NAME = "Canopy";
export const REPO_URL = "https://github.com/jiran-hoyeon722/canopy";

const FOCUSABLE = "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea, [tabindex]:not([tabindex='-1'])";

export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="set-section" aria-labelledby={id}>
      <h3 id={id} className="set-title">{title}</h3>
      {children}
    </section>
  );
}

// `control` sits on the right of the label; `children` gets the full width below it (e.g. the color list).
export function SettingsRow({ label, hint, control, children }: { label: string; hint?: string; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-head">
        <div className="set-label">
          <span>{label}</span>
          {hint && <span className="hint">{hint}</span>}
        </div>
        {control}
      </div>
      {children}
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

export function AboutSection() {
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    getVersion().then((v) => live && setVersion(v), () => live && setVersion(null));
    return () => {
      live = false;
    };
  }, []);
  return (
    <SettingsSection title="정보">
      <SettingsRow label="앱" control={<span className="set-value">{APP_NAME}</span>} />
      <SettingsRow label="버전" control={<span className="set-value mono">{version === undefined ? "…" : version ?? "알 수 없음"}</span>} />
      <SettingsRow label="소스 코드" hint={REPO_URL.replace("https://", "")}
        control={<button className="btn" data-tip="브라우저에서 소스 저장소 열기" onClick={() => openUrl(REPO_URL).catch(() => {})}>GitHub에서 보기</button>} />
    </SettingsSection>
  );
}

// A modal with a close button: focus starts on the button, Tab stays inside, Esc closes, focus returns where it was.
export function ModalDialog({ className, title, scrimLabel, onClose, children }: { className: string; title: string; scrimLabel: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => {
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  // Capture on window so Esc and Tab are answered even when focus has fallen to <body>, before the board's own shortcuts see them.
  useEffect(() => {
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
  }, []);

  return (
    <>
      <button className="scrim" aria-label={scrimLabel} tabIndex={-1} onClick={onClose} />
      <div ref={dialogRef} className={className} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="row settings-head">
          <h2 id={titleId} className="help-title grow">{title}</h2>
          <button ref={closeRef} className="icon-btn" aria-label="닫기" data-tip="닫기 (Esc)" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        <div className="settings-body">{children}</div>
      </div>
    </>
  );
}

export function SettingsDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return <ModalDialog className="settings" title="환경설정" scrimLabel="환경설정 닫기" onClose={onClose}>{children}</ModalDialog>;
}
