import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { occurrenceChangeIndex, prepareChangeIndex } from "../src/components/studio/changeIndex.ts";

const reference = (report, side, occurrence) => {
  let best = -1, count = Infinity;
  report.changes.forEach((change, row) => {
    if (!change.occ[side].includes(occurrence)) return;
    const size = change.occ.base.length + change.occ.head.length;
    if (size < count) { best = row; count = size; }
  });
  return best;
};

for (const sample of ["gantry-review", "doomcube-frame", "jubilee-groovemount", "stealthburner-cw2", "voron-tap-r6-r8", "stealthchanger-sb-backplate"]) {
  test(`identical most-specific change for ${sample}`, () => {
    const dir = new URL(`../public/samples/${sample}/`, import.meta.url);
    const report = JSON.parse(readFileSync(new URL("report.json", dir), "utf8"));
    const scene = JSON.parse(readFileSync(new URL("scene.json", dir), "utf8"));
    const index = prepareChangeIndex(report);
    assert.equal(prepareChangeIndex(report), index);
    for (const side of ["base", "head"]) {
      for (let i = -1; i <= scene[side].length; i++) assert.equal(occurrenceChangeIndex(report, side, i), reference(report, side, i));
    }
  });
}

test("ties retain first report row, repeated occurrences and separate sides", () => {
  const report = { changes: [
    { occ: { base: [0,1,2], head: [0,1,2] } },
    { occ: { base: [0], head: [2] } },
    { occ: { base: [0], head: [1] } },
    { occ: { base: [1,1], head: [] } },
    { occ: { base: [], head: [0] } },
  ] };
  assert.equal(occurrenceChangeIndex(report, "base", 0), 1);
  assert.equal(occurrenceChangeIndex(report, "base", 1), 3);
  assert.equal(occurrenceChangeIndex(report, "head", 0), 4);
  assert.equal(occurrenceChangeIndex(report, "head", 1), 2);
  assert.equal(occurrenceChangeIndex(report, "head", 2), 1);
  assert.equal(occurrenceChangeIndex(report, "head", 99), -1);
  const other = { changes: [...report.changes].reverse() };
  assert.notEqual(prepareChangeIndex(other), prepareChangeIndex(report));
  for (const side of ["base", "head"]) for (let i = 0; i < 5; i++) assert.equal(occurrenceChangeIndex(other, side, i), reference(other, side, i));
});
