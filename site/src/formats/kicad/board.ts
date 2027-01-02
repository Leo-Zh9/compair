// Read a KiCad board. Places are in millimeters, as KiCad shows them, with y downward.
import type { Point } from "../entities.ts";
import {
  along, arc, child, circle, fieldsOf, flags, geometry, idOf, lists, number, numbers, outline, plain, point, rotated, shape, shortId, text, turned, words, written,
  kicad, type Fields, type Item, type Program, type Value,
} from "./kicad.ts";
import type { Piece, Pieces } from "../remarks.ts";
import { sexprs, type Sexpr } from "./sexpr.ts";
import { Unsupported } from "../unsupported.ts";

export type Footprint = {
  id: string;
  path: string; // the symbol in the schematic
  name: string; // its reference
  value: string;
  library: string;
  at: Point;
  turn: number;
  back: boolean;
  fields: Fields;
  pads: Item[];
  shapes: Item[]; // graphics, texts that are no property, and zones
  labels: Map<string, Item>; // texts of the reference, the value and other properties that can be seen
};
export type NetClass = { fields: Fields; nets: Set<string> };
export type Board = {
  program: Program;
  version: number;
  classes?: Map<string, NetClass>; // KiCad 4 and 5 have them in the board, later versions beside it
  fields: Fields;
  footprints: Footprint[];
  tracks: Item[];
  shapes: Item[];
  texts: Item[];
  zones: Item[];
  left: Pieces;
};

const oldest = 4; // KiCad 4, which has no date for a version yet
const oldest5 = 20171130; // KiCad 5

// The outline of a pad around its own place. A custom pad has more shapes.
function padLines(list: Sexpr, kind: string): Point[][] {
  const [w, h = w] = numbers(child(list, "size")), [x, y] = [w / 2, h / 2];
  const drill = child(list, "drill"), offset = drill && child(drill, "offset"), [dx, dy] = offset ? point(offset) : [0, 0];
  const round = kind === "circle" ? Math.min(x, y) : kind === "oval" ? Math.min(x, y)
    : kind === "roundrect" ? Math.min(x, y) * 2 * number(text(list, "roundrect_rratio") || "0") : 0;
  const steps = round > 0 ? [0, 30, 60, 90] : [0];
  const corners = ([[x, y, 0], [-x, y, 90], [-x, -y, 180], [x, -y, 270]] as const).flatMap(([cx, cy, from]) =>
    steps.map((by) => along([cx - Math.sign(cx) * round, cy - Math.sign(cy) * round], round, ((from + by) * Math.PI) / 180)));
  const lines = [[...corners, corners[0]].map(([px, py]) => [px + dx, py + dy] as Point)];
  for (const one of lists(child(list, "primitives") ?? [""])) lines.push(...(shape(one[0].replace("gr_", ""), one)?.lines ?? []));
  const hole = drill && words(drill).filter((word) => word !== "oval").map(number);
  if (hole?.length) lines.push(circle([0, 0], Math.min(...hole) / 2, 8));
  return lines;
}

const classWords: Record<string, string> = {
  trace_width: "track width", via_dia: "via size", uvia_dia: "microvia size", uvia_drill: "microvia drill", diff_pair_width: "differential pair width", diff_pair_gap: "differential pair gap",
};
const usual = /^(?:Datasheet|Description|Footprint|ki_\w+)$/; // KiCad writes these also where they are empty
const drawnLayers = /(?:SilkS|\.Cu|Edge\.Cuts)$/; // in a footprint, where the others only repeat its outline

