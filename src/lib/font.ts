import { ROW_HEIGHT, type Density } from "./zoom";

export const FONT_MIN = 11;
export const FONT_MAX = 18;
export const FONT_DEFAULT = 14;

export const normalizeFontSize = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v >= FONT_MIN && v <= FONT_MAX ? v : FONT_DEFAULT;

// Every px font size in the stylesheet is written against the 14px default and multiplied by this (--fs).
export const fontScale = (px: number) => px / FONT_DEFAULT;

export const rowHeight = (density: Density, px: number) => Math.round(ROW_HEIGHT[density] * fontScale(px));
