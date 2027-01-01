import assert from "node:assert/strict";
import { test } from "node:test";
import { partSize } from "../src/lib/partSize.ts";

const still = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const about = (angle, shift = [0, 0, 0]) => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [1, 0, 0, shift[0], 0, c, -s, shift[1], 0, s, c, shift[2]];
};
const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1, (i >> 1) & 1, (i >> 2) & 1]);
const box = (x, y, z) => ({
  positions: Float32Array.from(corners.flatMap(([a, b, c]) => [a * x, b * y, c * z])),
  index: Uint32Array.from([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]),
});
const near = (got, want) => got.forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 1e-3, `${got} is not ${want}`));

test("a straight part is measured along the axes of the file", () => {
  const size = partSize(box(2, 12, 7), still);
  assert.equal(size.letters, "XYZ");
  near(size.mm, [2, 12, 7]);
});

test("a tilted part is measured along its own edges, the longest first", () => {
  const size = partSize(box(12, 1.6, 10), about(0.6, [5, -3, 40]));
  assert.equal(size.letters, "LWH");
  near(size.mm, [12, 10, 1.6]);
  // The box ends at the corner of the part that lies across from its first one.
  const end = size.corner.map((v, i) => v + size.sides.reduce((sum, side) => sum + side[i], 0));
  const centre = size.corner.map((v, i) => (v + end[i]) / 2), c = Math.cos(0.6), s = Math.sin(0.6);
  near(centre, [5 + 6, -3 + c * 0.8 - s * 5, 40 + s * 0.8 + c * 5]);
});

test("a quarter turn keeps the file's axes, and a ball too", () => {
  const turned = partSize(box(2, 12, 7), about(Math.PI / 2));
  assert.equal(turned.letters, "XYZ");
  near(turned.mm, [2, 7, 12]);
  const ball = { positions: [], index: [] };
  for (let i = 0; i <= 60; i++) for (let j = 0; j < 60; j++) {
    const a = Math.PI * i / 60, b = Math.PI * j / 30;
    ball.positions.push(Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a));
    if (i < 60) ball.index.push(60 * i + j, 60 * i + 60 + j, 60 * i + (j + 1) % 60);
  }
  assert.equal(partSize({ positions: Float32Array.from(ball.positions), index: Uint32Array.from(ball.index) }, about(0.3)).letters, "XYZ");
});

test("a part without a shape has no size", () => {
  assert.equal(partSize(undefined, still), null);
  assert.equal(partSize({ positions: new Float32Array(), index: new Uint32Array() }, still), null);
});
