import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { joinFaces } from "../src/formats/shells.ts";
import { outlined } from "../src/formats/cuts.ts";
import { pack } from "../src/lib/packed.ts";
import { openResult } from "../src/lib/checkResult.ts";

let cad;
const reader = () => (cad ??= occt());
const near = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, String(actual) + " vs " + expected);
const file = (ext, origin, tag) => ({
  name: "cube." + ext,
  bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/cad-coordinate-precision/${origin}-${tag}.${ext}`, import.meta.url))),
});
const settings = { base: "mm", head: "mm", tolerance: 0.001 };

for (const ext of ["step", "iges", "brep"]) {
  test(`${ext} retains a 20 µm edit at both distant origins, with local render geometry`, async () => {
    for (const offset of [0, 1e6, -1e6]) {
      const base = file(ext, offset, "base"), head = file(ext, offset, "head");
      const parsed = await model(head, "mm", reader);
      assert.equal(parsed.parts.length, 1);
      assert.ok(parsed.parts[0].positions instanceof (offset ? Float64Array : Float32Array));
      const { report, scene } = await compare(base, head, reader, settings);
      assert.equal(report.counts.geometry_modified, 1, JSON.stringify(report));
      near(report.changes[0].evidence.max_sample_mm, .02);
      for (const [side, edit] of [["base", 0], ["head", .02]]) {
        const occ = scene[side][0], mesh = scene.meshes[occ.g];
        assert.ok(mesh.positions instanceof Float32Array);
        const xs = [...mesh.positions].filter((_, i) => i % 3 === 0).map(x => x + occ.m[3]);
        near(Math.min(...xs), offset);
        near(Math.max(...xs), offset + 10 + edit);
      }
      const same = (await compare(head, head, reader, settings)).report;
      assert.equal(same.changes.length, 0, JSON.stringify(same));
    }
  });
  test(`${ext} retains a genuine 0.25 mm rigid translation at far origin`, async () => {
    const { report } = await compare(file(ext, 1e6, "base"), file(ext, 1e6, "moved"), reader, settings);
    assert.equal(report.counts.position_modified, 1, JSON.stringify(report));
    near(report.changes[0].evidence.centroid_moved_mm, .25);
    near(report.changes[0].before[0], 1e6 + 5);
    near(report.changes[0].after[0], 1e6 + 5.25);
  });
}

test("BREP unit scaling preserves far-origin precision", async () => {
  const settingsM = { base: "m", head: "m", tolerance: .001 };
  const { report } = await compare(file("brep", 1e6, "base"), file("brep", 1e6, "head"), reader, settingsM);
  assert.equal(report.counts.geometry_modified, 1, JSON.stringify(report));
  near(report.changes[0].evidence.max_sample_mm, 20, 1e-4);
});

test("loose CAD faces stay separate when parallel edges differ at a far origin", () => {
  const mesh = (x, sameEdge = false) => ({
    name: "face",
    attributes: { position: { array: [x, 0, 0, x, 1, 0, x, 0, sameEdge ? -1 : 1] } },
    index: { array: [0, 1, 2] },
    brep_faces: [{ first: 0, last: 0 }],
  });
  const root = { name: "", meshes: [0, 1], children: [] };
  assert.deepEqual(joinFaces(root, [mesh(1e6), mesh(1e6 + .02)]).root.meshes, [0, 1]);
  assert.deepEqual(joinFaces(root, [mesh(1e6), mesh(1e6, true)]).root.meshes, [0]);
});

test("a packed far-origin CAD review retains world placement and measurement", async () => {
  const { report, scene } = await compare(file("step", 1e6, "base"), file("step", 1e6, "head"), reader, settings);
  outlined(scene);
  const result = openResult(pack({
    made: { by: "site", app: "12a94134", at: "2026-12-24T10:15Z" },
    title: "Precision control", files: { old: "base.step", new: "head.step" }, formats: ["step", "step"],
    settings, notes: report.notes ?? [], report, scene,
  }));
  near(result.report.changes[0].evidence.max_sample_mm, .02);
  for (const side of ["base", "head"]) {
    assert.deepEqual(result.scene[side][0].m, scene[side][0].m);
    const actual = result.scene.meshes[result.scene[side][0].g];
    const original = scene.meshes[scene[side][0].g];
    assert.deepEqual(actual.positions, original.positions);
  }
});
