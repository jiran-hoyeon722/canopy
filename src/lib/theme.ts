import { LANE_COLORS } from "./graph";

export const TILE_BG = "#171A20";
export const MIN_CONTRAST = 4.5;
// Smallest OKLab distance between two lanes of a preset; pastel (closest pair ~0.06) clears it.
export const MIN_DISTANCE = 0.055;

export interface LanePreset {
  id: string;
  label: string;
  note: string;
  colors: readonly string[];
}

export const LANE_PRESETS: readonly LanePreset[] = [
  {
    id: "gitgraph", label: "Git Graph", note: "VS Code Git Graph 기본 12색 · 기본값",
    colors: ["#0085D9", "#D9008F", "#00D90A", "#D98500", "#A300D9", "#FF0000", "#00D9CC", "#E138E8", "#85D900", "#DC5B23", "#6F24D6", "#FFCC00"],
  },
  {
    id: "pastel", label: "파스텔", note: "밝게 올린 파스텔 톤",
    colors: ["#4DA8FF", "#FF6CC4", "#3EDB6A", "#F0A040", "#C98BFF", "#FF7A7A", "#2ED6CB", "#EA8BEF", "#A8D94A", "#F2885A", "#9C8CFF", "#F5D04A"],
  },
  {
    id: "vivid", label: "선명하게", note: "채도를 높인 원색 계열",
    colors: ["#3D9BFF", "#FF4FB0", "#22E05A", "#FFA51F", "#B56BFF", "#FF5A5A", "#00E0D0", "#F060F0", "#B4E800", "#FF7A33", "#8080FF", "#FFE000"],
  },
  {
    id: "okabe", label: "색각 친화", note: "Okabe-Ito 7색 기반, 적록 색약에서도 구분되게 고름",
    colors: ["#E69F00", "#56B4E9", "#3DBF8F", "#F0E442", "#7C9DFF", "#F0743A", "#E28FC0", "#FFFFFF", "#CCDDBB", "#5577FF", "#997799", "#66DDFF"],
  },
  {
    id: "cool", label: "청록 계열", note: "파랑·청록·초록·보라",
    colors: ["#60B0FF", "#44E5DD", "#6ED889", "#9D98F2", "#8BEFFF", "#52CAA5", "#BACFFF", "#3BACDA", "#92FED1", "#CEACF7", "#64D1FF", "#4FBEC4"],
  },
  {
    id: "warm", label: "따뜻한 계열", note: "빨강·주황·노랑·분홍",
    colors: ["#FF8F49", "#FFC54D", "#FC6183", "#F7ED6C", "#F1B77E", "#FFB4E2", "#F56F57", "#FFDDB2", "#F480DE", "#FFA1A1", "#D1B64A", "#FFCCD3"],
  },
  {
    id: "contrast", label: "고대비", note: "모든 색 7:1 이상",
    colors: ["#4CD0FF", "#FF7ED8", "#52FE67", "#FFBD0B", "#DAB3FF", "#FF857D", "#39FFFB", "#FEFF4B", "#C6FB50", "#FFA65B", "#B5CEFF", "#FFFFFF"],
  },
  {
    id: "muted", label: "차분하게", note: "채도를 낮춘 회색빛 톤",
    colors: ["#DBE6F2", "#95B5D6", "#9AE0DF", "#A595C4", "#F5ECC6", "#94C5A4", "#E8C3E4", "#BF9C89", "#BAC3DF", "#69AABA", "#C8E1B1", "#DBA8AF"],
  },
];

export const CUSTOM = "custom";

export interface LaneTheme {
  // A preset id, or CUSTOM to use `custom`.
  preset: string;
  // The user's own colors; null until they first pick CUSTOM.
  custom: string[] | null;
}

export const DEFAULT_THEME: LaneTheme = { preset: "gitgraph", custom: null };

const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

export function normalizeLaneTheme(v: unknown): LaneTheme {
  if (!v || typeof v !== "object") return DEFAULT_THEME;
  const { preset, custom } = v as Partial<LaneTheme>;
  const okCustom = Array.isArray(custom) && custom.length === LANE_COLORS.length && custom.every(isHex) ? custom.map((c) => c.toUpperCase()) : null;
  const okPreset = preset === CUSTOM ? (okCustom ? CUSTOM : DEFAULT_THEME.preset) : LANE_PRESETS.some((p) => p.id === preset) ? preset! : DEFAULT_THEME.preset;
  return { preset: okPreset, custom: okCustom };
}

export const presetColors = (id: string) => (LANE_PRESETS.find((p) => p.id === id) ?? LANE_PRESETS[0]).colors;

export function themeColors(t: LaneTheme): readonly string[] {
  return t.preset === CUSTOM && t.custom ? t.custom : presetColors(t.preset);
}

// Switching to CUSTOM for the first time starts from whatever is on screen.
export function pickPreset(t: LaneTheme, id: string): LaneTheme {
  if (id === CUSTOM) return { preset: CUSTOM, custom: t.custom ?? [...themeColors(t)] };
  return { ...t, preset: id };
}

export function setCustomColor(t: LaneTheme, i: number, color: string): LaneTheme {
  if (!isHex(color) || i < 0 || i >= LANE_COLORS.length) return t;
  const custom = [...(t.custom ?? themeColors(t))];
  custom[i] = color.toUpperCase();
  return { preset: CUSTOM, custom };
}

export const resetCustom = (): LaneTheme => ({ preset: CUSTOM, custom: [...presetColors(DEFAULT_THEME.preset)] });

export const laneVar = (i: number) => `--lane-${i}`;

export function laneVars(colors: readonly string[]): Record<string, string> {
  return Object.fromEntries(colors.map((c, i) => [laneVar(i), c]));
}

const channel = (hex: string, i: number) => {
  const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

function luminance(hex: string) {
  return 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
}

export function contrastRatio(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// Machado et al. (2009) dichromacy matrices, applied to linear sRGB.
const CVD = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
} as const;
export type Cvd = keyof typeof CVD;

function linearRgb(hex: string, cvd?: Cvd) {
  const c = [0, 1, 2].map((i) => channel(hex, i));
  if (!cvd) return c;
  return CVD[cvd].map((row) => Math.min(1, Math.max(0, row[0] * c[0] + row[1] * c[1] + row[2] * c[2])));
}

function oklab(hex: string, cvd?: Cvd) {
  const [r, g, b] = linearRgb(hex, cvd);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// Perceptual distance (OKLab Euclidean): 0 is identical, ~0.02 is a just-noticeable difference.
// With `cvd`, both colors are first seen as a protanope or deuteranope would see them.
export function colorDistance(a: string, b: string, cvd?: Cvd) {
  const [x, y] = [oklab(a, cvd), oklab(b, cvd)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

export const lowContrast = (colors: readonly string[]) => colors.filter((c) => contrastRatio(c, TILE_BG) < MIN_CONTRAST).length;
