import { Box3, BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { cornerNumbers } from "../approx/corners.ts";
import type { ParsedPart } from "../approx/diff.ts";
import { spread } from "./spread.ts";

// Exported with other settings, a round part gets other flat facets, and its volume and area change
// without an edit. No facet is further from the curve than its angle to the next one lets it cut, so
// in a new export no point is further off than that. A corner can lie on the curve or, where another
// surface crosses a facet, on the facet. An edit can be smaller than the facets cut. When it moved a
// whole curve, nearly all of its corners are then on the wrong side of the facets.

const SMOOTH = Math.cos((61 * Math.PI) / 180); // a sharper edge is an edge of the part
const SMALL = 0.05; // mm, a cut that is always possible
const LIMIT = 200000; // triangles, a finer mesh has no facets that could explain a difference

// Corners are joined by place, as many formats repeat them. The number of each, and where it is first.
function joined({ positions: p }: ParsedPart) {
  const ids = new Map<number, number>(), [one, two] = [cornerNumbers(p), cornerNumbers(p, 11)], places: number[] = [];
  const corner = one.map((_, i) => {
    const key = (one[i] >>> 0) * 2 ** 21 + (two[i] >>> 11);
    return ids.get(key) ?? (ids.set(key, ids.size), places.push(i) - 1);
  });
  return { corner, places };
}

// How far the facets at each corner can cut a curve short.
function facetsOf({ positions: p, index }: ParsedPart, corner: Int32Array, corners: number, noise: number) {
  const count = index.length / 3, normals = new Float64Array(index.length), size = new Float64Array(count);
  const at = (v: Vector3, i: number) => v.fromArray(p, 3 * i);
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  // The two sides of each edge, as numbers in the index. An edge with more triangles is left out.
  const edges = new Map<number, number>(), pairs: number[] = [];
  for (let t = 0; t < count; t++) {
    at(a, index[3 * t]);
    at(b, index[3 * t + 1]).sub(a).cross(at(c, index[3 * t + 2]).sub(a));
    size[t] = b.length() / 2;
    b.normalize().toArray(normals, 3 * t);
    for (let k = 0; k < 3; k++) {
      const [from, to] = [corner[index[3 * t + k]], corner[index[3 * t + ((k + 1) % 3)]]];
      const key = Math.min(from, to) * corners + Math.max(from, to), known = edges.get(key);
      if (known === undefined) edges.set(key, 3 * t + k);
      else if (known >= 0) edges.set(key, -1 - pairs.push(known, 3 * t + k));
      else pairs[-known - 2] = -1;
    }
  }
  // Triangles in one plane belong together.
  const plane = Uint32Array.from({ length: count }, (_, t) => t);
  const root = (list: Uint32Array, t: number) => {
    while (list[t] !== t) t = list[t] = list[list[t]];
    return t;
  };
  const planeOf = (t: number) => root(plane, t);
  const bends: { facets: number[]; cuts: number[]; convex: boolean }[] = [], [first, second] = [new Vector3(), new Vector3()];
  // How far the third corner of the triangle at this side is from the plane of another one.
  const off = (side: number, other: Vector3) =>
    at(c, index[side - (side % 3) + ((side + 2) % 3)]).sub(at(a, index[side])).dot(other);
  for (let i = 0; i < pairs.length; i += 2) {
    if (pairs[i] < 0) continue;
    const sides = [pairs[i], pairs[i + 1]], [s, t] = sides.map((side) => Math.floor(side / 3));
    const cos = first.fromArray(normals, 3 * s).dot(second.fromArray(normals, 3 * t));
    if (!(cos > SMOOTH)) continue;
    const [x, y] = [off(sides[0], second), off(sides[1], first)];
    if (Math.max(Math.abs(x), Math.abs(y)) <= noise / 10) plane[planeOf(s)] = planeOf(t);
    else {
      const edge = at(b, index[3 * s + ((sides[0] + 1) % 3)]).sub(at(a, index[sides[0]])).length() || 1;
      bends.push({ facets: [s, t], cuts: [1, 1].fill(Math.sqrt(Math.max(0, 1 - cos) / (1 + cos)) / 2 / edge), convex: y < 0 });
    }
  }
  // Two facets of a curve that meet at an angle cut it short by at most half their width times the
  // tangent of half that angle. The area of all triangles in the plane tells the width.
  const area = new Float64Array(count);
  size.forEach((one, t) => { area[planeOf(t)] += one; });
  for (const { facets: pair, cuts } of bends) pair.forEach((t, i) => { cuts[i] *= Math.max(2 * size[t], area[planeOf(t)]); });
  // A flat that was cut into a curve is no facet of it. There the cut would be more than twice that of
  // the facet beside it, and more than twice that at their other edges. Of those edges, the largest
  // two of each plane are kept.
  const most = new Map<number, { cut: number; beside: number }[]>();
  for (const { facets: pair, cuts } of bends) {
    const planes = pair.map(planeOf);
    planes.forEach((own, i) => {
      const list = (most.get(own) ?? []).filter(({ cut, beside }) => beside !== planes[1 - i] || cut > cuts[i]);
      if (!list.some(({ beside }) => beside === planes[1 - i])) list.push({ cut: cuts[i], beside: planes[1 - i] });
      most.set(own, list.sort((x, y) => y.cut - x.cut).slice(0, 2));
    });
  }
  const inner = new Float64Array(count), outer = new Float64Array(count), curve = plane.slice(), whole = new Float64Array(count);
  for (const { facets: pair, cuts, convex } of bends) {
    const planes = pair.map(planeOf);
    const others = Math.min(...planes.map((own, i) => most.get(own)!.find(({ beside }) => beside !== planes[1 - i])?.cut ?? Infinity));
    const cut = Math.max(...cuts), flat = cut > 2 * Math.max(others, Math.min(...cuts));
    if (!flat) {
      curve[root(curve, pair[0])] = root(curve, pair[1]);
      for (const own of planes) whole[own] = Math.max(whole[own], cut);
    }
    // A facet that another surface cut off is narrower than it was, so it counts like the one beside it.
    pair.forEach((t, i) => { (convex ? outer : inner)[t] += flat ? Math.min(cuts[i], SMALL) : cut; });
  }
  // A flat facet can end at a curve, which its neighbours cut.
  const cut = new Float64Array(corners);
  index.forEach((v, i) => {
    const t = Math.floor(i / 3);
    cut[corner[v]] = Math.max(cut[corner[v]], inner[t], outer[t], whole[planeOf(t)]);
  });
  const cutAt = (i: number) => cut[corner[i]];
  // The facets at each corner, one list after the other.
  const start = new Uint32Array(corners + 1), touching = new Uint32Array(index.length);
  index.forEach((v) => start[corner[v] + 1]++);
  for (let i = 0; i < corners; i++) start[i + 1] += start[i];
  const next = start.slice();
  index.forEach((v, i) => { touching[next[corner[v]]++] = Math.floor(i / 3); });
  // Which curve near facet t a point is beside, and whether it is where that curve can be.
  const beside = (index: Uint32Array, t: number, away: Vector3) => {
    let wrong: { curve: number; right: boolean } | undefined;
    for (let k = 0; k < 3; k++) {
      const c = corner[index[3 * t + k]];
      for (let i = start[c]; i < start[c + 1]; i++) {
        const facet = touching[i], along = away.dot(first.fromArray(normals, 3 * facet));
        if (Math.abs(along) < 0.8 * away.length() || !(inner[facet] + outer[facet])) continue;
        const right = Math.abs(along) <= 1.1 * (along > 0 ? outer : inner)[facet] + noise, found = { curve: root(curve, facet), right };
        if (right) return found;
        wrong ??= found;
      }
    }
    return wrong;
  };
  return { beside, curveOf: (t: number) => root(curve, t), cutAt, cutOf: (index: Uint32Array, t: number) => Math.max(cutAt(index[3 * t]), cutAt(index[3 * t + 1]), cutAt(index[3 * t + 2])) };
}

function side(part: ParsedPart, noise: number) {
  const g = new BufferGeometry(), index = part.index, options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
  g.setAttribute("position", new BufferAttribute(part.positions, 3));
  g.setIndex(new BufferAttribute(index, 1));
  let facets: ReturnType<typeof facetsOf> | undefined; // slow to find, and an edit often shows with those of one side
  const { corner, places } = joined(part);
  return { part, corner, places, tree: new MeshBVH(g, options), index, get facets() { return (facets ??= facetsOf(part, corner, places.length, noise)); } };
}

// The largest distance between two surfaces, and whether other facets explain it. Without the need for
// the distance, it stops at the first point that they do not explain.
export function remeshed(a: ParsedPart, b: ParsedPart, offset: number[], points: number, distance: boolean) {
  if ((a.index.length + b.index.length) / 3 > LIMIT) return;
  const shift = new Vector3().fromArray(offset);
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }, moved = new Vector3();
  // Rounding in the files is no edit.
  const reach = Math.max(...[a, b].map(({ positions: p }) => p.reduce((most, v) => Math.max(most, Math.abs(v)), 0)));
  const box = new Box3().setFromArray(a.positions).getSize(new Vector3());
  const noise = Math.min(0.002, 1e-4 * box.length()) + 2e-6 * reach;
  const [one, two] = [side(a, noise), side(b, noise)];
  let gap = 0, explained = true, samples = 0, kept = 1;
  for (const [from, to, step] of [[one, two, shift], [two, one, shift.clone().negate()]] as const) {
    // Both meshes lie on the same side of the curve, so a point is at most as far away as the coarser one cuts.
    const check = (point: Vector3, cut: () => number) => {
      if (!explained && !distance) return;
      if (!to.tree.closestPointToPoint(moved.copy(point).add(step), hit)) throw new Error("Could not measure a surface.");
      samples++;
      gap = Math.max(gap, hit.distance);
      if (hit.distance > noise && explained)
        explained = hit.distance <= 1.1 * Math.max(cut(), to.facets.cutOf(to.index, hit.faceIndex)) + noise;
    };
    const point = new Vector3(), corner = new Vector3(), { positions } = from.part;
    const sides = new Map<number, { wrong: number; right: number }>(); // of the corners at each curve
    let curved = 0, same = 0; // corners of curves, and those that the other mesh has too
    for (const i of from.places) {
      check(point.fromArray(positions, 3 * i), () => from.facets.cutAt(i));
      if (!explained) continue;
      if (from.facets.cutAt(i)) {
        curved++;
        if (hit.distance <= noise && [0, 1, 2].some((k) => corner.fromArray(to.part.positions, 3 * to.index[3 * hit.faceIndex + k]).distanceTo(moved) <= noise)) same++;
      }
      const near = hit.distance <= noise ? { curve: to.facets.curveOf(hit.faceIndex), right: true } : to.facets.beside(to.index, hit.faceIndex, moved.sub(hit.point));
      if (!near) continue;
      const side = sides.get(near.curve) ?? { wrong: 0, right: 0 };
      side[near.right ? "right" : "wrong"]++;
      sides.set(near.curve, side);
    }
    kept = Math.min(kept, same / (curved || Infinity));
    if ([...sides.values()].some(({ wrong, right }) => wrong >= 6 && wrong > 10 * right)) explained = false;
    spread(from.part, points, (at, t) => check(at, () => from.facets.cutOf(from.part.index, t)));
  }
  // Other settings change nearly every curve. If most corners of the curves are still there, it is the
  // same export of a part that was edited elsewhere.
  if (kept > 0.85) explained = false;
  // The same triangles with other corners are no other facets. Something moved the corners.
  if (explained && a.index.length === b.index.length) {
    const [p, q] = [one.corner, two.corner];
    explained = a.index.some((corner, i) => p[corner] !== q[b.index[i]]);
  }
  return { gap, explained, samples };
}
