// Marks what changed on the reshaped parts of the samples, as the comparison of two own files does. The report
// of the geometry kernel says only that a part is different. Usage: node mark-samples.ts <samples> <name>...
import { readFileSync, writeFileSync } from "node:fs";
import { Matrix4, Vector3 } from "three";
import type { ParsedPart } from "../src/approx/diff.ts";
import { defaults } from "../src/formats/settings.ts";
import { areaOf } from "../src/formats/spread.ts";
import { surfaces } from "../src/formats/surface.ts";
import { CUT, packCuts, unpack, type PackedMesh } from "../src/lib/packed.ts";
import type { MeshData, Occurrence } from "../src/types.ts";

type Packed = { meshes: PackedMesh[]; pairs: [number, number][]; registration: number[] | null; base: Occurrence[]; head: Occurrence[] };

const MOST = 0.4; // where more of a part changed, its color says it, and the marks would make the file much larger

const matrix = (m: number[]) => new Matrix4().set(...([...m, 0, 0, 0, 1] as Parameters<Matrix4["set"]>));
const part = ({ positions, index }: MeshData, at = new Matrix4()) => {
  const moved = positions.slice(), v = new Vector3();
  for (let i = 0; i < moved.length; i += 3) v.fromArray(moved, i).applyMatrix4(at).toArray(moved, i);
  return { positions: moved, index: Uint32Array.from(index) } as ParsedPart;
};

// How much of the surface is marked. A triangle that was cut counts by its pieces.
export function marked(p: ParsedPart & MeshData) {
  const { changedFaces = new Uint8Array(), changedCuts: cuts = new Float32Array() } = p, cut = new Set<number>();
  let area = 0;
  for (let r = 0; r < cuts.length; r += CUT) {
    const [face, changed, a, b, c, d, e, f] = cuts.subarray(r, r + CUT);
    cut.add(face);
    if (changed) area += areaOf(p, Uint32Array.of(face)) * Math.abs((c - a) * (f - b) - (e - a) * (d - b));
  }
  return (area + areaOf(p, Uint32Array.from(changedFaces.keys()).filter((t) => changedFaces[t] && !cut.has(t)))) / areaOf(p);
}

// The marks by mesh. A mesh that also stands for a part with another change, or with none, gets none.
export function marksOf({ meshes: packed, pairs, registration, base, head }: Packed, bin: ArrayBuffer) {
  const meshes = unpack(packed, bin), marks = new Map<number, ParsedPart>();
  const reshaped = pairs.filter(([b, h]) => base[b].s === "geometry_modified" && head[h].s === "geometry_modified" && base[b].g >= 0 && head[h].g >= 0);
  const partners = new Map<number, Set<number>>();
  const uses = (g: number, other: number) => partners.set(g, (partners.get(g) ?? new Set()).add(other));
  for (const [b, h] of reshaped) uses(base[b].g, head[h].g), uses(head[h].g, base[b].g);
  for (const o of [...base, ...head]) if (o.s !== "geometry_modified") uses(o.g, -1);
  for (const [b, h] of reshaped) {
    const [one, two] = [base[b], head[h]];
    if (marks.has(one.g) || partners.get(one.g)!.size > 1 || partners.get(two.g)!.size > 1) continue;
    // An export can give a part another origin, and a part can move as well. The fit with fewer marks is right.
    const placed = matrix(one.m).invert();
    if (registration) placed.multiply(matrix(registration).invert());
    placed.multiply(matrix(two.m));
    const [[old, now]] = [new Matrix4(), placed].map((at) => {
      const both = [part(meshes[one.g]), part(meshes[two.g], at)];
      surfaces(defaults.tolerance, 1)(both[0], both[1], [0, 0, 0]);
      return both;
    }).sort((a, b) => Math.max(...a.map(marked)) - Math.max(...b.map(marked)));
    for (const p of [old, now]) Object.assign(p, p.outline?.());
    const most = Math.max(marked(old), marked(now));
    if (most && most <= MOST) marks.set(one.g, old).set(two.g, now); // none at all is a change too small for the marks
  }
  return marks;
}

export function markSample(dir: string) {
  const scene: Packed = JSON.parse(readFileSync(dir + "/scene.json", "utf8")), file = readFileSync(dir + "/geometry.bin");
  // Without the marks of an earlier run.
  const size = Math.max(...scene.meshes.map(({ i, io, u16 }) => io + i * (u16 ? 2 : 4)));
  const bin = file.buffer.slice(file.byteOffset, file.byteOffset + size) as ArrayBuffer, blocks = [new Uint8Array(bin)];
  let end = size;
  const add = (bytes: Uint8Array) => {
    const at = end + (end % 2);
    blocks.push(new Uint8Array(end % 2), bytes);
    end = at + bytes.length;
    return at;
  };
  const marks = [...marksOf(scene, bin)];
  if (!marks.length && size === file.length) return;
  for (const mesh of scene.meshes) delete mesh.marks;
  for (const [g, { changedFaces, changedCuts }] of marks.sort(([a], [b]) => a - b)) {
    const cuts = packCuts(changedCuts);
    scene.meshes[g].marks = { fo: add(changedFaces!), co: add(new Uint8Array(cuts.buffer)), c: cuts.length };
  }
  writeFileSync(dir + "/geometry.bin", Buffer.concat(blocks));
  writeFileSync(dir + "/scene.json", JSON.stringify(scene));
}

if (import.meta.main) for (const name of process.argv.slice(3)) markSample(process.argv[2] + "/" + name);
