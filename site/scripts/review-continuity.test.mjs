import assert from "node:assert/strict";
import test from "node:test";
import { compareReviewReceipts, evidenceFingerprint, pinResolvedResource, validReviewReceipt } from "../src/lib/reviewContinuity.ts";

const hex = (n, count = 64) => n.repeat(count);
const commit = n => hex(n, 40);
const pin = (path, n = "a") => ({ path, sha256: hex(n), bytes: 100 });
const closure = (path, n, dependencies = []) => ({ primary: pin(path, n), dependencies, dependencyClosure: "verified" });
const pair = (name, n = "b", evidence = "c", dependencies = []) => ({
  base: closure(name, "a"), head: closure(name, n, dependencies),
  mode: "exact", coverage: "complete", evidenceSha256: hex(evidence),
});
const prior = () => ({
  schema: 1, source: "reviewer-selected", role: "overall", repo: "owner/repo", pr: "12",
  baseCommit: commit("a"), headCommit: commit("b"), engineSha256: hex("d"), scopeSha256: hex("e"), overallEvidenceSha256: hex("3"),
  settings: { base: "mm", head: "mm", tolerance: 0.15, precision: "auto" },
  coverage: "complete",
  pairs: [pair("a.step"), pair("b.step"), pair("c.step")],
});
const next = () => ({ ...prior(), source: "ci", headCommit: commit("c"), overallEvidenceSha256: hex("4"),
  pairs: [pair("a.step"), pair("b.step", "f"), pair("d.step")] });
const lineage = () => ({ repo: "owner/repo", previous: commit("b"), current: commit("c"), status: "ancestor" });
const selected = () => ({ headCommit: prior().headCommit, overallEvidenceSha256: prior().overallEvidenceSha256 });
const compare = (a = prior(), b = next(), c = lineage(), d = selected()) => compareReviewReceipts(a, b, c, d);
const key = path => JSON.stringify([path, path]);

test("only identical ordered exact evidence is retained; changed, added and absent pairs remain visible", () => {
  assert.equal(validReviewReceipt(prior()), true);
  assert.deepEqual(compare(), { status: "verified-lineage", unchangedEvidence: [key("a.step")],
    reviewAgain: [key("b.step"), key("d.step")], absentPrevious: [key("c.step")] });
  assert.equal(Object.hasOwn(compare(), "approvals"), false);
  const renamed = next();
  renamed.pairs = [pair("new.step")];
  assert.deepEqual(compare(prior(), renamed).unchangedEvidence, []);
});

test("same repo, PR, merge base, engine, settings, scope, and independent ancestry are mandatory", () => {
  for (const patch of [
    { repo: "owner/other" }, { pr: "13" }, { baseCommit: commit("e") }, { headCommit: commit("b") },
    { engineSha256: hex("1") }, { scopeSha256: hex("2") }, { coverage: "partial" },
    { settings: { ...prior().settings, tolerance: .02 } },
    { settings: { ...prior().settings, precision: "high" } },
    { settings: { ...prior().settings, head: "in" } }, { role: "follow-up" },
  ]) assert.deepEqual(compare(prior(), { ...next(), ...patch }), { status: "unverified" });
  assert.deepEqual(compare({ ...prior(), source: "ci" }), { status: "unverified" });
  assert.deepEqual(compare({ ...prior(), overallEvidenceSha256: hex("9") }), { status: "unverified" });
  assert.deepEqual(compare(prior(), next(), lineage(), { ...selected(), headCommit: commit("f") }), { status: "unverified" });
  assert.deepEqual(compareReviewReceipts(prior(), next(), lineage(), undefined), { status: "unverified" });
  assert.equal(compare(prior(), { ...next(), overallEvidenceSha256: hex("9") }).status, "verified-lineage");
  for (const patch of [{ status: "not-ancestor" }, { status: "unknown" }, { repo: "other/repo" },
    { previous: commit("f") }, { current: commit("f") }]) {
    assert.deepEqual(compare(prior(), next(), { ...lineage(), ...patch }), { status: "unverified" });
  }
});

test("same names, payload digests or report IDs alone cannot carry modified evidence", () => {
  const old = prior();
  old.pairs = [pair("a.step", "b", "c", [pin("mesh.bin", "9")])];
  for (const changed of [
    pair("a.step", "b", "f", [pin("mesh.bin", "9")]),
    pair("a.step", "b", "c", [pin("mesh.bin", "8")]),
    pair("a.step", "b", "c"),
    { ...old.pairs[0], mode: "approximate" },
    { ...old.pairs[0], head: { ...old.pairs[0].head, primary: { ...old.pairs[0].head.primary, bytes: 101 } } },
  ]) {
    const current = { ...next(), pairs: [changed] };
    assert.deepEqual(compare(old, current).unchangedEvidence, []);
    assert.deepEqual(compare(old, current).reviewAgain, [key("a.step")]);
  }
});

