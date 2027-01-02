import type { OcctNode } from "../../approx/flatten.ts";
import { join, type CadMesh } from "../shells.ts";

type Point = [number, number, number];
type Face = { mesh: CadMesh; first: number; last: number };
type Group = { name: string; members: (Group | null)[] }; // null for a surface

const SURFACES = new Set([108, 114, 118, 120, 122, 128, 140, 143, 144, 190, 192, 194, 196, 198]);
const OWN_PLACE = new Set([186, 308, 408]); // solids, and parts with a place and a name

type Entry = { type: number; form: number; label: string; matrix: number };

function entriesOf(bytes: Uint8Array) {
  const entries: Entry[] = [], records: string[][] = [];
  let head = "";
  for (const line of new TextDecoder("latin1").decode(bytes).split(/\r?\n/)) {
    const n = parseInt(line.slice(73), 10) - 1;
    if (line[72] === "D" && n % 2 === 0) entries[n / 2] = { type: Number(line.slice(0, 8)), form: 0, label: "", matrix: Number(line.slice(48, 56)) };
    else if (line[72] === "D" && entries[n >> 1]) Object.assign(entries[n >> 1], { form: Number(line.slice(32, 40)), label: line.slice(56, 64) });
    else if (line[72] === "P") (records[(parseInt(line.slice(64, 72), 10) - 1) >> 1] ??= []).push(line.slice(0, 64));
    else if (line[72] === "G" && head.length < 72) head += line.slice(0, 72);
  }
  const [, comma = ",", end = ";"] = /^\s*(?:1H(.))?.(?:1H(.))?/.exec(head) ?? []; // a file can choose its own
  return { entries, records, comma, end };
}

// The matrices that move each solid, empty for one that stays. The CAD kernel does not apply them.
const STILL = "1,0,0,0,0,1,0,0,0,0,1,0";
function placesOf({ entries, records, comma, end }: ReturnType<typeof entriesOf>): string[] {
  const values = (n: number) => (records[n]?.join("") ?? "").split(end)[0].split(comma).slice(1, 13).map((x) => Number(x.replace(/D/i, "E"))).join();
  const matrices = (n: number, seen: number[] = []): string[] => {
    const next = (entries[n]?.matrix - 1) >> 1;
    return !(entries[n]?.matrix > 0) || seen.includes(next) ? [] : [values(next), ...matrices(next, [...seen, next])];
  };
  return entries.flatMap(({ type }, n) => (type === 186 ? [matrices(n).filter((m) => m !== STILL).join(" ")] : []));
}

// The groups that an IGES file sorts its surfaces into. Undefined for a file with solids or with parts that have
// a place of their own, because the CAD kernel keeps those apart.
function groupsOf({ entries, records }: ReturnType<typeof entriesOf>): Group[] | undefined {
  if (entries.some((e) => OWN_PLACE.has(e?.type))) return undefined;
  const at = (pointer: string) => (Math.abs(Number(pointer)) - 1) >> 1;
  const fields = new Map<number, string[]>(), inside = new Set<number>();
  entries.forEach(({ type, form }, n) => {
    if (type === 402 && [1, 7, 14, 15].includes(form)) fields.set(n, (records[n]?.join("") ?? "").split(";")[0].split(","));
  });
  const members = (n: number) => fields.get(n)!.slice(2, 2 + Number(fields.get(n)![1])).map(at);
  for (const n of fields.keys()) for (const i of members(n)) if (fields.has(i)) inside.add(i);
  const nameOf = (n: number) => {
    const [links, ...after] = fields.get(n)!.slice(2 + Number(fields.get(n)![1]));
    for (const pointer of after.slice(Number(links) + 1)) {
      const [, length, text] = /^406,1,(\d+)H(.*)/.exec(records[at(pointer)]?.join("") ?? "") ?? [];
      if (text) return text.slice(0, Number(length)).trim();
    }
    return entries[n].label.trim();
  };
  const met = new Set<number>(); // a damaged file can go in circles
  const group = (n: number): Group => ({ name: nameOf(n), members: members(n).flatMap((i) => {
    if (SURFACES.has(entries[i]?.type)) return [null];
    if (!fields.has(i) || met.has(i)) return [];
    met.add(i);
    const found = group(i);
    return found.members.length ? [found] : [];
  }) });
  return [...fields.keys()].filter((n) => !inside.has(n)).map(group).filter((found) => found.members.length);
}

