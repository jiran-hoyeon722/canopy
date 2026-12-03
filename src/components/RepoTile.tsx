import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { commitDiff, shortSha, WORKTREE, type Commit, type FileChange, type GitRef, type RepoInfo } from "../lib/git";
import { laneColor, layoutGraph } from "../lib/graph";
import { formatCommitTime, formatFull } from "../lib/time";
import type { LogState } from "../hooks/useBoard";
import { Icon } from "./Icon";

const ROW = 26;
const DETAIL_H = 220;
const VISIBLE_ROWS = 12;
const LANE_W = 14;
const PAD = 12;

export interface DiffRequest {
  repoName: string;
  range: string;
  files: FileChange[];
  path: string;
}

interface Props {
  repo: RepoInfo;
  log?: LogState;
  compact: boolean;
  maxed: boolean;
  showRemote: boolean;
  freshCount: number;
  onToggleMax: () => void;
  onMarkSeen: () => void;
  onRefresh: () => void;
  onOpenDiff: (req: DiffRequest) => void;
}

interface Selection {
  a: string | null;
  b: string | null;
}

interface Pill {
  key: string;
  label: string;
  remote?: string;
  kind: "branch" | "remote" | "tag";
  isHead: boolean;
}

function toPills(refs: GitRef[], showRemote: boolean): Pill[] {
  const locals = refs.filter((r) => r.kind === "local");
  const remotes = refs.filter((r) => r.kind === "remote");
  const used = new Set<string>();
  const pills: Pill[] = locals.map((l) => {
    const twin = remotes.find((r) => r.name.slice(r.name.indexOf("/") + 1) === l.name);
    if (twin) used.add(twin.name);
    return { key: l.name, label: l.name, remote: twin ? twin.name.split("/")[0] : undefined, kind: "branch", isHead: l.isHead };
  });
  if (showRemote) {
    remotes.filter((r) => !used.has(r.name)).forEach((r) => pills.push({ key: r.name, label: r.name, kind: "remote", isHead: false }));
  }
  refs.filter((r) => r.kind === "tag").forEach((t) => pills.push({ key: `tag:${t.name}`, label: t.name, kind: "tag", isHead: false }));
  return pills;
}

