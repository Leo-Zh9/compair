import test from "node:test";
import assert from "node:assert/strict";
import { Box3, BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, Matrix4, PlaneGeometry, Sphere, Vector3 } from "three";
import { advance, arc, clearView as search, places, spots } from "../src/lib/clearView.ts";

const clearView = (...args) => advance(search(...args), Infinity).value?.direction ?? null;

const body = (geometry, [x, y, z] = [0, 0, 0], hot) => ({ geometry, matrix: new Matrix4().makeTranslation(x, y, z), hot });
const box = (size, at) => body(new BoxGeometry(...size), at);
const from = new Vector3(1, -1.4, 0.9).normalize();
const spot = new Sphere(new Vector3(0, 0, 0.5), 1);
const boss = () => box([1, 1, 1], [0, 0, 0.5]);
const floor = box([40, 40, 1], [0, 0, -0.5]);
const rib = box([40, 1, 12], [0, -3, 6]);

test("a change that can be seen keeps its view", () => {
  assert.equal(clearView([{ targets: [boss()], blockers: [floor] }], spot, 5, from), from);
  // behind the change, or behind the camera
  const around = [box([40, 1, 12], [0, 3, 6]), box([40, 1, 12], [0, -9, 6])];
  assert.equal(clearView([{ targets: [boss()], blockers: [floor, ...around] }], spot, 5, from), from);
});

test("a change behind a rib is shown from the nearest clear side", () => {
  const direction = clearView([{ targets: [boss()], blockers: [floor, rib] }], spot, 5, from);
  assert.notEqual(direction, from);
  assert.ok(direction.z > 0, "from above the floor");
  // the line from the change to the camera passes over the rib or misses it
  const reach = direction.clone().multiplyScalar(5).add(spot.center);
  const t = (-2.5 - spot.center.y) / (reach.y - spot.center.y);
  assert.ok(t < 0 || t > 1 || spot.center.z + t * (reach.z - spot.center.z) > 12, direction.toArray().join());
  assert.ok(direction.dot(from) > 0, "without going round to the other side");
});

test("the unchanged faces of the same part can hide a change, its changed faces cannot", () => {
  // One mesh: a tall plate with only its far face changed.
  const plate = new BoxGeometry(10, 1, 10);
  const facing = (test) => Uint8Array.from({ length: plate.index.count / 3 }, (_, i) =>
    test(new Vector3().fromBufferAttribute(plate.getAttribute("normal"), plate.index.getX(3 * i))) ? 1 : 0);
  const whole = new Sphere(new Vector3(), 7);
  const see = (part) => clearView([{ targets: [part], blockers: [part] }], whole, 30, from);
  assert.ok(see(body(plate, undefined, facing((n) => n.y > 0))).y > 0);
  assert.equal(see(body(plate, undefined, facing((n) => n.y < 0))), from);
  assert.equal(see(body(plate, undefined, facing(() => true))), from);
});

test("a small change is turned to the camera, not only just seen", () => {
  const cube = new BoxGeometry(2, 2, 2), end = new Uint8Array(12).fill(1, 0, 2); // the end toward positive x
  const see = (...enough) => clearView([{ targets: [body(cube, undefined, end)], blockers: [body(cube, undefined, end)] }],
    new Sphere(new Vector3(), 2), 30, from, ...enough);
  assert.equal(see(), from);
  assert.ok(see(0.6).x > from.x);
});

test("a change inside a closed body cannot be seen from any side", () => {
  assert.equal(clearView([{ targets: [boss()], blockers: [box([6, 6, 6])] }], spot, 20, from), null);
});

test("revisions shown side by side are both visible", () => {
  const wall = box([40, 1, 40], [0, 3, 0]);
  const direction = clearView(
    [{ targets: [boss()], blockers: [rib] }, { targets: [boss()], blockers: [wall] }], spot, 9, from);
  assert.ok(Math.abs(direction.y) < 0.5, direction.toArray().join());
});

test("choosing a view stays fast with 5,000 opaque parts", () => {
  const pin = new CylinderGeometry(2, 2, 10, 12);
  const parts = Array.from({ length: 5000 }, (_, i) =>
    body(pin, [(i % 17) * 4, (Math.floor(i / 17) % 17) * 10, Math.floor(i / 289) * 4]));
  const target = parts[8 + 8 * 289]; // in the middle of the front face, seen from behind
  const sphere = new Sphere(new Vector3().setFromMatrixPosition(target.matrix), 5.4);
  const start = performance.now();
  const direction = clearView([{ targets: [target], blockers: parts.filter((p) => p !== target) }], sphere, 26, from.clone().negate());
  assert.ok(performance.now() - start < 2000);
  assert.ok(direction.y < 0);
});

test("a very fine mesh keeps its view too, and does not hold up the page", () => {
  const sheet = new PlaneGeometry(100, 100, 320, 320);
  const count = sheet.index.count / 3;
  const part = body(sheet, undefined, Uint8Array.from({ length: count }, (_, i) => (i < count / 3 ? 1 : 0)));
  const subject = [{ targets: [part], blockers: [part] }];
  assert.equal(clearView(subject, new Sphere(new Vector3(), 70), 300, from), from);
  const below = from.clone().negate();
  assert.ok(clearView(subject, new Sphere(new Vector3(), 70), 300, below).z > 0);
  // The page is free after each step, and the steps lead to the same answer.
  const steps = search(subject, new Sphere(new Vector3(), 70), 300, below);
  let longest = 0, taken = 0, found;
  while (!found) {
    const start = performance.now();
    found = advance(steps, 0);
    longest = Math.max(longest, performance.now() - start);
    taken++;
  }
  assert.ok(longest < 300, "a step takes " + longest);
  assert.ok(taken > 50, "steps " + taken);
  assert.deepEqual(found.value.direction, clearView(subject, new Sphere(new Vector3(), 70), 300, below));
});

