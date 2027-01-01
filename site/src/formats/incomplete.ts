// Both return where the last line begins, when all that the file announces is there.

// An IGES file ends with the number of lines in each section.
function endOfIges(text: string) {
  const end = /^S *(\d+)G *(\d+)D *(\d+)P *(\d+)/m.exec(text), found = new Map<string, number>();
  for (const [, section] of text.matchAll(/([SGDP])[ \d]{7}[ \t\r]*$/gm)) found.set(section, (found.get(section) ?? 0) + 1);
  return ["S", "G", "D", "P"].every((section, i) => (found.get(section) ?? 0) >= +(end?.[i + 1] ?? Infinity)) ? end!.index : -1;
}

// The lines for the entities (D) and for their numbers (P) are counted, because they name each other by that. In a D
// line whole numbers stand in fields of eight letters, and both lines of an entity begin with its type.
function wrongLines(text: string) {
  const count: Record<string, number> = { D: 0, P: 0 };
  let type = "";
  for (const [, line, entity, section, n] of text.matchAll(/^(.{64})(.{8})([DP])([ \d]{7})[ \t\r]*$/gm)) {
    if (+n !== ++count[section]) return true;
    if (section === "P") {
      if (!/^ *\d+ *$/.test(entity)) return true;
      continue;
    }
    const fields = line.match(/.{8}/g)!.map((field) => field.trim()), first = count.D % 2;
    if (!fields.slice(0, first ? 8 : 5).every((field) => /^[-+]?\d*$/.test(field)) || (!first && fields[0] !== type)) return true;
    type = fields[0];
  }
  return false;
}

// A word in the lists of a BREP file that is no number, name of a list or start of a line for an edge of a stored mesh
// (p 0.1 1). The kernel can run on without end from there.
const largest = String.raw`1\.7976931348623(?:2|15[0-7]?)[eE]\+?308`; // stands for a curve without an end
// A longer number without a point has lost it. The kernel would count the turns of a circle up to it.
const number = String.raw`-?(?:(?:\d+\.\d*|\d{1,13})(?:[eE](?:-\d{1,3}|\+?[0-2]?\d{1,2}))?|${largest})(?!\S)`;
const stray = new RegExp(String.raw`(?<!\S)(?!(?:${number}|Locations|Curve2ds|Curves|Polygon3D|PolygonOnTriangulations|Surfaces|Triangulations|(?<=^[ \t]*)p(?=[ \t]+\S+[ \t]+[01](?!\S)))(?!\S))\S`, "m");

// The shapes stand after the lists, each with all its numbers up to a star. The kernel can also run on without end
// where one is missing, too many or too large. n is any number, i a whole one, and c how smoothly two faces meet.
const part = (source: string) => new RegExp(source.replace(/ n/g, "\\s+" + number).replace(/ i/g, "\\s+\\d{1,9}(?!\\S)").replace(/ c/g, "\\s*(?:C[0-3N]|G[12])(?!\\S)").replace(/ /g, "\\s+"), "y");
const edge = (corners: string) => part(`(?: 1 i i n n| 2 i i i n n${corners}| 3 i \\d{1,9} c i i n n${corners}| 4 c i i i i| 5 i i| 6 i i i| 7 i i i i){1,99}`);
const edges = edge(""), edges2 = edge(" n n n n"); // version 2 adds where an edge begins and ends on its face
const kinds: [RegExp, (two: boolean) => RegExp, RegExp][] = [ // the first numbers, those for each use of it, and the end
  [part(" Ve n n n n"), () => places, part(" n 0(?!\\S)")], [part(" Ed n i i i"), (two) => (two ? edges2 : edges), part(" 0(?!\\S)")],
  [part(" Fa i n i i(?: 2 i)?"), () => never, part("")], [part(" (?:Wi|Sh|So|CS|Co)(?!\\S)"), () => never, part("")],
];
// A place is twelve numbers, or a chain of places that were there before, each with its power, up to a 0.
const matrix = part(" 1 n n n n n n n n n n n n"), chain = part(" 2(?!\\S)"), link = part("(?: [1-9]\\d{0,8} -?\\d{1,9}(?!\\S)){1,99}"), last = part(" 0(?!\\S)");
const places = part("(?: n 1 i i| n 2 i i i| n 3 n i i){1,99}"), never = /(?!)/y;
const curves = part(" Curve2ds \\d+(?!\\S)"), flags = part(" [01]{7}(?!\\S)"), parts = part("(?: [-+ie]\\d{1,9} i){1,99}"), star = part(" \\*(?!\\S)"), whole = part(" [-+ie]\\d{1,9} i");

