import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { themeInitScript } from "../src/lib/themeInit.ts";

function run(basePath, pathname, saved) {
  const html = { dataset: {}, style: {} }, tags = [], observers = [];
  vm.runInNewContext(themeInitScript(basePath), {
    location: { pathname },
    localStorage: { getItem: key => {
      assert.equal(key, "compair:prefs:v1");
      return saved;
    } },
    document: {
      documentElement: html,
      createElement: name => { assert.equal(name, "meta"); return {}; },
      head: { appendChild: element => tags.push(element) },
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) {
        assert.equal(target, html);
        assert.equal(options.attributeFilter[0], "data-studio-theme");
        observers.push(this.callback);
      }
    },
  });
  return { html, tags, observers };
}

test("browser chrome initializes the same way at the root and under Pages", () => {
  for (const [base, prefix] of [["", ""], ["/compair", "/compair"], ["/compair/", "/compair"]]) {
    for (const path of ["/", "/studio/", "/compare/", "/studio", "/compare", ""]) {
      const pathname = prefix + path;
      if (pathname === "") continue;
      for (const theme of ["light", "dark"]) {
        const { html, tags, observers } = run(base, pathname, JSON.stringify({ theme }));
        assert.equal(html.dataset.studioTheme, theme);
        assert.equal(html.style.colorScheme, theme);
        assert.deepEqual(tags, [
          { name: "theme-color", content: theme === "light" ? "#FAF9F5" : "#080808" },
          { name: "color-scheme", content: theme },
        ]);
        assert.equal(observers.length, 1);
        const next = theme === "light" ? "dark" : "light";
        html.dataset.studioTheme = next;
        observers[0]();
        assert.equal(tags.length, 2);
        assert.equal(tags[0].content, next === "light" ? "#FAF9F5" : "#080808");
        assert.equal(tags[1].content, next);
      }
    }
  }
});

test("base paths match exact boundaries and malformed preferences default to light", () => {
  for (const path of ["/compair-other/studio/", "/studio/", "/compair/unrelated/"]) {
    assert.equal(run("/compair", path, null).tags.length, 0, path);
  }
  assert.equal(run("/compair", "/compair/studio/", "{").html.dataset.studioTheme, "light");
  assert.doesNotMatch(themeInitScript("/</script>"), /<\/script>/i);
});
