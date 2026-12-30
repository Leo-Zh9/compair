import { Matrix3, Mesh, type Intersection, type Material, type Object3D, type PerspectiveCamera } from "three";

// Three raycasts hidden meshes too, triangle by triangle, so leave them out before casting.
export function shownMeshes(targets: Object3D[]): Mesh[] {
  const shown: Mesh[] = [];
  for (const target of targets) target.traverse((o) => { if (o instanceof Mesh && o.visible) shown.push(o); });
  return shown;
}

const materialOf = ({ object, face }: Intersection<Mesh>): Material | undefined =>
  Array.isArray(object.material) ? object.material[face?.materialIndex ?? -1] : object.material;

// Raycasting tests geometry, not the renderer's clipping planes or projection.
export function isRenderedHit(hit: Intersection<Mesh>, camera: PerspectiveCamera, localClipping: boolean): boolean {
  const { point, object } = hit;
  if (!object.visible) return false;
  const e = camera.matrixWorldInverse.elements;
  const depth = -(e[2] * point.x + e[6] * point.y + e[10] * point.z + e[14]);
  if (depth < camera.near || depth > camera.far) return false;

  const material = materialOf(hit);
  if (!material?.visible) return false;
  const planes = material.clippingPlanes;
  if (!localClipping || !planes?.length) return true;
  // Three discards negative half-spaces. With clipIntersection it discards
  // only their common intersection (all planes negative).
  const outside = (plane: NonNullable<Material["clippingPlanes"]>[number]) => plane.distanceToPoint(point) < 0;
  return !(material.clipIntersection ? planes.every(outside) : planes.some(outside));
}

// The depth from 0 to 1 at which a hit is drawn, with the polygon offset of its material. Where parts share a face, their
// distances along the ray differ by rounding only, and the offset decides which one is seen. `height` is in drawn pixels.
export function drawnDepth(hit: Intersection<Mesh>, camera: PerspectiveCamera, height: number): number {
  const depth = (hit.point.clone().project(camera).z + 1) / 2;
  const material = materialOf(hit);
  if (!material?.polygonOffset || !hit.face) return depth;
  const normal = hit.face.normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(hit.object.matrixWorld)).transformDirection(camera.matrixWorldInverse);
  const plane = normal.dot(hit.point.clone().applyMatrix4(camera.matrixWorldInverse));
  const p = camera.projectionMatrix.elements;
  const slope = Math.abs(p[14] / (plane * height * p[5])) * Math.max(Math.abs(normal.x), Math.abs(normal.y));
  return depth + material.polygonOffsetFactor * slope + material.polygonOffsetUnits / 2 ** 24;
}

const sizeOf = ({ geometry, matrixWorld }: Mesh) => geometry.boundingSphere!.radius * matrixWorld.getMaxScaleOnAxis();

// What a click picks from the hits along a ray, the one drawn in front first. A solid part hides all behind it. In front of it the
// smallest faded part wins, a screw and not the housing around it, if it is much smaller than the solid part.
export function pickHit<T extends { object: Mesh }>(hits: T[], isFaded: (mesh: Mesh) => boolean): T | undefined {
  let best: T | undefined, smallest = Infinity;
  for (const hit of hits) {
    const size = sizeOf(hit.object);
    if (!isFaded(hit.object)) return smallest < size / 3 ? best : hit;
    if (size < smallest * 0.99) [best, smallest] = [hit, size]; // of two alike, the nearer
  }
  return best;
}
