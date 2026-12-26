import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { onlyRemarks, withoutChanges, besideRows } from "../src/lib/remarks.ts";
import { pack } from "../src/lib/packed.ts";
import { openResult } from "../src/lib/checkResult.ts";

let cad;
const reader = () => (cad ??= occt());
const file = (name, ext) => ({
  name: name + "." + ext,
  bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/cad-threshold-uncertainty/${name}.${ext}`, import.meta.url))),
});
const settings = { base: "mm", head: "mm", tolerance: .15 };

for (const ext of ["step", "iges", "brep"]) {
  test(`${ext}: 0.16 mm native curved cut is not declared below threshold on mesh evidence`, async () => {
    for (const [from, to] of [["base","head"], ["head","base"]]) {
      const a = file(from, ext), b = file(to, ext);
      const { report, scene } = await compare(a, b, reader, settings);
      const r = report.remarks.find(({kind}) => kind === "cad_threshold_unverified");
      assert.ok(r, JSON.stringify(report));
      assert.match(r.text, /Largest measured mesh gap is 0\.13 mm/);
      assert.match(r.text, /source CAD exceeds the threshold of 0\.15 mm is unverified/);
      assert.equal(r.differs, true);
      assert.equal(report.coverage.state, "inconclusive");
      assert.ok(!report.remarks.some(({kind}) => kind === "below_threshold"));
      assert.match(onlyRemarks(report), /unverified threshold/);
      assert.match(withoutChanges(report), /Some results are inconclusive/);
      assert.match(besideRows(report).heading, /unverified threshold/);
      const restored = openResult(pack({
        made: { by: "site", app: "12a94134", at: "2026-12-26T10:15Z" },
        title: "Native threshold control", files: { old: a.name, new: b.name }, formats: [ext, ext],
        settings, notes: report.notes ?? [], report, scene,
      }));
      assert.deepEqual(restored.report.remarks, report.remarks);
      assert.deepEqual(restored.report.coverage, report.coverage);
    }
    const a = file("base", ext);
    const { report } = await compare(a, a, reader, settings);
    assert.ok(!report.remarks?.some(({kind}) => kind === "cad_threshold_unverified"));
    assert.equal(report.changes.length, 0);
  });
}
