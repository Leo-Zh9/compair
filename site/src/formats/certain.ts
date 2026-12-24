import { Box3, Quaternion, Vector3 } from "three";
import type { ParsedPart } from "../approx/diff.ts";
import { parallel, side, SLACK } from "./remeshed.ts";
import { changedRounds, EXACT, roundsOf, type Resized, type Round } from "./rounds.ts";
import { allTriangles, areaOf, ownTriangles } from "./spread.ts";

// Small edits that nothing but an edit can explain, in a part that is laid on its new version: a flat face that lies
// side by side with where it was, and a round face with another radius or axis. Triangles follow a flat face
// exactly, and the corners of a round face give its radius, whatever facets an export makes.

type Side = ReturnType<typeof side>;

const LEAST = 0.008; // mm, below this it can be rounding
const LIMIT = 200000; // triangles, to keep the wait short
// Places in a triangle: the middle, then near the corners and the edges, for a face of which only a strip is new.
const PLACES = [[1 / 3, 1 / 3, 1 / 3], ...[0, 1, 2].flatMap((k) => [[0.94, 0.03, 0.03], [0.04, 0.48, 0.48]].map((w) => [0, 1, 2].map((i) => w[(i + k) % 3])))];

export type RoundFaces = { hollow: boolean; before: number; after: number; count: number; distance?: number }; // diameters in mm
export type Certain = { mm: number; faces: [Uint8Array, Uint8Array]; round_faces?: RoundFaces[]; other_changes?: true };

// Some programs write corners only to one or two decimals. That moves a face by up to half of the last one. An edit
// along one axis leaves the others where they are.
function decimals(a: ParsedPart, b: ParsedPart) {
  const off = ({ positions }: ParsedPart, last: number) =>
    positions.reduce((sum, v) => sum + (Math.abs(v / last - Math.round(v / last)) * last > 1e-4 + 1e-6 * Math.abs(v) ? 1 : 0), 0) / positions.length;
  const last = [0.1, 0.01].find((last) => { const [x, y] = [off(a, last), off(b, last)]; return Math.min(x, y) === 0 && Math.max(x, y) > 0.4; });
  return last ? Math.SQRT1_2 * last : 0;
}

// Equal holes are one entry. A hole in several pieces counts once.
function sizesOf(changed: Resized[]) {
  const found: RoundFaces[] = [], seen: Round[] = [], near = (x = 0, y = 0) => Math.abs(x - y) < 0.011, round = (n: number) => Math.round(100 * n) / 100;
  for (const { before, after, mm } of changed) {
    if (seen.some((other) => near(other.r, after.r) && other.hollow === after.hollow && [0, 1, 2].every((i) => near(other.along[i], after.along[i]) && near(other.c[i], after.c[i])))) continue;
    seen.push(after);
    const [old, now] = Math.abs(before.r - after.r) <= EXACT ? [after.r, after.r] : [before.r, after.r];
    const one = { hollow: after.hollow, before: round(2 * old), after: round(2 * now), count: 1, ...(old === now && { distance: round(mm) }) };
    const same = found.find((other) => other.hollow === one.hollow && near(other.before, one.before) && near(other.after, one.after) && near(other.distance, one.distance) && (other.distance === undefined) === (one.distance === undefined));
    if (same) same.count++;
    else found.push(one);
  }
  return found;
}

const [p, q, r] = [new Vector3(), new Vector3(), new Vector3()];
function normalOf({ positions, index }: ParsedPart, t: number, normal: Vector3) {
  [p, q, r].forEach((v, k) => v.fromArray(positions, 3 * index[3 * t + k]));
  return normal.crossVectors(q.sub(p), r.sub(p)).normalize();
}

// The smallest height of a triangle.
function narrow({ positions, index }: ParsedPart, t: number) {
  const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromArray(positions, 3 * index[3 * t + k]));
  const longest = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
  return b.sub(a).cross(c.sub(a)).length() / longest;
}

