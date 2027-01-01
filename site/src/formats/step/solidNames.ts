import { GENERIC } from "../../approx/diff.ts";
import { unbroken, type OcctNode } from "../../approx/flatten.ts";
import type { CadMesh } from "../shells.ts";
import { decoded, textOf } from "./stepText.ts";

type Component = { name: string; faces: number; children: Component[] };

const TYPES = ["PRODUCT", "PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE", "PRODUCT_DEFINITION",
  "NEXT_ASSEMBLY_USAGE_OCCURRENCE", "PRODUCT_DEFINITION_SHAPE", "SHAPE_DEFINITION_REPRESENTATION", "SHAPE_REPRESENTATION_RELATIONSHIP",
  "SHAPE_REPRESENTATION", "ADVANCED_BREP_SHAPE_REPRESENTATION", "MANIFOLD_SURFACE_SHAPE_REPRESENTATION", "MANIFOLD_SOLID_BREP",
  "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL", "CLOSED_SHELL", "OPEN_SHELL", "ORIENTED_CLOSED_SHELL"];

// The tree of assemblies in a STEP file, down to how many faces each part has.
function components(bytes: Uint8Array): Component[] {
  const entities = new Map<string, { type: string; strings: string[]; refs: string[] }>();
  const entity = new RegExp(String.raw`#(\d+)\s*=\s*(${TYPES.join("|")})\s*\(([^';]*(?:'[^']{0,9999}'[^';]*){0,99})\)\s*;`, "g");
  for (const [, id, type, rest] of textOf(bytes).matchAll(entity)) {
    const refs = rest.replace(/'[^']*'/g, "").match(/#\d+/g)?.map((ref) => ref.slice(1)) ?? [];
    entities.set(id, { type, strings: type === "PRODUCT" ? [...rest.matchAll(/'((?:[^']|'')*)'/g)].map((m) => decoded(m[1])) : [], refs });
  }
  const of = (...types: string[]) => [...entities].filter(([, e]) => types.includes(e.type));
  const linked = new Map<string, string[]>(), link = (from: string, to: string) => linked.set(from, [...(linked.get(from) ?? []), to]);
  for (const [, { refs: [shape, representation] }] of of("SHAPE_DEFINITION_REPRESENTATION")) link(entities.get(shape)?.refs[0] ?? "", representation);
  for (const [, { refs: [one, two] }] of of("SHAPE_REPRESENTATION_RELATIONSHIP")) link(one, two), link(two, one);
  // A representation has solids, a solid has shells, and a hollow one names them by another entity.
  const faces = (id: string, depth = 4): number => {
    const { type = "", refs = [] } = entities.get(id) ?? {};
    if (type === "CLOSED_SHELL" || type === "OPEN_SHELL") return refs.length;
    return depth ? refs.reduce((sum, ref) => sum + faces(ref, depth - 1), 0) : 0;
  };
  const shape = (definition: string) => {
    const seen = new Set<string>(), next = [...(linked.get(definition) ?? [])];
    for (let id; (id = next.pop()); ) if (!seen.has(id)) seen.add(id), next.push(...(linked.get(id) ?? []));
    return [...seen].reduce((sum, id) => sum + faces(id), 0);
  };
  const uses = new Map<string, string[]>(), used = new Set<string>();
  for (const [, { refs: [whole, part] }] of of("NEXT_ASSEMBLY_USAGE_OCCURRENCE")) uses.set(whole, [...(uses.get(whole) ?? []), part]), used.add(part);
  const known = new Map<string, Component>();
  const component = (id: string): Component => {
    if (!known.has(id)) {
      const product = entities.get(entities.get(entities.get(id)?.refs[0] ?? "")?.refs[0] ?? "");
      const found: Component = { name: product?.strings[1] || product?.strings[0] || "", faces: shape(id), children: [] };
      known.set(id, found);
      found.children = (uses.get(id) ?? []).map(component);
    }
    return known.get(id)!;
  };
  return of("PRODUCT_DEFINITION").filter(([id]) => !used.has(id)).map(([id]) => component(id));
}

// In the order of the kernel, which puts the solids of an assembly itself behind its parts.
function* parts(one: Component, depth = 0): Generator<Component> {
  if (depth < 100) for (const child of one.children) yield* parts(child, depth + 1); // a damaged file can go in circles
  if (one.faces) yield one;
}

// The CAD kernel puts all solids below a component of the top assembly into one list, and leaves out the
// name of a part that has several. The file has the parts in the same order. They only get their names
// when all faces of the list add up part by part, and every name that the kernel gives fits. The bodies
// of one part also get the same number.
export function nameSolids(bytes: Uint8Array, root: OcctNode, meshes: CadMesh[]) {
  const nameless = (i: number) => GENERIC.test(unbroken(meshes[i].name).trim());
  const wanted = (node: OcctNode): boolean => (node.meshes.length > 1 && node.meshes.some(nameless)) || node.children.some(wanted);
  if (!wanted(root)) return;
  let count = 0;
  const walk = (nodes: OcctNode[], found: Component[]) => {
    if (nodes.length !== found.length || nodes.some((node, i) => unbroken(node.name) !== found[i].name)) return;
    nodes.forEach((node, i) => {
      if (node.children.length) return walk(node.children, found[i].children);
      const names: string[] = [], numbers: number[] = [];
      for (const part of parts(found[i])) {
        const from = names.length;
        for (let left = part.faces; left > 0; ) {
          const mesh = meshes[node.meshes[names.length]];
          left -= mesh?.brep_faces?.length ?? Infinity;
          if (left < 0) return;
          names.push(part.name);
        }
        numbers.push(...Array(names.length - from).fill(names.length > from + 1 ? ++count : undefined));
        if (node.meshes.slice(from, names.length).some((i) => !nameless(i) && unbroken(meshes[i].name) !== part.name)) return;
      }
      if (names.length === node.meshes.length) node.meshes.forEach((i, at) => {
        if (nameless(i)) meshes[i].name = names[at];
        meshes[i].partOf = numbers[at];
      });
    });
  };
  walk(root.children, components(bytes));
}
