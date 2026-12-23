import { BufferAttribute, BufferGeometry, Vector3, Box3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { ParsedPart } from "../approx/diff.ts";
import type { Marks } from "../types.ts";
import { cut, outline } from "./cuts.ts";

function bounds(p: ParsedPart) {
  return new Box3().setFromArray(p.positions);
}

// Sample in both directions so removals and additions have equal weight.
// Compare triangle interiors as well as vertices (e.g. a newly capped hole).
function sample(src: ParsedPart, target: ParsedPart, shift: Vector3, tolerance: number, budget: number) {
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
  function distance(point: Vector3) {
    const d = tree.closestPointToPoint(point, hit)?.distance;
    if (d === undefined || !Number.isFinite(d)) throw new Error("Could not measure a surface.");
    return d;
  }
  // Marking a change only needs to know whether a point is off, and then the search can stop early.
  const beyond = (point: Vector3) => (tree.closestPointToPoint(point, hit, tolerance, 1.001 * tolerance)?.distance ?? Infinity) > tolerance;
  function check() {
    const d = distance(v.add(shift));
    samples++;
    max = Math.max(max, d);
    return d;
  }
  const stride = Math.max(1, Math.ceil((p.length + index.length) / (3 * budget)));
  for (let i = 0; i < p.length / 3; i += stride) {
    v.fromArray(p, 3 * i);
    if (check() > tolerance) hot[i] = 1;
  }
  for (let i = 0; i < index.length; i += stride * 3) {
    const a = index[i],
      b = index[i + 1],
      c = index[i + 2];
    v.fromArray(p, a * 3)
      .add(t.fromArray(p, b * 3))
      .add(t.fromArray(p, c * 3))
      .multiplyScalar(1 / 3);
    const d = check();
    if (d > tolerance) faces[i / 3] = 1;
    if (d > tolerance / 10) loose[i / 3] = 1;
  }
  // Avoid interpolating a hot vertex across large unchanged planar faces.
  for (let i = 0; i < index.length; i += 3) {
    if (hot[index[i]] + hot[index[i + 1]] + hot[index[i + 2]] === 3) faces[i / 3] = 1;
  }
  return { max, samples, faces, loose, hot, tree, beyond };
}

export function surfaces(tolerance: number, count: number) {
  const budget = Math.max(512, Math.min(100000, Math.floor(500000 / count)));
  const allowance = { pieces: 20000 }; // shared by all parts, so that many edits stay fast
  const v = new Vector3(), t = new Vector3();
  return (a: ParsedPart, b: ParsedPart, offset: number[], moved: boolean, turned: boolean) => {
    const shift = new Vector3().fromArray(offset);
    const from = bounds(a).translate(shift),
      to = bounds(b);
    // Do not paint rigid translations or rotations as shape changes.
    if (turned || (moved && Math.max(from.min.distanceTo(to.min), from.max.distanceTo(to.max)) > tolerance)) return;
    // The same mesh with every vertex within the threshold needs no sampling.
    if (
      a.positions.length === b.positions.length &&
      a.index.length === b.index.length &&
      a.index.every((n, i) => n === b.index[i]) &&
      a.positions.every((_, i) => i % 3 !== 0 || v.fromArray(a.positions, i).add(shift).distanceTo(t.fromArray(b.positions, i)) <= tolerance)
    )
      return;
    const back = shift.clone().negate();
    const left = sample(a, b, shift, tolerance, budget),
      right = sample(b, a, back, tolerance, budget);
    const max = Math.max(left.max, right.max);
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
  };
}
