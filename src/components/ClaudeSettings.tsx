import { openUrl } from "@tauri-apps/plugin-opener";
import type { SettingItem, SettingSection } from "./Settings";
import type { ClaudeStatusState } from "../hooks/useClaudeStatus";
import { CLAUDE_INSTALL_COMMAND, CLAUDE_SETUP_URL } from "../lib/claude";
import { formatAgo } from "../lib/time";

type Tone = "ok" | "need" | "wait";

const Value = ({ tone, children }: { tone: Tone; children: string }) => <span className={`set-value claude-value ${tone}`}>{children}</span>;

const KEYWORDS = ["claude", "claude code", "클로드", "다이어그램", "diagram", "연동"];

export function claudeSection({ status: s, checking, error, recheck }: ClaudeStatusState): SettingSection {
  const pending = <Value tone="wait">{error ? "확인 실패" : "확인 중…"}</Value>;
  const cliFound = !!s?.cli.found;
  // One step needs action at a time (install, then login, then skill), as in the setup checklist; later ones wait.
  const step = !s ? null : !cliFound ? "cli" : s.login === "missing" ? "login" : !s.skills.archify ? "skill" : null;
  const items: SettingItem[] = [
    {
      id: "claude.cli", label: "Claude Code 설치", keywords: [...KEYWORDS, "설치", "install", "cli", "버전"],
      hint: !s ? undefined : cliFound ? s.cli.path : `터미널에서 ${CLAUDE_INSTALL_COMMAND} 로 설치합니다`,
      control: !s ? pending : cliFound ? <Value tone="ok">{s.cli.version ?? "설치됨"}</Value> : <Value tone="need">없음</Value>,
    },
    {
      id: "claude.login", label: "Claude 계정 로그인", keywords: [...KEYWORDS, "로그인", "login", "계정", "account"],
      hint: s && cliFound && s.login === "missing" ? "터미널에서 claude를 열고 안내에 따라 로그인합니다" : s?.login === "unknown" && cliFound ? "로그인 상태를 확인하지 못했습니다. 다이어그램을 만들 때 다시 확인합니다" : undefined,
      control: !s ? pending : !cliFound ? <Value tone="wait">대기</Value>
        : s.login === "ok" ? <Value tone="ok">로그인됨</Value> : s.login === "missing" ? <Value tone="need">필요</Value> : <Value tone="wait">알 수 없음</Value>,
    },
    {
      id: "claude.skill", label: "다이어그램 스킬", keywords: [...KEYWORDS, "스킬", "skill", "archify"],
      hint: step === "skill" ? "~/.claude/skills/archify 에 Archify 스킬이 있어야 하고, node가 설치돼 있어야 합니다" : undefined,
      control: !s ? pending : s.skills.archify ? <Value tone="ok">Archify</Value> : step === "skill" ? <Value tone="need">필요</Value> : <Value tone="wait">대기</Value>,
    },
    {
      id: "claude.ocSkill", label: "oc 저장소 전용 스킬", keywords: [...KEYWORDS, "스킬", "skill", "oc-diagram"],
      hint: s && !s.skills.ocDiagram ? "없어도 됩니다. oc 저장소도 Archify로 그립니다" : "oc 저장소 4곳은 /oc-diagram으로 그립니다",
      control: !s ? pending : s.skills.ocDiagram ? <Value tone="ok">oc-diagram</Value> : <Value tone="wait">없음</Value>,
    },
    {
      id: "claude.check", label: "상태 확인", keywords: [...KEYWORDS, "다시 확인", "설치 방법"],
      hint: `${s?.checkedAt ? `마지막 확인: ${formatAgo(s.checkedAt)}. ` : ""}창으로 돌아오면 자동으로 다시 확인합니다`,
      control: (
        <div className="row gap6">
          <button className="btn" disabled={checking} data-tip="Claude Code 설치·로그인·스킬을 지금 다시 확인" onClick={recheck}>{checking ? "확인 중…" : "지금 다시 확인"}</button>
          <button className="btn" data-tip={`브라우저에서 Claude Code 공식 설치 문서 열기\n${CLAUDE_SETUP_URL}`} onClick={() => openUrl(CLAUDE_SETUP_URL).catch(() => {})}>설치 방법 보기</button>
        </div>
      ),
      body: (
        <>
          {error && <p className="error set-note" role="alert">{error}</p>}
          <p className="dim small set-note">로그인 정보는 Canopy가 읽거나 저장하지 않습니다.</p>
        </>
      ),
    },
  ];
  return {
    id: "claude", nav: "앱", title: "Claude 연동", icon: "terminal",
    description: "다이어그램은 이 Mac에 설치된 Claude Code가 그립니다. 설치·로그인·스킬 상태입니다",
    groups: [{ title: "Claude Code", items }],
  };
}
