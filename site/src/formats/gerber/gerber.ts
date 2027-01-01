// Read one layer of a board: Gerber RS-274X with the additions of X2 and X3.
import { box, disc, macro, oval, placed, regular, type Piece, type Tool } from "../apertures.ts";
import { boardDrawing, lastDigit } from "./boardLayers.ts";
import type { Drawing, Point } from "../entities.ts";
import { maxShapes } from "../limits.ts";
import { sheetPlace, type Sheet } from "../sheet.ts";
import { arcSegment, at, identity, moved, times, type Matrix, type Segment, type Stroke } from "../strokes.ts";
import { Unsupported } from "../unsupported.ts";

type Mark = { erased: boolean; pieces?: Piece[]; pin?: string } & ({ center: Point } | { stroke: Stroke }); // an area has no pieces
type Aperture = { pieces: Piece[] } | { block: Mark[] };

const invalid = () => new Error("Invalid Gerber file. It can be damaged or cut off. Export it again.");
const unsure = (what: string) => new Unsupported(`The Gerber file has ${what}, which is not supported.`);
const degrees = 180 / Math.PI;

const move = (mark: Mark, matrix: Matrix, flip = false): Mark => ({
  ...mark, erased: mark.erased !== flip, pieces: mark.pieces && placed(mark.pieces, matrix),
  ...("center" in mark ? { center: at(matrix, mark.center) } : { stroke: moved(mark.stroke, matrix) }),
});

// A single quadrant arc gives the distances to its center without their signs.
function arc(from: Point, to: Point, [i, j]: Point, clockwise: boolean, quadrant: boolean): Segment | undefined {
  const sweepOf = ([x, y]: Point) => {
    const turn = (Math.atan2(to[1] - y, to[0] - x) - Math.atan2(from[1] - y, from[0] - x)) * degrees * (clockwise ? -1 : 1);
    return turn <= 1e-9 ? turn + 360 : turn;
  };
  let center: Point = [from[0] + i, from[1] + j];
  if (quadrant) {
    if (from[0] === to[0] && from[1] === to[1]) return { to };
    const off = ([x, y]: Point) => Math.abs(Math.hypot(from[0] - x, from[1] - y) - Math.hypot(to[0] - x, to[1] - y));
    const centers = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([p, q]): Point => [from[0] + p * Math.abs(i), from[1] + q * Math.abs(j)])
      .filter((c) => sweepOf(c) <= 90.5).sort((a, b) => off(a) - off(b));
    if (!centers.length) return undefined;
    center = centers[0];
  }
  const radius = Math.hypot(from[0] - center[0], from[1] - center[1]);
  if (!radius) return { to };
  const sweep = from[0] === to[0] && from[1] === to[1] ? 360 : sweepOf(center);
  return arcSegment(center, [radius, 0], [0, radius], Math.atan2(from[1] - center[1], from[0] - center[0]) * degrees, clockwise ? -sweep : sweep, to);
}

export function gerberReader(text: string, toolOf: (pieces: Piece[]) => Tool) {
  if (!/%\s*FS/.test(text)) throw new Unsupported("The file is not in the Gerber format RS-274X. Export it in that format.");
  const marks = read(text);
  return (sheet?: Sheet): Drawing => {
    const drawing = boardDrawing(toolOf, "layer"), matrix = sheet && sheetPlace(sheet).matrix;
    for (const one of marks.list) {
      const mark = matrix ? move(one, matrix) : one, { erased, pieces } = mark;
      if ("center" in mark) drawing.pad("pad", mark.center, { pieces: pieces!, erased }, mark.pin);
      else if (pieces) drawing.track("track", mark.stroke, { pieces, erased });
      else drawing.area(mark.stroke, erased);
    }
    return drawing.done("Gerber shapes in millimeters. They match by geometry, then by pin, then by position. An area is shown by its outline. Names of nets and parts are not compared.", marks.board);
  };
}

