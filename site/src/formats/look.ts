import { Matrix4, Vector3, type Mesh } from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Parsed, ParsedPart } from "../approx/diff.ts";
import type { Report, Scene } from "../types.ts";
import { standardBytes } from "./limits.ts";
import { count, leftOut } from "./remarks.ts";

// The materials and textures of a mesh are left out of the comparison of shapes. Two exports of the
// same model must be the same here, and another look must be different.
export type Look = {
  material: string; // as written in the file, with the images in place of their numbers
  placed: boolean; // whether it has textures or colours of its own for each corner
  faces?: [number, number]; // a fingerprint of the triangles, when it matters which ones they are
  indices: number; // how many of the part's indices belong to this mesh
  world: Matrix4;
};

const mix = (h: number, v: number) => {
  h = Math.imul(h ^ v, 0x9e3779b1);
  return h ^ (h >>> 15);
};
const seeds = [0x1b873593, 0x7ed55d16];
function fingerprint(bytes: Uint8Array) {
  let [a, b] = seeds;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let i = 0; i < bytes.length; i += 4) {
    const word = i + 4 <= bytes.length ? view.getUint32(i, true) : bytes.subarray(i).reduce((w, v) => w * 256 + v, 0);
    a = mix(a, word);
    b = mix(b, word);
  }
  return [bytes.length, a >>> 0, b >>> 0].join("-");
}
const separate = "file:"; // marks an image that is not part of the model file

