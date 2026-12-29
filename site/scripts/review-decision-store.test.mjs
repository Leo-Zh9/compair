import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import test from "node:test";
import {
  decisionDigest, decisionScope, hasEarlierDecisions, hasQuarantinedDecisions, hasEarlierFlags, readFlags, readReviewDecisions, writeFlags, writeReviewDecisions,
} from "../src/lib/reviewDecisionStore.ts";

const key = "compair:studio-decisions:v2";
const priorKey = "compair:studio-decisions:v1";
const settings = { base: "mm", head: "mm", tolerance: 0.15, precision: "auto" };
const pin = async (text, extension = "stl") => ({ sha256: await decisionDigest(new TextEncoder().encode(text)), extension });
const local = async () => ({ kind: "local", base: await pin("original bytes"), head: await pin("revised bytes"), settings });
const report = () => ({
  mode: "approximate", coverage: { state: "partial", method: "mesh" }, counts: { geometry_modified: 1, geometry_inconclusive: 1 },
  registration: null, reframed_placements: 0, symmetric_spins: 0, bom: [], geometry_bom: [], impacted_assemblies: [],
  changes: [{ category: "geometry_modified", level: "instance", name: "secret component name",
    occ: { base: [0], head: [0] }, evidence: { max_sample_mm: 0.5 } },
  { category: "geometry_inconclusive", level: "instance", name: "uncertain component",
    occ: { base: [1], head: [1] } }],
  remarks: [{ kind: "left_out", text: "Proprietary faces omitted.", differs: true }],
});
const occurrence = (name, id) => ({ id, name, path: "secret assembly / " + name, def: "secret definition",
  g: id === "0" ? 0 : 1, m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] });
const scene = () => ({ base: [occurrence("secret component", "0"), occurrence("uncertain component", "1")],
  head: [occurrence("secret component", "0"), occurrence("uncertain component", "1")],
  meshes: [], pairs: [[0, 0], [1, 1]], registration: null });
const scope = async (source = undefined, result = report(), view = scene()) =>
  decisionScope(source ?? await local(), result, view);
function memory() {
  const entries = new Map([["compair:local:legacy", "legacy"], ["compair:prefs:v1", '{"theme":"dark"}']]);
  return { entries, getItem: name => entries.get(name) ?? null,
    setItem: (name, value) => entries.set(name, value) };
}

test("input bytes, direction, format and every explicit setting bind a local review", async () => {
  const initial = await local(), original = await scope(initial);
  assert.match(original.key, /^[a-f0-9]{64}$/);
  assert.deepEqual(await scope(await local()), original);
  const mutations = [
    { ...initial, head: await pin("edited bytes") },
    { ...initial, base: initial.head, head: initial.base },
    { ...initial, head: { ...initial.head, extension: "obj" } },
    { ...initial, settings: { ...settings, base: "cm" } },
    { ...initial, settings: { ...settings, head: "in" } },
    { ...initial, settings: { ...settings, tolerance: 0.2 } },
    { ...initial, settings: { ...settings, precision: "high" } },
  ];
  for (const changed of mutations) assert.notEqual((await scope(changed)).key, original.key);
  assert.equal(await scope({ ...initial, settings: { ...settings, precision: undefined } }), null);
  assert.equal(await scope({ ...initial, head: { ...initial.head, extension: "STL" } }), null);
  assert.equal(await scope({ ...initial, head: { ...initial.head, extension: "dxf" } }), null);
});

test("report semantics and referenced occurrence ordering fail closed", async () => {
  const original = await scope(), source = await local();
  const reorderedObjectKeys = Object.fromEntries(Object.entries(report()).reverse());
  assert.equal((await scope(source, reorderedObjectKeys)).key, original.key);
  const altered = [
    r => { r.changes[0].evidence.max_sample_mm = 0.6; },
    r => { r.changes.reverse(); },
    r => { r.coverage.state = "inconclusive"; },
    r => { r.remarks[0].text = "More faces omitted."; },
    r => { r.changes[0].occ.base = [1]; },
  ];
  for (const change of altered) {
    const r = report(); change(r);
    assert.notEqual((await scope(source, r)).key, original.key);
  }
  for (const change of [
    s => { s.head.reverse(); },
    s => { s.head[0].path = "another assembly"; },
    s => { s.head[0].m[3] = 5; },
    s => { s.head[0].g = 1; },
  ]) {
    const s = scene(); change(s);
    assert.notEqual((await scope(source, report(), s)).key, original.key);
  }
  const broken = report(); broken.changes[0].occ.base = [99];
  assert.equal(await scope(source, broken), null);
  const bad = report(); bad.changes[0].evidence.max_sample_mm = Infinity;
  assert.equal(await scope(source, bad), null);
});

