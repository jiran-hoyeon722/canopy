// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemePanel } from "./ThemePanel";
import { CUSTOM, DEFAULT_THEME, LANE_PRESETS } from "../lib/theme";
import { LANE_COLORS } from "../lib/graph";

afterEach(cleanup);

const open = () => fireEvent.click(screen.getByRole("button", { name: /그래프 색상/ }));

describe("ThemePanel", () => {
  it("opens from the toolbar button and lists every preset plus custom", () => {
    render(<ThemePanel theme={DEFAULT_THEME} onChange={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(LANE_PRESETS.length + 1);
    expect((screen.getByRole("radio", { name: /파스텔/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("switches preset", () => {
    const onChange = vi.fn();
    render(<ThemePanel theme={DEFAULT_THEME} onChange={onChange} />);
    open();
    fireEvent.click(screen.getByRole("radio", { name: /고대비/ }));
    expect(onChange).toHaveBeenCalledWith({ preset: "contrast", custom: null });
  });

  it("edits a custom color and resets", () => {
    const onChange = vi.fn();
    render(<ThemePanel theme={{ preset: CUSTOM, custom: [...LANE_COLORS] }} onChange={onChange} />);
    open();
    const inputs = screen.getAllByLabelText(/레인 \d+ 색상/);
    expect(inputs).toHaveLength(12);
    fireEvent.change(inputs[0], { target: { value: "#112233" } });
    expect(onChange.mock.calls[0][0].custom[0]).toBe("#112233".toUpperCase());
    fireEvent.click(screen.getByRole("button", { name: "기본값으로" }));
    expect(onChange.mock.calls[1][0]).toEqual({ preset: CUSTOM, custom: [...LANE_COLORS] });
  });

  it("warns when custom colors are too dark for the tile", () => {
    const custom = [...LANE_COLORS];
    custom[0] = "#222222";
    render(<ThemePanel theme={{ preset: CUSTOM, custom }} onChange={vi.fn()} />);
    open();
    expect(screen.getByText(/1개 색이 배경 대비/)).toBeTruthy();
  });

  it("closes on Escape", () => {
    render(<ThemePanel theme={DEFAULT_THEME} onChange={vi.fn()} />);
    open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