function read(text: string) {
  const apertures = new Map<number, Aperture>(), macros = new Map<string, string[]>();
  let scale = 0, format: { whole: number; part: number; trailing: boolean } | undefined, about: string | undefined, pin: string | undefined;
  let [here, tool, mode, last, quadrant]: [Point, Aperture | undefined, number, number, boolean | undefined] = [[0, 0], undefined, 1, 0, undefined];
  let [erased, mirror, angle, size] = [false, "N", 0, 1], contour: Stroke | undefined, region = false, ended = false, total = 0, decimals = 0;
  const open: { list: Mark[]; block?: number; repeat?: [number, number, number, number] }[] = [{ list: [] }]; // the file, and the blocks and repeats in it
  const draw = (mark: Mark) => {
    if (++total > 2 * maxShapes) throw new Error("Choose a layer with at most 15,000 shapes.");
    open.at(-1)!.list.push(mark);
  };
  const number = (value: string | undefined) => {
    if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(value ?? "")) throw invalid();
    return Number(value);
  };
  const length = (written: string) => {
    if (!format || !scale) throw invalid();
    const [, sign, digits] = /^([-+]?)(\d+)$/.exec(written) ?? [], all = format.whole + format.part;
    if (!digits) throw invalid();
    return (sign === "-" ? -1 : 1) * Number(format.trailing ? digits.padEnd(all, "0") : digits) / 10 ** format.part * scale;
  };
  const turned = (): Matrix => {
    const [cos, sin] = [Math.cos(angle / degrees), Math.sin(angle / degrees)].map((v) => (Math.abs(v) < 1e-12 ? 0 : v));
    return times([cos, sin, -sin, cos, 0, 0], [/X/.test(mirror) ? -size : size, 0, 0, /Y/.test(mirror) ? -size : size, 0, 0]);
  };
  const endContour = () => {
    if (contour?.segments.length) draw({ erased, stroke: contour });
    contour = undefined;
  };
  const endRepeat = () => {
    const { list, repeat } = open.at(-1)!;
    if (!repeat) return;
    open.pop();
    const [nx, ny, dx, dy] = repeat;
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (const mark of list) draw(i || j ? move(mark, [1, 0, 0, 1, i * dx, j * dy]) : mark);
  };

  function define(code: number, shape: string, values: string[]) {
    decimals = Math.max(decimals, ...values.map((value) => value.split(".")[1]?.length ?? 0));
    const v = values.map(number), long = (i: number) => {
      if (!(v[i] >= 0)) throw invalid();
      return v[i] * scale;
    };
    const hole = (i: number): Piece[] =>
      (v[i] ? [{ ...(v.length > i + 1 ? box(long(i), long(i + 1)) : disc(long(i))), clear: true }] : []);
    if (!scale) throw invalid();
    const pieces = shape === "C" ? [disc(long(0)), ...hole(1)]
      : shape === "R" ? [box(long(0), long(1)), ...hole(2)]
      : shape === "O" ? [oval(long(0), long(1)), ...hole(2)]
      : shape === "P" ? [regular(v[1], long(0), v[2] ?? 0), ...hole(3)]
      : macros.has(shape) ? macro(macros.get(shape)!, v, scale) : undefined;
    if (!pieces || (shape === "P" && !(Number.isInteger(v[1]) && v[1] >= 3 && v[1] <= 12))) throw invalid();
    apertures.set(code, { pieces });
  }

  function extended(content: string) {
    const commands = content.split("*").map((one) => one.replace(/[\r\n]/g, "").trim());
    if (/^AM/.test(commands[0])) return void macros.set(commands[0].slice(2), commands.slice(1).map((line) => (/^0/.test(line) ? line : line.replace(/\s/g, ""))));
    for (const command of commands) {
      const name = command.slice(0, 2), rest = command.slice(2);
      if (!command) continue;
      if (/^[GMD]\d/.test(command)) word(command); // some programs write these in here
      else if (name === "FS") {
        const [, zeros, x, y] = /^([LTD]?)A(?:N\d)?(?:G\d)?X(\d\d)Y(\d\d)(?:D\d\d)?(?:M\d\d)?$/.exec(rest) ?? [];
        if (!x) throw unsure("coordinates that count from the point before");
        if (x !== y) throw unsure("another number format for each direction");
        format = { whole: +x[0], part: +x[1], trailing: zeros === "T" };
      } else if (name === "MO") scale = { IN: 25.4, MM: 1 }[rest] ?? 0;
      else if (name === "AD") {
        const [, code, shape, values] = /^D(\d+)([A-Za-z_.$][^,]*)(?:,(.*))?$/.exec(rest) ?? [];
        if (!code) throw invalid();
        define(+code, shape, values ? values.split("X").map((v) => v.trim()) : []);
      } else if (name === "LP") erased = rest === "C";
      else if (name === "LM") mirror = rest;
      else if (name === "LR") angle = number(rest);
      else if (name === "LS") size = number(rest);
      else if (name === "SR") {
        endRepeat();
        const [, nx, ny, dx, dy] = /^X(\d+)Y(\d+)I([\d.]+)J([\d.]+)$/.exec(rest) ?? [];
        if (nx && (+nx > 1 || +ny > 1)) open.push({ list: [], repeat: [+nx, +ny, +dx * scale, +dy * scale] });
        else if (rest && !nx) throw invalid();
      } else if (name === "AB") {
        if (rest) open.push({ list: [], block: number(rest.replace(/^D/, "")) });
        else {
          const { list, block } = open.pop()!;
          if (block === undefined) throw invalid();
          apertures.set(block, { block: list });
        }
      } else attribute(command);
    }
  }
  function attribute(command: string) {
    const [name, ...values] = command.split(",");
    if (name === "TF.FileFunction") about = values.join(",");
    else if (name === "TO.P") pin = values.slice(0, 2).filter(Boolean).join(".").slice(0, 100);
    else if (name === "TD" || name === "TD.P") pin = undefined;
    else if (/^(T[FAOD]|IN|LN)/.test(name) || /^(IPPOS|ASAXBY|IR0|MIA0B0|(OF|SF)A[\d.]+B[\d.]+|IO|MI|OFA?|ICAS)$/.test(name)) {
      const [, a, b] = /^(?:OF|SF)A([\d.]+)B([\d.]+)$/.exec(name) ?? [], usual = name.startsWith("SF") ? 1 : 0;
      if (a && (+a !== usual || +b !== usual)) throw unsure("a layer that is moved or scaled as a whole");
    } else throw unsure("a command");
  }

  function word(command: string) {
    const parts = [...command.matchAll(/([GDMXYIJN])([-+]?\d+)/g)];
    if (parts.map(([all]) => all).join("") !== command) throw invalid();
    let code: number | undefined, [x, y]: (string | undefined)[] = [], aside: Point = [0, 0];
    for (const [, letter, digits] of parts) {
      const n = Number(digits);
      if (letter === "X") x = digits;
      else if (letter === "Y") y = digits;
      else if (letter === "I") aside = [length(digits), aside[1]];
      else if (letter === "J") aside = [aside[0], length(digits)];
      else if (letter === "D") {
        if (n < 10) code = n;
        else if (!(tool = apertures.get(n))) throw invalid();
      } else if (letter === "M") ended ||= n === 0 || n === 2;
      else if (letter === "N") continue; // the number of a line
      else if (n >= 1 && n <= 3) mode = n;
      else if (n === 36) region = true;
      else if (n === 37) {
        endContour();
        region = false;
      } else if (n === 74 || n === 75) quadrant = n === 74;
      else if (n === 70 || n === 71) scale ||= n === 70 ? 25.4 : 1;
      else if (n === 91) throw unsure("coordinates that count from the point before");
      else if (![54, 55, 90].includes(n)) throw unsure("a command");
    }
    if (code === undefined && x === undefined && y === undefined) return;
    last = code ?? last;
    const to: Point = [x === undefined ? here[0] : length(x), y === undefined ? here[1] : length(y)], from = here;
    here = to;
    if (last === 2) return endContour();
    if (last === 3 && !region) {
      if (!tool) throw invalid();
      const matrix = times([1, 0, 0, 1, ...to], turned());
      if ("block" in tool) for (const mark of tool.block) draw(move(mark, matrix, erased));
      else draw({ erased, center: to, pieces: placed(tool.pieces, matrix), pin });
      return;
    }
    if (last !== 1) throw invalid();
    if (mode > 1 && quadrant === undefined) throw unsure("an arc without its kind");
    const segment = mode === 1 ? { to } : arc(from, to, aside, mode === 2, quadrant!);
    if (!segment) throw invalid();
    if (region) return void (contour ??= { from, segments: [], closed: true }).segments.push(segment);
    if (!tool || "block" in tool) throw invalid();
    draw({ erased, stroke: { from, segments: [segment], closed: false }, pieces: placed(tool.pieces, turned()) });
  }

  for (let i = 0; i < text.length && !ended; ) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    const wide = text[i] === "%", start = wide ? i + 1 : i, end = text.indexOf(wide ? "%" : "*", start);
    if (end < 0) break;
    const command = text.slice(start, end);
    i = end + 1;
    if (wide) extended(command);
    else if (/^(G0?4|#)/.test(command)) {
      const [, hidden] = /^G0?4 #@! (T[FAOD].*)$/s.exec(command) ?? []; // X2 attributes for programs that do not know them
      if (hidden) attribute(hidden.trim());
    } else if (command.trim()) word(command.replace(/\s/g, ""));
  }
  if (!ended) throw invalid();
  endRepeat();
  if (open.length > 1) throw invalid();
  return { list: open[0].list, board: { about, step: scale / 10 ** format!.part, toolStep: lastDigit(scale, decimals) } };
}
