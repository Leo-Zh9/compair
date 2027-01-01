import assert from "node:assert/strict";
import test from "node:test";
import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { nearestOn } from "../src/approx/nearest.ts";

test("the nearest point of a surface is the one that the library finds, to the last digit", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const answers = { found: 0, nothing: 0 };
  for (let round = 0; round < 60; round++) {
    // On a coarse grid many triangles are equally near, some have no area, and it matters which one is found first.
    const grid = round % 3 === 0, count = 1 + Math.floor(random() ** 2 * 1500);
    const some = () => (grid ? Math.floor(random() * 5) : random() * 100);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(9 * count).map(some), 3));
    g.setIndex(new BufferAttribute(new Uint32Array(3 * count).map(() => random() * 3 * count), 1));
    const tree = new MeshBVH(g, round % 2 ? { indirect: true } : {}), nearest = nearestOn(tree);
    for (let i = 0; i < 160; i++) {
      const at = new Vector3(some(), some() / 2, some() * 1.2);
      const range = [[0, Infinity], [0, 3], [0.01, 0.5], [5, Infinity], [1, 1.001]][i % 5];
      const theirs = tree.closestPointToPoint(at, {}, ...range), ours = nearest(at, { point: new Vector3() }, ...range);
      assert.deepEqual(ours && { ...ours, point: ours.point.toArray() }, theirs && { ...theirs, point: theirs.point.toArray() });
      answers[ours ? "found" : "nothing"]++;
    }
  }
  assert.ok(Math.min(...Object.values(answers)) > 500, JSON.stringify(answers));
});

test("a surface in national coordinates is found as well as one at the origin", () => {
  const corners = Array.from({ length: 900 }, (_, i) => 5412345678 + ((i * 7919) % 1000) + i / 1000), index = new Uint32Array(300).map((_, i) => i);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float64Array(corners), 3));
  g.setIndex(new BufferAttribute(index, 1));
  const nearest = nearestOn(new MeshBVH(g, { maxLeafTris: 10, indirect: true }));
  for (let i = 0; i < 300; i++) assert.equal(nearest(new Vector3().fromArray(corners, 3 * i), { point: new Vector3() }).distance, 0);
});
