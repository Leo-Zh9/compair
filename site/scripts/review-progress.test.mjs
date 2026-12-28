import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewProgress } from "../src/components/studio/reviewProgress.ts";

const rows = [
  { i: 9, uncertain: false },
  { i: 2, uncertain: false },
  { i: 5, uncertain: true },
  { i: 3, uncertain: false },
];

test("count decisions and unresolved changes separately, including uncertainty", () => {
  const decisions = Object.freeze({ 9: "accepted", 2: "investigate", 5: "accepted", 99: "accepted" });
  const result = reviewProgress(rows, [9, 2, 5, 3], decisions, 9);
  assert.deepEqual(result, {
    total: 4, decided: 2, approved: 1, flagged: 1, uncertain: 1,
    unresolved: 3, inView: 3, previous: 3, next: 2,
  });
  assert.equal(reviewProgress(rows, [9, 2, 5, 3], { 5: "investigate" }, 5).flagged, 1);
});

test("filter preserves overall scope while navigation uses visible group order", () => {
  const result = reviewProgress(rows, [3, 9, 2], { 9: "accepted" }, 2);
  assert.equal(result.total, 4);
  assert.equal(result.unresolved, 3);
  assert.equal(result.inView, 2);
  assert.equal(result.next, 3);
  assert.equal(result.previous, 3);
});

test("unresolved navigation does not toggle the currently selected row", () => {
  const result = reviewProgress(rows, [5], {}, 5);
  assert.equal(result.previous, null);
  assert.equal(result.next, null);
  assert.equal(result.inView, 1);
});

test("empty and fully approved views have no target", () => {
  const empty = reviewProgress([], [], {}, null);
  assert.equal(empty.next, null);
  assert.equal(empty.previous, null);
  const approved = reviewProgress(rows, [9, 2], { 9: "accepted", 2: "accepted" }, null);
  assert.equal(approved.inView, 0);
  assert.equal(approved.next, null);
});

test("a selection outside the filter starts at the first or last unresolved item", () => {
  const result = reviewProgress(rows, [3, 2, 9], {}, 5);
  assert.equal(result.next, 3);
  assert.equal(result.previous, 9);
});
