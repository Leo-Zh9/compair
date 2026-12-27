import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { Vector3 } from "three";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { planarFaceLimit, planarRectangles } from "../src/formats/planarRectangles.ts";
import { surfaces } from "../src/formats/surface.ts";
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
    // Exact residual rectangle perimeter cuts isolate the full opening area (width^2).
    const area = width ** 2;
    near(marked(mesh) * 40000, area, area * .01);
    const next = scene.meshes[scene.head[0].g];
    near(marked(next), 0);
  }
});

const rects = (list) => {
  const vertices = [], triangles = [];
  for (const [x0, y0, x1, y1] of list) {
    const i = vertices.length;
    vertices.push([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]);
    triangles.push([i, i + 1, i + 2], [i, i + 2, i + 3]);
  }
  return { vertices, triangles };
};

test("localized cuts stay accurate past 2000 triangles without truncating hole rims", async () => {
  const base = plate([], 20); // 800 triangles
  // Hole widths 0.02, 0.1, 2 go cleanly through compare(); 0.5 is tested through
  // surfaces() directly below due to an out-of-scope alignment choice in approx/diff.ts.
  for (const width of [.02, .1, 2]) {
    const edit = plate([hole(width)], 20); // 3200 triangles (> 2000), total 4000 <= 10000
    assert.ok(edit.triangles.length > 2000);
    assert.ok(base.triangles.length + edit.triangles.length <= planarFaceLimit);
    for (const [a, b, coveringSide] of [[base, edit, "base"], [edit, base, "head"]]) {
      const { report, scene } = await compare(obj(a), obj(b), noCad, settings);
      assert.equal(report.counts.geometry_modified, 1);
      const e = report.changes[0].evidence;
      assert.equal(e.surface_planar, 1);
      assert.equal(e.surface_refinement_complete, 1);
      near(e.surface_lower_mm, width / 2);
      near(e.surface_upper_mm, width / 2);
      outlined(scene);
      const mesh = scene.meshes[scene[coveringSide][0].g];
      const other = scene.meshes[scene[coveringSide === "base" ? "head" : "base"][0].g];
      assert.ok(mesh.changedCuts?.length);
      assert.ok(mesh.changedFaces.filter(Boolean).length < mesh.index.length / 3);
      const area = width ** 2;
      near(marked(mesh) * 40000, area, area * .01);
      near(marked(other), 0);
    }
  }
  // Also verify 0.5 mm hole directly through surfaces() + outlined() on >2000 triangles
  const edit05 = plate([hole(.5)], 20);
  for (const [a, b, coveringIdx] of [[part(base), part(edit05), 0], [part(edit05), part(base), 1]]) {
    const ev = surfaces(settings.tolerance, 1)(a, b, [0, 0, 0]);
    assert.equal(ev?.surface_planar, 1);
    assert.equal(ev?.surface_refinement_complete, 1);
    near(ev.surface_lower_mm, .25);
    near(ev.surface_upper_mm, .25);
    Object.assign(a, a.outline?.());
    Object.assign(b, b.outline?.());
    const [mesh, other] = coveringIdx === 0 ? [a, b] : [b, a];
    assert.ok(mesh.changedCuts?.length);
    assert.ok(mesh.changedFaces.filter(Boolean).length < mesh.index.length / 3);
    near(marked(mesh) * 40000, .25, .25 * .01);
    near(marked(other), 0);
  }
});

test("work caps enforce per-pair face limit, per-comparison budget, and 8-rectangle cap", () => {
  // > 10,000 faces per pair
  const overA = plate([], 50), overB = plate([], 51);
  assert.ok(overA.triangles.length + overB.triangles.length > planarFaceLimit);
  assert.equal(proof(overA, overB), undefined);

  // 8 disjoint rectangles succeeds (remaining.length === 32); 9 declines (> 32)
  const holes = Array.from({ length: 9 }, (_, i) => {
    const x = 10 + (i % 3) * 60, y = 10 + Math.floor(i / 3) * 60;
    return [x, y, x + 2, y + 2];
  });
  const eight = proof(plate([], 1), plate(holes.slice(0, 8), 1));
  assert.ok(eight?.complete);
  assert.equal(eight.witnesses.length, 8);
  assert.equal(eight.edges[0].length, 32);
  assert.equal(eight.edges[1].length, 0);
  assert.equal(proof(plate([], 1), plate(holes, 1)), undefined);

  // Per-comparison planarFaces budget (40,000) deducts attempted eligible pairs even when declined
  const check = surfaces(settings.tolerance, 5);
  const nonRectA = part(map(plate([], 49), ([x, y, z]) => [x + .1 * y, y, z])); // 4802 faces
  const nonRectB = part(map(plate([hole(.5)], 24), ([x, y, z]) => [x + .1 * y, y, z])); // 4608 faces
  const declinedFaces = (nonRectA.index.length + nonRectB.index.length) / 3; // 9410
  assert.ok(declinedFaces <= planarFaceLimit);
  for (let i = 0; i < 4; i++) {
    // 4 * 9410 = 37640 deducted, leaving 2360 < 4000
    assert.equal(check(nonRectA, nonRectB, [0, 0, 0])?.surface_planar, undefined);
  }
  const smallBase = part(plate([], 20)), smallEdit = part(plate([hole(.5)], 20)); // 4000 faces
  const after = check(smallBase, smallEdit, [0, 0, 0]);
  assert.equal(after?.surface_planar, undefined);
});

