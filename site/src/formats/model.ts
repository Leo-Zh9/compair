import { maxTriangles, standardBytes } from "./limits.ts";
import { LoadingManager, Matrix4, type Object3D } from "three";
import { SaxesParser } from "saxes";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ColladaLoader } from "three/examples/jsm/loaders/ColladaLoader.js";
import { DOMParser, Node } from "linkedom/worker";
import { flatten, OCCT_PARAMS, type OcctNode } from "../approx/flatten.ts";
import type { Parsed } from "../approx/diff.ts";
import { fromScene, fromGeometry } from "./parts.ts";
import { repairFaces } from "./faces.ts";
import { threeMF } from "./threeMF.ts";
import { ext, units, type Unit } from "./settings.ts";
import { Unsupported } from "./unsupported.ts";

type CadResult = {
  success: boolean;
  root: OcctNode;
  meshes: { name: string; attributes: { position: { array: number[] } }; index: { array: number[] } }[];
};
export type Reader = () => Promise<Record<string, (bytes: Uint8Array, options: typeof OCCT_PARAMS) => CadResult>>;
export type Input = { name: string; bytes: Uint8Array };
const decoder = new TextDecoder();
const manager = new LoadingManager();
manager.setURLModifier((url) => {
  if (/^data:application\/(?:octet-stream|gltf-buffer);base64,/i.test(url)) return url;
  throw new Unsupported("External assets are disabled. Embed the geometry in one file.");
});

export async function model({ name, bytes }: Input, unit: Unit, reader: Reader): Promise<Parsed> {
  const type = ext(name),
    scale = units[unit];
  const raw = () => bytes.slice().buffer as ArrayBuffer;
  switch (type) {
    case "3mf":
      return threeMF(bytes);
    case "obj": {
      const text = decoder.decode(bytes).replace(/\\\r?\n/g, ""); // a backslash continues a record
      if (/^[ \t]*surf\s/m.test(text)) throw new Unsupported("Export the OBJ as a mesh. Its free-form surfaces cannot be read.");
      // One line or point record makes the loader drop every face of its object.
      const faces = text.replace(/^[ \t]*[lp].*/gm, "");
      const scene = new OBJLoader(manager).parse(faces);
      repairFaces(faces, scene);
      return fromScene(scene, scale);
    }
    case "stl": {
      if (bytes.length < 15) throw new Error("Incomplete STL file.");
      const count = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) : 0;
      // Binary STL stores three independent vertices per face. Read directly into
      // the comparison buffers without allocating normals or intermediate geometry.
      if (count * 50 + 84 === bytes.length) {
        if (count > maxTriangles) throw new Error("Choose a smaller STL.");
        const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const positions = new Float32Array(count * 9);
        const index = new Uint32Array(count * 3);
        for (let face = 0; face < count; face++) {
          const start = 84 + face * 50 + 12;
          for (let i = 0; i < 9; i++) positions[face * 9 + i] = input.getFloat32(start + i * 4, true) * scale;
        }
        for (let i = 0; i < index.length; i++) index[i] = i;
        return { parts: [{ name: "Mesh", node: "Mesh", path: ["Mesh"], positions, index }] };
      }
      if (bytes.length > standardBytes) throw new Error("STL files above 100 MB must be valid binary STL.");
      if (!/^\s*solid/i.test(decoder.decode(bytes.subarray(0, 100))))
        throw new Error("Invalid STL triangle count.");
      return { parts: [fromGeometry(new STLLoader().parse(raw()), "Mesh", new Matrix4(), scale)] };
    }
    case "dae": {
      const text = decoder.decode(bytes);
      // The loader skips strips and fans, and reads only one polygon of each polygons element.
      const partial =
        /<(?:\w+:)?(tristrips|trifans)\b/i.exec(text)?.[1].toLowerCase() ??
        (text.match(/<polygons\b[^]*?<\/polygons>/g)?.some((e) => e.match(/<ph?\b/g)?.[1]) && "polygons");
      const refused = /<!DOCTYPE|<(?:\w+:)?(?:image|controller)\b/i.test(text)
        ? "Export a static DAE without textures or controllers."
        : partial && `Export the DAE with triangles. Its "${partial}" elements cannot be read in full.`;
      if (refused) {
        new SaxesParser().write(text).close(); // throws when the file is damaged
        throw new Unsupported(refused);
      }
      if (!globalThis.DOMParser) Object.assign(globalThis, { DOMParser, Node });
      return fromScene(new ColladaLoader(manager).parse(text, "")!.scene, 1000);
    }
    case "gltf":
    case "glb": {
      const data = raw();
      if (type === "glb" && new DataView(data).getUint32(8, true) > data.byteLength) throw new Error("Incomplete GLB file.");
      const json = JSON.parse(
        decoder.decode(type === "glb" ? new Uint8Array(data, 20, new DataView(data).getUint32(12, true)) : data),
      );
      if (json.images?.length || json.skins?.length || json.extensionsRequired?.length || json.animations?.length)
        throw new Unsupported("Export a static, uncompressed glTF without textures or required extensions.");
      for (const a of json.accessors ?? [])
        if (!Number.isInteger(a.count) || a.count < 0 || a.count > 6000000)
          throw new Error("Invalid or oversized glTF accessor.");
      for (const b of json.buffers ?? []) if (b.uri) manager.resolveURL(b.uri);
      if (!globalThis.ProgressEvent) Object.assign(globalThis, { ProgressEvent: class extends Event {} });
      const loader = new GLTFLoader(manager);
      // The loader reads every scene, but keeps the nodes of the last one only. Leave it the one to show.
      loader.register(({ json: file }) => {
        if (file.scenes) file.scenes = [file.scenes[file.scene || 0]];
        file.scene = 0;
        return { name: "one scene" };
      });
      const { scene, parser } = await loader.parseAsync(data, "");
      // The loader numbers equal names, removes characters from them and makes one mesh per material.
      // Take the names from the file, and make one part of each node.
      const node = (o: Object3D) => json.nodes?.[parser.associations.get(o)?.nodes ?? -1];
      scene.traverse((o) => {
        const from = node(o);
        if (from) o.name = from.name || json.meshes?.[from.mesh]?.name || (from.mesh === undefined ? "" : "mesh_" + from.mesh);
      });
      return fromScene(scene, 1000, (mesh) => {
        while (!node(mesh) && mesh.parent) mesh = mesh.parent;
        return mesh;
      });
    }
    default: {
      const api = await reader();
      const method =
        type === "brep" ? "ReadBrepFile" : type === "igs" || type === "iges" ? "ReadIgesFile" : "ReadStepFile";
      const r = api[method](bytes, OCCT_PARAMS);
      if (!r?.success) throw new Error("Could not read " + type.toUpperCase() + " geometry.");
      return flatten(
        r.root,
        r.meshes.map((m) => ({
          name: m.name || "",
          positions: Float32Array.from(m.attributes.position.array, (x) => (type === "brep" ? x * scale : x)),
          index: Uint32Array.from(m.index.array),
        })),
      );
    }
  }
}
