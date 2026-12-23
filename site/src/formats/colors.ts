import { BufferAttribute, BufferGeometry, Color, Matrix4, Vector3, type Material, type Mesh } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { Parsed, ParsedPart } from "../approx/diff.ts";
import type { Change, Scene } from "../types.ts";

// What the surface of a part shows, in the order of its triangles: a color such as "#ff8800", or "" where the
// file gives none.
export type Painted = { color: string; indices: number }[];

// The colors in a STEP or IGES file as numbers from 0 to 1 that grow with the light, not with what the eye sees.
export const linear = (rgb: number[] | null | undefined) => (rgb?.length ? "#" + new Color(...(rgb as [number, number, number])).getHexString() : "");

// A mesh can use one material for all of it, or one for each group of its triangles.
export function materials({ material, geometry }: Mesh): Painted {
  const color = (m: Material | undefined) => {
    const { color, opacity = 1 } = (m ?? {}) as { color?: Color; opacity?: number };
    return color ? "#" + color.getHexString() + (opacity < 1 ? ` ${Math.round(100 * opacity)}%` : "") : "";
  };
  if (!Array.isArray(material)) return [{ color: color(material), indices: geometry.index?.count ?? geometry.attributes.position.count }];
  return geometry.groups.map(({ materialIndex = 0, count }) => ({ color: color(material[materialIndex]), indices: count }));
}

// How much of the surface each color covers.
function areas({ positions, index }: ParsedPart, colors: string[]) {
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()], sums = new Map<string, number>();
  const each = colors.map((color, t) => {
    [a, b, c].forEach((v, k) => v.fromArray(positions, 3 * index[3 * t + k]));
    const area = b.sub(a).cross(c.sub(a)).length() / 2;
    sums.set(color, (sums.get(color) ?? 0) + area);
    return area;
  });
  return { each, sums };
}

// A point this close to the other surface is on it. The coordinates of a file are exact to far less, and a mark on
// a chip can lie only 0.01 mm deep.
const ON = 0.002; // mm

// Whether a surface has other colors where the other one has a face at the same place. A face that moved with its
// color, or that an edit made, has no such counterpart. A face counts when most of it lies on the other surface and
// most of that in another color. When the surfaces are the same all over, 1% of them is enough.
function otherPlaces(part: ParsedPart, colors: string[], area: number[], other: ParsedPart, theirs: string[]) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(other.positions, 3));
  g.setIndex(new BufferAttribute(other.index, 1));
  const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
  const tree = new MeshBVH(g, options);
  const { positions, index } = part, at = new Vector3(), corner = new Vector3(), near = new Vector3();
  const step = Math.ceil(colors.length / 100000); // of a very fine mesh some triangles of each face are enough
  let start = 0, all = 0, found = 0, wrong = 0, moved = false;
  for (const { indices } of part.painted!) {
    let whole = 0, on = 0, off = 0;
    const end = start + indices / 3;
    for (let t = start; t < end; t += step) {
      at.set(0, 0, 0);
      for (let k = 0; k < 3; k++) at.add(corner.fromArray(positions, 3 * index[3 * t + k]));
      at.divideScalar(3);
      let touches = false;
      const same = tree.shapecast({
        intersectsBounds: (box) => box.distanceToPoint(at) <= ON,
        intersectsTriangle: (triangle, i) => {
          triangle.closestPointToPoint(at, near);
          if (near.distanceTo(at) > ON) return false;
          touches = true;
          return theirs[i] === colors[t]; // of two faces that touch, one with this color will do
        },
      });
      whole += area[t];
      if (touches) on += area[t];
      if (touches && !same) off += area[t];
    }
    start = end;
    moved ||= on > whole / 2 && off > on / 2;
    all += whole;
    found += on;
    wrong += off;
  }
  return moved || (found > 0.999 * all && wrong > 0.01 * all);
}

// Another program can round a color to the next step of 255. That is no other color. So shades that lie one step
// apart count as one, and all in a chain of such steps, or the result would depend on the order in the file.
function families(colors: Iterable<string>) {
  const left = new Set(colors), family = new Map<string, string>();
  const steps = [-1, 0, 1], channel = (v: number) => v.toString(16).padStart(2, "0");
  for (const first of [...left].sort()) {
    if (!left.delete(first)) continue;
    for (const queue = [first]; queue.length;) {
      const color = queue.pop()!;
      family.set(color, first);
      if (!color) continue;
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
      for (const x of steps) for (const y of steps) for (const z of steps) {
        const next = "#" + channel(r + x) + channel(g + y) + channel(b + z) + color.slice(7);
        if (left.delete(next)) queue.push(next);
      }
    }
  }
  return family;
}

const written = (colors: Iterable<string>) => {
  const list = [...colors].map((c) => c || "none");
  return list.length > 4 ? `${list.length} colors` : list.join(", ");
};

// The parts that have other colors now, or the same ones on other faces. The latter is only looked for where the
// part stayed in place and is not listed with another shape.
export function recolored(a: Parsed, b: Parsed, scene: Scene, changes: Change[]) {
  const elsewhere = new Set(changes.filter(({ category }) => ["geometry_modified", "geometry_inconclusive", "position_modified"].includes(category)).flatMap((c) => c.occ.head));
  const found: Omit<Change, "level">[] = [];
  for (const [i, j] of scene.pairs) {
    const [old, now] = [a.parts[i], b.parts[j]];
    if (!old.painted || !now.painted) continue;
    const family = families([...old.painted, ...now.painted].map((p) => p.color));
    const [before, after] = [old, now].map((part) => {
      const colors = part.painted!.flatMap(({ color, indices }) => Array<string>(indices / 3).fill(family.get(color)!));
      return { colors, ...areas(part, colors) };
    });
    const other = before.sums.size !== after.sums.size || [...before.sums.keys()].some((color) => !after.sums.has(color));
    const placed = scene.registration ? { ...old, positions: shifted(old.positions, scene.registration) } : old;
    const moved = !other && before.sums.size > 1 && !elsewhere.has(j) &&
      (otherPlaces(now, after.colors, after.each, placed, before.colors) || otherPlaces(placed, before.colors, before.each, now, after.colors));
    if (!other && !moved) continue;
    const by = ({ sums }: typeof before, { painted = [] }: ParsedPart) => {
      const own = new Map(painted.map((p) => p.color).sort().reverse().map((color) => [family.get(color)!, color])); // as this file has it
      return written([...sums].sort(([, x], [, y]) => y - x).map(([color]) => own.get(color)!));
    };
    found.push({
      category: "metadata_changed", name: scene.head[j].name, field: "color", occ: { base: [i], head: [j] },
      before: by(before, old), after: by(after, now) + (moved ? " on other faces" : ""),
    });
  }
  return found;
}

// Where the points of the old model are in the new one, when the whole model moved.
function shifted(positions: Float32Array, matrix: number[]) {
  const m = new Matrix4().set(...([...matrix, 0, 0, 0, 1] as Parameters<Matrix4["set"]>)), v = new Vector3();
  const moved = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) v.fromArray(positions, i).applyMatrix4(m).toArray(moved, i);
  return moved;
}
