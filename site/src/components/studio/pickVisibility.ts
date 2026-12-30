import { Mesh, type Intersection, type Material, type Object3D, type PerspectiveCamera } from "three";

// Three raycasts hidden meshes too, triangle by triangle, so leave them out before casting.
export function shownMeshes(targets: Object3D[]): Mesh[] {
  const shown: Mesh[] = [];
  for (const target of targets) target.traverse((o) => { if (o instanceof Mesh && o.visible) shown.push(o); });
  return shown;
}

// Raycasting tests geometry, not the renderer's clipping planes or projection.
export function isRenderedHit(hit: Intersection<Mesh>, camera: PerspectiveCamera, localClipping: boolean): boolean {
  const { point, object } = hit;
  if (!object.visible) return false;
  const e = camera.matrixWorldInverse.elements;
  const depth = -(e[2] * point.x + e[6] * point.y + e[10] * point.z + e[14]);
  if (depth < camera.near || depth > camera.far) return false;

  const material: Material | undefined = Array.isArray(object.material)
    ? object.material[hit.face?.materialIndex ?? -1]
    : object.material;
  if (!material?.visible) return false;
  const planes = material.clippingPlanes;
  if (!localClipping || !planes?.length) return true;
  // Three discards negative half-spaces. With clipIntersection it discards
  // only their common intersection (all planes negative).
  const outside = (plane: NonNullable<Material["clippingPlanes"]>[number]) => plane.distanceToPoint(point) < 0;
  return !(material.clipIntersection ? planes.every(outside) : planes.some(outside));
}

const sizeOf = ({ geometry, matrixWorld }: Mesh) => geometry.boundingSphere!.radius * matrixWorld.getMaxScaleOnAxis();

// What a click picks from the hits along a ray, nearest first. A solid part hides all behind it. In front of it the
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
