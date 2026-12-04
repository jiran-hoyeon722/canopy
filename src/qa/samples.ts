// Old and new text of the mock files, so QA diffs look like real code and the viewer can color them in full context.

const API_OLD = `import { invoke } from "@tauri-apps/api/core";

export interface Repo {
  path: string;
  name: string;
}

/* Lists every repo under a folder.
   Hidden folders are skipped. */
export async function listRepos(root: string): Promise<Repo[]> {
  const found = await invoke<Repo[]>("scan_repos", { root });
  return found.filter((r) => !r.name.startsWith("."));
}

export const LIMIT = 200;
const TEMPLATE = \`
  multi-line template
  \${LIMIT} rows
\`;

export function describe(repo: Repo) {
  return \`\${repo.name} (\${repo.path})\`;
}
`;

const API_NEW = `import { invoke } from "@tauri-apps/api/core";

export interface Repo {
  path: string;
  name: string;
  favorite?: boolean;
}

/* Lists every repo under a folder.
   Hidden folders are skipped,
   favorites come first. */
export async function listRepos(root: string, depth = 2): Promise<Repo[]> {
  const found = await invoke<Repo[]>("scan_repos", { root, depth });
  return found.filter((r) => !r.name.startsWith(".")).sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite));
}

export const LIMIT = 500;
const TEMPLATE = \`
  multi-line template
  \${LIMIT} rows, regex /^v\\d+$/ stays a string
\`;

export function describe(repo: Repo): string {
  return \`\${repo.name} (\${repo.path})\`;
}
`;

const APP_OLD = `import { useState } from "react";
import { Board } from "./components/Board";

type Props = { title: string };

export default function App({ title }: Props) {
  const [count, setCount] = useState(0);
  return (
    <main className="app">
      <h1>{title}</h1>
      <button onClick={() => setCount(count + 1)}>clicked {count} times</button>
      <Board />
    </main>
  );
}
`;

const APP_NEW = `import { useMemo, useState } from "react";
import { Board } from "./components/Board";

type Props = { title: string; dense?: boolean };

export default function App({ title, dense = false }: Props) {
  const [count, setCount] = useState(0);
  const label = useMemo(() => \`clicked \${count} times\`, [count]);
  return (
    <main className={dense ? "app dense" : "app"} data-count={count}>
      <h1>{title}</h1>
      {/* JSX comment */}
      <button onClick={() => setCount((c) => c + 1)} disabled={count > 9}>{label}</button>
      <Board dense={dense} />
    </main>
  );
}
`;

const BOARD_OLD = `import type { ReactNode } from "react";

export function Board({ children }: { children?: ReactNode }) {
  return <section className="board">{children}</section>;
}
`;

const BOARD_NEW = `import type { ReactNode } from "react";

interface BoardProps {
  children?: ReactNode;
  dense?: boolean;
}

export function Board({ children, dense }: BoardProps) {
  return (
    <section className="board" aria-busy={false} style={{ gap: dense ? 4 : 12 }}>
      {children ?? <p className="empty">No repos yet</p>}
    </section>
  );
}
`;

const RUST_OLD = `use std::path::Path;

/// Counts the files in a folder.
pub fn count(dir: &Path) -> std::io::Result<usize> {
    let mut n = 0;
    for entry in std::fs::read_dir(dir)? {
        let _ = entry?;
        n += 1;
    }
    Ok(n)
}

fn main() {
    println!("{}", count(Path::new(".")).unwrap());
}
`;

const RUST_NEW = `use std::path::{Path, PathBuf};

const MAX_DEPTH: u8 = 3;

/// Counts the files in a folder, skipping hidden ones.
pub fn count(dir: &Path) -> std::io::Result<usize> {
    let mut n = 0usize;
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with('.') { continue; }
        n += 1;
    }
    Ok(n)
}

#[derive(Debug, Clone)]
struct Job<'a> { root: &'a Path, depth: u8 }

fn main() {
    let root: PathBuf = std::env::args().nth(1).map(PathBuf::from).unwrap_or_else(|| ".".into());
    let job = Job { root: &root, depth: MAX_DEPTH };
    match count(job.root) {
        Ok(n) => println!("{n} files (depth {})", job.depth),
        Err(e) => eprintln!("error: {e}"),
    }
}
`;

const CSS_OLD = `/* 보드 기본 스타일 */
:root {
  --bg: #111318;
  --accent: #7aa2ff;
}

.board {
  display: grid;
  gap: 12px;
}
`;

const CSS_NEW = `/* 보드 기본 스타일 — 한글 주석도 그대로 보입니다 */
:root {
  --bg: #111318;
  --accent: #7aa2ff;
  --radius: 8px;
}

.board {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 12px;
}

.board > .tile:hover {
  border-radius: var(--radius);
  box-shadow: 0 0 0 1px rgba(122, 162, 255, 0.4);
}

@media (prefers-reduced-motion: reduce) {
  .board * { animation: none !important; }
}
`;

const PKG_OLD = `{
  "name": "canopy",
  "private": true,
  "version": "0.3.0",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build"
  },
  "dependencies": {
    "react": "^19.1.0"
  }
}
`;

const PKG_NEW = `{
  "name": "canopy",
  "private": true,
  "version": "0.3.1",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "^19.1.0",
    "shiki": "^4.6.0"
  },
  "workspaces": false,
  "retries": 3
}
`;

