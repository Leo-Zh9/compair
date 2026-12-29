import type { Coordinates } from "../approx/precision.ts";
import { count, leftOut } from "./remarks.ts";

// A volume of a slicer project that is no body: the object that it belongs to, and its triangles in there.
export type Helper = { owner: string; positions: Coordinates; index: Uint32Array };
export type Helpers = Map<string, Helper[]>;

// A slicer writes the last digits anew when it saves.
const near = (a: ArrayLike<number>, b: ArrayLike<number>, by: number) =>
  a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= by);
const same = (a: Helper, b: Helper) => a.owner === b.owner && near(a.positions, b.positions, 0.01) && near(a.index, b.index, 0);

// How many there are and how many differ. Where the object stands on the plate makes no difference.
export function compareHelpers(base: Helpers = new Map(), head: Helpers = new Map()) {
  const counts: [string, number][] = [],
    differing: string[] = [];
  for (const noun of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const left = [...(base.get(noun) ?? [])],
      now = head.get(noun) ?? [],
      all = Math.max(left.length, now.length);
    let kept = 0;
    for (const helper of now) {
      const i = left.findIndex((old) => same(old, helper));
      if (i < 0) continue;
      left.splice(i, 1);
      kept++;
    }
    counts.push([noun, all]);
    if (all > kept) differing.push(count(all - kept, noun) + (all - kept === 1 ? " differs" : " differ"));
  }
  return counts.length ? leftOut(counts, differing.length ? differing.join(", ") + "." : "") : undefined;
}

// What has no surface and is not measured, such as lines: by noun, then by what it says in words, how many pieces
// there are and their numbers in mm, one piece after the other.
export type Unmeasured = Map<string, Map<string, { count: number; values: number[] }>>;

export function piecesOf(all: Unmeasured, noun: string, words = "") {
  let kinds = all.get(noun);
  if (!kinds) all.set(noun, (kinds = new Map()));
  let pieces = kinds.get(words);
  if (!pieces) kinds.set(words, (pieces = { count: 0, values: [] }));
  return pieces;
}

export function addPiece(all: Unmeasured, noun: string, words = "", values: number[] = []) {
  const pieces = piecesOf(all, noun, words);
  pieces.count++;
  for (const value of values) pieces.values.push(value);
}

// Another export rounds its numbers anew: to a micrometer, or to the precision of a 32-bit number far from the origin.
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.001, 2e-7 * Math.abs(a)) || Object.is(a, b);
const weights = [1, 0.7548776662, 0.5698402909]; // so that pieces in one plane or on one line sort apart

// Whether each piece of one list has one of its own in the other, with every number near. A line can be written
// from either end.
function matched(a: number[], b: number[], count: number, either: boolean) {
  const width = a.length / count;
  const same = (i: number, j: number) => {
    for (let turn = 0; turn <= (either ? 3 : 0); turn += 3) {
      let k = 0;
      while (k < width && close(a[i * width + k], b[j * width + ((k + turn) % width)])) k++;
      if (k === width) return true;
    }
    return false;
  };
  let first = 0;
  while (first < count && same(first, first)) first++;
  if (first === count) return true; // most programs keep the order
  const sorted = (values: number[]) => {
    const key = new Float64Array(count);
    for (let i = 0; i < values.length; i++) key[(i / width) | 0] += weights[(i % width) % 3] * values[i] || 0;
    return { key, at: new Uint32Array(count).map((_, i) => i).sort((i, j) => key[i] - key[j]) };
  };
  const one = sorted(a), two = sorted(b), used = new Uint8Array(count);
  let from = 0;
  for (const i of one.at) {
    let reach = 0;
    for (let k = 0; k < width; k++) reach += Math.max(0.001, 2e-7 * Math.abs(a[i * width + k]) || 0);
    const low = one.key[i] - reach, high = one.key[i] + reach;
    while (from < count && (used[from] || two.key[two.at[from]] < low)) from++;
    let j = from;
    while (j < count && two.key[two.at[j]] <= high && (used[j] || !same(i, two.at[j]))) j++;
    if (j === count || two.key[two.at[j]] > high) return false;
    used[j] = 1;
  }
  return true;
}

export function compareUnmeasured(base: Unmeasured = new Map(), head: Unmeasured = new Map()) {
  const nouns = [...new Set([...base.keys(), ...head.keys()])].sort();
  const total = (all: Unmeasured, noun: string) => [...(all.get(noun)?.values() ?? [])].reduce((sum, { count }) => sum + count, 0);
  const differs = (noun: string) => {
    const old = base.get(noun), now = head.get(noun);
    return old?.size !== now?.size || [...old!].some(([words, { count, values }]) => {
      const other = now!.get(words);
      return other?.count !== count || !matched(values, other.values, count, noun === "line segment");
    });
  };
  const said = nouns.filter(differs).map((noun) => `The ${noun}s differ.`);
  const counts = nouns.map((noun): [string, number] => [noun, Math.max(total(base, noun), total(head, noun))]);
  return nouns.length ? leftOut(counts, said.join(" ")) : undefined;
}
