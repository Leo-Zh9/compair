import assert from "node:assert/strict";
import { test } from "node:test";
import { model } from "../src/formats/model.ts";
import { compare } from "../src/formats/compare.ts";

const settings = { base: "mm", head: "mm", tolerance: 0.001 };
// Independently authored triangle and two additive deltas: the third corner
// moves from (0.5, 0.5, 0) to (0.5, 1.5, 0) at equal half weights.
const fixture = () => {
  const bytes = Buffer.alloc(108), values = [0,0,0, 1,0,0, .5,.5,0, 0,0,0, 0,0,0, -1,1,0, 0,0,0, 0,0,0, 1,1,0];
  values.forEach((v, i) => bytes.writeFloatLE(v, i * 4));
  return {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "Panel", mesh: 0 }], meshes: [{ weights: [.5,.5], primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 1 }, { POSITION: 2 }] }] }],
    buffers: [{ byteLength: bytes.length, uri: "data:application/octet-stream;base64," + bytes.toString("base64") }],
    bufferViews: [0,1,2].map(i => ({ buffer: 0, byteOffset: i * 36, byteLength: 36 })),
    accessors: [0,1,2].map(i => ({ bufferView: i, componentType: 5126, count: 3, type: "VEC3", min: [i===1?-1:0,0,0], max: [1,1,0] })),
  };
};
function file(json, glb = false) {
  if (!glb) return { name: "panel.gltf", bytes: Buffer.from(JSON.stringify(json)) };
  const copy = structuredClone(json), bin = Buffer.from(copy.buffers[0].uri.split(",")[1], "base64");
  delete copy.buffers[0].uri;
  const raw = Buffer.from(JSON.stringify(copy)), size = Math.ceil(raw.length / 4) * 4, padded = Math.ceil(bin.length / 4) * 4;
  const bytes = Buffer.alloc(28 + size + padded);
  bytes.fill(32,20,20+size);
  [0x46546c67, 2, bytes.length, size, 0x4e4f534a].forEach((v,i) => bytes.writeUInt32LE(v, i *4));
  raw.copy(bytes,20);
  bytes.writeUInt32LE(padded,20+size); bytes.writeUInt32LE(0x004e4942,24+size);
  bin.copy(bytes,28+size);
  return { name: "panel.glb", bytes };
}
for (const glb of [false, true]) test((glb ? "GLB" : "glTF") + " stored pose, zero override, report and rendered geometry", async () => {
  const json = fixture(), a = file(json, glb);
  const parsed = await model(a, "mm");
  assert.deepEqual([...parsed.parts[0].positions], [0,0,0,1000,0,0,500,1500,0]);
  const changed = structuredClone(json);
  changed.nodes[0].weights = [0,0];
  const b = file(changed, glb), next = await model(b, "mm");
  assert.deepEqual([...next.parts[0].positions], [0,0,0,1000,0,0,500,500,0]);
  const result = await compare(a,b,undefined,settings);
  assert.ok(result.report.changes.some(c => c.category === "geometry_modified"), JSON.stringify(result.report.changes));
  assert.ok(result.scene.meshes.some(m => Array.from(m.positions).includes(1500)));
  const same = await compare(a,a,undefined,settings);
  assert.deepEqual(same.report.changes, []);
});
test("shared meshes keep distinct weights and retain equal pose grouping under translated copies", async () => {
  const gltf = fixture();
  gltf.nodes.push({ name: "Changed", mesh: 0, weights: [1,0], translation: [2,0,0] },
    { name: "Copy", mesh: 0, translation: [4,0,0] });
  gltf.scenes[0].nodes = [0,1,2];
  const {parts} = await model(file(gltf),"mm");
  assert.deepEqual([...parts[0].positions], [0,0,0,1000,0,0,500,1500,0]);
  assert.deepEqual([...parts[1].positions], [2000,0,0,3000,0,0,1500,1500,0]);
  assert.deepEqual([...parts[2].positions], [4000,0,0,5000,0,0,4500,1500,0]);
  assert.notEqual(parts[0].shape,parts[1].shape);
  assert.equal(parts[0].shape,parts[2].shape);
});
test("signed weights and reflected, nonuniform placement preserve winding", async () => {
  const gltf = fixture();
  Object.assign(gltf.nodes[0],{weights:[-1,2],scale:[-2,3,1],translation:[100,0,0]});
  const {parts:[p]} = await model(file(gltf),"mm");
  assert.deepEqual([...p.positions], [100000,0,0,98000,0,0,93000,4500,0]);
  assert.deepEqual([...p.index],[1,0,2]);
});
test("unsupported and malformed targets are refused rather than flattened", async () => {
  const cases = [
    g => g.meshes[0].primitives[0].targets[1] = { NORMAL: 2 },
    g => g.meshes[0].primitives[0].targets[1] = { POSITION: 2, NORMAL: 1 },
    g => g.meshes[0].primitives.push({ attributes: { POSITION: 0 } }),
    g => g.nodes[0].skin = 0,
    g => g.nodes[0].weights = [0],
    g => g.meshes[0].weights = [0, null],
    g => g.accessors[2].count = 2,
    g => g.meshes[0].primitives[0].targets[1].POSITION = 99,
    g => g.meshes[0].primitives[0].mode = 1,
  ];
  for (const alter of cases) {
    const gltf=fixture(); alter(gltf);
    await assert.rejects(model(file(gltf),"mm"),/without morph targets/);
  }
  const huge = fixture();
  huge.accessors.forEach(a=>a.count=4_000_000);
  await assert.rejects(model(file(huge),"mm"),/morph targets are too large/);
});

