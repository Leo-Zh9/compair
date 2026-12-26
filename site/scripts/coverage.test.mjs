import test from "node:test";
import assert from "node:assert/strict";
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
