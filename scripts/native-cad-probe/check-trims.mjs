// Report both source and render validity independently. A valid reported
// solid is NOT proof that the importer preserved the source trim.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const [modulePath, fixtures, oraclePath, output, mode] = process.argv.slice(2);
if (!modulePath || !fixtures || !oraclePath || !output || (mode && mode !== "--stock")) throw Error("Invalid arguments");
const stock = mode === "--stock";
const cad = await createRequire(import.meta.url)(resolve(modulePath))();
const { cases, epsilon } = JSON.parse(readFileSync(oraclePath));
const opts = { linearUnit: "millimeter", linearDeflectionType: "absolute_value", linearDeflection: .1, angularDeflection: .5 };
const rows = [];
for (const c of cases) {
  const bytes = new Uint8Array(readFileSync(resolve(fixtures, c.file)));
  const plain = cad.ReadStepFile(bytes, opts), probe = cad.ReadStepFile(bytes, {...opts, sourceBounds:true});
  assert.ok(plain.success && probe.success && probe.meshes.length === 1, c.file);
  assert.deepEqual(probe.root, plain.root);
  assert.deepEqual(probe.meshes.map(({native_bounds,...m})=>m), plain.meshes);
  const mesh = probe.meshes[0], p = mesh.attributes.position.array;
  const bounds = [Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
  for (const i of mesh.index.array) for (let j=0; j<3; j++) {
    assert.ok(Number.isFinite(p[3*i+j]));
    bounds[j] = Math.min(bounds[j],p[3*i+j]); bounds[j+3]=Math.max(bounds[j+3],p[3*i+j]);
  }
  const exceeds = Math.max(0,...bounds.slice(0,3).map((v,i)=>c.expected[i]-v),...bounds.slice(3).map((v,i)=>v-c.expected[i+3]));
  const ev = mesh.native_bounds ?? null;
  const sourceError = ev?.status === "measured" ? Math.max(...ev.bounds.map((v,i)=>Math.abs(v-c.expected[i]))) : null;
  rows.push({file:c.file,knownWrongRender:c.knownWrongRender,expected:c.expected,meshBounds:bounds,outsideNativeExtent:exceeds,
    native:ev,sourceError});
  writeFileSync(output,JSON.stringify({mode:stock?"stock":"patched",rows},null,2)+"\n");
  if (stock) assert.equal(ev,null);
  if (!c.knownWrongRender) {
    assert.ok(exceeds < .001, c.file + ": ordinary spherical trim must stay inside true bounds");
    if (!stock) assert.ok(sourceError !== null && sourceError < epsilon, c.file + ": native trim bound");
  }
  // The known wrong-side cases are deliberately kept as diagnostics rather
  // than interpreted as successful measurements. The pinned source guard
  // must refuse them separately on BOTH stock and patched importer paths.
  console.log(c.file, "outside-native", exceeds, "native-error", sourceError, "status", ev?.status ?? "stock");
}
