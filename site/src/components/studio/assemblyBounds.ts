import { Box3, Matrix4 } from "three";
import type { MeshData, Scene, Side } from "@/types";

export function registrationInverse(registration: number[] | null): Matrix4 {
  const m = new Matrix4();
  if (registration) {
    const r = registration;
    m.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1).invert();
  }
  return m;
}

// The same mesh may occur hundreds of times in an assembly or be shared by
// multiple revisions. Scan its local vertices once per bounds calculation;
// transform the cached box for every occurrence exactly as before.
export function assemblyBounds(scenes: readonly Scene[]): Box3 {
  const bounds = new Box3();
  const localBoxes = new WeakMap<MeshData, Box3 | null>();
  const tmpBox = new Box3();
  const mat = new Matrix4();
  const worldMat = new Matrix4();

  for (const scene of scenes) {
    const regInv = registrationInverse(scene.registration);
    for (const side of ["base", "head"] as Side[]) {
      for (const o of scene[side]) {
        const mesh = scene.meshes[o.g];
        if (o.g < 0 || !mesh) continue;
        let local = localBoxes.get(mesh);
        if (local === undefined) {
          const pos = mesh.positions;
          local = null;
          if (pos.length >= 3) {
            let minX = Infinity, minY = Infinity, minZ = Infinity;
            let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
            for (let i = 0; i < pos.length; i += 3) {
              const x = pos[i], y = pos[i + 1], z = pos[i + 2];
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (z < minZ) minZ = z;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
              if (z > maxZ) maxZ = z;
            }
            local = new Box3();
            local.min.set(minX, minY, minZ);
            local.max.set(maxX, maxY, maxZ);
          }
          localBoxes.set(mesh, local);
        }
        if (!local) continue;
        const r = o.m;
        mat.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1);
        if (side === "head") worldMat.multiplyMatrices(regInv, mat);
        else worldMat.copy(mat);
        bounds.union(tmpBox.copy(local).applyMatrix4(worldMat));
      }
    }
  }

  if (bounds.isEmpty()) {
    bounds.min.set(-50, -50, -50);
    bounds.max.set(50, 50, 50);
  }
  return bounds;
}
