import { maxParts } from "./limits.ts";
import { BufferAttribute, BufferGeometry, Line, LineLoop, LineSegments, Matrix4, Mesh, Object3D, Points, SkinnedMesh, Vector3 } from "three";
import { compact } from "../approx/precision.ts";
import type { ParsedPart } from "../approx/diff.ts";
import type { Painted } from "./colors.ts";
import type { Look } from "./look.ts";
import { atRest } from "./bones.ts";
import { piecesOf, type Unmeasured } from "./helpers.ts";
import { instanceId } from "./shapes.ts";
import { Unsupported } from "./unsupported.ts";
import { unsupportedMorph } from "./unfold.ts";

export function part(
  name: string,
  path: string[],
  positions: ArrayLike<number>,
  index: ArrayLike<number> | undefined,
  matrix: Matrix4,
  scale: number,
  object: object = positions, // the same one for every copy
): ParsedPart {
  const p = new Float64Array(positions.length);
  const v = new Vector3();
  for (let i = 0; i < p.length; i += 3) v.fromArray(positions, i).applyMatrix4(matrix).multiplyScalar(scale).toArray(p, i);
  const idx = index ? Uint32Array.from(index) : Uint32Array.from({ length: p.length / 3 }, (_, i) => i);
  if (matrix.determinant() < 0) for (let i = 0; i < idx.length; i += 3) [idx[i], idx[i + 1]] = [idx[i + 1], idx[i]];
  return { name, node: name, path: [...path, name], positions: compact(p), index: idx, shape: instanceId(object, matrix) };
}

export function fromGeometry(g: BufferGeometry, name: string, matrix: Matrix4, scale: number, path: string[] = []) {
  const a = g.getAttribute("position");
  if (!a) throw new Error("Missing mesh vertices.");
  const p = new Float64Array(a.count * 3);
  for (let i = 0; i < a.count; i++) p.set([a.getX(i), a.getY(i), a.getZ(i)], 3 * i);
  return part(name, path, p, g.index?.array, matrix, scale, g);
}

// One part that holds the triangles of all the given ones.
export function join(parts: ParsedPart[]): ParsedPart {
  if (parts.length === 1) return parts[0];
  const ArrayType = parts.some((p) => p.positions instanceof Float64Array) ? Float64Array : Float32Array;
  const positions = new ArrayType(parts.reduce((sum, p) => sum + p.positions.length, 0));
  const index = new Uint32Array(parts.reduce((sum, p) => sum + p.index.length, 0));
  let vertex = 0,
    face = 0;
  for (const p of parts) {
    positions.set(p.positions, vertex);
    for (const i of p.index) index[face++] = i + vertex / 3;
    vertex += p.positions.length;
  }
  const undrawn = parts.reduce((sum, p) => sum + (p.undrawn ?? 0), 0);
  return { ...parts[0], positions, index, look: parts.flatMap((p) => p.look ?? []), shape: parts.map((p) => p.shape).join(";"), undrawn, ...(parts.some((p) => p.torn) && { torn: true }), painted: parts.every((p) => p.painted) ? parts.flatMap((p) => p.painted!) : undefined };
}

// glTF targets were checked against the source before loading. Keep their initial pose in double precision, with a
// separate geometry identity for each weight vector; shared base meshes remain unchanged. Bones move it after that.
function morphed(mesh: Mesh, cache: WeakMap<BufferGeometry, Map<string, BufferGeometry>>) {
  const g = mesh.geometry, weights = mesh.morphTargetInfluences;
  if (!weights?.length) return atRest(mesh);
  const deltas = g.morphAttributes.position, base = g.getAttribute("position");
  if (!g.morphTargetsRelative || !base || !deltas ||
      Object.keys(g.morphAttributes).some((key) => key !== "position") || deltas.length !== weights.length ||
      !weights.every(Number.isFinite) || deltas.some((a) => a.count !== base.count || a.itemSize !== 3))
    throw unsupportedMorph();
  for (const a of deltas)
    for (let i = 0; i < a.count; i++) if (!Number.isFinite(a.getX(i) + a.getY(i) + a.getZ(i))) throw new Error("Invalid glTF morph vertex.");
  if (g.index && (g.index.count % 3 || g.index.array.some((i) => !Number.isInteger(i) || i < 0 || i >= base.count)))
    throw new Error("Invalid glTF morph triangle.");
  if (!g.index && base.count % 3) throw new Error("Invalid glTF morph triangle.");
  if (mesh instanceof SkinnedMesh && mesh.skeleton) return atRest(mesh);
  const key = JSON.stringify(weights), poses = cache.get(g) ?? new Map<string, BufferGeometry>();
  cache.set(g, poses);
  const existing = poses.get(key);
  if (existing) return existing;
  const positions = new Float64Array(base.count * 3);
  for (let i = 0; i < base.count; i++) {
    for (let k = 0; k < 3; k++) {
      let value = base.getComponent(i, k);
      for (let t = 0; t < deltas.length; t++) value += deltas[t].getComponent(i, k) * weights[t];
      if (!Number.isFinite(value)) throw new Error("Invalid glTF morph vertex.");
      positions[i * 3 + k] = value;
    }
  }
  const posed = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex(g.index);
  poses.set(key, posed);
  return posed;
}

