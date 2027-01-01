import { Box3, Line3, Triangle, Vector3 } from "three";
import type { MeshBVH } from "three-mesh-bvh";
import type { ParsedPart } from "../approx/diff.ts";
import { CUT } from "../lib/packed.ts";
import type { Scene } from "../types.ts";

// A flat face is often two large triangles, so marking whole triangles marks far more than a small
// change. The outline of the change is already there in the other revision: the edge of a new hole
// lies on the old face. Triangles are cut along such edges, and each piece is marked by itself.
// Not every outline has such an edge, so each piece is then checked all over. One that partly matches the
// other revision is halved until its parts are changed or not, or too small to matter.

// Marks all changes exactly, for a viewer. Parts share one limit on cutting, so pairs keep their order.
export function outlined({ meshes, base, pairs }: Pick<Scene, "meshes" | "pairs"> & { base: { g: number }[] }) {
  for (const mesh of [...pairs.map(([i]) => meshes[base[i].g]), ...meshes]) {
    Object.assign(mesh, mesh.outline?.());
    delete mesh.outline;
  }
}

interface Point {
  at: Vector3;
  id: number;
}

const EDGES = 40000; // more than this is a mesh too fine to need cutting
const SPACING = 1.1; // of the points that check a piece, in mm, as in surface.ts
export const NEAR = 16000000; // boxes and triangles that the search beside the edges may look at, the second half only for larger triangles

// The marks of one revision: changed triangles, triangles that differ by less, and changed corners.
interface Marks {
  faces: Uint8Array;
  loose: Uint8Array;
  hot: Uint8Array;
}

// Edges of a part, moved by `shift` to where the other revision is, that the outline of a change can be on. An edge
// in the middle of the change, with both ends away from the other revision, cannot. Nor can one inside a flat face,
// which is there only because faces are made of triangles.
export function outline(part: ParsedPart, shift: Vector3, { faces, loose, hot }: Marks, other: ParsedPart) {
  const ids = new Map<string, number>(), index = part.index, count = (part.positions.length + other.positions.length) / 3;
  const corner = (i: number) => new Vector3().fromArray(part.positions, 3 * index[i]).add(shift);
  const next = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);
  // Corners at one place are one, also where triangles do not share them.
  const welded = ({ positions }: ParsedPart, by?: Vector3) => Uint32Array.from({ length: positions.length / 3 }, (_, i) => {
    const at = new Vector3().fromArray(positions, 3 * i), key = (by ? at.add(by) : at).toArray().map((x) => Math.round(x * 1e4)).join();
    return ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1);
  });
  const named = (at: Uint32Array, p: number, q: number) => Math.min(at[p], at[q]) * count + Math.max(at[p], at[q]);
  const places = welded(part, shift), others = welded(other), both = new Set<number>();
  for (let i = 0; i < other.index.length; i++) both.add(named(others, other.index[i], other.index[next(i)]));
  const normals = new Map<number, Vector3 | undefined>(), flat = new Set<number>();
  for (let i = 0; i < index.length; i++) {
    const edge = named(places, index[i], index[next(i)]), face = i - (i % 3);
    const normal = Triangle.getNormal(corner(face), corner(face + 1), corner(face + 2), new Vector3()), known = normals.get(edge);
    if (!normals.has(edge)) normals.set(edge, normal);
    else if (known && known.dot(normal) > 1 - 1e-9) flat.add(edge);
    else normals.set(edge, undefined);
  }
  const edges: Line3[] = [], seen = new Set<number>();
  // The changed triangles first. Where two surfaces part slowly, the outline is on a triangle that does not differ enough
  // to be marked. The wall of a hole in a sheet thinner than the threshold does not differ at all, but the hole does.
  for (const rank of [2, 1, 0]) {
    for (let i = 0; i < index.length; i++) {
      const face = Math.floor(i / 3), j = next(i);
      if ((faces[face] ? 2 : loose[face]) !== rank || (hot[index[i]] && hot[index[j]])) continue;
      const edge = named(places, index[i], index[j]);
      if (seen.has(edge) || (flat.has(edge) && normals.get(edge)) || (!rank && both.has(edge))) continue;
      seen.add(edge); // the other triangle beside it has it too
      if (edges.length === EDGES) return rank === 2 ? [] : edges;
      edges.push(new Line3(corner(i), corner(j)));
    }
  }
  return edges;
}

