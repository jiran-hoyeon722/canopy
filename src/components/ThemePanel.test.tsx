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

  it("previews a dragged color through the CSS variable and saves only on commit", () => {
    const onChange = vi.fn();
    render(<ThemePanel theme={{ preset: CUSTOM, custom: [...LANE_COLORS] }} onChange={onChange} />);
    open();
    const input = screen.getAllByLabelText(/레인 \d+ 색상/)[4] as HTMLInputElement;
    fireEvent.input(input, { target: { value: "#445566" } });
    fireEvent.input(input, { target: { value: "#778899" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue("--lane-4")).toBe("#778899");
    expect(input.value).toBe("#778899");
    fireEvent.change(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].custom[4]).toBe("#778899");
  });

  it("warns when custom colors are too dark for the tile", () => {
    const custom = [...LANE_COLORS];
    custom[0] = "#222222";
    render(<ThemePanel theme={{ preset: CUSTOM, custom }} onChange={vi.fn()} />);
    open();
    expect(screen.getByText(/1개 색이 배경 대비/)).toBeTruthy();
  });

  it("moves focus to the selected preset when opened", () => {
    render(<ThemePanel theme={{ preset: "warm", custom: null }} onChange={vi.fn()} />);
    open();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: /따뜻한 계열/ }));
  });

  it("closes on Escape while focus is inside", () => {
    render(<ThemePanel theme={DEFAULT_THEME} onChange={vi.fn()} />);
    open();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves Escape alone when focus is elsewhere", () => {
    render(<ThemePanel theme={DEFAULT_THEME} onChange={vi.fn()} />);
    open();
    (document.activeElement as HTMLElement).blur();
    const spy = vi.fn();
    document.addEventListener("keydown", spy);
    fireEvent.keyDown(document.body, { key: "Escape" });
    document.removeEventListener("keydown", spy);
    expect(spy).toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("closes when Tab moves focus out of the popover", () => {
    render(<><ThemePanel theme={DEFAULT_THEME} onChange={vi.fn()} /><button>밖</button></>);
    open();
    const outside = screen.getByRole("button", { name: "밖" });
    fireEvent.blur(document.activeElement!, { relatedTarget: outside });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
