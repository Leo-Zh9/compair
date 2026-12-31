import assert from "node:assert/strict";
import { test } from "node:test";
import { occurrenceChangeIndex } from "../src/components/studio/changeIndex.ts";
import { occurrenceChanges, paintedChanges } from "../src/lib/partChanges.ts";

const change = (category, ...head) => ({ category, occ: { base: [], head } });
const review = (states, changes) => ({ scene: { base: [], head: states.map((s) => ({ s, g: 0 })) }, report: { changes } });
const kinds = ({ scene, report }) => occurrenceChanges(scene, report).head;

test("a part that was reshaped and moved shows both, and every other part one color or none", () => {
  const list = kinds(review(["geometry_modified", "geometry_modified", "position_modified", "geometry_inconclusive", undefined], [
    change("position_modified", 0, 2, 3), change("geometry_modified", 0, 1), change("property_changed", 1), change("geometry_inconclusive", 3)]));
  assert.deepEqual(list, [["geometry_modified", "position_modified"], ["geometry_modified", "property_changed"],
    ["position_modified"], ["geometry_inconclusive", "position_modified"], []]);
  assert.deepEqual(list.map((changes) => paintedChanges(changes)), [["geometry_modified", "position_modified"], ["geometry_modified"],
    ["position_modified"], ["geometry_inconclusive"], []]);
});

test("a part keeps the color of the change that is not hidden", () => {
  const both = ["geometry_modified", "position_modified"], without = (...hidden) => paintedChanges(both, new Set(hidden));
  assert.deepEqual([without("position_modified"), without("geometry_modified"), without(...both), without("added")],
    [["geometry_modified"], ["position_modified"], [], both]);
});

test("a rename, a quantity or another assembly has a label and no color", () => {
  const list = kinds(review(["hierarchy_changed", undefined], [change("hierarchy_changed", 0), change("quantity_changed", 0, 1)]));
  assert.deepEqual(list, [["hierarchy_changed"], []]);
  assert.deepEqual(list.map((changes) => paintedChanges(changes)), [[], []]);
});

test("a part that is new or gone has no other change", () => {
  assert.deepEqual(kinds(review(["added", "removed"], [change("added", 0), change("removed", 1), change("position_modified", 0, 1)])),
    [["added"], ["removed"]]);
});

test("each color of a part leads to its own change", () => {
  const reviewed = review(["geometry_modified"], [change("position_modified", 0), change("geometry_modified", 0)]);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 0, "position_modified"), 0);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 0, "geometry_modified"), 1);
  assert.equal(occurrenceChangeIndex(reviewed, "head", 0, "property_changed"), 0); // none of that kind
});
