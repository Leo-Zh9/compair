import { test } from "node:test";
import assert from "node:assert/strict";
import { firstChange } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

const first = (...changes) => {
  const scene = { base: [], head: [] };
  const report = { mode: "approximate", counts: {}, changes: changes.map(([category, shapes = 1, evidence], i) =>
    ({ category, name: "Part " + i, evidence, occ: { base: [], head: Array(shapes).fill(0) } })) };
  return firstChange(changeRows(report, scene), scene, report);
};

test("own files open on the first change of the list", () => {
  assert.equal(first(["position_modified"], ["geometry_modified"]), 1);
  assert.equal(first(["geometry_modified"], ["unresolved_identity"]), 1, "the list starts with what needs verification");
  assert.equal(first(["geometry_modified", 0], ["position_modified"]), 1, "a change without a shape cannot be framed");
});

test("of the first kind of change the largest one is opened", () => {
  const reshaped = (mm, shapes) => ["geometry_modified", shapes, { max_sample_mm: mm }];
  const moved = (mm) => ["position_modified", 1, { world_translation_mm: mm }];
  assert.equal(first(reshaped(0.18), reshaped(1.8), reshaped(0.2)), 1);
  assert.equal(first(reshaped(0.18), reshaped(1.8), reshaped(1.801)), 1, "almost equal: the first in the list");
  assert.equal(first(reshaped(0.18), reshaped(1.8, 0)), 0, "a change without a shape cannot be framed");
  assert.equal(first(moved(3), moved(147)), 1);
  assert.equal(first(moved(147), reshaped(0.18)), 1, "another kind of change comes later");
});

test("nothing is selected without a shape, a change or a view of all groups", () => {
  assert.equal(first(), undefined);
  assert.equal(first(["geometry_modified", 0]), undefined);
  assert.equal(first(...Array(12).fill(["geometry_modified"])), 0);
  assert.equal(first(...Array(13).fill(["geometry_modified"])), undefined);
});
