import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { themeInitScript } from "../src/lib/themeInit.ts";

// Execute the actual inline script emitted ahead of the app's hydration.
const source = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
assert.match(source, /const THEME_INIT_SCRIPT = themeInitScript\(process\.env\.NEXT_PUBLIC_BASE_PATH/);
assert.match(source, /dangerouslySetInnerHTML=\{\{ __html: THEME_INIT_SCRIPT \}\}/);
const script = themeInitScript("");
assert.ok(script);

function initialTheme(pathname, value, basePath = "") {
  const root = { dataset: {}, style: {} }, tags = [];
  runInNewContext(themeInitScript(basePath), {
    location: { pathname },
    localStorage: {
      getItem(key) {
        assert.equal(key, "compair:prefs:v1");
        if (value instanceof Error) throw value;
        return value;
      },
    },
    document: {
      documentElement: root,
      createElement(name) { assert.equal(name, "meta"); return {}; },
      head: { appendChild(element) { tags.push(element); } },
    },
    MutationObserver: class {
      constructor(callback) { assert.equal(typeof callback, "function"); }
      observe(target, options) {
        assert.equal(target, root);
        assert.equal(options.attributeFilter[0], "data-studio-theme");
      }
    },
  });
  return { root, tags };
}

test("advanced and studio direct links apply saved appearance before hydration", () => {
  for (const path of ["/", "/compare", "/compare/", "/studio", "/studio/", "/docs", "/docs/"]) {
    const { root, tags } = initialTheme(path, '{"theme":"dark"}');
    assert.equal(root.dataset.studioTheme, "dark");
    assert.equal(root.style.colorScheme, "dark");
    assert.equal(root.style.backgroundColor, "#050505");
    assert.deepEqual(tags, [
      { name: "theme-color", content: "#080808" },
      { name: "color-scheme", content: "dark" },
    ]);
  }
});

test("missing, malformed or unavailable storage defaults to light", () => {
  for (const value of [null, "bad json", '{"theme":"unknown"}', new Error("Storage blocked")]) {
    const { root, tags } = initialTheme("/compare/", value);
    assert.equal(root.dataset.studioTheme, "light");
    assert.equal(root.style.colorScheme, "light");
    assert.equal(root.style.backgroundColor, "#F4F3EE");
    assert.deepEqual(tags, [
      { name: "theme-color", content: "#FAF9F5" },
      { name: "color-scheme", content: "light" },
    ]);
  }
});

test("theme initialization does not affect unrelated routes", () => {
  for (const path of ["/compare-other", "/studio-old", "/unknown/", "/docs-other", "/docs/unknown"]) {
    const { root, tags } = initialTheme(path, '{"theme":"dark"}');
    assert.deepEqual(root.dataset, {});
    assert.deepEqual(root.style, {});
    assert.deepEqual(tags, []);
  }
});


test("Pages documentation applies the saved appearance at its configured path", () => {
  for (const path of ["/compair", "/compair/", "/compair/docs", "/compair/docs/", "/compair/studio/", "/compair/compare/"]) {
    assert.equal(initialTheme(path, '{"theme":"dark"}', "/compair").root.dataset.studioTheme, "dark");
  }
  for (const path of ["/docs/", "/compair-other/docs/", "/compair/docs/unknown"]) {
    assert.deepEqual(initialTheme(path, '{"theme":"dark"}', "/compair").root.dataset, {});
  }
});
