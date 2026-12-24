import { BufferAttribute, BufferGeometry, Color, Vector3, type Material, type Mesh } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { Laid, Parsed, ParsedPart } from "../approx/diff.ts";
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

const sum = (list: number[]) => list.reduce((x, y) => x + y, 0);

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

// Looking for the face that a triangle lies on is slow. This many triangles of both files take a few seconds.
const SLOW = 500000;

type Colored = Pick<ParsedPart, "positions" | "index" | "painted"> & { colors: string[]; each: number[] };

// Which face of the other surface each face lies on, and whether it has another color there. "wrong" is the part of
// the surface with another color where both are the same.
function facing(part: Colored, other: Colored, reach: number) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(other.positions, 3));
  g.setIndex(new BufferAttribute(other.index, 1));
  const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
  const tree = new MeshBVH(g, options);
  const owner = other.painted!.flatMap(({ indices }, face) => Array<number>(indices / 3).fill(face));
  const { positions, index, colors, each } = part;
  const at = new Vector3(), corner = new Vector3(), near = new Vector3(), hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const step = Math.ceil(colors.length / 50000); // of a very fine mesh some triangles of each face are enough
  let start = 0, all = 0, found = 0, wrong = 0;
  const faces = part.painted!.map(({ indices }) => {
    let whole = 0, on = 0, off = 0, away = 0;
    const lies = new Map<number, number>(), end = start + indices / 3;
    for (let t = start; t < end; t += step) {
      whole += each[t];
      at.set(0, 0, 0);
      for (let k = 0; k < 3; k++) at.add(corner.fromArray(positions, 3 * index[3 * t + k]));
      const distance = tree.closestPointToPoint(at.divideScalar(3), hit, 0, reach)?.distance ?? Infinity;
      if (distance > reach) continue;
      lies.set(owner[hit.faceIndex], (lies.get(owner[hit.faceIndex]) ?? 0) + each[t]);
      // Of two faces that touch, one with this color will do.
      const same = tree.shapecast({
        intersectsBounds: (box) => box.distanceToPoint(at) <= distance + ON,
        intersectsTriangle: (triangle, i) => {
          if (other.colors[i] !== colors[t]) return false;
          triangle.closestPointToPoint(at, near);
          return near.distanceTo(at) <= distance + ON;
        },
      });
      if (!same) away += each[t];
      if (distance > ON) continue;
      on += each[t];
      if (!same) off += each[t];
    }
    start = end;
    all += whole;
    found += on;
    wrong += off;
    const [face, most] = [...lies].reduce((x, y) => (y[1] > x[1] ? y : x), [-1, 0]);
    return { on: most > whole / 2 ? face : -1, away: away > whole / 2, recolored: on > whole / 2 && off > on / 2 };
  });
  return { faces, wrong: found > 0.999 * all && wrong > 0.01 * all };
}

// Whether the same colors are on other faces. An edit below the threshold can move a face with its color, or make a
// face, and that is no change of color. So either the other surface has to be at the very same place, or two faces
// have to lie on each other for the most part, each on the other, within the threshold. `search` says whether there
// is time to look for the faces. Undefined if there is none.
function otherFaces(old: Colored, now: Colored, reach: number, search: (triangles: number) => boolean) {
  const same = (a: ArrayLike<number>, b: ArrayLike<number>, by: number) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= by);
  // The same triangles say themselves which became which, also when they lie a little beside each other.
  if (same(old.index, now.index, 0) && same(old.positions, now.positions, reach)) {
    let start = 0, wrong = 0;
    const faces = now.painted!.map(({ indices }) => {
      let whole = 0, off = 0;
      for (const end = start + indices / 3; start < end; start++) {
        whole += now.each[start];
        if (now.colors[start] !== old.colors[start]) off += now.each[start];
      }
      wrong += off;
      return off > whole / 2;
    });
    return wrong > 0.01 * sum(now.each) || faces.some(Boolean);
  }
  if (!search(old.colors.length + now.colors.length)) return undefined;
  const [there, here] = [facing(old, now, reach), facing(now, old, reach)];
  return [there, here].some(({ faces, wrong }) => wrong || faces.some((face) => face.recolored)) ||
    here.faces.some(({ on, away }, i) => away && on >= 0 && there.faces[on].on === i);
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

// The parts that have other colors now, or the same ones on other faces. "open" counts those where the latter was not
// compared: another shape has other faces, of a part that turned only the share of each color is known, and in a large
// model there is no time for all.
export function recolored(a: Parsed, b: Parsed, scene: Scene, changes: Change[], laid: (Laid | undefined)[], threshold: number) {
  // After an edit below the threshold the faces still lie on each other.
  const reshaped = new Set(changes.filter(({ category, evidence }) => category === "geometry_inconclusive" ||
    (category === "geometry_modified" && !(Number(evidence?.max_sample_mm) <= threshold))).flatMap((c) => c.occ.head));
  const found: Omit<Change, "level">[] = [];
  let open = 0, left = SLOW;
  const search = (triangles: number) => {
    if (triangles > left) return false; // a smaller part can still fit
    left -= triangles;
    return true;
  };
  scene.pairs.forEach(([i, j], n) => {
    const [old, now] = [a.parts[i], b.parts[j]], place = laid[n];
    if (!old.painted || !now.painted) return;
    const family = families([...old.painted, ...now.painted].map((p) => p.color));
    const [before, after] = [old, now].map((part) => {
      const colors = part.painted!.flatMap(({ color, indices }) => Array<string>(indices / 3).fill(family.get(color)!));
      return { colors, ...areas(part, colors) };
    });
    const other = before.sums.size !== after.sums.size || [...before.sums.keys()].some((color) => !after.sums.has(color));
    const several = !other && before.sums.size > 1, comparable = several && !reshaped.has(j);
    const moved = comparable && (place
      ? otherFaces({ ...old, ...before, positions: place.from.positions.map((v, k) => v + place.offset[k % 3]) }, { ...now, ...after }, threshold, search)
      : [...before.sums].some(([color, area]) => Math.abs(area / sum(before.each) - after.sums.get(color)! / sum(after.each)) > 0.01));
    if (several && !moved && !(comparable && place && moved === false)) open++;
    if (!other && !moved) return;
    const by = ({ sums }: typeof before, { painted = [] }: ParsedPart) => {
      const own = new Map(painted.map((p) => p.color).sort().reverse().map((color) => [family.get(color)!, color])); // as this file has it
      return written([...sums].sort(([, x], [, y]) => y - x).map(([color]) => own.get(color)!));
    };
    found.push({
      category: "metadata_changed", name: scene.head[j].name, field: "color", occ: { base: [i], head: [j] },
      before: by(before, old), after: by(after, now) + (moved ? " on other faces" : ""),
    });
  });
  return { found, open };
}