// Ours are the triangles that were made here: their corners always lie on the surface, and flat faces are known.
// The marks are the triangles that differ by more than the threshold.
export function certain(a: ParsedPart, b: ParsedPart, offset: number[], moved: boolean, ours: [boolean, boolean], marks: (Uint8Array | undefined)[]): Certain | undefined {
  if ((a.index.length + b.index.length) / 3 > LIMIT) return;
  const least = LEAST + (ours[0] && ours[1] ? 0 : decimals(a, b));
  const noise = 0.0002, sides = [side(a, noise), side(b, noise)], round = [roundsOf(a), roundsOf(b)];
  const at = (offset: number[]) => changesAt(sides, round, offset, moved, ours, least);
  let found = at(offset);
  if (!found.mm) return;
  // The whole part can also be a little further than the threshold tells. That is no change of its shape, so what
  // counts is where less of it differs.
  const way = wayOf(a, b, offset, found.rounds);
  if (way) {
    const there = at(offset.map((v, i) => v + way[i]));
    if (there.area < found.area) found = there;
    if (!found.mm) return;
  }
  // The best place has half of an edit on each side, so that counts as well.
  if (onlyTurned(sides, offset, (part) => !changesAt([side(part, noise), sides[1]], [roundsOf(part), round[1]], [0, 0, 0], false, ours, least / 2).mm, least)) return;
  const { mm, faces, rounds, flats } = found;
  // The exact faces of two STEP files say more about sizes than the triangles.
  const sized = ours[0] && ours[1] ? [] : rounds.filter(({ sized, after }) => sized && after.full);
  if (!sized.length) return { mm, faces };
  // Beside a wider hole, the flat faces that it goes through differ as well. Anything else is another change.
  const other = flats || sized.length < rounds.length || sides.some((from, i) => {
    const near = new Set(sized.flatMap(({ before, after }) => (i ? after : before).triangles.flatMap((t) => [0, 1, 2].map((k) => from.facets.corner[from.part.index[3 * t + k]]))));
    return marks[i]?.some((marked, t) => marked && ![0, 1, 2].some((k) => near.has(from.facets.corner[from.part.index[3 * t + k]])));
  });
  return { mm, faces, round_faces: sizesOf(sized), ...(other && { other_changes: true }) };
}

// How far the whole part went: as far as both ends of it did, or as the round faces that kept their size.
function wayOf(a: ParsedPart, b: ParsedPart, offset: number[], rounds: Resized[]) {
  const [old, now] = [a, b].map((part) => new Box3().setFromArray(part.positions)), kept = rounds.filter(({ before, after }) => Math.abs(before.r - after.r) <= EXACT);
  const way = [0, 1, 2].map((i) => {
    const [low, high] = [now.min, now.max].map((end, k) => end.getComponent(i) - (k ? old.max : old.min).getComponent(i) - offset[i]);
    return Math.abs(high - low) <= EXACT ? (low + high) / 2 : kept.map(({ way }) => way[i]).sort((x, y) => x - y)[kept.length >> 1] ?? 0;
  });
  return Math.hypot(...way) > 0.001 && Math.hypot(...way) < 0.5 ? way : undefined;
}

