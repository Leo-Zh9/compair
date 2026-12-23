import { BufferAttribute, BufferGeometry } from "three";
import { CUT } from "../formats/cuts.ts";
import type { MeshData } from "../types.ts";

// One vertex per corner, so that each triangle has its own colour. Triangles that changed only in
// part are replaced by their pieces, which lie in the same plane and keep the same shading.
export function markedGeometry(source: BufferGeometry, { changedFaces, changedCuts }: MeshData) {
  if (!changedCuts) return { geometry: source.index ? source.toNonIndexed() : source, hot: changedFaces! };
  const index = source.index?.array, faces = changedFaces!.length, rows = changedCuts.length / CUT;
  const cut = new Set<number>();
  for (let r = 0; r < rows; r++) cut.add(changedCuts[r * CUT]);
  const hot = new Uint8Array(faces - cut.size + rows);
  const geometry = new BufferGeometry();
  for (const name of ["position", "normal"]) {
    const from = source.getAttribute(name).array, to = new Float32Array(9 * hot.length);
    const at = (face: number, k: number) => 3 * (index ? index[3 * face + k] : 3 * face + k);
    let n = 0;
    for (let i = 0; i < faces; i++) {
      if (cut.has(i)) continue;
      hot[n] = changedFaces![i];
      for (let k = 0; k < 9; k++) to[9 * n + k] = from[at(i, Math.floor(k / 3)) + (k % 3)];
      n++;
    }
    for (let r = 0; r < changedCuts.length; r += CUT, n++) {
      const face = changedCuts[r], [a, b, c] = [at(face, 0), at(face, 1), at(face, 2)];
      hot[n] = changedCuts[r + 1];
      for (let k = 0; k < 3; k++) {
        const u = changedCuts[r + 2 + 2 * k], v = changedCuts[r + 3 + 2 * k];
        for (let j = 0; j < 3; j++) to[9 * n + 3 * k + j] = u * from[a + j] + v * from[b + j] + (1 - u - v) * from[c + j];
      }
    }
    geometry.setAttribute(name, new BufferAttribute(to, 3));
  }
  return { geometry, hot };
}