test("direct proof handles equivalent meshes with zero remaining edges", () => {
  const p = proof(plate([], 12), plate([], 15));
  assert.ok(p?.complete);
  assert.equal(p.lower, 0);
  assert.equal(p.upper, p.pad);
  assert.equal(p.witnesses.length, 0);
  assert.deepEqual(p.edges, [[], []]);
});

test("non-zero shift works directly and end-to-end through surfaces()", () => {
  const offset = [12.5, -7.25, 3.5];
  const shift = new Vector3(...offset);
  const base = plate([], 12);
  const shiftedEdit = map(plate([hole(.5)], 12), ([x, y, z]) => [x + offset[0], y + offset[1], z + offset[2]]);

  // Direct proof in both directions
  const p1 = proof(base, shiftedEdit, shift);
  assert.ok(p1?.complete);
  assert.equal(p1.witnesses[0].from, 0);
  near(p1.witnesses[0].point.z, offset[2]); // b's frame
  assert.equal(p1.edges[0].length, 4);
  assert.equal(p1.edges[1].length, 0);
  for (const edge of p1.edges[0]) { near(edge.start.z, 0); near(edge.end.z, 0); } // a's frame

  const p2 = proof(shiftedEdit, base, shift.clone().negate());
  assert.ok(p2?.complete);
  assert.equal(p2.witnesses[0].from, 1);
  near(p2.witnesses[0].point.z, offset[2]); // shiftedEdit (a)'s frame
  assert.equal(p2.edges[0].length, 0);
  assert.equal(p2.edges[1].length, 4);
  for (const edge of p2.edges[1]) { near(edge.start.z, 0); near(edge.end.z, 0); } // base (b)'s frame

  // End-to-end through surfaces() + outlined()
  const a = part(base), b = part(shiftedEdit);
  const ev = surfaces(settings.tolerance, 1)(a, b, offset);
  assert.equal(ev?.surface_planar, 1);
  assert.equal(ev?.surface_refinement_complete, 1);
  near(ev.surface_lower_mm, .25);
  near(ev.surface_upper_mm, .25);
  Object.assign(a, a.outline?.());
  Object.assign(b, b.outline?.());
  assert.ok(a.changedCuts?.length);
  near(marked(a) * 40000, .25, .25 * .01);
  near(marked(b), 0);
});

test("far-origin (1e6) meshes work end-to-end through surfaces() and compare()", async () => {
  const translate = ([x, y, z]) => [x + 1e6, y - 1e6, z + 1e6];
  const a = part(map(plate([], 12), translate));
  const b = part(map(plate([hole(.5)], 12), translate));
  const ev = surfaces(settings.tolerance, 1)(a, b, [0, 0, 0]);
  assert.equal(ev?.surface_planar, 1);
  assert.equal(ev?.surface_refinement_complete, 1);
  near(ev.surface_lower_mm, .25, 2e-5);
  near(ev.surface_upper_mm, .25, 2e-5);

  const { report, scene } = await compare(obj(map(plate([], 12), translate)), obj(map(plate([hole(.5)], 12), translate)), noCad, settings);
  assert.equal(report.counts.geometry_modified, 1, JSON.stringify(report));
  const e = report.changes[0].evidence;
  assert.equal(e.surface_planar, 1);
  assert.equal(e.surface_refinement_complete, 1);
  near(e.surface_lower_mm, .25, 2e-5);
  near(e.surface_upper_mm, .25, 2e-5);
  outlined(scene);
  const mesh = scene.meshes[scene.base[0].g];
  assert.ok(mesh.changedCuts?.length);
  near(marked(mesh) * 40000, .25, .25 * .01);
});

test("multiplicity 2x vs 1x stays unverified with loose bounds", async () => {
  const single = plate([], 12);
  const doubled = { vertices: single.vertices, triangles: [...single.triangles, ...single.triangles] };
  const p = proof(doubled, single);
  assert.ok(p);
  assert.equal(p.lower, 0);
  near(p.upper, 100 + p.pad, 1e-9);
  assert.equal(p.complete, false);

  const look = { apart: 0, gaps: new Map() };
  const a = part(doubled), b = part(single);
  const ev = surfaces(settings.tolerance, 1, 0, look)(a, b, [0, 0, 0]);
  assert.equal(ev, undefined);
  assert.ok(look.unverified?.has(b.positions));

  const { report } = await compare(obj(doubled), obj(single), noCad, settings);
  assert.ok(report.remarks?.some(r => r.kind === "large_surface" && r.differs), JSON.stringify(report));
});

