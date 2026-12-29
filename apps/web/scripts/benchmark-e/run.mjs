// Benchmark E (docs/evaluation.md): runs the workbench in headless Chrome against a production
// server on 127.0.0.1:3000, one warm-up and RUNS measured runs per variant and workload, each in
// a fresh browser context (cold HTTP cache). Writes results/benchmark-e/raw-<UTC>.json.
//   node apps/web/scripts/benchmark-e/run.mjs
//   python3 apps/web/scripts/benchmark-e/summarize.py results/benchmark-e/raw-<UTC>.json
// The workload paths point at the "bench-e" project (rack L and rack M uploads).
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { writeFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { launch, CDP, openPage } from "./cdp.mjs";

const BASE = "http://127.0.0.1:3000";
const OUT = process.env.OUT ?? new URL("../../../../results/benchmark-e", import.meta.url).pathname;
const RUNS = Number(process.env.RUNS ?? 5);
const SHOTS = process.env.SHOTS ?? `${tmpdir()}/compair-bench-e-shots`;
const WORKLOADS = [
  { name: "L", path: "/p/bench-e/a/2/r/1" },
  { name: "M", path: "/p/bench-e/a/3/r/1" },
].filter((w) => !process.env.ONLY || process.env.ONLY === w.name);
const VARIANTS = ["optimised", "baseline"];

const { proc, version, args } = await launch(9334, process.env.PROFILE ?? `${tmpdir()}/compair-bench-e-profile`);
const cdp = await CDP.connect(version.webSocketDebuggerUrl);

async function one(w, variant, shot) {
  const p = await openPage(cdp);
  const s = p.sessionId;
  try {
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "performance.setResourceTimingBufferSize(100000)" }, s);
    const q = `render=${variant}&tree=expanded&bench=1`;
    await cdp.send("Page.navigate", { url: `${BASE}${w.path}?${q}` }, s);
    let loadMs = null;
    const t0 = Date.now();
    while (loadMs === null) {
      if (Date.now() - t0 > 180000) throw new Error("load timeout");
      await sleep(50);
      loadMs = await cdp.eval(s, "window.__compairBench ? window.__compairBench.loadMs : null").catch(() => null);
    }
    const heapAtLoad = await cdp.eval(s, "performance.memory.usedJSHeapSize");
    const bytes = await cdp.eval(
      s,
      `(() => { const e = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")];
        const sum = (f) => e.reduce((n, x) => n + (x[f] || 0), 0);
        const mesh = e.filter((x) => x.name.includes("/api/meshes/"));
        return { transfer: sum("transferSize"), encoded: sum("encodedBodySize"), decoded: sum("decodedBodySize"), entries: e.length,
          meshRequests: mesh.length, meshTransfer: mesh.reduce((n, x) => n + x.transferSize, 0),
          documentTransfer: performance.getEntriesByType("navigation")[0].transferSize,
          pending: e.filter((x) => x.responseEnd === 0).length }; })()`,
    );
    const state = await cdp.eval(
      s,
      `(() => { const b = window.__compairBench; const d = b.digest(); return { expected: b.expected, drawn: b.drawn, framesAtLoad: b.frames, digestCount: d.length, digest: d.join("\\n"),
        rows: document.querySelectorAll('[role=treeitem]').length, canvas: (() => { const c = document.querySelector('canvas'); return c && [c.width, c.height]; })() }; })()`,
    );
    const digest = createHash("sha256").update(state.digest).digest("hex");
    delete state.digest;
    if (shot) {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" }, s);
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(`${SHOTS}/${w.name}-${variant}.png`, Buffer.from(data, "base64"));
    }
    await cdp.send("HeapProfiler.enable", {}, s);
    await cdp.send("HeapProfiler.collectGarbage", {}, s);
    const heapAfterGc = await cdp.eval(s, "performance.memory.usedJSHeapSize");
    await sleep(1000);
    const r0 = await cdp.eval(s, "window.__compairBench.renderMs");
    const orbit = await cdp.eval(s, "window.__compairBench.orbit(5000)", true);
    const r1 = await cdp.eval(s, "window.__compairBench.renderMs");
    await sleep(1000);
    // Click the first part row in the tree, as a user would.
    const row = await cdp.eval(
      s,
      `(() => { const sc = document.querySelector('[role=tree]').getBoundingClientRect();
        const r = [...document.querySelectorAll('[role=treeitem][data-kind=part]')].find((el) => { const b = el.getBoundingClientRect(); return b.top >= sc.top && b.bottom <= sc.bottom; });
        const b = r.getBoundingClientRect(); return { key: r.dataset.key, x: b.left + 60, y: b.top + b.height / 2 }; })()`,
    );
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x: row.x, y: row.y, button: "left", clickCount: 1 }, s);
    }
    let selection = null;
    const t1 = Date.now();
    while (selection === null && Date.now() - t1 < 15000) {
      await sleep(20);
      selection = await cdp.eval(s, "window.__compairBench.selections[0] ?? null");
    }
    const selectedOk = await cdp.eval(s, `document.querySelector('[role=treeitem][aria-selected=true]')?.dataset.key === ${JSON.stringify(row.key)}`);
    return {
      loadMs,
      heapAtLoad,
      heapAfterGc,
      bytes,
      fps: (orbit.frames / orbit.ms) * 1000,
      orbit,
      renderMsPerFrame: (r1 - r0) / orbit.frames,
      selectionMs: selection,
      selectedKey: row.key,
      selectedOk,
      ...state,
      digest,
    };
  } finally {
    await p.close();
  }
}

