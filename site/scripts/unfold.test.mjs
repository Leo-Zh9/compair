import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { robot } from "../src/formats/robot.ts";
import { checkGltf } from "../src/formats/unfold.ts";

const bytes = (text) => new TextEncoder().encode(text), file = (name, text) => ({ name, bytes: typeof text === "string" ? bytes(text) : text });
const kernel = async () => assert.fail("no kernel is needed");
const open = (name, text) => model(file(name, text), "mm", kernel);
const many = { message: "The file places its parts too many times. Choose an assembly with at most 5,000 parts." };
const steps = (n, one) => Array.from({ length: n }, (_, i) => one(i)).join("");

// A part, and n assemblies that each hold the one before it twice.
const dae = (n, place = `<instance_node url="#n${n}"/>`) => `<?xml version="1.0"?><COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset>
<library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="9">0 0 0 9 0 0 0 9 0</float_array><technique_common><accessor source="#a" count="3" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v"><input semantic="POSITION" source="#p"/></vertices><triangles count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles></mesh></geometry></library_geometries>
<library_nodes><node id="n0"><instance_geometry url="#g"/></node>${steps(n, (i) => `<node id="n${i + 1}"><instance_node url="#n${i}"/><instance_node url="#n${i}"/></node>`)}</library_nodes>
<library_visual_scenes><visual_scene id="s"><node>${place}</node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`;

test("a small DAE that places its parts a million times is refused before the copies are made", async () => {
  const started = performance.now();
  await assert.rejects(open("a.dae", dae(40)), many);
  assert.ok(performance.now() - started < 3000);
  await assert.rejects(compare(file("a.dae", dae(16)), file("a.dae", dae(1)), kernel), many);
  assert.equal((await open("a.dae", dae(12))).parts.length, 4096);
  await assert.rejects(open("a.dae", dae(1).replace('url="#n0"', 'url="#n1"')), many); // contains itself
});

test("a glTF is refused when its scene places nodes too often or its accessors are only announced", async () => {
  const points = Buffer.from(new Float32Array([0, 0, 0, 9, 0, 0, 0, 9, 0]).buffer).toString("base64");
  const gltf = (scene, nodes, more = {}) => JSON.stringify({
    asset: { version: "2.0" }, scenes: [{ nodes: scene }], nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36, uri: "data:application/octet-stream;base64," + points }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }], ...more,
  });
  assert.equal((await open("a.gltf", gltf([0], [{ children: [1, 2] }, { mesh: 0 }, { mesh: 0 }]))).parts.length, 2);
  await assert.rejects(open("a.gltf", gltf(Array(30000).fill(0), [{ mesh: 0 }])), many);
  const chain = Array.from({ length: 1000 }, (_, i) => (i < 999 ? { children: [i + 1] } : { mesh: 0 }));
  await assert.rejects(open("a.gltf", gltf([...chain.keys()], chain)), many);
  await assert.rejects(open("a.gltf", gltf([0], [{ mesh: 0, children: [0] }])), many);
  await assert.rejects(open("a.gltf", gltf([0], [{ mesh: 0 }], { meshes: [{ primitives: Array(50000).fill({ attributes: { POSITION: 0 } }) }] })), many);
  const empty = (count) => ({ accessors: [{ count }, { count, bufferView: 0 }, { count }] });
  checkGltf(empty(3e6));
  assert.throws(() => checkGltf(empty(3e6 + 1)), { message: "Invalid or oversized glTF accessor. Export the file again." });
  checkGltf({});
});

test("too many groups, robot shapes and letters are refused before they are built", async () => {
  const obj = "v 0 0 0\nv 9 0 0\nv 0 9 0\nf 1 2 3\n";
  assert.equal((await open("a.obj", obj + "g a\n".repeat(50000))).parts.length, 1);
  await assert.rejects(open("a.obj", obj + "g a\n".repeat(50001)), { message: "Choose an OBJ with at most 5,000 parts and 50,000 groups." });
  // Materials make no parts, and the report still compares their names.
  const colored = await open("a.obj", obj + "usemtl red\nf 1 2 3\nusemtl blue\nf 1 2 3\n");
  assert.deepEqual([colored.parts.length, colored.parts[0].index.length, colored.unread.text], [1, 9, "usemtl red\nusemtl blue"]);
  const arm = (n) => `<robot name="r"><link name="a">${'<visual><geometry><box size="1 1 1"/></geometry></visual>'.repeat(n)}</link></robot>`;
  assert.equal(robot(arm(5000)).items.size, 1);
  assert.throws(() => robot(arm(5001)), { message: "Choose a robot with at most 5,000 shapes." });

  const long = { message: "The names of the parts are too long. Shorten them and export the file again." };
  const mesh = (id, name) => `<object id="${id}" name="${name}"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;
  const print = (length) => zipSync({ "3D/a.model": strToU8(`<model><resources>${mesh(1, "n".repeat(length))}</resources><build>${'<item objectid="1"/>'.repeat(1000)}</build></model>`) });
  const box = file("b.3mf", print(3));
  assert.equal((await compare(box, box, kernel)).scene.head.length, 1000);
  assert.equal((await open("a.3mf", print(10000))).parts.length, 1000);
  await assert.rejects(open("a.3mf", print(10001)), long);
  const named = (length) => file("a.dae", dae(11, `<instance_node url="#n11"/>`).replace('<node id="n10">', `<node id="n10" name="${"n".repeat(length)}">`));
  await assert.rejects(compare(named(5000), named(3), kernel), long);
});
