import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BoxGeometry, BufferAttribute, BufferGeometry, EdgesGeometry, TorusKnotGeometry } from "three";
import { sharpEdges } from "../src/lib/edges.ts";
import { unpack } from "../src/lib/packed.ts";

const lines = (geometry, degrees) => sharpEdges(geometry.attributes.position.array, geometry.index?.array ?? null, degrees);
// The triangles of a mesh without those that came before, from any corner
const once = (geometry) => {
  const at = geometry.attributes.position.array, index = geometry.index?.array ?? Uint32Array.from({ length: at.length / 3 }, (_, i) => i), seen = new Set(), kept = [];
  for (let i = 0; i < index.length; i += 3) {
    const corners = [0, 1, 2].map((k) => Array.from(at.slice(3 * index[i + k], 3 * index[i + k] + 3), (v) => Math.round(v * 1e4)).join());
    const first = corners.indexOf([...corners].sort()[0]), name = [0, 1, 2].map((k) => corners[(first + k) % 3]).join(" ");
    if (new Set(corners).size === 3 && seen.has(name)) continue;
    seen.add(name);
    kept.push(index[i], index[i + 1], index[i + 2]);
  }
  return new BufferGeometry().setAttribute("position", geometry.attributes.position).setIndex(kept);
};
const same = (geometry, degrees, name) =>
  assert.deepEqual(lines(geometry, degrees), new EdgesGeometry(once(geometry), degrees).attributes.position.array, name);

test("the edges are those of three.js, in the same order", () => {
  // The Jubilee holds 1,769 triangles twice.
  for (const sample of ["voron-tap-r6-r8", "jubilee-groovemount"]) {
    const { meshes } = JSON.parse(readFileSync(`public/samples/${sample}/scene.json`, "utf8"));
    const bin = readFileSync(`public/samples/${sample}/geometry.bin`);
    unpack(meshes, new Uint8Array(bin).buffer).forEach(({ positions, index }, i) => {
      const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex(new BufferAttribute(index, 1));
      same(geometry, 34, `${sample} ${i}`);
    });
  }
  const knot = new TorusKnotGeometry(10, 3, 60, 8);
  same(knot, 34, "knot");
  same(knot.toNonIndexed(), 5, "without an index");
});

test("open and collapsed triangles are handled as in three.js", () => {
  const p = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1e-6, -0, 0, 400000, 0, 0, NaN, 0, 0];
  const index = [0, 1, 2, 0, 1, 2, 4, 2, 1, 1, 0, 3, 0, 4, 1, 0, 5, 2, 3, 3, 1, 0, 1, 3];
  same(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(p), 3)).setIndex(index), 34, "odd triangles");
  assert.equal(sharpEdges([], null, 34).length, 0);
});

test("a box that is there twice has the twelve lines of one box", () => {
  const box = new BoxGeometry(3, 2, 1), index = Array.from(box.index.array);
  const turned = index.map((_, i) => index[3 * Math.floor(i / 3) + (i + 1) % 3]);
  assert.equal(lines(box, 34).length, 12 * 6);
  assert.deepEqual(lines(box.clone().setIndex([...index, ...turned]), 34), lines(box, 34));
});
