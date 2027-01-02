import { maxTriangles, standardBytes } from "./limits.ts";
import { LoadingManager, Matrix4, Mesh, Vector3, type Object3D } from "three";
import { SaxesParser } from "saxes";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import "./daePrecision.ts";
import { ColladaLoader } from "three/examples/jsm/loaders/ColladaLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { DOMParser, Node } from "linkedom/worker";
import { flatten, OCCT_PARAMS, type OcctNode, type TessellationParams } from "../approx/flatten.ts";
import { compact } from "../approx/precision.ts";
import type { Parsed } from "../approx/diff.ts";
import { asciiStl } from "./stl/asciiStl.ts";
import { fromScene, part } from "./parts.ts";
import { addPiece, type Unmeasured } from "./helpers.ts";
import { freecad, freecadShown } from "./freecad/freecad.ts";
import { repairFaces } from "./faces.ts";
import { linear, materials } from "./colors.ts";
import { checkBuffers, checkDae, checkGlb, checkObj, checkText, damaged, hole } from "./damaged.ts";
import { damagedStep } from "./step/damagedStep.ts";
import { withoutEmptyHidden } from "./step/emptyHidden.ts";
import { verifyStepSphericalTrim } from "./step/stepSphericalTrim.ts";
import { looks } from "./look.ts";
import { noMesh, noShape } from "./noShape.ts";
import { modelReaders } from "./entries.ts";
import { sortLooseFaces } from "./iges/looseFaces.ts";
import { begun, incomplete, otherForm } from "./incomplete.ts";
import { shapeIds } from "./shapes.ts";
import { nameSolids } from "./step/solidNames.ts";
import type { Convert } from "./dwg/dwg.ts";
import { rhino } from "./rhino/rhino.ts";
import { ifc } from "./ifc/ifc.ts";
import { ext, units, type Unit } from "./settings.ts";
import { join, joinFaces, type CadMesh } from "./shells.ts";
import { onlySolids, partsElsewhere } from "./step/stepShapes.ts";
import { torn, undrawnFaces } from "./undrawn.ts";
import { meshText } from "./text.ts";
import { checkGltf, checkGroups, checkSparse, positionTargets } from "./unfold.ts";
import type { RhinoModule } from "rhino3dm";
import type { IfcAPI } from "web-ifc";
import { Damaged, unreadable, Unsupported } from "./unsupported.ts";

type CadResult = {
  success: boolean;
  root: OcctNode;
  meshes: CadMesh[];
};
// The CAD kernel can use 2 GB and does not give memory back. After a large file the next one gets a new kernel.
export function freshWhenFull(start: Reader): Reader {
  let kernel: ReturnType<Reader> | undefined;
  return async () => {
    if (kernel && size(await kernel) > 1e9) kernel = undefined;
    // Without memory it cannot start. A moment later there can be room.
    // A reader that did not arrive says nothing about the file.
    return (kernel ??= Promise.resolve().then(start).catch((error) => {
      kernel = undefined;
      throw new Error("The CAD reader could not be loaded. Try again.", { cause: error });
    }));
  };
}
// The kernel asks for a fifth more memory at a time. A step that would pass `limit` is refused, and the browser can
// refuse one too. The kernel then goes on without the memory: parts or triangles are missing, and it does not say so.
function watched<T>(read: () => T, limit = Infinity, over?: () => string) {
  const { prototype } = WebAssembly.Memory, { grow } = prototype;
  let short = false, stopped: string | undefined;
  prototype.grow = function (pages) {
    if (this.buffer.byteLength + pages * 65536 > limit) throw new RangeError((stopped ??= over!()));
    try {
      const before = grow.call(this, pages);
      short = false; // it asked for less, and that was there
      return before;
    } catch (error) {
      short = true;
      throw error;
    }
  };
  try {
    const result = read();
    return { result, short, stopped };
  } catch (error) {
    if (stopped === undefined && !short) throw error;
    return { short, stopped };
  } finally {
    prototype.grow = grow;
  }
}
const size = (kernel: object) => (kernel as { HEAP8?: Int8Array }).HEAP8?.length ?? 0;

