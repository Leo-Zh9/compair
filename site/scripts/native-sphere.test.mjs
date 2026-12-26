import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { nativeSphere, sameNativeSphere } from "../src/formats/nativeSphere.ts";
const require = createRequire(import.meta.url);
let kernel;
const reader = async () => kernel ??= await require("occt-import-js")();
const input = (name, ext, folder = "accuracy-extended") => ({
  name: "part." + ext, bytes: new Uint8Array(readFileSync(new URL("../../fixtures/" + folder + "/" + name + "." + ext, import.meta.url))),
});
const read = (file) => model(file, "mm", reader);
const settings = { base: "mm", head: "mm", tolerance: 0.001 };
const run = (one, two, tolerance = 0.001) => compare(one, two, reader, { ...settings, tolerance });
const close = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} != ${b}`);

for (const ext of ["step", "iges", "brep"]) {
  test(ext + " native sphere pole axis is not an observable rotation", async () => {
    const a = input("sphere", ext), b = input("sphere-reoriented", ext);
    assert.deepEqual(nativeSphere(a, await read(a), "mm"), { center: [0, 0, 0], radius: 5 });
    assert.ok(sameNativeSphere(nativeSphere(a, await read(a), "mm"), nativeSphere(b, await read(b), "mm")));
    for (const tolerance of [0.001, 0.15]) {
      const { report, scene } = await run(a, b, tolerance);
      assert.deepEqual(report.changes, []);
      assert.ok(!report.remarks?.some((r) => r.differs));
      assert.equal(scene.registration, null);
      // Display retains the actual different tessellations, not synthetic spheres.
      assert.notDeepEqual(scene.meshes[0].positions, scene.meshes[1].positions);
    }
  });

  test(ext + " actual sphere radius and center changes remain detectable", async () => {
    const a = input("sphere", ext);
    const grown = input("sphere-grown", ext), moved = input("sphere-translated", ext, "native-sphere");
    for (const tolerance of [0.001, 0.15]) {
      const edits = (await run(a, grown, tolerance)).report.changes;
      assert.equal(edits.length, 1);
      assert.equal(edits[0].category, "geometry_modified");
      close(edits[0].evidence.max_sample_mm, 0.02);
      const translation = (await run(a, moved, tolerance)).report.changes;
      assert.equal(translation.length, 1);
      assert.equal(translation[0].category, "position_modified");
      assert.equal(translation[0].evidence.turned, false);
      close(translation[0].evidence.centroid_moved_mm, 1);
    }
  });

  test(ext + " flattened sphere and notched cylinder preserve observable rotations", async () => {
    for (const name of ["sphere-cap", "cylinder-notched"]) {
      // #347: the STEP reader reconstructs the complementary cap. Its import
      // is tested independently; do not require a rotation for the wrong solid.
      if (ext === "step" && name === "sphere-cap") continue;
      const original = input(name, ext, "native-sphere"), turned = input(name + "-rotated", ext, "native-sphere");
      assert.equal(nativeSphere(original, await read(original), "mm"), undefined);
      assert.equal(nativeSphere(turned, await read(turned), "mm"), undefined);
      const changes = (await run(original, turned)).report.changes;
      assert.equal(changes.length, 1);
      assert.equal(changes[0].category, "position_modified");
      assert.equal(changes[0].evidence.turned, true);
    }
  });
}

test("the narrow proof rejects assembly placement, kernel mismatch, open or undrawn geometry", async () => {
  const file = input("sphere", "step"), parsed = await read(file);
  const source = new TextDecoder().decode(file.bytes);
  const withPlacement = { ...file, bytes: new TextEncoder().encode(source.replace("ENDSEC;\nEND-ISO", "#999 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#5,#5,$);\nENDSEC;\nEND-ISO")) };
  assert.equal(nativeSphere(withPlacement, parsed, "mm"), undefined);
  const p = parsed.parts[0], changed = (extra) => ({ ...parsed, parts: [{ ...p, ...extra }] });
  assert.equal(nativeSphere(file, changed({ undrawn: 1 }), "mm"), undefined);
  assert.equal(nativeSphere(file, changed({ index: p.index.slice(3) }), "mm"), undefined);
  const altered = p.positions.slice();
  altered[0] += 0.02;
  assert.equal(nativeSphere(file, changed({ positions: altered }), "mm"), undefined);
  assert.equal(nativeSphere(file, { ...parsed, parts: [p, p] }, "mm"), undefined);
});