const README_OLD = `# Canopy

여러 레포의 git 그래프를 한 화면에서 봅니다.

## 설치

\`\`\`sh
pnpm install
\`\`\`
`;

const README_NEW = `# Canopy

여러 레포의 git 그래프를 **한 화면**에서 봅니다. [소스](https://github.com/example/canopy)

## 설치

\`\`\`sh
pnpm install
pnpm tauri dev
\`\`\`

## 기능

- 실시간 그래프
- diff 구문 강조 (\`Shiki\`)
> 인용문도 색이 다릅니다.
`;

const DOCS_OLD = `# 아키텍처

- 프론트엔드: React
- 백엔드: Rust
`;

const DOCS_NEW = `# 아키텍처

- 프론트엔드: React 19 + Vite
- 백엔드: Rust (Tauri 2)

## 흐름

1. 폴더를 스캔합니다.
2. \`git log\`를 읽어 그래프를 그립니다.
`;

const LIVE_OLD = `import { useEffect, useState } from "react";

// 레포 변경을 실시간으로 구독하는 훅
export function useLive(path: string) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // 1초마다 다시 읽습니다
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [path]);
  return tick;
}
`;

const LIVE_NEW = `import { useEffect, useState } from "react";

/**
 * 레포 변경을 실시간으로 구독하는 훅.
 * @param path 레포 경로 (절대 경로)
 */
export function useLive(path: string, everyMs = 1000) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // 창이 숨겨져 있으면 쉬었다가, 다시 보이면 바로 읽습니다
    const id = setInterval(() => !document.hidden && setTick((t) => t + 1), everyMs);
    const message = "경로가 바뀌었습니다: " + path; // 문자열 안의 한글
    console.debug(message);
    return () => clearInterval(id);
  }, [path, everyMs]);
  return tick;
}
`;

function bigFile(lines: number) {
  const out = ["// Generated route table. 자동 생성된 파일입니다.", "import type { Route } from \"./types\";", "", "export const routes: Route[] = ["];
  for (let i = 0; out.length < lines - 1; i++) {
    out.push(`  { id: ${i}, path: "/section-${i % 40}/item-${i}", title: \`항목 \${${i}}\`, enabled: ${i % 3 !== 0}, weight: ${(i * 0.37).toFixed(2)} }, // route ${i}`);
  }
  out.push("];");
  return out.join("\n") + "\n";
}

export const BIG_FILE = "src/generated/routes.ts";

export interface Sample {
  old: string | null;
  new: string;
}

export const SAMPLES: Record<string, Sample> = {
  "src/lib/api.ts": { old: API_OLD, new: API_NEW },
  "src/App.tsx": { old: APP_OLD, new: APP_NEW },
  "src/components/Board.tsx": { old: BOARD_OLD, new: BOARD_NEW },
  "src-tauri/src/main.rs": { old: RUST_OLD, new: RUST_NEW },
  "src/styles/한글-파일명.css": { old: CSS_OLD, new: CSS_NEW },
  "package.json": { old: PKG_OLD, new: PKG_NEW },
  "README.md": { old: README_OLD, new: README_NEW },
  "docs/아키텍처.md": { old: DOCS_OLD, new: DOCS_NEW },
  "src/hooks/useLive.ts": { old: LIVE_OLD, new: LIVE_NEW },
  [BIG_FILE]: { old: null, new: bigFile(2000) },
};

type Op = { kind: " " | "-" | "+"; text: string };

// Line LCS; the samples are small, and the one big file is an added file that skips it.
function lineOps(a: string[], b: string[]): Op[] {
  if (!a.length) return b.map((text) => ({ kind: "+", text }));
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i++] });
      j++;
    } else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) ops.push({ kind: "+", text: b[j++] });
    else ops.push({ kind: "-", text: a[i++] });
  }
  return ops;
}

const splitLines = (s: string) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n");

/** A `git diff`-style patch with three lines of context, plus its added and deleted line counts. */
export function unifiedPatch(path: string, sample: Sample, oldPath: string | null = null) {
  const ops = lineOps(sample.old === null ? [] : splitLines(sample.old), splitLines(sample.new));
  const head = [`diff --git a/${oldPath ?? path} b/${path}`, sample.old === null ? "--- /dev/null" : `--- a/${oldPath ?? path}`, `+++ b/${path}`];
  const changed = ops.map((o, i) => (o.kind !== " " ? i : -1)).filter((i) => i >= 0);
  const out: string[] = [...head];
  let k = 0;
  while (k < changed.length) {
    const start = Math.max(0, changed[k] - 3);
    let end = changed[k];
    while (k < changed.length && changed[k] <= end + 6) end = changed[k++];
    end = Math.min(ops.length - 1, end + 3);
    let oldNo = 1;
    let newNo = 1;
    for (let i = 0; i < start; i++) {
      if (ops[i].kind !== "+") oldNo++;
      if (ops[i].kind !== "-") newNo++;
    }
    const slice = ops.slice(start, end + 1);
    const oldLen = slice.filter((o) => o.kind !== "+").length;
    const newLen = slice.filter((o) => o.kind !== "-").length;
    out.push(`@@ -${oldLen ? oldNo : 0},${oldLen} +${newNo},${newLen} @@`);
    for (const o of slice) out.push(`${o.kind}${o.text}`);
  }
  return {
    patch: out.join("\n") + "\n",
    additions: ops.filter((o) => o.kind === "+").length,
    deletions: ops.filter((o) => o.kind === "-").length,
  };
}
