// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("0.0.0") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { FontSizeControl } from "../components/Settings";
import { useFontSize } from "./useFontSize";

function Harness() {
  const [size, setSize] = useFontSize();
  return <FontSizeControl value={size} onChange={setSize} />;
}

const fs = () => document.documentElement.style.getPropertyValue("--fs");
const stored = () => localStorage.getItem("rgb.fontSize");

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty("--fs");
});
afterEach(cleanup);

describe("글자 크기 setting", () => {
  it("steps the size, applies --fs live and persists it", () => {
    render(<Harness />);
    expect(screen.getByLabelText("현재 글자 크기").textContent).toBe("14px");
    expect(fs()).toBe("1");
    expect((screen.getByRole("button", { name: "기본값" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "글자 크게" }));
    fireEvent.click(screen.getByRole("button", { name: "글자 크게" }));
    expect(screen.getByLabelText("현재 글자 크기").textContent).toBe("16px");
    expect(fs()).toBe(String(16 / 14));
    expect(stored()).toBe("16");

    fireEvent.click(screen.getByRole("button", { name: "기본값" }));
    expect(screen.getByLabelText("현재 글자 크기").textContent).toBe("14px");
    expect(fs()).toBe("1");
    expect(stored()).toBe("14");
  });

  it("disables the stepper at 11px and 18px", () => {
    localStorage.setItem("rgb.fontSize", "12");
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "글자 작게" }));
    expect(screen.getByLabelText("현재 글자 크기").textContent).toBe("11px");
    expect((screen.getByRole("button", { name: "글자 작게" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    localStorage.setItem("rgb.fontSize", "18");
    render(<Harness />);
    expect(fs()).toBe(String(18 / 14));
    expect((screen.getByRole("button", { name: "글자 크게" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "글자 작게" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("falls back to 14px for a bad stored value", () => {
    localStorage.setItem("rgb.fontSize", "40");
    render(<Harness />);
    expect(screen.getByLabelText("현재 글자 크기").textContent).toBe("14px");
  });
});