test("interleaved base is decoded without Float32 world rounding", async () => {
  const gltf = fixture(), raw = Buffer.alloc(84);
  [0,0,0,9, 1,0,0,9, .5,.5,0,9, 0,0,0, 0,0,0, .00001,0,0].forEach((v,i)=>raw.writeFloatLE(v,i*4));
  gltf.buffers = [{byteLength:raw.length,uri:"data:application/octet-stream;base64," + raw.toString("base64")}];
  gltf.bufferViews = [{buffer:0,byteLength:48,byteStride:16},{buffer:0,byteOffset:48,byteLength:36}];
  gltf.accessors = [
    {bufferView:0,componentType:5126,count:3,type:"VEC3",min:[0,0,0],max:[1,.5,0]},
    {bufferView:1,componentType:5126,count:3,type:"VEC3",min:[0,0,0],max:[.00001,0,0]},
  ];
  gltf.meshes[0].weights=[1]; gltf.meshes[0].primitives[0].targets=[{POSITION:1}];
  gltf.nodes[0].translation=[100000,0,0];
  const {parts:[p]}=await model(file(gltf),"mm");
  assert.equal(p.positions[0],100000000);
  assert.ok(Math.abs(p.positions[6]-(100000500+Math.fround(.00001)*1000))<.00001);
});
test("sparse base or delta refused, including an out-of-bounds sparse index", async () => {
  for (const accessor of [0,1]) for (const index of [2,3]) {
    const gltf=fixture(), raw=Buffer.alloc(124);
    Buffer.from(gltf.buffers[0].uri.split(",")[1],"base64").copy(raw);
    raw[108]=index; raw.writeFloatLE(1,112);
    gltf.buffers[0]={byteLength:raw.length,uri:"data:application/octet-stream;base64," + raw.toString("base64")};
    gltf.bufferViews.push({buffer:0,byteOffset:108,byteLength:1},{buffer:0,byteOffset:112,byteLength:12});
    gltf.accessors[accessor].sparse={count:1,indices:{bufferView:3,componentType:5121},values:{bufferView:4}};
    await assert.rejects(model(file(gltf),"mm"),/non-sparse POSITION-only/);
  }
});
test("an inactive morph delta edit is unmeasured, not proof of identical source", async () => {
  const original=fixture(); original.meshes[0].weights=[1,0];
  const changed=structuredClone(original);
  const raw=Buffer.from(changed.buffers[0].uri.split(",")[1],"base64");
  raw.writeFloatLE(2, 96); // change third vertex of the zero-weight target
  changed.buffers[0].uri="data:application/octet-stream;base64,"+raw.toString("base64");
  changed.accessors[2].max=[2,1,0];
  const a=file(original), b=file(changed);
  assert.deepEqual((await model(a,"mm")).parts[0].positions,(await model(b,"mm")).parts[0].positions);
  const {report}=await compare(a,b,undefined,settings);
  assert.deepEqual(report.changes,[]);
  assert.equal(report.coverage.state,"partial");
  assert.ok(report.remarks.some(r=>r.kind==="left_out" && r.text.includes("stored initial morph pose") && r.text.includes("inactive target shapes")));
});
test("all primitives use node override; missing weights default to zero", async () => {
  const gltf=fixture();
  gltf.meshes[0].primitives.push(structuredClone(gltf.meshes[0].primitives[0]));
  delete gltf.meshes[0].weights;
  const {parts:[p]}=await model(file(gltf),"mm");
  assert.deepEqual([...p.positions],[0,0,0,1000,0,0,500,500,0,0,0,0,1000,0,0,500,500,0]);
  gltf.nodes[0].weights=[1,0];
  const {parts:[q]}=await model(file(gltf),"mm");
  assert.deepEqual([...q.positions],[0,0,0,1000,0,0,-500,1500,0,0,0,0,1000,0,0,-500,1500,0]);
});