test("marks in two places are two spots, the larger one first", () => {
  // A long plate of 200 x 20 squares, marked in a corner of 2 x 2 and in the opposite one of 3 x 3.
  const plate = new PlaneGeometry(200, 20, 200, 20);
  const hot = Uint8Array.from({ length: plate.index.count / 3 }, (_, i) => {
    const x = Math.floor(i / 2) % 200, y = Math.floor(i / 400);
    return (x < 2 && y < 2) || (x > 196 && y > 16) ? 1 : 0;
  });
  const found = spots(body(plate, undefined, hot));
  assert.deepEqual(found.map(({ area }) => Math.round(area)), [9, 4]);
  assert.deepEqual(found[0].box.min.toArray(), [97, -10, 0]);
  assert.deepEqual(found[1].box.max.toArray(), [-98, 10, 0]);
  assert.deepEqual(spots(body(plate)), []);
  // Only the marks of one place count for its view.
  const wall = box([1, 40, 40], [80, 0, 0]);
  const [right] = found, at = new Sphere(right.box.getCenter(new Vector3()), 3);
  const see = (within) => clearView([{ targets: [{ ...body(plate, undefined, hot), within }], blockers: [wall] }], at, 60, new Vector3(-0.9, 0, 0.44).normalize());
  assert.ok(see(right.box).x > -0.9);
});

test("a view of a piece of a long mark counts what is seen of that piece", () => {
  // The mark runs along a rail. A wall stands before its left end, and the piece is there.
  const rail = body(new PlaneGeometry(200, 1, 1, 1), undefined, new Uint8Array([1, 1]));
  const wall = box([30, 1, 30], [-90, -5, 0]), at = new Sphere(new Vector3(-90, 0, 0), 5), low = new Vector3(0.05, -0.95, 0.3).normalize();
  const see = (within) => clearView([{ targets: [{ ...rail, within }], blockers: [wall] }], at, 60, low);
  assert.equal(see(), low);
  assert.notEqual(see(new Box3().setFromCenterAndSize(at.center, new Vector3(10, 10, 10))), low);
});

test("what both revisions mark at one spot is one place, and the largest comes first", () => {
  const spot = (at, size, area) => {
    const g = new BoxGeometry(...size).translate(...at).toNonIndexed(), v = g.getAttribute("position");
    const triangles = Array.from({ length: v.count / 3 }, (_, i) => [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(v, 3 * i + k)));
    return { box: new Box3().setFromPoints(triangles.flat()), area, at: new Vector3(...at), triangles };
  };
  const told = (base, head) => places(base, head, 1).map(({ box, base, head }) => [Math.round(box.getCenter(new Vector3()).x), base, head]);
  const text = spot([0, 0, 0], [12, 1, 6], 50), hole = spot([80, 0, 0], [8, 8, 8], 15);
  // A hole that got wider is marked in both files, in the old one with a few triangles only.
  assert.deepEqual(told([text, spot([84.5, 2, 0], [0.4, 0.4, 0.4], 0.1)], [spot([1, 0, 0], [6, 1, 6], 38), hole]), [[0, true, true], [80, true, true]]);
  // A boss that went to another place, one on each side of the slider.
  assert.deepEqual(told([hole], [spot([20, 0, 0], [8, 8, 8], 15)]), [[80, true, false], [20, false, true]]);
  assert.deepEqual(told([], [text, hole]), [[0, false, true], [80, false, true]]);
  assert.deepEqual(told([], []), []);
});

test("a small change inside an outline that changed too is a place of its own", () => {
  // Four thin walls round a plate of 200 mm, and small blocks in the middle, near a corner and near an edge.
  const parts = (grown, sizes) => {
    const [w, d] = [200 + grown, 100 + grown];
    const list = [[[w, 1, 6], [0, d / 2, 0]], [[w, 1, 6], [0, -d / 2, 0]], [[1, d, 6], [w / 2, 0, 0]], [[1, d, 6], [-w / 2, 0, 0]],
      ...sizes.map(([x, y, s]) => [[s, s, 6], [x, y, 0]])].map(([size, at]) => new BoxGeometry(...size).translate(...at).toNonIndexed());
    const positions = new Float32Array(list.flatMap((g) => [...g.getAttribute("position").array]));
    const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3));
    return spots(body(geometry, undefined, new Uint8Array(positions.length / 9).fill(1)));
  };
  const found = places(parts(0, [[0, 0, 12]]), parts(2, [[0, 0, 14], [-85, -35, 6], [90, 20, 5]]), 3);
  assert.deepEqual(found.map(({ box, base, head }) => [Math.round(box.getSize(new Vector3()).x), base, head]),
    [[203, true, true], [14, true, true], [6, false, true], [5, false, true]]);
});

test("one mark across many cells is one spot", () => {
  const strip = new PlaneGeometry(200, 1, 1, 1); // two long triangles
  assert.equal(spots(body(strip, undefined, new Uint8Array([1, 1]))).length, 1);
});

test("the camera goes round its target, not through it", () => {
  const start = new Vector3(10, 0, 1), end = new Vector3(-20, 1, 2);
  assert.ok(arc(start, end, 0).distanceTo(start) < 1e-6);
  assert.ok(arc(start, end, 1).distanceTo(end) < 1e-6);
  for (let t = 0; t <= 1; t += 0.1) assert.ok(arc(start, end, t).length() > 10);
  assert.ok(arc(start, end, 0.5).y > 14); // the short way
});