export function board(source: string): Board {
  const found: Board = { program: kicad, version: 0, fields: new Map(), footprints: [], tracks: [], shapes: [], texts: [], zones: [], left: new Map() };
  const nets = new Map<string, string>();
  const renamed = new Map<string, string>(); // KiCad 5 writes the name that the user gave to a copper layer
  const leave = (noun: string, ...piece: Piece) => found.left.set(noun, [...(found.left.get(noun) ?? []), piece]);
  // KiCad 10 writes the name of a net where others write its number.
  const netOf = (list: Sexpr) => {
    const [, one = "", name] = child(list, "net") ?? [""];
    return String(name ?? nets.get(String(one)) ?? (nets.size ? "" : one)).replaceAll("{slash}", "/");
  };
  const layerOf = (list: Sexpr) => {
    const named = child(list, "layers") ?? child(list, "layer");
    return named ? (fieldsOf([["layers", ...words(named).filter((word) => word !== "knockout").map((word) => renamed.get(word) ?? word)]]).get("layers") ?? []).join(", ") : "";
  };
  const item = (list: Sexpr, kind: string, name: string, points: Point[], lines: Point[][], more: string[] = [], skip = geometry): Item => ({
    kind, name, layer: layerOf(list), net: netOf(list), id: idOf(list), points, turn: 0, lines,
    fields: fieldsOf([...lists(list), ...flags(more)], skip),
  });

  // Most tracks, vias and graphics have the same settings as many others, so those share one table. Later code may only change a copy.
  const tables = new Map<string, Fields>();
  function sharing(one: Item): Item {
    const key = JSON.stringify([...one.fields]), known = tables.get(key);
    if (known) one.fields = known;
    else tables.set(key, one.fields);
    return one;
  }

  function graphic(list: Sexpr, kind: string): Item | undefined {
    const known = shape(kind, list);
    if (!known) return undefined;
    const one = item(list, kind, "", known.points, known.lines, words(list));
    if (known.loop) one.loop = true;
    if (known.extra) one.fields.set(...known.extra);
    return sharing(one);
  }
  // Up to KiCad 4 the place of a 3D model is in inches. Later its list has another name, except where nothing was moved.
  const modelLists = (model: Sexpr) => lists(model).map((list): Sexpr => list[0] !== "at" ? list : ["offset", ...lists(list).map(([name, ...values]): Sexpr =>
    [name, ...values.map((n) => found.version < 20171114 ? String(+(25.4 * Number(n)).toFixed(6)) : n)])]);
  const textSkip = new Set([...geometry, "layers"]);
  function label(list: Sexpr, name: string, more: string[]): Item {
    // KiCad 4 leaves out the usual size.
    const font = child(child(list, "effects") ?? [""], "font");
    if (found.version < oldest5 && font && !child(font, "size")) font.push(["size", "1.524", "1.524"]);
    const at = child(list, "at");
    const one = item(list, "text", name, at ? [point(at)] : [], [], more.filter((word) => word !== "unlocked"), textSkip);
    one.fields.delete("unlocked");
    if (words(child(list, "layer") ?? [""]).includes("knockout")) one.fields.set("knockout", ["yes"]);
    one.turn = turned(numbers(at)[2] ?? 0);
    return one;
  }

  const zoneSkip = new Set([...geometry, "layers", "fill", "attr"]);
  function zone(list: Sexpr, owner = ""): Item | undefined {
    const outlines = lists(list).filter(([name]) => name === "polygon").map((one) => outline(child(one, "pts")));
    if (!outlines.length) throw new Error("A zone in the KiCad board has no outline. Save the board again in KiCad.");
    const layer = layerOf(list);
    const fills = lists(list).filter(([name]) => name === "filled_polygon" || name === "fill_segments");
    if (child(list, "attr") && child(child(list, "attr")!, "teardrop")) {
      leave("teardrop", layer, netOf(list), { text: written(child(list, "polygon")!) });
      return undefined;
    }
    for (const one of fills) leave("copper fill", owner, netOf(list), { text: words(one).join(" ") });
    const one = item(list, "zone", text(list, "name"), outlines.flatMap(({ points }) => points), outlines.map(({ line }) => [...line, line[0]]), [], zoneSkip);
    // Whether it is filled now is not a setting.
    fieldsOf([["fill", ...(child(list, "fill") ?? [""]).slice(1).filter((part) => part !== "yes")]], undefined, one.fields);
    const arcs = outlines.map(({ corners }) => corners).join("/").replace(/^\/*$/, "");
    if (arcs) one.fields.set("arcs at", [arcs]);
    if (outlines.length > 1) one.ends = outlines.map((_, i) => outlines.slice(0, i + 1).reduce((sum, { points }) => sum + points.length, 0));
    else one.loop = !arcs;
    return one;
  }

  const own = new Set(["at", "layer", "path", "property", "fp_text", "pad", "zone", "group", "sheetname", "sheetfile", "embedded_files", "model"]);
  function footprint(list: Sexpr) {
    const [library = "", ...more] = words(list), place = child(list, "at");
    const at = point(place), turn = turned(numbers(place)[2] ?? 0), back = layerOf(list).startsWith("B.");
    const onBoard = (lines: Point[][], local = 0) => lines.map((line) => line.map((p) => {
      const [x, y] = rotated(p, turn + local);
      return [x + at[0], y + at[1]] as Point;
    }));
    const one: Footprint = {
      id: idOf(list), path: shortId(text(list, "path")), name: "", value: "", library, at, turn, back,
      fields: fieldsOf([...lists(list).filter(([name]) => !name.startsWith("fp_")), ...flags(more)], own), pads: [], shapes: [], labels: new Map(),
    };
    // The file has the angle of a text or a pad on the board.
    const relative = (part: Item) => Object.assign(part, { turn: turned(part.turn - turn) });
    const hidden: [string, Item][] = [], sheet: string[] = [];
    const named = (key: string, part: Item) => {
      if (!part.points.length) return;
      if (part.fields.has("hide")) hidden.push([key, part]);
      else if (part.name) one.labels.set(key, relative(part));
    };
    for (const part of lists(list)) {
      const [kind, ...rest] = part;
      const [first = "", second = "", ...others] = words(part);
      if (kind === "property" || (kind === "fp_text" && first !== "user")) {
        const key = kind === "fp_text" ? first[0].toUpperCase() + first.slice(1) : first;
        if (key === "Reference") one.name = second;
        else if (key === "Value") one.value = second;
        else if (/^Sheet(name|file)$/.test(key)) sheet.push(second);
        else if (second || !usual.test(key)) one.fields.set("“" + key + "”", [second || "(empty)"]);
        named(key, label(part, second, others));
      } else if (kind === "fp_text") {
        const user = label(part, second.replace(/%R/g, "${REFERENCE}").replace(/%V/g, "${VALUE}"), others);
        if (user.fields.has("hide")) hidden.push(["", user]);
        else one.shapes.push(relative(user));
      } else if (kind === "sheetname" || kind === "sheetfile") sheet.push(first);
      else if (kind === "pad") {
        const form = others[0] ?? "", spot = point(child(part, "at"));
        const pad = item(part, form, first, [spot], padLines(part, form), others.slice(1));
        pad.fields.set("type", [second]).set("shape", [pad.kind]);
        const angle = turned((numbers(child(part, "at"))[2] ?? 0) - turn);
        one.pads.push({ ...pad, turn: angle,
          lines: onBoard(pad.lines.map((line) => line.map((p) => rotated(p, angle)).map(([x, y]) => [x + spot[0], y + spot[1]] as Point))) });
      } else if (kind === "zone") {
        const area = zone(part, one.name);
        // Its corners are places on the board.
        if (area) one.shapes.push({ ...area, points: area.points.map(([x, y]) => rotated([x - at[0], y - at[1]], -turn)) });
      } else if (kind === "group") leave("group", first, String(words(child(part, "members") ?? [""]).length));
      else if (kind === "model") fieldsOf(modelLists(part), undefined, one.fields.set("3D model", [...(one.fields.get("3D model") ?? []), ...words(part)]), "3D model ");
      else if (kind === "embedded_files") for (const file of lists(part)) leave("embedded file", text(file, "name"), text(file, "checksum"));
      else if (kind.startsWith("fp_")) {
        const graph = graphic(part, kind.slice(3));
        if (graph) one.shapes.push({ ...graph, lines: drawnLayers.test(graph.layer) ? onBoard(graph.lines) : [] });
        else leave(kind === "fp_text_box" ? "text box" : "other graphic", one.name, { text: written([kind, ...rest]) });
      }
    }
    // The description of the symbol, which KiCad 8 and later write as the property when that is empty.
    const symbol = one.fields.get("“ki_description”");
    if (symbol && !one.fields.has("“Description”")) {
      one.fields.delete("“ki_description”");
      one.fields.set("“Description”", symbol);
    }
    for (const [key, part] of hidden) leave("hidden text", one.name, key, { text: JSON.stringify([key ? "" : part.name, part.layer, part.points, relative(part).turn, [...part.fields]]) });
    // Another name of the schematic or of its sheet changes nothing on the board.
    if (one.path || sheet.length) leave("schematic link", one.name, one.path, ...sheet.sort());
    found.footprints.push(one);
  }

  for (const list of sexprs(source, "kicad_pcb", new Set(["filled_polygon", "fill_segments", "data"]))) {
    const [kind, ...rest] = list;
    if (kind === "version") {
      found.version = number(list[1]);
      if (found.version < oldest) throw new Unsupported("The board is from before KiCad 4. Open it in a newer KiCad and save it.");
    } else if (!found.version) throw new Unsupported("The board does not say which KiCad version it is from. Open it in KiCad and save it.");
    else if (/^(host|generator|generator_version|embedded_fonts)$/.test(kind)) continue;
    else if (kind === "general") fieldsOf(lists(list).filter(([name]) => name === "thickness"), undefined, found.fields);
    else if (kind === "paper" || kind === "page") fieldsOf([list], undefined, found.fields);
    else if (kind === "title_block") {
      for (const one of lists(list)) found.fields.set(one[0] === "comment" ? "comment " + one[1] : one[0], [String(one.at(-1))]);
    } else if (kind === "property") found.fields.set("“" + String(list[1]) + "”", [String(list[2] ?? "")]);
    else if (kind === "layers") {
      for (const [id, written, type, other] of lists(list)) {
        const n = Number(id), name = found.version > 2020e4 || n > 31 ? String(written) : n === 0 ? "F.Cu" : n === 31 ? "B.Cu" : `In${n}.Cu`;
        const user = name === written ? other : written;
        if (user !== other) renamed.set(String(written), name);
        if (type !== "user") found.fields.set("layer " + name, [String(type)]);
        if (user && user !== "hide") found.fields.set("name of layer " + name, [String(user)]);
      }
    } else if (kind === "setup") {
      fieldsOf(lists(list), new Set(["pcbplotparams"]), found.fields);
      for (const one of lists(list)) if (one[0] === "pcbplotparams") for (const option of lists(one)) leave("plot setting", written(option));
    } else if (kind === "net") nets.set(String(list[1]), String(list[2] ?? ""));
    else if (kind === "net_class") {
      const [name, description] = words(list), said = lists(list);
      const fields = fieldsOf([["description", description ?? ""], ...said.filter(([of]) => of !== "add_net").map(([of, ...rest]): Sexpr => [classWords[of] ?? of, ...rest])]);
      (found.classes ??= new Map()).set(name ?? "", { fields, nets: new Set(said.filter(([of]) => of === "add_net").map((one) => String(one[1]))) });
      leave("net class", { text: written(list) });
    }
    else if (kind === "footprint" || kind === "module") footprint(list);
    else if (kind === "segment") {
      const points = [point(child(list, "start")), point(child(list, "end"))];
      found.tracks.push(sharing(item(list, "track", "", points, [points], words(list))));
    } else if (kind === "arc") {
      const points = ["start", "mid", "end"].map((name) => point(child(list, name)));
      found.tracks.push(sharing(item(list, "arc", "", points, [arc(points[0], points[1], points[2])], words(list))));
    } else if (kind === "via") {
      const at = point(child(list, "at")), via = item(list, "via", "", [at], [circle(at, number(text(list, "size")) / 2, 12)], words(list));
      via.fields.delete("layers");
      found.tracks.push(sharing(via));
    } else if (kind === "zone") {
      const area = zone(list);
      if (area) found.zones.push(area);
    } else if (kind === "gr_text") {
      const one = label(list, String(list[1] ?? ""), words(list).slice(1)), size = Math.max(0.5, numbers(child(child(child(list, "effects") ?? [""], "font") ?? [""], "size"))[0] ?? 1) / 2;
      const [x, y] = one.points[0] ?? point(undefined);
      one.lines = [[[x - size, y], [x + size, y]], [[x, y - size], [x, y + size]]];
      found.texts.push(one);
    } else if (kind === "group") leave("group", String(list[1] ?? ""), String(words(child(list, "members") ?? [""]).length));
    else if (kind === "embedded_files") for (const file of lists(list)) leave("embedded file", text(file, "name"), text(file, "checksum"));
    else {
      const graph = kind.startsWith("gr_") ? graphic(list, kind.slice(3)) : undefined;
      if (graph) found.shapes.push(graph);
      else leave(known.get(kind) ?? (kind.startsWith("gr_") ? "other graphic" : "unknown item"), { text: written([kind, ...rest]) });
    }
  }
  if (!found.version) throw new Error("The KiCad board is empty.");
  return found;
}
const known = new Map([["dimension", "dimension"], ["image", "picture"], ["table", "table"], ["target", "alignment target"], ["generated", "tuning pattern"], ["gr_text_box", "text box"]]);
