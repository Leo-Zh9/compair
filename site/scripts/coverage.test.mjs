import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { coverageText, setCoverage } from "../src/lib/coverage.ts";
import { withoutChanges, besideRows } from "../src/lib/remarks.ts";
import { markdown } from "../src/lib/markdown.ts";

const file = (name, text) => ({ name, bytes: new TextEncoder().encode(text) });
const noCad = () => { throw new Error("Unexpected kernel"); };
const empty = () => ({mode:"approximate", registration:null, changes:[], counts:{}, remarks:[], bom:[], geometry_bom:null, impacted_assemblies:[], reframed_placements:0, symmetric_spins:0});
const triangle = "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
test("matching parsed triangles never imply original-file equivalence", async () => {
  const { report, scene } = await compare(file("a.obj", triangle), file("b.obj", triangle), noCad);
  assert.equal(report.coverage.method, "mesh");
  assert.equal(report.coverage.parsed_triangles_match, true);
  assert.match(withoutChanges(report), /No changes detected above 0\.15 mm in compared data/);
  assert.match(withoutChanges(report), /does not establish equivalence/);
  assert.match(markdown({report, scene, title:"Example", notes:[]}, [], {}, "", ""), /Coverage:.*Parsed triangles match/);
});
test("omitted data with equal counts is still partial", () => {
  const report = empty();
  report.remarks.push({kind:"not_compared", text:"Not compared: 2 viewports.", differs:false});
  setCoverage(report, "drawing");
  assert.equal(report.coverage.state, "partial");
  assert.match(withoutChanges(report), /Some input data was not fully compared/);
  assert.match(besideRows(report, true).text, /Some input data was not fully compared/);
});
test("sampling gaps and unresolved parts stay inconclusive", () => {
  const report = empty();
  report.remarks.push({kind:"large_surface", text:"A small hole could be missed.", differs:true});
  setCoverage(report, "mesh");
  assert.equal(report.coverage.state, "inconclusive");
  assert.match(coverageText(report), /Some results are inconclusive/);
  assert.doesNotMatch(withoutChanges(report), /No changes/);
  const ambiguous = empty();
  ambiguous.changes.push({category:"unresolved_identity"});
  setCoverage(ambiguous, "mesh");
  assert.equal(ambiguous.coverage.state, "inconclusive");
});
test("robot comparison states that external mesh contents were not compared", async () => {
  const robot = file("robot.urdf", '<robot name="r"><link name="base"/></robot>');
  const { report } = await compare(robot, robot, noCad);
  assert.equal(report.coverage.method, "robot");
  assert.match(coverageText(report), /not the contents of external meshes/);
});
const make3mf = (unit, scale, extra = "", resourcesExtra = "") => ({
  name: "part.3mf",
  bytes: zipSync({
    "3D/3dmodel.model": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<!-- comment mentioning <model unit="inch"> is ignored -->` +
      `<model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">${extra}` +
      `<resources>${resourcesExtra}<object id="1" name="tri" type="model"><mesh><vertices>` +
      `<vertex x="0" y="0" z="0"/><vertex x="${scale}" y="0" z="0"/><vertex x="0" y="${scale}" z="0"/>` +
      `</vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>` +
      `<build><item objectid="1"/></build></model>`,
    ),
  }),
});
test("plain 3MF unit re-export with identical geometry stays limited without left_out remark", async () => {
  const { report } = await compare(make3mf("millimeter", 25.4), make3mf("inch", 1), noCad);
  assert.equal((report.remarks ?? []).some((r) => r.kind === "left_out"), false);
  assert.equal(report.coverage.state, "limited");
  assert.equal(report.coverage.parsed_triangles_match, true);
});
test("3MF pair with differing metadata still reports left_out and partial coverage", async () => {
  const base = make3mf("millimeter", 10, '<metadata name="Title">Old</metadata>');
  const head = make3mf("millimeter", 10, '<metadata name="Title">New</metadata>');
  const { report } = await compare(base, head, noCad);
  assert.ok(report.remarks.some((r) => r.kind === "left_out" && r.differs === false &&
    r.text === "Colors, materials and slicer settings were not compared."));
  assert.equal(report.coverage.state, "partial");
});
test("3MF pair with both unit change and differing basematerials stays partial", async () => {
  const base = make3mf("millimeter", 25.4, "", '<basematerials id="2"><base name="Red" displaycolor="#FF0000FF"/></basematerials>');
  const head = make3mf("inch", 1, "", '<basematerials id="2"><base name="Blue" displaycolor="#0000FFFF"/></basematerials>');
  const { report } = await compare(base, head, noCad);
  assert.ok(report.remarks.some((r) => r.kind === "left_out" && r.differs === false &&
    r.text === "Colors, materials and slicer settings were not compared."));
  assert.equal(report.coverage.state, "partial");
});

