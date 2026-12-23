import { BufferAttribute, BufferGeometry, Vector3, Box3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { ParsedPart } from "../approx/diff.ts";
import type { Marks } from "../types.ts";
import { cut, outline } from "./cuts.ts";
import { allTriangles, areaOf, ownTriangles, spread } from "./spread.ts";

function bounds(p: ParsedPart) {
  return new Box3().setFromArray(p.positions);
}

export const CLOSE = 1.1; // points this far apart, in mm, find a hole of 2 mm
const POINTS = 600000; // spread over all parts, for each direction

// Sample in both directions so removals and additions have equal weight. Corners and centres of the
// triangles find most edits. Points spread over the area find a hole inside a large flat triangle.
function sample(src: ParsedPart, target: ParsedPart, own: Uint32Array, shift: Vector3, tolerance: number, budget: number, count: number) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(target.positions, 3));
  g.setIndex(new BufferAttribute(target.index, 1));
  const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
  const tree = new MeshBVH(g, options);
  const v = new Vector3(),
    t = new Vector3();
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const { positions: p, index } = src;
  const hot = new Uint8Array(p.length / 3),
    faces = new Uint8Array(index.length / 3),
    loose = new Uint8Array(index.length / 3);
  let max = 0,
    samples = 0;
  // Marking a change only needs to know whether a point is off, and then the search can stop early.
  const beyond = (point: Vector3) => (tree.closestPointToPoint(point, hit, tolerance, 1.001 * tolerance)?.distance ?? Infinity) > tolerance;
  // The search stops at a distance that changes nothing: at most the largest one so far, and at most
  // the limit that the caller asks about.
  function check(limit: number) {
    const d = tree.closestPointToPoint(v.add(shift), hit, Math.max(tolerance / 1000, Math.min(max, limit)))?.distance;
    if (d === undefined || !Number.isFinite(d)) throw new Error("Could not measure a surface.");
    samples++;
    max = Math.max(max, d);
    return d;
  }
  const mark = (t: number) => {
    const d = check(faces[t] ? Infinity : tolerance / 10);
    if (d > tolerance) faces[t] = 1;
    if (d > tolerance / 10) loose[t] = 1;
  };
  const stride = Math.max(1, Math.ceil((4 * own.length) / budget)), seen = new Uint8Array(p.length / 3);
  for (let i = 0; i < 3 * own.length; i += stride) {
    const corner = index[3 * own[Math.floor(i / 3)] + (i % 3)];
    if (seen[corner]) continue;
    seen[corner] = 1;
    v.fromArray(p, 3 * corner);
    if (check(tolerance) > tolerance) hot[corner] = 1;
  }
  for (let i = 0; i < own.length; i += stride) {
    const [a, b, c] = [0, 1, 2].map((k) => index[3 * own[i] + k]);
    v.fromArray(p, a * 3)
      .add(t.fromArray(p, b * 3))
      .add(t.fromArray(p, c * 3))
      .multiplyScalar(1 / 3);
    mark(own[i]);
  }
  spread(src, count, (point, triangle) => {
    v.copy(point);
    mark(triangle);
  }, own);
  // Avoid interpolating a hot vertex across large unchanged planar faces.
  for (let i = 0; i < index.length; i += 3) {
    if (hot[index[i]] + hot[index[i + 1]] + hot[index[i + 2]] === 3) faces[i / 3] = 1;
  }
  return { max, samples, faces, loose, hot, tree, beyond };
}

// How closely the parts without a difference were looked at: the largest distance between two points,
// in mm. And the largest distance found for each part, by the vertices of its old revision.
export type Closeness = { apart: number; gaps: Map<Float32Array, number> };

export function surfaces(tolerance: number, count: number, area = 0, look: Closeness = { apart: 0, gaps: new Map() }) {
  const budget = Math.max(512, Math.min(100000, Math.floor(500000 / count)));
  const allowance = { pieces: 20000 }; // shared by all parts, so that many edits stay fast
  const v = new Vector3(), t = new Vector3();
  return (a: ParsedPart, b: ParsedPart, offset: number[], moved: boolean, turned: boolean): Record<string, number> | undefined => {
    const shift = new Vector3().fromArray(offset);
    const from = bounds(a).translate(shift),
      to = bounds(b);
    // Do not paint rigid translations or rotations as shape changes.
    if (turned || (moved && Math.max(from.min.distanceTo(to.min), from.max.distanceTo(to.max)) > tolerance)) return;
    const measured = (gap: number) => {
      if (!look.gaps.has(a.positions)) look.gaps.set(a.positions, gap);
    };
    // The same mesh with every vertex within the threshold needs no sampling.
    if (
      a.positions.length === b.positions.length &&
      a.index.length === b.index.length &&
      a.index.every((n, i) => n === b.index[i]) &&
      a.positions.every((_, i) => i % 3 !== 0 || v.fromArray(a.positions, i).add(shift).distanceTo(t.fromArray(b.positions, i)) <= tolerance)
    )
      return;
    const back = shift.clone().negate();
    const [ownA, ownB] = shift.lengthSq() ? [allTriangles(a), allTriangles(b)] : ownTriangles(a, b);
    if (!ownA.length && !ownB.length) {
      measured(0);
      return;
    }
    // Large parts get more of the points. Small ones always get some.
    const sizes = [areaOf(a, ownA), areaOf(b, ownB)];
    const points = sizes.map((size) => Math.ceil(Math.max(2000, Math.min(size / CLOSE ** 2, area ? (POINTS * size) / area : POINTS / count))));
    const left = sample(a, b, ownA, shift, tolerance, budget, points[0]),
      right = sample(b, a, ownB, back, tolerance, budget, points[1]);
    const max = Math.max(left.max, right.max);
    measured(max);
    if (max > tolerance) {
      let marks: Marks[] | undefined;
      const exact = () => {
        const onB = outline(a, shift, left), onA = outline(b, back, right);
        const cutsA = cut(a, left.faces, onA, right.tree, (at) => left.beyond(at.add(shift)), tolerance, allowance);
        const cutsB = cut(b, right.faces, onB, left.tree, (at) => right.beyond(at.add(back)), tolerance, allowance);
        return [{ changedFaces: left.faces, changedCuts: cutsA }, { changedFaces: right.faces, changedCuts: cutsB }];
      };
      a.changedFaces = left.faces;
      b.changedFaces = right.faces;
      const moved = new Vector3();
      a.beyond = (at) => left.beyond(moved.copy(at).add(shift));
      b.beyond = (at) => right.beyond(moved.copy(at).add(back));
      a.outline = () => (marks ??= exact())[0];
      b.outline = () => (marks ??= exact())[1];
      return { max_sample_mm: max, threshold_mm: tolerance, samples: left.samples + right.samples };
    }
    look.apart = Math.max(look.apart, ...sizes.map((size, i) => Math.sqrt(size / points[i])));
  };
}
