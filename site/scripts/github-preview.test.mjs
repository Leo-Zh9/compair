import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePreview, previewHref, studioPreviewHref, pairPreview, previewNote, previewParams, previewScope, fetchPreview, findPreview, pullLink } from "../src/lib/githubPreview.ts";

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
  const robot = new URL(previewHref(p), "https://compair.test");
  assert.equal(robot.pathname, "/compare/");
  assert.deepEqual(parsePreview(new URLSearchParams(robot.hash.slice(1))), p);
  const model = new URL(previewHref({ ...p, index: 0 }), robot.origin);
  assert.equal(model.pathname, "/studio/");
  assert.deepEqual(parsePreview(new URLSearchParams(model.hash.slice(1))), { ...p, index: 0 });
});

test("a link says how many CAD files the pull request has, without their names", () => {
  const query = params();
  assert.equal(parsePreview(query).note, undefined);
  query.set("total", "5");
  const p = parsePreview(query);
  assert.equal(p.note, "Showing 1 of 5 CAD files.");
  assert.deepEqual(parsePreview(previewParams(p)), p);
  for (const [total, note] of [["5+", "at least 5"], ["1+", "at least 1"], ["4500", "4500"]]) {
    query.set("total", total);
    assert.equal(parsePreview(query).note, `Showing 1 of ${note} CAD files.`);
    assert.equal(previewParams(parsePreview(query)).get("total"), total);
  }
  for (const total of ["", "0", "1", "0+", "-3", "2.5", "10000", "1e3", "5++", "+5", "five", "<b>5</b>"]) {
    query.set("total", total);
    assert.equal(parsePreview(query).note, undefined, total);
    assert.equal(previewParams(parsePreview(query)).has("total"), false);
  }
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

test("rejects missing public files and damaged LFS pointers", async (t) => {
  for (const res of [() => new Response("", { status: 404 }), () => new Response("version https://git-lfs.github.com/spec/v1")]) {
    const mock = t.mock.method(globalThis, "fetch", async () => res());
    await assert.rejects(fetchPreview(parsePreview(params()), new AbortController().signal));
    mock.mock.restore();
  }
});

test("loads a revision in Git LFS from the host that has it", async (t) => {
  const p = parsePreview(params()), signal = new AbortController().signal;
  const [oldPath, newPath] = [`owner/repo/${p.base}/plates/part%20%231.stl`, `owner/repo/${p.head}/plates/part%20(2).stl`];
  const pointer = (size) => () => new Response(`version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize ${size}\n`);
  const text = (value) => () => new Response(value);
  const load = async (raw, media) => {
    const calls = [];
    const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
      assert.deepEqual([init.credentials, init.referrerPolicy, init.redirect], ["omit", "no-referrer", "error"]);
      calls.push(url);
      const [host, answers] = url.startsWith("https://raw.githubusercontent.com/")
        ? ["https://raw.githubusercontent.com/", raw] : ["https://media.githubusercontent.com/media/", media];
      return answers[[oldPath, newPath].indexOf(url.replace(host, ""))]();
    });
    try {
      const files = await fetchPreview(p, signal);
      return { calls, names: files.map((f) => f.name), texts: await Promise.all(files.map((f) => f.text())) };
    } finally {
      mock.mock.restore();
    }
  };
  const both = await load([pointer(9), pointer(8)], [text("solid old"), text("solid it")]);
  assert.deepEqual(both.texts, ["solid old", "solid it"]);
  assert.deepEqual(both.names, ["part #1.stl", "part (2).stl"]);
  assert.equal(both.calls.length, 4);
  const one = await load([text("solid before"), pointer(9)], [null, text("solid new")]);
  assert.deepEqual(one.texts, ["solid before", "solid new"]);
  assert.equal(one.calls.length, 3);

  const refused = /^Error: GitHub could not provide part \(2\)\.stl from Git LFS\. Choose the files instead\.$/;
  const missing = () => new Response("", { status: 404 }), blocked = () => { throw new TypeError("Failed to fetch"); };
  for (const answer of [missing, blocked, text("solid"), text("solid that is longer")])
    await assert.rejects(load([text("solid before"), pointer(9)], [null, answer]), refused);
  let asked = 0;
  const unread = () => (asked++, new Response("solid"));
  await assert.rejects(load([text("solid before"), pointer(100 * 1024 * 1024 + 1)], [null, unread]), /exceeds the 100 MB/);
  const sizeless = () => new Response("version https://git-lfs.github.com/spec/v1\noid sha256:" + "0".repeat(64) + "\n");
  const midline = () => new Response(`version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nold size 9\n`);
  for (const answer of [sizeless, midline, ...["", "0", "-5", "+200000000", "0200000000", "5.5", "5e3", "0x10", "Infinity", "NaN", "5 5"].map(pointer)])
    await assert.rejects(load([text("solid before"), answer], [null, unread]), refused);
  assert.equal(asked, 0);
  // A pointer is under 1 KB. A larger file that starts like one is the model itself.
  const like = (await pointer(9)().text()).padEnd(1024);
  assert.equal((await load([text("solid before"), text(like)], [null, unread])).texts[1], like);
  assert.equal(asked, 0);
  assert.equal((await load([text("solid before"), text(like.slice(0, 1023))], [null, text("solid new")])).texts[1], "solid new");
});

