import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { occurrenceChangeIndex, prepareChangeIndex } from "../src/components/studio/changeIndex.ts";

const unpainted = ["metadata_changed", "hierarchy_changed", "quantity_changed"];
const onePart = ({ category, occ }, scene) => category === "metadata_changed"
  && ["base", "head"].every((side) => occ[side].every((i) => scene[side][i]?.g === scene[side][occ[side][0]]?.g));
const reference = ({ report, scene }, side, occurrence) => {
  let best = -1, count = Infinity;
  report.changes.forEach((change, row) => {
    if (!change.occ[side].includes(occurrence)) return;
    const status = scene[side][occurrence]?.s;
    if (unpainted.includes(change.category) && status !== change.category && (status || !onePart(change, scene))) return;
    const size = change.occ.base.length + change.occ.head.length;
    if (size < count) { best = row; count = size; }
  });
  return best;
};

for (const sample of ["gantry-review", "doomcube-frame", "jubilee-groovemount", "stealthburner-cw2", "voron-tap-r6-r8", "stealthchanger-sb-backplate", "glia-tourniquet", "rover-encoder-mount", "oresat-3u-frame", "wikihouse-floor"]) {
  test(`identical most-specific change for ${sample}`, () => {
    const dir = new URL(`../public/samples/${sample}/`, import.meta.url);
    const report = JSON.parse(readFileSync(new URL("report.json", dir), "utf8"));
    const scene = JSON.parse(readFileSync(new URL("scene.json", dir), "utf8"));
    const reviewed = { report, scene };
    const index = prepareChangeIndex(reviewed);
    assert.equal(prepareChangeIndex(reviewed), index);
    for (const side of ["base", "head"]) {
      for (let i = -1; i <= scene[side].length; i++) assert.equal(occurrenceChangeIndex(reviewed, side, i), reference(reviewed, side, i));
      // Clicking a part that the scene shows as unchanged never selects an assembly record that names it.
      scene[side].forEach((occ, i) => {
        const change = report.changes[occurrenceChangeIndex(reviewed, side, i)];
        if (!occ.s && change) assert.ok(onePart(change, scene), change.name);
      });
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
  const scene = { base: [], head: [] }, reviewed = { report, scene };
  assert.equal(occurrenceChangeIndex(reviewed, "base", 0), 1);
  assert.equal(occurrenceChangeIndex(reviewed, "base", 1), 3);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 0), 4);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 1), 2);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 2), 1);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 99), -1);
  const other = { report: { changes: [...report.changes].reverse() }, scene };
  assert.notEqual(prepareChangeIndex(other), prepareChangeIndex(reviewed));
  for (const side of ["base", "head"]) for (let i = 0; i < 5; i++) assert.equal(occurrenceChangeIndex(other, side, i), reference(other, side, i));
});

test("a renamed or recolored part keeps its change, also in several places", () => {
  for (const [sample, name, places] of [["stealthburner-cw2", "motor_plate", 1], ["jubilee-groovemount", "m3_8mm_threaded_ball", 3]]) {
    const [report, scene] = ["report", "scene"].map((file) =>
      JSON.parse(readFileSync(new URL(`../public/samples/${sample}/${file}.json`, import.meta.url), "utf8")));
    const row = report.changes.findIndex((c) => c.category === "metadata_changed" && c.name === name);
    assert.equal(report.changes[row]?.occ.head.length, places, name);
    for (const i of report.changes[row].occ.head) assert.equal(occurrenceChangeIndex({ report, scene }, "head", i), row, name);
  }
});

test("a record of a whole assembly claims only the parts that the scene marks with it", () => {
  const record = (category) => ({ category, occ: { base: [0, 1], head: [0, 1] } });
  const report = { changes: [record("metadata_changed"), record("quantity_changed")] };
  const scene = { base: [{ g: 0, s: "metadata_changed" }, { g: 1 }], head: [{ g: 0, s: "quantity_changed" }, { g: 1 }] };
  assert.equal(occurrenceChangeIndex({ report, scene }, "base", 0), 0);
  assert.equal(occurrenceChangeIndex({ report, scene }, "head", 0), 1);
  assert.equal(occurrenceChangeIndex({ report, scene }, "base", 1), -1);
  assert.equal(occurrenceChangeIndex({ report, scene }, "head", 1), -1);
});
