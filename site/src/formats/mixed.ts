// Compare drawings of two file types, which sort and join the same lines in their own way.
import { describe, pairEqual, Pairs, tolerance, type Drawing, type Entity, type Shape } from "./entities.ts";
import { maxShapes } from "./limits.ts";
import { arcFrom } from "./outline.ts";
import type { Remark } from "../types.ts";
import { entityOf } from "./strokeDrawing.ts";
import { arcSegment, tidy, type Segment, type Stroke } from "./strokes.ts";

// The edges of a polyline in a DXF, whose course has each corner and the middle of the edge after it
function edgesOf({ shape, course }: Entity): Stroke | undefined {
  const points = course(), n = points.length / 2;
  const segments = Array.from({ length: shape.loop ? n : n - 1 }, (_, i): Segment => {
    const [from, half, to] = [points[2 * i], points[2 * i + 1], points[(2 * i + 2) % points.length]];
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const bulge = (2 * ((half[0] - (from[0] + to[0]) / 2) * dy - (half[1] - (from[1] + to[1]) / 2) * dx)) / (dx * dx + dy * dy || 1);
    const arc = arcFrom(from, to, bulge);
    return arc ? arcSegment(arc.center, [arc.radius, 0], [0, arc.radius], arc.start, arc.sweep, to) : { to };
  });
  return tidy({ from: points[0], segments, closed: !!shape.loop });
}

// The drawing as flat shapes without layers, each in the simplest kind that draws it
export function plain(drawing: Drawing): Drawing {
  const items = new Map([...drawing.items].map(([key, item]): [string, Entity] => {
    const { thickness, axes, start, points } = item.shape;
    const edges = item.shape.kind === "LWPOLYLINE" && !item.drawn ? edgesOf(item) : undefined;
    const round = axes && start === undefined && Math.abs(axes.size[0] - axes.size[1]) <= 2 * tolerance;
    const shape: Shape = round ? { kind: "CIRCLE", points, radius: axes.size[0] / 2, thickness } : item.shape;
    const made = edges && entityOf(item.name, item.handle, "", edges);
    if (made && thickness !== undefined) made.fields = describe("", Object.assign(made.shape, { thickness }));
    return [key, made ?? { ...item, layer: "", shape, fields: describe("", shape) }];
  }));
  return { ...drawing, items, order: [...items.values()], definitions: new Map() };
}

function piecesOf(item: Entity) {
  const { drawn, shape, name, handle, layer } = item;
  if (!drawn || drawn.segments.length < 2 || ["CIRCLE", "ELLIPSE"].includes(shape.kind)) return [item];
  return drawn.segments.map((segment, i) => {
    const from = i ? drawn.segments[i - 1].to : drawn.from;
    return entityOf(`${name} part ${i + 1}`, `${handle}/${i + 1}`, layer, { from, segments: [segment], closed: false });
  });
}

// One file can have an outline where the other has single lines. Shapes that share lines are compared by line.
export function sameJoins(a: Drawing, b: Drawing): [Drawing, Drawing] {
  const whole = new Pairs(), same = new Pairs();
  pairEqual([...a.items.values()], [...b.items.values()], whole);
  const sides = [a, b].map(({ items }, side) => [...items.values()].filter((e) => !(side ? whole.old(e) : whole.get(e))));
  const count = ([a, b] as const).map(({ items }, side) => items.size + sides[side].reduce((sum, { drawn }) => sum + (drawn?.segments.length ?? 0), 0));
  if (Math.max(...count) > maxShapes) return [a, b];
  const [old, now] = sides.map((list) => new Map(list.map((item) => [item, piecesOf(item)])));
  pairEqual([...old.values()].flat(), [...now.values()].flat(), same);
  const split = (drawing: Drawing, pieces: Map<Entity, Entity[]>, found: (e: Entity) => unknown) => {
    const order = [...drawing.items.values()].flatMap((item) => (pieces.get(item)?.some(found) ? pieces.get(item)! : [item]));
    return { ...drawing, order, items: new Map(order.map((item) => [item.handle, item])) };
  };
  return [split(a, old, (e) => same.get(e)), split(b, now, (e) => same.old(e))];
}

// What a person has to know about the size, the layers and the settings of cut files
export function cutFileRemarks(a: Drawing, b: Drawing, mixed: boolean): Remark[] {
  const found: Remark[] = [], files = [a, b];
  const sizes = files.map(({ perInch }) => perInch), stated = sizes.filter(Boolean);
  const rate = (n: number) => `${n} units per inch${n === 72 ? ", as Illustrator counts" : ""}`;
  if (stated.length)
    found.push({
      kind: "check_files", differs: false,
      text: stated.length === 2 && sizes[0] === sizes[1] ? `The SVG files state no size in mm or inches. They were read at ${rate(sizes[0]!)}. Check the size.`
        : sizes.flatMap((n, i) => (n ? [`The ${i ? "new" : "old"} SVG states no size in mm or inches. It was read at ${rate(n)}.`] : [])).join(" ") + " Check the size.",
    });
  if (mixed) found.push({ kind: "not_compared", differs: false, text: "Layers and colors were not compared, because the files are of two types." });
  const settings = files.map((file) => file.settings);
  if (settings.some((one) => one !== undefined)) {
    const differs = !mixed && settings[0] !== settings[1];
    found.push({
      kind: "not_compared", differs,
      text: "Cut settings such as speed and power were not compared." + (differs ? " They are not written the same in both files." : ""),
    });
  }
  if (!mixed && a.origin !== b.origin)
    found.push({ kind: "check_files", differs: true, text: "The projects were saved for machines with another origin, so places can differ." });
  return found;
}
