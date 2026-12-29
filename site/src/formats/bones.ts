import { BufferAttribute, BufferGeometry, SkinnedMesh, Vector3, type Mesh, type Object3D, type Skeleton } from "three";
import { ColladaComposer } from "three/examples/jsm/loaders/collada/ColladaComposer.js";
import { Unsupported } from "./unsupported.ts";

const missing = (cause?: unknown) => new Unsupported("Export the model without bones. Some of its bones cannot be found.", { cause });

// The loader pairs the joints of a skin with bones by their place in a list. When it does not find one, the next bone
// takes its place, and the corners go somewhere else without a word. When it does not find the first one, it fails.
const build = ColladaComposer.prototype.buildSkeleton;
ColladaComposer.prototype.buildSkeleton = function (skeletons, joints) {
  let found: Skeleton;
  try {
    found = build.call(this, skeletons, joints);
  } catch (cause) {
    throw missing(cause);
  }
  if (!joints.length || joints.some(({ name }, i) => found.bones[i]?.name !== name)) throw missing();
  return found;
};

const top = (one: Object3D): Object3D => (one.parent ? top(one.parent) : one);

// Bones move the corners of a mesh. This is where they are before any animation.
export function atRest(mesh: Mesh) {
  // When one node gives a mesh bones, the loader makes it a SkinnedMesh on every node. The others bind nothing.
  if (!(mesh instanceof SkinnedMesh) || !mesh.skeleton) return mesh.geometry;
  // The posed coordinates are still CPU data; preserve sub-Float32 changes until world-space compaction.
  const { position, joints_1: more, skinIndex, skinWeight } = mesh.geometry.attributes, positions = new Float64Array(3 * position.count), corner = new Vector3();
  if (more) throw new Unsupported("Export the model with at most four bones for each corner.");
  // A bone outside the scene never gets its place.
  const root = top(mesh), placed = mesh.skeleton.bones.map((bone) => top(bone) === root);
  for (let i = 0; i < position.count; i++) {
    for (let k = 0; k < 4; k++) if (skinWeight.getComponent(i, k) && !placed[skinIndex.getComponent(i, k)]) throw missing();
    mesh.getVertexPosition(i, corner).toArray(positions, 3 * i);
  }
  return new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex(mesh.geometry.index);
}
