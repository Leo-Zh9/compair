// Pairs that hold the same design are not reported as changed, and the smallest real change beside each still is.
import test from "node:test";
import assert from "node:assert/strict";
import { strToU8 } from "fflate";
import { compare } from "../src/formats/compare.ts";

const file = (name, data) => ({ name, bytes: typeof data === "string" ? strToU8(data) : data });
const noCad = () => {
  throw new Error("Unexpected CAD reader");
};
const report = async (a, b) => (await compare(a, b, noCad, { base: "mm", head: "mm", tolerance: 0.15 })).report;
const listed = (r) => r.changes.map((c) => c.category);
const remarks = (r) => (r.remarks ?? []).filter((x) => x.differs).map((x) => x.kind);
const nothing = async (a, b, label) => {
  const r = await report(a, b);
  assert.deepEqual([listed(r), remarks(r)], [[], []], label ?? b.name);
};

// A box as six faces of n by n squares, two triangles each.
function box(size, at = [0, 0, 0], n = 1) {
  const v = [], f = [], seen = new Map(), [W, H, D] = size;
  const point = (p) => {
    const key = p.join();
    if (!seen.has(key)) seen.set(key, v.push(p.map((c, k) => c + at[k])) - 1);
    return seen.get(key);
  };
  for (const [o, u, w] of [[[0, 0, 0], [0, H, 0], [W, 0, 0]], [[0, 0, D], [W, 0, 0], [0, H, 0]], [[0, 0, 0], [W, 0, 0], [0, 0, D]],
    [[W, 0, 0], [0, H, 0], [0, 0, D]], [[W, H, 0], [-W, 0, 0], [0, 0, D]], [[0, H, 0], [0, -H, 0], [0, 0, D]]])
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const q = (a, b) => point(o.map((c, k) => c + (u[k] * a) / n + (w[k] * b) / n));
      f.push([q(i, j), q(i + 1, j), q(i + 1, j + 1)], [q(i, j), q(i + 1, j + 1), q(i, j + 1)]);
    }
  return { v, f };
}
const face = (t) => "f " + t.map((i) => i + 1).join(" ") + "\n";
const vertices = (m) => m.v.map((p) => "v " + p.join(" ") + "\n").join("");
const obj = (m, name = "a.obj") => file(name, vertices(m) + m.f.map(face).join(""));
function stl(m, name = "a.stl") {
  const data = new DataView(new ArrayBuffer(84 + 50 * m.f.length));
  data.setUint32(80, m.f.length, true);
  m.f.forEach((t, i) => t.forEach((v, c) => m.v[v].forEach((x, k) => data.setFloat32(96 + 50 * i + 12 * c + 4 * k, x, true))));
  return file(name, new Uint8Array(data.buffer));
}
// A GLB holds metres.
function glb(m, name = "a.glb") {
  const positions = new Float32Array(m.v.flat().map((x) => x / 1000)), index = new Uint32Array(m.f.flat());
  const json = strToU8(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "Mesh" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }], buffers: [{ byteLength: positions.byteLength + index.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: positions.byteLength }, { buffer: 0, byteOffset: positions.byteLength, byteLength: index.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: m.v.length, type: "VEC3" }, { bufferView: 1, componentType: 5125, count: index.length, type: "SCALAR" }],
  }));
  const padded = Math.ceil(json.length / 4) * 4, size = 28 + padded + positions.byteLength + index.byteLength;
  const bytes = new Uint8Array(size).fill(32, 20, 20 + padded), head = new DataView(bytes.buffer);
  [0x46546c67, 2, size, padded, 0x4e4f534a].forEach((v, i) => head.setUint32(4 * i, v, true));
  bytes.set(json, 20);
  head.setUint32(20 + padded, size - 28 - padded, true);
  head.setUint32(24 + padded, 0x004e4942, true);
  bytes.set(new Uint8Array(positions.buffer), 28 + padded);
  bytes.set(new Uint8Array(index.buffer), 28 + padded + positions.byteLength);
  return file(name, bytes);
}
const dae = (m, up = "Z_UP") => file("a.dae", `<?xml version="1.0"?><COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
<asset><unit name="millimeter" meter="0.001"/><up_axis>${up}</up_axis></asset><library_geometries><geometry id="g"><mesh>
<source id="p"><float_array id="a" count="${m.v.length * 3}">${m.v.flat().join(" ")}</float_array><technique_common><accessor source="#a" count="${m.v.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
<vertices id="v"><input semantic="POSITION" source="#p"/></vertices><triangles count="${m.f.length}"><input semantic="VERTEX" source="#v" offset="0"/><p>${m.f.flat().join(" ")}</p></triangles>
</mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node name="Mesh"><instance_geometry url="#g"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`);