type Kernel = Record<string, (bytes: Uint8Array, options: TessellationParams) => CadResult>;
// `limit` is the budget for the kernel's memory, in bytes. `over` is called once when a file asks for more, and returns
// what the visitor is told.
export type Reader = (() => Promise<Kernel>) & {
  limit?: { bytes: number; over: (file: Input) => string };
  dwg?: () => Promise<Convert>;
  rhino?: () => Promise<RhinoModule>; // a new one each time, so that its memory is free when the files are read
  ifc?: () => Promise<{ api: IfcAPI; locate?: (file: string) => string }>; // the same
};
export type Input = { name: string; bytes: Uint8Array; named?: string }; // named: the ending that it had, where that is not its type
const decoder = new TextDecoder();
const another = (kind: string) => new Damaged(`This is not ${kind} file, or it is damaged. Download or export it again.`);
function say(why?: string) {
  if (why) throw new Unsupported(why);
}
const atRest = "At least one model has bones or animations. It was compared at rest, and its movement was left out.";
const manager = new LoadingManager();
manager.setURLModifier((url) => {
  if (/^data:application\/(?:octet-stream|gltf-buffer);base64,/i.test(url)) return url;
  throw new Unsupported("External assets are disabled. Embed the geometry in one file.");
});

// These can change the shape, place or visibility of a part, or hold other shapes of it, also when
// the file lists them as optional.
const shapingExtensions = [
  "KHR_draco_mesh_compression", "EXT_mesh_gpu_instancing", "KHR_node_visibility", "CESIUM_RTC", "AGI_articulations", "MSFT_lod",
];
// These change how a part looks or describe it, or the loader reads them. The names come from the
// file, so one that is in neither list is refused without repeating it.
const harmlessExtensions = new Set([
  ...["anisotropy", "clearcoat", "diffuse_roughness", "diffuse_transmission", "dispersion", "emissive_strength", "ior", "iridescence",
    "pbrSpecularGlossiness", "retroreflection", "scatter", "sheen", "specular", "transmission", "unlit", "variants", "volume", "volume_scatter"].map((name) => "KHR_materials_" + name),
  "ADOBE_materials_clearcoat_specular", "ADOBE_materials_clearcoat_tint", "ADOBE_materials_thin_transparency",
  "EXT_materials_bump", "NV_materials_mdl", "KHR_lights_punctual", "EXT_lights_ies", "EXT_lights_image_based",
  "KHR_texture_basisu", "KHR_texture_transform", "EXT_texture_avif", "EXT_texture_webp", "MSFT_texture_dds",
  "MSFT_packing_normalRoughnessMetallic", "MSFT_packing_occlusionRoughnessMetallic",
  "KHR_xmp", "KHR_xmp_json_ld", "AGI_stk_metadata", "EXT_mesh_features", "EXT_mesh_manifold", "EXT_structural_metadata",
  "FB_geometry_metadata", "FB_ngon_encoding", "GODOT_single_root", "GRIFFEL_bim_data", "CESIUM_primitive_outline",
  "KHR_node_hoverability", "KHR_node_selectability",
  "KHR_animation_pointer", // only has an effect in animations, which are left out
  "KHR_mesh_quantization", "KHR_meshopt_compression", "EXT_meshopt_compression",
]);