// What the glTF specification and its extensions say about a value that is not written, as JSON.
const zero = ["0"], one = ["1"], white = ["[1,1,1]", "[1,1,1,1]"], black = ["[0,0,0]"];
const defaults: Record<string, string[]> = {
  baseColorFactor: white, metallicFactor: one, roughnessFactor: one, emissiveFactor: black, emissiveStrength: one,
  alphaMode: ['"OPAQUE"'], alphaCutoff: ["0.5"], doubleSided: ["false"], strength: one, texCoord: zero,
  scale: ["1", "[1,1]"], offset: ["[0,0]"], rotation: zero, wrapS: ["10497"], wrapT: ["10497"], name: ['""'],
  anisotropyStrength: zero, anisotropyRotation: zero, attenuationColor: white, clearcoatFactor: zero, clearcoatRoughnessFactor: zero,
  diffuseFactor: white, diffuseTransmissionColorFactor: white, diffuseTransmissionFactor: zero, dispersion: zero, glossinessFactor: one,
  ior: ["1.5"], iridescenceFactor: zero, iridescenceIor: ["1.3"], iridescenceThicknessMaximum: ["400"], iridescenceThicknessMinimum: ["100"],
  sheenColorFactor: black, sheenRoughnessFactor: zero, specularColorFactor: white, specularFactor: ["1", "[1,1,1]"],
  thicknessFactor: zero, transmissionFactor: zero,
};
// These say something even when they are empty. Any other object without a value of its own does not.
const alone = ["KHR_materials_unlit", "KHR_materials_pbrSpecularGlossiness"];
const unwritten = (key: string, value: unknown) => {
  const text = JSON.stringify(value);
  return text === undefined || (text === "{}" && !alone.includes(key)) || defaults[key]?.includes(text);
};
// "Material.001" and "mat 12" are numbers from an exporter. "Steel 304" is a name.
const ownName = (name: string) => name.replace(/\.\d{3}$/, "").replace(/^(mat(erial)?|default|colou?r)?[\s._#-]*\d*$/i, "");

// Read what the meshes look like from the file itself, because the loader gets it without materials.
export async function looks(json: any, parser: GLTFParser) {
  // Only what a texture of a used material refers to, and in place: a view of a buffer is no copy.
  const images = new Map<number, string>(), read = new Map<string, string>();
  let total = 0;
  async function image(i: number) {
    const { bufferView, uri = "" } = json.images?.[i] ?? {};
    const view = json.bufferViews?.[bufferView], id = view ? [view.buffer, view.byteOffset, view.byteLength].join() : uri;
    if (images.has(i)) return;
    if (!read.has(id)) {
      let bytes: Uint8Array | undefined;
      if (view) bytes = new Uint8Array(await parser.getDependency("buffer", view.buffer), view.byteOffset ?? 0, view.byteLength);
      else if (/^data:[^,]*;base64,/i.test(uri)) bytes = Uint8Array.from(atob(uri.slice(uri.indexOf(",") + 1)), (c) => c.charCodeAt(0));
      else if (/^data:/i.test(uri)) bytes = new TextEncoder().encode(uri);
      total += bytes?.length ?? 0;
      if (total > standardBytes) throw new Error("The images in the glTF are larger than 100 MB.");
      read.set(id, bytes ? fingerprint(bytes) : separate + uri);
    }
    images.set(i, read.get(id)!);
  }
  // A texture can have an image for new readers and another one for the rest.
  const sources = (index: number): number[] => {
    const { source, extensions = {} } = json.textures?.[index] ?? {};
    return [source, ...Object.values<any>(extensions).map((e) => e?.source)].filter((i) => Number.isInteger(i));
  };

  const used = new Set<string>();
  function written(value: any, key: string, sets: Set<number>): any {
    if (typeof value === "number") return Number.isInteger(value) ? value : Number(Math.fround(value).toPrecision(4)); // 0.8 and the nearest 32-bit number
    if (key === "name") return ownName(String(value));
    if (Array.isArray(value)) return value.map((v) => written(v, "", sets));
    if (!value || typeof value !== "object") return value;
    const { index, extras, ...rest } = value;
    if (key.endsWith("Texture")) {
      const { wrapS, wrapT, magFilter } = json.samplers?.[json.textures?.[index]?.sampler] ?? {};
      rest.images = sources(index).map((i) => images.get(i)).join("+");
      rest.sampler = { wrapS, wrapT, nearest: magFilter === 9728 || undefined };
      used.add(rest.images);
      sets.add(rest.extensions?.KHR_texture_transform?.texCoord ?? rest.texCoord ?? 0);
    }
    if (key === "NV_materials_mdl") rest.list = json.extensions?.[key]; // the material only holds a number in it
    return Object.fromEntries(Object.keys(rest).sort().flatMap((k) => {
      const v = written(rest[k], k, sets);
      return unwritten(k, v) ? [] : [[k, v]];
    }));
  }

  const variantsOf = (primitive: any) => primitive.extensions?.KHR_materials_variants?.mappings ?? [];
  const textures = (value: any, key = ""): number[] =>
    !value || typeof value !== "object" ? []
      : [...(key.endsWith("Texture") ? [value.index] : []), ...Object.entries(value).flatMap(([k, v]) => textures(v, k))];
  const primitives = (json.meshes ?? []).flatMap((m: any) => m.primitives);
  const materials = new Set<number>(primitives.flatMap((p: any) => [p.material, ...variantsOf(p).map((v: any) => v.material)]));
  for (const i of new Set([...materials].flatMap((m) => textures(json.materials?.[m])).flatMap(sources))) await image(i);

  const known = new Map<string, Omit<Look, "world">>();
  function look(mesh: Mesh): Look {
    const { meshes = -1, primitives = 0 } = parser.associations.get(mesh) ?? {};
    const id = meshes + "/" + primitives;
    if (!known.has(id)) {
      const primitive = json.meshes[meshes].primitives[primitives], sets = new Set<number>();
      const text = (i: number) => written(json.materials?.[i] ?? {}, "", sets);
      const variants = variantsOf(primitive).map((v: any) =>
        [text(v.material), v.variants.map((i: number) => json.extensions?.KHR_materials_variants?.variants[i]?.name)]);
      const { attributes, index } = mesh.geometry;
      const material = JSON.stringify([text(primitive.material), ...variants, attributes.color ? "coloured" : ""]);
      const extra = [...[...sets].sort().map((n) => attributes[n ? "uv" + n : "uv"]), attributes.color].filter(Boolean);
      const indices = index?.count ?? attributes.position.count, placed = extra.length > 0;
      const faces = placed || json.meshes[meshes].primitives.length > 1 ? triangles() : undefined;
      known.set(id, { material, placed, faces, indices });

      // The same triangles with the same corners give the same sum, in any order and from any first corner,
      // but not when one is inside out.
      function triangles(): [number, number] {
        const sum: [number, number] = [0, 0], ends = [[0, 0], [0, 0], [0, 0]], float = new Float32Array(1), bits = new Uint32Array(float.buffer);
        for (let i = 0; i < indices; i += 3) {
          for (let corner = 0; corner < 3; corner++) {
            const at = index ? index.getX(i + corner) : i + corner;
            let [a, b] = seeds;
            for (const attribute of [attributes.position, ...extra])
              for (let k = 0; k < attribute.itemSize; k++) {
                float[0] = attribute.getComponent(at, k) + 0; // no -0
                a = mix(a, bits[0]);
                b = mix(b, bits[0]);
              }
            ends[corner] = [a, b];
          }
          for (const n of [0, 1]) {
            const edges = ends.map((end, k) => mix(mix(seeds[n], end[n]), ends[(k + 1) % 3][n]));
            sum[n] = (sum[n] + mix(seeds[n], edges[0] + edges[1] + edges[2])) | 0;
          }
        }
        return sum;
      }
    }
    return { ...known.get(id)!, world: mesh.matrixWorld.clone() };
  }
  return { look, used };
}

// The materials of a part, each with the fingerprint of its triangles. How they are split up over
// meshes makes no difference.
function materialsOf({ look = [] }: ParsedPart) {
  const found = new Map<string, [number, number]>();
  for (const { material, faces = [0, 0] } of look) {
    const sum = found.get(material) ?? [0, 0];
    found.set(material, [(sum[0] + faces[0]) | 0, (sum[1] + faces[1]) | 0]);
  }
  return found;
}

function sameTurn(a: ParsedPart, b: ParsedPart) {
  const [old, now] = [a, b].map((p) => [0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => p.look![0].world.elements[i]));
  return old.every((v, i) => Math.abs(v - now[i]) <= 1e-4 * Math.max(...old.map(Math.abs)));
}

const axes = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]];

