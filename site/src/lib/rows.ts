// Table rows derived from a report: one per change record, with the numbers split
// into columns so they can be sorted.

import { PRIORITY } from "../types.ts";
import type { Category, Change, Report, Scene } from "../types.ts";
import type { RoundFaces } from "../formats/step/holes.ts";
import { indexParts, onlyPart } from "./visibility.ts";
import { colourHex, fmt, propertyDisplay } from "./format.ts";

export interface ChangeRow {
  i: number; // index into report.changes
  cat: Category;
  rank: number; // PRIORITY order, for sorting by change type
  name: string; // the record's full name
  part: string;
  file?: string; // shown for an only part that has no name in its file
  exact?: boolean; // on a drawing, where R1 and R001 or a_b and a b are different things
  assembly: string;
  volBefore?: number;
  volAfter?: number;
  facesBefore?: number;
  facesAfter?: number;
  moved?: string; // how far, in words, where millimeters are too large
  movedMm?: number;
  movedDeg?: number;
  mirrored?: boolean; // the new shape is the old one's mirror image
  turned?: boolean; // approximate mode knows only that it turned
  sameAfterTurn?: boolean; // so a feature may have moved instead
  sameWithin?: number; // it only moved, and its surfaces are at most this far apart there, mm
  notCompared?: boolean; // it moved, and nobody knows whether its shape changed too
  whole?: boolean; // the part is all there is in both files
  recolored?: boolean; // the metadata that changed is the color, not a name
  numbers?: { count: number; lines: string[] }; // the part numbers that changed
  peak?: number; // largest sampled distance between the two surfaces, mm
  round?: string; // which holes and cylinders changed, in words
  positionUnclear?: boolean; // reshaped, and nobody knows where the old shape lies on the new one
  placements: number;
  body?: { of: number; count: number }; // it is one of so many bodies of this part
  detail: string;
  property?: ReturnType<typeof propertyDisplay>;
  in3d: boolean;
}

function parentOf(path: string) {
  const i = path.lastIndexOf(" / ");
  return i < 0 ? "" : path.slice(0, i);
}

function commonPrefix(paths: string[]) {
  if (!paths.length) return "";
  const split = paths.map((p) => p.split(" / "));
  const out: string[] = [];
  for (let k = 0; k < split[0].length; k++) {
    const seg = split[0][k];
    if (split.every((s) => s[k] === seg)) out.push(seg);
    else break;
  }
  return out.join(" / ");
}

const BODIES = new Set<Category>(["added", "removed", "geometry_modified", "position_modified"]); // changes that one body of a part can have
// At most two kinds of change are named, and the others counted.
export function roundWords(faces: RoundFaces[], others: boolean) {
  const mm = (v: number) => String(+v.toFixed(3));
  const words = faces.map(({ hollow, before, after, distance, count }) => {
    const one = hollow ? "hole" : "cylinder", some = count > 1 ? count + " " : "", sized = (d: number) => (count > 1 ? `${one}s of ${mm(d)} mm` : `${mm(d)} mm ${one}`);
    if (before === undefined) return `${some}new ${sized(after!)}`;
    if (after === undefined) return `removed ${some}${sized(before)}`;
    if (before === after) return some + sized(after) + " moved" + (distance ? ` ${mm(distance)} mm` : "");
    return `${some}${one}${count > 1 ? "s" : ""} ${mm(before)} → ${mm(after)} mm`;
  });
  const more = words.length - 2, list = [...words.slice(0, 2), ...(more > 0 ? [more + " more"] : []), ...(others ? ["other changes"] : [])];
  return list.length > 1 ? list.slice(0, -1).join(", ") + " and " + list[list.length - 1] : list[0];
}

const once = new Set(["block", "joint", "link", "body", "model", "frame"]); // drawn in several pieces, but there only once

function detail(c: Change): string {
  const ev = (c.evidence ?? {}) as Record<string, unknown>;
  switch (c.category) {
    case "geometry_modified": {
      if (ev.mirrored) return "mirror image of the old shape, or a feature moved to the mirrored place";
      const b = c.before as Record<string, number> | undefined, a = c.after as Record<string, number> | undefined;
      if (b?.faces === undefined && b?.area_mm2 !== undefined && a?.area_mm2 !== undefined && fmt(b.area_mm2) !== fmt(a.area_mm2)) {
        return `area ${fmt(b.area_mm2)} → ${fmt(a.area_mm2)} mm²`;
      }
      return "";
    }
    case "geometry_inconclusive":
      if (ev.remeshed) return "The shape may be the same or changed. The difference can be a small edit or another export of the same shape. To be sure, export both revisions with the same settings.";
      if (ev.undrawn) return "The shape may be the same or changed. One revision has a face that could not be drawn. Check this part yourself.";
      return "The shape may be the same or changed. The exact check could not decide. Check this part yourself.";
    case "quantity_changed":
      return `quantity ${c.before} → ${c.after}`;
    case "metadata_changed":
      if (c.numbers) return "";
      if (c.field === "color") return `color ${colourHex(c.before)} → ${colourHex(c.after)}`;
      return `${c.field ?? "name"}: ${c.before ?? ""} → ${c.after ?? ""}`;
    case "hierarchy_changed":
      return `assembly ${c.before || "top level"} → ${c.after || "top level"}`;
    case "added":
    case "removed":
      return c.level === "definition" ? "part or assembly definition" : c.level === "instance" ? "placement" : "";
    case "unresolved_identity":
      return "This may be the same part or another one. Several parts fit. Check which part it is.";
    case "position_modified":
      if (ev.moved) return [c.before, c.after].filter(Boolean).join(" → ");
      if (typeof ev.world_translation_mm !== "number" && typeof ev.centroid_moved_mm !== "number") {
        return `${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`;
      }
      return "";
    default:
      return "";
  }
}

