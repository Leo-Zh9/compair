import assert from "node:assert/strict";
import { test } from "node:test";
import decoder from "draco3d/draco_decoder_nodejs.js";
import encoder from "draco3d/draco_encoder_nodejs.js";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";

const draco = await encoder();
let starts = 0;
const reader = Object.assign(async () => assert.fail("no CAD reader needed for glTF"), { draco: () => (starts++, decoder()) });
const NAME = "KHR_draco_mesh_compression";

function box([x, y, z], at = 0) {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [at + (i & 1 ? x : 0), i & 2 ? y : 0, i & 4 ? z : 0]);
  return { corners, index: [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5] };
}
function pack({ corners, index }, bits = 14) {
  const mesh = new draco.Mesh(), builder = new draco.MeshBuilder(), made = new draco.Encoder(), out = new draco.DracoInt8Array();
  builder.AddFacesToMesh(mesh, index.length / 3, new Uint32Array(index));
  const id = builder.AddFloatAttributeToMesh(mesh, draco.POSITION, corners.length / 3, 3, new Float32Array(corners));
  made.SetAttributeQuantization(draco.POSITION, bits);
  made.SetEncodingMethod(draco.MESH_SEQUENTIAL_ENCODING); // which keeps the order and the number of the corners
  const length = made.EncodeMeshToDracoBuffer(mesh, out);
  return { id, bytes: Uint8Array.from({ length }, (_, i) => out.GetValue(i)) };
}
// Each shape is a node. `edit` changes the JSON of the file before it is written.
function glb(shapes, { packed = true, edit = () => {}, spoil = (bytes) => bytes } = {}) {
  const chunks = [], bufferViews = [], accessors = [];
  let end = 0;
  const view = (bytes) => {
    const whole = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    whole.set(bytes);
    chunks.push(whole);
    bufferViews.push({ buffer: 0, byteOffset: end, byteLength: bytes.length });
    end += whole.length;
    return bufferViews.length - 1;
  };
  const meshes = shapes.map(({ corners, index }) => {
    const [position, indices] = [accessors.length, accessors.length + 1];
    const [min, max] = [Math.min, Math.max].map((most) => [0, 1, 2].map((k) => corners.reduce((v, n, i) => (i % 3 === k ? most(v, n) : v), corners[k])));
    accessors.push({ componentType: 5126, type: "VEC3", count: corners.length / 3, min, max }, { componentType: 5125, type: "SCALAR", count: index.length });
    const primitive = { attributes: { POSITION: position }, indices };
    if (packed) {
      const { id, bytes } = pack({ corners, index });
      primitive.extensions = { [NAME]: { bufferView: view(spoil(bytes)), attributes: { POSITION: id } } };
    } else {
      accessors[position].bufferView = view(new Uint8Array(new Float32Array(corners).buffer));
      accessors[indices].bufferView = view(new Uint8Array(new Uint32Array(index).buffer));
    }
    return { primitives: [primitive] };
  });
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: shapes.map((_, i) => i) }], nodes: shapes.map(({ name }, mesh) => ({ name, mesh })),
    meshes, accessors, bufferViews, buffers: [{ byteLength: end }], ...(packed && { extensionsUsed: [NAME], extensionsRequired: [NAME] }),
  };
  edit(json);
  let text = new TextEncoder().encode(JSON.stringify(json));
  text = Uint8Array.from({ length: Math.ceil(text.length / 4) * 4 }, (_, i) => text[i] ?? 32);
  const word = (...values) => new Uint8Array(new Uint32Array(values).buffer);
  return { name: "model.glb", bytes: new Uint8Array(Buffer.concat([word(0x46546c67, 2, 28 + text.length + end, text.length, 0x4e4f534a), text, word(end, 0x004e4942), ...chunks])) };
}
const plate = { name: "plate", ...box([0.08, 0.04, 0.005]) }, pin = { name: "pin", ...box([0.005, 0.005, 0.03], 0.1) };
const changes = async (a, b) => (await compare(a, b, reader)).report.changes.map((c) => [c.name, c.category]);

test("a compressed glTF is compared with one that is not, and its edits are found", async () => {
  const old = glb([plate, pin]);
  assert.deepEqual(await changes(old, glb([plate, pin], { packed: false })), []);
  assert.deepEqual(await changes(old, glb([{ ...plate, ...box([0.08, 0.045, 0.005]) }, pin])), [["plate", "geometry_modified"]]);
  assert.deepEqual(await changes(old, glb([plate, pin], { edit: ({ nodes }) => (nodes[1].translation = [0, 0.02, 0]) })), [["pin", "position_modified"]]);
  assert.deepEqual(await changes(old, glb([plate])), [["pin", "removed"], ["pin", "quantity_changed"]]);
  const moved = (json) => {
    const data = Buffer.from(new Float32Array(24).fill(0.01).buffer);
    json.buffers.push({ byteLength: 96, uri: "data:application/octet-stream;base64," + data.toString("base64") });
    json.accessors.push({ componentType: 5126, type: "VEC3", count: 8, bufferView: json.bufferViews.push({ buffer: 1, byteLength: 96 }) - 1, min: [0, 0, 0], max: [1, 1, 1] });
    Object.assign(json.meshes[0], { weights: [1] }).primitives[0].targets = [{ POSITION: json.accessors.length - 1 }];
  };
  assert.deepEqual(await changes(glb([plate, pin], { edit: moved }), glb([plate, pin], { packed: false, edit: moved })), []);
  assert.deepEqual(await changes(old, glb([plate, pin], { edit: moved })), [["plate", "position_modified"]]);
  // The corners are exact to the step that the file was packed with.
  const { parts } = await model(old, "mm", reader);
  assert.deepEqual(parts.map((p) => [p.name, p.positions.length / 3, p.index.length / 3]), [["plate", 8, 12], ["pin", 8, 12]]);
  parts[0].positions.forEach((v, i) => assert.ok(Math.abs(v - 1000 * plate.corners[i]) <= 80 / 2 ** 14));
});

