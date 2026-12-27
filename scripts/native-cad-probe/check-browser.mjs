// Serve only known test files from a loopback server. Do not alter or publish
// any deployed site assets. Test both actual parse worker and direct WASM.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [moduleFile, repoPath, fixturePath, reportFile, mode] = process.argv.slice(2);
if (!moduleFile || !repoPath || !fixturePath || !reportFile || (mode && mode !== "--stock"))
  throw Error("Usage: node check-browser.mjs <importer.js> <repo> <oracle fixtures> <report.json> [--stock]");
const stock = mode === "--stock", repo = resolve(repoPath), moduleDir = dirname(resolve(moduleFile));
const deps = process.env.PROBE_SITE_DEPS || join(repo, "site");
const require = createRequire(join(resolve(deps), "package.json"));
const { chromium } = require("playwright");
const { build } = require("esbuild");
const { outputFiles: [bundle] } = await build({
  entryPoints: [join(repo, "site/scripts/parse-worker.ts")],
  nodePaths: [join(resolve(deps), "node_modules")],
  bundle: true, minify: true, write: false, platform: "browser", format: "iife", target: "es2022",
});
const fixtureNames = ["clip-0.16.step", "clip-0.16.iges", "clip-0.16.brep", "open-face.brep"];
const assembly = "assembly.step", resource = "resource.step";
const oracle = JSON.parse(readFileSync(join(fixturePath, "oracle.json"), "utf8"));
const files = new Map([
  ["/", ["text/html", Buffer.from("<!doctype html><title>CAD worker diagnostic</title>")]],
  ["/vendor/occt-import-js.js", ["text/javascript", readFileSync(join(moduleDir, "occt-import-js.js"))]],
  ["/vendor/occt-import-js.wasm", ["application/wasm", readFileSync(join(moduleDir, "occt-import-js.wasm"))]],
  ["/vendor/parse-worker.js", ["text/javascript", bundle.contents]],
  ["/probe-worker.js", ["text/javascript", readFileSync(new URL("./browser-probe-worker.js", import.meta.url))]],
  // Test-only adapter: enable the annotation inside the real product parse
  // worker, whose existing memory/refusal path must still work. No change to
  // site code, and no consumer result uses this experimental annotation.
  ["/opt-in-worker.js", ["text/javascript", Buffer.from(`
    importScripts("/vendor/occt-import-js.js");
    const makeKernel = self.occtimportjs;
    self.occtimportjs = async opts => {
      const api = await makeKernel(opts);
      for (const method of ["ReadStepFile", "ReadIgesFile", "ReadBrepFile"]) {
        const read = api[method];
        api[method] = (bytes, params) => read(bytes, { ...params, sourceBounds: true });
      }
      return api;
    };
    importScripts("/vendor/parse-worker.js");
  `)]],
  ...[...fixtureNames, resource].map(name => ["/fixture/" + name, ["application/octet-stream", readFileSync(join(fixturePath, name))]]),
  ["/fixture/" + assembly, ["application/octet-stream", readFileSync(join(repo, "fixtures/controlled/c01_reexport_same/base.step"))]],
]);
const server = createServer((req, res) => {
  const entry = files.get(req.url);
  if (!entry) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "Content-Type": entry[0], "Cache-Control": "no-store" });
  res.end(entry[1]);
});
await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
const url = "http://127.0.0.1:" + server.address().port;
const rows = [];
const report = { mode: stock ? "stock-negative-control" : "patched", rows };
const save = () => writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
let browser;
try {
  browser = await chromium.launch({ headless: true,
    ...(process.env.PROBE_CHROMIUM && { executablePath: process.env.PROBE_CHROMIUM }),
    args: ["--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  await page.goto(url);

  // The page owns termination and deadlines. The worker never controls its
  // own deadline, because a synchronous kernel operation cannot be preempted.
  const probe = (name, repeat = 0) => page.evaluate(async ({ name, repeat }) => {
    const bytes = new Uint8Array(await (await fetch("/fixture/" + name)).arrayBuffer());
    return new Promise((resolve, reject) => {
      const worker = new Worker("/probe-worker.js");
      let done = false;
      const finish = (error, value) => { if (done) return; done = true; clearTimeout(timer); worker.terminate(); error ? reject(error) : resolve(value); };
      const timer = setTimeout(() => finish(Error("probe deadline exceeded")), 90000);
      worker.onerror = e => finish(Error(e.message));
      worker.onmessage = ({ data }) => {
        if (data.error) return finish(Error(data.error));
        if (data.started && repeat) {
          const start = performance.now();
          // Parent remains responsive while the worker is performing a
          // synchronous loop. Terminate from the parent, then recover below.
          return setTimeout(() => finish(null, { cancelled: true, cancelAfterMs: performance.now() - start }), 10);
        }
        if (data.completedLoop) return finish(Error("worker finished before cancellation"));
        if (data.report) finish(null, data.report);
      };
      worker.postMessage({ name, bytes, repeat }, [bytes.buffer]);
    });
  }, { name, repeat });

  for (const name of [...fixtureNames, assembly, resource]) {
    const row = await probe(name);
    assert.ok(row.displayUnchanged && row.defaultOptInOnly, name + ": rendering/opt-in parity");
    if (stock) assert.ok(row.evidence.every(v => v === null), name);
    else if (name === "open-face.brep") {
      assert.ok(row.evidence.length && row.evidence.every(v => v?.status === "unsupported" && !("bounds" in v)));
    } else if (name !== assembly && name !== resource) {
      const expected = oracle.cases.find(c => c.file === name).expectedBounds[0];
      assert.equal(row.evidence.length, 1);
      const ev = row.evidence[0];
      assert.equal(ev?.status, "measured");
      assert.ok(ev.bounds.length === 6 && ev.bounds.every((v, i) => Number.isFinite(v) && Math.abs(v - expected[i]) < oracle.epsilon));
    } else {
      assert.equal(row.evidence.length, name === assembly ? 45 : 512);
      assert.ok(row.evidence.every(v => v?.status === "measured"));
      if (name === resource) {
        const seen = new Set();
        for (const ev of row.evidence) {
          const [x0,y0,z0,x1,y1,z1] = ev.bounds;
          const col = Math.round((x0+x1)/300), line = Math.round((y0+y1)/300);
          const i = line*32+col, radius = 40+i*.01;
          assert.ok(i >= 0 && i < 512 && col >= 0 && col < 32 && !seen.has(i), "unique resource occurrence");
          seen.add(i);
          const expected = [col*150-radius, line*150-radius, 0, col*150+radius, line*150+radius, 10+i*.005];
          assert.ok(ev.bounds.every((v,j) => Math.abs(v-expected[j]) < oracle.epsilon), "resource source bound");
        }
      }
    }
    assert.ok(row.initialHeap > 0 && row.plainHeap >= row.initialHeap && row.probeHeap >= row.plainHeap);
    rows.push(row); save();
    console.log(name, "browser verified", row.evidence.length, "heap", row.initialHeap, row.plainHeap, row.probeHeap);
  }

  const parse = (name, optIn, budget) => page.evaluate(async ({ name, optIn, budget }) => {
    const bytes = new Uint8Array(await (await fetch("/fixture/" + name)).arrayBuffer());
    const kernel = await WebAssembly.compileStreaming(fetch("/vendor/occt-import-js.wasm"));
    return new Promise((resolve, reject) => {
      const worker = new Worker(optIn ? "/opt-in-worker.js" : "/vendor/parse-worker.js");
      const finish = (error, result) => { clearTimeout(timer); worker.terminate(); error ? reject(error) : resolve(result); };
      const timer = setTimeout(() => finish(Error("parse deadline exceeded")), 90000);
      worker.onerror = e => finish(Error(e.message));
      worker.onmessage = ({ data }) => {
        if (data.parsed) return finish(null, { parts: data.parsed.parts.length });
        if (data.over) return finish(null, { over: data.over });
        if (data.error) return finish(null, { error: data.error });
      };
      worker.postMessage({ file: { name, bytes }, unit: "mm", vendor: "/vendor/", kernel,
        ...(budget !== null && { limit: { bytes: budget, said: ["probe memory cap", "probe memory cap"] } }) }, [bytes.buffer]);
    });
  }, { name, optIn, budget });

  const plainParse = await parse(assembly, false, null);
  const optInParse = await parse(assembly, true, null);
  assert.deepEqual(plainParse, { parts: 45 });
  assert.deepEqual(optInParse, plainParse, "real worker remains compatible");
  report.actualParseWorker = { plainParse, optInParse };
  const measuredResource = rows.find(row => row.name === resource);
  assert.ok(measuredResource.plainHeap > measuredResource.initialHeap, "fixture must exercise real WASM growth");
  const cap = await parse(resource, true, measuredResource.initialHeap);
  assert.deepEqual(cap, { over: "probe memory cap" }, "actual worker must reject memory growth rather than return partial geometry");
  report.memoryRefusal = { limitBytes: measuredResource.initialHeap, ...cap };
  report.cancellation = await probe(assembly, 10000);
  assert.equal(report.cancellation.cancelled, true);
  const recovery = await probe(fixtureNames[0]);
  assert.ok(recovery.displayUnchanged);
  report.recovery = "fresh worker parsed the fixture successfully";
  save();
  console.log("Actual parse worker, real growth refusal, synchronous cancellation/recovery verified");
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
