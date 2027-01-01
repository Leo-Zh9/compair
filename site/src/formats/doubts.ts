import { Box3, BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { nearestOn } from "../approx/nearest.ts";
import type { Parsed, ParsedPart } from "../approx/diff.ts";
import { units, type Settings, type Unit } from "./settings.ts";

const box = (parts: ParsedPart[]) => parts.reduce((all, p) => all.union(new Box3().setFromArray(p.positions)), new Box3());
const sides = (b: Box3) => b.getSize(new Vector3()).toArray().sort((x, y) => x - y);
const near = (x: number, y: number, by: number) => y > 0 && Math.abs(x / y - 1) < by;

// How much larger one unit is than another: 10, 25.4, 1000 and so on.
const factors = [...new Set(Object.values(units).flatMap((u) => Object.values(units).map((v) => u / v)))].filter((f) => f > 1)
  .map((f) => Number(f.toPrecision(4)));

// An edit seldom changes all three sides, so two are enough to see that a file was read in another unit. But a unit
// leaves no side as it was: a plate that is ten times as wide and as thick as before is an edit.
function unitFactor(small: number[], large: number[]) {
  const kept = small.some((side) => large.some((other) => near(other, side, 0.01)));
  return factors.find((f) => small.filter((side, i) => near(large[i], side * f, 0.002)).length > (kept ? 2 : 1));
}

function area(p: ParsedPart) {
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  const sums = new Float64Array(p.index.length / 3 + 1); // up to and without each triangle
  for (let i = 0; i < p.index.length; i += 3) {
    [a, b, c].forEach((v, k) => v.fromArray(p.positions, 3 * p.index[i + k]));
    sums[i / 3 + 1] = sums[i / 3] + b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return sums;
}

// How much a model of several parts grew or shrank as a whole, when its sides and its surface say the same. One part
// alone may well have been edited like that.
function proportional(a: Parsed, b: Parsed, old: number[], now: number[]) {
  const surface = (parts: ParsedPart[]) => parts.reduce((sum, p) => sum + area(p).at(-1)!, 0);
  const by = now[2] / old[2], slack = Math.abs(by - 1) / 20;
  if (a.parts.length < 2 || a.parts.length !== b.parts.length || !(slack > 0.0001) || !now.every((side, i) => near(side, old[i] * by, slack))) return;
  if (!near(Math.sqrt(surface(b.parts) / surface(a.parts)), by, slack)) return;
  return `${Number((100 * Math.abs(by - 1)).toPrecision(3))}% ${by > 1 ? "larger" : "smaller"}`;
}

// Points spread evenly over the surface.
function points(p: ParsedPart, sums: Float64Array, n = 400) {
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  let t = 0;
  return Array.from({ length: n }, (_, i) => {
    while (t < sums.length - 2 && sums[t + 1] < ((i + 0.5) / n) * sums.at(-1)!) t++;
    [a, b, c].forEach((v, k) => v.fromArray(p.positions, 3 * p.index[3 * t + k]));
    const r = Math.sqrt((i * 0.754877666) % 1), s = (i * 0.569840291) % 1;
    const at = a.clone().multiplyScalar(1 - r).addScaledVector(b, r * (1 - s)).addScaledVector(c, r * s);
    return { at, faces: b.sub(a).cross(c.sub(a)).normalize().toArray().map((n) => Math.round(5 * n) + 0).join() };
  });
}

function tree(p: ParsedPart) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(p.positions, 3));
  g.setIndex(new BufferAttribute(p.index, 1));
  const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
  return nearestOn(new MeshBVH(g, options));
}

// The largest share of one surface that lies on the other, with the two laid on each other at the origin, at the
// centre and at each corner of their boxes. An edit leaves at least one of these places alone.
function shared(a: ParsedPart, b: ParsedPart, areas: Float64Array[]) {
  const [from, to] = [box([a]), box([b])],
    tolerance = Math.max(sides(from)[2], sides(to)[2]) / 500;
  const place = (of: Box3, [x, y, z]: number[]) => new Vector3(x, y, z).multiply(of.getSize(new Vector3())).add(of.min);
  const corners = [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => [x, y, z])));
  const shifts = [new Vector3(), ...[[0.5, 0.5, 0.5], ...corners].map((at) => place(to, at).sub(place(from, at)))];
  const v = new Vector3(),
    hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  let most = 0;
  for (const [part, other, area, sign] of [[a, b, areas[0], 1], [b, a, areas[1], -1]] as const) {
    const search = tree(other),
      probe = points(part, area);
    for (const shift of shifts) {
      const on = probe.filter((q) => {
        const found = search(v.copy(q.at).addScaledVector(shift, sign), hit, 0, tolerance);
        return found && found.distance <= tolerance;
      });
      // Any two flat faces can be laid on each other, so those that face the most common way do not count.
      const ways = new Map<string, number>();
      for (const { faces } of on) ways.set(faces, (ways.get(faces) ?? 0) + 1);
      most = Math.max(most, (on.length - Math.max(0, ...ways.values())) / probe.length);
    }
  }
  return most;
}

// A hint when the numbers point to a mistake and not to an edit. Two versions of a part nearly always agree in one
// side of their box. In 562 real pairs of STL files this speaks up 4 times, mostly for parts designed anew, and in
// 95 of 143 pairs of unrelated parts.
export function doubt(a: Parsed, b: Parsed): { text: string; larger?: "base" | "head"; times?: number } | undefined {
  const [old, now] = [a, b].map(({ parts }) => sides(box(parts)));
  const larger = unitFactor(old, now),
    smaller = unitFactor(now, old);
  if (larger || smaller) return {
    text: `The ${larger ? "new" : "old"} file is ${larger ?? smaller} times as large as the other one. Check the units.`,
    larger: larger ? "head" : "base", times: larger ?? smaller,
  };
  const growth = proportional(a, b, old, now);
  if (growth) return { text: `The whole model is ${growth} in every direction, as after a change of scale.` };
  if (a.parts.length !== 1 || b.parts.length !== 1 || old.some((side) => now.some((other) => near(other, side, 0.01)))) return;
  const areas = [area(a.parts[0]), area(b.parts[0])];
  if (near(areas[1].at(-1)!, areas[0].at(-1)!, 0.2) || shared(a.parts[0], b.parts[0], areas) >= 0.1) return;
  return { text: "These two parts have little in common. Check that they are two versions of the same part." };
}

// The one unit to change so that both files have the same size. The smaller file comes first. `free` are the files
// that do not state a unit themselves.
export function fittingUnit(larger: "base" | "head", times: number, settings: Settings, free: { base: boolean; head: boolean }) {
  const smaller = larger === "head" ? "base" : "head";
  for (const [side, by] of [[smaller, times], [larger, 1 / times]] as const) {
    const unit = (Object.keys(units) as Unit[]).find((u) => near(units[u], units[settings[side]] * by, 0.002));
    if (free[side] && unit) return { side, unit };
  }
}
