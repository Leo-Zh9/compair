import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parsePreview, previewHref } from "../src/lib/githubPreview.ts";
import { entryError } from "../src/lib/reviewEntry.ts";

const mixed = () => {
  const q = new URLSearchParams({ repo: "owner/repo", pr: "6", run: "120", base: "a".repeat(40), head: "b".repeat(40), unit: "cm", t: "0.12", index: "0" });
  for (const [old, next] of [["cad/a.obj", "cad/b.obj"], ["robot/base.urdf", "robot/head.xacro"], ["draw/a #1.dxf", "draw/b.dxf"]]) {
    q.append("old", old); q.append("new", next);
  }
  return q;
};

test("every pair of a mixed public preview opens in Studio", () => {
  const q = mixed();
  for (let i = 0; i < 3; i++) {
    q.set("index", String(i));
    const p = parsePreview(q);
    const url = new URL(previewHref(p), "https://compair.test");
    assert.equal(url.pathname, "/studio/");
    assert.equal(url.search, "?preview=1");
    assert.deepEqual(parsePreview(new URLSearchParams(url.hash.slice(1))), p);
    assert.equal(entryError(url.search, url.hash), null);
    assert.equal(entryError("?preview=1&review=pair", url.hash + "&view=wipe&wipeCam=0,0,120,0,0,0,0"), null);
  }
});

test("links of the earlier viewer open", () => {
  const samples = JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url), "utf8")).map(s => s.name);
  assert.ok(samples.length);
  for (const name of [...samples, "gantry-3way"]) {
    assert.equal(entryError("?sample=" + name, ""), null, name);
    assert.equal(entryError(`?review=pair&view=wipe&change=0&rev=old&sample=${name}`, "#source=https://github.com/o/r/pull/7"), null, name);
  }
  for (const [q, h] of [["", ""], ["?setup=1", ""], ["?view=wipe&change=0", ""], ["?files=1", "#pair=abc-def&units=mm,cm,0.15"],
    ["?files=1&layout=split&names=old", ""], ["?review=pair&files=1", "#source=https://github.com/o/r/pull/7"]])
    assert.equal(entryError(q, h), null, q + h);
});

test("invalid explicit entries fail without selecting a sample or another pair", () => {
  for (const [q, h] of [["?sample=unknown", ""], ["?sample=", ""], ["?review=unknown", ""], ["?preview=1", "#repo=owner/repo"], ["?preview=0", mixed().toString()], ["?preview=1&sample=jubilee-groovemount", mixed().toString()]]) {
    assert.equal(typeof entryError(q, h), "string", q);
  }
  const q = mixed(); q.set("index", "3");
  assert.equal(typeof entryError("?preview=1", q.toString()), "string");
});