test("public revisions and derived examples use distinct complete source pins", async () => {
  const base = { commit: "a".repeat(40), path: "private/base.step" },
    head = { commit: "b".repeat(40), path: "private/head.step" };
  const pr = { kind: "pr", repo: "Owner/Repo", pr: "12", base, head, settings };
  const current = await scope(pr);
  assert.equal((await scope({ ...pr, repo: "owner/repo" })).key, current.key);
  for (const changed of [
    { ...pr, pr: "13" }, { ...pr, repo: "owner/other" }, { ...pr, base: head, head: base },
    { ...pr, head: { ...head, path: "private/other.step" } },
    { ...pr, head: { ...head, commit: "c".repeat(40) } },
  ]) assert.notEqual((await scope(changed)).key, current.key);
  assert.equal(await scope({ ...pr, base: { ...base, commit: "R1" } }), null);
  assert.equal(await scope({ ...pr, head: { ...head, path: "../other.step" } }), null);
  const sample = { kind: "sample", id: "gantry", repo: pr.repo, base, head };
  assert.notEqual((await scope(sample)).key, current.key);
  assert.notEqual((await scope({ ...sample, id: "other" })).key, (await scope(sample)).key);
  assert.equal(await scope({ ...sample, base: { ...base, commit: "R1" } }), null);
  const derived = { kind: "derived", id: "gantry", version: 1, sourceSha256: (await pin("sample assets")).sha256 };
  assert.notEqual((await scope(derived)).key, (await scope(sample)).key);
  assert.notEqual((await scope({ ...derived, version: 2 })).key, (await scope(derived)).key);
  assert.equal(await scope({ ...derived, sourceSha256: "R1" }), null);
});

test("saved content is opaque, changed reviews cannot inherit decisions, and uncertain rows cannot be approved", async () => {
  const store = memory(), source = await local(), original = await scope(source);
  assert.equal(writeReviewDecisions(original, { 0: "accepted", 1: "investigate" }, store), true);
  assert.deepEqual(readReviewDecisions(original, store), { 0: "accepted", 1: "investigate" });
  for (const decisions of [{ 1: "accepted" }, { 2: "investigate" }, { "01": "investigate" },
    { "1e0": "investigate" }, { 0: "unknown" }, JSON.parse('{"__proto__":"investigate"}')])
    assert.equal(writeReviewDecisions(original, decisions, store), false);
  assert.deepEqual(readReviewDecisions(original, store), { 0: "accepted", 1: "investigate" });
  assert.deepEqual(readReviewDecisions(await scope({ ...source, head: await pin("different bytes") }), store), {});
  const raw = store.entries.get(key);
  assert.doesNotMatch(raw, /secret|original bytes|Proprietary|\.stl|tolerance|sha256/);
  assert.deepEqual(Object.keys(JSON.parse(raw).entries[0]), ["key", "decisions"]);
  assert.equal(store.entries.get("compair:local:legacy"), "legacy");
  assert.equal(store.entries.get("compair:prefs:v1"), '{"theme":"dark"}');
  assert.equal(writeReviewDecisions(original, {}, store), true);
  assert.deepEqual(readReviewDecisions(original, store), {});
});

test("corrupt storage, quota failures and missing crypto leave no restored decision", async () => {
  const store = memory(), original = await scope();
  for (const data of ["not JSON",
    JSON.stringify({ version: 0, entries: [] }),
    JSON.stringify({ version: 2, extra: true, entries: [{ key: original.key, decisions: { 0: "accepted" } }] }),
    JSON.stringify({ version: 2, entries: [{ key: original.key, decisions: { "01": "accepted" } }] }),
    JSON.stringify({ version: 2, entries: [{ key: original.key, decisions: { 1: "accepted" } }] }),
    JSON.stringify({ version: 2, entries: [{ key: original.key, decisions: { 9: "investigate" } }] }),
    JSON.stringify({ version: 2, entries: [{ key: original.key, decisions: { 0: "accepted" }, payload: "bad" }] }),
    JSON.stringify({ version: 2, entries: [{ key: original.key, decisions: {} }, { key: original.key, decisions: { 0: "accepted" } }] })]) {
    store.entries.set(key, data);
    assert.deepEqual(readReviewDecisions(original, store), {});
  }
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  const full = { ...store, setItem() { throw new Error("quota"); } };
  assert.deepEqual(readReviewDecisions(original, blocked), {});
  assert.equal(writeReviewDecisions(original, { 0: "accepted" }, blocked), false);
  assert.equal(writeReviewDecisions(original, { 0: "accepted" }, full), false);
  assert.equal(writeReviewDecisions(original, { 0: "accepted" }), false);
  assert.equal(writeReviewDecisions(null, { 0: "accepted" }, store), false);
  assert.equal(await decisionScope(await local(), report(), scene(), null), null);
  assert.equal(await decisionDigest(new Uint8Array([1]), null), null);
  assert.equal(await decisionScope(await local(), report(), scene(), { digest: async () => { throw new Error("unavailable"); } }), null);
});

