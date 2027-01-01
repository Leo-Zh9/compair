// Collect the shapes of a cut file in the drawing that a DXF is read into.
import { maxPoints, strokePart } from "./drawing.ts";
import { describe, type Drawing, type Entity, type Point } from "./entities.ts";
import { maxShapes } from "./limits.ts";
import type { Long, Piece } from "./remarks.ts";
import { shapeOf, tidy, type Stroke } from "./strokes.ts";
import { Unsupported } from "./unsupported.ts";

export const tooMany = "Choose a drawing with at most 15,000 shapes.";
const longest = 500; // characters of a name

export function entityOf(name: string, handle: string, layer: string, stroke: Stroke): Entity {
  const { shape, path, course } = shapeOf(stroke), radius = 0.15;
  return {
    name, level: "entity", fields: describe(layer, shape), parts: [strokePart(path, radius, name)],
    stroke: { points: path, radius }, handle, layer, shape, course, drawn: stroke,
  };
}

export function strokeDrawing(placeless: boolean) {
  const items: Drawing["items"] = new Map(),
    left: Drawing["left"] = new Map(),
    skipped: Drawing["skipped"] = new Map();
  let points = 0;
  const skip = (noun: string, n = 1) => void skipped.set(noun, (skipped.get(noun) ?? 0) + n);
  // A piece that is not among the shapes, with the points that say where it is. A thousandth of a millimeter is no move.
  const leave = (noun: string, layer: string, text: string, places: Point[]) => {
    const where = placeless ? "" : places.flat().map((v) => Math.floor(v * 1e3 + 0.37)).join();
    const piece: Piece = [{ text } satisfies Long, layer, where];
    if (!left.get(noun)?.push(piece)) left.set(noun, [piece]);
  };
  return {
    skip,
    leave,
    add(kind: string, id: string, layer: string, strokes: Stroke[]) {
      if (id.length > longest || layer.length > longest) throw new Error("A name in the drawing is too long to read.");
      if (!strokes.length) leave("empty shape", layer, kind, []);
      strokes.forEach((one, i) => {
        const stroke = tidy(one);
        if (!stroke) return leave("empty shape", layer, kind, [one.from]);
        if (items.size >= maxShapes) throw new Error(tooMany);
        let handle = id + (strokes.length > 1 ? "." + (i + 1) : "");
        if (items.has(handle)) handle = "#" + (items.size + 1) + " " + handle; // two shapes with one ID
        const item = entityOf(kind + " " + handle, handle, layer, stroke);
        points += item.stroke!.points.length;
        if (points > maxPoints) throw new Error("Drawing is too complex. It has too many line segments or points to compare. Simplify it and export again.");
        items.set(handle, item);
      });
    },
    done(note: string): Drawing {
      if (!items.size) {
        const nouns = [...left.keys(), ...skipped.keys()].map((noun) => noun + "s").join(", ");
        throw new Unsupported("The drawing has " + (nouns ? "only " + nouns + "." : "no shapes."));
      }
      return { items, left, skipped, order: [...items.values()], definitions: new Map(), digits: new Map(), scale: 1, notes: [note] };
    },
  };
}