test("stops a download that is longer than it may be", async (t) => {
  const p = parsePreview(params()), chunk = new Uint8Array(1024 * 1024);
  let sent, cancelled;
  const long = (megabytes) => () => {
    sent = 0;
    cancelled = false;
    return new Response(new ReadableStream({
      pull(stream) {
        if (sent++ < megabytes) stream.enqueue(chunk);
        else stream.close();
      },
      cancel() { cancelled = true; },
    }));
  };
  const pointer = () => new Response(`version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize ${3 * chunk.length}\n`);
  for (const [raw, media, error, most] of [
    [pointer, long(60), /from Git LFS/, 3],
    [long(130), () => assert.fail("asked for a file that is not in Git LFS"), /exceeds the 100 MB/, 100],
  ]) {
    const mock = t.mock.method(globalThis, "fetch", async (url) =>
      url.includes(p.base) ? new Response("solid before") : url.startsWith("https://media.") ? media() : raw());
    await assert.rejects(fetchPreview(p, new AbortController().signal), error);
    assert.ok(cancelled && sent <= most + 3, `${sent} MB were sent`);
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
  // Only the file that it concerns gets the sentence about units.
  assert.deepEqual([0, 1].map((index) => previewNote({ ...preview, index })), ["", "STL, OBJ and BREP are read in mm."]);
  const params = previewParams(preview);
  assert.equal(params.has("run"), false);
  assert.deepEqual(parsePreview(params).files, preview.files);
  // A copied link says the unit that it is read in, also when it counts more files.
  params.set("total", "5");
  params.set("unit", "in");
  const linked = { ...parsePreview(params), index: 1 };
  assert.equal(previewNote(linked), "Showing 2 of 5 CAD files. STL, OBJ and BREP are read in inches.");
  assert.equal(previewNote({ ...linked, run: "5" }), "Showing 2 of 5 CAD files."); // the repository chose it
});

test("names the files of a pull request that are not shown", async (t) => {
  const added = { status: "added", filename: "x/new.step" }, removed = { status: "removed", filename: "gone.stl" };
  const other = { status: "renamed", previous_filename: "a.urdf", filename: "a.stl" };
  const note = async (...files) => previewNote((await find(t, json(pull), json(diff(...files)))).preview);
  assert.equal(await note(edit("a.stl"), edit("b.stl"), edit("c.stl"), edit("d.stl"), added),
    "Showing 4 of 5 CAD files. Not shown: new.step (added). STL, OBJ and BREP are read in mm.");
  assert.equal(await note(edit("a.step"), other, edit("bad\\path.stl"), edit("bad\ud800.stl"), removed, added),
    "Showing 1 of 6 CAD files. Not shown: a.stl (file type changed), bad\\path.stl (unsupported path), bad\ud800.stl (unsupported path) and 2 more (1 deleted, 1 added).");
  const copied = { status: "copied", previous_filename: "a.step", filename: "cad/copy.step" }, untouched = { status: "unchanged", filename: "same.stl" };
  const every = (await find(t, json(pull), json(diff(edit("a.step"), copied, untouched, other, removed, added, edit("bad\\path.stl"))))).preview;
  assert.deepEqual(every.omitted, [
    { path: "cad/copy.step", reason: "copied" }, { path: "same.stl", reason: "not modified" }, { path: "a.stl", reason: "file type changed" },
    { path: "gone.stl", reason: "deleted" }, { path: "x/new.step", reason: "added" }, { path: "bad\\path.stl", reason: "unsupported path" },
  ]);
  assert.equal(previewParams(every).has("omitted"), false);
  assert.match(await note(edit("a.step"), removed, removed, removed, other, other, edit("bad\\path.stl")),
    /and 3 more \(2 with a changed file type, 1 with an unsupported path\)\.$/);
  assert.equal(await note({ status: "renamed", previous_filename: "a.txt", filename: "a.stl" }, edit("b.step")),
    "Showing 1 of 2 CAD files. Not shown: a.stl (added).");
  for (const [previous_filename, filename] of [["../a.step", "a.step"], ["a.step", "a\\b.step"]])
    assert.match(await note({ status: "renamed", previous_filename, filename }, edit("c.step")), /^Showing 1 of 2 CAD files\./);
  assert.equal(await note(edit("a.step")), "");
  const { preview } = await find(t, json(pull), json(diff(edit("a.step"), edit("b.step"), removed, added)));
  const link = previewParams(preview);
  assert.equal(link.get("total"), "4");
  const cut = async (...files) => (await find(t, json(pull), json(diff(...files, ...Array(300 - files.length).fill(edit("README.md")))))).preview;
  const long = await cut(edit("a.step"), added);
  assert.match(long.note, /^Showing 1 of at least 2 CAD files\. Not shown: new\.step \(added\)\. GitHub lists only the first 300 changed files\.$/);
  assert.equal(previewParams(long).get("total"), "2+");
  assert.equal(previewParams(await cut(edit("a.step"))).get("total"), "1+");
  assert.doesNotMatch(String(link), /gone|new\.step/);
  await assert.rejects(note(added, removed), /no CAD file with two revisions to compare: new\.step \(added\), gone\.stl \(deleted\)\.$/);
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


test("active pair scope distinguishes the listing, omitted CAD and lower-bound totals", () => {
  const params = new URLSearchParams({ repo: "owner/repo", pr: "12", base: "a".repeat(40), head: "b".repeat(40), unit: "mm", t: "0.15", index: "2" });
  for (const name of ["one.step", "two.step", "three.step"]) for (const side of ["old", "new"]) params.append(side, name);
  assert.equal(previewScope(parsePreview(params)), "Pair 3 of 3 listed");
  params.set("total", "4");
  assert.equal(previewScope(parsePreview(params)), "Pair 3 of 3 listed · 4 CAD files · 1 not listed");
  params.set("total", "4+");
  assert.equal(previewScope(parsePreview(params)), "Pair 3 of 3 listed · at least 4 CAD files · at least 1 not listed");
  params.set("total", "3+");
  assert.equal(previewScope(parsePreview(params)), "Pair 3 of 3 listed · at least 3 CAD files · list may be incomplete");
  params.set("total", "2"); // an invalid claimed total cannot masquerade as coverage
  assert.equal(previewScope(parsePreview(params)), "Pair 3 of 3 listed");
});

test("Studio discovers every valid pair lazily but a large PR link pins only the active pair", async (t) => {
  const files = [edit("a.stl"), edit("b.stl"), edit("c.stl"), {status:"renamed",previous_filename:"old/d.stl",filename:"new/d.stl"},
    {status:"added",filename:"new/e.step"},{status:"removed",filename:"old/e.step"},edit("../bad.stl"),
    {status:"renamed",previous_filename:"robot.urdf",filename:"bad.stl"}];
  const { preview, urls } = await find(t, json(pull), json(diff(...files)));
  assert.equal(urls.length, 2); // only PR and pinned compare metadata
  assert.deepEqual(preview.files.map(f => f.next), ["a.stl","b.stl","c.stl","new/d.stl"]);
  assert.equal(preview.total, "8");
  assert.match(preview.note, /Showing 4 of 8 CAD files.*new\/e|Showing 4 of 8 CAD files.*e\.step \(added\)/);
  const fourth = { ...preview, index: 3 }, encoded = previewParams(fourth), pin = parsePreview(encoded);
  assert.equal(pin.base, fork); assert.equal(pin.head, tip);
  assert.equal(pin.index, 0); assert.deepEqual(pin.files, [{old:"old/d.stl",next:"new/d.stl"}]);
  assert.equal(pin.total, "8"); assert.equal(pin.note, "Showing 1 of 8 CAD files.");
  assert.equal(previewScope(fourth), "Pair 4 of 4 listed · 8 CAD files · 4 not listed");
  assert.equal(previewScope(pin), "Pair 1 of 1 listed · 8 CAD files · 7 not listed");
  assert.equal(encoded.getAll("old").length, 1);
  const calls = [];
  const mock = t.mock.method(globalThis, "fetch", async url => { calls.push(url); return new Response("solid"); });
  try { await fetchPreview(fourth, new AbortController().signal); }
  finally { mock.mock.restore(); }
  assert.deepEqual(calls, [`https://raw.githubusercontent.com/owner/repo/${fork}/old/d.stl`, `https://raw.githubusercontent.com/owner/repo/${tip}/new/d.stl`]);
  const old = parsePreview(previewParams({ ...preview, files: preview.files.slice(0, 3) }));
  assert.equal(old.files.length, 3); // a link that names three pairs keeps them
  assert.deepEqual(old.files, preview.files.slice(0, 3));
  const small = (await find(t, json(pull), json(diff(edit("a.stl"), edit("b.stl"), edit("c.stl"))))).preview;
  assert.equal(previewParams(small).getAll("old").length, 3);
  const allFour = (await find(t, json(pull), json(diff(edit("a.stl"),edit("b.stl"),edit("c.stl"), edit("d.stl"))))).preview;
  assert.equal(allFour.total, undefined);
  assert.equal(previewParams({ ...allFour,index:3 }).get("total"), "4");
});

test("mixed, drawing-only and cut off lists keep every pair and pin the selected one", async t => {
  const mixed = (await find(t, json(pull), json(diff(edit("a.urdf"),edit("b.dxf"),edit("c.obj"),edit("d.stl"),edit("e.step"))))).preview;
  assert.equal(mixed.index,2); assert.equal(mixed.files.length,5);
  assert.equal(new URL(previewHref(mixed),"https://compair.test").pathname,"/studio/");
  assert.equal(new URL(previewHref({...mixed,index:0}),"https://compair.test").pathname,"/compare/");
  assert.equal(pairPreview(mixed),false);
  assert.equal(pairPreview({...mixed,index:0}),true);
  const modelLink=new URL(studioPreviewHref(mixed),"https://compair.test");
  const robotLink=new URL(studioPreviewHref({...mixed,index:0}),"https://compair.test");
  assert.equal(modelLink.pathname,"/studio/");
  assert.equal(modelLink.searchParams.has("review"),false);
  assert.equal(robotLink.pathname,"/studio/");
  assert.equal(robotLink.searchParams.get("review"),"pair");
  assert.deepEqual(parsePreview(new URLSearchParams(robotLink.hash.slice(1))).files,[{old:"a.urdf",next:"a.urdf"}]);
  const smallMixed=(await find(t, json(pull), json(diff(edit("a.obj"),edit("b.urdf"),edit("c.dxf"))))).preview;
  assert.equal(pairPreview(smallMixed),true);
  const smallLink=new URL(studioPreviewHref(smallMixed),"https://compair.test");
  assert.equal(smallLink.searchParams.get("review"),"pair");
  assert.equal(parsePreview(new URLSearchParams(smallLink.hash.slice(1))).files.length,3);
  const drawings = [edit("a.urdf"),edit("b.dxf"),edit("c.urdf"),edit("d.dxf")];
  const drawn = (await find(t, json(pull), json(diff(...drawings)))).preview;
  assert.deepEqual(drawn.files.map(f => f.next), ["a.urdf", "b.dxf", "c.urdf", "d.dxf"]);
  assert.equal(drawn.index, 0);
  assert.equal(drawn.total, undefined);
  const fourth = { ...drawn, index: 3 }, fourthLink = new URL(studioPreviewHref(fourth), "https://compair.test");
  assert.equal(fourthLink.searchParams.get("review"), "pair");
  assert.deepEqual(parsePreview(new URLSearchParams(fourthLink.hash.slice(1))).files, [{ old: "d.dxf", next: "d.dxf" }]);
  const calls = [];
  const mock = t.mock.method(globalThis, "fetch", async url => { calls.push(url); return new Response("0"); });
  try { await fetchPreview(fourth, new AbortController().signal); }
  finally { mock.mock.restore(); }
  assert.deepEqual(calls, [fork, tip].map(sha => `https://raw.githubusercontent.com/owner/repo/${sha}/d.dxf`));
  const many = (await find(t, json(pull), json(diff(...Array.from({length:301},(_,i)=>edit(`part-${i}.stl`)))))).preview;
  assert.equal(many.files.length,300); assert.equal(many.total,"300+");
  assert.match(many.note,/GitHub lists only the first 300 changed files/);
  const pin=parsePreview(previewParams({...many,index:299}));
  assert.equal(pin.total,"300+"); assert.equal(pin.index,0); assert.equal(pin.files[0].next,"part-299.stl");
  assert.throws(()=>parsePreview(new URLSearchParams([...previewParams(pin),...[1,2,3].flatMap(i=>[["old",`${i}.stl`],["new",`${i}.stl`]])])),/Invalid GitHub preview/);
});
