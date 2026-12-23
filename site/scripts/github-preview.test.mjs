import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePreview, previewParams, fetchPreview, findPreview, pullLink } from "../src/lib/githubPreview.ts";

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

test("takes only owner, repository and number from a pull request link", () => {
  for (const text of ["https://github.com/owner/re.po/pull/6", "http://github.com/owner/re.po/pull/6/files", " github.com/owner/re.po/pull/6 ",
    "https://www.github.com/owner/re.po/pull/6?w=1", "https://github.com/owner/re.po/pull/6/files#diff-../../x"])
    assert.deepEqual(pullLink(text), { repo: "owner/re.po", pr: "6" });
  for (const text of ["", "owner/repo#6", "https://gitlab.com/owner/repo/pull/6", "https://github.com.evil.com/owner/repo/pull/6",
    "https://evil.com/github.com/owner/repo/pull/6", "https://github.com@evil.com/owner/repo/pull/6", "javascript://github.com/owner/repo/pull/6",
    "https://github.com/owner/../pull/6", "https://github.com/owner/repo/pull/0", "https://github.com/owner/repo/pull/6x",
    "https://github.com/owner/repo/pull/new/branch", "https://github.com/owner/re%2Fpo/pull/6", "https://github.com/owner/repo/issues/6",
    "https://github.com/owner/repo/pull/6\nhttps://github.com/a/b/pull/7"])
    assert.throws(() => pullLink(text), /github\.com pull request URL/, text);
});

const target = "a".repeat(40), fork = "c".repeat(40), tip = "b".repeat(40);
const pull = { base: { sha: target }, head: { sha: tip } };
const diff = (...files) => ({ merge_base_commit: { sha: fork }, files });
const edit = (filename) => ({ status: "modified", filename });
const json = (value) => () => Response.json(value);

async function find(t, ...answers) {
  const urls = [];
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    urls.push(url);
    return answers.shift()();
  });
  try {
    return { preview: await findPreview("github.com/owner/repo/pull/6/files?x=1", new AbortController().signal), urls };
  } finally {
    mock.mock.restore();
  }
}

test("opens a pull request from the commit where its branch left the target", async (t) => {
  const { preview, urls } = await find(t, json(pull), json(diff(
    edit("README.md"), edit("arm #1.STEP"), { status: "renamed", previous_filename: "old/a.stl", filename: "new/a.stl" },
  )));
  assert.deepEqual(urls, ["https://api.github.com/repos/owner/repo/pulls/6", `https://api.github.com/repos/owner/repo/compare/${target}...${tip}?per_page=1`]);
  assert.equal(preview.base, fork);
  assert.equal(preview.head, tip);
  assert.deepEqual(preview.files, [{ old: "arm #1.STEP", next: "arm #1.STEP" }, { old: "old/a.stl", next: "new/a.stl" }]);
  assert.equal(preview.note, "STL, OBJ and BREP are read in mm.");
  const params = previewParams(preview);
  assert.equal(params.has("run"), false);
  assert.deepEqual(parsePreview(params).files, preview.files);
});

test("names the files of a pull request that are not shown", async (t) => {
  const added = { status: "added", filename: "x/new.step" }, removed = { status: "removed", filename: "gone.stl" };
  const other = { status: "renamed", previous_filename: "a.urdf", filename: "a.stl" };
  const note = async (...files) => (await find(t, json(pull), json(diff(...files)))).preview.note;
  assert.equal(await note(edit("a.stl"), edit("b.stl"), edit("c.stl"), edit("d.stl"), added),
    "Showing 3 of 5 CAD files. Not shown: d.stl, new.step (added). STL, OBJ and BREP are read in mm.");
  assert.equal(await note(edit("a.step"), other, edit("bad\\path.stl"), edit("bad\ud800.stl"), removed, added),
    "Showing 1 of 6 CAD files. Not shown: a.stl, bad\\path.stl, bad\ud800.stl and 2 more.");
  assert.equal(await note({ status: "renamed", previous_filename: "a.txt", filename: "a.stl" }, edit("b.step")),
    "Showing 1 of 2 CAD files. Not shown: a.stl (added).");
  for (const [previous_filename, filename] of [["../a.step", "a.step"], ["a.step", "a\\b.step"]])
    assert.match(await note({ status: "renamed", previous_filename, filename }, edit("c.step")), /^Showing 1 of 2 CAD files\./);
  assert.equal(await note(edit("a.step")), "");
  await assert.rejects(note(added, removed), /no CAD file with two revisions to compare: new\.step \(added\), gone\.stl \(removed\)\.$/);
  await assert.rejects(note(edit("README.md")), /changes no supported CAD file\.$/);
  await assert.rejects(note(...Array(300).fill(edit("README.md"))), /lists only the first 300 changed files\.$/);
});

test("says in a sentence why a pull request cannot be opened", async (t) => {
  const status = (status, headers) => () => new Response("<html>", { status, headers });
  const endless = () => new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1 << 20)) }));
  await assert.rejects(find(t, status(404)), /private or does not exist/);
  await assert.rejects(find(t, status(403, { "x-ratelimit-remaining": "0" })), /hourly limit/);
  await assert.rejects(find(t, status(429)), /hourly limit/);
  await assert.rejects(find(t, () => { throw new TypeError("fetch failed"); }), /Could not reach GitHub/);
  for (const answers of [[status(403)], [status(500)], [status(200)], [endless], [json(null)], [json({ base: { sha: "main" }, head: { sha: tip } })],
    [json({ base: { sha: [target] }, head: { sha: tip } })], [json(pull), status(404)], [json(pull), json({ files: [] })], [json(pull), json({ ...diff(), files: {} })],
    [json(pull), json(diff(null))], [json(pull), json(diff({ status: "renamed", filename: "a.stl" }))], [json(pull), json(diff(edit(["a.stl"])))]])
    await assert.rejects(find(t, ...answers), /could not provide this pull request/);
});

test("gives up on GitHub after 45 seconds", async (t) => {
  const wait = t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  t.mock.method(globalThis, "fetch", async (_, { signal }) => {
    signal.throwIfAborted();
    return Response.json(pull);
  });
  await assert.rejects(findPreview("github.com/owner/repo/pull/6", new AbortController().signal), /Could not reach GitHub/);
  assert.deepEqual(wait.mock.calls.map((call) => call.arguments), [[45000]]);
});