export function finalizeCadRead(
  rootIn: OcctNode,
  meshesIn: CadMesh[],
  bytes: Uint8Array,
  type: string,
  scale: number,
  occtParams: TessellationParams = OCCT_PARAMS,
  damaged?: string,
  full = false,
): Parsed & { linearDeflection?: number } {
  const step = /^ste?p$/.test(type);
  if (step) nameSolids(bytes, rootIn, meshesIn);
  const sorted = type === "igs" || type === "iges" ? sortLooseFaces(bytes, rootIn, meshesIn) : undefined;
  const { root, meshes } = joinFaces(sorted?.root ?? rootIn, sorted?.meshes ?? meshesIn);
  const solid = step && onlySolids(bytes);
  const shapes = shapeIds(meshes.map((m) => ({ position: m.attributes.position.array, index: m.index.array })));
  const read = flatten(
    root,
    meshes.map((m, i) => {
      // The kernel returns double-precision coordinates; preserve them whenever
      // Float32 would consume the comparison error budget. Unit conversion comes first.
      const positions = compact(Float64Array.from(m.attributes.position.array, (x) => (type === "brep" ? x * scale : x)));
      const index = Uint32Array.from(m.index.array);
      const painted = m.brep_faces?.map(({ first, last, color }) => ({ color: linear(color ?? m.color), indices: 3 * (last - first + 1) })) ??
        [{ color: linear(m.color), indices: index.length }];
      return { name: m.name || "", partOf: m.partOf, ...(m.defId !== undefined && { defId: m.defId }), positions, index, shape: shapes[i], undrawn: undrawnFaces({ positions, index }, m.brep_faces), torn: solid && torn({ positions, index }), faces: m.brep_faces?.length, painted };
    }),
  );
  if (!read.parts.length) say(noShape(type, bytes));
  const elsewhere = step && partsElsewhere(bytes) && "Parts that are in other STEP files were not compared.";
  read.warning = [damaged, elsewhere].filter(Boolean).join(" ") || undefined;
  if (full && (read.parts.some((p) => p.undrawn) || meshes.some((m) => !m.index.array.length)))
    read.warning = `Faces or whole parts are missing, because the ${type.toUpperCase()} file needs more memory than a browser gives to it.`;
  if (step) verifyStepSphericalTrim(bytes, read);
  return { ...read, loose: sorted?.loose, places: sorted?.places, linearDeflection: occtParams.linearDeflection };
}

export async function readStepDef(
  bytes: Uint8Array,
  reader: Reader,
  occtParams: TessellationParams = OCCT_PARAMS,
  name = "part.step",
): Promise<{ meshes: CadMesh[]; full: boolean }> {
  const api = await reader();
  const { limit } = reader;
  const { result: r, short, stopped } = watched(() => api.ReadStepFile(bytes, occtParams), limit?.bytes, () => limit!.over({ name, bytes }));
  if (stopped !== undefined) throw new Error(stopped);
  if (short) throw new Error("The browser had no more memory for this STEP part. Close other tabs and compare again, or export the changed subassembly from both revisions.");
  const full = size(api) >= 2 ** 31 - 65536;
  if (full && !r?.meshes?.some((m) => m.index.array.length))
    throw new Error("This STEP part needs more memory than a browser gives to it. Export the changed subassembly from both revisions, or try the GitHub Action.");
  if (!r?.success) throw new Error(unreadable("step"));
  return { meshes: r.meshes, full };
}

// What the reading of one FreeCAD file takes from the other one: which objects it shows, and the shapes that both have.
export type Beside = { shown: Set<string>; shapes: Map<string, CadMesh | undefined> };
export function besideFreecad(base: Input, head: Input): [Beside, Beside] | undefined {
  if (ext(base.name) !== "fcstd" || ext(head.name) !== "fcstd") return;
  const shapes: Beside["shapes"] = new Map();
  return [{ shown: freecadShown(head.bytes), shapes }, { shown: freecadShown(base.bytes), shapes }];
}
function contentKey(bytes: Uint8Array) {
  let a = 2166136261, b = 5381;
  for (const byte of bytes) a = Math.imul(a ^ byte, 16777619), b = (Math.imul(b, 33) + byte) | 0;
  return [bytes.length, a, b].join();
}

