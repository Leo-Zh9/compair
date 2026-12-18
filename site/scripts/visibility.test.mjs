import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { indexParts, maskFor, updateHidden } from "../src/lib/visibility.ts";

const part = (name, g = 0) => ({ name, path: name, g });

test("reordered twins keep separate visibility across revisions", () => {
  const { parts, lookup, ids } = indexParts({
    base: [part("bolt"), part("bolt"), part("plate")],
    head: [part("bolt"), part("bolt"), part("clip")],
    pairs: [
      [1, 0],
      [0, 1],
    ],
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
    const read = (name) =>
      JSON.parse(readFileSync(new URL(`../public/samples/${sample.name}/${name}.json`, import.meta.url)));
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

import { groupsFor, savedDecisions, githubLink, sectionFor } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

function review(sample) {
  const load = (name) => JSON.parse(readFileSync(new URL(`../public/samples/${sample}/${name}.json`, import.meta.url)));
  const report = load("report");
  const scene = load("scene");
  const rows = changeRows(report, scene);
  const groups = groupsFor(rows, scene, report);
  assert.deepEqual(
    groups
      .flat()
      .map((r) => r.i)
      .sort((a, b) => a - b),
    rows.map((r) => r.i),
  );
  return { rows, groups };
}
test("Jubilee groups placements without merging the inconclusive screws", () => {
  const { rows, groups } = review("jubilee-groovemount");
  assert.deepEqual(groups.map((g) => g.length).sort(), [1, 1, 1, 1, 3, 3]);
  assert.deepEqual(savedDecisions('{"0":"accepted","2":"investigate","99":"accepted"}', rows), { 2: "investigate" });
});
test("Tap retains each piece of evidence for each cover", () => {
  const { groups } = review("voron-tap-r6-r8");
  const covers = groups.filter((g) => g[0].part.includes("belt cover"));
  assert.equal(covers.length, 2);
  for (const g of covers)
    assert.deepEqual(
      g.map((r) => r.cat),
      ["added", "added", "quantity_changed"],
    );
});
test("discussion links are restricted to GitHub issues and pull requests", () => {
  const url = "https://github.com/VoronDesign/Voron-Tap/pull/62";
  assert.equal(githubLink(url), url);
  assert.equal(githubLink("javascript:alert(1)"), "");
  assert.equal(githubLink("https://github.com.example.org/owner/repo/issues/4"), "");
});

test("Tap distinguishes design changes, uncertain matches and file details", () => {
  const { groups, rows } = review("voron-tap-r6-r8");
  const counts = {};
  for (const group of groups) {
    const section = sectionFor(group[0]);
    counts[section] = (counts[section] ?? 0) + 1;
    if (group.some((r) => r.cat === "removed")) assert.equal(group[0].cat, "removed");
  }
  assert.equal(rows.length, 181);
  assert.deepEqual(counts, {
    "Shape & properties": 8, Placement: 14, "Parts & quantities": 44,
    "Needs verification": 5, "File details": 15,
  });
});

import { partChanges } from "../src/lib/partChanges.ts";

test("Tap links movement and shape while keeping the two overlapping screws distinct", () => {
  const read = file => readFileSync(new URL("../public/samples/voron-tap-r6-r8/" + file, import.meta.url));
  const scene = JSON.parse(read("scene.json"));
  const report = JSON.parse(read("report.json"));
  const bin = read("geometry.bin");
  scene.meshes = scene.meshes.map(m => ({
    positions: new Float32Array(bin.buffer, bin.byteOffset + m.po, 3 * m.v),
    index: { length: m.i },
  }));
  const { lookup, changes, stacks, model } = partChanges(scene, report);
  assert.deepEqual(changes[lookup.head[8]], [44, 79]);
  assert.equal(lookup.base[9], lookup.head[8]);
  assert.equal(model.head[8].s, "geometry_modified");
  assert.deepEqual(stacks.head.get(7), [2, 7]);
  assert.equal(stacks.head.size, 2);
  assert.equal(stacks.base.size, 0);
  assert.notEqual(lookup.head[2], lookup.head[7]);
  assert.equal(model.head[2].s, "added");
  assert.equal(model.head[7].s, "position_modified");

  scene.head[7].m[3] += 1;
  assert.equal(partChanges(scene, report).stacks.head.size, 0);
});

test("change priority ignores input order and inherited assembly records", () => {
  const scene = {
    head: [{ ...part("body"), s: "position_modified" }, part("bolt")],
    base: [], pairs: [], meshes: [],
  };
  const report = { changes: ["metadata_changed", "position_modified", "geometry_modified", "quantity_changed"]
    .map((category, i) => ({ category, occ: { head: i === 0 || i === 3 ? [0, 1] : [0], base: [] } })) };
  const { changes, model } = partChanges(scene, report);
  assert.deepEqual(changes, [[2, 1], []]);
  assert.equal(model.head[0].s, "geometry_modified");
  assert.equal(model.head[1].s, undefined);
  assert.equal(scene.head[0].s, "position_modified");
});

test("crossing parts with the same center, dimensions and radii remain separate", () => {
  const occurrence = flip => ({
    ...part("bar"), m: [1,0,0,0, 0,flip,0,0, 0,0,flip,0],
  });
  const scene = {
    head: [occurrence(1), occurrence(-1)], base: [], pairs: [],
    meshes: [{ positions: new Float32Array([-3,-3,0, -3,-2,0, 3,3,0, 3,2,0]), index: [0,1,2,0,2,3] }],
  };
  const report = { changes: ["position_modified", "added"].map((category, i) => ({
    category, occ: { head: [i], base: [] },
  })) };
  assert.equal(partChanges(scene, report).stacks.head.size, 0);
});
