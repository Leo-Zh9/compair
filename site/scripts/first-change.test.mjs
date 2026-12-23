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

test("a long list opens on its most reshaped part, or shows everything", () => {
  const many = (n, ...change) => Array(n).fill(change);
  const reshaped = (mm) => ["geometry_modified", 1, { max_sample_mm: mm }];
  assert.equal(first(...many(12, ...reshaped(0.2)), reshaped(5)), 12);
  assert.equal(first(...many(20, "position_modified", 1, { world_translation_mm: 90 }), ["unresolved_identity"], reshaped(0.2), reshaped(5)), 22);
  for (const kind of ["position_modified", "added", "unresolved_identity", "property_changed"])
    assert.equal(first(...many(13, kind)), undefined, kind);
});

test("nothing is selected without a shape or a change", () => {
  assert.equal(first(), undefined);
  assert.equal(first(["geometry_modified", 0]), undefined);
});
