export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4];

export const normalizeZoom = (v: unknown) => (ZOOM_STEPS.includes(v as number) ? (v as number) : 1);

// One step toward dir; a value between steps snaps to the next step in that direction.
export function stepZoom(cur: number, dir: 1 | -1) {
  if (dir === 1) return ZOOM_STEPS.find((z) => z > cur + 1e-9) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((z) => z < cur - 1e-9) ?? ZOOM_STEPS[0];
}

export const zoomLabel = (z: number) => `${Math.round(z * 100)}%`;

export type Density = "comfortable" | "compact";

export const ROW_HEIGHT: Record<Density, number> = { comfortable: 26, compact: 20 };

export const normalizeDensity = (v: unknown): Density => (v === "compact" ? "compact" : "comfortable");
