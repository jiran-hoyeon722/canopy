import { useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import {
  accountSubline, authLabel, formatCost, formatDate, formatReset, formatResetFull, initialOf, isPast, LIST_PRICE_TIP, meterTone, monthSummary,
  percent, PROBE_COST_HINT, type UsageWindow,
} from "../lib/claudeUsage";
import { formatAgo } from "../lib/time";
import { minuteClock, useClockWhile } from "../lib/clock";
import type { ClaudeAccountState, ClaudeUsageState } from "../hooks/useClaudeUsage";
import type { GateStep } from "../lib/diagramUi";
import type { DiagramMeta } from "../lib/diagrams";

const ALWAYS = { current: true };

// ---------- account ----------

interface AccountProps {
  state: ClaudeAccountState;
  step: GateStep;
  /** Opens the app's terminal running `claude` (to log in, switch accounts or log out). */
  onTerminal: () => void;
}

/** The profile line at the foot of the repo column; a click shows the login details and where to change them. */
export function AccountFooter({ state, step, onTerminal }: AccountProps) {
  const { account, loaded, checking, recheck } = state;
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const on = !!account?.loggedIn;
  const noCli = step === "cli";

  useLayoutEffect(() => {
    if (open) popRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [open]);

  const close = (back = true) => {
    setOpen(false);
    if (back) requestAnimationFrame(() => btnRef.current?.focus());
  };

  const name = on ? (account.email ?? account.orgName ?? "Claude 계정") : noCli ? "Claude Code 없음" : "Claude 계정 연결 안 됨";
  const sub = on ? accountSubline(account) : noCli ? "설치가 필요합니다" : "로그인 필요";
  const expires = account?.loginExpiresAt ? formatDate(account.loginExpiresAt) : undefined;

  if (!loaded) {
    return (
      <div className="dgp-account" aria-busy="true">
        <span className="dgp-avatar off" aria-hidden="true" />
        <span className="dgp-account-text"><span className="dgp-account-name dim">Claude 계정 확인 중…</span></span>
      </div>
    );
  }

  return (
    <div className="dgp-account-wrap">
      <button ref={btnRef} className={`dgp-account${open ? " open" : ""}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={`Claude 계정: ${name}${sub ? ` · ${sub}` : ""} · ${on ? "로그인됨" : "로그인 필요"}`} onClick={() => setOpen((o) => !o)}>
        <span className={`dgp-avatar${on ? "" : " off"}`} aria-hidden="true">{on ? initialOf(account) : "?"}</span>
        <span className="dgp-account-text">
          <span className="dgp-account-name trunc" data-tip={on && account.email ? account.email : undefined}>{name}</span>
          {sub && <span className="dgp-account-sub trunc">{sub}</span>}
        </span>
        <span className={`dgp-status-dot${on ? " ok" : " warn"}`} data-tip={on ? "로그인됨" : "로그인 필요"} aria-hidden="true" />
      </button>

      {open && (
        <>
          <button className="scrim-clear" aria-label="계정 정보 닫기" tabIndex={-1} onClick={() => close(false)} />
          <div ref={popRef} role="dialog" aria-labelledby={titleId} className="dgp-account-pop"
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              e.stopPropagation();
              close();
            }}>
            <div className="dgp-pop-head">
              <span className={`dgp-avatar lg${on ? "" : " off"}`} aria-hidden="true">{on ? initialOf(account) : "?"}</span>
              <div className="min0">
                <div id={titleId} className="dgp-pop-title trunc" data-tip={on ? account.email : undefined}>{name}</div>
                {on && accountSubline(account) && <div className="dgp-pop-sub trunc">{accountSubline(account)}</div>}
              </div>
            </div>
            {on ? (
              <dl className="dgp-pop-facts">
                <div><dt>상태</dt><dd><span className="dgp-status-dot ok" aria-hidden="true" />로그인됨</dd></div>
                <div><dt>로그인 방식</dt><dd>{authLabel(account.authMethod)}</dd></div>
                {expires && <div><dt>로그인 만료일</dt><dd>{expires}</dd></div>}
              </dl>
            ) : (
              <p className="dgp-pop-note">
                {noCli ? "이 Mac에 Claude Code가 설치되어 있지 않습니다. 다이어그램 페이지의 안내에 따라 먼저 설치하세요." : "Canopy 안의 터미널에서 claude를 열고 안내에 따라 로그인합니다."}
              </p>
            )}
            {on && <p className="dgp-pop-note">계정 전환·로그아웃은 터미널에서 claude로 합니다.</p>}
            <div className="dgp-pop-actions">
              {!noCli && (
                <button className={`btn sm${on ? "" : " primary"}`} onClick={() => { close(false); onTerminal(); }}>
                  {on ? "터미널 열기" : "터미널에서 로그인"}
                </button>
              )}
              <button className="btn sm" disabled={checking} onClick={recheck}>{checking ? "확인 중…" : "다시 확인"}</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---------- usage ----------

function Meter({ label, w, now }: { label: string; w: UsageWindow | undefined; now: number }) {
  if (!w) {
    return (
      <div className="dg-meter">
        <div className="dg-meter-line"><span>{label}</span><span className="dg-meter-pct dim">—</span></div>
        <div className="dg-meter-bar" aria-hidden="true" />
        <div className="dg-meter-reset">정보 없음</div>
      </div>
    );
  }
  const past = isPast(w, now);
  const tone = past ? "normal" : meterTone(w);
  const pct = past ? "—" : percent(w.utilization);
  const fill = past ? 0 : Math.min(1, Math.max(0, w.utilization));
  const reset = w.resetsAt === undefined ? null : past ? "재설정됨 · 다시 확인하면 갱신됩니다" : `재설정 ${formatReset(w.resetsAt, now)}`;
  return (
    <div className={`dg-meter ${tone}`}>
      <div className="dg-meter-line">
        <span>{label}</span>
        <span className="dg-meter-pct tabular">{pct}</span>
      </div>
      <div className="dg-meter-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={past ? undefined : Math.round(w.utilization * 100)}
        aria-valuetext={past ? "재설정됨" : `${pct}${tone === "over" ? ", 한도 도달" : tone === "warn" ? ", 한도 임박" : ""}`}>
        <span style={{ width: `${fill * 100}%` }} />
      </div>
      {reset && <div className="dg-meter-reset tabular" data-tip={w.resetsAt !== undefined && !past ? `${formatResetFull(w.resetsAt)}에 재설정됩니다` : undefined}>{reset}</div>}
    </div>
  );
}

/** "이번 달 Canopy로 만든 다이어그램 3개 · 약 $2.10 (정가 환산) · 평균 4분" */
export function MonthLine({ list, now }: { list: DiagramMeta[]; now: number }) {
  const m = monthSummary(list, now);
  if (!m.count) return <p className="dg-usage-month">이번 달 Canopy로 만든 다이어그램이 아직 없습니다</p>;
  return (
    <p className="dg-usage-month">
      <span>이번 달 Canopy로 만든 다이어그램 {m.count}개</span>
      {m.costUsd !== undefined && (
        <>
          <span aria-hidden="true"> · </span>
          <span className="dg-usage-cost" tabIndex={0}
            data-tip={`${LIST_PRICE_TIP}${m.costed < m.count ? `\n비용이 기록되기 전에 만든 ${m.count - m.costed}개는 빠져 있습니다.` : ""}`}>
            약 {formatCost(m.costUsd)} <span className="dg-usage-note">(정가 환산)</span>
          </span>
        </>
      )}
      {m.avgMs !== undefined && <><span aria-hidden="true"> · </span><span>평균 {Math.max(1, Math.round(m.avgMs / 60_000))}분</span></>}
    </p>
  );
}

interface StripProps {
  state: ClaudeUsageState;
  diagrams: DiagramMeta[];
  /** Claude Code is installed and logged in: the probe can run. */
  canProbe: boolean;
}

/** The account's 5-hour and weekly limits as the last claude run reported them, and what Canopy has drawn this month. */
export function UsageStrip({ state, diagrams, canProbe }: StripProps) {
  const { usage, probing, error, probe } = state;
  // The minute clock re-renders the strip; the time itself is read fresh, so a snapshot newer than the last tick is not "in the future".
  const [tick] = useClockWhile(minuteClock, ALWAYS);
  const now = Math.max(tick, Date.now());
  const titleId = useId();
  const check = (
    <button className="link-btn" disabled={probing || !canProbe} data-tip={canProbe ? PROBE_COST_HINT : "Claude Code에 로그인하면 확인할 수 있습니다"} onClick={probe}>
      {probing ? <><Icon name="arc" size={11} className="spin" /> 확인 중…</> : "지금 확인"}
    </button>
  );
  return (
    <section className="dg-usage" aria-labelledby={titleId}>
      <h3 id={titleId} className="sr">Claude 사용량</h3>
      {usage ? (
        <>
          <div className="dg-usage-meters">
            <Meter label="5시간 사용량" w={usage.windows.fiveHour} now={now} />
            <Meter label="주간 사용량" w={usage.windows.sevenDay} now={now} />
          </div>
          {usage.isUsingOverage && <p className="dg-usage-overage">한도를 넘어 추가 사용량으로 쓰는 중입니다</p>}
          <div className="dg-usage-foot">
            <MonthLine list={diagrams} now={now} />
            <span className="dg-usage-checked">
              <span className="tabular" data-tip={new Date(usage.observedAt).toLocaleString("ko-KR")}>마지막 확인 {formatAgo(usage.observedAt, now)}</span>
              {check}
            </span>
          </div>
        </>
      ) : (
        <div className="dg-usage-foot">
          <p className="dg-usage-empty">아직 사용량 정보가 없습니다 — 다이어그램을 만들거나 {check}을 누르면 표시됩니다</p>
          <MonthLine list={diagrams} now={now} />
        </div>
      )}
      {error && <p className="dg-usage-error" role="alert">확인하지 못했습니다: {error}</p>}
    </section>
  );
}