test("a Z-up DAE keeps the coordinates of the file beside one that is Z-up as written", async () => {
  const part = box([40, 30, 20]), moved = box([40, 30, 20], [0, 0, 5]);
  await nothing(stl(part), dae(part));
  await nothing(dae(part), stl(part));
  await nothing(dae(part), dae(part));
  const [change, ...more] = (await report(dae(part), dae(moved))).changes;
  assert.equal(change.category, "position_modified");
  assert.deepEqual(change.after.map((v, k) => +(v - change.before[k]).toFixed(6)), [0, 0, 5]);
  assert.deepEqual(more, []);
  assert.deepEqual(listed(await report(stl(part), dae(box([40, 30, 20], [0.05, 0, 0])))), ["position_modified"]);
});

test("beside a file that is not Z-up as written, a Z-up DAE stands upright", async () => {
  const part = box([40, 30, 20]), upright = { v: part.v.map(([x, y, z]) => [x, z, -y]), f: part.f };
  await nothing(dae(upright, "Y_UP"), stl(upright));
  for (const other of [glb(upright), obj(upright), dae(upright, "Y_UP")]) {
    await nothing(dae(part), other);
    await nothing(other, dae(part));
  }
  // Another up axis over the same numbers lays the part another way.
  assert.deepEqual(listed(await report(dae(part, "Y_UP"), dae(part, "Z_UP"))), ["position_modified"]);
  assert.deepEqual(listed(await report(dae(part, "Z_UP"), dae(part, "Y_UP"))), ["position_modified"]);
});

const robot = ({ rpy = "0 0 0", xyz = "0 0 0.22", upper = "1.5707963267948966", axis = "0 1 0", mass = "0.6", ixx = "2e-7", ixy = "0", scale = "0.001 0.001 0.001", damping = "0" } = {}) =>
  file("a.urdf", `<robot name="r"><link name="base"/><link name="arm"><inertial><mass value="${mass}"/><inertia ixx="${ixx}" iyy="0.002" izz="0.002" ixy="${ixy}" ixz="0" iyz="0"/></inertial>
<collision><geometry><mesh filename="arm.stl" scale="${scale}"/></geometry></collision></link><joint name="j" type="revolute"><parent link="base"/><child link="arm"/>
<origin xyz="${xyz}" rpy="${rpy}"/><axis xyz="${axis}"/><limit lower="0" upper="${upper}" effort="25" velocity="2"/><dynamics damping="${damping}"/></joint></robot>`);

test("URDF numbers that differ by rounding are equal", async () => {
  for (const noise of [{ rpy: "-1.2246467991473532e-16 0 6.123233995736766e-17" }, { xyz: "0 0 0.22000000000000003" }, { upper: "1.570796" },
    { axis: "6.123e-17 1 0" }, { ixy: "1.3e-19" }, { mass: "0.6000000000000001" }, { scale: "0.0010000000000000000208 0.001 0.001" }])
    await nothing(robot(), robot(noise), JSON.stringify(noise));
});

test("the smallest real URDF changes are listed, with readable numbers", async () => {
  for (const [change, before, after] of [
    [{ rpy: "0 0 0.000001" }, "0 0 0", "0 0 0.000001"],
    [{ xyz: "0 0 0.220001" }, "0 0 0.22", "0 0 0.220001"],
    [{ upper: "1.570795" }, "1.57079632679", "1.570795"],
    [{ axis: "0.000001 1 0" }, "0 1 0", "0.000001 1 0"],
    [{ mass: "0.600000006" }, "0.6", "0.600000006"],
    [{ ixx: "2.00000002e-7" }, "2e-7", "2.00000002e-7"],
    [{ ixy: "1e-12" }, "0", "1e-12"],
    [{ scale: "0.0010000001 0.001 0.001" }, "0.001 0.001 0.001", "0.0010000001 0.001 0.001"],
    [{ damping: "1e-9" }, "0", "1e-9"],
    // Only the component that changed is shown as changed.
    [{ rpy: "0 0.1 1e-17", xyz: "0 0 0.22000000000000003" }, "0 0 0", "0 0.1 0"],
  ])
    assert.deepEqual((await report(robot(), robot(change))).changes.map((c) => [String(c.before), String(c.after)]), [[before, after]], JSON.stringify(change));
});

