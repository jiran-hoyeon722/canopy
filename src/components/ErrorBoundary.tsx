import { Component, type ReactNode } from "react";

interface Props {
  fallback: (error: Error, retry: () => void) => ReactNode;
  children: ReactNode;
  onError?: (error: Error) => void;
  onReset?: () => void;
}

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[canopy] 화면을 그리다 오류가 났습니다", error);
    this.props.onError?.(error);
  }

  // A boundary that leaves (its tile filtered out) draws afresh when it comes back, so its crash no longer counts.
  componentWillUnmount() {
    if (this.state.error) this.props.onReset?.();
  }

  retry = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    return this.state.error ? this.props.fallback(this.state.error, this.retry) : this.props.children;
  }
}

export function TileCrash({ path, name, colSpan, error, retry }: { path: string; name: string; colSpan: number; error: Error; retry: () => void }) {
  return (
    <article className="tile tile-crashed" data-path={path} data-span-min={colSpan} data-span-max={colSpan}
      style={{ ["--col-span" as string]: colSpan, gridColumn: "var(--pack-col, auto) / span var(--pack-span, var(--col-span))", gridRow: "var(--pack-row, auto) / span var(--row-span, 1)" }}>
      <div className="tile-fail" role="alert">
        <p className="tile-fail-title"><b>{name}</b> 타일을 그리다 오류가 났습니다.</p>
        <div className="row gap6">
          <button className="btn" onClick={retry}>다시 그리기</button>
        </div>
        <details className="tile-fail-raw">
          <summary>오류 내용</summary>
          <pre className="error">{error.message}</pre>
        </details>
      </div>
    </article>
  );
}

export function AppCrash({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <div className="empty app-crash" role="alert">
      <p>화면을 그리다 오류가 났습니다. 다시 그려도 계속되면 앱을 다시 시작해 주세요.</p>
      <button className="btn primary" onClick={retry}>다시 그리기</button>
      <details className="tile-fail-raw">
        <summary>오류 내용</summary>
        <pre className="error">{error.message}</pre>
      </details>
    </div>
  );
}
