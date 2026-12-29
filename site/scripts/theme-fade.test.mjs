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
  document.startViewTransition = (update) => { fades++; update(); };
  fadeTheme(change);
  assert.deepEqual([fades, changes], [1, 2]);
  reduced = true;
  fadeTheme(change);
  assert.deepEqual([fades, changes], [1, 3]);
});
