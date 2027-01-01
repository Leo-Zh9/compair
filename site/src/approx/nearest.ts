import type { Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";

export type Hit = { point: Vector3; distance: number; faceIndex: number };

// The point of a surface that is nearest to a point. The same steps and the same answer as tree.closestPointToPoint,
// which calls some functions and fills some objects for each box and each triangle. A comparison asks millions of
// times, and that took most of its time. It stops at the first point nearer than `enough`, and finds nothing from `most` on.
export function nearestOn(tree: MeshBVH) {
  const { roots, indirectBuffer: order } = MeshBVH.serialize(tree, { cloneBuffers: false }) as { roots: ArrayBuffer[]; indirectBuffer?: Uint32Array };
  const { index, attributes } = tree.geometry, corners = index!.array, p = attributes.position.array;
  // Eight numbers for each box: its two corners, then where the second box in it or its first triangle is. For a
  // box with triangles the last number holds how many there are, and a mark. The first box in a box follows it.
  const trees = roots.map((root) => ({ box: new Float32Array(root), u32: new Uint32Array(root), u16: new Uint16Array(root) }));
  // The tree rounds its boxes to 32 bits. In national coordinates that is up to half a meter, and a triangle can stand
  // out of its box. Wider boxes hold it again, also for who uses the tree itself.
  if (p instanceof Float64Array) {
    const wider = p.reduce((reach, v) => Math.max(reach, Math.abs(v)), 0) * 2 ** -22;
    for (const { box } of trees) for (let n = 0; n < box.length; n += 8) for (let k = 0; k < 3; k++) {
      box[n + k] -= wider;
      box[n + k + 3] += wider;
    }
  }
  const nodes = new Uint32Array(64), offs = new Float64Array(64); // boxes to look into later, and how far off they are

  return (point: Vector3, hit: Hit, enough = 0, most = Infinity): Hit | null => {
    const { x, y, z } = point, stop = enough * enough, limit = most * most;
    let least = Infinity, face = -1, hx = 0, hy = 0, hz = 0;
    search: for (const { box, u32, u16 } of trees) {
      const off = (n: number) => {
        const dx = Math.max(box[n], Math.min(box[n + 3], x)) - x, dy = Math.max(box[n + 1], Math.min(box[n + 4], y)) - y,
          dz = Math.max(box[n + 2], Math.min(box[n + 5], z)) - z;
        return dx * dx + dy * dy + dz * dz;
      };
      let waiting = 0, node = 0;
      for (;;) {
        // Go into the nearer box first, down to one with triangles.
        while (u16[2 * node + 15] !== 0xffff) {
          let first = node + 8, second = u32[node + 6], near = off(first), far = off(second);
          if (far < near) { // without an array, because this runs most of all
            const box = first, by = near;
            first = second;
            near = far;
            second = box;
            far = by;
          }
          nodes[waiting] = second;
          offs[waiting++] = far;
          if (!(near < least && near < limit)) {
            node = -1;
            break;
          }
          node = first;
        }
        if (node >= 0) for (let i = u32[node + 6], end = i + u16[2 * node + 14]; i < end; i++) {
          const t = order ? order[i] : i, a = 3 * corners[3 * t], b = 3 * corners[3 * t + 1], c = 3 * corners[3 * t + 2];
          const ax = p[a], ay = p[a + 1], az = p[a + 2], bx = p[b], by = p[b + 1], bz = p[b + 2], cx = p[c], cy = p[c + 1], cz = p[c + 2];
          // From here on it is Triangle.closestPointToPoint of three, step by step, so that the last digit is the same.
          const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
          const apx = x - ax, apy = y - ay, apz = z - az;
          const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
          let qx = ax, qy = ay, qz = az;
          if (!(d1 <= 0 && d2 <= 0)) {
            const bpx = x - bx, bpy = y - by, bpz = z - bz;
            const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz, vc = d1 * d4 - d3 * d2;
            if (d3 >= 0 && d4 <= d3) {
              qx = bx; qy = by; qz = bz;
            } else if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 - d3 > 0) {
              const v = d1 / (d1 - d3);
              qx = ax + abx * v; qy = ay + aby * v; qz = az + abz * v;
            } else {
              const cpx = x - cx, cpy = y - cy, cpz = z - cz;
              const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
              const vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
              if (d6 >= 0 && d5 <= d6) {
                qx = cx; qy = cy; qz = cz;
              } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
                const w = d2 / (d2 - d6);
                qx = ax + acx * w; qy = ay + acy * w; qz = az + acz * w;
              } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
                qx = bx + (cx - bx) * w; qy = by + (cy - by) * w; qz = bz + (cz - bz) * w;
              } else {
                const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
                qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
              }
            }
          }
          const dx = x - qx, dy = y - qy, dz = z - qz, d = dx * dx + dy * dy + dz * dz;
          if (d < least) {
            least = d; face = t; hx = qx; hy = qy; hz = qz;
          }
          if (d < stop) break search;
        }
        do {
          if (!waiting) continue search;
          node = nodes[--waiting];
        } while (!(offs[waiting] < least && offs[waiting] < limit));
      }
    }
    if (least === Infinity) return null;
    hit.point.set(hx, hy, hz);
    hit.distance = Math.sqrt(least);
    hit.faceIndex = face;
    return hit;
  };
}
