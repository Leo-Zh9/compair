import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { Vector3 } from "three";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { planarRectangles } from "../src/formats/planarRectangles.ts";
import { marked } from "./mark-samples.ts";

// Each strip is tiled independently: shared boundaries need not share vertices
// or even have matching edge subdivisions. Ground truth is geometric.
const plate = (holes = [], divisions = 12) => {
  const vertices = [], triangles = [];
  const ys = [...new Set([0, 200, ...holes.flatMap(h => [h[1], h[3]])])].sort((a, b) => a - b);
  for (let j = 1; j < ys.length; j++) {
    const y0 = ys[j - 1], y1 = ys[j], blocked = holes.filter(h => h[1] <= y0 && h[3] >= y1).sort((a, b) => a[0] - b[0]);
    const runs = [];
    let from = 0;
    for (const [x0, , x1] of blocked) {
      if (from < x0) runs.push([from, x0]);
      from = Math.max(from, x1);
    }
    if (from < 200) runs.push([from, 200]);
    for (const [x0, x1] of runs) {
      const first = vertices.length;
      for (let y = 0; y <= divisions; y++) for (let x = 0; x <= divisions; x++) {
        vertices.push([x === divisions ? x1 : x0 + (x1 - x0) * x / divisions,
          y === divisions ? y1 : y0 + (y1 - y0) * y / divisions, 0]);
      }
      for (let y = 0; y < divisions; y++) for (let x = 0; x < divisions; x++) {
        const a = first + y * (divisions + 1) + x, b = a + 1, d = a + divisions + 1, c = d + 1;
        triangles.push([a, b, c], [a, c, d]);
      }
    }
  }
  return { vertices, triangles };
};
const hole = (width, height = width) => [51.123, 70.321, 51.123 + width, 70.321 + height];
const map = (mesh, transform) => ({ ...mesh, vertices: mesh.vertices.map(transform) });
const part = ({ vertices, triangles }) => ({ name: "plate", node: "plate", path: ["plate"],
  positions: Float64Array.from(vertices.flat()), index: Uint32Array.from(triangles.flat()) });
const proof = (a, b, shift = new Vector3()) => planarRectangles(part(a), part(b), shift, .001);
const near = (v, n, error = 1e-6) => assert.ok(Math.abs(v - n) <= error, String(v) + " vs " + n);
const noCad = () => { throw new Error("CAD reader should not be needed"); };
const settings = { base: "mm", head: "mm", tolerance: .001 };
const file = (extension, text) => ({ name: "plate." + extension, bytes: typeof text === "string" ? strToU8(text) : text });
const obj = ({ vertices, triangles }) => file("obj", "o plate\n" + vertices.map(p => "v " + p.join(" ")).join("\n") + "\n" +
  triangles.map(t => "f " + t.map(i => i + 1).join(" ")).join("\n") + "\n");
const stl = ({ vertices, triangles }) => file("stl", "solid plate\n" + triangles.map(t => "facet normal 0 0 1\nouter loop\n" +
  t.map(i => "vertex " + vertices[i].join(" ")).join("\n") + "\nendloop\nendfacet").join("\n") + "\nendsolid plate\n");
const threeMF = ({ vertices, triangles }) => file("3mf", zipSync({ "3D/3dmodel.model": strToU8(
  '<model unit="millimeter"><resources><object id="1" name="plate"><mesh><vertices>' +
  vertices.map(([x,y,z]) => '<vertex x="' + x + '" y="' + y + '" z="' + z + '"/>').join("") +
  '</vertices><triangles>' + triangles.map(([a,b,c]) => '<triangle v1="' + a + '" v2="' + b + '" v3="' + c + '"/>').join("") +
  '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>') }));
const dae = ({ vertices, triangles }) => file("dae", '<COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset>' +
  '<library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="' + vertices.length * 3 + '">' +
  vertices.flat().join(" ") + '</float_array><technique_common><accessor source="#a" count="' + vertices.length +
  '" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common>' +
  '</source><vertices id="v"><input semantic="POSITION" source="#p"/></vertices><triangles count="' + triangles.length +
  '"><input semantic="VERTEX" source="#v" offset="0"/><p>' + triangles.flat().join(" ") +
  '</p></triangles></mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node name="plate">' +
  '<instance_geometry url="#g"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>');
const gltf = ({ vertices, triangles }) => {
  const pos = Buffer.alloc(vertices.length * 12), idx = Buffer.alloc(triangles.length * 6);
  vertices.flat().forEach((v, i) => pos.writeFloatLE(v / 1000, i * 4));
  triangles.flat().forEach((v, i) => idx.writeUInt16LE(v, i * 2));
  const bytes = Buffer.concat([pos, idx]);
  return file("gltf", JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "plate", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bytes.length, uri: "data:application/octet-stream;base64," + bytes.toString("base64") }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: idx.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: vertices.length, type: "VEC3", min: [0,0,0], max: [.2,.2,0] },
      { bufferView: 1, componentType: 5123, count: 3 * triangles.length, type: "SCALAR" }] }));
};

