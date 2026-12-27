// Exercise real assembly placements and repeated part occurrences in the
// existing controlled fixtures. Use an independently unique mesh-bounds
// correspondence only to test the annotation, never to pair production parts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const [modulePath, repo, oraclePath, reportPath, mode] = process.argv.slice(2);
if (!modulePath || !repo || !oraclePath || !reportPath || (mode && mode !== "--stock")) {
  throw new Error("Usage: node check-assemblies.mjs <importer.js> <repo> <oracle.json> <report.json> [--stock]");
}
const stock = mode === "--stock";
const cad = await createRequire(import.meta.url)(resolve(modulePath))();
const { cases, epsilon } = JSON.parse(readFileSync(oraclePath, "utf8"));
assert.ok(cases.length && Number.isFinite(epsilon) && epsilon > 0);
const options = { linearUnit: "millimeter", linearDeflectionType: "absolute_value",
  linearDeflection: 0.1, angularDeflection: 0.5 };
// This broad diagnostic window only identifies unique independent test
// correspondences. It is NOT an accuracy threshold or production tolerance.
const matchWindow = 0.12;

function meshBounds(mesh) {
  const p = mesh.attributes.position.array;
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  assert.ok(mesh.index.array.length > 0);
  for (const i of mesh.index.array) for (let a = 0; a < 3; a++) {
    const x = p[3 * i + a];
    assert.ok(Number.isFinite(x), "non-finite render coordinate");
    b[a] = Math.min(b[a], x);
    b[a + 3] = Math.max(b[a + 3], x);
  }
  return b;
}
function distance(a, b) {
  return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
}

const rows = [];
for (const { file, solids } of cases) {
  const bytes = new Uint8Array(readFileSync(resolve(repo, file)));
  const start = performance.now();
  const plain = cad.ReadStepFile(bytes, options);
  const plainMs = performance.now() - start;
  const probeStart = performance.now();
  const probe = cad.ReadStepFile(bytes, { ...options, sourceBounds: true });
  const probeMs = performance.now() - probeStart;
  assert.ok(plain.success && probe.success, file);
  assert.equal(probe.meshes.length, solids.length, file + ": solid occurrence coverage");
  assert.deepEqual(probe.root, plain.root, file + ": hierarchy unchanged");
  assert.ok(plain.meshes.every(m => !("native_bounds" in m)), file + ": opt-in only");
  assert.deepEqual(probe.meshes.map(({ native_bounds, ...m }) => m), plain.meshes,
    file + ": rendering unchanged");

  const used = new Set();
  const measured = probe.meshes.map(mesh => {
    const bounds = meshBounds(mesh);
    const candidates = solids.map((s, i) => ({ i, distance: distance(bounds, s.bounds) }))
      .filter(c => c.distance <= matchWindow);
    // Fail closed: equal or overlapping bounds cannot uniquely validate
    // source identity with this harness. Never arbitrarily assign a candidate.
    assert.equal(candidates.length, 1, file + ": unique independent source correspondence");
    const { i, distance: meshError } = candidates[0];
    assert.ok(!used.has(i), file + ": one-to-one occurrence coverage");
    used.add(i);
    if (stock) {
      assert.ok(!("native_bounds" in mesh), file + ": stock negative control");
      return { meshError, nativeError: null };
    }
    const evidence = mesh.native_bounds;
    assert.equal(evidence?.status, "measured", file + ": native probe result");
    assert.ok(Array.isArray(evidence.bounds) && evidence.bounds.length === 6 &&
      evidence.bounds.every(Number.isFinite), file + ": finite native bounds");
    assert.ok(Number.isFinite(evidence.maxEntityTolerance) && evidence.maxEntityTolerance >= 0, file);
    assert.ok(Number.isSafeInteger(evidence.topologyOccurrences) && evidence.topologyOccurrences > 0, file);
    const nativeError = distance(evidence.bounds, solids[i].bounds);
    assert.ok(nativeError < epsilon, file + ": native occurrence bounds match oracle");
    return { meshError, nativeError };
  });
  assert.equal(used.size, solids.length, file);
  const row = {
    file, occurrences: solids.length, plainMs, probeMs,
    maxMeshError: Math.max(...measured.map(m => m.meshError)),
    maxNativeError: stock ? null : Math.max(...measured.map(m => m.nativeError)),
    // Exact cross-build fingerprint is diagnostic; different compiler output
    // can change floating-point coordinates. Within-build equality is required.
    defaultGeometrySha256: createHash("sha256").update(JSON.stringify({ root: plain.root, meshes: plain.meshes })).digest("hex"),
  };
  rows.push(row);
  writeFileSync(reportPath, JSON.stringify({ mode: stock ? "stock-negative-control" : "native-probe", rows }, null, 2) + "\n");
  console.log(file, row.occurrences, row.maxMeshError, row.maxNativeError);
}
console.log(rows.length, "assembly files,", rows.reduce((n, r) => n + r.occurrences, 0), "solid occurrences");
