import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { indexParts, maskFor, updateHidden } from "../src/lib/visibility.ts";

const part = (name, g = 0) => ({ name, path: name, g });

test("reordered twins keep separate visibility across revisions", () => {
  const { parts, lookup, ids } = indexParts({
    base: [part("bolt"), part("bolt"), part("plate")],
    head: [part("bolt"), part("bolt"), part("clip")],
    pairs: [[1, 0], [0, 1]],
  });
  assert.equal(parts.length, 4);
  assert.equal(lookup.base[1], lookup.head[0]);
  assert.deepEqual(ids({ base: [1], head: [0] }), [0]);
  assert.deepEqual(maskFor(parts, [0]), { base: new Set([1]), head: new Set([0]) });
  assert.deepEqual(maskFor(parts, [2, 3]), { base: new Set([2]), head: new Set([2]) });
});

test("bulk actions are reversible and ignore rows without meshes", () => {
  const { parts, ids } = indexParts({ base: [], head: [part("a"), part("b"), part("c", -1)], pairs: [] });
  const before = new Set([1]);
  assert.equal(updateHidden(parts, before, "isolate", ids({ base: [], head: [2] })), before);
  const all = updateHidden(parts, before, "hide", [0, 1]);
  assert.deepEqual(all, new Set([0, 1]));
  assert.deepEqual(updateHidden(parts, all, "isolate", [1]), new Set([0]));
  assert.deepEqual(updateHidden(parts, all, "show", [0, 1]), new Set());
  assert.deepEqual(before, new Set([1]));
});

for (const sample of JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url)))) {
  test(sample.name + " has a one-to-one placement index", () => {
    const read = name => JSON.parse(readFileSync(new URL(`../public/samples/${sample.name}/${name}.json`, import.meta.url)));
    const scene = read("scene");
    const { parts, ids, lookup } = indexParts(scene);
    assert.equal(parts.length, scene.base.length + scene.head.length - scene.pairs.length);
    for (const [b, h] of scene.pairs) assert.equal(lookup.base[b], lookup.head[h]);
    for (const change of read("report").changes) {
      const mask = maskFor(parts, ids(change.occ));
      for (const side of ["base", "head"]) {
        for (const i of change.occ[side]) assert.ok(mask[side].has(i));
      }
    }
  });
}
