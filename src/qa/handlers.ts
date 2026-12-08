import type { Channel } from "@tauri-apps/api/core";
import type { TermEvent } from "../lib/terminal";
import { diagramHandlers, type DiagramFailReason } from "./diagrams";
import { buildLog, diffFor, fingerprint, QA_IDENTITY, sidesFor, type MockRepo } from "./model";
import { QA_THEME } from "./theme";

export interface World {
  kind: "synthetic" | "real";
  root: string;
  repos: MockRepo[];
  unwatched: string[];
  // What check_update answers: a newer release, already up to date (default), or a network failure.
  update?: "new" | "none" | "fail";
  // What claude_status answers; "ready" when unset.
  claude?: ClaudeState;
  // How the running (or next) diagram job fails, set by __qa.diagramFail and cleared once used.
  diagramFail?: DiagramFailReason | null;
  // What claude_usage answers; "normal" (42% / 55%) when unset.
  usage?: UsageState;
  // When that snapshot was taken; a probe or a finished diagram moves it to now.
  usageAt?: number;
}

export const USAGE_STATES = ["none", "normal", "warn", "limit", "overage", "stale"] as const;
export type UsageState = (typeof USAGE_STATES)[number];

export const QA_ACCOUNT = { email: "dev@example.com", orgName: "Example Org", plan: "team" };

// Logged in (with the sample account) unless the checklist state says it is not.
export function claudeAccountFor(state: ClaudeState = "ready") {
  if (state === "none") return null;
  if (state === "login") return { loggedIn: false, authMethod: "none", checkedAt: Date.now() };
  return { loggedIn: true, authMethod: "claude.ai", ...QA_ACCOUNT, loginExpiresAt: "2027-01-06T04:28:00.690Z", checkedAt: Date.now() };
}

const HOUR_MS = 3600_000;
const USAGE_LEVELS: Record<Exclude<UsageState, "none">, { status: string; five: [number, string]; seven: [number, string]; overage?: boolean }> = {
  normal: { status: "allowed", five: [0.42, "allowed"], seven: [0.55, "allowed"] },
  warn: { status: "allowed_warning", five: [0.86, "allowed_warning"], seven: [0.62, "allowed"] },
  limit: { status: "rejected", five: [1, "rejected"], seven: [0.93, "allowed_warning"] },
  // Past the 5-hour limit and drawing on extra usage.
  overage: { status: "rejected", five: [1, "rejected"], seven: [0.71, "allowed"], overage: true },
  // Taken six hours ago: the 5-hour window has rolled over since.
  stale: { status: "allowed", five: [0.64, "allowed"], seven: [0.58, "allowed"] },
};

/** The 5-hour window resets on the next whole hour after two hours from now, the week three days out at 09:00. */
export function usageFor(state: UsageState = "normal", observedAt?: number) {
  if (state === "none") return null;
  const level = USAGE_LEVELS[state];
  observedAt ??= Date.now() - (state === "stale" ? 6 * HOUR_MS : 12 * 60_000);
  const five = new Date(observedAt + 2 * HOUR_MS);
  five.setMinutes(0, 0, 0);
  const week = new Date(observedAt + 3 * 24 * HOUR_MS);
  week.setHours(9, 0, 0, 0);
  const [fiveAt, weekAt] = [Math.floor(five.getTime() / 1000), Math.floor(week.getTime() / 1000)];
  return {
    observedAt, status: level.status, rateLimitType: "five_hour", resetsAt: fiveAt, isUsingOverage: !!level.overage, overageStatus: level.overage ? "allowed" : "rejected",
    windows: { fiveHour: { utilization: level.five[0], resetsAt: fiveAt, status: level.five[1] }, sevenDay: { utilization: level.seven[0], resetsAt: weekAt, status: level.seven[1] } },
  };
}

export const CLAUDE_STATES = ["none", "login", "skill", "ready"] as const;
export type ClaudeState = (typeof CLAUDE_STATES)[number];

// The lock checklist's steps in order: not installed, installed but logged out, logged in without Archify, ready.
export function claudeStatusFor(state: ClaudeState = "ready") {
  const found = state !== "none";
  const login = state === "none" ? "unknown" : state === "login" ? "missing" : "ok";
  const skill = state === "ready" || state === "login";
  return {
    cli: found ? { found, path: "/Users/qa/.local/bin/claude", version: "2.1.339" } : { found },
    login, skills: { archify: skill, ocDiagram: skill }, ready: state === "ready", checkedAt: Date.now(),
  };
}