const glb = mesh => {
  const doc = JSON.parse(new TextDecoder().decode(gltf(mesh).bytes));
  const bin = Buffer.from(doc.buffers[0].uri.split(",")[1], "base64");
  delete doc.buffers[0].uri;
  const json = Buffer.from(JSON.stringify(doc)), jsonSize = (json.length + 3) & ~3, binSize = (bin.length + 3) & ~3;
  const result = Buffer.alloc(28 + jsonSize + binSize);
  result.writeUInt32LE(0x46546c67,0); result.writeUInt32LE(2,4); result.writeUInt32LE(result.length,8);
  result.writeUInt32LE(jsonSize,12); result.writeUInt32LE(0x4e4f534a,16);
  result.fill(32,20,20+jsonSize); json.copy(result,20);
  result.writeUInt32LE(binSize,20+jsonSize); result.writeUInt32LE(0x004e4942,24+jsonSize); bin.copy(result,28+jsonSize);
  return file("glb", new Uint8Array(result));
};

test("large rectilinear openings have bounded measured distances, even with T-junctions and reversed comparison", async () => {
  for (const width of [.02, .1, .5, 2]) {
    const base = obj(plate()), edit = obj(plate([hole(width)]));
    for (const [a,b] of [[base,edit],[edit,base]]) {
      const { report, scene } = await compare(a,b,noCad,settings);
      assert.equal(report.counts.geometry_modified, 1, JSON.stringify(report));
      const e = report.changes[0].evidence;
      assert.equal(e.surface_refinement_complete, 1);
      assert.equal(e.surface_planar, 1);
      near(e.surface_lower_mm, width / 2);
      near(e.surface_upper_mm, width / 2);
      assert.ok(scene.meshes.some(m => m.changedFaces?.some(Boolean)));
    }
  }
  const { report } = await compare(obj(plate()), obj(plate([],15)), noCad, settings);
  assert.equal(report.changes.length,0,JSON.stringify(report));
});

test("strict planar proof handles multiple non-square openings, all three axes, and far origins", () => {
  for (const transform of [([x,y,z])=>[x,y,z], ([x,y,z])=>[x,z,y], ([x,y,z])=>[z,x,y],
    ([x,y,z])=>[x+1e6,y-1e6,z+1e6]]) {
    const a = map(plate(),transform);
    const b = map(plate([hole(.02,3), [120,110,123,110.6]], 7),transform);
    // Mixed winding and triangle order do not affect geometric union.
    b.triangles.reverse().forEach((t,i)=>{ if (i%2) t.reverse(); });
    for (const [from,to] of [[a,b],[b,a]]) {
      const p = proof(from,to);
      assert.ok(p?.complete,JSON.stringify(p));
      assert.equal(p.witnesses.length,2);
      near(p.lower,.3, 2e-6);
      near(p.upper,.3, 2e-6);
    }
  }
});

test("proof refuses added disconnected material, nonrectilinear residuals, uncertain multiplicity and non-axis-aligned planes", () => {
  const a=plate();
  const add={ vertices:[...a.vertices,[250,0,0],[251,0,0],[251,1,0],[250,1,0]],
    triangles:[...a.triangles,[a.vertices.length,a.vertices.length+1,a.vertices.length+2],[a.vertices.length,a.vertices.length+2,a.vertices.length+3]] };
  assert.equal(proof(a,add),undefined);
  const nonrect = map(plate([hole(.5)]),([x,y,z])=>[x+.1*y,y,z]);
  assert.equal(proof(map(a,([x,y,z])=>[x+.1*y,y,z]),nonrect),undefined);
  assert.equal(proof(map(a,([x,y,z])=>[x,y,z+x]),map(plate([hole(.5)]),([x,y,z])=>[x,y,z+x])),undefined);
  const duplicate = { vertices:a.vertices, triangles:[...a.triangles,...a.triangles,...a.triangles] };
  assert.equal(proof(a,duplicate),undefined);
});

test("native mesh encodings preserve the same planar opening", async () => {
  for (const encode of [stl,threeMF,dae,gltf,glb]) {
    const { report } = await compare(encode(plate()),encode(plate([hole(.5)])),noCad,settings);
    assert.equal(report.counts.geometry_modified,1,encode.name + " " + JSON.stringify(report));
    const e=report.changes[0].evidence;
    assert.equal(e.surface_refinement_complete,1,encode.name);
    near(e.surface_lower_mm,.25, 2e-5);
    near(e.surface_upper_mm,.25, 2e-5);
  }
});

test("recovered large openings create localized change cuts", async () => {
  for (const width of [.02,.5]) {
    const { report,scene } = await compare(obj(plate()),obj(plate([hole(width)])),noCad,settings);
    assert.equal(report.counts.geometry_modified,1);
    outlined(scene);
    const mesh=scene.meshes[scene.base[0].g];
    assert.ok(mesh.changedCuts?.length);
    assert.ok(mesh.changedFaces.filter(Boolean).length < mesh.index.length / 3);
    // Marks follow the user threshold, trimming the border whose distance is <= tolerance.
    const significant = (width - 2 * settings.tolerance) ** 2;
    near(marked(mesh) * 40000, significant, significant * .05);
    const next = scene.meshes[scene.head[0].g];
    near(marked(next), 0);
  }
});
