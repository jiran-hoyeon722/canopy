import type { DiagramMeta } from "../lib/diagrams";
import { hex40, reachable, type MockRepo } from "./model";

const STORE = "/Users/qa/Library/Application Support/dev.local.canopy/diagrams";
const HOUR = 3600_000;

type Args = Record<string, unknown>;

function tipOf(repo: MockRepo, name: string): string | null {
  if (name === "HEAD") return repo.head;
  return repo.refs.find((r) => r.name === name)?.sha ?? null;
}

/** What `git rev-list --count base..ref` would answer in the mock repo; null when either end is unknown. */
export function mockStaleness(repo: MockRepo | undefined, baseRef: string, baseSha: string): number | null {
  const tip = repo && tipOf(repo, baseRef);
  if (!repo || !tip || !repo.commits.has(baseSha)) return null;
  const base = reachable(repo, [baseSha]);
  return [...reachable(repo, [tip])].filter((sha) => !base.has(sha)).length;
}

function meta(repo: MockRepo, n: number, fields: Pick<DiagramMeta, "title" | "kind" | "request" | "baseRef" | "baseSha" | "tool">, createdAt: number): DiagramMeta {
  const id = `${createdAt.toString(16).padStart(11, "0")}-${hex40(`${repo.info.path}:${n}`).slice(0, 8)}`;
  const file = `${STORE}/${hex40(repo.info.path).slice(0, 12)}/${id}/diagram.html`;
  return { id, repoPath: repo.info.path, durationMs: 240_000 + n * 37_000, createdAt, file, ...fields };
}

/**
 * Four saved diagrams on the first two repos (by name) with an origin/main: in the first, one drawn 3 commits before
 * origin/main (stale) and one at its tip; in the second, one at the tip and one pinned to a ref that no longer exists.
 */
export function fixtureDiagrams(sorted: MockRepo[], now: number): DiagramMeta[] {
  const out: DiagramMeta[] = [];
  const withMain = sorted.filter((r) => !r.error && r.refs.some((x) => x.name === "origin/main"));
  const [first, second] = withMain;
  if (first) {
    const tip = tipOf(first, "origin/main")!;
    let back = tip;
    for (let k = 0; k < 3; k++) back = first.commits.get(back)?.parents[0] ?? back;
    out.push(
      meta(first, 1, { title: "로그인 요청이 서버까지 가는 흐름", kind: "sequence", request: "로그인 흐름 그려줘", baseRef: "origin/main", baseSha: back, tool: "archify" }, now - 30 * 24 * HOUR),
      meta(first, 2, { title: "모듈 구조와 의존 관계", kind: "architecture", request: "전체 구조", baseRef: "origin/main", baseSha: tip, tool: "archify" }, now - 2 * HOUR),
    );
  }
  if (second) {
    const tip = tipOf(second, "origin/main")!;
    out.push(
      meta(second, 1, { title: "메시지 전송 상태 전이", kind: "lifecycle", request: "메시지 상태 전이", baseRef: "origin/main", baseSha: tip, tool: "oc-diagram" }, now - 26 * HOUR),
      meta(second, 2, { title: "옛 develop 기준 데이터 흐름", kind: "dataflow", request: "데이터 흐름", baseRef: "origin/develop", baseSha: hex40("gone"), tool: "oc-diagram" }, now - 60 * 24 * HOUR),
    );
  }
  return out;
}

export function diagramHandlers(repos: () => MockRepo[], now = Date.now()) {
  let store: DiagramMeta[] | null = null;
  const all = () => (store ??= fixtureDiagrams(repos(), now));
  const find = (id: unknown) => {
    const d = all().find((x) => x.id === id);
    if (!d) throw "다이어그램을 찾지 못했습니다";
    return d;
  };
  return {
    diagram_list: ({ repoPath }: Args) =>
      all()
        .filter((d) => repoPath == null || d.repoPath === repoPath)
        .sort((a, b) => b.createdAt - a.createdAt),
    diagram_staleness: ({ repoPath, baseRef, baseSha }: Args) =>
      mockStaleness(repos().find((r) => r.info.path === repoPath), String(baseRef), String(baseSha)),
    diagram_rename: ({ id, title }: Args) => {
      const d = find(id);
      const t = String(title).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (!t) throw "제목이 비어 있습니다";
      d.title = t.slice(0, 120);
      return { ...d };
    },
    diagram_delete: ({ id }: Args) => {
      find(id);
      store = all().filter((d) => d.id !== id);
    },
    diagram_reveal: ({ id }: Args) => console.info(`[qa] Finder에서 보기: ${find(id).file}`),
    diagram_open: ({ id }: Args) => {
      const d = find(id);
      console.info(`[qa] 다이어그램 창 열기: ${d.repoPath.split("/").pop()} — ${d.title}`);
    },
  };
}
