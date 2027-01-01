import type { Parsed } from "../../approx/diff.ts";
import { Step, dot, far, sub, unit, type Face } from "./solids.ts";
import { Unsupported } from "../unsupported.ts";

// Prevent a known wrong-side triangulation of a standalone spherical solid
// trimmed by one planar disk. This is a refusal guard, not a replacement CAD
// kernel. Other topologies, placement encodings and ambiguous source data
// retain the existing path; the guard never rewrites the supplied geometry.
export function verifyStepSphericalTrim(bytes: Uint8Array, parsed: Parsed) {
  if (bytes.length > 131072 || parsed.warning || parsed.short || parsed.parts.length !== 1) return;
  const part = parsed.parts[0];
  if (part.faces !== 2 || part.undrawn || part.index.length > 600000) return;
  const text = new TextDecoder("latin1").decode(bytes);
  if ((text.match(/\bMANIFOLD_SOLID_BREP\s*\(/g) ?? []).length !== 1 || (text.match(/\bSPHERICAL_SURFACE\s*\(/g) ?? []).length !== 1 ||
      /\b(?:NEXT_ASSEMBLY_USAGE_OCCURRENCE|ASSEMBLY_COMPONENT_USAGE|ITEM_DEFINED_TRANSFORMATION|MAPPED_ITEM|CARTESIAN_TRANSFORMATION_OPERATOR\w*|REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION)\b/i.test(text)) return;
  // An optional independent verification must not turn a parsing limitation
  // into an import failure. Only the explicit contradictory-side witness below
  // is a reason to refuse.
  let file: Step;
  try { file = new Step(bytes); } catch { return; }
  const solid = file.solids[0];
  if (file.solids.length !== 1 || solid.faces.length !== 2 || solid.faces.some((f) => f.inner)) return;
  const frame = (f: Face, kind: string, length: number) => {
    const s = f.surface;
    if (s.length !== length || s[1] !== kind || s[2] !== "AXIS2_PLACEMENT_3D" || !Array.isArray(s[3]) || s[3].length !== 3 || !s[3].every(Number.isFinite) || s[4] !== "DIRECTION" || s[8] !== "DIRECTION" || ![".T.", ".F."].includes(String(s[0]))) return;
    const axis = s.slice(5, 8);
    if (!axis.every((v) => typeof v === "number" && Number.isFinite(v)) || Math.abs(Math.hypot(...axis as number[]) - 1) > 1e-7) return;
    return { center: s[3], normal: unit(axis as number[]).map((v) => s[0] === ".T." ? v : -v), surface: s };
  };
  const spherical = solid.faces.find((f) => f.surface[1] === "SPHERICAL_SURFACE");
  const planar = solid.faces.find((f) => f.surface[1] === "PLANE");
  if (!spherical || !planar || spherical.surface[0] !== ".T.") return;
  const sphere = frame(spherical, "SPHERICAL_SURFACE", 13), plane = frame(planar, "PLANE", 12);
  if (!sphere || !plane || typeof sphere.surface[12] !== "number") return;
  const r = sphere.surface[12] * file.scale, d = dot(plane.normal, sub(plane.center, sphere.center));
  if (!(r > 0 && Math.abs(d) < r)) return;
  const noise = Math.max(1e-8, Math.max(...sphere.center.map(Math.abs), r) * 2 ** -22);
  if (!Number.isFinite(noise) || noise > 0.000125) return;
  const diskCenter = sphere.center.map((v, i) => v + d * plane.normal[i]), diskRadius = Math.sqrt((r - d) * (r + d));
  // Verify the two native faces share the same circular boundary. This excludes
  // arbitrary planar regions and surfaces which are not this sphere's trim.
  if (!planar.edges.length || planar.edges.some((e) => !e.on || e.on === "line" || !spherical.edges.some((q) => q.id === e.id) ||
    !(far(e.on.at, diskCenter) <= noise) || !(Math.abs(e.on.radius - diskRadius) <= noise) ||
    !(Math.abs(Math.abs(dot(e.on.axis, plane.normal)) - 1) <= 1e-7))) return;
  if (part.positions.length % 3 || !part.index.length) return;
  let onPlane = false, onSphere = false, wrongSide = false;
  const seen = new Uint8Array(part.positions.length / 3);
  for (const i of part.index) {
    if (seen[i]) continue;
    seen[i] = 1;
    const p = [part.positions[3 * i], part.positions[3 * i + 1], part.positions[3 * i + 2]];
    const axial = dot(plane.normal, sub(p, sphere.center)), onBall = Math.abs(far(p, sphere.center) - r) <= noise;
    const onDisk = Math.abs(axial - d) <= noise && far(p, diskCenter) <= diskRadius + noise;
    // Native placement must actually match the returned mesh. Otherwise the
    // evidence cannot identify which side should be retained.
    if (!onBall && !onDisk) return;
    onPlane ||= onDisk;
    onSphere ||= onBall && Math.abs(axial - d) > noise;
    wrongSide ||= axial > d + noise;
  }
  if (onPlane && onSphere && wrongSide)
    throw new Unsupported("The STEP reader reconstructed a spherical trim on the wrong side of its cutting plane. Export both revisions as BREP or IGES, or use the native STEP comparison.");
}
