import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Icon } from "./Icon";
import {
  accountSubline, authLabel, formatCost, formatDate, formatReset, formatResetFull, initialOf, isPast, LIST_PRICE_TIP, meterTone, monthSummary,
  percent, PROBE_COST_HINT, type UsageWindow,
} from "../lib/claudeUsage";
import { formatAgo } from "../lib/time";
import { minuteClock, useClockWhile } from "../lib/clock";
import { observeSize } from "../lib/resize";
import type { ClaudeAccountState, ClaudeUsageState } from "../hooks/useClaudeUsage";
import type { GateStep } from "../lib/diagramUi";
import type { DiagramMeta } from "../lib/diagrams";

const ALWAYS = { current: true };

/** Gives `ref` the tooltip `text` only while the text is cut off. */
function useOverflowTip(ref: RefObject<HTMLElement | null>, text: string | undefined) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => {
      if (text && el.scrollWidth > el.clientWidth) el.dataset.tip = text;
      else delete el.dataset.tip;
    };
    sync();
    return observeSize(el, sync);
  }, [ref, text]);
}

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
  const nameRef = useRef<HTMLSpanElement>(null);
  const titleId = useId();
  const on = !!account?.loggedIn;
  const noCli = step === "cli";
  const statusText = on ? "로그인됨" : noCli ? "설치 필요" : "로그인 필요";
  useOverflowTip(nameRef, on ? account.email : undefined);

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
        aria-label={`Claude 계정: ${name}${sub ? ` · ${sub}` : ""} · ${statusText}`} onClick={() => setOpen((o) => !o)}>
        <span className={`dgp-avatar${on ? "" : " off"}`} aria-hidden="true">{on ? initialOf(account) : "?"}</span>
        <span className="dgp-account-text">
          <span ref={nameRef} className="dgp-account-name trunc">{name}</span>
          {sub && <span className="dgp-account-sub trunc">{sub}</span>}
        </span>
        <span className={`dgp-status-dot${on ? " ok" : " warn"}`} data-tip={statusText} aria-hidden="true" />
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
            <div id={titleId} className="dgp-pop-title">{on ? "Claude 계정 정보" : name}</div>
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
            {on && <p className="dgp-pop-note">계정 전환·로그아웃은 터미널의 <code>claude</code>에서 합니다.</p>}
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
  const at = w.resetsAt === undefined ? undefined : formatReset(w.resetsAt, now);
  const reset = past
    ? "재설정됨 · 다시 확인하면 갱신됩니다"
    : tone === "over"
      ? at ? `한도 도달 · ${at}에 다시 쓸 수 있습니다` : "한도 도달"
      : at && `재설정 ${at}`;
  return (
    <div className={`dg-meter ${tone}`}>
      <div className="dg-meter-line">
        <span>{label}</span>
        <span className="dg-meter-pct tabular">{tone === "warn" && <span className="dg-meter-flag">한도 임박</span>}{pct}</span>
      </div>
      <div className="dg-meter-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={past ? undefined : Math.round(w.utilization * 100)}
        aria-valuetext={past ? "재설정됨" : `${pct}${tone === "over" ? ", 한도 도달" : tone === "warn" ? ", 한도 임박" : ""}`}>
        <span style={{ width: `${fill * 100}%` }} />
      </div>
      {reset && <div className="dg-meter-reset tabular" data-tip={w.resetsAt !== undefined && !past ? `${formatResetFull(w.resetsAt)}에 재설정됩니다` : undefined}>{reset}</div>}
    </div>
  );
}