// Where each material lies on a part, in numbers that barely depend on the triangles: the share of the
// surface, its centre and how it spreads around that, in the size of the part. Measured where the
// part stands, or in its own axes.
function cover({ positions, index, look = [] }: ParsedPart, own: boolean) {
  // The area, the centre and the products of the coordinates, for each material and for the whole part.
  const sums = new Map<string, Float64Array>(), all = new Float64Array(10);
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const corner = new Vector3(), p = new Float64Array(9), one = new Float64Array(10);
  let at = 0;
  for (const { material, indices, world } of look) {
    const sum = sums.get(material) ?? new Float64Array(10), back = own ? world.clone().invert() : undefined;
    sums.set(material, sum);
    for (const end = at + indices; at < end; at += 3) {
      for (let k = 0; k < 3; k++) {
        corner.fromArray(positions, 3 * index[at + k]);
        if (back) corner.applyMatrix4(back);
        corner.toArray(p, 3 * k);
      }
      for (let i = 0; i < 9; i++) {
        low[i % 3] = Math.min(low[i % 3], p[i]);
        high[i % 3] = Math.max(high[i % 3], p[i]);
      }
      const [ux, uy, uz, vx, vy, vz] = [p[3] - p[0], p[4] - p[1], p[5] - p[2], p[6] - p[0], p[7] - p[1], p[8] - p[2]];
      const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const area = (one[0] = Math.sqrt(nx * nx + ny * ny + nz * nz) / 2);
      for (let i = 0; i < 3; i++) one[1 + i] = (area * (p[i] + p[3 + i] + p[6 + i])) / 3;
      for (let k = 0; k < 6; k++) {
        const [i, j] = axes[k];
        const corners = p[i] * p[j] + p[3 + i] * p[3 + j] + p[6 + i] * p[6 + j];
        one[4 + k] = (area * (corners + (p[i] + p[3 + i] + p[6 + i]) * (p[j] + p[3 + j] + p[6 + j]))) / 12;
      }
      for (let i = 0; i < 10; i++) {
        sum[i] += one[i];
        all[i] += one[i];
      }
    }
  }
  const size = Math.hypot(...high.map((v, i) => v - low[i])) || 1, whole = all[0] || 1;
  return new Map([...sums].map(([material, sum]) => {
    const middle = [1, 2, 3].map((i) => sum[i] / (sum[0] || 1));
    const spread = axes.map(([i, j], k) => (sum[4 + k] / (sum[0] || 1) - middle[i] * middle[j]) / size ** 2);
    return [material, { area: sum[0] / whole, place: [...middle.map((v, i) => (v - all[1 + i] / whole) / size), ...spread] }];
  }));
}
// A few numbers can be equal for two patterns. They can only tell that something is different.
function similar(a: ParsedPart, b: ParsedPart) {
  // A part that was turned is alike in its own axes, and one that was exported in place where it stands.
  return [false, true].some((own) => {
    const [old, now] = [cover(a, own), cover(b, own)];
    return [...old].every(([material, { area, place }]) => {
      const other = now.get(material)!;
      return Math.abs(area - other.area) <= 0.01 * area && place.every((v, i) => Math.abs(v - other.place[i]) <= 0.001);
    });
  });
}