test("strict schema rejects approval fields, incomplete coverage, duplicate or unsorted paths and malformed pins", () => {
  for (const alter of [
    r => r.approval = true,
    r => r.schema = 2,
    r => delete r.overallEvidenceSha256,
    r => r.overallEvidenceSha256 = "bad",
    r => r.pairs[0].accepted = true,
    r => r.pairs[0].coverage = "inconclusive",
    r => r.pairs[0].head.dependencyClosure = "unknown",
    r => r.pairs[0].head.primary.sha256 = "g".repeat(64),
    r => r.pairs[0].head.primary.path = "../unsafe.step",
    r => r.pairs[0].head.primary.path = "a.urdf",
    r => r.pairs[0].head.primary.bytes = 0,
    r => r.pairs[0].head.dependencies = [pin("two.bin"), pin("one.bin")],
    r => r.pairs[0].head.dependencies = [pin("a.step")],
    r => r.pairs[0].head.dependencies = [pin("one.bin"), pin("one.bin")],
    r => r.pairs[0].head.dependencies = Array(1),
    r => Object.defineProperty(r, "approval", { value: true }),
    r => r.pairs.push(r.pairs[0]),
    r => r.pairs.reverse(),
    r => r.headCommit = "0".repeat(40),
    r => r.settings.precision = undefined,
    r => r.settings.tolerance = NaN,
  ]) {
    const receipt = prior(); alter(receipt);
    assert.equal(validReviewReceipt(receipt), false);
  }
});

test("resolved bytes are hashed, with mandatory exact LFS digest and size when supplied", async () => {
  const bytes = new TextEncoder().encode("actual resolved bytes");
  const resolved = await pinResolvedResource("mesh.step", bytes, null);
  assert.equal(resolved.bytes, bytes.length);
  assert.match(resolved.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await pinResolvedResource("mesh.step", bytes, { sha256: resolved.sha256, bytes: bytes.length }), resolved);
  assert.equal(await pinResolvedResource("mesh.step", bytes, { sha256: hex("a"), bytes: bytes.length }), null);
  assert.equal(await pinResolvedResource("mesh.step", bytes, { sha256: resolved.sha256, bytes: 1 }), null);
  assert.equal(await pinResolvedResource("mesh.step", new TextEncoder().encode("version https://git-lfs.github.com/spec/v1\noid sha256:" + resolved.sha256), null), null);
  for (const prefix of [" ", "\n\r\t", "\ufeff", " ".repeat(1024)]) {
    assert.equal(await pinResolvedResource("mesh.step", new TextEncoder().encode(prefix + "version https://git-lfs.github.com/spec/v"), null), null);
  }
  assert.equal(await pinResolvedResource("mesh.step", new TextEncoder().encode("version\t https://git-lfs.github.com/spec/v2"), null), null);
  assert.equal(await pinResolvedResource("mesh.step", new TextEncoder().encode("version" + " ".repeat(1024) + "https://git-lfs.github.com/spec/v"), null), null);
  assert.ok(await pinResolvedResource("mesh.step", new TextEncoder().encode("ISO-10303-21;\n/* version https://git-lfs.github.com/spec/v1 */"), null));
  assert.equal(await pinResolvedResource("mesh.step", bytes, null, null), null);
});

test("canonical evidence digests ignore property order but bind all values, array order and occurrence identity", async () => {
  const a = { changes: [{ x: 2, instance: "first" }, { x: 3, instance: "second" }], coverage: "complete" };
  const digest = await evidenceFingerprint(a);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(await evidenceFingerprint({ coverage: a.coverage, changes: a.changes.map(({ x, instance }) => ({ instance, x })) }), digest);
  assert.notEqual(await evidenceFingerprint({ ...a, changes: [...a.changes].reverse() }), digest);
  assert.notEqual(await evidenceFingerprint({ ...a, changes: [{ ...a.changes[0], instance: "other" }, a.changes[1]] }), digest);
  for (const invalid of [new Date(), { x: undefined }, { x: Infinity }, { x: -0 }, Array(2), { get secret() { throw Error(); } }]) {
    assert.equal(await evidenceFingerprint(invalid), null);
  }
  const cycle = {}; cycle.self = cycle;
  assert.equal(await evidenceFingerprint(cycle), null);
  assert.equal(await evidenceFingerprint("x".repeat(2_000_001)), null);
});
