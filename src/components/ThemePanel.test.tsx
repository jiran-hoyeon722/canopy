// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemePanel } from "./ThemePanel";
import { CUSTOM, DEFAULT_THEME, LANE_PRESETS, presetColors } from "../lib/theme";
import { LANE_COLORS } from "../lib/graph";

afterEach(cleanup);

describe("ThemePanel", () => {
  it("lists every preset plus custom", () => {
    render(<ThemePanel theme={DEFAULT_THEME} onChange={vi.fn()} />);
    expect(screen.getAllByRole("radio")).toHaveLength(LANE_PRESETS.length + 1);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios[0].checked).toBe(true);
    expect(screen.getByRole("radio", { name: /Git Graph/ })).toBe(radios[0]);
    expect((screen.getByRole("radio", { name: /파스텔/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("switches preset", () => {
    const onChange = vi.fn();
    render(<ThemePanel theme={DEFAULT_THEME} onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: /고대비/ }));
    expect(onChange).toHaveBeenCalledWith({ preset: "contrast", custom: null });
  });

  it("edits a custom color and resets", () => {
    const onChange = vi.fn();
    render(<ThemePanel theme={{ preset: CUSTOM, custom: [...LANE_COLORS] }} onChange={onChange} />);
    const inputs = screen.getAllByLabelText(/레인 \d+ 색상/);
    expect(inputs).toHaveLength(12);
    fireEvent.change(inputs[0], { target: { value: "#112233" } });
    expect(onChange.mock.calls[0][0].custom[0]).toBe("#112233".toUpperCase());
    fireEvent.click(screen.getByRole("button", { name: "기본값으로" }));
    expect(onChange.mock.calls[1][0]).toEqual({ preset: CUSTOM, custom: [...presetColors(DEFAULT_THEME.preset)] });
  });

  it("previews a dragged color through the CSS variable and saves only on commit", () => {
    const onChange = vi.fn();
    render(<ThemePanel theme={{ preset: CUSTOM, custom: [...LANE_COLORS] }} onChange={onChange} />);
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
    const custom = [...presetColors("pastel")];
    custom[0] = "#222222";
    render(<ThemePanel theme={{ preset: CUSTOM, custom }} onChange={vi.fn()} />);
    expect(screen.getByText(/1개 색이 배경 대비/)).toBeTruthy();
  });
});
