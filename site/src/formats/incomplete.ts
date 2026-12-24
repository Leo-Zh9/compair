// Both return where the last line begins, when all that the file announces is there.

// An IGES file ends with the number of lines in each section.
function endOfIges(text: string) {
  const end = /^S *(\d+)G *(\d+)D *(\d+)P *(\d+)/m.exec(text), found = new Map<string, number>();
  for (const [, section] of text.matchAll(/([SGDP])[ \d]{7}[ \t\r]*$/gm)) found.set(section, (found.get(section) ?? 0) + 1);
  return ["S", "G", "D", "P"].every((section, i) => (found.get(section) ?? 0) >= +(end?.[i + 1] ?? Infinity)) ? end!.index : -1;
}

// A BREP file ends with its shapes, after their number. The last line names the shape that holds the others.
function endOfBrep(text: string) {
  const [, announced, shapes = ""] = /^TShapes (\d+)\s*$([^]*)/m.exec(text) ?? [];
  const count = shapes.match(/^(?:Ve|Ed|Wi|Fa|Sh|So|CS|Co)\s*$/gm)?.length;
  return count === +announced && /\*\s+[-+ie]\d+ \d+[^*]*$/.test(shapes) ? text.lastIndexOf("*") : -1;
}

const begins: Record<string, RegExp> = {
  brep: /^\s*(?:DBRep_DrawableShape\s+)?CASCADE Topology V/, iges: /^.*S[ \d]{7}[ \t]*\r?\n/, igs: /^.*S[ \d]{7}[ \t]*\r?\n/,
  obj: /^[ \t]*(?:#|(?:v|vt|vn|vp|f|l|p|o|g|s|usemtl|mtllib)\s)/m,
  step: /^\s*ISO-10303-21\s*;/i, stp: /^\s*ISO-10303-21\s*;/i,
};
// Whether it begins like a file of its type, and is no web page or noise with that name.
export const begun = (type: string, text: string) => begins[type].test(text);

// Whether a whole IGES file holds no curve, surface or solid, and names no other file that does.
export function emptyIges(bytes: Uint8Array) {
  const lines = new TextDecoder("latin1").decode(bytes).split(/\r?\n/).filter((line) => line[72] === "D");
  const types = lines.filter((_, i) => i % 2 === 0).map((line) => parseInt(line.slice(0, 8)));
  return types.every((type) => type !== 416 && (type < 100 || type >= 200 || type === 124)); // 124 is a place
}

// The CAD kernel takes what is left of an IGES file for the whole, and on some BREP files it never ends. A file that
// does not begin like one of them is left to the kernel, which refuses it.
export function incomplete(type: string, bytes: Uint8Array) {
  const brep = type === "brep", text = new TextDecoder("latin1").decode(bytes);
  if (!begins[type].test(text)) return false;
  const end = brep ? endOfBrep(text) : endOfIges(text);
  return end < 0 || text.slice(0, end).includes("\0");
}
