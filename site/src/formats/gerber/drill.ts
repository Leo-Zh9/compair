// Read the holes and slots of a board: Excellon drill files.
import { disc, type Piece, type Tool } from "../apertures.ts";
import { boardDrawing, lastDigit } from "./boardLayers.ts";
import type { Drawing, Entity, Point } from "../entities.ts";
import { sheetPlace, type Sheet } from "../sheet.ts";
import { arcSegment, at, moved, type Segment, type Stroke } from "../strokes.ts";
import { Unsupported } from "../unsupported.ts";

const invalid = () => new Error("Invalid drill file. It can be damaged or cut off. Export it again.");
const unsure = (what: string) => new Unsupported(`The drill file has ${what}, which is not supported.`);
type Hole = { pieces: Piece[]; plating?: Entity["plating"] } & ({ center: Point } | { stroke: Stroke });

export function drillReader(text: string, toolOf: (pieces: Piece[]) => Tool) {
  const { holes, step, toolStep } = read(text);
  return (sheet?: Sheet): Drawing => {
    const drawing = boardDrawing(toolOf, "drill file"), matrix = sheet && sheetPlace(sheet).matrix;
    for (const hole of holes)
      if ("center" in hole) drawing.pad("hole", matrix ? at(matrix, hole.center) : hole.center, hole);
      else drawing.track("slot", matrix ? moved(hole.stroke, matrix) : hole.stroke, hole);
    return drawing.done("Holes and slots in millimeters. They match by geometry, then by position. Tool numbers and speeds are not compared.", { step, toolStep });
  };
}

