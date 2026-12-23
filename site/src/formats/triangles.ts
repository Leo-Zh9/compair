import type { Parsed, ParsedPart } from "../approx/diff.ts";

const bits = new Float32Array(1),
  word = new Int32Array(bits.buffer);

// The triangles of a part. `first` is the corner that each one starts with, so that a, b, c and
// b, c, a are one triangle, but a, c, b is another: it faces the other way.
function triangles({ positions, index }: ParsedPart) {
  const count = index.length / 3,
    first = new Uint8Array(count),
    hash = new Uint32Array(count);
  const corner = (t: number, i: number) => 3 * index[3 * t + (i % 3)];
  const at = (t: number, i: number) => positions[corner(t, first[t] + Math.floor(i / 3)) + (i % 3)];
  for (let t = 0; t < count; t++) {
    for (const other of [1, 2])
      for (let i = 0; i < 9; i++) {
        const difference = positions[corner(t, other + Math.floor(i / 3)) + (i % 3)] - at(t, i);
        if (difference < 0) first[t] = other;
        if (difference) break;
      }
    for (let i = 0; i < 9; i++) {
      bits[0] = at(t, i) + 0; // -0 and 0 are equal
      hash[t] = Math.imul(hash[t] ^ word[0], 0x9e3779b1);
      hash[t] ^= hash[t] >>> 15;
    }
  }
  return { count, hash, at };
}
type Triangles = ReturnType<typeof triangles>;

// Whether two parts have the same triangles, each as often, in any order.
function equal(a: Triangles, b: Triangles) {
  if (a.count !== b.count) return false;
  const same = (p: Triangles, s: number, q: Triangles, t: number) => {
    for (let i = 0; i < 9; i++) if (p.at(s, i) !== q.at(t, i)) return false;
    return true;
  };
  // An open hash table with one slot for each different triangle of a, and how often it is there.
  const size = 2 ** Math.ceil(Math.log2(2 * a.count)),
    slots = new Int32Array(size).fill(-1),
    left = new Int32Array(a.count);
  const slot = (from: Triangles, t: number) => {
    let i = from.hash[t] % size;
    while (slots[i] >= 0 && !(a.hash[slots[i]] === from.hash[t] && same(a, slots[i], from, t))) i = (i + 1) % size;
    return i;
  };
  for (let t = 0; t < a.count; t++) {
    const i = slot(a, t);
    if (slots[i] < 0) slots[i] = t;
    left[slots[i]]++;
  }
  for (let t = 0; t < b.count; t++) {
    const known = slots[slot(b, t)];
    if (known < 0 || !left[known]--) return false;
  }
  return true;
}

// Whether both files hold the same bodies in the same order, each with the same triangles, and nothing
// else that differs. Nothing is sampled or rounded. When in doubt, the answer is no.
export function sameTriangles(a: Parsed, b: Parsed) {
  return a.besides !== null && (a.besides ?? "") === (b.besides ?? "") && a.parts.length === b.parts.length &&
    a.parts.every((part, i) => equal(triangles(part), triangles(b.parts[i])));
}
