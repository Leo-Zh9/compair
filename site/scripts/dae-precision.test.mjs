import assert from "node:assert/strict";
import { test } from "node:test";
import { model } from "../src/formats/model.ts";
import { compare } from "../src/formats/compare.ts";
import { renderCoordinates } from "../src/approx/precision.ts";
import { atRest } from "../src/formats/bones.ts";
import { Bone, BufferAttribute, BufferGeometry, Skeleton, SkinnedMesh } from "three";

const quads = [[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
function dae({ x = 0, width = 10, meter = 0.001, polygons = false, child = 0, parent = 0, second = false } = {}) {
  const vertices = [[0,0,0],[width,0,0],[width,10,0],[0,10,0],[0,0,10],[width,0,10],[width,10,10],[0,10,10]];
  const scale = 0.001 / meter;
  const coords = vertices.flatMap(([a,b,c]) => [(a + x) * scale,b * scale,c * scale]).join(" ");
  const triangles = quads.flatMap(([a,b,c,d]) => [a,b,c,a,c,d]);
  const input = '<input semantic="VERTEX" source="#v" offset="0"/>';
  const primitive = polygons ? `<polylist count="6">${input}<vcount>4 4 4 4 4 4</vcount><p>${quads.flat().join(" ")}</p></polylist>` : `<triangles count="12">${input}<p>${triangles.join(" ")}</p></triangles>`;
  const instance = '<instance_geometry url="#g"/>';
  const nodes = `<node id="outer" name="assembly"><translate>${parent * scale} 0 0</translate><node id="target" name="target"><translate>${child * scale} 0 0</translate>${instance}</node>${second ? '<node id="fixed" name="fixed"><translate>0 0 20</translate>' + instance + '</node>' : ''}</node>`;
  return { name: "precision.dae", bytes: new TextEncoder().encode(`<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="${meter}"/><up_axis>Y_UP</up_axis></asset>
  <library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="24">${coords}</float_array><technique_common><accessor source="#a" count="8" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v"><input semantic="POSITION" source="#p"/></vertices>${primitive}</mesh></geometry></library_geometries>
  <library_visual_scenes><visual_scene id="s">${nodes}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`) };
}
const settings = { base: "mm", head: "mm", tolerance: 0.001 };
const change = async (a, b, tolerance = 0.001) => (await compare(dae(a), dae(b), undefined, { ...settings, tolerance })).report.changes;
const close = (a, b, error = 1e-8) => assert.ok(Math.abs(a - b) <= error, `${a} vs ${b} (limit ${error})`);
const extent = (p) => {
  const xs = p.filter((_, i) => i % 3 === 0);
  return Math.max(...xs) - Math.min(...xs);
};

test("decimal source geometry retains a 20 micron change at both signs and both tolerances", async () => {
  for (const x of [1e6, -1e6]) for (const polygons of [false, true]) {
    const before = { x, polygons }, after = { ...before, width: 10.02 };
    const a = (await model(dae(before), "mm")).parts[0].positions;
    const b = (await model(dae(after), "mm")).parts[0].positions;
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