// The shapes of a FreeCAD file, each read by the kernel once and put where the file shows it.
async function readFreecad(input: Input, reader: Reader, occtParams: TessellationParams, beside?: Beside) {
  const { parts, files, warning } = freecad(input.bytes, beside?.shown), none = new Unsupported("No part is shown in this FreeCAD file. Show the parts to compare and save it again.");
  if (!parts.length) throw none;
  const api = await reader(), { limit } = reader, shapes = beside?.shapes ?? new Map<string, CadMesh | undefined>(), keys = new Map<string, string>(), meshes: CadMesh[] = [];
  const root: OcctNode = { name: "", meshes: [], children: [] };
  for (const { name, path, file, matrix } of parts) {
    const key = keys.get(file) ?? contentKey(files[file]);
    keys.set(file, key);
    if (!shapes.has(key)) {
      if (incomplete("brep", files[file])) throw new Damaged("This FreeCAD file is damaged. Save or download it again.");
      const { result, short, stopped } = watched(() => api.ReadBrepFile(files[file], occtParams), limit?.bytes, () => limit!.over(input));
      if (stopped !== undefined) throw new Error(stopped);
      if (short || size(api) >= 2 ** 31 - 65536) throw new Error("This FreeCAD file needs more memory than the browser gives to it. Export the changed parts from both revisions as STEP.");
      const solid = result?.success ? result.meshes.filter((mesh) => mesh.index.array.length) : [];
      shapes.set(key, solid.length ? join(solid) : undefined); // only lines or points
    }
    const mesh = shapes.get(key);
    if (!mesh) continue;
    let parent = root;
    for (const step of path) {
      let next = parent.children.find((child) => child.name === step && !child.meshes.length);
      if (!next) parent.children.push((next = { name: step, meshes: [], children: [] }));
      parent = next;
    }
    const array = [...mesh.attributes.position.array], point = new Vector3();
    for (let i = 0; i < array.length; i += 3) point.fromArray(array, i).applyMatrix4(matrix).toArray(array, i);
    parent.children.push({ name, meshes: [meshes.length], children: [] });
    meshes.push({ ...mesh, name, attributes: { position: { array } } });
  }
  if (!meshes.length) throw none;
  const read = finalizeCadRead(root, meshes, input.bytes, "fcstd", 1, occtParams);
  return { ...read, warning: [warning, read.warning].filter(Boolean).join(" ") || undefined, unread: { what: "Hidden objects and colors", text: null } };
}

