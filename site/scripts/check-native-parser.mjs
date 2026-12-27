// Deliberate standalone integration gate for a separately compiled kernel.
// --stock proves the harness does not treat the unmodified importer as measured.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { model } from "../src/formats/model.ts";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";

const [modulePath, mode, ...extra] = process.argv.slice(2);
assert.ok(modulePath && (!mode || mode === "--stock") && !extra.length,
  "Use: node scripts/check-native-parser.mjs <absolute-or-relative-occt-module.js> [--stock]");
const stock = mode === "--stock";
const kernel = await createRequire(import.meta.url)(resolve(modulePath))();
const off = async () => kernel;
const on = async () => kernel;
on.sourceBounds = true;
const fixture = (ext, origin, kind) => ({
  name: `${origin}-${kind}.${ext}`,
  bytes: new Uint8Array(readFileSync(new URL(
    `../../fixtures/cad-coordinate-precision/${origin}-${kind}.${ext}`, import.meta.url))),
});
const epsilon = 1e-5; // mm; far origin and unit-converted controls, not a verdict threshold
let controls = 0;
for (const ext of ["step", "iges", "brep"]) {
  for (const origin of [-1e6, 0, 1e6]) {
    for (const kind of ["base", "head", ...(origin === 1e6 ? ["moved"] : [])]) {
      const input = fixture(ext, origin, kind);
      // Both STEP and IGES have file units; BREP has user-selected units.
      for (const unit of ["mm", "in"]) {
        const label = `${input.name} (${unit})`;
        const a = await model(input, unit, off);
        const b = await model(input, unit, on);
        assert.equal(a.parts.length, 1, label);
        assert.equal(b.parts.length, 1, label);
        assert.ok(!("nativeBounds" in a.parts[0]), label);
        const { nativeBounds, ...part } = b.parts[0];
        assert.deepEqual(part, a.parts[0], `${label}: opt-in changed displayed geometry`);
        assert.equal(b.warning, a.warning, label);
        if (stock) {
          assert.deepEqual(nativeBounds, { status: "unavailable", reason: "absent" }, label);
        } else {
          assert.equal(nativeBounds?.status, "measured",
            `${label}: expected measured, got ${JSON.stringify(nativeBounds)}`);
          assert.equal(nativeBounds.scope, "imported-solid", label);
          assert.equal(nativeBounds.frame, "placed-mm", label);
          const scale = ext === "brep" && unit === "in" ? 25.4 : 1;
          const shift = kind === "moved" ? .25 : 0;
          const edit = kind === "head" ? .02 : 0;
          const expected = [origin + shift, 0, 0, origin + shift + 10 + edit, 10, 10].map(x => x * scale);
          const error = Math.max(...expected.map((x, i) => Math.abs(x - nativeBounds.bounds[i])));
          assert.ok(error <= epsilon, `${label}: max extent error ${error} mm`);
        }
        controls++;
      }
    }
  }
  const base = fixture(ext, 1e6, "base"), head = fixture(ext, 1e6, "head");
  const settings = { base: "mm", head: "mm", tolerance: .001 };
  const a = await compare(base, head, off, settings);
  const b = await compare(base, head, on, settings);
  assert.deepEqual(a.report, b.report, `${ext}: opt-in changed verdict`);
  outlined(a.scene);
  outlined(b.scene);
  assert.deepEqual(a.scene, b.scene, `${ext}: opt-in changed scene`);
}
console.log(`${stock ? "Stock negative control" : "Patched kernel"}: ${controls} parser controls and 3 comparison parity controls passed`);