test("only the newest bounded report entries are retained", async () => {
  const store = memory(), scopes = [];
  for (let index = 0; index < 34; index++) {
    const source = await local();
    const current = await scope({ ...source, head: await pin("revised " + index) });
    scopes.push(current);
    assert.equal(writeReviewDecisions(current, { 0: "accepted" }, store), true);
  }
  assert.equal(JSON.parse(store.entries.get(key)).entries.length, 32);
  assert.deepEqual(readReviewDecisions(scopes[0], store), {});
  assert.deepEqual(readReviewDecisions(scopes[33], store), { 0: "accepted" });
  assert.equal(writeReviewDecisions(scopes[2], { 0: "investigate" }, store), true);
  assert.equal(JSON.parse(store.entries.get(key)).entries[0].key, scopes[2].key);
});

test("the pinned public sample reports have usable semantic identities", async () => {
  const samples = JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url)));
  for (const sample of samples.filter(s => s.source !== "demo")) {
    const read = name => JSON.parse(readFileSync(new URL(`../public/samples/${sample.name}/${name}.json`, import.meta.url)));
    // loadSample supplies exact mode for historical reports without a mode field.
    const report = { mode: "exact", ...read("report") };
    const scene = read("scene");
    const source = { kind: "sample", repo: sample.repo, id: sample.name, base: sample.base, head: sample.head };
    const scope = await decisionScope(source, report, scene);
    assert.ok(scope, sample.name);
    assert.equal(scope.categories.length, report.changes.length);
    assert.equal((await decisionScope(source, report, scene)).key, scope.key);
  }
});

test("the byte cap evicts older reports without dropping individual decisions", () => {
  const store = memory();
  const categories = Array(1025).fill("geometry_modified");
  const decisions = Object.fromEntries(Array.from({ length: 1024 }, (_, index) => [index, "investigate"]));
  const scopes = Array.from({ length: 12 }, (_, index) => ({ key: (index + 1).toString(16).padStart(64, "0"), categories }));
  for (const scope of scopes) assert.equal(writeReviewDecisions(scope, decisions, store), true);
  const raw = store.entries.get(key);
  assert.ok(raw.length <= 128000);
  assert.ok(JSON.parse(raw).entries.length < scopes.length);
  assert.deepEqual(readReviewDecisions(scopes.at(-1), store), decisions);
  assert.deepEqual(readReviewDecisions(scopes[0], store), {});
  assert.equal(writeReviewDecisions(scopes.at(-1), { ...decisions, 1024: "investigate" }, store), false);
  assert.deepEqual(readReviewDecisions(scopes.at(-1), store), decisions);
});

test("mesh process-local counters may change but shared identities and scale may not", async () => {
  const source = await local(), view = scene();
  const definition = (id, hand = "false", scale = 100000) => `${id},${hand},${scale},100000,100000,0,0,0`;
  for (const side of ["base", "head"]) {
    view[side][0].def = definition(42);
    view[side][1].def = definition(43);
  }
  const original = await scope(source, report(), view);
  const reset = structuredClone(view);
  for (const side of ["base", "head"]) {
    reset[side][0].def = definition(101);
    reset[side][1].def = definition(102);
  }
  assert.equal((await scope(source, report(), reset)).key, original.key);
  for (const changed of [definition(103), definition(101, "true"), definition(101, "false", 100001)]) {
    const altered = structuredClone(reset);
    altered.head[0].def = changed;
    assert.notEqual((await scope(source, report(), altered)).key, original.key);
  }
  const cad = scene(), cadChanged = structuredClone(cad);
  cadChanged.head[0].def = "different source definition";
  assert.notEqual((await scope(source, report(), cad)).key, (await scope(source, report(), cadChanged)).key);
});

