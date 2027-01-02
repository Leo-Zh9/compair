import { formatOf, lacksUnit, sizeError } from "./registry.ts";
import { PRECISION_PROFILES } from "../approx/flatten.ts";
import { boundsOf, check, dropUnused } from "./compare.ts";
import { drawing } from "./drawing.ts";
import { sourceText } from "./dwg/dwg.ts";
import { bounds, marks, type Shape } from "./entities.ts";
import { model, type Input, type Reader } from "./model.ts";
import { trueType } from "./trueType.ts";
import { besides } from "./noShape.ts";
import { along, turn } from "./outline.ts";
import { ext, kind, type Unit } from "./settings.ts";

export type Contents = {
  dimensionsMm: number[]; // along X, Y and Z, or X and Y of a drawing
  parts?: number; // not where the format or the file does not tell parts apart
  assumedUnit?: Unit; // the file has no unit and was read in this one
};

// The triangles of a curved surface lie inside it, by up to `within` on each side. This is the number with the
// fewest decimals that the size can have.
function rounded(size: number, within: number) {
  for (const step of [1, 10, 100]) {
    const n = Math.ceil(size * step - 1e-4) / step;
    if (n <= size + 2 * within) return n;
  }
  return size;
}

// Where an arc goes furthest left, right, up and down. The points that draw it can lie beside that.
const furthest = ({ kind, points: [center], radius = 0, start = 0, span = 0 }: Shape) =>
  kind === "ARC" ? [0, 90, 180, 270].filter((angle) => turn(angle - start) < span).map((angle) => along({ center, radius, start: angle, sweep: 0 }, 0)) : [];

// What a single file holds. Nothing where the reader left something out, because the size would be that of a part of it.
export async function contents(given: Input, unit: Unit, reader: Reader): Promise<Contents | undefined> {
  const file = trueType(given);
  const error = sizeError({ name: file.name, size: file.bytes.length });
  if (error) throw new Error(error);
  const type = ext(file.name), format = formatOf(file.name), cad = format?.group === "cad", family = kind(file.name);
  if (family !== "model" && family !== "drawing") return; // its meshes are in other files, and a board or a layout is more than its size
  if (family === "drawing" && type !== "dxf" && type !== "dwg") return; // only these are read here
  if (family === "drawing") {
    const text = await sourceText(file, reader), { items, left, skipped } = drawing(text, unit);
    const shapes = [...items.values()];
    if (left.size || skipped.size || shapes.some(({ shape }) => shape.curve)) return; // a spline is only known by samples
    const [low, high] = bounds(shapes.flatMap(({ shape, stroke }) => [...marks(shape), ...furthest(shape), ...stroke!.points]));
    return { dimensionsMm: [high[0] - low[0], high[1] - low[1]], ...(!/\$INSUNITS\s+70\s+0*[1-9]/.test(text) && { assumedUnit: unit }) };
  }
  const read = await model(file, unit, reader, PRECISION_PROFILES.ultra);
  check(read, file.name);
  if (read.warning || read.empty || read.disabledItems || read.gltfScenes || read.helpers?.size || read.unmeasured?.size ||
    read.parts.some((p) => p.undrawn) || (cad && besides(type, file.bytes))) return;
  read.parts.forEach(dropUnused);
  const box = boundsOf(read.parts), within = cad ? PRECISION_PROFILES.ultra.linearDeflection : 0;
  return {
    dimensionsMm: box.max.sub(box.min).toArray().map((size) => rounded(size, within)),
    // An STL has no parts, and loose surfaces do not say which part they belong to. The bodies of one part have one number.
    ...(!format?.single && !read.loose && { parts: new Set(read.parts.map((p) => p.partOf ?? p)).size }),
    ...(lacksUnit(file.name) && { assumedUnit: unit }),
  };
}
