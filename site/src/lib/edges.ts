const GRID = 1e4; // corners in the same 0.1 µm count as one

/** The lines of three's EdgesGeometry, in the same order, from numbers instead of text: about five times as fast.
 * Keeps the edges where two triangles meet at more than `degrees`, and those with a triangle on one side only.
 * A triangle that is there twice counts once: some files hold a surface twice, and its flat faces would be covered in lines. */
export function sharpEdges(p: ArrayLike<number>, index: ArrayLike<number> | null, degrees: number): Float32Array {
  const limit = Math.cos((Math.PI / 180) * degrees), vertices = p.length / 3, corners = index?.length ?? vertices;
  const table = (n: number) => new Int32Array(2 ** Math.ceil(Math.log2(2 * n + 2)));

  // The first vertex at each place stands for all of them.
  const same = new Int32Array(vertices), places = table(vertices);
  const grid = Float64Array.from(p, (n) => Math.round(n * GRID));
  for (let v = 0; v < vertices; v++) {
    const x = grid[3 * v], y = grid[3 * v + 1], z = grid[3 * v + 2];
    let at = Math.imul(Math.imul(Math.imul(x, 73856093) ^ y, 19349663) ^ z, 83492791);
    for (at ^= at >>> 15; ; at++) {
      const w = places[(at &= places.length - 1)] - 1;
      if (w < 0) places[at] = v + 1;
      else if (grid[3 * w] !== x || grid[3 * w + 1] !== y || grid[3 * w + 2] !== z) continue;
      same[v] = w < 0 ? v : w;
      break;
    }
  }

  // Each edge waits for the triangle on its other side, which runs along it the other way.
  const from = new Int32Array(corners), to = new Int32Array(corners), first = new Int32Array(corners), normals = new Float64Array(corners);
  const waiting = new Uint8Array(corners), edges = table(corners);
  const find = (a: number, b: number) => {
    let at = Math.imul(Math.imul(a, 73856093) ^ b, 19349663);
    for (at ^= at >>> 15; ; at++) {
      const e = edges[(at &= edges.length - 1)] - 1;
      if (e < 0 || (same[from[e]] === a && same[to[e]] === b)) return at;
    }
  };
  // Whether the same triangle came before, from any of its corners
  const seen = table(corners), turned = new Int32Array(corners);
  const repeats = (i: number, a: number, b: number, c: number) => {
    const [x, y, z] = a < b && a < c ? [a, b, c] : b < c ? [b, c, a] : [c, a, b];
    let at = Math.imul(Math.imul(Math.imul(x, 73856093) ^ y, 19349663) ^ z, 83492791);
    for (at ^= at >>> 15; ; at++) {
      const t = seen[(at &= seen.length - 1)] - 1;
      if (t < 0) break;
      if (turned[t] === x && turned[t + 1] === y && turned[t + 2] === z) return true;
    }
    seen[at] = i + 1;
    turned[i] = x; turned[i + 1] = y; turned[i + 2] = z;
    return false;
  };
  const lines: number[] = [];
  const line = (a: number, b: number) => lines.push(p[3 * a], p[3 * a + 1], p[3 * a + 2], p[3 * b], p[3 * b + 1], p[3 * b + 2]);
  let count = 0;
  for (let i = 0; i < corners; i += 3) {
    const a = index ? index[i] : i, b = index ? index[i + 1] : i + 1, c = index ? index[i + 2] : i + 2;
    if (same[a] === same[b] || same[b] === same[c] || same[c] === same[a]) continue;
    if (repeats(i, same[a], same[b], same[c])) continue;
    const bx = p[3 * b], by = p[3 * b + 1], bz = p[3 * b + 2];
    const ux = p[3 * c] - bx, uy = p[3 * c + 1] - by, uz = p[3 * c + 2] - bz, vx = p[3 * a] - bx, vy = p[3 * a + 1] - by, vz = p[3 * a + 2] - bz;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const square = nx * nx + ny * ny + nz * nz, scale = square > 0 ? 1 / Math.sqrt(square) : 0;
    nx *= scale; ny *= scale; nz *= scale;
    normals[i] = nx; normals[i + 1] = ny; normals[i + 2] = nz;
    for (let j = 0; j < 3; j++) {
      const s = j === 0 ? a : j === 1 ? b : c, t = j === 0 ? b : j === 1 ? c : a;
      const other = edges[find(same[t], same[s])] - 1;
      if (other >= 0 && waiting[other]) {
        const n = first[other];
        if (nx * normals[n] + ny * normals[n + 1] + nz * normals[n + 2] <= limit) line(s, t);
        waiting[other] = 0;
        continue;
      }
      const at = find(same[s], same[t]);
      if (edges[at]) continue;
      from[count] = s; to[count] = t; first[count] = i; waiting[count] = 1;
      edges[at] = ++count;
    }
  }
  for (let e = 0; e < count; e++) if (waiting[e]) line(from[e], to[e]);
  return new Float32Array(lines);
}
