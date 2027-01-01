// Unpack the shapes of a glTF that Draco compressed. A few bytes can announce millions of corners, so what one file
// unpacks to and the memory for it have a limit.
import { BufferAttribute, BufferGeometry } from "three";
import type { DecoderModule } from "draco3d";
import type { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { maxTriangles } from "../limits.ts";
import { watched } from "../memory.ts";

export type Draco = DecoderModule;
const memory = 1e9; // bytes
const arrays = { Int8Array, Uint8Array, Int16Array, Uint16Array, Uint32Array, Float32Array };
type Kind = keyof typeof arrays;
const codes = { Int8Array: "DT_INT8", Uint8Array: "DT_UINT8", Int16Array: "DT_INT16", Uint16Array: "DT_UINT16", Uint32Array: "DT_UINT32", Float32Array: "DT_FLOAT32" } as const;

const tooLarge = () => new Error("The compressed glTF is too large when unpacked. Choose a model with at most 4 million triangles.");

// What the loader asks of its Draco reader. One that failed is not used again, so each file starts its own.
export function dracoLoader(start: (() => Promise<Draco>) | undefined, damaged: () => Error) {
  let started: Promise<Draco> | undefined, left = 3 * maxTriangles; // corners of triangles, or points
  async function unpack(packed: ArrayBuffer, ids: Record<string, number>, kinds: Record<string, Kind>) {
    const draco = await (started ??= Promise.resolve().then(start).catch((error) => {
      throw new Error("The reader of compressed shapes could not be loaded. Try again.", { cause: error });
    }) as Promise<Draco>);
    if (left < 0) throw tooLarge();
    const read = () => {
      const bytes = new Int8Array(packed), geometry = new BufferGeometry();
      const decoder = new draco.Decoder(), buffer = new draco.DecoderBuffer(), mesh = new draco.Mesh();
      buffer.Init(bytes, bytes.length);
      const status = decoder.DecodeBufferToMesh(buffer, mesh);
      if (!status.ok()) return undefined;
      const points = mesh.num_points(), corners = 3 * mesh.num_faces();
      left -= Math.max(points, corners);
      if (left < 0) throw tooLarge();
      const copy = <K extends Kind>(kind: K, length: number, fill: (size: number, at: number) => void) => {
        const list = arrays[kind], size = length * list.BYTES_PER_ELEMENT, at = draco._malloc(size);
        if (!at && size) throw tooLarge();
        fill(size, at);
        const values = new list(draco.HEAP8.buffer as ArrayBuffer, at, length).slice();
        draco._free(at);
        return values;
      };
      for (const [name, kind] of Object.entries(kinds)) {
        const attribute = decoder.GetAttributeByUniqueId(mesh, ids[name]);
        if (!(attribute as unknown as { ptr: number }).ptr) return undefined;
        const each = attribute.num_components();
        geometry.setAttribute(name, new BufferAttribute(copy(kind, points * each, (size, at) =>
          decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco[codes[kind]], size, at)), each));
      }
      geometry.setIndex(new BufferAttribute(copy("Uint32Array", corners, (size, at) => decoder.GetTrianglesUInt32Array(mesh, size, at)), 1));
      for (const one of [status, mesh, buffer, decoder]) draco.destroy(one);
      return geometry;
    };
    let failed: unknown;
    const { result, short, stopped } = watched(() => {
      try {
        return read();
      } catch (error) {
        failed = error;
      }
    }, memory, () => "too large");
    if (short || stopped || left < 0) throw tooLarge();
    if (!result) throw Object.assign(damaged(), { cause: failed });
    return result;
  }
  return {
    preload() {},
    decodeDracoFile: (packed: ArrayBuffer, done: (geometry: BufferGeometry) => void, ids: Record<string, number>, kinds: Record<string, Kind>, _: string, fail: (error: unknown) => void) =>
      void unpack(packed, ids, kinds).then(done).catch(fail),
  } as unknown as DRACOLoader;
}
