import { useEffect, useMemo, useState } from "react";
import { parsePatch } from "../lib/diff";
import type { DiffRequest } from "./RepoTile";
import { Icon } from "./Icon";

export function DiffDrawer({ req, onClose }: { req: DiffRequest; onClose: () => void }) {
  const [path, setPath] = useState(req.path);
  useEffect(() => setPath(req.path), [req]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const file = req.files.find((f) => f.path === path) ?? req.files[0];
  const lines = useMemo(() => (file ? parsePatch(file.patch) : []), [file]);

  return (
    <>
      <button className="scrim" aria-label="diff 닫기" onClick={onClose} />
      <aside className="drawer" aria-label="diff">
        <header className="drawer-head">
          <div className="grow min0">
            <div className="tile-sub">{req.repoName} · {req.range}</div>
            <div className="mono trunc drawer-path">{file?.oldPath ? `${file.oldPath} → ${file.path}` : file?.path}</div>
          </div>
          {file && !file.binary && (
            <span className="small"><span className="add">+{file.additions}</span> <span className="del">−{file.deletions}</span></span>
          )}
          <button className="icon-btn" aria-label="닫기" onClick={onClose}><Icon name="close" size={16} /></button>
        </header>
        <div className="drawer-body">
          <nav className="drawer-files" aria-label="파일">
            {req.files.map((f) => (
              <button key={f.path} className={`file-item${f.path === file?.path ? " on" : ""}`} onClick={() => setPath(f.path)} title={f.path}>
                <span className={`st st-${f.status}`}>{f.status}</span>
                <span className="trunc grow">{f.path.slice(f.path.lastIndexOf("/") + 1)}</span>
              </button>
            ))}
          </nav>
          <div className="diff">
            {file?.truncated && <p className="hint pad">파일이 커서 앞부분만 보여 줍니다.</p>}
            {lines.length === 0 && <p className="hint pad">표시할 변경 줄이 없습니다.</p>}
            {lines.map((l, i) => (
              <div key={i} className={`ln ${l.kind}`}>
                <span className="no">{l.oldNo ?? ""}</span>
                <span className="no">{l.newNo ?? ""}</span>
                <span className="mk">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}</span>
                <span className="code">{l.text}</span>
              </div>
            ))}
          </div>
        </div>
      </aside>
    </>
  );
}
