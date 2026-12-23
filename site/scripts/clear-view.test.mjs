import test from "node:test";
import assert from "node:assert/strict";
import { BoxGeometry, CylinderGeometry, Matrix4, PlaneGeometry, Sphere, Vector3 } from "three";
import { arc, clearView as search } from "../src/lib/clearView.ts";

// Without the time limit, so that a slow machine gives the same answers.
const clearView = (...args) => search(...args, Infinity);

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

test("the search gives up on a very fine mesh instead of holding up the page", () => {
  const sheet = new PlaneGeometry(100, 100, 700, 700);
  const count = sheet.index.count / 3;
  const part = body(sheet, undefined, Uint8Array.from({ length: count }, (_, i) => (i % count < count / 3 ? 1 : 0)));
  const start = performance.now();
  assert.equal(search([{ targets: [part], blockers: [part] }], new Sphere(new Vector3(), 70), 300, from), undefined);
  assert.ok(performance.now() - start < 500);
  assert.equal(search([{ targets: [boss()], blockers: [floor, rib] }], spot, 5, from, 0), undefined); // or when time is up
  // a small change on the same mesh takes a small search
  const middle = Math.floor(count / 2) + 700;
  const p = new Vector3().fromBufferAttribute(sheet.getAttribute("position"), sheet.index.getX(3 * middle));
  const small = body(sheet, undefined, Uint8Array.from({ length: count }, (_, i) => (i === middle ? 1 : 0)));
  assert.equal(clearView([{ targets: [small], blockers: [small] }], new Sphere(p, 0.2), 1, from), from);
});

test("the camera goes round its target, not through it", () => {
  const start = new Vector3(10, 0, 1), end = new Vector3(-20, 1, 2);
  assert.ok(arc(start, end, 0).distanceTo(start) < 1e-6);
  assert.ok(arc(start, end, 1).distanceTo(end) < 1e-6);
  for (let t = 0; t <= 1; t += 0.1) assert.ok(arc(start, end, t).length() > 10);
  assert.ok(arc(start, end, 0.5).y > 14); // the short way
});
