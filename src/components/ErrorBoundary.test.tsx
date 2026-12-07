// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary, TileCrash } from "./ErrorBoundary";

afterEach(cleanup);

describe("ErrorBoundary", () => {
  it("keeps a crashing tile in its slot with a card that draws it again", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail = true;
    const Boom = () => {
      if (fail) throw new Error("render broke");
      return <p>다시 그려짐</p>;
    };
    render(
      <div className="grid">
        <ErrorBoundary fallback={(error, retry) => <TileCrash path="/w/a" name="a" colSpan={6} error={error} retry={retry} />}>
          <Boom />
        </ErrorBoundary>
        <p>옆 타일</p>
      </div>,
    );
    expect(screen.getByText("옆 타일")).toBeTruthy();
    const card = screen.getByRole("alert");
    expect(card.closest("article")!.dataset.path).toBe("/w/a");
    expect(card.querySelector("pre")!.textContent).toBe("render broke");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "다시 그리기" }));
    expect(screen.getByText("다시 그려짐")).toBeTruthy();
    vi.restoreAllMocks();
  });
});