export function RepoTile({ repo, log, compact, maxed, showRemote, freshCount, onToggleMax, onMarkSeen, onRefresh, onOpenDiff }: Props) {
  const [sel, setSel] = useState<Selection>({ a: null, b: null });
  const [files, setFiles] = useState<{ key: string; data?: FileChange[]; error?: string } | null>(null);
  const [menu, setMenu] = useState<{ sha: string; x: number; y: number } | null>(null);

  const data = log?.data;
  const items: Commit[] = useMemo(() => {
    if (!data) return [];
    if (data.uncommitted > 0 && data.head) {
      const wt: Commit & { virtual: boolean } = { virtual: true, sha: WORKTREE, parents: [data.head], author: "", email: "", time: 0, subject: `커밋되지 않은 변경 (${data.uncommitted})`, refs: [] };
      return [wt, ...data.commits];
    }
    return data.commits;
  }, [data]);
  const graph = useMemo(() => layoutGraph(items), [items]);
  const bySha = useMemo(() => new Map(items.map((c) => [c.sha, c])), [items]);

  const openRow = sel.a ? items.findIndex((c) => c.sha === sel.a) : -1;
  const detailOpen = openRow >= 0;
  const freshFrom = items[0]?.sha === WORKTREE ? 1 : 0;

  const selExists = !!sel.a && bySha.has(sel.a);
  const reloadToken = sel.a === WORKTREE || sel.b === WORKTREE ? data : null;

  useEffect(() => {
    if (!selExists || !sel.a) {
      setFiles(null);
      return;
    }
    const [a, b] = [sel.a, sel.b];
    const key = `${a}|${b ?? ""}`;
    let alive = true;
    setFiles({ key });
    commitDiff(repo.path, a, b ?? undefined)
      .then((d) => alive && setFiles({ key, data: d }))
      .catch((e) => alive && setFiles({ key, error: String(e) }));
    return () => {
      alive = false;
    };
  }, [sel.a, sel.b, repo.path, selExists, reloadToken]);

  const y = (row: number) => row * ROW + ROW / 2 + (detailOpen && row > openRow ? DETAIL_H : 0);
  const lx = (lane: number) => PAD + lane * LANE_W;
  const graphW = PAD * 2 + (graph.laneCount - 1) * LANE_W + 4;
  const totalH = items.length * ROW + (detailOpen ? DETAIL_H : 0);
  const cols = compact ? `${graphW}px minmax(0,1fr) 62px` : `${graphW}px minmax(0,1fr) 92px 72px 62px`;

  const pick = (sha: string) => (e: MouseEvent) => {
    setMenu(null);
    if ((e.metaKey || e.ctrlKey) && sel.a && sel.a !== sha) setSel({ a: sel.a, b: sha });
    else if (sel.a === sha) setSel({ a: null, b: null });
    else setSel({ a: sha, b: null });
  };

  const rangeLabel = () => {
    const a = sel.a && bySha.get(sel.a);
    if (!a) return "";
    if (sel.b) return `${shortSha(a.sha) === "—" ? "작업 디렉터리" : shortSha(a.sha)} ↔ ${shortSha(sel.b) === "—" ? "작업 디렉터리" : shortSha(sel.b)}`;
    if (a.sha === WORKTREE) return "작업 디렉터리 ↔ HEAD";
    return `${shortSha(a.sha)} ↔ 부모 ${a.parents[0] ? shortSha(a.parents[0]) : "없음"}`;
  };

  const renderDetail = () => {
    const a = bySha.get(sel.a!)!;
    const b = sel.b ? bySha.get(sel.b) : undefined;
    const list = files?.data ?? [];
    const adds = list.reduce((n, f) => n + (f.additions ?? 0), 0);
    const dels = list.reduce((n, f) => n + (f.deletions ?? 0), 0);
    return (
      <div className="detail" style={{ marginLeft: graphW, height: DETAIL_H - 8 }}>
        <div className="detail-meta">
          <div className="detail-title">{b ? `${rangeLabel()} 비교` : a.subject}</div>
          <dl>
            {b ? (
              <>
                <dt>기준</dt><dd className="trunc">{a.sha === WORKTREE ? "작업 디렉터리" : `${shortSha(a.sha)} · ${a.subject}`}</dd>
                <dt>비교</dt><dd className="trunc">{b.sha === WORKTREE ? "작업 디렉터리" : `${shortSha(b.sha)} · ${b.subject}`}</dd>
              </>
            ) : a.sha === WORKTREE ? (
              <>
                <dt>기준</dt><dd className="mono">HEAD ({shortSha(a.parents[0])})</dd>
                <dt>참고</dt><dd>추적되지 않은 새 파일은 목록에 나오지 않습니다.</dd>
              </>
            ) : (
              <>
                <dt>커밋</dt><dd className="mono trunc">{a.sha}</dd>
                <dt>부모</dt><dd className="mono">{a.parents.length ? a.parents.map(shortSha).join(", ") : "없음"}</dd>
                <dt>작성자</dt><dd className="trunc">{a.author} &lt;{a.email}&gt;</dd>
                <dt>날짜</dt><dd>{formatFull(a.time)}</dd>
              </>
            )}
          </dl>
          {b && <p className="hint">⌘ 클릭으로 고른 두 커밋 사이의 변경입니다.</p>}
        </div>
        <div className="detail-files">
          <div className="files-head">
            <span>변경된 파일 {list.length}</span>
            <span className="add">+{adds}</span>
            <span className="del">−{dels}</span>
          </div>
          {!files?.data && !files?.error && <p className="hint pad">불러오는 중…</p>}
          {files?.error && <p className="error pad">{files.error}</p>}
          {list.map((f) => (
            <button key={f.path} className="file-item" onClick={() => onOpenDiff({ repoName: repo.name, range: rangeLabel(), files: list, path: f.path })}>
              <span className={`st st-${f.status}`}>{f.status}</span>
              <span className="trunc grow">
                <span className="dim">{f.path.slice(0, f.path.lastIndexOf("/") + 1)}</span>
                {f.path.slice(f.path.lastIndexOf("/") + 1)}
              </span>
              {f.binary ? <span className="dim small">바이너리</span> : (
                <>
                  <span className="add small">+{f.additions}</span>
                  <span className="del small">−{f.deletions}</span>
                </>
              )}
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <article className={`tile${maxed ? " maxed" : ""}`}>
      <header className="tile-head">
        <div className="grow min0">
          <div className="tile-sub trunc" title={repo.path}>{data?.branch ? `${data.branch} 체크아웃됨` : repo.path}</div>
          <h2 className="tile-name trunc">{repo.name}</h2>
        </div>
        {freshCount > 0 && (
          <button className="badge" onClick={onMarkSeen} title="확인한 것으로 표시">새 커밋 {freshCount}</button>
        )}
        <button className="icon-btn" aria-label="새로고침" onClick={onRefresh} disabled={log?.loading}>
          <Icon name="refresh" className={log?.loading ? "spin" : ""} />
        </button>
        <button className="icon-btn" aria-label={maxed ? "바둑판으로 복원" : "크게 보기"} onClick={onToggleMax}>
          <Icon name={maxed ? "shrink" : "expand"} />
        </button>
      </header>

      <div className="grow-row head-row" style={{ gridTemplateColumns: cols }} aria-hidden="true">
        <span className="pl">그래프</span>
        <span>설명</span>
        {!compact && <span>날짜</span>}
        {!compact && <span>작성자</span>}
        <span>커밋</span>
      </div>

      <div className="tile-body" style={maxed ? undefined : { maxHeight: VISIBLE_ROWS * ROW + (detailOpen ? DETAIL_H : 0) + 8 }}>
        {log?.error && <p className="error pad">{log.error}</p>}
        {!log?.data && !log?.error && <p className="hint pad">불러오는 중…</p>}
        {data && items.length === 0 && <p className="hint pad">아직 커밋이 없습니다.</p>}
        <div className="rows">
          {items.map((c, i) => {
            const isWt = c.sha === WORKTREE;
            const cls = c.sha === sel.a ? "on" : c.sha === sel.b ? "cmp" : !isWt && i - freshFrom < freshCount ? "fresh" : "";
            return (
              <div key={c.sha}>
                <button
                  className={`grow-row commit-row ${cls}`}
                  style={{ gridTemplateColumns: cols }}
                  aria-expanded={c.sha === sel.a}
                  onClick={pick(c.sha)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ sha: c.sha, x: e.clientX, y: e.clientY });
                  }}
                >
                  <span />
                  <span className="desc">
                    {toPills(c.refs, showRemote).map((p) => (
                      <span key={p.key} title={p.label} className={`pill pill-${p.kind}${p.isHead ? " head" : ""}`} style={p.kind === "tag" ? undefined : { ["--c" as string]: laneColor(graph.rows[i].color) }}>
                        {p.label}
                        {p.remote && showRemote && <span className="pill-remote">{p.remote}</span>}
                      </span>
                    ))}
                    <span className={`trunc${isWt ? " wt" : ""}`}>{c.subject}</span>
                  </span>
                  {!compact && <span className="mono dim small trunc">{isWt ? "" : formatCommitTime(c.time)}</span>}
                  {!compact && <span className="trunc muted">{c.author}</span>}
                  <span className="mono dim small">{shortSha(c.sha)}</span>
                </button>
                {c.sha === sel.a && renderDetail()}
              </div>
            );
          })}
          <svg className="graph" width={graphW} height={totalH} aria-hidden="true">
            {graph.edges.map((e, k) => {
              const x1 = lx(e.fromLane);
              const x2 = lx(e.toLane);
              const y1 = y(e.fromRow);
              const y2 = e.toRow < items.length ? y(e.toRow) : totalH;
              const bend = Math.min(y2, y1 + ROW);
              const d = x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + bend) / 2} ${x2} ${(y1 + bend) / 2} ${x2} ${bend}V${y2}`;
              return <path key={k} d={d} stroke={e.dashed ? "#8B93A1" : laneColor(e.color)} strokeWidth={2} fill="none" strokeDasharray={e.dashed ? "3 3" : undefined} />;
            })}
            {graph.rows.map((r, i) => {
              const c = items[i];
              const isWt = c.sha === WORKTREE;
              const on = c.sha === sel.a || c.sha === sel.b;
              const col = isWt ? "#8B93A1" : laneColor(r.color);
              return (
                <circle key={c.sha} cx={lx(r.lane)} cy={y(i)} r={on ? 5 : 4}
                  fill={isWt || r.isMerge ? "#171A20" : col} stroke={col} strokeWidth={2}
                  strokeDasharray={isWt ? "2 2" : undefined} />
              );
            })}
          </svg>
        </div>
      </div>

      {menu && (
        <>
          <button className="scrim-clear" aria-label="메뉴 닫기" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div role="menu" className="menu" style={{ left: menu.x, top: menu.y }}>
            <div className="menu-head mono">{shortSha(menu.sha)} · {repo.name}</div>
            {menu.sha !== WORKTREE && (
              <button role="menuitem" className="menu-item" onClick={() => { navigator.clipboard.writeText(menu.sha); setMenu(null); }}>커밋 해시 복사</button>
            )}
            <button role="menuitem" className="menu-item" disabled={!sel.a || sel.a === menu.sha} onClick={() => { setSel({ a: sel.a, b: menu.sha }); setMenu(null); }}>
              선택한 커밋과 비교
            </button>
          </div>
        </>
      )}
    </article>
  );
}