const runs = [];
const started = new Date();
for (const w of WORKLOADS) {
  for (const v of VARIANTS) {
    const r = await one(w, v, true);
    runs.push({ workload: w.name, variant: v, run: 0, warmup: true, ...r });
    console.log(w.name, v, "warm-up", r.loadMs.toFixed(0), "ms");
  }
  for (let i = 1; i <= RUNS; i++) {
    // Alternate which variant goes first so drift over time does not favour one.
    const order = i % 2 ? VARIANTS : [...VARIANTS].reverse();
    for (const v of order) {
      const r = await one(w, v, false);
      runs.push({ workload: w.name, variant: v, run: i, warmup: false, ...r });
      console.log(w.name, v, i, `load ${r.loadMs.toFixed(0)} ms, heap ${(r.heapAtLoad / 2 ** 20).toFixed(1)} MiB, fps ${r.fps.toFixed(1)}, render ${r.renderMsPerFrame.toFixed(2)} ms/frame, select ${r.selectionMs?.toFixed(1)} ms, ${(r.bytes.transfer / 2 ** 20).toFixed(2)} MiB`);
    }
  }
}

const gpu = await (async () => {
  const p = await openPage(cdp);
  const v = await cdp.eval(p.sessionId, `(async () => { const gl = document.createElement("canvas").getContext("webgl2"); const e = gl.getExtension("WEBGL_debug_renderer_info");
    let n = 0; const t0 = performance.now(); await new Promise((r) => { const f = () => { n++; performance.now() - t0 < 3000 ? requestAnimationFrame(f) : r(); }; requestAnimationFrame(f); });
    return { renderer: gl.getParameter(e.UNMASKED_RENDERER_WEBGL), idleRafPerSec: n / ((performance.now() - t0) / 1000), userAgent: navigator.userAgent }; })()`, true);
  await p.close();
  return v;
})();

const ts = started.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const raw = {
  benchmark: "E",
  startedAt: started.toISOString(),
  finishedAt: new Date().toISOString(),
  browser: version.Browser,
  chromeArgs: args.filter((a) => !a.startsWith("--user-data-dir")),
  gpu,
  viewport: { width: 1600, height: 1000, deviceScaleFactor: 1 },
  server: "next start (production build), 127.0.0.1:3000",
  runs,
};
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/raw-${ts}.json`, JSON.stringify(raw, null, 1) + "\n");
console.log("wrote", `${OUT}/raw-${ts}.json`);
cdp.close();
proc.kill();
