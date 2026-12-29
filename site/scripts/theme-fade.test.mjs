import assert from "node:assert/strict";
import { test } from "node:test";
import { fadeTheme } from "../src/lib/themeFade.ts";

test("a theme change fades, and happens at once without support or with reduced motion", () => {
  let fades = 0, changes = 0, reduced = false;
  globalThis.matchMedia = () => ({ matches: reduced });
  globalThis.document = {};
  const change = () => { changes++; };
  fadeTheme(change);
  assert.deepEqual([fades, changes], [0, 1]);
  document.startViewTransition = (update) => { fades++; update(); return { ready: Promise.resolve() }; };
  fadeTheme(change);
  assert.deepEqual([fades, changes], [1, 2]);
  reduced = true;
  fadeTheme(change);
  assert.deepEqual([fades, changes], [1, 3]);
});

test("a fade that a newer change skips is not an unhandled error", async () => {
  let changes = 0;
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = { startViewTransition: (update) => {
    update();
    return { ready: Promise.reject(new DOMException("Transition was skipped", "AbortError")) };
  } };
  fadeTheme(() => { changes++; });
  await new Promise((done) => setImmediate(done)); // an unhandled rejection fails the test here
  assert.equal(changes, 1);
});
