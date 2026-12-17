import { LoadingManager, Matrix4 } from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ColladaLoader } from "three/examples/jsm/loaders/ColladaLoader.js";
import { DOMParser, Node } from "linkedom/worker";
import { flatten, OCCT_PARAMS, type OcctNode } from "../approx/flatten.ts";
import type { Parsed } from "../approx/diff.ts";
import { fromScene, fromGeometry } from "./parts.ts";
import { threeMF } from "./threeMF.ts";
import { ext, units, type Unit } from "./settings.ts";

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
  throw new Error("External assets are disabled. Embed the geometry in one file.");
});

export async function model({ name, bytes }: Input, unit: Unit, reader: Reader): Promise<Parsed> {
  const type = ext(name),
    scale = units[unit];
  const raw = () => bytes.slice().buffer as ArrayBuffer;
  switch (type) {
    case "3mf":
      return threeMF(bytes);
    case "obj":
      return fromScene(new OBJLoader(manager).parse(decoder.decode(bytes)), scale);
    case "stl": {
      if (bytes.length < 15) throw new Error("Incomplete STL file.");
      const count = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) : 0;
      if (count * 50 + 84 !== bytes.length && !/^\s*solid/i.test(decoder.decode(bytes.subarray(0, 100))))
        throw new Error("Invalid STL triangle count.");
      return { parts: [fromGeometry(new STLLoader().parse(raw()), "Mesh", new Matrix4(), scale)] };
    }
    case "dae": {
      const text = decoder.decode(bytes);
      if (/<!DOCTYPE|<(?:\w+:)?(?:image|controller)\b/i.test(text))
        throw new Error("Export a static DAE without textures or controllers.");
      if (!globalThis.DOMParser) Object.assign(globalThis, { DOMParser, Node });
      return fromScene(new ColladaLoader(manager).parse(text, "")!.scene, 1000);
    }
    case "gltf":
    case "glb": {
      const data = raw();
      const json = JSON.parse(
        decoder.decode(type === "glb" ? new Uint8Array(data, 20, new DataView(data).getUint32(12, true)) : data),
      );
      if (json.images?.length || json.skins?.length || json.extensionsRequired?.length || json.animations?.length)
        throw new Error("Export a static, uncompressed glTF without textures or required extensions.");
      for (const a of json.accessors ?? [])
        if (!Number.isInteger(a.count) || a.count < 0 || a.count > 6000000)
          throw new Error("Invalid or oversized glTF accessor.");
      for (const b of json.buffers ?? []) if (b.uri) manager.resolveURL(b.uri);
      if (!globalThis.ProgressEvent) Object.assign(globalThis, { ProgressEvent: class extends Event {} });
      const gltf = await new GLTFLoader(manager).parseAsync(data, "");
      return fromScene(gltf.scene, 1000);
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