// The corners in the outline of a face, and all points of each outline that has none.
const BENT = Math.cos((155 * Math.PI) / 180);
function anchorsOf({ mesh, first, last }: Face): { rim: Point[]; anchors: Point[][] } {
  const { position: { array: p } } = mesh.attributes, index = mesh.index.array;
  const places = new Map<string, number>(), points: Point[] = [], uses = new Map<string, [number, number, number]>();
  const place = (v: number) => {
    const point: Point = [p[3 * v], p[3 * v + 1], p[3 * v + 2]], key = point.map((x) => Math.round(x * 1e5)).join();
    if (!places.has(key)) places.set(key, points.push(point) - 1);
    return places.get(key)!;
  };
  for (let t = 3 * first; t < 3 * last + 3; t += 3) {
    const corners = [0, 1, 2].map((k) => place(index[t + k]));
    corners.forEach((a, k) => {
      const b = corners[(k + 1) % 3], key = Math.min(a, b) + "," + Math.max(a, b);
      if (a !== b) uses.set(key, [a, b, (uses.get(key)?.[2] ?? 0) + 1]);
    });
  }
  const next = new Map<number, number[]>();
  for (const [a, b, times] of uses.values()) if (times === 1) for (const [from, to] of [[a, b], [b, a]]) next.set(from, [...(next.get(from) ?? []), to]);
  const anchors: Point[][] = [], seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [start], bent: Point[][] = [];
    seen.add(start);
    for (const v of loop) for (const to of next.get(v)!) if (!seen.has(to)) seen.add(to), loop.push(to);
    for (const v of loop) {
      const [a, b] = next.get(v)!.map((to) => points[to].map((x, k) => x - points[v][k]));
      if (next.get(v)!.length === 2 && a.reduce((sum, x, k) => sum + x * b[k], 0) > BENT * Math.hypot(...a) * Math.hypot(...b)) bent.push([points[v]]);
    }
    anchors.push(...(bent.length ? bent : [loop.map((v) => points[v])]));
  }
  return { rim: [...seen].map((v) => points[v]), anchors };
}

// Sorts faces that meet at a corner into pieces. A piece holds together when hardly any corner in the outline of
// its faces is left alone.
const NEAR = 0.001; // mm
function piecesOf(faces: Face[]) {
  const up = faces.map((_, i) => i), first = (i: number): number => (up[i] === i ? i : (up[i] = first(up[i])));
  const found = faces.map(anchorsOf), cells = new Map<string, [number, Point][]>(), width = 4 * NEAR;
  const near = (p: Point, visit: (face: number) => void) => {
    const [low, high] = [-NEAR, NEAR].map((d) => p.map((x) => Math.floor((x + d) / width)));
    for (let x = low[0]; x <= high[0]; x++) for (let y = low[1]; y <= high[1]; y++) for (let z = low[2]; z <= high[2]; z++)
      for (const [face, q] of cells.get([x, y, z].join()) ?? []) if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= NEAR) visit(face);
  };
  found.forEach(({ rim }, i) => rim.forEach((p) => {
    near(p, (other) => (up[first(i)] = first(other)));
    const key = p.map((x) => Math.floor(x / width)).join(), cell = cells.get(key);
    if (cell) cell.push([i, p]);
    else cells.set(key, [[i, p]]);
  }));
  const pieces = new Map<number, { faces: Face[]; anchors: number; alone: number }>();
  faces.forEach((face, i) => {
    const piece = pieces.get(first(i)) ?? { faces: [], anchors: 0, alone: 0 };
    piece.faces.push(face);
    for (const anchor of found[i].anchors) {
      let met = false;
      for (const p of anchor) if (!met) near(p, (other) => (met ||= other !== i));
      piece.anchors++;
      if (!met) piece.alone++;
    }
    pieces.set(first(i), piece);
  });
  return [...pieces.values()].map((piece) => ({ faces: piece.faces, holds: piece.alone <= piece.anchors / 4 }));
}