test("another triangulation of a flat box is checked to the end", async () => {
  const size = [100, 60, 5], coarse = stl(box(size));
  for (const n of [2, 4]) {
    await nothing(coarse, stl(box(size, undefined, n)));
    await nothing(stl(box(size, undefined, n)), coarse);
  }
  const dented = box(size, undefined, 4), holed = box(size, undefined, 4);
  const inner = dented.v.findIndex(([x, y, z]) => z === 5 && x > 0 && x < 100 && y > 0 && y < 60);
  dented.v[inner] = [dented.v[inner][0], dented.v[inner][1], 5.16];
  holed.f.splice(33, 1);
  for (const changed of [dented, holed]) assert.deepEqual(listed(await report(coarse, stl(changed))), ["geometry_modified"]);
});

// Lengths are given in mm and written in the unit of the file.
function dxf({ unit = "mm", layer = (name) => name, x = 5, height = 2.5, ratio = 0.8, angle = 30, measure = 100, radius = 4, style = 2.5, factor = 1 } = {}) {
  const mm = (v) => +(unit === "inch" ? v / 25.4 : v).toFixed(8);
  const at = (code, px, py) => [code, mm(px), code + 10, mm(py)];
  const entities = [
    [0, "LINE", 8, layer("Outline"), ...at(10, 0, 0), ...at(11, 100, 70)],
    [0, "CIRCLE", 8, layer("Holes"), ...at(10, 20, 20), 40, mm(5)],
    [0, "TEXT", 8, layer("Notes"), ...at(10, x, 5), 40, mm(height), 1, "REV A", 41, ratio, 50, angle],
    [0, "MTEXT", 8, layer("Notes"), ...at(10, 5, 15), 40, mm(2.5), 41, mm(40), 1, "Deburr", 11, 1, 21, 0, 31, 0],
    [0, "DIMENSION", 8, layer("Dims"), 3, "STANDARD", ...at(10, 0, 80), ...at(13, 0, 70), ...at(14, 100, 70), 70, 32, 42, mm(measure)],
    [0, "HATCH", 8, layer("Fill"), ...at(10, 0, 0), 2, "SOLID", 70, 1, 91, 1, 92, 1, 93, 1, 72, 2, ...at(10, 60, 30), 40, mm(radius), 50, 0, 51, 360, 73, 1],
  ].flat();
  return file("a.dxf", [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, unit === "inch" ? 1 : 4, 0, "ENDSEC",
    0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "DIMSTYLE", 0, "DIMSTYLE", 2, "STANDARD", 140, mm(style), 144, factor, 0, "ENDTAB", 0, "ENDSEC",
    0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF"].join("\n"));
}
const differences = async (a, b) => {
  const r = await report(a, b);
  return [listed(r), (r.remarks ?? []).filter((x) => x.kind === "left_out").map((x) => x.text.replace(/^Left out: .*?\. /, ""))];
};
const same = [[], ["The same in both files."]];

test("DXF annotation lengths are compared in mm", async () => {
  assert.deepEqual(await differences(dxf(), dxf({ unit: "inch" })), same);
  assert.deepEqual(await differences(dxf({ unit: "inch" }), dxf()), same);
  for (const [change, said] of [
    [{ x: 5.001 }, "1 text differs."], [{ height: 2.501 }, "1 text differs."], [{ ratio: 0.8001 }, "1 text differs."], [{ angle: 30.001 }, "1 text differs."],
    [{ measure: 100.001 }, "1 dimension differs."], [{ style: 2.501 }, "1 dimension differs."], [{ factor: 25.4 }, "1 dimension differs."], [{ radius: 4.001 }, "1 filled area differs."],
  ])
    for (const unit of ["mm", "inch"])
      assert.deepEqual(await differences(dxf(), dxf({ unit, ...change })), [[], [said]], unit + " " + JSON.stringify(change));
});

test("DXF layer names ignore capitals", async () => {
  assert.deepEqual(await differences(dxf(), dxf({ layer: (name) => name.toUpperCase() })), same);
  assert.deepEqual(await differences(dxf(), dxf({ unit: "inch", layer: (name) => name.toLowerCase() })), same);
  const r = await report(dxf(), dxf({ layer: (name) => (name === "Holes" ? "OUTLINE" : name) }));
  assert.deepEqual(r.changes.map((c) => [c.field, c.before, c.after]), [["layer", "Holes", "Outline"]]);
});