type Args = Record<string, unknown>;

const QA_VERSION = "0.0.0-qa";
type Handler = (args: Args) => unknown;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (min: number, max: number) => wait(min + Math.random() * (max - min));

export const sortedRepos = (world: World) => [...world.repos].sort((a, b) => a.info.name.toLowerCase().localeCompare(b.info.name.toLowerCase()));

function repoAt(world: World, path: unknown) {
  const repo = world.repos.find((r) => r.info.path === path);
  if (!repo) throw `git 레포가 아닙니다: ${String(path)}`;
  return repo;
}

interface Session {
  channel: Channel<TermEvent>;
  cwd: string | null;
  line: string;
}

function fakeShell() {
  const sessions = new Map<string, Session>();
  let seq = 0;
  const send = (s: Session, data: string) => s.channel.onmessage({ kind: "data", data });
  const prompt = (s: Session) => `\x1b[32mqa\x1b[0m ${s.cwd ? s.cwd.split("/").pop() : "~"} % `;
  const run = (s: Session, id: string) => {
    const cmd = s.line.trim();
    s.line = "";
    if (cmd === "exit") {
      send(s, "\r\n");
      s.channel.onmessage({ kind: "exit", code: 0 });
      sessions.delete(id);
      return;
    }
    const out = !cmd ? "" : cmd === "pwd" ? (s.cwd ?? "/Users/qa") : cmd === "clear" ? "\x1b[2J\x1b[H" : `qa-shell: ${cmd}`;
    send(s, `\r\n${out}${out && !out.startsWith("\x1b") ? "\r\n" : ""}${prompt(s)}`);
  };
  const get = (id: unknown) => {
    const s = sessions.get(String(id));
    if (!s) throw `터미널을 찾지 못했습니다: ${String(id)}`;
    return s;
  };
  return {
    terminal_open: ({ cwd, onEvent, claude }: Args) => {
      const id = `qa-term-${++seq}`;
      const s: Session = { channel: onEvent as Channel<TermEvent>, cwd: (cwd as string | null) ?? null, line: "" };
      sessions.set(id, s);
      const launch = claude as { kind: string; id?: string } | null | undefined;
      // Stands in for claude starting in the shell; the real prompt is built by the Rust side from the stored diagram.
      const intro = !launch ? "" : launch.kind === "refine" ? `[qa] claude --add-dir <다이어그램 폴더> "<다이어그램 ${launch.id}을 다듬는 첫 요청>"\r\n` : "[qa] claude (로그인 안내가 여기서 이어집니다)\r\n";
      setTimeout(() => send(s, `${intro}QA 모드 가짜 셸입니다. 입력한 줄을 그대로 돌려줍니다 (pwd, clear, exit).\r\n${prompt(s)}`), 30);
      return id;
    },
    terminal_write: ({ id, data }: Args) => {
      const s = get(id);
      const text = String(data);
      if (text.startsWith("\x1b")) return;
      for (const ch of text) {
        if (ch === "\r" || ch === "\n") run(s, String(id));
        else if (ch === "\x7f") {
          if (s.line) {
            s.line = s.line.slice(0, -1);
            send(s, "\b \b");
          }
        } else if (ch === "\x03") {
          s.line = "";
          send(s, `^C\r\n${prompt(s)}`);
        } else if (ch >= " ") {
          s.line += ch;
          send(s, ch);
        }
      }
    },
    terminal_resize: ({ id }: Args) => void get(id),
    terminal_ack: () => undefined,
    terminal_close: ({ id }: Args) => void sessions.delete(String(id)),
  };
}