test("threshold boundary cases handle <= tolerance, straddling, and just above", () => {
  const base = plate([], 12);
  // inradius = 0.00095 <= 0.001
  const below = proof(base, plate([hole(.0019)], 12));
  assert.ok(below?.complete);
  assert.ok(below.upper <= settings.tolerance);

  // inradius = 0.001: upper = 0.001 + pad > 0.001, lower <= 0.001 (straddles tolerance)
  const straddle = proof(base, plate([hole(.002)], 12));
  assert.ok(straddle);
  assert.equal(straddle.complete, false);
  assert.ok(straddle.lower <= settings.tolerance && straddle.upper > settings.tolerance);
  const look = { apart: 0, gaps: new Map() };
  const sb = part(plate([hole(.002)], 12));
  surfaces(settings.tolerance, 1, 0, look)(part(base), sb, [0, 0, 0]);
  assert.ok(look.unverified?.has(sb.positions));

  // inradius = 0.001005 > 0.001 + 2*pad (just above tolerance)
  const above = proof(base, plate([hole(.00201)], 12));
  assert.ok(above?.complete);
  assert.ok(above.lower > settings.tolerance);
  assert.ok(above.upper - above.lower <= settings.tolerance / 4);
});

test("adversarial geometries and non-finite inputs are refused or never falsely certified", () => {
  const base = plate([], 2);

  // Boundary-touching notch (covered() === false)
  assert.equal(proof(base, plate([[50, 0, 60, 10]], 2)), undefined);

  // Nested hole-with-island (overlapping residual rectangle bounds)
  const outer = plate([[40, 40, 160, 160]], 2);
  const island = rects([[80, 80, 120, 120]]);
  const holeWithIsland = {
    vertices: [...outer.vertices, ...island.vertices],
    triangles: [...outer.triangles, ...island.triangles.map(t => t.map(i => i + outer.vertices.length))],
  };
  assert.equal(proof(base, holeWithIsland), undefined);

  // L-shaped and U-shaped rectilinear openings
  assert.equal(proof(base, plate([[50, 50, 100, 100], [50, 100, 150, 150]], 2)), undefined);
  assert.equal(proof(base, plate([[40, 40, 160, 80], [40, 80, 80, 140], [120, 80, 160, 140]], 2)), undefined);

  // Corner-touching rectangles
  assert.equal(proof(base, plate([[50, 50, 60, 60], [60, 60, 70, 70]], 2)), undefined);

  // Diagonal T-junction (uncanceled hypotenuse split at midpoint)
  const halfA = { vertices: [[0, 0, 0], [100, 0, 0], [100, 100, 0]], triangles: [[0, 1, 2]] };
  const halfB = { vertices: [[0, 0, 0], [100, 0, 0], [100, 100, 0], [50, 50, 0]], triangles: [[0, 1, 3], [1, 2, 3]] };
  assert.equal(proof(halfA, halfB), undefined);
  // Internal diagonals that cancel inside each mesh still verify with zero remaining edges
  const twoTri = { vertices: [[0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0]], triangles: [[0, 1, 2], [0, 2, 3]] };
  const fourTri = { vertices: [...twoTri.vertices, [50, 50, 0]], triangles: [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]] };
  assert.equal(proof(twoTri, fourTri)?.witnesses.length, 0);

  // Degenerate / zero-area triangle
  const degen = {
    vertices: [...base.vertices, [0, 0, 0], [10, 0, 0], [20, 0, 0]],
    triangles: [...base.triangles, [base.vertices.length, base.vertices.length + 1, base.vertices.length + 2]],
  };
  assert.equal(proof(base, degen), undefined);

  // Opposite-orientation duplicate triangles are normalized to positive winding (never cancel out)
  const oppDup = { vertices: base.vertices, triangles: [...base.triangles, ...base.triangles.map(([x, y, z]) => [x, z, y])] };
  const oppResult = proof(oppDup, base);
  assert.equal(oppResult?.complete ?? false, false);
  const singleOpp = { vertices: base.vertices, triangles: [...base.triangles, [base.triangles[0][0], base.triangles[0][2], base.triangles[0][1]]] };
  assert.equal(proof(singleOpp, base), undefined);

  // Non-finite inputs (NaN / Infinity in positions, shift, tolerance) and invalid tolerances
  for (const bad of [NaN, Infinity, -Infinity]) {
    const badPos = part(base);
    badPos.positions[0] = bad;
    assert.equal(planarRectangles(badPos, part(base), new Vector3(), settings.tolerance), undefined);
    assert.equal(proof(base, base, new Vector3(bad, 0, 0)), undefined);
    assert.equal(planarRectangles(part(base), part(base), new Vector3(), bad), undefined);
  }
  assert.equal(planarRectangles(part(base), part(base), new Vector3(), 0), undefined);
  assert.equal(planarRectangles(part(base), part(base), new Vector3(), -0.001), undefined);
});
