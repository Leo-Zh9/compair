import { cornerNumbers, mix } from "../approx/corners.ts";
import type { OcctNode } from "../approx/flatten.ts";

type Range = { first: number; last: number; color?: number[] | null };
export type CadMesh = { name: string; partOf?: number; defId?: string; attributes: { position: { array: number[] } }; index: { array: number[] }; color?: number[]; brep_faces?: Range[] };

// The edges that one triangle uses alone, by the place of their ends to 0.0001 mm.
function rim(mesh: CadMesh) {
  const place = cornerNumbers(Float64Array.from(mesh.attributes.position.array, (v) => Math.round(v * 1e4))), { array: index } = mesh.index, edges = new Set<number>();
  index.forEach((from, i) => {
    const [a, b] = [place[from], place[index[i % 3 === 2 ? i - 2 : i + 1]]].sort((x, y) => x - y), edge = mix(mix(7, a), b);
    if (a !== b && !edges.delete(edge)) edges.add(edge);
  });
  return edges;
}

export function join(meshes: CadMesh[]): CadMesh {
  const positions: number[] = [], index: number[] = [], brep_faces: Range[] = [];
  for (const mesh of meshes) {
    const corners = positions.length / 3, triangles = index.length / 3;
    for (const v of mesh.attributes.position.array) positions.push(v);
    for (const i of mesh.index.array) index.push(i + corners);
    for (const { first, last, color } of mesh.brep_faces ?? [])
      brep_faces.push({ first: first + triangles, last: last + triangles, color: color ?? mesh.color });
  }
  return { name: meshes[0].name, partOf: meshes[0].partOf, ...(meshes[0].defId !== undefined && { defId: meshes[0].defId }), attributes: { position: { array: positions } }, index: { array: index }, brep_faces };
}

// Where the faces of a shell do not share their edges in the file, the reader gives each face as a
// body of its own. Those that lie edge to edge in one component are one part.
export function joinFaces(root: OcctNode, meshes: CadMesh[]): { root: OcctNode; meshes: CadMesh[] } {
  const out = [...meshes];
  const walk = (node: OcctNode): OcctNode => {
    const joined = new Map<number, number>(), owner = new Map<string, number>();
    const first = (i: number): number => { while (joined.has(i)) i = joined.get(i)!; return i; };
    for (const i of node.meshes) {
      if (meshes[i].brep_faces?.length !== 1) continue;
      for (const edge of rim(meshes[i])) {
        const key = edge + meshes[i].name, [a, b] = [first(owner.get(key) ?? i), first(i)];
        if (a !== b) joined.set(Math.max(a, b), Math.min(a, b));
        owner.set(key, i);
      }
    }
    const groups = new Map<number, CadMesh[]>();
    for (const i of node.meshes) groups.get(first(i))?.push(meshes[i]) ?? groups.set(first(i), [meshes[i]]);
    for (const [i, faces] of groups) if (faces.length > 1) out[i] = join(faces);
    return { ...node, meshes: [...groups.keys()], children: node.children.map(walk) };
  };
  return { root: walk(root), meshes: out };
}
