import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { model } from "../src/formats/model.ts";
import { compare } from "../src/formats/compare.ts";
import { describe } from "../src/approx/diff.ts";
import { flatten, OCCT_PARAMS } from "../src/approx/flatten.ts";
import { joinFaces } from "../src/formats/shells.ts";
import { verifyStepSphericalTrim } from "../src/formats/step/stepSphericalTrim.ts";
import { Step } from "../src/formats/step/solids.ts";

const require = createRequire(import.meta.url);
let kernel;
const reader = async () => kernel ??= await require("occt-import-js")();
const input = (name, folder = "step-spherical-trim") => ({
  name: name + ".step",
  bytes: new Uint8Array(readFileSync(new URL("../../fixtures/" + folder + "/" + name + ".step", import.meta.url))),
});
const read = (file) => model(file, "mm", reader);
const rawRead = async (file) => {
  const api = await reader();
  const r = api.ReadStepFile(file.bytes, OCCT_PARAMS);
  const { root, meshes } = joinFaces(r.root, r.meshes);
  return flatten(root, meshes.map((m) => ({
    name: m.name || "",
    positions: Float32Array.from(m.attributes.position.array),
    index: Uint32Array.from(m.index.array),
    faces: m.brep_faces?.length,
  })));
};
const encode = (text) => new TextEncoder().encode(text);
const refused = /STEP reader reconstructed a spherical trim on the wrong side of its cutting plane/;

test("the complementary cap is refused instead of displaying the wrong closed solid", async () => {
  const a = input("sphere-cap", "native-sphere"), b = input("sphere-cap-rotated", "native-sphere");
  for (const f of [a, b]) await assert.rejects(read(f), refused);
  await assert.rejects(compare(a, b, reader), refused);
});

test("legitimate spherical trims import on both sides, including major and minor polar caps", async () => {
  // Analytical volume: cap height 2 mm on 5 mm sphere. Mesh deflection means
  // the imported enclosed volume is a lower approximation, not native volume.
  const minor = Math.PI * 2 ** 2 * (5 - 2 / 3), major = 4 * Math.PI * 5 ** 3 / 3 - minor;
  for (const name of ["left-minor", "right-minor", "native-polar-minor", "right-major", "native-polar-major"]) {
    const { parts } = await read(input(name)), p = parts[0];
    assert.equal(parts.length, 1);
    assert.ok(p.faces >= 2);
    const { closed, vol } = describe(p.positions, p.index);
    const expected = name.endsWith("minor") ? minor : major;
    assert.ok(closed && vol > 0.9 * expected && vol <= expected * 1.00001, `${name}: ${vol} versus ${expected}`);
  }
});

test("source-level guard makes no claim if the parsed mesh cannot be associated with the source placement", async () => {
  const f = input("native-polar-major"), p = await read(f);
  const original = p.parts[0], positions = original.positions.slice();
  for (let i = 0; i < positions.length; i += 3) positions[i] += 10;
  assert.doesNotThrow(() => verifyStepSphericalTrim(f.bytes, { ...p, parts: [{ ...original, positions }] }));
  assert.doesNotThrow(() => verifyStepSphericalTrim(f.bytes, { ...p, parts: [original, original] }));
  assert.doesNotThrow(() => verifyStepSphericalTrim(f.bytes, { ...p, parts: [{ ...original, positions: original.positions.slice(0, -1) }] }));
  assert.doesNotThrow(() => verifyStepSphericalTrim(f.bytes, { ...p, parts: [{ ...original, index: new Uint32Array(0) }] }));
});

