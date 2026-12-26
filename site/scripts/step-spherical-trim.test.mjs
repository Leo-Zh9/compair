import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { model } from "../src/formats/model.ts";
import { compare } from "../src/formats/compare.ts";
import { describe } from "../src/approx/diff.ts";
import { verifyStepSphericalTrim } from "../src/formats/stepSphericalTrim.ts";

const require = createRequire(import.meta.url);
let kernel;
const reader = async () => kernel ??= await require("occt-import-js")();
const input = (name, folder = "step-spherical-trim") => ({
  name: name + ".step",
  bytes: new Uint8Array(readFileSync(new URL("../../fixtures/" + folder + "/" + name + ".step", import.meta.url))),
});
const read = (file) => model(file, "mm", reader);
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
});
