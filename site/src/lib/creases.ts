import { BufferAttribute, BufferGeometry } from "three";

// The same lines as the EdgesGeometry of three.js, in the same order, found several times faster:
// corners and edges are looked up by number, not by text. A triangle that is there twice counts once,
// because some files hold a surface twice, and its flat faces would be covered in lines.
export function creases(source: BufferGeometry, degrees: number): BufferGeometry {
  const at = source.getAttribute("position").array, index = source.index?.array;
  const corners = index ? index.length : at.length / 3, limit = Math.cos((Math.PI / 180) * degrees);

  // Corners at the same place, to 0.0001, have the same number.
  const points = at.length / 3, place = new Int32Array(points), grid = new Float64Array(at.length);
  for (let i = 0; i < at.length; i++) grid[i] = Math.round(at[i] * 1e4);
  const mask = 2 ** Math.ceil(Math.log2(2 * points + 2)) - 1, slots = new Int32Array(mask + 1).fill(-1);
  for (let i = 0; i < points; i++) {
    const x = grid[3 * i], y = grid[3 * i + 1], z = grid[3 * i + 2];
    let slot = mix(Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (let p; (p = slots[slot]) >= 0 && (grid[3 * p] !== x || grid[3 * p + 1] !== y || grid[3 * p + 2] !== z);) slot = (slot + 1) & mask;
    if (slots[slot] < 0) slots[slot] = i;
    place[i] = slots[slot];
  }

  // Each edge waits for the triangle on its other side, which goes along it the other way.
  const edgeMask = 2 ** Math.ceil(Math.log2(2 * corners + 2)) - 1, edges = new Int32Array(edgeMask + 1).fill(-1);
  const from = new Int32Array(corners), to = new Int32Array(corners), waits = new Uint8Array(corners), normals = new Float64Array(3 * corners);
  let count = 0;
  const find = (a: number, b: number) => {
    let slot = mix(Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & edgeMask;
    for (let e; (e = edges[slot]) >= 0 && (place[from[e]] !== a || place[to[e]] !== b);) slot = (slot + 1) & edgeMask;
    return slot;
  };
  // Whether the same triangle, from any of its corners, came before
  const seen = new Int32Array(edgeMask + 1).fill(-1), turned = new Int32Array(corners);
  const repeats = (i: number, a: number, b: number, c: number) => {
    const [x, y, z] = a < b && a < c ? [a, b, c] : b < c ? [b, c, a] : [c, a, b];
    let slot = mix(Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & edgeMask;
    for (let t; (t = seen[slot]) >= 0; slot = (slot + 1) & edgeMask) if (turned[t] === x && turned[t + 1] === y && turned[t + 2] === z) return true;
    seen[slot] = i;
    turned[i] = x; turned[i + 1] = y; turned[i + 2] = z;
    return false;
  };
  const lines: number[] = [];
  const line = (a: number, b: number) => lines.push(at[3 * a], at[3 * a + 1], at[3 * a + 2], at[3 * b], at[3 * b + 1], at[3 * b + 2]);
  const corner = [0, 0, 0];
  for (let i = 0; i < corners; i += 3) {
    for (let k = 0; k < 3; k++) corner[k] = index ? index[i + k] : i + k;
    const [a, b, c] = corner;
    if (place[a] === place[b] || place[b] === place[c] || place[c] === place[a]) continue;
    if (repeats(i, place[a], place[b], place[c])) continue;
    const ux = at[3 * c] - at[3 * b], uy = at[3 * c + 1] - at[3 * b + 1], uz = at[3 * c + 2] - at[3 * b + 2];
    const vx = at[3 * a] - at[3 * b], vy = at[3 * a + 1] - at[3 * b + 1], vz = at[3 * a + 2] - at[3 * b + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const squared = nx * nx + ny * ny + nz * nz, scale = squared > 0 ? 1 / Math.sqrt(squared) : 0;
    nx *= scale; ny *= scale; nz *= scale;
    for (let k = 0; k < 3; k++) {
      const p = corner[k], q = corner[(k + 1) % 3], other = edges[find(place[q], place[p])];
      if (other >= 0 && waits[other]) {
        if (nx * normals[3 * other] + ny * normals[3 * other + 1] + nz * normals[3 * other + 2] <= limit) line(p, q);
        waits[other] = 0;
        continue;
      }
      const slot = find(place[p], place[q]);
      if (edges[slot] >= 0) continue;
      edges[slot] = count;
      from[count] = p;
      to[count] = q;
      waits[count] = 1;
      normals.set([nx, ny, nz], 3 * count++);
    }
  }
  for (let e = 0; e < count; e++) if (waits[e]) line(from[e], to[e]);
  return new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(lines), 3));
}

function mix(h: number) {
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return h ^ (h >>> 16);
}
