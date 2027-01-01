import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { compare } from "../src/formats/compare.ts";
import { describe } from "../src/approx/diff.ts";
import { model } from "../src/formats/model.ts";
import { nativeSphere, sameNativeSphere } from "../src/formats/step/nativeSphere.ts";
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
  const withNaN = p.positions.slice();
  withNaN[0] = NaN;
  assert.equal(nativeSphere(file, changed({ positions: withNaN }), "mm"), undefined);
});

test("equalSphere skips non-identity surface probes when pc.isMoved or pc.isTurned", async () => {
  const brep = input("sphere", "brep");
  const buildSphere = (lats, lonAt) => {
    const r = 5, pos = [0, 0, r], lon = lonAt(0).length;
    for (let i = 1; i < lats.length - 1; i++) {
      const phi = lats[i], z = r * Math.cos(phi), rho = r * Math.sin(phi);
      for (const th of lonAt(i)) pos.push(rho * Math.cos(th), rho * Math.sin(th), z);
    }
    const south = pos.length / 3;
    pos.push(0, 0, -r);
    const idx = [], rings = lats.length - 2, at = (ri, j) => 1 + ri * lon + (j % lon);
    for (let j = 0; j < lon; j++) idx.push(0, at(0, j), at(0, j + 1));
    for (let ri = 0; ri < rings - 1; ri++) {
      for (let j = 0; j < lon; j++) {
        const a = at(ri, j), b = at(ri, j + 1), c = at(ri + 1, j), d = at(ri + 1, j + 1);
        idx.push(a, c, d, a, d, b);
      }
    }
    for (let j = 0; j < lon; j++) idx.push(south, at(rings - 1, j + 1), at(rings - 1, j));
    return { positions: new Float32Array(pos), index: new Uint32Array(idx) };
  };
  const fakeReader = (meshes) => {
    let call = 0;
    return async () => ({
      ReadBrepFile: () => {
        const m = meshes[call++];
        return {
          success: true,
          root: { name: "Model", meshes: [0], children: [] },
          meshes: [{
            name: "Sphere",
            color: [0.5, 0.5, 0.5],
            attributes: { position: { array: m.positions } },
            index: { array: m.index },
            brep_faces: [{ first: 0, last: m.index.length / 3 - 1, color: [0.5, 0.5, 0.5] }],
          }],
        };
      },
    });
  };
  const asParsed = (m) => ({ parts: [{ name: "Sphere", node: "Sphere", path: ["Sphere"], positions: m.positions, index: m.index, faces: 1 }] });

  // Case 1: skewed latitude density flipped across Z -> sameShape, pc.isMoved === true (> 0.02 mm).
  const skewed = Array.from({ length: 13 }, (_, i) => Math.PI * (i / 12) ** 1.8);
  const flipped = skewed.map((p) => Math.PI - p).reverse();
  const evenLon = () => Array.from({ length: 32 }, (_, j) => (2 * Math.PI * j) / 32);
  const movedA = buildSphere(skewed, evenLon), movedB = buildSphere(flipped, evenLon);
  const dMovedA = describe(movedA.positions, movedA.index), dMovedB = describe(movedB.positions, movedB.index);
  assert.ok(Math.hypot(...dMovedA.c.map((v, i) => dMovedB.c[i] - v)) > 0.02);
  assert.deepEqual(nativeSphere(brep, asParsed(movedA), "mm"), { center: [0, 0, 0], radius: 5 });
  assert.deepEqual(nativeSphere(brep, asParsed(movedB), "mm"), { center: [0, 0, 0], radius: 5 });
  const movedRes = await compare(brep, brep, fakeReader([movedA, movedB]), settings);
  assert.deepEqual(movedRes.report.changes, []);
  assert.ok(!movedRes.report.remarks?.some((r) => r.kind === "large_surface" || r.differs));
  assert.equal(movedRes.scene.registration, null);

  // Case 2: clustered longitude density rotated 45 deg -> sameShape, pc.isTurned === true (orientRel > 0.003).
  const evenLat = Array.from({ length: 25 }, (_, i) => (Math.PI * i) / 24);
  const clustered = (rot) => () => Array.from({ length: 24 }, (_, j) => {
    const u = j / 24;
    return 2 * Math.PI * u + 0.35 * Math.sin(4 * Math.PI * u) + rot;
  });
  const turnedA = buildSphere(evenLat, clustered(0)), turnedB = buildSphere(evenLat, clustered(Math.PI / 4));
  const dTurnedA = describe(turnedA.positions, turnedA.index), dTurnedB = describe(turnedB.positions, turnedB.index);
  let num = 0, den = 0;
  for (let i = 0; i < 6; i++) {
    const w = i < 3 ? 1 : 2;
    num += w * (dTurnedA.I[i] - dTurnedB.I[i]) ** 2;
    den += w * Math.max(dTurnedA.I[i] ** 2, dTurnedB.I[i] ** 2);
  }
  assert.ok(Math.sqrt(num / den) > 0.003);
  assert.deepEqual(nativeSphere(brep, asParsed(turnedA), "mm"), { center: [0, 0, 0], radius: 5 });
  assert.deepEqual(nativeSphere(brep, asParsed(turnedB), "mm"), { center: [0, 0, 0], radius: 5 });
  const turnedRes = await compare(brep, brep, fakeReader([turnedA, turnedB]), settings);
  assert.deepEqual(turnedRes.report.changes, []);
  assert.ok(!turnedRes.report.remarks?.some((r) => r.kind === "large_surface" || r.differs));
  assert.equal(turnedRes.scene.registration, null);
});

