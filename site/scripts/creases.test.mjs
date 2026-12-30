import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, EdgesGeometry, SphereGeometry, TorusKnotGeometry } from "three";
import { creases } from "../src/lib/creases.ts";
import { unpack } from "../src/lib/packed.ts";

const lines = geometry => creases(geometry, 34).getAttribute("position").array;
// The triangles of a mesh without those that came before, from any corner
const once = geometry => {
  const at = geometry.getAttribute("position").array, index = geometry.index?.array ?? Uint32Array.from({ length: at.length / 3 }, (_, i) => i), seen = new Set(), kept = [];
  for (let i = 0; i < index.length; i += 3) {
    const corners = [0, 1, 2].map(k => Array.from(at.slice(3 * index[i + k], 3 * index[i + k] + 3), v => Math.round(v * 1e4)).join());
    const first = corners.indexOf([...corners].sort()[0]), name = [0, 1, 2].map(k => corners[(first + k) % 3]).join(" ");
    if (new Set(corners).size === 3 && seen.has(name)) continue;
    seen.add(name);
    kept.push(index[i], index[i + 1], index[i + 2]);
  }
  return new BufferGeometry().setAttribute("position", geometry.getAttribute("position")).setIndex(kept);
};
const same = (geometry, name) => assert.deepEqual(lines(geometry), new EdgesGeometry(once(geometry), 34).getAttribute("position").array, name);

test("the lines are those of three.js, in the same order", () => {
  const shapes = { box: new BoxGeometry(3, 2, 1), cylinder: new CylinderGeometry(2, 3, 4, 7), ball: new SphereGeometry(5, 9, 6), knot: new TorusKnotGeometry(4, 1, 40, 5) };
  for (const [name, shape] of Object.entries(shapes)) {
    same(shape, name);
    same(shape.toNonIndexed(), name + ", without an index");
  }
  for (const sample of ["stealthburner-cw2", "voron-tap-r6-r8", "jubilee-groovemount"]) {
    const dir = new URL(`../public/samples/${sample}/`, import.meta.url), bin = readFileSync(new URL("geometry.bin", dir));
    const { meshes } = JSON.parse(readFileSync(new URL("scene.json", dir), "utf8"));
    unpack(meshes, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)).forEach((mesh, i) => {
      const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(mesh.positions, 3));
      same(geometry.setIndex(new BufferAttribute(mesh.index, 1)), `${sample} ${i}`);
    });
  }
  // An open sheet, a triangle without area, one that is there twice, and three triangles on one edge
  const odd = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, -1, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 2, 2, 2, 2, 2.00001, 3, 3, 3, -0.00001, 0, 0, 1, 0, 0, 0, -1, 0]), 3));
  same(odd, "odd");
  // A box that is there twice has the twelve lines of one box
  const box = new BoxGeometry(3, 2, 1), index = Array.from(box.index.array);
  assert.equal(lines(box).length, 12 * 6);
  assert.deepEqual(lines(box.clone().setIndex([...index, ...index.map((_, i) => index[3 * Math.floor(i / 3) + (i + 1) % 3])])), lines(box));
  assert.equal(creases(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(0), 3)), 34).getAttribute("position").count, 0);
});
