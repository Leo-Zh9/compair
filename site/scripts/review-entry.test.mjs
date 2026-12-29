import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePreview, previewHref, studioPreviewHref } from "../src/lib/githubPreview.ts";
import { resolveReviewEntry } from "../src/lib/reviewEntry.ts";

const known = name => ["jubilee-groovemount", "gantry-review", "doomcube-frame"].includes(name);
const resolve = (q = "", h = "") => resolveReviewEntry(q, h, known);
const mixed = () => {
  const q = new URLSearchParams({ repo: "owner/repo", pr: "6", run: "120", base: "a".repeat(40), head: "b".repeat(40), unit: "cm", t: "0.12", index: "0" });
  for (const [old, next] of [["cad/a.obj", "cad/b.obj"], ["robot/base.urdf", "robot/head.xacro"], ["draw/a #1.dxf", "draw/b.dxf"]]) {
    q.append("old", old); q.append("new", next);
  }
  return q;
};

test("all indices of a mixed public preview use one canonical pair reader", () => {
  const q = mixed();
  for (let i = 0; i < 3; i++) {
    q.set("index", String(i));
    const p = parsePreview(q);
    const url = new URL(studioPreviewHref(p), "https://compair.test");
    assert.equal(url.pathname, "/studio/");
    assert.equal(url.searchParams.get("review"), "pair");
    assert.deepEqual(parsePreview(new URLSearchParams(url.hash.slice(1))), p);
    assert.equal(resolve(url.search, url.hash).mode, "pair");
    assert.equal(resolve("?preview=1", url.hash).mode, "pair");
  }
  // Historical emitted links retain their original route and exact source.
  q.set("index", "1");
  assert.match(previewHref(parsePreview(q)), /^\/compare\/\?preview=1#/);
});

test("model-only previews keep Studio unless an explicit pair or legacy view is requested", () => {
  const q = mixed(); q.delete("old"); q.delete("new"); q.append("old", "a.stl"); q.append("new", "b.stl");
  const p = parsePreview(q), url = new URL(studioPreviewHref(p), "https://compair.test");
  assert.equal(url.search, "?preview=1");
  assert.equal(resolve(url.search, url.hash).mode, "studio");
  assert.equal(resolve("?preview=1&review=pair", url.hash).mode, "pair");
  q.set("view", "wipe"); q.set("wipeCam", "0,0,120,0,0,0,0");
  assert.equal(resolve("?preview=1", q.toString()).mode, "pair");
  assert.equal(resolve("?preview=1&layout=split&sel=c:0", mixed().toString()).mode, "studio", "existing native shared model view remains native");
});

test("legacy samples and pair links keep their own state schema", () => {
  assert.equal(resolve().mode, "studio");
  assert.equal(resolve("?sample=gantry-3way").mode, "studio");
  assert.equal(resolve("?sample=doomcube-frame").mode, "pair");
  assert.equal(resolve("?sample=jubilee-groovemount&view=wipe&change=0&rev=old").mode, "pair");
  assert.equal(resolve("?files=1", "#pair=abc-def&units=mm,cm,0.15").mode, "pair");
  assert.equal(resolve("?files=1&layout=split&names=old").mode, "studio");
  assert.equal(resolve("?review=pair&files=1", "#source=https://github.com/o/r/pull/7").mode, "pair");
});

test("invalid explicit entries fail without selecting a sample or another pair", () => {
  for (const [q, h] of [["?sample=unknown", ""], ["?sample=", ""], ["?review=unknown", ""], ["?preview=1", "#repo=owner/repo"], ["?preview=0", mixed().toString()], ["?preview=1&sample=jubilee-groovemount", mixed().toString()]]) {
    assert.equal(resolve(q, h).mode, "error");
  }
  const q = mixed(); q.set("index", "3");
  assert.equal(resolve("?preview=1", q.toString()).mode, "error");
  assert.equal(resolve("?sample=gantry-3way&view=wipe").mode, "error", "derived sample has no legacy pair");
});
