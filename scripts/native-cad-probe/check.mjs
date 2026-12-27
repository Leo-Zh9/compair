// Run after building the experimental WASM. --stock is a negative-control
// measurement on the unmodified importer, not a successful native probe.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, join, extname } from "node:path";

const [modulePath, fixtureDirectory, outputPath, mode] = process.argv.slice(2);
if (!modulePath || !fixtureDirectory || !outputPath || (mode && mode !== "--stock")) {
  throw new Error("Usage: node check.mjs <occt-import-js.js> <fixtures> <results.json> [--stock]");
}
const stock = mode === "--stock";
const require = createRequire(import.meta.url);
const cad = await require(resolve(modulePath))();
const root = resolve(fixtureDirectory);
const { cases, epsilon } = JSON.parse(readFileSync(join(root, "oracle.json"), "utf8"));
const options = { linearUnit: "millimeter", linearDeflectionType: "absolute_value",
  linearDeflection: 0.1, angularDeflection: 0.5 };
const method = { ".step": "ReadStepFile", ".iges": "ReadIgesFile", ".brep": "ReadBrepFile" };
const rows = [];
const meshBounds = ({ attributes: { position: { array: positions } }, index: { array: indices } }) => {
  const limits = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const index of indices) {
    for (let axis = 0; axis < 3; axis++) {
      const x = positions[index * 3 + axis];
      assert.ok(Number.isFinite(x), "finite mesh coordinate");
      limits[axis] = Math.min(limits[axis], x);
      limits[axis + 3] = Math.max(limits[axis + 3], x);
    }
  }
  return limits;
};
const absError = (actual, expected) => Math.max(...actual.map((n, i) => Math.abs(n - expected[i])));

for (const { file, expectedBounds } of cases) {
  const bytes = new Uint8Array(readFileSync(join(root, file)));
  const read = (extra) => cad[method[extname(file)]](bytes, { ...options, ...extra });
  const start = performance.now();
  const plain = read({});
  const plainMs = performance.now() - start;
  assert.equal(plain.success, true, file);
  assert.ok(plain.meshes.length > 0, file);
  const before = performance.now();
  const probed = read({ sourceBounds: true });
  const probeMs = performance.now() - before;
  assert.equal(probed.success, true, file);
  assert.deepEqual(probed.root, plain.root, "probe must not change hierarchy");
  assert.deepEqual(probed.meshes.map(({ native_bounds, ...m }) => m), plain.meshes,
    "probe must not change the visualization");
  assert.ok(plain.meshes.every(m => !("native_bounds" in m)), "default import must remain unchanged");

  const meshes = probed.meshes.map(mesh => ({
    meshBounds: meshBounds(mesh),
    native: mesh.native_bounds ?? null,
    triangles: mesh.index.array.length / 3,
  })).sort((a,b) => a.meshBounds[0] - b.meshBounds[0]);
  const row = { file, plainMs, probeMs, expectedBounds, meshes };
  if (stock) {
    assert.ok(meshes.every(m => m.native === null), "stock importer unexpectedly exposes probe");
  } else if (expectedBounds.length === 0) {
    assert.ok(meshes.every(m => m.native?.status === "unsupported" && !("bounds" in m.native)), file);
  } else {
    assert.equal(meshes.length, expectedBounds.length, "source/mesh scope must agree: " + file);
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i], native = m.native;
      assert.equal(native?.status, "measured", file);
      assert.ok(Array.isArray(native.bounds) && native.bounds.length === 6 && native.bounds.every(Number.isFinite), file);
      assert.ok(Number.isFinite(native.maxEntityTolerance) && native.maxEntityTolerance >= 0, file);
      assert.ok(Number.isSafeInteger(native.topologyOccurrences) && native.topologyOccurrences > 0, file);
      assert.ok(absError(native.bounds, expectedBounds[i]) < epsilon, file + " source extent error");
      m.nativeError = absError(native.bounds, expectedBounds[i]);
      m.meshError = absError(m.meshBounds, expectedBounds[i]);
    }
  }
  rows.push(row);
  writeFileSync(resolve(outputPath), JSON.stringify({ mode: stock ? "stock-negative-control" : "native-probe", rows }, null, 2) + "\n");
  console.log(file, stock ? "stock" : "verified", "meshes", meshes.length);
}
// Signed placed-coordinate extent changes, not a shape-equivalence verdict.
// A matching width is not proof of an unchanged surface, and rotation can
// change world-axis dimensions without modifying the underlying solid.
const thresholds = [];
for (const ext of ["brep", "step", "iges"]) {
  const base = rows.find(r => r.file === "cylinder." + ext).meshes[0];
  for (const depth of [0.14, 0.16, 0.18]) {
    const head = rows.find(r => r.file === "clip-" + depth.toFixed(2) + "." + ext).meshes[0];
    const meshMaxXDelta = base.meshBounds[3] - head.meshBounds[3];
    const nativeMaxXDelta = stock ? null : base.native.bounds[3] - head.native.bounds[3];
    if (!stock) {
      assert.ok(Math.abs(nativeMaxXDelta - depth) < epsilon, ext);
      assert.equal(nativeMaxXDelta > .15, depth > .15, "native extent significance: " + ext);
      assert.ok(Math.abs(head.native.bounds[3] - base.native.bounds[3] + depth) < epsilon, "inverse extent");
    }
    thresholds.push({ ext, depth, meshMaxXDelta, nativeMaxXDelta, threshold: .15 });
  }
}
writeFileSync(resolve(outputPath), JSON.stringify({ mode: stock ? "stock-negative-control" : "native-probe", rows, thresholds }, null, 2) + "\n");
console.log(stock ? "Negative control complete; no native measurements asserted." : "Native measurement probe passed", rows.length);
