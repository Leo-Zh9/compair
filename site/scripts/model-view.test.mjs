import assert from "node:assert/strict";
import test from "node:test";
import { Vector3 } from "three";
import { isOrientation, quarterTurn, toModel, UPRIGHT } from "../src/components/studio/orientation.ts";
import { linkView } from "../src/components/studio/studioLink.ts";
import { readView, writeView } from "../src/components/studio/studioViews.ts";

const right = new Vector3(0.9, -0.3, 0); // of the screen, on the stage
const pressed = (ways, from = UPRIGHT) => ways.split("").reduce((now, way) =>
  quarterTurn(now, way === "t" ? "toward" : "right", right.clone().applyQuaternion(toModel(now))), from);

test("a quarter turn does what its icon shows", () => {
  const seen = (now, direction) => new Vector3(...direction).applyQuaternion(toModel(now).invert()).round().toArray().map((n) => n + 0);
  assert.deepEqual(seen(pressed("t"), [0, 0, 1]), [0, -1, 0], "the top comes toward the viewer");
  assert.deepEqual(seen(pressed("t"), [1, 0, 0]), [1, 0, 0]);
  assert.deepEqual(seen(pressed("r"), [0, 0, 1]), [1, 0, 0], "the top goes to the right");
  assert.deepEqual(seen(pressed("r"), [0, 1, 0]), [0, 1, 0]);
});

test("four quarter turns bring a model back, and every way it can stand is reached", () => {
  const found = new Set([UPRIGHT]);
  for (const now of found) for (const way of "tr") {
    const next = pressed(way, now);
    assert.ok(isOrientation(next), next);
    assert.equal(pressed(way.repeat(4), now), now);
    found.add(next);
  }
  assert.equal(found.size, 24);
  for (const wrong of ["", "zz", "zZ", "xw", "zxy", null, 7]) assert.equal(isOrientation(wrong), false);
});

test("a link says how the model stands", () => {
  assert.equal(linkView("?layout=single&turn=Zx", "").orientation, "Zx");
  assert.equal(linkView("?layout=single&turn=zZ", "").orientation, undefined);
});

test("the last view of each model is kept, for the newest 100 models", (t) => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  t.after(() => delete globalThis.localStorage);
  const view = { orientation: "Zx", camera: [1, 2, 3, 4, 5, 6] };
  writeView("a", view);
  assert.deepEqual(readView("a"), view);
  assert.equal(readView("b"), null);
  writeView("a", null);
  assert.equal(readView("a"), null);
  writeView("bad", { orientation: "sideways", camera: view.camera });
  assert.equal(readView("bad"), null);
  writeView("bad", { orientation: "xy", camera: [1, 2] });
  assert.deepEqual(readView("bad"), { orientation: "xy", camera: null });
  for (let i = 0; i < 101; i++) writeView(`m${i}`, view);
  assert.deepEqual([readView("m0"), readView("m1")], [null, view]);
  for (const stored of ["{", "7", '[["a"]]', "[null]"]) {
    kept.set("compair:views:v1", stored);
    assert.equal(readView("a"), null, stored);
  }
});