// A BREP file ends with its shapes, after their number. The last line names the shape that holds the others. The edges
// of a stored mesh are announced too.
function endOfBrep(text: string) {
  const start = /^TShapes (\d+)(?=\s)/m.exec(text), placed = /^Locations (\d+)(?=\s)/m.exec(text), two = /^CASCADE Topology V2/m.test(text);
  const stored = /^PolygonOnTriangulations (\d+)/m.exec(text)?.[1] ?? 0;
  if (!start || !placed || text.match(/^[ \t]*p\s/gm)?.length !== (+stored || undefined) || stray.test(text.slice(placed.index, start.index))) return -1;
  let at = placed.index + placed[0].length;
  const take = (wanted: RegExp) => {
    wanted.lastIndex = at;
    const found = wanted.test(text);
    if (found) at = wanted.lastIndex;
    return found;
  };
  for (let n = +placed[1]; n > 0; n--) {
    if (take(matrix)) continue;
    if (!take(chain)) return -1;
    while (take(link));
    if (!take(last)) return -1;
  }
  if (!take(curves)) return -1;
  at = start.index + start[0].length;
  for (let n = +start[1]; n > 0; n--) {
    const kind = kinds.find(([first]) => take(first));
    if (!kind) return -1;
    while (take(kind[1](two)));
    if (!take(kind[2]) || !take(flags)) return -1;
    while (take(parts));
    if (!take(star)) return -1;
  }
  const end = at;
  return +start[1] && take(whole) ? end : -1;
}

const begins: Record<string, RegExp> = {
  brep: /^\s*(?:DBRep_DrawableShape\s+)?CASCADE Topology V/, iges: /^.*S[ \d]{7}[ \t]*\r?\n/, igs: /^.*S[ \d]{7}[ \t]*\r?\n/,
  obj: /^[ \t]*(?:#|(?:v|vt|vn|vp|f|l|p|o|g|s|usemtl|mtllib)\s)/m,
  step: /^\s*ISO-10303-21\s*;/i, stp: /^\s*ISO-10303-21\s*;/i,
};
// Whether it begins like a file of its type, and is no web page or noise with that name.
export const begun = (type: string, text: string) => begins[type].test(text);

// A sound file in another form that its standard allows, which the kernel does not know.
export function otherForm(type: string, text: string) {
  if (type === "brep") return /^\s*Open CASCADE Topology V/.test(text) && "Export the BREP file as text. The binary form cannot be read.";
  if (/^ste?p$/.test(type)) return /^\s*<\?xml\b[^]*10303/.test(text) && "Export the STEP file in the usual form. The XML form cannot be read.";
  return /^.{72}[BC][ \d]{7}/.test(text) && "Export the IGES file as text without compression. This form cannot be read.";
}

// The CAD kernel takes what is left of an IGES file for the whole, and on some BREP files it never ends. A file that
// does not begin like one of them is left to the kernel, which refuses it.
export function incomplete(type: string, bytes: Uint8Array) {
  const brep = type === "brep", text = new TextDecoder("latin1").decode(bytes);
  if (!begins[type].test(text) && !(brep && /^CASCADE Topology V/m.test(text))) return false; // the kernel reads a BREP from that line on
  const end = brep ? endOfBrep(text) : endOfIges(text);
  return end < 0 || text.slice(0, end).includes("\0") || (!brep && wrongLines(text));
}
