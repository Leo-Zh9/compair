import { describe, type Parsed } from "../../approx/diff.ts";
import { ext, units, type Unit } from "../settings.ts";
import { Step } from "./solids.ts";
import type { Input } from "../model.ts";

type Sphere = { center: number[]; radius: number };
const number = (s: string) => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[ED][-+]?\d+)?$/i.test(s.trim()) ? Number(s.replace(/D/i, "E")) : NaN;

// Narrow source-level proof, not a fitted sphere or a tessellation tolerance.
// A complete single spherical face, with no independent assembly occurrence
// placement, has no physical orientation. Unsupported encodings fall back.
function stepSphere(bytes: Uint8Array, text: string): Sphere | undefined {
  if (/\b(?:NEXT_ASSEMBLY_USAGE_OCCURRENCE|ASSEMBLY_COMPONENT_USAGE|ITEM_DEFINED_TRANSFORMATION|MAPPED_ITEM|CARTESIAN_TRANSFORMATION_OPERATOR\w*|REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION)\b/i.test(text)) return;
  if ((text.match(/\bSPHERICAL_SURFACE\s*\(/g) ?? []).length !== 1 || (text.match(/\bMANIFOLD_SOLID_BREP\s*\(/g) ?? []).length !== 1) return;
  const file = new Step(bytes), solid = file.solids[0];
  if (file.solids.length !== 1 || solid.faces.length !== 1 || solid.faces[0].inner) return;
  const s = solid.faces[0].surface;
  if (s.length !== 13 || s[0] !== ".T." || s[1] !== "SPHERICAL_SURFACE" || s[2] !== "AXIS2_PLACEMENT_3D" || !Array.isArray(s[3]) || s[4] !== "DIRECTION" || s[8] !== "DIRECTION" || typeof s[12] !== "number") return;
  return { center: s[3], radius: s[12] * file.scale };
}

function brepSphere(text: string, scale: number): Sphere | undefined {
  if (!/^Locations 0\s*$/m.test(text) || !/^Surfaces 1\s*$/m.test(text)) return;
  if (["So", "Sh", "Fa"].some((kind) => (text.match(new RegExp("^" + kind + "\\s*$", "gm")) ?? []).length !== 1)) return;
  const row = /^Surfaces 1[^\S\r\n]*\r?\n([^\r\n]+)/m.exec(text)?.[1].trim().split(/\s+/).map(number);
  // Open CASCADE text BREP spherical surface (type 4): origin, frame, radius.
  if (!row || row.length !== 14 || row[0] !== 4 || !row.every(Number.isFinite)) return;
  return { center: row.slice(1, 4).map((v) => v * scale), radius: row[13] * scale };
}

// IGES Hollerith strings can include delimiter characters. Only standard
// comma/semicolon-delimited, millimeter, unit-scale records are recognized.
function globalFields(text: string): string[] {
  const fields: string[] = [];
  let rest = text;
  while (rest.length) {
    rest = rest.trimStart();
    const h = /^(\d+)H/i.exec(rest);
    if (h) {
      const end = h[0].length + Number(h[1]);
      if (rest[end] !== "," && rest[end] !== ";") return [];
      fields.push(rest.slice(h[0].length, end)); rest = rest.slice(end + 1);
    } else {
      const end = rest.search(/[,;]/);
      if (end < 0) break;
      fields.push(rest.slice(0, end).trim()); rest = rest.slice(end + 1);
    }
  }
  return fields;
}

function igesSphere(text: string): Sphere | undefined {
  const lines = text.split(/\r?\n/), global = globalFields(lines.filter((l) => l[72] === "G").map((l) => l.slice(0, 72)).join(""));
  if (global[0] !== "" || global[1] !== "" || number(global[12] ?? "") !== 1 || global[13] !== "2" || global[14] !== "MM") return;
  const directory = lines.filter((l) => l[72] === "D"), parameters = lines.filter((l) => l[72] === "P");
  const entities = new Map<number, { type: number; transform: number; values: number[] }>();
  const kinds = new Set([186, 514, 510, 196, 116, 123, 508, 502, 110, 504, 100, 124]);
  if (directory.length % 2) return;
  for (let i = 0; i < directory.length; i += 2) {
    const d = directory[i], seq = d.slice(73), type = Number(d.slice(0, 8)), id = Number(seq), transform = Number(d.slice(48, 56));
    if (!kinds.has(type) || !/^\s*\d+\s*$/.test(seq) || !Number.isSafeInteger(id) || id <= 0 || entities.has(id) || Number(directory[i+1].slice(0, 8)) !== type) return;
    const raw = parameters.filter((l) => /^\s*\d+\s*$/.test(l.slice(64, 72)) && Number(l.slice(64, 72)) === id).map((l) => l.slice(0, 64)).join("").trim();
    const values = raw.endsWith(";") ? raw.slice(0, -1).split(",").map(number) : [];
    if (values[0] !== type || !values.every(Number.isFinite)) return;
    entities.set(id, { type, transform, values });
  }
  const of = (type: number) => [...entities.values()].filter((e) => e.type === type);
  if ([186, 514, 510, 196].some((type) => of(type).length !== 1 || of(type)[0].transform !== 0)) return;
  const solid = of(186)[0].values, shell = entities.get(solid[1]);
  if (solid.length !== 4 || solid[2] !== 1 || solid[3] !== 0 || shell?.type !== 514 || shell.values.length !== 4 || shell.values[1] !== 1 || shell.values[3] !== 1) return;
  const face = entities.get(shell.values[2]), sphere = face && entities.get(face.values[1]);
  if (face?.type !== 510 || sphere?.type !== 196 || sphere.values.length !== 5) return;
  const center = entities.get(sphere.values[1]);
  if (center?.type !== 116 || center.transform !== 0 || center.values.length !== 5) return;
  return { center: center.values.slice(1, 4), radius: sphere.values[2] };
}

export function nativeSphere(input: Input, parsed: Parsed, unit: Unit): Sphere | undefined {
  // Reading more source cannot prove a standalone sphere in these narrow encodings.
  if (input.bytes.length > 65536 || parsed.warning || parsed.loose || parsed.short || parsed.parts.length !== 1) return;
  const p = parsed.parts[0];
  if (p.faces !== 1 || p.undrawn || p.index.length > 600000) return;
  const type = ext(input.name);
  if (!/^(ste?p|ige?s|brep)$/.test(type)) return;
  const text = new TextDecoder("latin1").decode(input.bytes);
  let sphere: Sphere | undefined;
  try {
    sphere = type === "brep" ? brepSphere(text, units[unit]) : /^ste?p$/.test(type) ? stepSphere(input.bytes, text) : igesSphere(text);
  } catch {
    // This optional exact check must never stop the ordinary comparison.
    return;
  }
  if (!sphere || sphere.center.length !== 3 || !sphere.center.every(Number.isFinite) || !Number.isFinite(sphere.radius) || sphere.radius <= 0) return;
  const { center: [x, y, z], radius } = sphere;
  // Verify the native primitive belongs to this actual kernel result, not an
  // unused source entity or an unaccounted placement; require a closed full ball.
  const rounding = Math.max(1e-8, Math.max(Math.abs(x), Math.abs(y), Math.abs(z), radius) * 2 ** -22);
  if (!(rounding <= 0.000125)) return;
  for (let i = 0; i < p.positions.length; i += 3)
    if (!(Math.abs(Math.hypot(p.positions[i]-x, p.positions[i+1]-y, p.positions[i+2]-z) - radius) <= rounding)) return;
  const { closed, vol, area } = describe(p.positions, p.index);
  const fullArea = 4 * Math.PI * radius ** 2, fullVolume = fullArea * radius / 3;
  if (!closed || vol === undefined || !(vol >= 0.9 * fullVolume && vol <= 1.00001 * fullVolume && area >= 0.9 * fullArea && area <= 1.00001 * fullArea)) return;
  return sphere;
}

export const sameNativeSphere = (a: Sphere | undefined, b: Sphere | undefined) => !!a && !!b && a.radius === b.radius && a.center.every((v, i) => v === b.center[i]);
