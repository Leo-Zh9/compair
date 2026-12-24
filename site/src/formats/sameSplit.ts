import type { ParsedPart } from "../approx/diff.ts";
import { join } from "./parts.ts";

const NEAR = 0.15; // mm, how far apart the centers of a surface can be in the two files

// The center and the area of each surface of these parts.
function surfacesOf(parts: ParsedPart[]) {
  return parts.flatMap(({ positions: p, index, painted = [] }, part) => {
    let at = 0;
    return painted.map(({ indices }) => {
      const center = [0, 0, 0], end = at + indices;
      let area = 0;
      for (; at < end; at += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => 3 * index[at + k]);
        const [u, v] = [b, c].map((to) => [0, 1, 2].map((k) => p[to + k] - p[a + k]));
        const size = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
        for (let k = 0; k < 3; k++) center[k] += (size * (p[a + k] + p[b + k] + p[c + k])) / 3;
        area += size;
      }
      return { part, center: center.map((x) => x / area), area };
    });
  });
}

// Two files can sort the same loose surfaces into other parts. A part that shares surfaces with several parts of the
// other file is joined with the others that do, so what is left has the same parts in both files and only an edit
// can make a difference.
export function sameSplit(sides: [ParsedPart[], ParsedPart[]]): [ParsedPart[], ParsedPart[]] {
  const [old, now] = sides.map(surfacesOf), cells = new Map<string, typeof now>();
  for (const face of now) {
    const key = face.center.map((x) => Math.floor(x / NEAR)).join();
    cells.set(key, [...(cells.get(key) ?? []), face]);
  }
  const found = new Map<(typeof now)[number], typeof old>();
  const partners = old.map((face) => {
    const [x, y, z] = face.center.map((v) => Math.floor(v / NEAR)), same: typeof now = [];
    const apart = (other: typeof face) => Math.hypot(...face.center.map((v, n) => v - other.center[n]));
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) for (let k = z - 1; k <= z + 1; k++)
      for (const other of cells.get([i, j, k].join()) ?? [])
        if (apart(other) <= NEAR && Math.abs(face.area - other.area) <= 0.01 * face.area) same.push(other);
    for (const other of same) found.set(other, [...(found.get(other) ?? []), face]);
    return same.sort((one, two) => apart(one) - apart(two));
  });
  // Where one part stands on another, two surfaces lie on each other. That says nothing about two whole parts, but
  // a surface that is a part of its own goes to one of them.
  const shared = new Map<string, number>(), taken = new Set<(typeof now)[number]>();
  const single = (side: number, part: number) => sides[side][part].painted!.length === 1;
  old.forEach(({ part }, i) => {
    const sure = partners[i].length === 1 && found.get(partners[i][0])!.length === 1;
    const other = partners[i].find((face) => !taken.has(face) && (sure || single(0, part) || single(1, face.part)));
    if (!other) return;
    taken.add(other);
    const key = part + "," + other.part;
    shared.set(key, (shared.get(key) ?? 0) + 1);
  });
  const up = sides.flat().map((_, i) => i), first = (i: number): number => (up[i] === i ? i : (up[i] = first(up[i])));
  for (const [key, n] of shared) {
    const [i, j] = key.split(",").map(Number);
    // One or two surfaces can be the same by chance, where a new part takes the place of an end of another.
    if (n > 2 || 2 * n > Math.min(sides[0][i].painted!.length, sides[1][j].painted!.length)) up[first(sides[0].length + j)] = first(i);
  }
  type Group = { parts: [number[], number[]]; left: [number, number] }; // the parts of both files, and how many surfaces have no partner
  const groups = new Map<number, Group>();
  sides.forEach((parts, side) => parts.forEach((_, i) => {
    const key = first(side * sides[0].length + i);
    if (!groups.has(key)) groups.set(key, { parts: [[], []], left: [0, 0] });
    groups.get(key)!.parts[side].push(i);
  }));
  old.forEach(({ part }, i) => partners[i].length || groups.get(first(part))!.left[0]++);
  for (const face of now) if (!found.has(face)) groups.get(first(sides[0].length + face.part))!.left[1]++;
  // An edited part has no partner where the other file has it inside a larger one.
  const larger = [...groups.values()].filter(({ parts: [before, after] }) => Math.min(before.length, after.length) > 0 && before.length + after.length > 2);
  for (const [key, { parts }] of groups) {
    const side = parts[0].length ? 0 : 1, whole = larger.filter(({ left }) => left[1 - side]).sort((one, two) => two.left[1 - side] - one.left[1 - side])[0];
    if (parts[1 - side].length || !whole) continue;
    whole.parts[side].push(...parts[side]);
    groups.delete(key);
  }
  const joined: [ParsedPart[], ParsedPart[]] = [[], []];
  for (const { parts } of groups.values()) {
    const both = parts.map((list, side) => list.map((i) => sides[side][i]));
    const whole = both.find((list) => list.length === 1)?.[0]; // has the name for all of it
    both.forEach((list, side) => {
      if (list.length > 1) joined[side].push({ ...join(list), ...(whole ? { name: whole.name, node: whole.node, unnamed: whole.unnamed, path: whole.path } : { name: "", node: "", unnamed: true, path: ["unnamed"] }) });
      else joined[side].push(...list);
    });
  }
  return joined;
}