test("nativeSphere rejects far-origin, IGES non-MM/transform/blank-ID, BREP Locations > 0, and tiny deltas", async () => {
  const brep = input("sphere", "brep"), brepParsed = await read(brep);
  const brepText = new TextDecoder().decode(brep.bytes);

  // Far-origin rejection: rounding = 600 * 2**-22 ≈ 0.000143 > 0.000125.
  const farBrep = { ...brep, bytes: new TextEncoder().encode(brepText.replace("4 0 0 0 0 0 1 1 0 -0 -0 1 0 5", "4 600 0 0 0 0 1 1 0 -0 -0 1 0 5")) };
  const shiftedPositions = brepParsed.parts[0].positions.slice();
  for (let i = 0; i < shiftedPositions.length; i += 3) shiftedPositions[i] += 600;
  assert.equal(nativeSphere(farBrep, { ...brepParsed, parts: [{ ...brepParsed.parts[0], positions: shiftedPositions }] }, "mm"), undefined);

  // BREP Locations > 0 rejection.
  const locatedBrep = { ...brep, bytes: new TextEncoder().encode(brepText.replace(/^Locations 0$/m, "Locations 1")) };
  assert.equal(nativeSphere(locatedBrep, brepParsed, "mm"), undefined);

  // IGES non-MM, non-zero transform matrix 124, and blank / zero sequence ID rejection.
  const iges = input("sphere", "iges"), igesParsed = await read(iges);
  const igesText = new TextDecoder().decode(iges.bytes);
  const nonMmIges = { ...iges, bytes: new TextEncoder().encode(igesText.replace(",2,2HMM,", ",1,2HIN,")) };
  assert.equal(nativeSphere(nonMmIges, igesParsed, "mm"), undefined);
  const transformedIges = {
    ...iges,
    bytes: new TextEncoder().encode(igesText.replace(
      /^(     186       1       0       0       0       0)       0/m,
      "$1      25",
    )),
  };
  assert.equal(nativeSphere(transformedIges, igesParsed, "mm"), undefined);
  const blankIdIges = { ...iges, bytes: new TextEncoder().encode(igesText.replace(/D0000001$/m, "D       ")) };
  assert.equal(nativeSphere(blankIdIges, igesParsed, "mm"), undefined);
  const zeroIdIges = { ...iges, bytes: new TextEncoder().encode(igesText.replace(/D0000001$/m, "D0000000")) };
  assert.equal(nativeSphere(zeroIdIges, igesParsed, "mm"), undefined);

  // sameNativeSphere rejects tiny radius/center deltas (0.001 mm).
  const base = { center: [0, 0, 0], radius: 5 };
  assert.equal(sameNativeSphere(base, { center: [0, 0, 0], radius: 5 }), true);
  assert.equal(sameNativeSphere(base, { center: [0, 0, 0], radius: 5.001 }), false);
  assert.equal(sameNativeSphere(base, { center: [0.001, 0, 0], radius: 5 }), false);
});
