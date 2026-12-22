import { fmt } from "./format.ts";
import type { ChangeRow } from "./rows.ts";
import type { Report, Scene, SampleInfo } from "../types.ts";

export const isUncertain = (row: ChangeRow) => row.cat === "unresolved_identity" || row.cat === "geometry_inconclusive";

// Display names only. Identity always comes from the report and occurrence index.
const names: Record<string, string> = {
  v6_hotend_fan_with_shroud: "Hotend fan and shroud",
  m3_8mm_flathead_screw_92125A128_92125A128: "M3 flat head screws",
  m3_heat_set_insert_94180A331_94180A331: "M3 heat-set inserts",
  m3_40mm_socket_cap_screw_91292A024_91292A024: "M3 socket screws",
  "6mm belt cover (1)": "Belt cover",
  "6mm belt cover (1)(Mirror)": "Belt cover · mirrored",
};
export function displayName(part: string) {
  const name = names[part] ?? part.replace(/^(.+):(\d+) \(\1\)$/, "$1:$2").replaceAll("_", " ").trim();
  return name ? name[0].toUpperCase() + name.slice(1) : "Unnamed part";
}

const number = (n: number) => (n && Math.abs(n) < 0.001 ? n.toPrecision(2) : String(+n.toFixed(3)));
// Samples can miss the farthest point, so more digits would only look exact.
const sampled = (n: number) => +(n < 1 ? n.toPrecision(2) : n.toFixed(1)) + " mm";
export function delta(row: ChangeRow) {
  // Kernel noise next to a real turn is not a distance.
  const movedMm = (row.movedDeg || row.turned) && (row.movedMm ?? 0) < 0.0005 ? 0 : row.movedMm;
  const move = [
    movedMm ? number(movedMm) + " mm" : "",
    row.movedDeg ? number(row.movedDeg) + "°" : row.turned ? "turned" : "",
  ].filter(Boolean);
  switch (row.cat) {
    case "position_modified":
      return !movedMm && (row.movedDeg || row.turned)
        ? "Turned" + (row.movedDeg ? " " + number(row.movedDeg) + "°" : "")
        : "Moved" + (move.length ? " " + move.join(" · ") : "");
    case "geometry_modified":
      return row.mirrored ? "Mirrored" : "Reshaped" + (row.peak ? " · up to " + sampled(row.peak) : "");
    case "geometry_inconclusive":
      return "Shape inconclusive";
    case "unresolved_identity":
      return "Match inconclusive";
    case "hierarchy_changed":
      return "Assembly changed";
    case "property_changed":
      return "Changed";
    case "metadata_changed":
      return "Metadata";
    case "quantity_changed":
      return row.detail.replace("quantity", "Quantity");
    default:
      return row.cat === "added" ? "Added" : "Removed";
  }
}

// What is said about a change besides delta(). The list and the Markdown export both read these
// lines, so a new one belongs here. The list keeps the folded ones behind Details.
export function facts(r: ChangeRow) {
  const list: { text: string; folded: boolean }[] = [];
  const add = (text: string, folded = false) => list.push({ text, folded });
  if (r.property) add(r.detail);
  if (r.peak !== undefined) add(`Peak sampled difference · ${sampled(r.peak)}`);
  if (r.placements > 1) add(`${r.placements} placements`);
  if (r.volBefore !== undefined && r.volAfter !== undefined) add(`${fmt(r.volBefore)} → ${fmt(r.volAfter)} mm³`);
  if (isUncertain(r)) add(r.detail);
  if (r.assembly && r.assembly !== r.name && !r.name.startsWith(r.assembly + " / ")) add(`Assembly · ${r.assembly}`, true);
  if (r.detail && !r.property && !isUncertain(r) && r.cat !== "quantity_changed") add(r.detail, true); // delta() has the quantity
  if (r.facesBefore !== undefined) add(`Faces · ${r.facesBefore} → ${r.facesAfter}`, true);
  return list;
}

export function groupsFor(rows: ChangeRow[], scene: Scene, report: Report, focus?: string) {
  const groups = new Map<string, ChangeRow[]>();
  const definitions = new Map<string, string>();
  for (const c of report.changes) {
    if (c.level !== "definition" || (c.category !== "added" && c.category !== "removed")) continue;
    const side = c.category === "added" ? "head" : "base";
    if (c[side]) definitions.set(side + c[side], c.category);
  }
  for (const r of rows) {
    const c = report.changes[r.i];
    const side = c.occ.head.length ? "head" : "base";
    const occ = scene[side][c.occ[side][0]];
    // Only group repeated placements of the same part definition within one assembly.
    const def = c.level === "definition" ? c[side] : occ?.def;
    const related = def && definitions.get(side + def);
    const key =
      related &&
      (r.cat === related || r.cat === "quantity_changed") &&
      (c.level === "definition" || c.occ[side].length === 1)
        ? "part:" + side + def
        : !isUncertain(r) && occ?.def && c.occ[side].length === 1
          ? JSON.stringify([side, occ.def, r.cat, r.assembly])
          : "row" + r.i;
    const group = groups.get(key) ?? [];
    // Use the definition and its change colour even if the count arrived first.
    if (related && r.cat === related && c.level === "definition") group.unshift(r);
    else group.push(r);
    groups.set(key, group);
  }
  const rank = (r: ChangeRow) =>
    r.property?.field.includes("visual size") ? 0 :
    r.property?.field.includes("origin XYZ") ? 4 :
    r.property?.field.includes("collision size") ? 3 :
    focus && (r.part === focus || r.name === focus)
      ? -2
      : focus === "6mm belt cover (1)" && r.part === focus + "(Mirror)"
        ? -1
        : r.cat === "geometry_modified"
          ? 0
          : r.cat === "position_modified"
            ? 1
            : isUncertain(r)
              ? 3
              : r.cat === "metadata_changed"
                ? 4
                : 2;
  return [...groups.values()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

// A part addition can also have placement and quantity records. Count the group once.
export const sections = ["Needs verification", "Shape & properties", "Placement", "Parts & quantities", "File details"] as const;
export type Section = typeof sections[number];

export function sectionFor(r: ChangeRow): Section {
  if (isUncertain(r)) return "Needs verification";
  if (r.cat === "metadata_changed" || r.cat === "hierarchy_changed") return "File details";
  if (r.cat === "position_modified") return "Placement";
  if (r.cat === "geometry_modified" || r.cat === "property_changed") return "Shape & properties";
  return "Parts & quantities";
}

export function revision(sample: SampleInfo) {
  return sample.base.commit.slice(0, 12) + "-" + sample.head.commit.slice(0, 12);
}

export type Decision = "accepted" | "investigate";
export type Decisions = Record<number, Decision>;
export function savedDecisions(value: string | null, rows: ChangeRow[]): Decisions {
  const result: Decisions = {};
  try {
    for (const [key, decision] of Object.entries(JSON.parse(value ?? "{}"))) {
      const row = rows[Number(key)];
      if (row && (decision === "investigate" || (decision === "accepted" && !isUncertain(row))))
        result[row.i] = decision;
    }
  } catch {
    /* invalid or unavailable storage */
  }
  return result;
}

export function githubLink(input: string) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/[1-9]\d*(?:#[\w-]+)?$/.test(input) ? input : "";
}
