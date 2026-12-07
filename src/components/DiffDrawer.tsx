import { memo, startTransition, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { hangingIndent, parsePatch, type DiffLine } from "../lib/diff";
import { useStored } from "../hooks/useBoard";
import { diffSides, type FileChange } from "../lib/git";
import { ensureEditors, useDiffAppearance, type ActiveTheme, type EditorFont } from "../lib/editorTheme";
import { cached, remember, tokenize, type Highlighted } from "../lib/highlight";
import { hashText, langFor, placeTokens, planSide, unpackLine, type PackedTokens, type Token } from "../lib/tokens";
import type { DiffRequest } from "./RepoTile";
import { Icon } from "./Icon";
import { useOverlayFocus, type Presence } from "../hooks/usePresence";

// The editor settings are usually read long before a diff opens; this only bounds a slow first read.
const FONT_WAIT_MS = 300;

const FOCUSABLE = "button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

// The drawer's own background (--panel); token colors are kept readable against it.
const CODE_BG = "#14161b";

// Plain text first; colored tokens replace it once the worker answers. Same text and font, so nothing moves.
function useTokens(req: DiffRequest, file: FileChange | undefined, lines: DiffLine[], theme: ActiveTheme | null): Highlighted | null {
  const lang = file && !file.binary ? langFor(file.path) : null;
  const src = req.source;
  const key = file && lang && theme ? [theme.key, src?.repo, src?.sha, src?.compareTo, file.path, hashText(file.patch)].join("|") : null;
  const [state, setState] = useState<{ key: string; value: Highlighted } | null>(null);

  useEffect(() => {
    if (!key || !file || !lang || !theme || cached(key)) return;
    const stop = new AbortController();
    const sides = src ? diffSides(src.repo, src.sha, src.compareTo, file.path, file.oldPath ?? null).catch(() => null) : Promise.resolve(null);
    sides
      .then((s) => {
        if (stop.signal.aborted) return;
        const plans = [planSide(lines, "old", s?.old), planSide(lines, "new", s?.new)];
        return tokenize({ lang, theme: theme.spec, bg: CODE_BG, docs: plans.map((p) => (p ? { code: p.code, want: p.want } : null)) }, stop.signal).then((res) => {
          if (!res.ok) return;
          const value = { docs: res.docs, at: placeTokens(lines.length, plans, res.docs.map(Boolean)), fg: res.fg };
          remember(key, value);
          if (!stop.signal.aborted) startTransition(() => setState({ key, value }));
        });
      })
      .catch(() => {});
    // Leaving the file cancels its job, so the next file's colors do not wait behind it.
    return () => stop.abort();
    // `key` covers the theme, the file, its patch (and so `lines`) and the revisions.
  }, [key]);

  if (!key) return null;
  return state?.key === key ? state.value : cached(key) ?? null;
}

const fontStyle = (bits: number): CSSProperties | undefined => {
  if (!bits) return undefined;
  const deco = [bits & 4 ? "underline" : "", bits & 8 ? "line-through" : ""].filter(Boolean).join(" ");
  return { fontStyle: bits & 1 ? "italic" : undefined, fontWeight: bits & 2 ? "bold" : undefined, textDecoration: deco || undefined };
};

function Code({ tokens }: { tokens: Token[] }) {
  return <>{tokens.map(([text, color, bits], i) => <span key={i} style={{ color, ...fontStyle(bits) }}>{text}</span>)}</>;
}

// --hang is set whatever the wrap mode (only .wrap reads it), so toggling wrap re-renders no line.
const Line = memo(function Line({ l, packed, at }: { l: DiffLine; packed?: PackedTokens | null; at?: number }) {
  const tokens = packed && at !== undefined ? unpackLine(packed, at, l.text) : null;
  return (
    <div className={`ln ${l.kind}`}>
      <span className="no">{l.oldNo ?? ""}</span>
      <span className="no">{l.newNo ?? ""}</span>
      <span className="mk">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
      <span className="code" style={{ "--hang": `${hangingIndent(l.text)}ch` } as CSSProperties}>{tokens ? <Code tokens={tokens} /> : l.text}</span>
    </div>
  );
});

// Lines go in blocks the browser can skip laying out and painting while they are off screen (content-visibility), and
// colors arrive a block per task, top first: each step re-renders only the block it colors, and a 2,000-line file never
// blocks scrolling for long.
const BLOCK = 200;

// Columns a line takes in a monospace font (tabs to the next stop, wide glyphs as two): the size a skipped block is
// assumed to have until it has been shown once.
function textCols(text: string): number {
  let col = 0;
  for (const ch of text) {
    if (ch === "\t") col += 8 - (col % 8);
    else col += ch.codePointAt(0)! >= 0x1100 ? 2 : 1;
  }
  return col;
}

const Block = memo(function Block({ lines, from, hl }: { lines: DiffLine[]; from: number; hl: Highlighted | null }) {
  const cols = useMemo(() => lines.reduce((m, l) => Math.max(m, textCols(l.text)), 0), [lines]);
  return (
    <div className="diff-block" style={{ "--blk-n": lines.length, "--blk-cols": cols } as CSSProperties}>
      {lines.map((l, i) => {
        const ref = hl ? hl.at[from + i] : undefined;
        return <Line key={i} l={l} packed={ref && hl!.docs[ref[0]]} at={ref?.[1]} />;
      })}
    </div>
  );
});

function useProgress(hl: Highlighted | null, total: number): number {
  const [prog, setProg] = useState<{ of: Highlighted | null; upto: number }>({ of: null, upto: 0 });
  useEffect(() => {
    if (!hl) return;
    let upto = BLOCK;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      upto += BLOCK;
      setProg({ of: hl, upto });
      if (upto < total) timer = setTimeout(step, 0);
    };
    if (upto < total) timer = setTimeout(step, 0);
    return () => clearTimeout(timer);
  }, [hl, total]);
  return prog.of === hl ? prog.upto : BLOCK;
}