/** "이번 달 Canopy 전체 다이어그램 3개 · 약 $2.10 (정가 환산) · 평균 4분" */
export function MonthLine({ list, now }: { list: DiagramMeta[]; now: number }) {
  const m = monthSummary(list, now);
  if (!m.count) return <p className="dg-usage-month">이번 달 Canopy로 만든 다이어그램이 아직 없습니다</p>;
  return (
    <p className="dg-usage-month">
      <span>이번 달 Canopy 전체 다이어그램 {m.count}개</span>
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

/** The limits one of the two windows has hit, as a line for the composer; null while there is room. */
export function limitNotice(usage: ClaudeUsageState["usage"], now = Date.now()): string | null {
  // Over the limit but drawing on extra usage: runs still go through.
  if (!usage || usage.isUsingOverage) return null;
  const hit = ([["5시간", usage.windows.fiveHour], ["주간", usage.windows.sevenDay]] as const).find(([, w]) => w && !isPast(w, now) && meterTone(w) === "over");
  if (!hit) return null;
  const [name, w] = hit;
  const at = w!.resetsAt === undefined ? "" : ` ${formatReset(w!.resetsAt, now)} 이후 다시 쓸 수 있습니다.`;
  return `${name} 사용량 한도에 도달해 지금 만들면 실패할 수 있습니다.${at}`;
}

const PROBE_BLOCKED: Partial<Record<GateStep, string>> = {
  checking: "Claude Code 상태를 확인하는 중입니다",
  cli: "Claude Code를 설치하고 로그인하면 확인할 수 있습니다",
  login: "Claude Code에 로그인하면 확인할 수 있습니다",
};

interface StripProps {
  state: ClaudeUsageState;
  diagrams: DiagramMeta[];
  /** Where the Claude Code check stands: the probe runs only once it is installed and logged in. */
  step: GateStep;
}

/** The account's 5-hour and weekly limits as the last claude run reported them, and what Canopy has drawn this month. */
export function UsageStrip({ state, diagrams, step }: StripProps) {
  const { usage, probing, error, probe } = state;
  // The minute clock re-renders the strip; the time itself is read fresh, so a snapshot newer than the last tick is not "in the future".
  const [tick] = useClockWhile(minuteClock, ALWAYS);
  const now = Math.max(tick, Date.now());
  const titleId = useId();
  const blocked = PROBE_BLOCKED[step];
  // Logged out or no CLI: the numbers are whatever the last account reported, so they stay but say so.
  const stale = step === "cli" || step === "login";
  const check = (
    <button className="link-btn" disabled={probing || !!blocked} data-tip={blocked ?? PROBE_COST_HINT} onClick={probe}>
      {probing ? <><Icon name="arc" size={11} className="spin" /> 확인 중…</> : "사용량 확인"}
    </button>
  );
  const ago = formatAgo(usage?.observedAt ?? now, now);
  return (
    <section className="dg-usage" aria-labelledby={titleId}>
      <div className="dg-usage-head">
        <h3 id={titleId}>Claude 계정 사용량 <span className="dg-usage-scope">· 모든 저장소</span></h3>
        {usage && (
          <span className="dg-usage-checked">
            {stale && <span className="dg-usage-stale">{step === "cli" ? "Claude Code 없음 · " : "로그인 전 "}마지막 기록</span>}
            <span className="tabular" data-tip={new Date(usage.observedAt).toLocaleString("ko-KR")}>{stale ? `· ${ago}` : ago === "방금" ? "방금 확인함" : `마지막 확인 ${ago}`}</span>
            {check}
          </span>
        )}
      </div>
      {usage ? (
        <>
          <div className={`dg-usage-meters${stale ? " stale" : ""}`}>
            <Meter label="5시간 사용량" w={usage.windows.fiveHour} now={now} />
            <Meter label="주간 사용량" w={usage.windows.sevenDay} now={now} />
          </div>
          {usage.isUsingOverage && <p className="dg-usage-overage">한도를 넘어 추가 사용량으로 쓰는 중입니다</p>}
          <div className="dg-usage-foot">
            <MonthLine list={diagrams} now={now} />
          </div>
        </>
      ) : (
        <div className="dg-usage-foot">
          {probing ? (
            <p className="dg-usage-empty probing" role="status"><Icon name="arc" size={11} className="spin" /> 사용량을 확인하는 중…</p>
          ) : (
            <p className="dg-usage-empty">아직 사용량 정보가 없습니다 — 다이어그램을 만들거나 {check}을 누르면 표시됩니다</p>
          )}
          <MonthLine list={diagrams} now={now} />
        </div>
      )}
      {error && <p className="dg-usage-error" role="alert">확인하지 못했습니다: {error}</p>}
    </section>
  );
}