// Whether two parts differ in nothing but images that the other file does not have at all. The same picture can be
// packed in another way, and nobody unpacks it here. The triangles of each material and the places of its textures
// have to be equal, and so has everything else that is written about it.
function onlyImages(was: ReturnType<typeof materialsOf>, is: ReturnType<typeof materialsOf>, before: Set<string>, after: Set<string>) {
  const split = (materials: typeof was) => new Map([...materials].map(([text, faces]) => {
    const images: string[] = [];
    const rest = text.replace(/"images":"([^"]*)"/g, (_, list: string) => {
      images.push(...list.split("+"));
      return list.replace(/[^+]+/g, "*");
    });
    return [rest + faces, images];
  }));
  const [old, now] = [split(was), split(is)];
  return old.size === was.size && now.size === old.size && [...old].every(([key, images]) =>
    now.get(key)?.every((image, i) => image === images[i] || (!before.has(image) && !after.has(images[i]))));
}

// What to say about the look of two models. Without a texture and without a difference, nothing.
export function compareLooks(a: Parsed, b: Parsed, { report, scene }: { report: Report; scene: Scene }) {
  const textures = (b.images?.length ? b.images : a.images) ?? [];
  const said: string[] = [];
  let differs = true;
  if (a.images && b.images) {
    const listed = (is: (c: Report["changes"][number]) => boolean) => new Set(report.changes.filter(is).flatMap((c) => c.occ?.head ?? []));
    const reshaped = listed((c) => c.category === "geometry_modified");
    const turned = listed((c) => c.category === "position_modified" && Boolean(c.evidence?.turned));
    const [before, after] = [a.images, b.images].map((images) => new Set(images.flatMap((list) => list.split("+"))));
    let differ = 0, repacked = 0, moved = 0, open = 0;
    for (const [i, j] of scene.pairs) {
      const old = a.parts[i], now = b.parts[j], was = materialsOf(old), is = materialsOf(now);
      if (was.size !== is.size || [...was.keys()].some((k) => !is.has(k))) {
        if (onlyImages(was, is, before, after)) repacked++;
        else differ++;
      } else if (is.size < 2 && !now.look?.some((l) => l.placed)) continue; // one material all over
      else if (reshaped.has(j)) moved++; // an edit of the shape moves what is on it
      else if ([...was].every(([k, sum]) => sum.every((v, n) => v === is.get(k)![n])) && (turned.has(j) || sameTurn(old, now))) continue;
      else if (is.size > 1 && !similar(old, now)) differ++;
      else open++;
    }
    if (differ) said.push(`The material or texture of ${count(differ, "part")} differs.`);
    if (repacked) said.push(`The image files of ${count(repacked, "part")} differ, and may still show the same.`);
    const files = textures.filter((image) => image.includes(separate)).length;
    if (files) said.push(`${count(files, "texture")} in a separate file ${files === 1 ? "was" : "were"} not compared.`);
    differs = differ + repacked + open + files > 0;
    if (open || (moved && textures.length)) said.push(`Where colours and textures sit on ${count(open + moved, "part")} was not compared.`);
  } else if (textures.length) said.push("Only one of the files is a glTF, so the look was not compared.");
  if (!textures.length && !said.length) return;
  const materials = new Set(b.parts.flatMap((p) => p.look ?? []).map((l) => l.material));
  const counts: [string, number] = textures.length ? ["texture", textures.length] : ["material", materials.size];
  // Of a part that is listed as reshaped, it is no news that the look was not compared.
  return { ...leftOut([counts], said.join(" ")), differs };
}