// Whether the whole part only lies a little differently, turned by a fraction of a degree. The best place is
// searched from where the part lies, step by step, and then everything has to fit there.
function onlyTurned([one, two]: Side[], offset: number[], unchanged: (part: ParsedPart) => boolean, least: number) {
  const { positions } = one.part, count = positions.length / 3, middle = new Box3().setFromArray(positions).getCenter(new Vector3());
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }, at = new Vector3(), normal = new Vector3(), arm = new Vector3(), to = { positions: two.part.positions, index: two.index } as ParsedPart;
  const turn = new Quaternion(), move = new Vector3().fromArray(offset), step = Math.max(1, Math.floor(count / 1500));
  const put = (i: number) => at.fromArray(positions, 3 * i).sub(middle).applyQuaternion(turn).add(middle).add(move);
  for (let round = 0; round < 8; round++) {
    const sums = Array.from({ length: 6 }, () => new Float64Array(7));
    for (let i = 0; i < count; i += step) {
      if (!two.tree.closestPointToPoint(put(i), hit) || hit.distance > 0.5) continue;
      normalOf(to, hit.faceIndex, normal);
      arm.subVectors(at, middle).sub(move).cross(normal);
      const row = [arm.x, arm.y, arm.z, normal.x, normal.y, normal.z, hit.point.sub(at).dot(normal)];
      for (let k = 0; k < 6; k++) for (let n = 0; n < 7; n++) sums[k][n] += row[k] * row[n];
    }
    const change = solve(sums);
    move.add(arm.fromArray(change, 3));
    turn.premultiply(new Quaternion(change[0] / 2, change[1] / 2, change[2] / 2, 1).normalize());
    if (Math.hypot(...change) < 1e-7) break;
  }
  // A place that is hardly another one explains nothing.
  const size = new Box3().setFromArray(positions).getSize(arm).length();
  if (turn.w < 0.999 || !(2 * Math.hypot(turn.x, turn.y, turn.z) * size > least)) return false;
  const placed = new Float32Array(positions.length);
  for (let i = 0; i < count; i++) put(i).toArray(placed, 3 * i);
  // A corner can be as far from the other mesh as that one cuts a curve short.
  const part = { ...one.part, positions: placed }, own = side(part, 0.0002);
  const fits = ([from, other]: Side[]) => {
    const { positions: p } = from.part, every = 3 * Math.max(1, Math.floor(p.length / 9000));
    for (let i = 0; i < p.length; i += every)
      if (!other.tree.closestPointToPoint(at.fromArray(p, i), hit) || (hit.distance > least && hit.distance > least + 1.1 * other.facets.cut(other.index, hit.faceIndex))) return false;
    return true;
  };
  return fits([own, two]) && fits([two, own]) && unchanged(part);
}

// Six equations with six unknowns. What nothing decides, as the turn of a round part about its axis, stays as it is.
function solve(rows: Float64Array[]) {
  const most = rows.reduce((sum, row, i) => Math.max(sum, row[i]), 0);
  rows.forEach((row, i) => { row[i] += 1e-9 * most + 1e-12; });
  for (let i = 0; i < 6; i++) for (let k = i + 1; k < 6; k++) {
    const share = rows[k][i] / rows[i][i];
    for (let n = i; n < 7; n++) rows[k][n] -= share * rows[i][n];
  }
  const out = [0, 0, 0, 0, 0, 0];
  for (let i = 5; i >= 0; i--) out[i] = (rows[i][6] - out.reduce((sum, v, n) => sum + (n > i ? v * rows[i][n] : 0), 0)) / rows[i][i];
  return out;
}