test("empty limited comparisons report what was not checked", () => {
  for (const [kind, state, text, expected] of [
    ["not_compared", "partial", "One scene was not compared.", /Some input data was not fully compared/],
    ["large_surface", "inconclusive", "An area could not be sampled closely.", /Some results are inconclusive/],
  ]) {
    const report = empty();
    report.threshold_mm = 0.15;
    report.remarks.push({ kind, text, differs: false });
    setCoverage(report, "mesh");
    assert.equal(report.coverage.state, state);
    const message = withoutChanges(report);
    assert.match(message, /No changes detected above 0\.15 mm in compared data/);
    assert.match(message, expected);
    assert.ok(message.includes(text));
    assert.doesNotMatch(message, /No changes found/);
  }
});
test("lines, points and elements that are not measured are never called the same when they differ", async () => {
  const run = async (name, a, b) => (await compare(file(name, a), file(name, b), noCad)).report;
  const wires = triangle + "v 0 0 5\nv 1 0 5\n";
  const same = await run("a.obj", wires + "l 4 5\n", wires + "l -1 -2\n");
  assert.deepEqual(same.remarks.map((r) => [r.text, r.differs]), [["Left out: 1 line segment. The same in both files.", false]]);
  assert.equal(same.coverage.state, "partial");
  for (const other of [wires.replace("v 1 0 5", "v 2 0 5") + "l 4 5\n", triangle]) {
    const report = await run("a.obj", wires + "l 4 5\n", other);
    assert.deepEqual(report.changes, []);
    assert.equal(report.remarks.find((r) => r.kind === "left_out").differs, true);
    assert.doesNotMatch(withoutChanges(report), /No changes/);
  }
  const robot = (extra) => `<robot name="r"><link name="base">${extra}</link></robot>`;
  const contact = '<contact><friction value="1" note="a"/></contact>';
  assert.equal((await run("a.urdf", robot(contact), robot('<contact>\n <friction note="a" value="1"/></contact>'))).remarks[0].differs, false);
  assert.equal((await run("a.urdf", robot(contact), robot(contact.replace('"1"', '"9"')))).remarks[0].differs, true);
  const colored = '<robot name="r"><material name="red"/><link name="base"/></robot>';
  assert.equal((await run("a.urdf", colored, robot(""))).remarks, undefined);
});
test("another export of the same lines and beams is the same, and a move of 0.002 mm is not", async () => {
  const said = async (a, b) => (await compare(a, b, noCad)).report.remarks.map((r) => r.differs);
  // Edges of a model far from the origin, once placed by their node and once written where they are, in meters.
  const points = Array.from({ length: 600 }, (_, i) => ((i * 37) % 997) / 1000);
  const edges = (values, move = 0) => {
    const data = Buffer.from(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, ...values]).buffer);
    const view = (byteOffset, count) => ({ buffer: 0, byteOffset, byteLength: 12 * count });
    const accessor = (bufferView, count) => ({ bufferView, componentType: 5126, count, type: "VEC3", min: [0, 0, 0], max: [9, 9, 9] });
    return file("a.gltf", JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { mesh: 1, translation: [move, 0, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }, { primitives: [{ mode: 1, attributes: { POSITION: 1 } }] }],
      accessors: [accessor(0, 3), accessor(1, values.length / 3)], bufferViews: [view(0, 3), view(36, values.length / 3)],
      buffers: [{ byteLength: data.length, uri: "data:application/octet-stream;base64," + data.toString("base64") }] }));
  };
  for (const move of [0.2, 1.3, 5.7]) {
    const baked = points.map((v, i) => (i % 3 ? v : v + move));
    assert.deepEqual(await said(edges(points, move), edges(baked)), [false]);
    // The same segments, last first and each from its other end.
    const turned = Array.from({ length: 100 }, (_, i) => baked.slice(6 * i, 6 * i + 6)).reverse().flatMap((s) => [...s.slice(3), ...s.slice(0, 3)]);
    assert.deepEqual(await said(edges(points, move), edges(turned)), [false]);
    assert.deepEqual(await said(edges(points, move), edges(baked.map((v, i) => (i === 300 ? v + 0.000005 : v)))), [true]);
  }
  const lattice = (unit, side, radius) => ({ name: "a.3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8(
    `<model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1"><mesh><vertices>` +
    `<vertex x="0" y="0" z="0"/><vertex x="${side}" y="0" z="0"/><vertex x="0" y="${side}" z="0"/></vertices>` +
    `<triangles><triangle v1="0" v2="1" v3="2"/></triangles><beamlattice radius="${radius}" minlength="${radius}">` +
    `<beams><beam v1="0" v2="1" cap1="sphere"/></beams></beamlattice></mesh></object></resources><build><item objectid="1"/></build></model>`) }) });
  // The second remark is about the colors and settings of a 3MF, which are not compared.
  assert.deepEqual(await said(lattice("inch", 0.1, 0.1), lattice("millimeter", 2.54, 2.54)), [false, false]);
  assert.deepEqual(await said(lattice("millimeter", 2.54, 2.54), lattice("millimeter", 2.54, 2.542)), [true]);
});