test("malformed NaN CIRCLE edge geometry does not falsely refuse as a wrong-side spherical trim", async () => {
  const f = input("sphere-cap", "native-sphere"), p = await rawRead(f);
  assert.throws(() => verifyStepSphericalTrim(f.bytes, p), refused);
  const text = new TextDecoder("latin1").decode(f.bytes);
  const cases = [
    ["radius", text.replace("#57 = CIRCLE('',#58,4.);", "#57 = CIRCLE('',#58,$);").replace("#150 = CIRCLE('',#151,4.);", "#150 = CIRCLE('',#151,$);")],
    ["center", text.replace("#59 = CARTESIAN_POINT('',(3.,0.,0.));", "#59 = CARTESIAN_POINT('',($,0.,0.));").replace("#152 = CARTESIAN_POINT('',(3.,0.,0.));", "#152 = CARTESIAN_POINT('',($,0.,0.));")],
    ["axis", text.replace("#60 = DIRECTION('',(1.,0.,-0.));", "#60 = DIRECTION('',($,0.,-0.));").replace("#153 = DIRECTION('',(1.,0.,-0.));", "#153 = DIRECTION('',($,0.,-0.));")],
  ];
  for (const [field, mutated] of cases) {
    assert.notEqual(mutated, text, `${field} fixture rewrite must apply`);
    const bytes = encode(mutated);
    const parsed = new Step(bytes).solids[0].faces.find((face) => face.surface[1] === "PLANE");
    assert.ok(parsed.edges.every((e) => e.on && e.on !== "line"), `${field} must remain a parsed CIRCLE edge`);
    assert.ok(
      field === "radius" ? Number.isNaN(parsed.edges[0].on.radius)
        : field === "center" ? parsed.edges[0].on.at.some(Number.isNaN)
          : parsed.edges[0].on.axis.some(Number.isNaN),
      `${field} must parse to NaN to exercise the finite-safe check`,
    );
    assert.doesNotThrow(() => verifyStepSphericalTrim(bytes, p), field);
  }
});

test("hemisphere (d = 0) checks side while far-origin and non-mm noise > 0.000125 skip the guard", async () => {
  const f = input("sphere-cap", "native-sphere"), p = await rawRead(f);
  const text = new TextDecoder("latin1").decode(f.bytes);
  // Hemisphere (d = 0): plane passes through the sphere center (Math.abs(d) < r still holds).
  const hemisphere = encode(text
    .replace("#113 = CARTESIAN_POINT('',(3.,-6.,-6.));", "#113 = CARTESIAN_POINT('',(0.,-6.,-6.));")
    .replace("#59 = CARTESIAN_POINT('',(3.,0.,0.));", "#59 = CARTESIAN_POINT('',(0.,0.,0.));")
    .replace("#152 = CARTESIAN_POINT('',(3.,0.,0.));", "#152 = CARTESIAN_POINT('',(0.,0.,0.));")
    .replace("#57 = CIRCLE('',#58,4.);", "#57 = CIRCLE('',#58,5.);")
    .replace("#150 = CIRCLE('',#151,4.);", "#150 = CIRCLE('',#151,5.);"));
  const hemiBase = { ...p.parts[0], index: new Uint32Array([0, 1, 2]) };
  const validHemi = { ...p, parts: [{ ...hemiBase, positions: new Float32Array([0, 0, 0, -5, 0, 0, 0, 5, 0]) }] };
  const wrongHemi = { ...p, parts: [{ ...hemiBase, positions: new Float32Array([0, 0, 0, 5, 0, 0, 0, 5, 0]) }] };
  assert.doesNotThrow(() => verifyStepSphericalTrim(hemisphere, validHemi));
  assert.throws(() => verifyStepSphericalTrim(hemisphere, wrongHemi), refused);

  // Off-origin sphere where noise = 1000 * 2**-22 > 0.000125.
  const farText = text
    .replace("#35 = CARTESIAN_POINT('',(0.,0.,0.));", "#35 = CARTESIAN_POINT('',(1000.,0.,0.));")
    .replace("#113 = CARTESIAN_POINT('',(3.,-6.,-6.));", "#113 = CARTESIAN_POINT('',(1003.,-6.,-6.));")
    .replace("#59 = CARTESIAN_POINT('',(3.,0.,0.));", "#59 = CARTESIAN_POINT('',(1003.,0.,0.));")
    .replace("#152 = CARTESIAN_POINT('',(3.,0.,0.));", "#152 = CARTESIAN_POINT('',(1003.,0.,0.));");
  assert.notEqual(farText, text);
  const farPositions = p.parts[0].positions.slice();
  for (let i = 0; i < farPositions.length; i += 3) farPositions[i] += 1000;
  assert.doesNotThrow(() => verifyStepSphericalTrim(encode(farText), { ...p, parts: [{ ...p.parts[0], positions: farPositions }] }));

  // Non-mm unit (metres -> r = 5000 mm, noise = 5000 * 2**-22 > 0.000125).
  const metreText = text.replace("SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT($,.METRE.)");
  assert.notEqual(metreText, text);
  const metrePositions = p.parts[0].positions.map((v) => v * 1000);
  assert.doesNotThrow(() => verifyStepSphericalTrim(encode(metreText), { ...p, parts: [{ ...p.parts[0], positions: metrePositions }] }));
});
