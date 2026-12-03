import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { rankCommands, type PaletteCommand } from "../lib/palette";

interface Props {
  commands: PaletteCommand[];
  onClose: () => void;
}

export function CommandPalette({ commands, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const results = useMemo(() => rankCommands(commands, query), [commands, query]);
  const cur = Math.min(active, results.length - 1);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${cur}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [cur]);

  // Close first, then run: commands that move focus or scroll must not have it pulled back to the palette's opener.
  const run = (c: PaletteCommand | undefined) => {
    if (!c) return;
    onClose();
    requestAnimationFrame(() => c.run());
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = results.length;
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) setActive(n ? (cur + 1) % n : 0);
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) setActive(n ? (cur - 1 + n) % n : 0);
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(Math.max(0, n - 1));
    else if (e.key === "Enter") run(results[cur]);
    else if (e.key === "Escape") onClose();
    // aria-modal: the input is the dialog's only stop, so Tab stays on it instead of reaching the board behind the scrim.
    else if (e.key === "Tab") return e.preventDefault();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const optionId = (i: number) => `${listId}-opt-${i}`;
  let lastGroup = "";

  return (
    <>
      <button className="scrim" aria-label="명령 팔레트 닫기" tabIndex={-1} onClick={onClose} />
      <div className="palette" role="dialog" aria-modal="true" aria-label="명령 팔레트">
        <input
          className="palette-input" autoFocus placeholder="명령 또는 레포 이름 입력…" value={query}
          role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={results.length ? optionId(cur) : undefined}
          onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey}
        />
        <div ref={listRef} id={listId} role="listbox" aria-label="명령" className="palette-list">
          {results.length === 0 && <div className="palette-empty">일치하는 명령이 없습니다.</div>}
          {results.map((c, i) => {
            const head = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            return [
              head && <div key={`g-${head}-${i}`} className="palette-group" role="presentation">{head}</div>,
              <div key={c.id} id={optionId(i)} data-index={i} role="option" aria-selected={i === cur}
                className={`palette-item${i === cur ? " on" : ""}`}
                onMouseMove={() => i !== cur && setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => run(c)}>
                <span className="trunc grow">{c.label}</span>
                {c.hint && <span className="kbd">{c.hint}</span>}
              </div>,
            ];
          })}
        </div>
      </div>
    </>
  );
}
