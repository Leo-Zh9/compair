import assert from "node:assert/strict";
import { test } from "node:test";
import { splitArrangement } from "../src/components/studio/splitLayout.ts";

test("a single reference and revision keep their existing layout", () => {
  for (const [width, height] of [[320, 488], [667, 327], [2560, 1032]]) {
    assert.equal(splitArrangement(width, height, 2), "all");
  }
});

test("multi-revision view uses the actual stage rather than window or orientation", () => {
  assert.equal(splitArrangement(1440, 852, 5), "all");
  assert.equal(splitArrangement(1100, 852, 5), "all");
  assert.equal(splitArrangement(1099, 852, 5), "paired-columns");
  assert.equal(splitArrangement(667, 327, 5), "paired-columns");
  assert.equal(splitArrangement(844, 342, 5), "paired-columns");
  assert.equal(splitArrangement(834, 1146, 5), "paired-columns");
  assert.equal(splitArrangement(320, 488, 5), "paired-rows");
  assert.equal(splitArrangement(430, 272, 5), "paired-columns");
  assert.equal(splitArrangement(660, 327, 3), "all");
  assert.equal(splitArrangement(660, 259, 3), "paired-columns");
});