test("the reader of compressed shapes starts for a file that has some, listed or not", async () => {
  const count = async (file) => {
    starts = 0;
    const { parts } = await model(file, "mm", reader);
    return [starts, parts.reduce((sum, p) => sum + p.index.length / 3, 0)];
  };
  assert.deepEqual(await count(glb([plate, pin], { packed: false })), [0, 24]);
  assert.deepEqual(await count(glb([plate, pin], { packed: false, edit: (json) => (json.extensionsUsed = [NAME]) })), [0, 24]);
  assert.deepEqual(await count(glb([plate, pin])), [1, 24]);
  assert.deepEqual(await count(glb([plate, pin], { edit: (json) => { delete json.extensionsUsed; delete json.extensionsRequired; } })), [1, 24]);
  // A strip is unpacked as triangles, so the loader must not cut it up again.
  assert.deepEqual(await count(glb([plate], { edit: (json) => { json.meshes[0].primitives[0].mode = 5; json.accessors[1].count = 14; } })), [1, 12]);
});

test("damaged, forged and oversized compressed shapes end with a reason", async () => {
  const refused = (options, reason, use = reader) => assert.rejects(model(glb([plate, pin], options), "mm", use), (error) => reason.test(error.message) || assert.fail(error.message));
  const broken = /^This GLB file is damaged, and parts may be missing from it\./;
  await refused({ spoil: (bytes) => bytes.subarray(0, bytes.length / 2) }, broken);
  await refused({ spoil: (bytes) => bytes.fill(0, 20) }, broken);
  await refused({ spoil: () => new Uint8Array(0) }, broken);
  await refused({ spoil: (bytes) => (bytes.set([255, 255, 255, 255, 7], 11), bytes) }, broken); // two billion triangles
  const forged = (change) => ({ edit: (json) => change(json.meshes[0].primitives[0], json) });
  await refused(forged((p) => (p.extensions[NAME].attributes.POSITION = 9)), broken);
  await refused(forged((_, { accessors }) => (accessors[0].count = 9)), broken);
  await refused(forged((_, { accessors }) => (accessors[1].count = 33)), broken);
  await refused(forged((_, { accessors }) => (accessors[0].count = 7e6)), /oversized glTF accessor/);
  await refused(forged((_, { accessors }) => (accessors[0].type = "MAT4")), /oversized glTF accessor/);
  // The loader takes the unpacked corners, and would leave these out without a word.
  await refused(forged((_, json) => {
    const data = Buffer.from(new Uint8Array([0, 0, 0, 0, ...new Uint8Array(new Float32Array([1, 1, 1]).buffer)]));
    json.buffers.push({ byteLength: 16, uri: "data:application/octet-stream;base64," + data.toString("base64") });
    const at = json.bufferViews.push({ buffer: 1, byteLength: 2 }, { buffer: 1, byteOffset: 4, byteLength: 12 });
    json.accessors[0].sparse = { count: 1, indices: { bufferView: at - 2, componentType: 5123 }, values: { bufferView: at - 1 } };
  }), /oversized glTF accessor/);
  await refused({}, /^The reader of compressed shapes could not be loaded\. Try again\.$/, Object.assign(async () => {}, { draco: async () => { throw new TypeError("Failed to fetch"); } }));
  // One shape of 80,000 triangles that a file of 200 KB unpacks sixty times
  const side = 201, at = (x, y) => y * side + x, steps = Array.from({ length: (side - 1) ** 2 }, (_, i) => [i % (side - 1), Math.floor(i / (side - 1))]);
  const sheet = { name: "sheet", corners: Array.from({ length: side ** 2 }, (_, i) => [(i % side) / 100, Math.floor(i / side) / 100, 0]).flat(),
    index: steps.flatMap(([x, y]) => [at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)]) };
  const many = glb([sheet], { edit: ({ meshes: [{ primitives }] }) => {
    const [{ extensions, ...first }] = primitives, { bufferView, attributes } = extensions[NAME];
    for (let i = 0; i < 60; i++) primitives.push({ ...first, extensions: { [NAME]: { bufferView, attributes: { ...attributes, ["_" + i]: 0 } } } });
  } });
  await assert.rejects(model(many, "mm", reader), /^Error: The compressed glTF is too large when unpacked\. Choose a model with at most 4 million triangles\.$/);
});