// The lines, points and curves of an OBJ file, which are taken out before the loader reads it.
function objWires(text: string, scale: number) {
  const all: Unmeasured = new Map(), vertices: number[][] = [];
  if (!/^[ \t]*(?:l|p|curv|curv2)[ \t]/m.test(text)) return all;
  for (const [, kind, rest] of text.matchAll(/^[ \t]*(v|l|p|curv|curv2|cstype|deg|bmat|step|parm)[ \t]+([^#\r\n]*)/gm)) {
    const values = rest.trim().split(/\s+/);
    const at = (from: string[]) => from.map((v) => vertices[parseInt(v) < 0 ? vertices.length + parseInt(v) : parseInt(v) - 1] ?? [NaN, NaN, NaN]);
    const words = (from: string[]) => from.map((v) => (Number.isFinite(+v) ? +v : v)).join(" ");
    if (kind === "v") vertices.push([0, 1, 2].map((i) => +values[i] * scale));
    else if (kind === "p") for (const point of at(values)) addPiece(all, "point", "", point);
    else if (kind === "l") at(values).forEach((point, i, line) => i && addPiece(all, "line segment", "", [...line[i - 1], ...point]));
    else if (kind === "curv") addPiece(all, "curve record", `curv ${words(values.slice(0, 2))} of ${values.length - 2}`, at(values.slice(2)).flat());
    else addPiece(all, "curve record", kind + " " + words(values));
  }
  return all;
}

// Whether a DAE says that its Z axis points up.
export const zUpDae = (bytes: Uint8Array) => /<up_axis>Z_UP<\/up_axis>/.test(meshText(bytes).replace(/<!--[^]*?-->/g, ""));

export async function rhinoModels(files: Input[], { rhino: start, limit }: Reader) {
  const module = await Promise.resolve().then(start).catch((error) => {
    throw new Error("The Rhino reader could not be loaded. Try again.", { cause: error });
  });
  if (!module) throw new Error("Rhino files cannot be read here.");
  return rhino(files, module, (file, read) => {
    const { result, short, stopped } = watched(read, limit?.bytes ?? 1e9, () => limit?.over(file) ?? "These Rhino files need too much memory. Choose smaller ones, or save them again in Rhino.");
    if (!result || short || stopped) throw new Error(stopped ?? unreadable("3dm"));
    return result;
  });
}

async function ifcModel(file: Input, { ifc: start, limit }: Reader) {
  const reader = await Promise.resolve().then(start).catch((error) => {
    throw new Error("The IFC reader could not be loaded. Try again.", { cause: error });
  });
  if (!reader) throw new Error("IFC files cannot be read here.");
  const read = await ifc(reader.api, reader.locate, file.bytes);
  const { result, short, stopped } = watched(read, limit?.bytes, () => limit!.over(file));
  if (!result || short || stopped) throw new Error(stopped ?? "This IFC file needs more memory than the browser gives to it. Export one storey, or try the GitHub Action.");
  return result;
}

// A glTF can leave out the scene, and even the nodes, when it only holds shapes for other files. Then all its nodes are
// shown, or its meshes.
function withScene(file: any) {
  if (file.scenes || !/^2\./.test(file.asset?.version)) return file; // what another version leaves out is not known
  if (!file.nodes?.length) file.nodes = (file.meshes ?? []).map((_: object, mesh: number) => ({ mesh }));
  const inside = new Set(file.nodes.flatMap(({ children = [] }: { children?: number[] }) => children));
  const all: number[] = [...file.nodes.keys()], roots = all.filter((node) => !inside.has(node)), reached = new Set(roots);
  for (const node of reached) for (const child of file.nodes[node]?.children ?? []) reached.add(child);
  // Nodes that hold each other have no root. They are damage, which is seen in a scene.
  file.scenes = [{ nodes: [...roots, ...all.filter((node) => !reached.has(node))] }];
  return file;
}

export async function model(
  { name, bytes }: Input,
  unit: Unit,
  reader: Reader,
  occtParams: TessellationParams = OCCT_PARAMS,
  asWritten = false, // keep the coordinates of a Z-up DAE, for a comparison with a file that is Z-up as written
  beside?: Beside,
): Promise<Parsed & { linearDeflection?: number }> {
  const type = ext(name),
    scale = units[unit];
  // Buffer.slice() (Node) can return a view into a larger allocation. Copy
  // exactly the supplied bytes for browser loaders, regardless of subtype.
  const raw = () => Uint8Array.from(bytes).buffer;
  if (modelReaders[type]) return modelReaders[type](bytes, scale);
  switch (type) {
    case "fcstd":
      return readFreecad({ name, bytes }, reader, occtParams, beside);
    case "3dm":
      return (await rhinoModels([{ name, bytes }], reader))[0];
    case "ifc":
      return ifcModel({ name, bytes }, reader);
    case "obj": {
      const text = meshText(bytes).replace(/\\\r?\n/g, ""); // a backslash continues a record
      if (/^[ \t]*surf\s/m.test(text)) throw new Unsupported("Export the OBJ as a mesh. Its free-form surfaces cannot be read.");
      if (!begun("obj", text)) throw another("an OBJ");
      const warning = checkObj(text);
      // One line or point record makes the loader drop every face of its object. It would also make a material for each
      // name, and only the shape is needed.
      const faces = text.replace(/^[ \t]*(?:[lp]|usemtl\s).*/gm, "");
      checkGroups(faces);
      const scene = new OBJLoader(manager).parse(faces);
      repairFaces(faces, scene, scale);
      // The loader skips these lines. They can hold more of the model.
      const besides = text.match(/^[ \t]*(?!(?:#|(?:v|vt|vn|f|l|p|o|g|s|usemtl|mtllib)(?!\S)))\S.*/gm)?.join("\n");
      const used = text.match(/^[ \t]*usemtl\s.*/gm)?.map((line) => line.trim()).join("\n");
      const { parts } = fromScene(scene, scale);
      if (!parts.length) say(noShape(type, bytes, text));
      return { parts, warning, besides, unmeasured: objWires(text, scale), unread: used === undefined ? undefined : { what: "Colors and materials", text: used } };
    }
    case "stl": {
      if (bytes.length < 15) throw new Error("This is not an STL file, or it is cut off. Download or export it again.");
      const count = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) : 0;
      // Binary STL stores three independent vertices per face. Read directly into
      // the comparison buffers without allocating normals or intermediate geometry.
      if (count * 50 + 84 === bytes.length) {
        if (count > maxTriangles) throw new Error("Choose a smaller STL.");
        if (hole(bytes, 84, bytes.length, 150)) throw damaged("STL");
        const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const positions = new Float32Array(count * 9);
        const index = new Uint32Array(count * 3);
        for (let face = 0; face < count; face++) {
          const start = 84 + face * 50 + 12;
          for (let i = 0; i < 9; i++) positions[face * 9 + i] = input.getFloat32(start + i * 4, true) * scale;
        }
        for (let i = 0; i < index.length; i++) index[i] = i;
        return { parts: [{ name: "Mesh", node: "Mesh", unnamed: true, path: ["Mesh"], positions, index }] };
      }
      if (bytes.length > standardBytes) throw new Error("STL files above 100 MB must be valid binary STL.");
      if (!/^\s*solid/i.test(meshText(bytes.subarray(0, 100))))
        throw new Error("This is not an STL file, or it is cut off. Download or export it again.");
      return { parts: [{ ...part("Mesh", [], asciiStl(checkText(meshText(bytes), "STL")), undefined, new Matrix4(), scale), unnamed: true }] };
    }
    case "dae": {
      // Without comments, which can lie between the numbers. A CDATA section can hold the signs of one.
      let text = meshText(bytes).replace(/(<!\[CDATA\[[^]*?\]\]>)|<!--[^]*?-->/g, "$1");
      checkDae(text);
      // The loader keeps only the last list of the triangles.
      text = text.replace(/<(triangles|polylist)\b[^>]*(?<!\/)>[^]*?<\/\1>/g, (all) => all.replace(/<\/p\s*>\s*<p\b[^>]*>/g, " "));
      // The loader skips strips and fans, and reads only one polygon of each polygons element.
      const partial =
        /<(?:\w+:)?(tristrips|trifans)\b/i.exec(text)?.[1].toLowerCase() ??
        (text.match(/<polygons\b[^]*?<\/polygons>/g)?.some((e) => e.match(/<ph?\b/g)?.[1]) && "polygons");
      const bones = Array.from(text.matchAll(/<vertex_weights\b[^]*?<vcount\b[^>]*>([^<]*)/g), ([, list]) => list.split(/\s+/)).flat();
      const refused = /<!DOCTYPE/i.test(text) ? "This is not a DAE file, or it has a DOCTYPE. Export it again without one."
        : /<(?:\w+:)?morph\b/i.test(text) ? "Export the DAE without morph targets."
        : bones.some((n) => +n > 4) ? "Export the model with at most four bones for each corner."
        : partial && `Export the DAE with triangles. Its "${partial}" elements cannot be read in full.`;
      new SaxesParser().write(meshText(bytes)).close(); // throws when the file is damaged, and names the line. The loader would skip that part
      if (refused) throw new Unsupported(refused);
      // The loader needs this element, but not what is in it. The standard has a value for each part of it.
      if (!/<asset\b/.test(text)) text = text.replace(/<COLLADA\b[^>]*>/, "$&<asset/>");
      const unit = /<unit\b[^>]*/.exec(/<asset\b[^>]*(?<!\/)>[^]*?<\/asset>/.exec(text)?.[0] ?? "")?.[0] ?? "";
      const named = /\sname\s*=\s*["']\s*[^\s"']/.test(unit), sized = /\s(?:meter\s*=|name\s*=\s*["']meter["'])/.test(unit);
      if (!globalThis.DOMParser) Object.assign(globalThis, { DOMParser, Node });
      // The loader would fetch the images. Without them a material has no color of its own to compare.
      const textured = /<texture\b/.test(text);
      text = text.replace(/<bump\b[^>]*(?<!\/)>[^]*?<\/bump>|<texture\b[^>]*?(?:\/>|>[^]*?<\/texture>)/g, "");
      const warning = [
        !sized && `At least one DAE file ${named ? "names a unit but not its size" : "does not name its unit"}. It was read in meters.`,
        textured && "At least one DAE file has textures. Its colors and textures were not compared.",
        /<(?:skin|animation)\b/.test(text) && atRest,
      ].filter(Boolean).join(" ") || undefined;
      const { scene } = new ColladaLoader(manager).parse(text, "")!;
      // linkedom gives the attributes of XML with these signs still escaped.
      const signs: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&#160;": "\u00a0" };
      scene.traverse((o) => { if (o.name) o.name = o.name.replace(/&(?:amp|lt|gt|#160);/g, (sign) => signs[sign]); });
      // The loader stands a Z-up model upright, as glTF and OBJ files are written.
      if (asWritten) scene.quaternion.identity();
      const { parts, unmeasured } = fromScene(scene, 1000, undefined, undefined, textured ? undefined : materials);
      const names: string[] = [];
      scene.traverse((o) => void (o instanceof Mesh && names.push(o.userData.beside ? o.parent!.name : "")));
      parts.forEach((p, i) => {
        if (!names[i]) return;
        p.name = p.node = names[i];
        p.path.pop();
        delete p.unnamed;
      });
      if (!parts.length) say(noShape(type, bytes, text));
      return { parts, warning, unmeasured };
    }
    case "gltf":
    case "glb": {
      const data = raw();
      const older = () => new Unsupported("Export the file as glTF 2.0. It holds glTF 1.0.");
      if (type === "glb" && new DataView(data).getUint32(8, true) > data.byteLength) throw new Error("This is not a GLB file, or it is cut off. Download or export it again.");
      if (type === "glb" && new DataView(data).getUint32(4, true) === 1) throw older();
      const length = type === "glb" ? new DataView(data).getUint32(12, true) : 0;
      const json = JSON.parse(decoder.decode(type === "glb" ? new Uint8Array(data, 20, length) : data));
      if (/^1\./.test(json.asset?.version)) throw older();
      withScene(json);
      // A file can also use one without listing it. That is not valid, but it is no reason to skip it.
      const extensions: string[] = [...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? []),
        ...[json, ...(json.nodes ?? [])].flatMap((o) => Object.keys(o.extensions ?? {}))];
      const shaping = shapingExtensions.find((name) => extensions.includes(name));
      if (shaping) throw new Unsupported(`Export the glTF without the extension ${shaping}.`);
      if (!extensions.every((name) => harmlessExtensions.has(name)))
        throw new Unsupported("Export the glTF without extensions. It uses one that is not supported, listed under extensionsUsed in the file.");
      for (const a of json.accessors ?? [])
        if (!Number.isInteger(a.count) || a.count < 0 || a.count > 6000000)
          throw new Error("Invalid or oversized glTF accessor. Export the file again.");
      const selected = json.scene === undefined ? 0 : json.scene;
      if (
        !Number.isInteger(selected) ||
        selected < 0 ||
        (json.scenes !== undefined && (!Array.isArray(json.scenes) || selected >= json.scenes.length))
      )
        throw new Error("Invalid glTF default scene.");
      const hasMorphs = checkGltf({ ...json, scene: selected });
      let unpacked = 0;
      for (const view of json.bufferViews ?? [])
        for (const name of ["EXT_meshopt_compression", "KHR_meshopt_compression"]) {
          const { count = 0, byteStride = 0 } = view.extensions?.[name] ?? {};
          unpacked += Math.abs(count * byteStride);
        }
      if (!(unpacked <= standardBytes)) throw new Error("The compressed glTF is larger than 100 MB when unpacked.");
      for (const b of json.buffers ?? []) if (b.uri) manager.resolveURL(b.uri);
      checkBuffers(type === "glb" ? "GLB" : "glTF", json.buffers, type === "glb" ? Math.max(0, data.byteLength - 28 - length) : undefined);
      if (type === "glb") checkGlb(bytes, 28 + length, json);
      if (!globalThis.ProgressEvent) Object.assign(globalThis, { ProgressEvent: class extends Event {} });
      const loader = new GLTFLoader(manager);
      // The loader reads every scene, but keeps the nodes of the last one only. Leave it the one to show.
      loader.register(({ json: file }) => {
        withScene(file).scenes = [file.scenes[selected]];
        file.scene = 0;
        // Only the shape is needed. Without materials no image is decoded or fetched.
        for (const mesh of file.meshes ?? []) for (const primitive of mesh.primitives) delete primitive.material;
        positionTargets(file);
        return { name: "one scene" };
      });
      loader.setMeshoptDecoder(MeshoptDecoder);
      const { scene, parser } = await loader.parseAsync(data, "");
      await checkSparse(json.accessors ?? [], (view) => parser.getDependency("bufferView", view));
      // The loader numbers equal names, removes characters from them and makes one mesh per material.
      // Take the names from the file, and make one part of each node.
      const node = (o: Object3D) => json.nodes?.[parser.associations.get(o)?.nodes ?? -1];
      scene.traverse((o) => {
        const from = node(o);
        if (from) o.name = from.name || json.meshes?.[from.mesh]?.name || (from.mesh === undefined ? "" : "mesh_" + from.mesh);
      });
      const { look, used } = await looks(json, parser);
      const owner = (mesh: Object3D) => {
        while (!node(mesh) && mesh.parent) mesh = mesh.parent;
        return mesh;
      };
      const warning = [
        (json.skins?.length || json.animations?.length) && atRest,
        hasMorphs && "Only the stored initial morph pose was compared. Alternate poses, inactive target shapes and morph animations were not evaluated.",
      ].filter(Boolean).join(" ") || undefined;
      const { parts, unmeasured } = fromScene(scene, 1000, owner, look);
      if (!parts.length) say(noMesh(type === "glb" ? "GLB" : "glTF", json.meshes));
      return { parts, unmeasured, images: [...used], warning, ...(json.scenes?.length > 1 && { gltfScenes: { selected, total: json.scenes.length } }) };
    }
    default: {
      const step = /^ste?p$/.test(type), lost = step ? damagedStep(bytes) : undefined;
      const api = await reader();
      const method =
        type === "brep" ? "ReadBrepFile" : type === "igs" || type === "iges" ? "ReadIgesFile" : "ReadStepFile";
      if (method !== "ReadStepFile" && incomplete(type, bytes))
        throw new Damaged(`This ${type.toUpperCase()} file is cut off or damaged. A part of it is missing. Download or export it again.`);
      const { limit } = reader, sound = step ? withoutEmptyHidden(bytes) : bytes;
      const { result: r, short, stopped } = watched(() => api[method](sound, occtParams), limit?.bytes, () => limit!.over({ name, bytes }));
      // What a kernel read without the memory that it asked for is never a result.
      if (stopped !== undefined) throw new Error(stopped);
      if (short) throw new Error(`The browser had no more memory for this ${type.toUpperCase()} file. Close other tabs and compare again, or export the changed subassembly from both revisions.`);
      // At its own limit it does not ask. It says that all is well and gives no shapes, or shapes without triangles, or it fails.
      const full = size(api) >= 2 ** 31 - 65536;
      if (full && !r?.meshes?.some((m) => m.index.array.length))
        throw new Error(`This ${type.toUpperCase()} file needs more memory than a browser gives to it. Export the changed subassembly from both revisions${step ? ", or try the GitHub Action" : ""}.`);
      if (!r?.success) {
        const head = decoder.decode(bytes.subarray(0, 1000)), other = otherForm(type, head);
        if (other) throw new Unsupported(other);
        if (!begun(type, head)) throw another(type === "brep" ? "a BREP" : step ? "a STEP" : "an IGES");
        say(noShape(type, bytes));
        throw new Error(unreadable(type));
      }
      return finalizeCadRead(r.root, r.meshes, bytes, type, scale, occtParams, lost, full);
    }
  }
}
