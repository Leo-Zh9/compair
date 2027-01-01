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

// A word in a BREP file that is no number, name of a list, kind of shape, continuity (3CN) or start of a line for an
// edge of a stored mesh (p 0.1 1), and a corner without its tolerance and three coordinates. The kernel can run on
// without end from there.
const stray = /(?<!\S)(?!(?:[-+ie]?\d+|-?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|\*(?=[ \t\r]*\n)|Locations|Curve2ds|Curves|Polygon3D|PolygonOnTriangulations|Surfaces|Triangulations|TShapes|Ve|Ed|Wi|Fa|Sh|So|CS|Co|(?:\d+|(?<=^4[ \t]+))(?:C[0-3N]|G[12])|(?<=^[ \t]*)p(?=[ \t]+\S+[ \t]+[01](?!\S)))(?!\S))\S/m;
const corner = /^Ve\s*\n(?![ \t]*\S+[ \t\r]*\n[ \t]*\S+[ \t]+\S+[ \t]+\S+[ \t\r]*$)/m;

// A BREP file ends with its shapes, after their number. The last line names the shape that holds the others. The edges
// of a stored mesh are announced too.
function endOfBrep(text: string) {
  const [, announced, shapes = ""] = /^TShapes (\d+)\s*$([^]*)/m.exec(text) ?? [];
  const count = shapes.match(/^(?:Ve|Ed|Wi|Fa|Sh|So|CS|Co)\s*$/gm)?.length;
  const edges = /^PolygonOnTriangulations (\d+)/m.exec(text)?.[1] ?? 0, stored = text.match(/^[ \t]*p\s/gm)?.length ?? 0;
  return count === +announced && stored === +edges && !corner.test(shapes) && !stray.test(text.slice(text.search(/^Locations\s/m), text.lastIndexOf("*"))) && /\*\s+[-+ie]\d+ \d+[^*]*$/.test(shapes) ? text.lastIndexOf("*") : -1;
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