const cut = ({ mesh, first, last }: Face): CadMesh => {
  const { position: { array } } = mesh.attributes, places = new Map<number, number>(), positions: number[] = [];
  const index = Array.from(mesh.index.array.slice(3 * first, 3 * last + 3), (v) => {
    if (!places.has(v)) places.set(v, positions.push(array[3 * v], array[3 * v + 1], array[3 * v + 2]) / 3 - 1);
    return places.get(v)!;
  });
  const color = mesh.brep_faces?.find((face) => face.first === first)?.color ?? mesh.color;
  return { name: "", attributes: { position: { array: positions } }, index: { array: index }, brep_faces: [{ first: 0, last: last - first, color }] };
};

// Many programs write no solids to an IGES file, only loose surfaces, and the CAD kernel gives them as one body or
// each on its own. The groups in the file say what belongs together, or else the corners where the surfaces meet.
export function sortLooseFaces(bytes: Uint8Array, root: OcctNode, meshes: CadMesh[]): { root: OcctNode; meshes: CadMesh[]; loose?: "sorted" | "apart"; places?: string[] } {
  const file = entriesOf(bytes), places = placesOf(file);
  if (places.some(Boolean)) return { root, meshes, places };
  const all = (node: OcctNode): number[] => [...node.meshes, ...node.children.flatMap(all)];
  const faces = all(root).flatMap((i) => (meshes[i].brep_faces ?? []).map(({ first, last }) => ({ mesh: meshes[i], first, last })));
  const groups = faces.length > 1 ? groupsOf(file) : undefined;
  if (!groups) return { root, meshes };
  const out: CadMesh[] = [], body = (list: Face[]) => out.push(join(list.map(cut))) - 1;
  const leaf = (name: string, list: Face[]): OcctNode => ({ name, meshes: [body(list)], children: [] });
  const size = (group: Group): number => group.members.reduce((sum, member) => sum + (member ? size(member) : 1), 0);
  const used = (group: Group): number => (group.members.includes(null) ? 1 : 0) + group.members.reduce((sum, member) => sum + (member ? used(member) : 0), 0);
  if (groups.reduce((sum, group) => sum + used(group), 0) > 1 && groups.reduce((sum, group) => sum + size(group), 0) === faces.length) {
    let next = 0;
    const node = ({ name, members }: Group): OcctNode => {
      const own: Face[] = [], children: OcctNode[] = [];
      for (const member of members) if (member) children.push(node(member)); else own.push(faces[next++]);
      return children.length ? { name, meshes: [], children: own.length ? [...children, leaf("", own)] : children } : leaf(name, own);
    };
    return { root: { name: "", meshes: [], children: groups.map(node) }, meshes: out, loose: "sorted" as const };
  }
  const pieces = piecesOf(faces), loose = pieces.filter((piece) => !piece.holds).reduce((sum, piece) => sum + piece.faces.length, 0);
  if (pieces.length > 1 && 10 * loose > faces.length) return { root, meshes, loose: "apart" as const };
  const name = groups.length === 1 ? groups[0].name : "";
  const node = pieces.length === 1 ? leaf(name, faces) : { name, meshes: [], children: pieces.map((piece) => leaf("", piece.faces)) };
  return { root: { name: "", meshes: [], children: [node] }, meshes: out, loose: "sorted" as const };
}
