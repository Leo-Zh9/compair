import assert from "node:assert/strict";
import { test } from "node:test";
import { batchMeshScope, CompletedBatchMeshes } from "../src/components/studio/batchMeshes.ts";

const mesh = () => ({ positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]), index: new Uint16Array([0,1,2]), changedFaces: new Uint8Array(32), changedCuts: new Float32Array([0,1,.25,.75,0,0,1,1]) });
const scene = meshes => ({ meshes, registration: null, pairs: [[0,0]], base: [{ g: 0, id: "old" }], head: [{ g: 0, id: "new" }] });
const settings = { base: "mm", head: "mm", tolerance: .15, precision: "auto" };
const report = { error_bounds: { precisionTier: "ultra", tessellationDeflectionMm: .01, significanceThresholdMm: .15 } };
const scope = batchMeshScope("a.step", "b.step", settings, report);

test("only completed prior scenes share exact matching payloads, never distinct slots within one scene", () => {
  const pool = new CompletedBatchMeshes(), a = mesh(), b = mesh();
  const first = scene([a,b,a]);
  assert.equal(pool.reuse(first, scope), first);
  assert.notEqual(first.meshes[0], first.meshes[1]);
  const c = mesh(), d = mesh(), next = scene([c,d,c]);
  const reused = pool.reuse(next, scope);
  assert.equal(reused.meshes[0], reused.meshes[2]);
  assert.notEqual(reused.meshes[0], reused.meshes[1]);
  assert.deepEqual(new Set(reused.meshes), new Set([a,b]));
  assert.equal(reused.base, next.base);
  assert.equal(reused.head, next.head);
  assert.equal(reused.pairs, next.pairs);
  assert.equal(next.meshes[0], c, "new input and prior scene are not mutated");
  // A pre-shared earlier object must not be used by another distinct incoming slot.
  const mixed = pool.reuse(scene([mesh(),a,b]), scope);
  assert.equal(new Set(mixed.meshes).size, 3);
});

test("matching lengths and sampled bytes are not equality; index type, exact bits, marks and lazy cuts matter", () => {
  const pool = new CompletedBatchMeshes(), original = mesh();
  pool.reuse(scene([original]), scope);
  const changed = mesh(); changed.changedFaces[3] = 1; // outside the candidate key sample positions
  assert.equal(pool.reuse(scene([changed]), scope).meshes[0], changed);
  const differentIndex = mesh(); differentIndex.index = new Uint32Array([0,1,2]);
  assert.equal(pool.reuse(scene([differentIndex]), scope).meshes[0], differentIndex);
  const differentBits = mesh(); differentBits.positions[0] = -0;
  assert.equal(pool.reuse(scene([differentBits]), scope).meshes[0], differentBits);
  const differentCuts = mesh(); differentCuts.changedCuts[2] = .5;
  assert.equal(pool.reuse(scene([differentCuts]), scope).meshes[0], differentCuts);
  const noMarks = mesh(); delete noMarks.changedFaces;
  assert.equal(pool.reuse(scene([noMarks]), scope).meshes[0], noMarks);
  const lazy = { ...mesh(), outline: () => ({ changedFaces: new Uint8Array() }) };
  assert.equal(pool.reuse(scene([lazy]), scope).meshes[0], lazy);
  assert.equal(pool.reuse(scene([mesh()]), scope).meshes[0], original);
});

test("scope separates requested units, threshold, format and effective tessellation", () => {
  const pool = new CompletedBatchMeshes(), original = mesh();
  pool.reuse(scene([original]), scope);
  const different = [
    batchMeshScope("a.step", "b.step", { ...settings, head: "in" }, report),
    batchMeshScope("a.step", "b.step", { ...settings, tolerance: .2 }, report),
    batchMeshScope("a.step", "b.step", { ...settings, precision: "high" }, report),
    batchMeshScope("a.stp", "b.step", settings, report),
    batchMeshScope("a.step", "b.step", settings, { error_bounds: { ...report.error_bounds, precisionTier: "high", tessellationDeflectionMm: .02 } }),
    batchMeshScope("a.step", "b.step", settings, { error_bounds: { tessellationDeflectionMm: .01 } }),
  ];
  assert.equal(different.at(-1), null);
  for (const key of different) {
    assert.notEqual(key, scope);
    const fresh = mesh();
    assert.equal(pool.reuse(scene([fresh]), key).meshes[0], fresh);
  }
  const generic = batchMeshScope("a.obj", "b.obj", settings, {});
  assert.ok(generic);
  const m = mesh(); pool.reuse(scene([m]), generic);
  assert.equal(pool.reuse(scene([mesh()]), generic).meshes[0], m);
});
