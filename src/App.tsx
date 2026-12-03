import { useState } from "react";
import { useBoard } from "./hooks/useBoard";
import { RepoTile, type DiffRequest } from "./components/RepoTile";
import { DiffDrawer } from "./components/DiffDrawer";
import { Icon } from "./components/Icon";
import { formatAgo } from "./lib/time";
import "./styles.css";

type Filter = "all" | "fresh" | "week";
const WEEK_S = 7 * 24 * 3600;

export default function App() {
  const board = useBoard();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [cols, setCols] = useState(() => Number(localStorage.getItem("rgb.cols")) || 2);
  const [showRemote, setShowRemote] = useState(true);
  const [maxed, setMaxed] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffRequest | null>(null);

  const nowS = Date.now() / 1000;
  const passes = (path: string, f: Filter) => {
    if (f === "fresh") return board.freshCount(path) > 0;
    if (f === "week") return (board.logs[path]?.data?.commits[0]?.time ?? 0) > nowS - WEEK_S;
    return true;
  };
  const lastTime = (path: string) => board.logs[path]?.data?.commits[0]?.time ?? 0;
  const q = query.trim().toLowerCase();
  const visible = maxed
    ? board.repos.filter((r) => r.path === maxed)
    : board.repos
        .filter((r) => passes(r.path, filter) && (!q || r.name.toLowerCase().includes(q)))
        .sort((a, b) => lastTime(b.path) - lastTime(a.path));
  const gridCols = maxed ? 1 : cols;

  const changeCols = (n: number) => {
    setCols(n);
    localStorage.setItem("rgb.cols", String(n));
  };

  const chips: [Filter, string][] = [["all", "전체"], ["fresh", "새 커밋 있음"], ["week", "최근 7일"]];

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect width="26" height="26" rx="7" fill="#1F2A44" /><path d="M8 6v14M8 11c0 3 10 2 10 6" stroke="#7AA2FF" strokeWidth="2" fill="none" strokeLinecap="round" /><circle cx="8" cy="7" r="2.4" fill="#7AA2FF" /><circle cx="8" cy="19" r="2.4" fill="#7AA2FF" /><circle cx="18" cy="17" r="2.4" fill="#F2A65A" /></svg>
          <span>Repo Board</span>
        </div>
        <nav aria-label="출처" className="nav-group">
          <div className="nav-label">출처</div>
          <button className="nav on"><span className="grow">로컬 clone</span><span className="count">{board.repos.length}</span></button>
          <button className="nav" disabled><span className="grow">GitHub Watch</span><span className="count">준비 중</span></button>
          <button className="nav" disabled><span className="grow">GitHub Star</span><span className="count">준비 중</span></button>
        </nav>
        <nav aria-label="폴더" className="nav-group">
          <div className="nav-label">스캔할 폴더</div>
          {board.roots.map((root) => (
            <div key={root} className="root-item" title={root}>
              <Icon name="folder" size={14} />
              <span className="grow trunc">{root.split("/").pop()}</span>
              <button className="icon-btn sm" aria-label={`${root} 제거`} onClick={() => board.removeRoot(root)}><Icon name="close" size={12} /></button>
            </div>
          ))}
          <button className="nav dim" onClick={board.addRoot}><Icon name="plus" size={14} />폴더 추가</button>
        </nav>
        {board.scanErrors.length > 0 && <div className="error small">{board.scanErrors.join("\n")}</div>}
      </aside>

      <main className="main">
        <header className="toolbar">
          <div className="search">
            <label htmlFor="q" className="sr">레포 검색</label>
            <Icon name="search" size={16} className="search-icon" />
            <input id="q" type="search" placeholder="레포 이름으로 찾기" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div role="group" aria-label="필터" className="row gap6">
            {chips.map(([id, label]) => (
              <button key={id} className={`chip${filter === id ? " on" : ""}`} aria-pressed={filter === id} onClick={() => { setFilter(id); setMaxed(null); }}>
                {label}
                <span className="count">{board.repos.filter((r) => passes(r.path, id)).length}</span>
              </button>
            ))}
          </div>
          <div className="row gap12 push">
            <label className="check">
              <input type="checkbox" checked={showRemote} onChange={(e) => setShowRemote(e.target.checked)} />
              원격 브랜치 표시
            </label>
            <div role="group" aria-label="열 수" className="seg-group">
              {[1, 2, 3].map((n) => (
                <button key={n} className={`seg${cols === n && !maxed ? " on" : ""}`} aria-pressed={cols === n} disabled={!!maxed} onClick={() => changeCols(n)}>{n}열</button>
              ))}
            </div>
            <span className="dim small">{board.syncing ? "동기화 중…" : board.syncedAt ? `${formatAgo(board.syncedAt)} 동기화` : ""}</span>
            <button className="btn" onClick={() => board.sync()} disabled={board.syncing}>
              <Icon name="refresh" size={14} className={board.syncing ? "spin" : ""} />동기화
            </button>
          </div>
        </header>

        <div className="hints">
          <span><b>클릭</b> 커밋 상세</span>
          <span><b>⌘ 클릭</b> 두 커밋 비교</span>
          <span><b>우클릭</b> 커밋 메뉴</span>
          <span><b>파일 클릭</b> diff 보기</span>
          {maxed && <button className="btn push" onClick={() => setMaxed(null)}>바둑판으로 돌아가기</button>}
        </div>

        {board.roots.length === 0 ? (
          <div className="empty">
            <p>레포가 들어 있는 폴더를 추가하면 그 안의 git 레포를 모두 찾아 바둑판으로 보여 줍니다.</p>
            <button className="btn primary" onClick={board.addRoot}><Icon name="plus" size={14} />폴더 추가</button>
          </div>
        ) : visible.length === 0 ? (
          <div className="empty"><p>{board.syncing ? "레포를 찾는 중입니다…" : "조건에 맞는 레포가 없습니다."}</p></div>
        ) : (
          <section className="grid" aria-label="레포 그래프" style={{ gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }}>
            {visible.map((r) => (
              <RepoTile
                key={r.path}
                repo={r}
                log={board.logs[r.path]}
                compact={gridCols >= 3}
                maxed={maxed === r.path}
                showRemote={showRemote}
                freshCount={board.freshCount(r.path)}
                onToggleMax={() => setMaxed(maxed === r.path ? null : r.path)}
                onMarkSeen={() => board.markSeen(r.path)}
                onRefresh={() => board.loadLog(r.path)}
                onOpenDiff={setDiff}
              />
            ))}
          </section>
        )}
      </main>

      {diff && <DiffDrawer req={diff} onClose={() => setDiff(null)} />}
    </div>
  );
}
