import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { propertyDisplay } from "../src/lib/format.ts";
import { defaults } from "../src/formats/settings.ts";

const file = (name, text) => ({
  name,
  bytes: typeof text === "string" ? strToU8(text) : (text ?? new Uint8Array(readFileSync(name))),
});
const noCad = () => {
  throw new Error("Unexpected CAD reader");
};
const triangle = (width = 1) => file("plate.obj", "v 0 0 0\nv " + width + " 0 0\nv 0 " + width + " 0\nf 1 2 3\n");
const stl = file(
  "plate.STL",
  "solid s\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid s\n",
);

test("detects a 2 mm moved hole and locates the altered faces", async () => {
  const path = "../fixtures/controlled/c16_hole_shift/";
  let cad;
  const { report, scene } = await compare(file(path + "base.step"), file(path + "head.step"), () => (cad ??= occt()));
  const change = report.changes.find((c) => c.category === "geometry_modified" && c.name.includes("carriage_plate"));
  assert.ok(change?.evidence?.max_sample_mm > 1.8);
  for (const side of ["base", "head"]) {
    const mesh = scene.meshes[scene[side][change.occ[side][0]].g];
    assert.ok(mesh.changedFaces.some(Boolean));
    assert.ok(mesh.changedFaces.includes(0));
  }
});

test("cross-format comparison normalizes units and excludes exporter names", async () => {
  const { report } = await compare(stl, triangle(25.4), noCad, { ...defaults, base: "in" });
  assert.deepEqual(report.counts, {});
  assert.equal((await compare(stl, triangle(25.4), noCad)).report.counts.geometry_modified, 1);
});
test("3MF expands nested build transforms and units", async () => {
  const xml =
    '<model unit="inch"><resources><object id="1" name="bracket"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object><object id="2" name="frame"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 1 0 0"/></components></object></resources><build><item objectid="2"/><item objectid="2"/></build></model>';
  const make = (text) => file("assembly.3mf", zipSync({ "3D/3dmodel.model": strToU8(text) }));
  const { parts } = await model(make(xml), "mm", noCad);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0].path, ["frame", "bracket"]);
  assert.ok(Math.abs(parts[0].positions[0] - 25.4) < 1e-5);
  await assert.rejects(model(make(xml.replace('objectid="1"', 'objectid="2"')), "mm", noCad), /nested/);
});

test("URDF detects mass, collision and limit changes and normalizes numeric spelling", async () => {
  const a = file("public/examples/arm-v1.urdf"),
    b = file("public/examples/arm-v2.urdf");
  const { report } = await compare(a, b, noCad);
  assert.equal(report.counts.property_changed, 6);
  assert.ok(report.changes.some((c) => c.field === "limit upper (rad)" && c.after === "1.2"));
  assert.ok(report.changes.some((c) => c.field.includes("mass") && c.after === "0.82"));
  assert.ok(report.changes.some((c) => c.field.startsWith("collision")));
  const xml = new TextDecoder().decode(a.bytes);
  assert.deepEqual((await compare(a, file("arm.xacro", xml.replace("0.6", "0.6000")), noCad)).report.counts, {});
  await assert.rejects(
    compare(a, file("arm.xacro", xml.replace("<link", '<xacro:include filename="other"/><link')), noCad),
    /Expand Xacro/,
  );
  await assert.rejects(
    compare(a, file("arm.urdf", xml.replace('parent link="base"', 'parent link="forearm"')), noCad),
    /circular/,
  );
});

test("DXF compares circle radii in millimeters and rejects unsupported entities", async () => {
  const dxf = (r, type = "CIRCLE") =>
    file(
      "drawing.dxf",
      [
        "0",
        "SECTION",
        "2",
        "ENTITIES",
        "0",
        type,
        "5",
        "A",
        "10",
        "3",
        "20",
        "2",
        "40",
        String(r),
        "0",
        "ENDSEC",
        "0",
        "EOF",
      ].join("\n"),
    );
  const { report } = await compare(dxf(1), dxf(2), noCad, { ...defaults, head: "in" });
  assert.deepEqual(
    report.changes.map((c) => [c.field, c.after]),
    [
      ["center (mm)", "76.2, 50.8"],
      ["radius (mm)", "50.8"],
    ],
  );
  await assert.rejects(compare(dxf(1), dxf(1, "INSERT"), noCad), /Unsupported DXF/);
});

test("reads self-contained glTF and GLB, rejects external resources", async () => {
  const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count: 3, min: [0, 0, 0], max: [1, 1, 0] }],
  };
  const text = JSON.stringify(doc),
    json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
  const words = (...n) => Buffer.from(new Uint32Array(n).buffer);
  const glb = Buffer.concat([
    words(0x46546c67, 2, json.length + bin.length + 28, json.length, 0x4e4f534a),
    json,
    words(bin.length, 0x004e4942),
    bin,
  ]);
  doc.buffers[0].uri = "data:application/octet-stream;base64," + bin.toString("base64");
  const { report, scene } = await compare(
    file("model.glb", new Uint8Array(glb)),
    file("model.gltf", JSON.stringify(doc)),
    noCad,
  );
  assert.equal(scene.meshes[0].positions[3], 1000);
  assert.deepEqual(report.counts, {});
  doc.buffers[0].uri = "https://example.invalid/mesh.bin";
  await assert.rejects(model(file("model.gltf", JSON.stringify(doc)), "mm", noCad), /External/);
});

