import { maxParts } from "./limits.ts";
import { BufferGeometry, Matrix4, Mesh, Object3D, Vector3 } from "three";
import type { ParsedPart } from "../approx/diff.ts";

export function part(
  name: string,
  path: string[],
  positions: ArrayLike<number>,
  index: ArrayLike<number> | undefined,
  matrix: Matrix4,
  scale: number,
): ParsedPart {
  const p = new Float32Array(positions);
  const v = new Vector3();
  for (let i = 0; i < p.length; i += 3) v.fromArray(p, i).applyMatrix4(matrix).multiplyScalar(scale).toArray(p, i);
  const idx = index ? Uint32Array.from(index) : Uint32Array.from({ length: p.length / 3 }, (_, i) => i);
  if (matrix.determinant() < 0) for (let i = 0; i < idx.length; i += 3) [idx[i], idx[i + 1]] = [idx[i + 1], idx[i]];
  return { name, node: name, path: [...path, name], positions: p, index: idx };
}

export function fromGeometry(g: BufferGeometry, name: string, matrix: Matrix4, scale: number, path: string[] = []) {
  const a = g.getAttribute("position");
  if (!a) throw new Error("Missing mesh vertices.");
  const p = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) p.set([a.getX(i), a.getY(i), a.getZ(i)], 3 * i);
  return part(name, path, p, g.index?.array, matrix, scale);
}

export function fromScene(root: Object3D, scale: number) {
  const parts: ParsedPart[] = [];
  root.updateMatrixWorld(true);
  let vertices = 0;
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    if ("isSkinnedMesh" in o || "isInstancedMesh" in o || o.morphTargetInfluences?.length)
      throw new Error("Export static, uncompressed meshes first.");
    vertices += o.geometry.attributes.position.count;
    if (vertices > 6000000 || parts.length >= maxParts) throw new Error("The scene is too large.");
    const path: string[] = [];
    for (let node = o.parent; node && node !== root; node = node.parent) if (node.name) path.unshift(node.name);
    parts.push(fromGeometry(o.geometry, o.name || "Mesh", o.matrixWorld, scale, path));
  });
  return { parts };
}

export function numbers(value: string | undefined, n: number) {
  const v = value?.trim().split(/\s+/).map(Number);
  if (!value?.trim() || !v || v.length !== n || !v.every(Number.isFinite))
    throw new Error("Missing or invalid numeric value.");
  return v;
}
