import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BufferAttribute, BufferGeometry, EdgesGeometry, TorusKnotGeometry } from "three";
import { sharpEdges } from "../src/lib/edges.ts";
import { unpack } from "../src/lib/packed.ts";

const same = (geometry, degrees, name) =>
  assert.deepEqual(sharpEdges(geometry.attributes.position.array, geometry.index?.array ?? null, degrees), new EdgesGeometry(geometry, degrees).attributes.position.array, name);

test("the edges are those of three.js, in the same order", () => {
  const { meshes } = JSON.parse(readFileSync("public/samples/voron-tap-r6-r8/scene.json", "utf8"));
  const bin = readFileSync("public/samples/voron-tap-r6-r8/geometry.bin");
  unpack(meshes, new Uint8Array(bin).buffer).forEach(({ positions, index }, i) => {
    const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex(new BufferAttribute(index, 1));
    same(geometry, 34, `mesh ${i}`);
  });
  const knot = new TorusKnotGeometry(10, 3, 60, 8);
  same(knot, 34, "knot");
  same(knot.toNonIndexed(), 5, "without an index");
});

test("open, doubled and collapsed triangles are handled as in three.js", () => {
  const p = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1e-6, -0, 0, 400000, 0, 0, NaN, 0, 0];
  const index = [0, 1, 2, 0, 1, 2, 4, 2, 1, 1, 0, 3, 0, 4, 1, 0, 5, 2, 3, 3, 1, 0, 1, 3];
  same(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(p), 3)).setIndex(index), 34, "odd triangles");
  assert.equal(sharpEdges([], null, 34).length, 0);
});