test("COLLADA honors declared units", async () => {
  const xml =
    '<COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset><library_geometries><geometry id="plate"><mesh><source id="p"><float_array id="v" count="9">0 0 0 1 0 0 0 1 0</float_array><technique_common><accessor source="#v" count="3" stride="3"/></technique_common></source><vertices id="verts"><input semantic="POSITION" source="#p"/></vertices><triangles count="1"><input semantic="VERTEX" source="#verts" offset="0"/><p>0 1 2</p></triangles></mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node id="n"><instance_geometry url="#plate"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>';
  const result = await model(file("plate.dae", xml), "mm", noCad);
  assert.equal(result.parts[0].positions[3], 1);
});

test("fails closed on invalid inputs and incompatible pairs", async () => {
  await assert.rejects(compare(stl, file("bad.stl", "broken"), noCad), /Incomplete/);
  await assert.rejects(compare(stl, file("bad.sldprt", "unsupported"), noCad), /Unsupported/);
  await assert.rejects(compare(stl, file("arm.urdf", "<robot/>"), noCad), /Select two/);
  await assert.rejects(compare(stl, stl, noCad, { ...defaults, tolerance: NaN }), /threshold/);
});

test("one STL compared with grouped OBJ uses the combined surface", async () => {
  const multi = file("pair.obj", "o A\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\no B\nv 1 1 0\nf 2 4 3\n");
  const { report, scene } = await compare(stl, multi, noCad);
  assert.equal(scene.pairs.length, 1);
  assert.equal(report.bom.length, 0);
  assert.equal(report.counts.geometry_modified, 1);
  assert.match(report.notes[0], /Combined/);
});

test("box dimensions use millimetres and preserve axis order and distinguish coordinates", () => {
  const a = "0.2 0.045 0.045", b = "0.28 0.045 4.5e-2";
  assert.deepEqual(propertyDisplay("visual geometry box size (m)", a, b), {
    field: "visual size (mm)", before: "200 x 45 x 45", after: "280 x 45 x 45",
  });
  assert.equal(propertyDisplay("collision 2 geometry box size (m)", undefined, b).after, "280 x 45 x 45");
  assert.equal(propertyDisplay("visual origin xyz (m)", a, b).before, "200, 45, 45");
  assert.equal(propertyDisplay("mass (kg)", "0.6", "0.82").before, "0.60");
  assert.equal(propertyDisplay("limit upper (rad)", "1.57", "1.2").after, "1.20");
  assert.equal(propertyDisplay("mass (kg)", "1.00001", "1.00002").after, "1.00002");
  assert.equal(propertyDisplay("axis xyz", a, b).after, b);
});

test("binary STL reads vertices directly, honors units and ignores attribute bytes", async () => {
  const bytes = new Uint8Array(84 + 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, 1, true);
  view.setFloat32(108, 1, true);
  view.setFloat32(124, 1, true);
  view.setUint16(132, 12, true);
  const parsed = await model(file("part.STL", bytes), "m", noCad);
  assert.deepEqual([...parsed.parts[0].positions], [0,0,0, 1000,0,0, 0,1000,0]);
  assert.deepEqual([...parsed.parts[0].index], [0,1,2]);
  await assert.rejects(model(file("part.stl", bytes.subarray(1)), "mm", noCad), /triangle count/);
});

test("5,000 identical names keep their placements with one moved instance", async () => {
  const pins = (n, move) => file("pins.obj", Array.from({ length: n }, (_, i) => {
    const x = 4 * i + (i === 7 ? move : 0);
    return `o pin\nv ${x} 0 0\nv ${x+1} 0 0\nv ${x} 1 0\nf -3 -2 -1\n`;
  }).join(""));
  const { report, scene } = await compare(pins(5000, 0), pins(5000, 2), noCad);
  assert.deepEqual(report.counts, { position_modified: 1 });
  assert.equal(scene.pairs.length, 5000);
  assert.deepEqual(report.changes[0].occ, { base: [7], head: [7] });
  await assert.rejects(compare(pins(5001, 0), triangle(), noCad), /too large|5,000/);
});

test("repeated parts use the globally closest available match with stable ties", async () => {
  const plates = xs => file("plates.obj", xs.map(x =>
    `o plate\nv ${x} 0 0\nv ${x+1} 0 0\nv ${x} 1 0\nf -3 -2 -1\n`
  ).join(""));
  const { scene } = await compare(plates([0, 5, 40, 40]), plates([4, 40, 10, 40]), noCad);
  assert.deepEqual(scene.pairs, [[2,1], [3,3], [1,0], [0,2]]);
});
