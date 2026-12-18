import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePreview, previewParams, fetchPreview } from "../src/lib/githubPreview.ts";

const params = () => new URLSearchParams({
  repo: "owner/repo", pr: "6", run: "120", base: "a".repeat(40), head: "b".repeat(40),
  old: "plates/part #1.stl", new: "plates/part (2).stl", unit: "cm", t: "0.12",
});

test("GitHub preview preserves commit pairs, renames and units for shared views", () => {
  const query = params();
  query.append("old", "arm.urdf");
  query.append("new", "arm.urdf");
  query.set("index", "1");
  const p = parsePreview(query);
  assert.deepEqual(parsePreview(previewParams(p)), p);
  assert.equal(p.index, 1);
  assert.equal(p.settings.tolerance, 0.12);
});

test("rejects untrusted hosts, refs, paths, format mismatches and invalid settings", () => {
  for (const [key, value] of [["repo", "evil.com@domain/x"], ["repo", "a/.."], ["head", "main"],
    ["old", "../test.stl"], ["old", "/test.stl"], ["new", "test.urdf"], ["unit", "px"],
    ["index", "4"], ["t", "0"], ["pr", "4/pulls"], ["run", "abc"]]) {
    const p = params();
    p.set(key, value);
    assert.throws(() => parsePreview(p));
  }
});

test("fetches just the selected pair without credentials or referrers", async (t) => {
  const p = parsePreview(params());
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.redirect, "error");
    calls.push(url);
    return new Response("solid");
  });
  const [base, head] = await fetchPreview(p, new AbortController().signal);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], "https://raw.githubusercontent.com/owner/repo/" + p.base + "/plates/part%20%231.stl");
  assert.equal(base.name, "part #1.stl");
  assert.equal(head.name, "part (2).stl");
});

test("rejects missing public files and LFS pointers", async (t) => {
  for (const res of [() => new Response("", { status: 404 }), () => new Response("version https://git-lfs.github.com/spec/v1")]) {
    const mock = t.mock.method(globalThis, "fetch", async () => res());
    await assert.rejects(fetchPreview(parsePreview(params()), new AbortController().signal));
    mock.mock.restore();
  }
});
