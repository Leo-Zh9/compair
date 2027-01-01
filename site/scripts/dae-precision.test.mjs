import assert from "node:assert/strict";
import { test } from "node:test";
import { model } from "../src/formats/model.ts";
import { compare } from "../src/formats/compare.ts";
import { renderCoordinates } from "../src/approx/precision.ts";
import { atRest } from "../src/formats/bones.ts";
import { Unsupported } from "../src/formats/unsupported.ts";
import { Bone, BufferAttribute, BufferGeometry, Skeleton, SkinnedMesh } from "three";

const noCad = () => { throw new Error("Unexpected CAD reader"); };
const quads = [[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
const wrap = (geometries, nodes, meter = 0.001) => ({
  name: "precision.dae",
  bytes: new TextEncoder().encode(`<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="${meter}"/><up_axis>Y_UP</up_axis></asset>
  <library_geometries>${geometries}</library_geometries>
  <library_visual_scenes><visual_scene id="s">${nodes}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`),
});
const meshXml = (id, coords, primitives, extraSources = "") =>
  `<geometry id="${id}"><mesh><source id="${id}p"><float_array id="${id}a" count="${coords.length}">${coords.join(" ")}</float_array><technique_common><accessor source="#${id}a" count="${coords.length / 3}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>${extraSources}<vertices id="${id}v"><input semantic="POSITION" source="#${id}p"/></vertices>${primitives}</mesh></geometry>`;
function dae({ x = 0, width = 10, meter = 0.001, polygons = false, child = 0, parent = 0, second = false } = {}) {
  const vertices = [[0,0,0],[width,0,0],[width,10,0],[0,10,0],[0,0,10],[width,0,10],[width,10,10],[0,10,10]];
  const scale = 0.001 / meter;
  const coords = vertices.flatMap(([a,b,c]) => [(a + x) * scale,b * scale,c * scale]);
  const triangles = quads.flatMap(([a,b,c,d]) => [a,b,c,a,c,d]);
  const input = '<input semantic="VERTEX" source="#gv" offset="0"/>';
  const primitive = polygons ? `<polylist count="6">${input}<vcount>4 4 4 4 4 4</vcount><p>${quads.flat().join(" ")}</p></polylist>` : `<triangles count="12">${input}<p>${triangles.join(" ")}</p></triangles>`;
  const instance = '<instance_geometry url="#g"/>';
  const nodes = `<node id="outer" name="assembly"><translate>${parent * scale} 0 0</translate><node id="target" name="target"><translate>${child * scale} 0 0</translate>${instance}</node>${second ? '<node id="fixed" name="fixed"><translate>0 0 20</translate>' + instance + '</node>' : ''}</node>`;
  return wrap(meshXml("g", coords, primitive), nodes, meter);
}
const settings = { base: "mm", head: "mm", tolerance: 0.001 };
const change = async (a, b, tolerance = 0.001) => (await compare(dae(a), dae(b), noCad, { ...settings, tolerance })).report.changes;
const close = (a, b, error = 1e-8) => assert.ok(Math.abs(a - b) <= error, `${a} vs ${b} (limit ${error})`);
const extent = (p) => {
  const xs = p.filter((_, i) => i % 3 === 0);
  return Math.max(...xs) - Math.min(...xs);
};

test("decimal source geometry retains a 20 micron change at both signs and both tolerances", async () => {
  for (const x of [1e6, -1e6]) for (const polygons of [false, true]) {
    const before = { x, polygons }, after = { ...before, width: 10.02 };
    const a = (await model(dae(before), "mm", noCad)).parts[0].positions;
    const b = (await model(dae(after), "mm", noCad)).parts[0].positions;
    assert.ok(b instanceof Float64Array);
    close(extent(a), 10);
    close(extent(b), 10.02);
    for (const tolerance of [0.001, 0.15]) {
      const [row, ...extra] = await change(before, after, tolerance);
      assert.equal(row.category, "geometry_modified");
      assert.equal(extra.length, 0);
      close(row.evidence.max_sample_mm, 0.02, 1e-6);
    }
    const packed = renderCoordinates(b);
    assert.ok(packed.positions instanceof Float32Array);
    for (let i = 0; i < b.length; i++) close(packed.positions[i] + packed.m[3 + (i % 3) * 4], b[i], 1e-6);
  }
});

test("different COLLADA units and triangulation leave the same far geometry unchanged", async () => {
  const original = { x: 1e6, width: 10.02 };
  for (const meter of [0.001, 1, 0.0254]) {
    const reexport = { ...original, meter, polygons: true };
    assert.deepEqual(await change(original, reexport), []);
    const [row, ...extra] = await change({ ...reexport, width: 10 }, reexport);
    assert.equal(extra.length, 0);
    assert.equal(row.category, "geometry_modified");
    close(row.evidence.max_sample_mm, 0.02, 1e-6);
  }
});

test("a nested, shared geometry instance retains its separate position", async () => {
  const original = { x: -1e6, parent: 50, second: true, width: 10.02 };
  assert.deepEqual(await change(original, original), []);
  const [row, ...extra] = await change(original, { ...original, child: 0.5 });
  assert.equal(extra.length, 0);
  assert.equal(row.category, "position_modified");
  assert.equal(row.name, "target");
  close(row.evidence.centroid_moved_mm, 0.5);
});

test("skinning does not round transformed coordinates back to Float32", () => {
  const geometry = new BufferGeometry()
    .setAttribute("position", new BufferAttribute(new Float64Array([1e6 + 10.02, 0, 0]), 3))
    .setAttribute("skinIndex", new BufferAttribute(new Uint16Array([0,0,0,0]), 4))
    .setAttribute("skinWeight", new BufferAttribute(new Float32Array([1,0,0,0]), 4));
  const bone = new Bone(), mesh = new SkinnedMesh(geometry);
  mesh.add(bone);
  mesh.bind(new Skeleton([bone]));
  bone.position.x = 0.005;
  mesh.updateMatrixWorld(true);
  const posed = atRest(mesh).getAttribute("position");
  assert.ok(posed.array instanceof Float64Array);
  close(posed.getX(0), 1000010.025);
});

test("non-finite vertex tokens and out-of-range indices fail as invalid, not Unsupported", async () => {
  const validCoords = [[0,0,0],[10,0,0],[10,10,0],[0,10,0],[0,0,10],[10,0,10],[10,10,10],[0,10,10]].flat();
  const validTris = quads.flatMap(([a,b,c,d]) => [a,b,c,a,c,d]);
  const tri = (indices, source = "#gv") => `<triangles count="${indices.length / 3}"><input semantic="VERTEX" source="${source}" offset="0"/><p>${indices.join(" ")}</p></triangles>`;
  const badCases = [
    ["NaN token", meshXml("bad", ["NaN", ...validCoords.slice(1)], tri(validTris, "#badv"))],
    ["bad text token", meshXml("bad", ["oops", ...validCoords.slice(1)], tri(validTris, "#badv"))],
    ["out-of-range index", meshXml("bad", validCoords, tri([99, ...validTris.slice(1)], "#badv"))],
  ];
  for (const [label, badGeom] of badCases) {
    const used = wrap(badGeom, '<node id="n"><instance_geometry url="#bad"/></node>');
    await assert.rejects(
      () => compare(used, used, noCad, settings),
      (err) => err instanceof Error && !(err instanceof Unsupported) && err.message === "Invalid vertices or triangles. Export the file again.",
      `used ${label}`,
    );
    const withUnused = wrap(
      meshXml("g", validCoords, tri(validTris)) + badGeom,
      '<node id="n"><instance_geometry url="#g"/></node>',
    );
    assert.deepEqual((await compare(withUnused, withUnused, noCad, settings)).report.changes, [], `unused ${label}`);
  }
});

test("5+-vertex polygons retain a 20 micron change at large coordinates", async () => {
  const make = (width) => {
    const x = 1e6;
    const base = [[0,0,0],[width,0,0],[width,6,0],[width/2,10,0],[0,6,0]];
    const verts = [...base.map(([a,b,c]) => [a + x, b, c]), ...base.map(([a,b,c]) => [a + x, b, c + 10])];
    const faces = [[0,4,3,2,1],[5,6,7,8,9],[0,1,6,5],[1,2,7,6],[2,3,8,7],[3,4,9,8],[4,0,5,9]];
    const prim = `<polylist count="${faces.length}"><input semantic="VERTEX" source="#gv" offset="0"/><vcount>${faces.map((f) => f.length).join(" ")}</vcount><p>${faces.flat().join(" ")}</p></polylist>`;
    return wrap(meshXml("g", verts.flat(), prim), '<node id="n"><instance_geometry url="#g"/></node>');
  };
  const a = (await model(make(10), "mm", noCad)).parts[0].positions;
  const b = (await model(make(10.02), "mm", noCad)).parts[0].positions;
  assert.ok(b instanceof Float64Array);
  close(extent(a), 10);
  close(extent(b), 10.02);
  const [row, ...extra] = (await compare(make(10), make(10.02), noCad, settings)).report.changes;
  assert.equal(extra.length, 0);
  assert.equal(row.category, "geometry_modified");
  close(row.evidence.max_sample_mm, 0.02, 1e-6);
});

test("multi-primitive geometry retains a 20 micron change across mixed primitives and offsets", async () => {
  const make = (width) => {
    const x = 1e6;
    const verts = [[0,0,0],[width,0,0],[width,10,0],[0,10,0],[0,0,10],[width,0,10],[width,10,10],[0,10,10]].flatMap(([a,b,c]) => [a + x, b, c]);
    const trisA = quads.slice(0, 2).flatMap(([a,b,c,d]) => [a,b,c,a,c,d]);
    const trisB = quads.slice(2, 4).flatMap(([a,b,c,d]) => [a,b,c,a,c,d]);
    const polyFaces = quads.slice(4);
    const normals = `<source id="gn"><float_array id="gna" count="3">0 0 1</float_array><technique_common><accessor source="#gna" count="1" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>`;
    // Two <triangles> primitives share one buildGeometryType() call with different VERTEX offsets;
    // the <polylist> adds a second primitive type on the same <geometry>.
    const primitives =
      `<triangles count="${trisA.length / 3}"><input semantic="VERTEX" source="#gv" offset="0"/><p>${trisA.join(" ")}</p></triangles>` +
      `<triangles count="${trisB.length / 3}"><input semantic="NORMAL" source="#gn" offset="0"/><input semantic="VERTEX" source="#gv" offset="1"/><p>${trisB.flatMap((i) => [0, i]).join(" ")}</p></triangles>` +
      `<polylist count="${polyFaces.length}"><input semantic="VERTEX" source="#gv" offset="0"/><vcount>4 4</vcount><p>${polyFaces.flat().join(" ")}</p></polylist>`;
    return wrap(meshXml("g", verts, primitives, normals), '<node id="n"><instance_geometry url="#g"/></node>');
  };
  const parts = (await model(make(10.02), "mm", noCad)).parts;
  assert.equal(parts.length, 2);
  for (const part of parts) {
    assert.ok(part.positions instanceof Float64Array);
    close(extent(part.positions), 10.02);
  }
  const rows = (await compare(make(10), make(10.02), noCad, settings)).report.changes;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.category, "geometry_modified");
    close(row.evidence.max_sample_mm, 0.02, 1e-6);
  }
});

test("large local coordinates translated back near origin compact to Float32 while keeping 20 micron delta", async () => {
  const before = { x: 1e6, parent: -1e6, width: 10 };
  const after = { x: 1e6, parent: -1e6, width: 10.02 };
  const parsed = (await model(dae(after), "mm", noCad)).parts[0].positions;
  assert.ok(parsed instanceof Float32Array);
  close(extent(parsed), 10.02, 1e-6);
  const { report, scene } = await compare(dae(before), dae(after), noCad, settings);
  const [row, ...extra] = report.changes;
  assert.equal(extra.length, 0);
  assert.equal(row.category, "geometry_modified");
  close(row.evidence.max_sample_mm, 0.02, 1e-6);
  const packed = renderCoordinates(parsed);
  assert.ok(packed.positions instanceof Float32Array);
  assert.ok(scene.meshes[scene.head[0].g].positions instanceof Float32Array);
  for (let i = 0; i < parsed.length; i++) close(packed.positions[i] + packed.m[3 + (i % 3) * 4], parsed[i], 1e-6);
});
