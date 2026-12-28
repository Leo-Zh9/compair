import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";

// Execute the actual inline script emitted ahead of the app's hydration.
const source = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
const script = source.match(/const THEME_INIT_SCRIPT = `([^`]+)`;/)?.[1];
assert.ok(script);

function initialTheme(pathname, value, basePath = "") {
  const root = { dataset: {}, style: {} };
  runInNewContext(script, {
    location: { pathname },
    localStorage: {
      getItem(key) {
        assert.equal(key, "compair:prefs:v1");
        if (value instanceof Error) throw value;
        return value;
      },
    },
    document: { documentElement: root, currentScript: { getAttribute(name) { assert.equal(name, "data-base-path"); return basePath; } } },
  });
  return root;
}

test("advanced and studio direct links apply saved appearance before hydration", () => {
  for (const path of ["/", "/compare", "/compare/", "/studio", "/studio/", "/docs", "/docs/"]) {
    const root = initialTheme(path, '{"theme":"dark"}');
    assert.equal(root.dataset.studioTheme, "dark");
    assert.equal(root.style.colorScheme, "dark");
    assert.equal(root.style.backgroundColor, "#050505");
  }
});

test("missing, malformed or unavailable storage defaults to light", () => {
  for (const value of [null, "bad json", '{"theme":"unknown"}', new Error("Storage blocked")]) {
    const root = initialTheme("/compare/", value);
    assert.equal(root.dataset.studioTheme, "light");
    assert.equal(root.style.colorScheme, "light");
    assert.equal(root.style.backgroundColor, "#F4F3EE");
  }
});

test("theme initialization does not affect unrelated routes", () => {
  for (const path of ["/compare-other", "/studio-old", "/docs-other", "/docs/unknown", "/unknown/"]) {
    const root = initialTheme(path, '{"theme":"dark"}');
    assert.deepEqual(root.dataset, {});
    assert.deepEqual(root.style, {});
  }
});


test("Pages documentation applies the saved appearance at its configured path", () => {
  for (const path of ["/compair", "/compair/", "/compair/docs", "/compair/docs/", "/compair/studio/", "/compair/compare/"]) {
    assert.equal(initialTheme(path, '{"theme":"dark"}', "/compair").dataset.studioTheme, "dark");
  }
  for (const path of ["/docs/", "/compair-other/docs/", "/compair/docs/unknown"]) {
    assert.deepEqual(initialTheme(path, '{"theme":"dark"}', "/compair").dataset, {});
  }
});