export function createHandlers(world: World): Record<string, Handler> {
  return {
    scan_repos: async ({ root }) => {
      await jitter(50, 200);
      if (root !== world.root) throw `폴더가 없습니다: ${String(root)}`;
      return sortedRepos(world).map((r) => r.info);
    },
    repo_log: async ({ path, limit, filter }) => {
      await jitter(20, 150);
      return buildLog(repoAt(world, path), (limit as number | null) ?? 200, filter as string | null);
    },
    commit_diff: async ({ path, sha, compareTo }) => {
      await jitter(30, 120);
      return diffFor(repoAt(world, path), String(sha), compareTo as string | null);
    },
    diff_sides: async ({ path, sha, compareTo, file, oldFile }) => {
      await jitter(10, 60);
      const entry = diffFor(repoAt(world, path), String(sha), compareTo as string | null).find((f) => f.path === file && (f.oldPath ?? null) === (oldFile ?? null));
      if (!entry) throw `diff에 없는 파일입니다: ${String(file)}`;
      return sidesFor(entry);
    },
    // VS Code "installed" with Dark Modern and D2Coding; Cursor missing, so its option shows the fallback note.
    editor_theme: async ({ app }) => {
      await jitter(10, 40);
      const code = app === "code";
      return {
        app, installed: code, setting: code ? "Default Dark Modern" : null, label: code ? "Dark Modern" : null, theme: code ? QA_THEME : null,
        problem: code ? null : "기본 테마 파일을 찾지 못했습니다",
        fontFamily: code ? "D2Coding ligature, Menlo, Monaco, 'Courier New', monospace" : null, fontSize: null, fontLigatures: code ? true : null,
      };
    },
    fetch_repo: async ({ path }) => {
      const repo = repoAt(world, path);
      await jitter(300, 900);
      if (repo.error) throw repo.error;
      if (repo.fetchError) throw repo.fetchError;
      return false;
    },
    repo_status: ({ path }) => fingerprint(repoAt(world, path)).uncommitted,
    repo_fingerprint: ({ path }) => fingerprint(repoAt(world, path)),
    git_identity: () => QA_IDENTITY,
    watch_repos: ({ paths }) => (paths as string[]).filter((p) => world.unwatched.includes(p)),
    open_in: ({ path, target, app }) => console.info(`[qa] open_in ${String(target)}${app ? ` (${String(app)})` : ""}: ${String(path)}`),
    installed_apps: () => ({ editors: ["Visual Studio Code", "Cursor"], terminals: ["Terminal", "iTerm", "Ghostty"] }),
    check_update: async () => {
      await jitter(200, 600);
      if (world.update === "fail") throw "네트워크에 연결하지 못했습니다";
      const latest = world.update === "new" ? "9.9.9" : QA_VERSION;
      return { current: QA_VERSION, latest, newer: world.update === "new", url: `https://github.com/jiran-hoyeon722/canopy/releases/tag/v${latest}` };
    },
    claude_status: async () => {
      await jitter(80, 250);
      return claudeStatusFor(world.claude);
    },
    claude_account: async () => {
      await jitter(30, 120);
      return claudeAccountFor(world.claude);
    },
    claude_usage: async () => {
      await jitter(10, 60);
      return usageFor(world.usage, world.usageAt);
    },
    // Stands in for the one tiny haiku call: about a second, then the limits as of now.
    claude_usage_probe: async () => {
      await wait(1000);
      if (world.claude === "none" || world.claude === "login") throw "Claude Code 로그인이 필요합니다";
      if (!world.usage || world.usage === "none") world.usage = "normal";
      world.usageAt = Date.now();
      return usageFor(world.usage, world.usageAt);
    },
    ...fakeShell(),
    ...diagramHandlers(() => sortedRepos(world), Date.now(), {
      takeFailure: () => {
        const reason = world.diagramFail ?? null;
        world.diagramFail = null;
        return reason;
      },
      // A run that failed on login means claude_status now reports logged out, as the Rust side does.
      onAuthFailure: () => void (world.claude = "login"),
      // Every real run reports the limits; the runner stores them before the job's last event.
      onRunEnd: () => {
        if (!world.usage || world.usage === "none") world.usage = "normal";
        world.usageAt = Date.now();
      },
    }),
    "plugin:dialog|open": () => world.root,
    "plugin:app|version": () => QA_VERSION,
    "plugin:opener|open_url": ({ url }) => console.info(`[qa] open_url: ${String(url)}`),
    // Rejecting sends the app down its CSS zoom fallback, which is what a browser can show.
    "plugin:webview|set_webview_zoom": () => Promise.reject("QA 모드: 웹뷰 줌 대신 CSS zoom을 씁니다"),
  };
}

export function dispatch(handlers: Record<string, Handler>, cmd: string, args: unknown) {
  const handler = handlers[cmd];
  if (!handler) {
    console.error(`[qa] 목(mock)이 없는 invoke 명령: ${cmd}`, args);
    return Promise.reject(`QA 모드: 처리하지 않는 명령입니다: ${cmd}`);
  }
  try {
    return Promise.resolve(handler((args ?? {}) as Args));
  } catch (e) {
    return Promise.reject(e);
  }
}
