// Experimental evidence from the imported kernel solid, *not* proof that
// the original file's geometry was faithfully reconstructed. Do not use
// these diagnostics for comparison verdicts until the kernel/coverage and
// alignment acceptance gates have been proven.
import type { Pose } from "../approx/lay.ts";

export type Bounds6 = [number, number, number, number, number, number];
export type NativeBoundsUnavailable =
  | "absent" | "unsupported" | "invalid" | "unbounded" | "budget" | "kernel_error"
  | "malformed" | "joined_or_reconstructed" | "ambiguous_occurrence"
  | "incomplete_import" | "contradictory_mesh";

export type NativeBoundsEvidence =
  | { status: "measured"; scope: "imported-solid"; frame: "placed-mm";
      bounds: Bounds6; maxEntityToleranceMm: number; topologyOccurrences: number }
  | { status: "unavailable"; reason: NativeBoundsUnavailable };

export const unavailableNativeBounds = (reason: NativeBoundsUnavailable): NativeBoundsEvidence =>
  ({ status: "unavailable", reason });

const kernelRefusals = new Set(["unsupported", "invalid", "unbounded", "budget", "kernel_error"]);
const numeric = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const validBounds = (b: number[]) => b.length === 6 && Array.from(b).every(Number.isFinite) &&
  b.slice(0, 3).every((v, i) => v <= b[i + 3]);

/** Validate the opt-in annotation and reject contradictory render vertices.
 * Unreferenced vertices do not form the displayed boundary. A mesh inside
 * the box does not prove native source or trim coverage. Tolerance is
 * contextual numerical allowance, not a certified Hausdorff error bound.
 */
export function readNativeBounds(raw: unknown, scale: number, positions: ArrayLike<number>,
  index: ArrayLike<number>): NativeBoundsEvidence {
  if (raw === undefined) return unavailableNativeBounds("absent");
  if (!raw || typeof raw !== "object" || !numeric(scale) || scale <= 0)
    return unavailableNativeBounds("malformed");
  const v = raw as Record<string, unknown>;
  if (typeof v.status === "string" && kernelRefusals.has(v.status))
    return unavailableNativeBounds(v.status as NativeBoundsUnavailable);
  if (v.status !== "measured" || !Array.isArray(v.bounds) || !v.bounds.every(numeric) ||
      !validBounds(v.bounds) || !numeric(v.maxEntityTolerance) || v.maxEntityTolerance < 0 ||
      !numeric(v.topologyOccurrences) || !Number.isSafeInteger(v.topologyOccurrences) ||
      v.topologyOccurrences <= 0 || v.topologyOccurrences > 20000)
    return unavailableNativeBounds("malformed");
  const bounds = v.bounds.map(n => n * scale);
  const tolerance = v.maxEntityTolerance * scale;
  if (!validBounds(bounds) || !Number.isFinite(tolerance)) return unavailableNativeBounds("malformed");
  if (!index.length) return unavailableNativeBounds("incomplete_import");
  // Do not use a potentially large source entity tolerance to excuse a mesh
  // extending outside its imported solid. The reported tolerance is context.
  const margin = Math.max(1e-7, 16 * Number.EPSILON * Math.max(1, ...bounds.map(Math.abs)));
  for (let i = 0; i < index.length; i++) {
    const at = 3 * index[i];
    if (!Number.isSafeInteger(index[i]) || !Number.isSafeInteger(at) || at < 0 || at + 2 >= positions.length)
      return unavailableNativeBounds("contradictory_mesh");
    for (let axis = 0; axis < 3; axis++) {
      const p = positions[at + axis] * scale;
      if (!Number.isFinite(p) || p < bounds[axis] - margin || p > bounds[axis + 3] + margin)
        return unavailableNativeBounds("contradictory_mesh");
    }
  }
  return { status: "measured", scope: "imported-solid", frame: "placed-mm", bounds: bounds as Bounds6,
    maxEntityToleranceMm: tolerance, topologyOccurrences: v.topologyOccurrences };
}

/** Transform an AABB exactly only for signed axis permutations plus a shift.
 * A general rotation of the six extrema would produce only a containing
 * box, not the rotated native extrema. No rounding unmatched rotations.
 * Reflections are not accepted as rigid same-orientation alignment.
 */
export function alignedNativeBounds(bounds: Bounds6, pose: Pose): Bounds6 | undefined {
  if (!validBounds(bounds) || pose.r.length !== 3 || pose.t.length !== 3 || !pose.t.every(Number.isFinite))
    return;
  const axes: number[] = [], signs: number[] = [];
  for (const row of pose.r) {
    if (row.length !== 3 || !row.every(v => v === 0 || v === 1 || v === -1)) return;
    const nonzero = row.map((v, i) => v !== 0 ? i : -1).filter(i => i !== -1);
    if (nonzero.length !== 1) return;
    axes.push(nonzero[0]); signs.push(row[nonzero[0]]);
  }
  if (new Set(axes).size !== 3) return;
  const inversions = +(axes[0] > axes[1]) + +(axes[0] > axes[2]) + +(axes[1] > axes[2]);
  if ((inversions % 2 ? -1 : 1) * signs[0] * signs[1] * signs[2] !== 1) return;
  const out = [0, 0, 0, 0, 0, 0] as Bounds6;
  for (let i = 0; i < 3; i++) {
    const j = axes[i], sign = signs[i];
    out[i] = sign * bounds[sign === 1 ? j : j + 3] + pose.t[i];
    out[i + 3] = sign * bounds[sign === 1 ? j + 3 : j] + pose.t[i];
  }
  return validBounds(out) ? out : undefined;
}

/** Numerical placed extent discrepancy, NOT a verdict or certified lower
 * bound. Caller must have independently established the same occurrence and
 * accepted base-to-head pose. A small result never establishes equality.
 */
export function nativeExtentDiagnostic(base: NativeBoundsEvidence | undefined,
  head: NativeBoundsEvidence | undefined, acceptedPose: Pose | undefined): number | undefined {
  if (base?.status !== "measured" || head?.status !== "measured" || !acceptedPose) return;
  const aligned = alignedNativeBounds(base.bounds, acceptedPose);
  if (!aligned || !validBounds(head.bounds)) return;
  const extents = Math.max(...aligned.map((v, i) => Math.abs(v - head.bounds[i])));
  return Number.isFinite(extents) ? extents : undefined;
}
