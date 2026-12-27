// Modify only a disposable checkout of the exact #350 guard revision.
// Reuse its original full regression suite on the supplied importer.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const [test] = process.argv.slice(2);
const source = readFileSync(test,"utf8");
const anchor = 'const reader = async () => kernel ??= await require("occt-import-js")();';
assert.equal(source.split(anchor).length,2,"unexpected pinned guard test source");
writeFileSync(test, source.replace(anchor, `const reader = async () => {
  if (!kernel) {
    kernel = await require(process.env.PROBE_MODULE)();
    if (process.env.PROBE_OPT_IN === "1") {
      for (const method of ["ReadStepFile", "ReadIgesFile", "ReadBrepFile"]) {
        const read = kernel[method];
        kernel[method] = (bytes, opts) => read(bytes, {...opts, sourceBounds:true});
      }
    }
  }
  return kernel;
};`));
