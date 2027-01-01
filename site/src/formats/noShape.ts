import { noShapes } from "./step/stepShapes.ts";

const nothing = (type: string, lines: boolean) =>
  `This ${type} file ${lines ? "holds only lines or points. Export the solid or surface body." : "has no shape. Export the part again."}`;

// What makes a surface in the text of a file, or names another file, and what only makes a line or a point
const signs: Record<string, [surface: RegExp, line: RegExp]> = {
  obj: [/^[ \t]*(?:f|call)\s/im, /^[ \t]*(?:v|l|p|curv)\s/m],
  dae: [/<(?:\w+:)?(?:triangles|polylist|polygons|tristrips|trifans|brep)\b/, /<(?:\w+:)?(?:lines|linestrips|spline)\b/],
  brep: [/^(?:Fa|Sh|So|CS)\s*$/m, /^(?:Ve|Ed|Wi)\s*$/m],
};

// The types of an IGES file that are lines, points or places. The numbers from 100 to 199 are shapes, and 416 is another file.
const lines = [100, 102, 104, 106, 110, 112, 116, 126, 130, 132], place = 124;
function igesTypes(text: string) {
  const entities = text.split(/\r?\n/).filter((line) => line[72] === "D").filter((_, i) => i % 2 === 0);
  return entities.map((line) => parseInt(line.slice(0, 8))).filter((type) => type !== place && !(type < 100 || (type >= 200 && type !== 416)));
}

// Whether a STEP, IGES or BREP file can hold shapes beside its surfaces, such as lines. The kernel leaves them out and
// does not say so. In an IGES file nothing is made of such a line, and in a BREP file it can only be in a compound.
export function besides(type: string, bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes);
  if (/^ste?p$/.test(type)) return /(?:GEOMETRIC_(?:CURVE_)?SET|WIREFRAME_MODEL|TESSELLATED_\w+)\s*\(/i.test(text);
  if (type === "brep") return /^Co\s*$/m.test(text);
  return text.split(/\r?\n/).filter((line) => line[72] === "D")
    .some((line, i) => i % 2 === 0 && lines.includes(parseInt(line.slice(0, 8))) && !/[13]/.test(line[67]));
}

// Why a sound file shows no part. Nothing is said when a surface is there that could not be read.
export function noShape(type: string, bytes: Uint8Array, text = new TextDecoder("latin1").decode(bytes)) {
  if (/^ste?p$/.test(type)) return noShapes(bytes);
  if (/^ige?s$/.test(type)) {
    const types = igesTypes(text);
    return types.every((n) => lines.includes(n)) ? nothing("IGES", types.length > 0) : undefined;
  }
  const [surface, line] = signs[type];
  return surface.test(text) ? undefined : nothing(type.toUpperCase(), line.test(text));
}

// The same for the meshes of a glTF. The first four modes are points and lines.
export function noMesh(type: string, meshes: { primitives: { mode?: number }[] }[] = []) {
  const modes = meshes.flatMap(({ primitives }) => primitives.map(({ mode = 4 }) => mode));
  return modes.every((mode) => mode < 4) ? nothing(type, modes.length > 0) : undefined;
}
