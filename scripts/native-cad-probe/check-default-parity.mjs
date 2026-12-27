// Cross-build regression: normal (opt-out) output on the pinned npm package
// vs the independently rebuilt binary. No topology/order change is accepted
// here. Small floating point differences are allowed, and reported.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, resolve, join } from "node:path";

const [stockPath, patchedPath, fixtures, repo, assemblyOracle, output] = process.argv.slice(2);
if (!output) throw Error("Usage: node check-default-parity.mjs <stock.js> <patched.js> <fixtures> <repo> <assembly oracle> <output>");
const require = createRequire(import.meta.url);
const [stock, patched] = await Promise.all([require(resolve(stockPath))(), require(resolve(patchedPath))()]);
const options = { linearUnit: "millimeter", linearDeflectionType: "absolute_value", linearDeflection: 0.1, angularDeflection: 0.5 };
const nativeCases = JSON.parse(readFileSync(join(fixtures, "oracle.json"))).cases;
const assemblyCases = JSON.parse(readFileSync(assemblyOracle)).cases;
const rows = [];
const errors = [];
for (const [dir, c] of [...nativeCases.map(c=>[fixtures,c]), ...assemblyCases.map(c=>[repo,c])]) {
  const row = { file:c.file, meshes:0, maxPositionDelta:0, maxNormalDelta:0 };
  try {
    const data = new Uint8Array(readFileSync(resolve(dir,c.file)));
    const method = ({".brep":"ReadBrepFile",".step":"ReadStepFile",".iges":"ReadIgesFile"})[extname(c.file)];
    const a = stock[method](data,options), b = patched[method](data,options);
    assert.ok(a.success && b.success,"successful import in both builds");
    assert.deepEqual(b.root,a.root,"hierarchy");
    assert.equal(b.meshes.length,a.meshes.length,"mesh coverage");
    row.meshes=a.meshes.length;
    for (let i=0;i<a.meshes.length;i++) {
      const {attributes:atA,index:ixA,...metaA}=a.meshes[i];
      const {attributes:atB,index:ixB,...metaB}=b.meshes[i];
      assert.deepEqual(metaA,metaB,"metadata / face ranges");
      assert.deepEqual(ixA,ixB,"triangle indices");
      assert.deepEqual(Object.keys(atB).sort(),Object.keys(atA).sort(),"vertex attributes");
      for (const key of Object.keys(atA)) {
        const {array:arrA,...propsA}=atA[key], {array:arrB,...propsB}=atB[key];
        assert.deepEqual(propsA,propsB,key+" properties");
        assert.equal(arrA.length,arrB.length,key+" length");
        for (let j=0;j<arrA.length;j++) {
          assert.ok(Number.isFinite(arrA[j]) && Number.isFinite(arrB[j]),key+" finite");
          const delta=Math.abs(arrA[j]-arrB[j]);
          if(key==="position") row.maxPositionDelta=Math.max(row.maxPositionDelta,delta);
          else if(key==="normal") row.maxNormalDelta=Math.max(row.maxNormalDelta,delta);
          assert.ok(delta <= 1e-7+Math.abs(arrA[j])*1e-12,key+" coordinate delta "+delta);
        }
      }
    }
  } catch (err) {
    row.error=String(err).slice(0,500);
    errors.push(row.file);
  }
  rows.push(row);
  writeFileSync(output,JSON.stringify({rows,errors},null,2)+"\n");
  console.log(row.file,row.meshes,row.maxPositionDelta,row.maxNormalDelta,row.error??"ok");
}
assert.equal(errors.length,0,"cross-build regressions: "+errors.join(", "));
