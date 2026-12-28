import { ColladaComposer } from "three/examples/jsm/loaders/collada/ColladaComposer.js";
import { maxParts } from "./limits.ts";
import { Unsupported } from "./unsupported.ts";

// A small file can place one thing a million times: an assembly that holds another one twice, 40 levels deep. The
// loaders make every copy before anybody can count the parts, and the page runs out of memory. So the copies are
// counted first. The limit leaves room for the nodes above the 5,000 parts that can be compared.
const maxNodes = 50_000;
function refuseCopies(nodes: number) {
  if (nodes > maxNodes) throw new Error("The file places its parts too many times. Choose an assembly with at most 5,000 parts.");
}

// How much one node holds with everything inside it. What contains itself never ends.
function sizes<T>(own: (one: T) => number, inside: (one: T) => T[]) {
  const known = new Map<T, number>();
  return function size(one: T): number {
    if (!known.has(one)) {
      known.set(one, Infinity);
      known.set(one, inside(one).reduce((sum, child) => sum + size(child), own(one)));
    }
    return known.get(one)!;
  };
}

// The loader of a DAE makes a new copy of a node for each place. This is after it has read the file and before that.
const compose = ColladaComposer.prototype.compose;
ColladaComposer.prototype.compose = function () {
  const { nodes } = this.library;
  const own = (id: string) => {
    const { instanceGeometries = [], instanceControllers = [], instanceCameras = [], instanceLights = [], transformOrder = [] } = nodes[id] ?? {};
    return 1 + instanceGeometries.length + instanceControllers.length + instanceCameras.length + instanceLights.length +
      (nodes[id] && this.hasPivotTransforms(nodes[id]) ? transformOrder.length : 0);
  };
  const size = sizes(own, (id: string) => [...(nodes[id]?.nodes ?? []), ...(nodes[id]?.instanceNodes ?? [])]);
  refuseCopies(Object.keys(nodes).reduce((sum, id) => sum + own(id) + nodes[id].instanceNodes.reduce((copies, one) => copies + size(one), 0), 0));
  return compose.call(this);
};

// A scene of a glTF can name a node several times, or one that is also inside another, and gets a copy for each. An
// accessor without data is filled with zeros.
type Primitive = { attributes?: { POSITION?: number }; targets?: Record<string, number>[]; mode?: number };
type Gltf = {
  scene?: number; scenes?: { nodes?: number[] }[]; nodes?: { mesh?: number; children?: number[]; skin?: number; weights?: number[] }[];
  meshes?: { primitives?: Primitive[]; weights?: number[] }[];
  accessors?: { bufferView?: number; count: number; type?: string; componentType?: number; normalized?: boolean; sparse?: unknown }[];
};
const morphLimit = 6_000_000;
const unsupportedMorph = () => new Unsupported("Export the model without morph targets. Only unskinned triangle meshes with non-sparse POSITION-only targets are supported.");
export function checkGltf({ scene = 0, scenes = [], nodes = [], meshes = [], accessors = [] }: Gltf) {
  const size = sizes((id: number) => 1 + (meshes[nodes[id]?.mesh ?? -1]?.primitives?.length ?? 0), (id) => nodes[id]?.children ?? []);
  refuseCopies((scenes[scene]?.nodes ?? []).reduce((sum, id) => sum + size(id), 0));
  if (accessors.reduce((sum, { bufferView, count }) => sum + (bufferView === undefined ? count : 0), 0) > 6000000) throw new Error("Invalid or oversized glTF accessor.");
  const validWeights = (weights: number[] | undefined, count: number) => weights === undefined ||
    (Array.isArray(weights) && weights.length === count && weights.every(Number.isFinite));
  let decodedWork = 0;
  const morphs = meshes.map(({ primitives = [], weights }) => {
    const count = primitives.reduce((max, p) => Math.max(max, p.targets?.length ?? 0), 0);
    if (!count) return { count, work: 0 };
    if (!validWeights(weights, count)) throw unsupportedMorph();
    let work = 0;
    for (const primitive of primitives) {
      if (primitive.targets?.length !== count || (primitive.mode ?? 4) !== 4) throw unsupportedMorph();
      const base = accessors[primitive.attributes?.POSITION ?? -1];
      if (!base || base.type !== "VEC3" || base.count <= 0 || base.sparse !== undefined) throw unsupportedMorph();
      for (const target of primitive.targets) {
        if (!target || Object.keys(target).length !== 1 || !Number.isInteger(target.POSITION)) throw unsupportedMorph();
        const delta = accessors[target.POSITION];
        if (!delta || delta.count !== base.count || delta.type !== "VEC3" || delta.componentType !== 5126 || delta.normalized || delta.sparse !== undefined)
          throw unsupportedMorph();
        work += base.count;
        if (work + decodedWork > morphLimit) throw new Error("The glTF morph targets are too large.");
      }
    }
    decodedWork += work;
    return { count, work };
  });
  for (const node of nodes) {
    const { count = 0 } = morphs[node.mesh ?? -1] ?? {};
    if (count && (node.skin !== undefined || !validWeights(node.weights, count))) throw unsupportedMorph();
  }
  const work = sizes((id: number) => morphs[nodes[id]?.mesh ?? -1]?.work ?? 0, (id) => nodes[id]?.children ?? []);
  if ((scenes[scene]?.nodes ?? []).reduce((sum, id) => sum + work(id), 0) > morphLimit)
    throw new Error("The glTF morph targets are too large after placing the parts.");
  return morphs.some(({ count }) => count > 0);
}

// The loader of an OBJ makes an object for each line that begins with one of these letters.
export function checkGroups(text: string) {
  let count = 0;
  for (const _ of text.matchAll(/^[ \t]*[og]/gm)) if (++count > maxNodes) throw new Error("Choose an OBJ with at most 5,000 parts and 50,000 groups.");
}

// A 3MF of 200 KB can hold 5,000 names of 30,000 letters, and every part has those of all assemblies that it is in.
export function nameCounter() {
  let letters = 0;
  return (path: string[]) => {
    for (const name of path) letters += name.length;
    if (letters > 2000 * maxParts) throw new Error("The names of the parts are too long. Shorten them and export the file again.");
  };
}
