import test from "node:test";
import assert from "node:assert/strict";
import { currentGuidedRequest, guidedDistance, guidedEvidence, guidedWipeSides, narrowness } from "../src/components/studio/guidedReview.ts";

const mesh = { positions: new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 1]), index: new Uint32Array([0, 1, 2]) };
const scene = { meshes: [mesh], base: [{ g: 0 }], head: [{ g: 0 }] };
const row = { category: "geometry_modified", occ: { base: [0], head: [0] } };
const report = { changes: [row] };
const keys = { key: (id, side, i) => [id, side, i].join("/") };
const evidence = (s = scene, r = report, i = 0, hidden = new Set()) => guidedEvidence(s, r, i, hidden, keys, "pair");

test("guidance requires all referenced occurrences to be drawn and unhidden", () => {
  assert.equal(evidence(), "ready");
  assert.equal(evidence(scene, report, 0, new Set(["pair/head/0"])), "hidden");
  assert.equal(evidence({ ...scene, head: [{ g: -1 }] }), "unavailable");
  assert.equal(evidence({ ...scene, head: [{ g: 0, undrawn: 1 }] }), "unavailable");
  assert.equal(evidence({ ...scene, head: [] }), "unavailable");
  assert.equal(evidence({ ...scene, meshes: [{ ...mesh, positions: new Float32Array(0) }] }), "unavailable");
  assert.equal(evidence(scene, report, 1), "unavailable");
  assert.equal(evidence(scene, { changes: [{ ...row, occ: { base: [0], head: [] } }] }), "unavailable");
});

test("metadata and inconclusive changes are report-only, added/removed can use one side", () => {
  for (const category of ["geometry_inconclusive", "unresolved_identity", "metadata_changed", "quantity_changed", "hierarchy_changed", "property_changed"]) {
    assert.equal(evidence(scene, { changes: [{ ...row, category }] }), "unavailable");
  }
  assert.equal(evidence(scene, { changes: [{ category: "added", occ: { base: [], head: [0] } }] }), "ready");
  assert.equal(evidence(scene, { changes: [{ category: "removed", occ: { base: [], head: [] } }] }), "unavailable");
});

test("a wipe endpoint cannot frame a change exclusive to the other revision", () => {
  const added = { changes: [{ category: "added", occ: { base: [], head: [0] } }] };
  const removed = { changes: [{ category: "removed", occ: { base: [0], head: [] } }] };
  const check = (r, mode, target, shown) => guidedEvidence(scene, r, 0, new Set(), keys, "pair",
    guidedWipeSides(mode, target, shown));
  assert.equal(check(added, true, 0, 0), "other_revision");
  assert.equal(check(removed, true, 100, 100), "other_revision");
  assert.equal(check(added, true, 0, 50), "other_revision");
  assert.equal(check(added, true, 100, 50), "ready");
  assert.equal(check(added, true, 100, 0), "other_revision");
  assert.equal(check(added, true, 50, 0), "other_revision");
  assert.equal(check(added, false, 0, 0), "ready");
  assert.equal(check(report, true, 0, 0), "ready");
});

test("requests bind to the exact installed revision and change, even if ids are reused", () => {
  const variant = { id: "pair", scene, report };
  const selection = { kind: "change", variantId: "pair", changeIndex: 0 };
  const request = { variant, changeIndex: 0 };
  assert.equal(currentGuidedRequest(request, [variant], "pair", selection), true);
  assert.equal(currentGuidedRequest(request, [{ ...variant, report: { ...report } }], "pair", selection), false);
  assert.equal(currentGuidedRequest(request, [variant], "other", selection), false);
  assert.equal(currentGuidedRequest(request, [variant], "pair", { ...selection, changeIndex: 1 }), false);
  assert.equal(currentGuidedRequest(request, [variant], "pair", { kind: "part", variantId: "pair" }), false);
  assert.equal(currentGuidedRequest(request, [variant], "pair", null), false);
});

test("fit accounts for narrow aspect and rejects camera limits that would crop", () => {
  const fov = 35 * Math.PI / 180;
  const distance = guidedDistance(10, fov, 1, 1, 1000, 0.05);
  const portrait = guidedDistance(10, fov, 0.4, 1, 1000, 0.05);
  assert.ok(portrait > distance);
  assert.equal(guidedDistance(10, fov, 0.4, 1, 40, 0.05), null);
  assert.equal(guidedDistance(1, fov, 1, 20, 1000, 0.05), 20);
  assert.equal(guidedDistance(1, fov, 1, 1, 1000, 30), 31);
  for (const invalid of [0, Infinity, NaN]) assert.equal(guidedDistance(10, fov, invalid, 1, 1000, 0.05), null);
});

test("a tall view stands further back, so that a selected part is as wide as the screen at most", () => {
  const fov = 35 * Math.PI / 180;
  assert.equal(narrowness(1), 1);
  assert.equal(narrowness(16 / 9), 1);
  const aspect = 390 / 700, across = 2 * Math.atan(Math.tan(fov / 2) * aspect);
  // The distance used for a wide view, 3.6 radii, then covers the whole sphere across a phone too.
  assert.ok(3.6 * narrowness(aspect) * Math.sin(across / 2) > 1);
  assert.ok(3.6 * Math.sin(across / 2) < 1, "which it did not before");
});
