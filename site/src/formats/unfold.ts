import { ColladaComposer } from "three/examples/jsm/loaders/collada/ColladaComposer.js";
import { maxParts, maxTriangles } from "./limits.ts";
import { entitiesOf } from "./stepText.ts";

// A small file can place one thing a million times: an assembly that holds another one twice, 40 levels deep. The
// loaders and the CAD kernel make every copy before anybody can count the parts, and the page runs out of memory. So
// the copies are counted first. The limit leaves room for the nodes above the 5,000 parts that can be compared.
export const maxNodes = 50_000;
export function refuseCopies(nodes: number, faces = 0) {
  if (nodes > maxNodes || faces > maxTriangles) throw new Error("The file places its parts too many times. Choose an assembly with at most 5,000 parts.");
}

// How much one node holds with everything inside it. What contains itself never ends.
export function sizes<T>(own: (one: T) => number, inside: (one: T) => T[]) {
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
type Gltf = {
  scene?: number; scenes?: { nodes?: number[] }[]; nodes?: { mesh?: number; children?: number[] }[]; meshes?: { primitives?: unknown[] }[];
  accessors?: { bufferView?: number; count: number }[];
};
export function checkGltf({ scene = 0, scenes = [], nodes = [], meshes = [], accessors = [] }: Gltf) {
  const size = sizes((id: number) => 1 + (meshes[nodes[id]?.mesh ?? -1]?.primitives?.length ?? 0), (id) => nodes[id]?.children ?? []);
  refuseCopies((scenes[scene]?.nodes ?? []).reduce((sum, id) => sum + size(id), 0));
  if (accessors.reduce((sum, { bufferView, count }) => sum + (bufferView === undefined ? count : 0), 0) > 6000000) throw new Error("Invalid or oversized glTF accessor.");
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

type Placed = { inside: number[]; nodes: number; faces: number };
function checkCopies(all: Map<number, Placed>) {
  const inside = (id: number) => all.get(id)?.inside ?? [];
  const nodes = sizes((id: number) => all.get(id)?.nodes ?? 0, inside), faces = sizes((id: number) => all.get(id)?.faces ?? 0, inside);
  for (const id of all.keys()) refuseCopies(nodes(id), faces(id));
}

// Products hold others and have representations, and a representation can hold others as mapped items.
export function checkStep(bytes: Uint8Array) {
  const entities = entitiesOf(bytes, ["NEXT_ASSEMBLY_USAGE_OCCURRENCE", "PRODUCT_DEFINITION_SHAPE", "SHAPE_DEFINITION_REPRESENTATION", "SHAPE_REPRESENTATION_RELATIONSHIP",
    "MAPPED_ITEM", "REPRESENTATION_MAP", "MANIFOLD_SOLID_BREP", "FACETED_BREP", "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL", "CLOSED_SHELL", "OPEN_SHELL", "ORIENTED_CLOSED_SHELL", "\\w*SHAPE_REPRESENTATION"]);
  const all = new Map<number, Placed>(), linked = new Map<number, number[]>();
  const put = (id: number) => all.get(id) ?? all.set(id, { inside: [], nodes: 0, faces: 0 }).get(id)!;
  const link = (from: number, to: number) => linked.get(from)?.push(to) ?? linked.set(from, [to]);
  for (const { type, refs: [one, two] } of entities.values()) if (type === "SHAPE_REPRESENTATION_RELATIONSHIP") link(one, two), link(two, one);
  const together = (id: number) => {
    const found = new Set([id]);
    for (const one of found) for (const other of linked.get(one) ?? []) found.add(other);
    return [...found];
  };
  for (const [id, { type, refs }] of entities) {
    if (type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      const whole = put(refs[0]);
      whole.nodes++;
      whole.inside.push(refs[1]);
    } else if (type === "SHAPE_DEFINITION_REPRESENTATION") put(entities.get(refs[0])?.refs[0] ?? -1).inside.push(...together(refs[1]));
    else if (type === "CLOSED_SHELL" || type === "OPEN_SHELL") put(id).faces = refs.length;
    else if (type === "MAPPED_ITEM") Object.assign(put(id), { nodes: 1, inside: together(entities.get(refs[0])?.refs[1] ?? -1) });
    else if (!/^(?:PRODUCT_DEFINITION_SHAPE|SHAPE_REPRESENTATION_RELATIONSHIP|REPRESENTATION_MAP|CONTEXT_DEPENDENT.*)$/.test(type)) put(id).inside = refs;
  }
  checkCopies(all);
}

// Every shape is written after what it holds. The last one has number 1.
export function checkBrep(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes), from = text.lastIndexOf("\nTShapes ");
  if (from < 0) return;
  const starts = Array.from(text.slice(from).matchAll(/^(Ve|Ed|Wi|Fa|Sh|So|CS|Co)\s*$/gm), ({ 1: type, index }) => ({ type, at: from + index }));
  const all = new Map<number, Placed>();
  starts.forEach(({ type, at }, i) => {
    if (!["Sh", "So", "CS", "Co"].includes(type)) return;
    const inside = Array.from(text.slice(at, starts[i + 1]?.at).split("*")[0].matchAll(/[-+ie](\d+) \d+/g), ([, id]) => +id);
    all.set(starts.length - i, { inside, nodes: type === "Sh" ? 0 : 1, faces: type === "Sh" ? inside.length : 0 });
  });
  checkCopies(all);
}

// Subfigures (308) that are placed (408), and groups (402).
export function checkIges(bytes: Uint8Array) {
  const types = new Map<number, number>(), records = new Map<number, string[]>();
  let start = "";
  for (const line of new TextDecoder("latin1").decode(bytes).split(/\r?\n/)) {
    if (line[72] === "G") start ||= line;
    else if (line[72] === "D") types.set(parseInt(line.slice(73), 10), parseInt(line.slice(0, 8), 10));
    else if (line[72] === "P") {
      const id = parseInt(line.slice(64, 72), 10);
      if ([308, 402, 408].includes(types.get(id)!)) records.get(id)?.push(line.slice(0, 64)) ?? records.set(id, [line.slice(0, 64)]);
    }
  }
  const comma = /^\s*1H(.)/.exec(start)?.[1] ?? ",", all = new Map<number, Placed>();
  for (const [id, lines] of records) {
    let text = lines.join(""), type = types.get(id);
    const name = type === 308 ? /^[^H]*?(\d+)H/.exec(text) : null; // it can hold any letter
    if (name) text = "308" + comma + comma + text.slice(name[0].length + Number(name[1]));
    const fields = text.split(comma), first = type === 308 ? 4 : 2, count = type === 408 ? 1 : parseInt(fields[first - 1], 10) || 0;
    const inside = fields.slice(type === 408 ? 1 : first, (type === 408 ? 1 : first) + count).map((field) => Math.abs(parseInt(field, 10)));
    all.set(id, { inside, nodes: 1, faces: inside.filter((one) => !records.has(one)).length });
  }
  checkCopies(all);
}
