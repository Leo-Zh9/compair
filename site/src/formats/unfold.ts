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
type Primitive = { attributes?: { POSITION?: number; JOINTS_0?: number; WEIGHTS_0?: number }; targets?: Record<string, number>[]; mode?: number; indices?: number; extensions?: Record<string, any> };
type Place = { bufferView: number; byteOffset?: number };
type Accessor = {
  bufferView?: number; count: number; type?: string; componentType?: number; normalized?: boolean; min?: number[]; max?: number[];
  sparse?: { count: number; indices: Place & { componentType: number }; values: Place };
};
type Gltf = {
  scene?: number; scenes?: { nodes?: number[] }[]; nodes?: { mesh?: number; children?: number[]; skin?: number; weights?: number[] }[];
  meshes?: { primitives?: Primitive[]; weights?: number[] }[];
  accessors?: Accessor[]; bufferViews?: { byteLength: number; byteStride?: number }[];
};
const morphLimit = 6_000_000;
export const unsupportedMorph = () => new Unsupported("Export the model without morph targets. Only triangle meshes are supported, with one weight for each target, POSITION, NORMAL or TANGENT targets and, with bones, JOINTS_0 and WEIGHTS_0.");
const invalidSparse = () => new Error("Invalid glTF sparse accessor.");
const indexTypes: Record<number, Uint8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor> = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array };
const componentBytes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

export const dracoPrimitives = ({ meshes = [] }: Gltf) =>
  meshes.flatMap(({ primitives = [] }) => primitives.filter((p) => p.extensions?.KHR_draco_mesh_compression));

export function checkGltf({ scene = 0, scenes = [], nodes = [], meshes = [], accessors = [], bufferViews = [] }: Gltf) {
  const size = sizes((id: number) => 1 + (meshes[nodes[id]?.mesh ?? -1]?.primitives?.length ?? 0), (id) => nodes[id]?.children ?? []);
  refuseCopies((scenes[scene]?.nodes ?? []).reduce((sum, id) => sum + size(id), 0));
  // A compressed shape has its data elsewhere, and its reader has a limit of its own (gltf/draco.ts).
  const packed = new Set(dracoPrimitives({ meshes }).flatMap(({ attributes = {}, indices, extensions }) =>
    [indices, ...Object.entries<number>(attributes).flatMap(([name, id]) => (extensions!.KHR_draco_mesh_compression.attributes?.[name] === undefined ? [] : id))]));
  const empty = (inside: boolean) => accessors.reduce((sum, { bufferView, count }, id) => sum + (bufferView === undefined && packed.has(id) === inside ? count : 0), 0);
  if (empty(false) > 6000000 || empty(true) > 24000000 || accessors.some(({ type = "", sparse }, id) => packed.has(id) && (sparse || !/^(SCALAR|VEC[234])$/.test(type))))
    throw new Error("Invalid or oversized glTF accessor. Export the file again.");
  for (const { bufferView, count, type = "", componentType = 0, sparse } of accessors) {
    if (sparse === undefined) continue;
    const size = components[type] * componentBytes[componentType];
    const fits = ({ bufferView: index, byteOffset = 0 }: Place, length: number) => {
      const view = bufferViews[index];
      return view && view.byteStride === undefined && byteOffset >= 0 && byteOffset + length <= view.byteLength;
    };
    const { count: changed, indices, values } = sparse;
    if (!(Number.isInteger(changed) && changed > 0 && changed <= count && indexTypes[indices?.componentType] &&
        fits(indices, changed * componentBytes[indices.componentType]) && values && fits(values, changed * size))) throw invalidSparse();
    // The loader copies interleaved data as if it were packed before it writes the sparse values.
    if ((bufferViews[bufferView ?? -1]?.byteStride ?? size) !== size) throw new Unsupported("Export the model without sparse accessors over interleaved data.");
  }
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
      if (!base || base.type !== "VEC3" || base.count <= 0) throw unsupportedMorph();
      for (const target of primitive.targets) {
        const names = Object.keys(target ?? {});
        if (!names.length) throw unsupportedMorph();
        for (const name of names) {
          const delta = accessors[target[name]];
          if (!["POSITION", "NORMAL", "TANGENT"].includes(name) || !Number.isInteger(target[name]) || !delta || delta.count !== base.count || delta.type !== "VEC3" ||
              (name === "POSITION" && (delta.componentType !== 5126 || delta.normalized))) throw unsupportedMorph();
        }
        work += base.count;
        if (work + decodedWork > morphLimit) throw new Error("The glTF morph targets are too large.");
      }
    }
    decodedWork += work;
    return { count, work };
  });
  for (const node of nodes) {
    const { count = 0 } = morphs[node.mesh ?? -1] ?? {};
    if (!count) continue;
    const boneless = node.skin !== undefined && meshes[node.mesh!].primitives!.some(({ attributes }) => attributes!.JOINTS_0 === undefined || attributes!.WEIGHTS_0 === undefined);
    if (boneless || !validWeights(node.weights, count)) throw unsupportedMorph();
  }
  const work = sizes((id: number) => morphs[nodes[id]?.mesh ?? -1]?.work ?? 0, (id) => nodes[id]?.children ?? []);
  if ((scenes[scene]?.nodes ?? []).reduce((sum, id) => sum + work(id), 0) > morphLimit)
    throw new Error("The glTF morph targets are too large after placing the parts.");
  return morphs.some(({ count }) => count > 0);
}

// The loader gives a target without POSITION the base positions as its delta. So each target gets a POSITION delta
// alone, zero where the file has none. Normals and tangents do not move a corner.
export function positionTargets({ meshes = [], accessors = [] }: Gltf) {
  const zeros = new Map<number, number>();
  const zero = (count: number) => {
    if (!zeros.has(count)) zeros.set(count, accessors.push({ count, type: "VEC3", componentType: 5126, min: [0, 0, 0], max: [0, 0, 0] }) - 1);
    return zeros.get(count)!;
  };
  for (const { primitives = [] } of meshes) for (const primitive of primitives)
    primitive.targets &&= primitive.targets.map(({ POSITION }) => ({ POSITION: POSITION ?? zero(accessors[primitive.attributes!.POSITION!].count) }));
}

// The loader drops a sparse value whose place is past the end. The places must rise, so that none is named twice.
export async function checkSparse(accessors: Accessor[], read: (bufferView: number) => Promise<ArrayBuffer>) {
  for (const { count, sparse } of accessors) {
    if (!sparse) continue;
    const { bufferView, byteOffset = 0, componentType } = sparse.indices;
    const places = new indexTypes[componentType](await read(bufferView), byteOffset, sparse.count);
    if (!places.every((place, i) => place < count && (!i || place > places[i - 1]))) throw invalidSparse();
  }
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