export function changeRows(report: Report, scene: Scene, file?: string): ChangeRow[] {
  const only = onlyPart(indexParts(scene).parts);
  const unnamed = only && scene.head[only.head!].unnamed;
  const edited = new Set(report.changes.filter((c) => c.category.startsWith("geometry")).flatMap((c) => c.occ.head));
  return report.changes.map((c, i) => {
    const property = c.category === "property_changed" ? propertyDisplay(c.field ?? "", c.before, c.after) : null;
    let part = property ? c.name + " · " + property.field : c.name;
    let assembly = "";
    if (c.level === "instance" && c.name.includes(" / ")) {
      // an instance record is named by its path: the last segment is the placement
      assembly = parentOf(c.name);
      part = c.name.slice(assembly.length + 3);
    } else {
      const side = c.occ.head.length ? "head" : "base";
      const parents = [...new Set(c.occ[side].map((k) => parentOf(scene[side][k]?.path ?? "")))];
      if (parents.length === 1) assembly = parents[0];
      else if (parents.length > 1) assembly = commonPrefix(parents) || `${parents.length} assemblies`;
    }
    const row: ChangeRow = {
      property: property ?? undefined,
      i,
      cat: c.category,
      rank: PRIORITY.indexOf(c.category),
      name: c.name,
      part,
      file: unnamed ? file : undefined,
      exact: scene.flat || undefined,
      assembly,
      detail: property ? property.before + " → " + property.after : detail(c),
      placements: once.has(c.level) ? 1 : Math.max(c.occ.base.length, c.occ.head.length),
      in3d: c.occ.base.length + c.occ.head.length > 0,
    };
    if (c.category === "metadata_changed") row.recolored = c.field === "color";
    if (BODIES.has(c.category)) {
      const side = c.category === "removed" ? "base" : "head", partOf = scene[side][c.occ[side][0]]?.partOf;
      const count = partOf === undefined ? 0 : scene[side].filter((o) => o.partOf === partOf).length;
      if (count > 1) row.body = { of: partOf!, count };
    }
    if (c.numbers) row.numbers = {
      count: c.numbers.reduce((sum, { count }) => sum + count, 0),
      lines: c.numbers.map(({ name, before, after }) => `${name}: ${before} → ${after}`),
    };
    if (typeof c.evidence?.max_sample_mm === "number") row.peak = c.evidence.max_sample_mm;
    if (Array.isArray(c.evidence?.round_faces)) row.round = roundWords(c.evidence.round_faces, !!c.evidence.other_changes);
    row.positionUnclear = !!c.evidence?.position_unclear;
    if (c.category === "geometry_modified") {
      row.mirrored = c.evidence?.mirrored === true;
      const b = c.before as Record<string, number> | undefined, a = c.after as Record<string, number> | undefined;
      row.volBefore = b?.volume_mm3;
      row.volAfter = a?.volume_mm3;
      row.facesBefore = b?.faces;
      row.facesAfter = a?.faces;
    }
    if (c.category === "position_modified") {
      row.whole = scene.base.length === 1 && scene.head.length === 1;
      const ev = (c.evidence ?? {}) as Record<string, unknown>;
      if (typeof ev.moved === "string") row.moved = ev.moved;
      else if (typeof ev.world_translation_mm === "number") {
        row.movedMm = ev.world_translation_mm;
        row.movedDeg = typeof ev.world_rotation_deg === "number" ? ev.world_rotation_deg : 0;
      } else if (typeof ev.centroid_moved_mm === "number") {
        row.movedMm = ev.centroid_moved_mm;
        row.turned = !!ev.turned;
        row.sameAfterTurn = !!ev.same_shape_after_turn;
        row.notCompared = ev.shape_compared === false;
        if (typeof ev.shape_gap_mm === "number" && !edited.has(c.occ.head[0])) row.sameWithin = ev.shape_gap_mm;
      }
    }
    return row;
  });
}
