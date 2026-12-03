import { useCallback, useRef, useState } from "react";
import { CUSTOM, LANE_PRESETS, laneVar, lowContrast, MIN_CONTRAST, pickPreset, resetCustom, setCustomColor, themeColors, type LaneTheme } from "../lib/theme";

function Swatches({ colors }: { colors: readonly string[] }) {
  return (
    <span className="swatches" aria-hidden="true">
      {colors.map((c, i) => <span key={i} style={{ background: c }} />)}
    </span>
  );
}

export function ThemePanel({ theme, onChange }: { theme: LaneTheme; onChange: (t: LaneTheme) => void }) {
  const [draft, setDraft] = useState<{ i: number; c: string } | null>(null);
  const latest = useRef({ theme, onChange });
  latest.current = { theme, onChange };
  const colors = themeColors(theme);
  const custom = (theme.custom ?? colors).map((c, i) => (draft?.i === i ? draft.c : c));
  const weak = theme.preset === CUSTOM ? lowContrast(custom) : 0;

  // While a color is dragged only the CSS variable moves; the theme is saved once the picker commits (native change).
  const inputsRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const commit = (e: Event) => {
      const input = e.target as HTMLInputElement;
      const { theme: t, onChange: save } = latest.current;
      setDraft(null);
      save(setCustomColor(t, Number(input.dataset.lane), input.value));
    };
    el.addEventListener("change", commit);
    return () => el.removeEventListener("change", commit);
  }, []);

  const preview = (i: number, c: string) => {
    setDraft({ i, c });
    document.documentElement.style.setProperty(laneVar(i), c);
  };

  return (
    <div className="theme-panel">
      <div role="radiogroup" aria-label="색상 프리셋" className="theme-list">
        {LANE_PRESETS.map((p) => (
          <label key={p.id} className={`theme-opt${theme.preset === p.id ? " on" : ""}`}>
            <input type="radio" name="lane-theme" checked={theme.preset === p.id} onChange={() => onChange(pickPreset(theme, p.id))} />
            <span className="theme-name">{p.label}<span className="dim small">{p.note}</span></span>
            <Swatches colors={p.colors} />
          </label>
        ))}
        <label className={`theme-opt${theme.preset === CUSTOM ? " on" : ""}`}>
          <input type="radio" name="lane-theme" checked={theme.preset === CUSTOM} onChange={() => onChange(pickPreset(theme, CUSTOM))} />
          <span className="theme-name">사용자 지정<span className="dim small">색을 하나씩 고르기</span></span>
          <Swatches colors={custom} />
        </label>
      </div>
      {theme.preset === CUSTOM && (
        <div className="theme-custom">
          <div className="theme-inputs" ref={inputsRef}>
            {custom.map((c, i) => (
              <input key={i} type="color" data-lane={i} aria-label={`레인 ${i + 1} 색상`} data-tip={`레인 ${i + 1} 색 바꾸기`} value={c.toLowerCase()}
                onChange={(e) => preview(i, e.target.value)} />
            ))}
          </div>
          <div className="row gap6">
            <span className={`small ${weak ? "del" : "dim"}`}>
              {weak ? `${weak}개 색이 배경 대비 ${MIN_CONTRAST}:1 미만` : "모든 색이 배경 대비 충분"}
            </span>
            <button className="btn push" data-tip="사용자 지정 색을 처음 색으로 되돌리기" onClick={() => onChange(resetCustom())}>기본값으로</button>
          </div>
        </div>
      )}
    </div>
  );
}