const fontVars = (font: EditorFont | null): CSSProperties | undefined =>
  font
    ? ({
      "--code-font": font.family,
      "--code-feat": font.features,
      ...(font.size ? { "--code-size": `${font.size}px`, "--code-lh": `${Math.round(font.size * 1.5)}px` } : {}),
    } as CSSProperties)
    : undefined;

// `closing` and `exitProps` come from the parent's usePresence: onClose only asks to close, the exit plays out there.
export function DiffDrawer({ req, onClose, closing = false, exitProps }: { req: DiffRequest; onClose: () => void; closing?: boolean; exitProps?: Presence<unknown>["exitProps"] }) {
  const [path, setPath] = useState(req.path);
  const [full, setFull] = useStored<boolean>("rgb.diffFullscreen", false, (v) => v === true);
  const [wrap, setWrap] = useStored<boolean>("rgb.diffWrap", false, (v) => v === true);
  const drawerRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => setPath(req.path), [req]);

  useOverlayFocus(closing, drawerRef, () => closeRef.current?.focus());
  const close = () => {
    if (!closing) onClose();
  };

  const idx = Math.max(0, req.files.findIndex((f) => f.path === path));
  const file = req.files[idx];
  const lines = useMemo(() => (file ? parsePatch(file.patch) : []), [file]);
  const blocks = useMemo(() => Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, b) => lines.slice(b * BLOCK, (b + 1) * BLOCK)), [lines]);
  const look = useDiffAppearance();
  useEffect(ensureEditors, []);
  // Until the editor's font is known the lines are laid out but not shown, so they never jump to a new font.
  const [fontWait, setFontWait] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setFontWait(false), FONT_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  const holding = look.followFont && !look.loaded && fontWait;
  const hl = useTokens(req, file, lines, look.theme);
  const upto = useProgress(hl, lines.length);

  const onKey = (e: KeyboardEvent) => {
    if (closing) return;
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
      <button className={`scrim${closing ? " closing" : ""}`} aria-label="diff 닫기" tabIndex={-1} inert={closing} onClick={close} />
      <aside ref={drawerRef} className={`drawer${full ? " full" : ""}${closing ? " closing" : ""}`} role="dialog" aria-modal="true" aria-label={`${req.repoName} diff`} tabIndex={-1}
        inert={closing} aria-hidden={closing || undefined} {...exitProps}>
        <header className="drawer-head">
          <div className="grow min0">
            <div className="tile-sub">{req.repoName} · {req.range}</div>
            <div className="mono trunc drawer-path">{file?.oldPath ? `${file.oldPath} → ${file.path}` : file?.path}</div>
          </div>
          {file && !file.binary && !file.missing && (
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
          <div
            className={`diff${wrap ? " wrap" : ""}${hl ? " hl" : ""}${holding ? " holding" : ""}${look.font ? " editor-font" : ""}${look.font?.size ? " editor-size" : ""}`}
            style={{ ...fontVars(look.font), ...(hl ? { "--code-fg": hl.fg } : {}) } as CSSProperties}
            key={file?.path ?? ""} tabIndex={-1}
          >
            {file?.truncated && <p className="hint pad">파일이 커서 앞부분만 보여 줍니다.</p>}
            {file?.omitted ? <p className="hint pad">변경된 파일이 많아 이 파일의 내용은 읽지 않았습니다.</p>
              : file?.missing ? <p className="hint pad">partial clone이라 이 파일 내용이 로컬에 없습니다.</p>
              : lines.length === 0 && <p className="hint pad">표시할 변경 줄이 없습니다.</p>}
            {blocks.map((b, i) => <Block key={i} lines={b} from={i * BLOCK} hl={hl && i * BLOCK < upto ? hl : null} />)}
          </div>
        </div>
      </aside>
    </>
  );
}