function read(text: string) {
  const lines = text.split(/\r\n|\n|\r/).map((line) => line.trim()), first = lines.findIndex((line) => /^M48\b/.test(line));
  if (first < 0) throw new Unsupported("The drill file has no header. Export it in the Excellon format.");
  const numbers = lines.flatMap((line) => (/^[^;]*[XY][-+]?\d/.test(line) && !/^T/.test(line) ? [...line.replace(/;.*/, "").matchAll(/[XY]([-+]?)([\d.]+)/g)].map(([, , digits]) => digits) : []));
  const even = new Set(numbers.map((digits) => digits.length)).size === 1 ? numbers[0].length : 0;
  let scale = 0, zeros = "", places: [number, number] | undefined;
  const tools = new Map<number, Pick<Hole, "pieces" | "plating">>(), holes: Hole[] = [], sizes: string[] = [];
  let tool: Pick<Hole, "pieces" | "plating"> | undefined, here: Point = [0, 0], routing = false, down = false, mode = 0, ended = false;
  let plating: Hole["plating"], whole: Hole["plating"]; // of the next tools, and of the file

  const length = (written: string) => {
    if (!scale) throw new Unsupported("The drill file does not say whether it is in millimeters or inches. Export it again with a unit.");
    const [, sign, digits] = /^([-+]?)(\d+\.?\d*|\.\d+)$/.exec(written) ?? [];
    if (!digits) throw invalid();
    const [whole, part] = places ?? (scale === 1 ? [3, 3] : [2, 4]), all = whole + part;
    const value = () => {
      if (digits.includes(".")) return Number(digits);
      if (zeros === "LZ") return Number(digits.padEnd(all, "0")) / 10 ** (Math.max(all, digits.length) - whole);
      if (zeros === "TZ" || even === all) return Number(digits) / 10 ** part;
      throw new Unsupported("The drill file does not say where the decimal point of its numbers is. Export it again with decimal points.");
    };
    return (sign === "-" ? -1 : 1) * value() * scale;
  };
  const unit = (line: string) => {
    const [, name, , kind, pattern] = /^(INCH|METRIC|M71|M72)(,(LZ|TZ))?(?:,(0+\.0+))?$/.exec(line) ?? [];
    if (!name) return false;
    scale = name === "INCH" || name === "M72" ? 25.4 : 1;
    zeros = kind ?? zeros;
    if (pattern) places = pattern.split(".").map((part) => part.length) as [number, number];
    return true;
  };
  const point = (written: string): Point => {
    const [, x, y] = /^(?:X([-+\d.]+))?(?:Y([-+\d.]+))?$/.exec(written) ?? [];
    if (x === undefined && y === undefined) throw invalid();
    return [x === undefined ? here[0] : length(x), y === undefined ? here[1] : length(y)];
  };
  const drilled = () => {
    if (!tool) throw invalid();
    return tool;
  };
  const choose = (line: string) => {
    const [, code, rest] = /^T(\d+)(.*)$/.exec(line) ?? [];
    if (!code) throw invalid();
    const size = /C([\d.]+)/.exec(rest)?.[1];
    if (size && !(Number(size) >= 0)) throw invalid();
    if (size) sizes.push(size);
    if (size) tools.set(+code, { pieces: [disc(Number(size) * scale)], plating: tools.has(+code) ? tools.get(+code)!.plating : plating });
    if (size && !scale) throw invalid();
    return +code;
  };
  const cut = (written: string) => {
    const [, place, radius, i, j] = /^((?:X[-+\d.]+)?(?:Y[-+\d.]+)?)(?:A([\d.]+)|I([-+\d.]+)J([-+\d.]+))?$/.exec(written) ?? [];
    if (!place) throw invalid();
    const from = here, to = point(place);
    here = to;
    if (!down) return;
    let segment: Segment = { to };
    if (mode > 1) {
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]], chord = Math.hypot(dx, dy), side = mode === 2 ? -1 : 1, r = radius ? length(radius) : 0;
      if (!radius && i === undefined) throw invalid();
      if (radius && (chord < 1e-9 || chord > 2 * r + 0.01)) throw invalid();
      const off = Math.sqrt(Math.max(0, r * r - (chord * chord) / 4)) / (chord || 1); // the shorter of both arcs
      const center: Point = radius ? [from[0] + dx / 2 - side * off * dy, from[1] + dy / 2 + side * off * dx] : [from[0] + length(i), from[1] + length(j)];
      const [start, end] = [from, to].map(([x, y]) => (Math.atan2(y - center[1], x - center[0]) * 180) / Math.PI), reach = Math.hypot(from[0] - center[0], from[1] - center[1]);
      const turn = (((end - start) * side) % 360 + 360) % 360 || 360;
      segment = arcSegment(center, [reach, 0], [0, reach], start, side * turn, to);
    }
    holes.push({ stroke: { from, segments: [segment], closed: false }, ...drilled() });
  };

  let header = true;
  for (const written of lines.slice(first + 1)) {
    const [, layout] = /^;\s*FILE_FORMAT\s*=\s*(\d:\d)/.exec(written) ?? /^;\s*FORMAT\s*=\s*\{(\d:\d)/.exec(written) ?? [];
    if (layout) places = layout.split(":").map(Number) as [number, number];
    // KiCad says it for the whole file or before each tool, EasyEDA before its tools.
    const [said, whose, no] = /^;\s*(#@!\s*TF\.FileFunction,|#@!\s*TA\.AperFunction,|TYPE\s*=)\s*(NON_?)?PLATED\b/i.exec(written) ?? [], is = no ? "not plated" : "plated";
    if (said && whose.includes("TF.")) whole = is;
    else if (said) plating = is;
    else if (/^;\s*#@!\s*T(A\.AperFunction|D)\b/.test(written)) plating = undefined;
    const line = written.replace(/;.*/, "").replace(/\s/g, "");
    if (!line || unit(line)) continue;
    if (header) {
      if (line === "%" || line === "M95") header = false;
      else if (/^T\d+.*C/.test(line)) choose(line);
      else if (!/^(FMAT,[12]|VER,\d|(ICI|ATC|DETECT|BLKD)(,?(OFF|ON))?|G90|OM48|TCST,.*|T\d+[FSBHZ\d.]*|R,[THCM])$/.test(line) || line === "ICI" || line === "ICI,ON") throw unsure("a command in its header");
      continue;
    }
    if (/^T\d/.test(line)) {
      const code = choose(line);
      tool = tools.get(code);
      if (code && !tool) throw invalid();
    } else if (/^M(30|00)$/.test(line)) {
      ended = true;
      break;
    } else if (/^(G90|G40|M0?[689]|M01|M47.*|M97.*|M98.*|%)$/.test(line)) continue;
    else if (line === "G05" || line === "G81") routing = down = false;
    else if (line === "M15") down = routing = true;
    else if (/^M1[67]$/.test(line)) down = false;
    else if (/^G0?[0-3](?!\d)/.test(line)) {
      const [, code, rest] = /^G0?([0-3])(.*)$/.exec(line)!;
      [routing, mode] = [true, Number(code)];
      if (!mode) down = false;
      if (rest) cut(rest);
    } else if (line.includes("G85")) {
      const [from, to] = line.split("G85");
      here = from ? point(from) : here;
      const start = here;
      here = point(to);
      holes.push({ stroke: { from: start, segments: [{ to: here }], closed: false }, ...drilled() });
    } else if (/^R\d+/.test(line)) {
      const [, n, step] = /^R(\d+)(?:M0?2)?((?:X[-+\d.]+)?(?:Y[-+\d.]+)?)$/.exec(line) ?? [];
      if (!step || line.includes("M")) throw unsure("a pattern that repeats");
      const from = here;
      here = [0, 0];
      const by = point(step);
      if (+n > 15_000) throw invalid();
      for (let i = 1; i <= +n; i++) holes.push({ center: (here = [from[0] + i * by[0], from[1] + i * by[1]]), ...drilled() });
    } else if (/^[XY]/.test(line)) {
      if (routing) cut(line);
      else holes.push({ center: (here = point(line)), ...drilled() });
    } else throw unsure("a command");
  }
  if (!ended) throw invalid();
  const most = (list: string[]) => Math.max(0, ...list.map((written) => written.split(".")[1]?.length ?? 0));
  const pointed = numbers.some((written) => written.includes("."));
  return { holes: holes.map((hole) => ({ ...hole, plating: hole.plating ?? whole })), step: pointed ? lastDigit(scale, most(numbers)) : scale / 10 ** (places?.[1] ?? (scale === 1 ? 3 : 4)), toolStep: lastDigit(scale, most(sizes)) };
}