// The points of a point cloud, or both ends of each segment of a line.
function addWires(all: Unmeasured, o: Line | Points, scale: number) {
  const at = o.geometry.getAttribute("position"), index = o.geometry.index;
  const count = index?.count ?? at.count, v = new Vector3();
  const pieces = piecesOf(all, o instanceof Points ? "point" : "line segment");
  const add = (i: number) => {
    v.fromBufferAttribute(at, index ? index.getX(i) : i).applyMatrix4(o.matrixWorld).multiplyScalar(scale);
    pieces.values.push(v.x, v.y, v.z);
  };
  const segment = (i: number, j: number) => {
    add(i);
    add(j);
    pieces.count++;
  };
  if (o instanceof Points) for (let i = 0; i < count; i++, pieces.count++) add(i);
  else {
    for (let i = 0; i + 1 < count; i += o instanceof LineSegments ? 2 : 1) segment(i, i + 1);
    if (o instanceof LineLoop && count > 1) segment(count - 1, 0);
  }
}

// Meshes with the same owner make one part, which takes its name and place in the tree.
export function fromScene(root: Object3D, scale: number, owner = (mesh: Object3D) => mesh, look?: (mesh: Mesh) => Look, painted?: (mesh: Mesh) => Painted) {
  const parts = new Map<Object3D, ParsedPart[]>();
  root.updateMatrixWorld(true);
  let vertices = 0;
  const poses = new WeakMap<BufferGeometry, Map<string, BufferGeometry>>();
  const unmeasured: Unmeasured = new Map();
  const tooLarge = () => new Error("The scene is too large.");
  root.traverse((o) => {
    if (o instanceof Line || o instanceof Points) {
      vertices += o.geometry.index?.count ?? o.geometry.attributes.position.count;
      if (vertices > 6000000) throw tooLarge();
      addWires(unmeasured, o, scale);
    }
    if (!(o instanceof Mesh)) return;
    if ("isInstancedMesh" in o)
      throw new Unsupported("Export the model without morph targets.");
    vertices += o.geometry.attributes.position.count;
    const top = owner(o);
    if (vertices > 6000000 || (parts.size >= maxParts && !parts.has(top))) throw tooLarge();
    const path: string[] = [];
    for (let node = top.parent; node && node !== root; node = node.parent) if (node.name) path.unshift(node.name);
    const mesh = fromGeometry(morphed(o, poses), top.name || "Mesh", o.matrixWorld, scale, path);
    if (o.morphTargetInfluences?.length && !mesh.positions.every(Number.isFinite)) throw new Error("Invalid glTF morph vertex.");
    if (!top.name) mesh.unnamed = true;
    if (look) mesh.look = [look(o)];
    if (painted) mesh.painted = painted(o);
    if (!parts.get(top)?.push(mesh)) parts.set(top, [mesh]);
  });
  return { parts: [...parts.values()].map(join), unmeasured };
}

export function numbers(value: string | undefined, n: number) {
  const v = value?.trim().split(/\s+/).map(Number);
  if (!value?.trim() || /[^-+.\deE\s]/.test(value) || !v || v.length !== n || !v.every(Number.isFinite))
    throw new Error("Missing or invalid numeric value. Correct the file or export it again.");
  return v;
}