test("same actual OBJ pair recomputed in one process restores the same review identity", async () => {
  const mesh = (height, name) => ({ name, bytes: new TextEncoder().encode(
    `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
  const sourceFor = async (base, head) => ({ kind: "local",
    base: { sha256: await decisionDigest(base.bytes), extension: "obj" },
    head: { sha256: await decisionDigest(head.bytes), extension: "obj" }, settings });
  const run = async height => {
    const base = mesh(20, "base.obj"), head = mesh(height, "head.obj");
    const { report, scene } = await compare(base, head, occt, settings);
    return scope(await sourceFor(base, head), report, scene);
  };
  const first = await run(24), repeated = await run(24), changed = await run(28);
  assert.ok(first);
  assert.equal(first.key, repeated.key);
  assert.notEqual(first.key, changed.key);
});

test("earlier accepted row numbers cannot approve different changes", async () => {
  // In the earlier URDF reader row 0 could be mass rounding and row 1 the joint limit.
  // The current reader may omit the rounding, leaving the actual joint limit at row 0.
  const old = "compair:local:a:b:mm,mm,0.15:v2";
  const current = report();
  current.changes = [{ ...current.changes[0], category: "property_changed", name: "joint limit" }];
  const s = await scope(undefined, current);
  assert.ok(s);
  const store = memory();
  const original = '{"0":"accepted","1":"investigate"}';
  store.setItem(old, original);
  const before = [...store.entries];
  assert.equal(hasEarlierDecisions(old, store), true);
  assert.deepEqual(readReviewDecisions(s, store), {});
  assert.deepEqual([...store.entries], before, "legacy data is not rewritten or deleted");
  assert.equal(writeReviewDecisions(s, { 0: "investigate" }, store), true);
  assert.equal(hasEarlierDecisions(old, store), true);
  assert.deepEqual(readReviewDecisions(s, store), { 0: "investigate" });
  assert.equal(store.getItem(old), original);
  const earliest = memory();
  earliest.setItem("datum:sample:x:1-2", '{"1":"investigate"}');
  assert.equal(hasEarlierDecisions("compair:sample:x:1-2", earliest), true);
  assert.deepEqual(readReviewDecisions(s, earliest), {});
  assert.equal(earliest.getItem("datum:sample:x:1-2"), '{"1":"investigate"}');
  for (const value of ["{", "[]", '{"0":"maybe"}', "{}"]) {
    const kept = memory();
    kept.setItem(old, value);
    assert.equal(hasEarlierDecisions(old, kept), false);
    assert.equal(kept.getItem(old), value);
    assert.deepEqual(readReviewDecisions(s, kept), {});
  }
  assert.equal(hasEarlierDecisions(old, null), false);
});

test("former report-bound approvals and flags are quarantined regardless of being valid rows", async () => {
  const store = memory(), original = await scope();
  const other = await scope({ ...await local(), head: await pin("unrelated") });
  const poisoned = JSON.stringify({ version: 1, entries: [{ key: original.key, decisions: { 0: "accepted", 1: "investigate" } }] });
  store.setItem(priorKey, poisoned);
  assert.equal(hasQuarantinedDecisions(original, store), true);
  assert.equal(hasQuarantinedDecisions(other, store), false);
  assert.deepEqual(readReviewDecisions(original, store), {});
  assert.equal(writeReviewDecisions(original, { 0: "investigate" }, store), true);
  assert.deepEqual(readReviewDecisions(original, store), { 0: "investigate" });
  assert.equal(JSON.parse(store.getItem(key)).version, 2);
  assert.equal(hasQuarantinedDecisions(original, store), true);
  assert.equal(store.getItem(priorKey), poisoned);
  assert.equal(writeReviewDecisions(original, {}, store), true);
  assert.deepEqual(readReviewDecisions(original, store), {});
  assert.equal(store.getItem(priorKey), poisoned);
  assert.equal(hasQuarantinedDecisions(null, store), false);
  assert.equal(hasQuarantinedDecisions(original, null), false);
});

test("what was flagged in a file is known when it is the base of the next review", () => {
  const store = memory();
  assert.deepEqual(readFlags("abc", store), []);
  writeFlags("abc", ["Arm", "Base"], store);
  assert.deepEqual(readFlags("abc", store), ["Arm", "Base"]);
  store.setItem("datum:check:def", '["Leg",3]');
  assert.equal(hasEarlierFlags("def", store), true);
  assert.deepEqual(readFlags("def", store), []);
  assert.equal(store.getItem("datum:check:def"), '["Leg",3]');
  store.setItem("compair:check:abc", '["Wrong prior row"]');
  assert.equal(hasEarlierFlags("abc", store), true);
  assert.deepEqual(readFlags("abc", store), ["Arm", "Base"]);
  writeFlags("abc", [], store);
  assert.deepEqual(readFlags("abc", store), []);
  assert.equal(store.getItem("compair:check:abc"), '["Wrong prior row"]');
  store.setItem("compair:check:v2:abc", "{");
  assert.deepEqual(readFlags("abc", store), []);
  assert.deepEqual(readFlags("abc", null), []);
  writeFlags("abc", [], null);
});