// Cuts the triangles of a part along `edges` and corrects `faces`, its marks. `tree` holds the same part.
export function cut(
  { positions, index }: ParsedPart, faces: Uint8Array, edges: Line3[], tree: MeshBVH,
  beyond: (v: Vector3) => boolean, tolerance: number, allowance: { near: number; tries: number; pieces: number; halves: number; checks: number },
  // 1 where the other revision is away, -1 where it is right there, and 0 beside its edge, as in a hole near the rim
  apart: (at: Vector3, normal: Vector3) => number,
) {
  const near = tolerance / 50; // points this close to a cut are on it
  const points = new Map<string, Point>();
  const point = (at: Vector3) => {
    const key = at.x + "," + at.y + "," + at.z;
    let p = points.get(key);
    if (!p) points.set(key, (p = { at, id: points.size }));
    return p;
  };
  const places = (face: number) => [0, 1, 2].map((k) => new Vector3().fromArray(positions, 3 * index[3 * face + k]));
  const corners = (face: number) => places(face).map(point);
  // Pieces share the points that divide their sides, so that no gaps show between them.
  const split = new Map<string, Point>();
  const key = (p: Point, q: Point) => (p.id < q.id ? p.id + "," + q.id : q.id + "," + p.id);
  const side = (p: Point, q: Point): Point[] => {
    const middle = split.get(key(p, q));
    return middle ? [...side(p, middle), ...side(middle, q)] : [p];
  };
  const divided = (ring: Point[]) => ring.flatMap((p, i) => side(p, ring[(i + 1) % ring.length]));
  const room = (ring: Point[]) => new Box3().setFromPoints(ring.map((p) => p.at));
  const centre = (ring: Vector3[]) => ring.reduce((sum, p) => sum.addScaledVector(p, 1 / ring.length), new Vector3());

  // The two sides of a line across a piece, or nothing if the piece is on one side.
  const halve = (ring: Point[], across: Vector3, at: Vector3) => {
    const full = divided(ring);
    const off = full.map((p) => across.dot(p.at) - across.dot(at)).map((d) => (Math.abs(d) <= near ? 0 : d));
    if (Math.max(...off) <= 0 || Math.min(...off) >= 0) return;
    const halves: Point[][] = [[], []];
    full.forEach((p, i) => {
      const j = (i + 1) % full.length, q = full[j];
      if (off[i] >= 0) halves[0].push(p);
      if (off[i] <= 0) halves[1].push(p);
      if (off[i] * off[j] >= 0) return;
      const middle = point(p.at.clone().lerp(q.at, off[i] / (off[i] - off[j])));
      split.set(key(p, q), middle);
      for (const half of halves) half.push(middle);
    });
    return halves;
  };

  // The triangles that each edge lies on, and all those near one.
  const touched = new Set<number>();
  const crossed = new Map<number, Line3[]>(), box = new Box3(), v = new Vector3();
  const search = (least: number, end: number) => {
    touched.clear();
    crossed.clear();
    for (const edge of edges) {
      if (allowance.near <= end) return false;
      box.setFromPoints([edge.start, edge.end]).expandByScalar(tolerance);
      tree.shapecast({
        intersectsBounds: (b) => {
          allowance.near--;
          return box.intersectsBox(b) && (!least || b.getSize(v).length() > least);
        },
        intersectsTriangle: (triangle, face) => {
          allowance.near--;
          touched.add(face);
          const height = triangle.getNormal(v).dot(triangle.a);
          if ([edge.start, edge.end].some((p) => Math.abs(v.dot(p) - height) > tolerance)) return;
          const lines = crossed.get(face);
          if (lines) lines.push(edge);
          else crossed.set(face, [edge]);
        },
      });
    }
    return true;
  };
  // In a mesh much finer than the tolerance each edge is near very many triangles. Then those that are too small to
  // matter stay whole.
  if (!search(0, NEAR / 2)) search(2 * tolerance, 0);

  const pieces = new Map<number, { hot: boolean; ring: Point[] }[]>();
  const across = new Vector3(), normal = new Vector3();
  for (const [face, lines] of crossed) {
    const whole = corners(face);
    Triangle.getNormal(whole[0].at, whole[1].at, whole[2].at, normal);
    // Does the edge itself run through this piece, and not only the line it is on?
    const through = (ring: Point[], { start, end }: Line3) => {
      let from = 0, to = 1;
      ring.forEach(({ at }, i) => {
        v.subVectors(ring[(i + 1) % ring.length].at, at).cross(normal).normalize();
        const a = v.dot(at) - v.dot(start) - near, b = v.dot(at) - v.dot(end) - near;
        if (a < 0 && b < 0) to = -1;
        else if (a < 0) from = Math.max(from, a / (a - b));
        else if (b < 0) to = Math.min(to, a / (a - b));
      });
      return from < to;
    };
    let rings = [{ ring: whole, room: room(whole) }];
    for (const line of lines) {
      if (allowance.pieces <= 0 || allowance.tries <= 0) break;
      across.subVectors(line.end, line.start).cross(normal).normalize();
      box.setFromPoints([line.start, line.end]).expandByScalar(2 * tolerance);
      if (!rings.some((r) => r.room.intersectsBox(box))) continue;
      rings = rings.flatMap((r) => {
        if (allowance.pieces <= 0 || !r.room.intersectsBox(box)) return [r];
        allowance.tries--;
        const halves = through(r.ring, line) && halve(r.ring, across, line.start);
        if (!halves) return [r];
        allowance.pieces--;
        return halves.map((ring) => ({ ring, room: room(ring) }));
      });
    }
    if (allowance.pieces <= 0 || allowance.tries <= 0) break; // the rest stay whole
    if (rings.length === 1) continue;
    // One changed sample marks a piece: better too much than too little.
    pieces.set(face, rings.map(({ ring }) => {
      const middle = centre(ring.map((p) => p.at));
      return { ring, hot: [middle, ...ring.map((p) => p.at.clone().lerp(middle, 0.05))].some(beyond) };
    }));
  }

  // Two faces can also cross where neither revision has an edge. Then one changed sample marks all of
  // a triangle, unless it is tiny.
  for (const face of touched) {
    if (faces[face] || pieces.has(face)) continue;
    const ring = places(face), middle = centre(ring);
    if (ring.every((p) => p.distanceTo(middle) < 4 * tolerance)) continue;
    const between = ring.map((p, i) => p.clone().lerp(ring[(i + 1) % 3], 0.5));
    if ([...between, ...ring.map((p) => p.clone().lerp(middle, 0.4))].some(beyond)) faces[face] = 1;
  }

  // Look all over each piece that has a change, the largest first, in case the work must stop.
  const longest = (ring: Point[]) => {
    let from = ring[0].at, to = from, most = 0;
    ring.forEach((p, i) => {
      for (const q of ring.slice(i + 1)) {
        const length = p.at.distanceToSquared(q.at);
        if (length > most) [from, to, most] = [p.at, q.at, length];
      }
    });
    return { from, to, length: Math.sqrt(most) };
  };
  const look = (ring: Point[], normal: Vector3, length: number) => {
    const middle = centre(ring.map((p) => p.at)), step = Math.min(SPACING, length / 4), found = { away: false, there: false };
    const at = new Vector3();
    for (let i = 0; i < ring.length; i++) {
      // Rows of points along the longest side of each triangle around the middle
      const sides = [middle, ring[i].at, ring[(i + 1) % ring.length].at];
      const lengths = sides.map((p, k) => p.distanceTo(sides[(k + 1) % 3])), k = lengths.indexOf(Math.max(...lengths));
      const [p, q, top] = [0, 1, 2].map((n) => sides[(k + n) % 3]);
      const rows = Math.ceil((2 * new Triangle(p, q, top).getArea()) / lengths[k] / step) || 1;
      for (let row = 0; row < rows; row++) {
        const up = (row + 0.5) / rows, many = Math.ceil((lengths[k] * (1 - up)) / step);
        for (let n = 0; n < many; n++) {
          at.lerpVectors(p, q, (n + 0.5) / many).lerp(top, up);
          allowance.checks--;
          const there = apart(at, normal);
          if (there > 0) found.away = true;
          if (there < 0) found.there = true;
          if (found.away && found.there) return found;
        }
      }
    }
    return found;
  };
  const checked = new Map<number, { hot: boolean; ring: Point[] }[]>();
  let open: { face: number; ring: Point[]; normal: Vector3 }[] = [];
  for (let face = 0; face < faces.length; face++) {
    const list = pieces.get(face);
    if (!list && !faces[face]) continue;
    const whole = corners(face), normal = Triangle.getNormal(whole[0].at, whole[1].at, whole[2].at, new Vector3());
    for (const { hot, ring } of list ?? [{ hot: true, ring: whole }]) {
      if (hot) open.push({ face, ring, normal });
      else checked.set(face, [...(checked.get(face) ?? []), { hot, ring }]);
    }
  }
  const settle = (face: number, hot: boolean, ring: Point[]) => {
    const list = checked.get(face);
    if (list) list.push({ hot, ring });
    else checked.set(face, [{ hot, ring }]);
  };
  while (open.length) {
    const next: typeof open = [];
    for (const { piece: { face, ring, normal }, from, to, length } of open.map((piece) => ({ piece, ...longest(piece.ring) })).sort((a, b) => b.length - a.length)) {
      if (length <= 2 * tolerance || allowance.halves <= 0 || allowance.checks <= 0) {
        settle(face, true, ring);
        continue;
      }
      const { away, there } = look(ring, normal, length);
      const halves = there && halve(ring, across.subVectors(to, from).normalize(), v.addVectors(from, to).multiplyScalar(0.5));
      if (!halves || !away) settle(face, away || !there, ring);
      else {
        allowance.halves--;
        for (const half of halves) next.push({ face, ring: half, normal });
      }
    }
    open = next;
  }
  for (const [face, list] of checked) {
    faces[face] = Number(list.some((p) => p.hot));
    if (list.length > 1) pieces.set(face, list);
    else pieces.delete(face);
  }

  // A triangle that is changed throughout, or not at all, stays whole. Its sides only take on the
  // points of a neighbour that was cut.
  const used = new Set<Point>(), columns = new Set<number>();
  for (const [face, list] of pieces) {
    const any = list.some((p) => p.hot);
    faces[face] = Number(any);
    if (list.every((p) => p.hot === any)) pieces.delete(face);
    else for (const { ring } of list) for (const p of divided(ring)) used.add(p);
  }
  if (!used.size) return;
  for (const p of used) columns.add(p.at.x);
  const rows: number[] = [], weights = new Vector3();
  for (let face = 0; face < faces.length; face++) {
    const list = pieces.get(face);
    if (!list && [0, 1, 2].filter((k) => columns.has(positions[3 * index[3 * face + k]])).length < 2) continue;
    const whole = corners(face);
    for (const { hot, ring } of list ?? [{ hot: !!faces[face], ring: whole }]) {
      const full = divided(ring).filter((p) => used.has(p) || whole.includes(p));
      if (!list && full.length === 3) continue;
      const middle = centre(full.map((p) => p.at));
      const fan = full.length === 3 ? [full.map((p) => p.at)] : full.map((p, i) => [middle, p.at, full[(i + 1) % full.length].at]);
      for (const triangle of fan) {
        rows.push(face, Number(hot));
        for (const p of triangle) {
          Triangle.getBarycoord(p, whole[0].at, whole[1].at, whole[2].at, weights);
          rows.push(weights.x, weights.y);
        }
      }
    }
  }
  return new Float32Array(rows);
}