// What differs for certain when the old part is moved by an offset.
function changesAt([one, two]: Side[], [old, now]: Round[][], offset: number[], moved: boolean, ours: [boolean, boolean], least: number) {
  const shift = new Vector3().fromArray(offset), noise = 0.0002, a = one.part, b = two.part;
  const faces: Certain["faces"] = [new Uint8Array(a.index.length / 3), new Uint8Array(b.index.length / 3)];
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }, middle = new Vector3(), corner = new Vector3(), normal = new Vector3();
  const placeIn = ({ positions, index }: ParsedPart, t: number, weights: number[]) => {
    middle.set(0, 0, 0);
    for (let k = 0; k < 3; k++) middle.addScaledVector(corner.fromArray(positions, 3 * index[3 * t + k]), weights[k]);
    return middle;
  };
  const ways = [[one, two, shift, 0], [two, one, shift.clone().negate(), 1]] as const;

  // The middle of a wider hole is not on the old surface. Where it is, two round faces were only mistaken for each other.
  const rounds = changedRounds(old, now, offset, moved, least, ours).filter(({ before, after, mm }) =>
    ways.every(([from, to, step, i]) => {
      const round = i ? after : before, far = Math.min(mm, (round.to - round.from) / 3) / 2 - Math.max(before.cut, after.cut);
      return round.triangles.some((t) => to.tree.closestPointToPoint(placeIn(from.part, t, PLACES[0]).add(step), hit) && hit.distance >= far);
    }));
  let mm = Math.max(0, ...rounds.map((round) => round.mm));
  for (const { before, after } of rounds) [before, after].forEach(({ triangles }, i) => triangles.forEach((t) => { faces[i][t] = 1; }));

  const enough = moved ? Math.max(least, 1.5 * SLACK) : least, both = ours[0] && ours[1], parts: [number, number][] = [];
  const own = moved || shift.lengthSq() ? [allTriangles(a), allTriangles(b)] : ownTriangles(a, b);
  let flats = false;
  // Where all corners of a triangle are on the other surface, only its middle is worth a look. A place that is near
  // enough needs no exact distance.
  const known = ways.map(([from]) => new Float32Array(from.part.positions.length / 3).fill(-1));
  for (const [from, to, step, i] of ways) for (const t of own[i]) {
    if (faces[i][t]) continue;
    normalOf(from.part, t, normal);
    const loose = [0, 1, 2].some((k) => {
      const n = from.part.index[3 * t + k];
      if (known[i][n] < 0) known[i][n] = to.tree.closestPointToPoint(corner.fromArray(from.part.positions, 3 * n).add(step), hit, 0.9 * enough) ? hit.distance : 0;
      return known[i][n] >= 0.9 * enough;
    });
    const place = PLACES.findIndex((weights, n) => {
      if (n && !loose) return false;
      if (!to.tree.closestPointToPoint(placeIn(from.part, t, weights).add(step), hit, 0.9 * enough) || hit.distance < enough) return false;
      if (Math.abs(corner.subVectors(middle, hit.point).dot(normal)) < 0.999 * hit.distance) return false;
      const facet = from.facets.facets[t]; // these take long to find, and most parts need none
      // A facet of a curve can lie side by side with another one, but no further than they cut the curve short. A
      // sliver on a curve says nothing about that.
      const flat = (f: typeof facet) => (both ? f.flat : hit.distance > 1.1 * Math.max(f.out, f.in) + noise);
      if (!flat(facet) || (!both && Math.max(facet.out, facet.in) > 0 && narrow(from.part, t) < 10 * hit.distance)) return false;
      if (!to.facets.touching[to.facets.corner[to.index[3 * hit.faceIndex]]].some((f) => flat(f) && parallel(f.normal, normal))) return false;
      // Corners that a repair moved a little are not all equally far away.
      const away = [0, 1, 2].map((k) => Math.abs(corner.fromArray(from.part.positions, 3 * from.part.index[3 * t + k]).add(step).sub(hit.point).dot(normal)));
      const across = to.index.slice(3 * hit.faceIndex, 3 * hit.faceIndex + 3).reduce((most, i) => Math.max(most, Math.abs(Math.abs(corner.fromArray(to.part.positions, 3 * i).sub(middle).dot(normal)) - hit.distance)), 0);
      return Math.max(across, ...away.map((mm) => Math.abs(mm - hit.distance))) <= 0.05 * hit.distance + noise;
    });
    if (place < 0) continue;
    flats = true;
    mm = Math.max(mm, hit.distance);
    if (place) parts.push([i, t]);
    else faces[i][t] = 1;
  }
  // A large triangle of which only a strip changed is marked when nothing shows the place better.
  if (!faces.some((list) => list.includes(1))) for (const [i, t] of parts) faces[i][t] = 1;
  const area = areaOf(a, undefined, (t) => faces[0][t]) + areaOf(b, undefined, (t) => faces[1][t]);
  return { mm, faces, rounds, flats, area };
}
