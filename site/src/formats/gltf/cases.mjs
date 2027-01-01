import { box, model } from "../../../scripts/shared-cases.mjs";

// One mesh and one node for each part, in metres
function gltfParts(parts, again) {
  const all = parts.map((part) => box(part, again)), corner = (p) => p.map((x) => Math.fround(x / 1000));
  const data = Buffer.concat(all.flatMap(({ points, triangles }) => [Buffer.from(new Float32Array(points.flatMap(corner)).buffer), Buffer.from(new Uint32Array(triangles.flat()).buffer)]));
  const limit = (points, pick) => [0, 1, 2].map((i) => pick(...points.map((p) => corner(p)[i]))), size = 96 + 144;
  return { data, doc: {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: parts.map((_, n) => n) }], nodes: parts.map(({ name }, n) => ({ name, mesh: n })),
    meshes: parts.map((_, n) => ({ primitives: [{ attributes: { POSITION: 2 * n }, indices: 2 * n + 1 }] })), buffers: [{ byteLength: data.length }],
    bufferViews: parts.flatMap((_, n) => [{ buffer: 0, byteOffset: n * size, byteLength: 96 }, { buffer: 0, byteOffset: n * size + 96, byteLength: 144 }]),
    accessors: all.flatMap(({ points }, n) => [{ bufferView: 2 * n, componentType: 5126, count: 8, type: "VEC3", min: limit(points, Math.min), max: limit(points, Math.max) },
      { bufferView: 2 * n + 1, componentType: 5125, count: 36, type: "SCALAR" }]),
  } };
}

const gltf = (...design) => {
  const { data, doc } = gltfParts(...design);
  doc.buffers[0].uri = "data:application/octet-stream;base64," + data.toString("base64");
  return JSON.stringify(doc);
};

const glb = (...design) => {
  const { data, doc } = gltfParts(...design), raw = JSON.stringify(doc), json = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4));
  const words = (...list) => Buffer.from(new Uint32Array(list).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + json.length + data.length, json.length, 0x4e4f534a), json, words(data.length, 0x004e4942), data]);
};

export const cases = {
  glb: [glb, model(), /GLB/], gltf: [gltf, model(), /GLTF/],
};
