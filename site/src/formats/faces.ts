import { Mesh, ShapeUtils, Vector2, Vector3, type Object3D } from "three";

// The OBJ loader cuts every face into a fan from its first corner, which leaves a face with an
// inward corner. It keeps the order of the faces, so the number of corners in each face record is
// enough to find its triangles. A face with n corners has n - 2 of them, nine numbers each.
export function repairFaces(text: string, root: Object3D) {
  const meshes = root.children.filter((o) => o instanceof Mesh).map((o) => o.geometry.attributes.position.array);
  let mesh = 0, at = 0;
  for (let start = 0, end; start < text.length; start = end + 1) {
    end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).trimStart();
    if (line[0] !== "f") continue;
    const length = 9 * (line.slice(1).trim().split(/\s+/).length - 2);
    if (length <= 0) continue;
    if (at === meshes[mesh].length) mesh++, at = 0;
    if (length > 9) repair(meshes[mesh].subarray(at, at + length));
    at += length;
  }
}

const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
const cross = (fan: Float32Array, i: number) =>
  b.fromArray(fan, i + 3).sub(a.fromArray(fan, i)).cross(c.fromArray(fan, i + 6).sub(a));

function repair(fan: Float32Array) {
  normal.set(0, 0, 0);
  for (let i = 0; i < fan.length; i += 9) normal.add(cross(fan, i));
  // A fan is right when no triangle in it faces the other way.
  const limit = -1e-6 * normal.lengthSq();
  let wrong = false;
  for (let i = 0; i < fan.length; i += 9) wrong ||= cross(fan, i).dot(normal) < limit;
  if (!wrong) return;

  // Look along the main direction of the face and cut the outline that remains.
  const corners = [new Vector3().fromArray(fan)];
  for (let i = 3; i < fan.length; i += 9) corners.push(new Vector3().fromArray(fan, i));
  corners.push(new Vector3().fromArray(fan, fan.length - 3));
  const size = normal.toArray().map(Math.abs), axis = size.indexOf(Math.max(...size));
  const flat = corners.map((c) => new Vector2(c.getComponent((axis + 1) % 3), c.getComponent((axis + 2) % 3)));
  const side = Math.sign(normal.getComponent(axis));
  let area = 0;
  const cut = ShapeUtils.triangulateShape([...flat], []).map(([a, b, c]) => {
    const turn = side * flat[b].clone().sub(flat[a]).cross(flat[c].clone().sub(flat[a]));
    area += Math.abs(turn);
    return turn < 0 ? [a, c, b] : [a, b, c];
  });
  // An outline that crosses itself has no right answer. Leave it as it was.
  if (Math.abs(area - size[axis]) > 1e-6 * size[axis]) return;
  // Corners on a straight edge need no triangle. The spare ones shrink to a point.
  const order = cut.flat();
  for (let i = 0; i < fan.length / 3; i++) corners[order[i] ?? 0].toArray(fan, 3 * i);
}
