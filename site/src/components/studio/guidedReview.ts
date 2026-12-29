import type { Report, Scene, Side } from "../../types.ts";
import type { SelectedTarget, VariantRevision } from "./StudioViewport";
import type { OccurrenceKeys } from "./occurrenceIdentity";

export type GuidedRequest = { variant: VariantRevision; changeIndex: number };

// This is an occurrence-level aid only. Never claim a hidden, missing or
// inconclusive surface was inspected, or substitute another report's row.
export function guidedEvidence(scene: Scene, report: Report, changeIndex: number, hidden: ReadonlySet<string>,
  keys: Pick<OccurrenceKeys, "key">, variantId: string, visibleSides: readonly Side[] = []): "ready" | "unavailable" | "hidden" | "other_revision" {
  const row = report.changes[changeIndex];
  if (!row || !["added", "removed", "geometry_modified", "position_modified"].includes(row.category)) return "unavailable";
  if ((row.category === "geometry_modified" || row.category === "position_modified") &&
      (!row.occ.base.length || !row.occ.head.length)) return "unavailable";
  let count = 0;
  for (const side of ["base", "head"] as const) {
    for (const index of row.occ[side]) {
      const occ = scene[side][index];
      const mesh = occ && scene.meshes[occ.g];
      if (!mesh?.positions.length || !mesh.index.length || occ.undrawn) return "unavailable";
      if (hidden.has(keys.key(variantId, side, index))) return "hidden";
      count++;
    }
  }
  if (visibleSides.some(side => !row.occ[side].length)) return "other_revision";
  return count ? "ready" : "unavailable";
}

// The renderer uses these same endpoint thresholds. A target endpoint also
// matters while the wipe animates there.
export function guidedWipeSides(wipeMode: boolean, target: number, displayed: number): Side[] {
  if (!wipeMode) return [];
  const sides: Side[] = [];
  if (target <= 0.05 || displayed <= 0.05) sides.push("base");
  if (target >= 99.95 || displayed >= 99.95) sides.push("head");
  return sides;
}

export function currentGuidedRequest(request: GuidedRequest, variants: readonly VariantRevision[],
  activeVariantId: string, selection: SelectedTarget | null): boolean {
  return selection?.kind === "change" && selection.variantId === activeVariantId &&
    request.variant.id === activeVariantId && request.changeIndex === selection.changeIndex &&
    variants.find(v => v.id === activeVariantId) === request.variant;
}

// How much further back a camera must stand to show across a tall view what a wide one shows from top to bottom.
export function narrowness(aspect: number, verticalFov = (35 * Math.PI) / 180): number {
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * Math.min(aspect, 1));
  return Math.sin(verticalFov / 2) / Math.sin(horizontalFov / 2);
}

// Fit the sphere in both viewport dimensions without asking OrbitControls
// to silently clamp it to a cropped or otherwise impossible view.
export function guidedDistance(radius: number, verticalFov: number, aspect: number,
  minDistance: number, maxDistance: number, near: number): number | null {
  if (![radius, verticalFov, aspect, minDistance, maxDistance, near].every(Number.isFinite) ||
      radius <= 0 || verticalFov <= 0 || verticalFov >= Math.PI || aspect <= 0) return null;
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect);
  const distance = Math.max(radius * 1.15 / Math.sin(Math.min(verticalFov, horizontalFov) / 2),
    minDistance, radius + near);
  return distance <= maxDistance ? distance : null;
}
