import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createRequire, registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { OCCT_PARAMS, resolveOcctParams, unbroken } from "../src/approx/flatten.ts";
import { compare } from "../src/formats/compare.ts";
import { CAD_IDLE_TIMEOUT_MS, createWatchdog, NON_CAD_IDLE_TIMEOUT_MS, patience } from "../src/formats/limits.ts";
import { finalizeCadRead } from "../src/formats/model.ts";
import { defaults } from "../src/formats/settings.ts";
import {
  decidePairSplitMode,
  isAbortError,
  MAX_REFINE_DEFS,
  nextRefinementTier,
  PASS2_FALLBACK_MARKER,
  runLptWorkerPool,
  runTwoPhaseSplitCompare,
  selectRefinementDefs,
} from "../src/formats/step/stepPool.ts";
import { stitchSplitResults } from "../src/formats/step/stepSplit.ts";
import { Damaged } from "../src/formats/unsupported.ts";

const require = createRequire(import.meta.url);
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith("/src/lib/vendor.json")) {
      return {
        format: "module",
        shortCircuit: true,
        source: `export default ${readFileSync(new URL(url), "utf8")};`,
      };
    }
    return nextLoad(url, context);
  },
});
const { compareFiles } = await import("../src/data.ts");
let kernel;
const getKernel = async () => (kernel ??= await require("occt-import-js")());

function loadFixture(relPath) {
  return new Uint8Array(readFileSync(new URL(relPath, import.meta.url)));
}

function makeFakeClock(start = 0) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  const setTimer = (fn, ms) => {
    const id = nextId++;
    timers.set(id, { at: now + ms, fn });
    return id;
  };
  const clearTimer = (id) => {
    timers.delete(id);
  };
  const advance = (ms) => {
    const target = now + ms;
    while (true) {
      let earliestId;
      let earliest;
      for (const [id, entry] of timers) {
        if (entry.at <= target && (!earliest || entry.at < earliest.at)) {
          earliest = entry;
          earliestId = id;
        }
      }
      if (earliestId === undefined) break;
      timers.delete(earliestId);
      now = earliest.at;
      earliest.fn();
    }
    now = target;
  };
  return { now: () => now, setTimer, clearTimer, advance, activeTimers: () => timers.size };
}

function makeFakePlan(names, prefix = "def") {
  const definitions = names.map((name, i) => ({
    defId: `${prefix}-${i}`,
    name,
    entityIds: [i + 1],
    faceCount: 10 + i,
    byteSize: 1000 + i * 100,
    stepBytes: new Uint8Array([1, 2, 3]),
    unitScaleToMm: 1,
  }));
  const occurrences = names.map((name, i) => ({
    id: `occ-${prefix}-${i}`,
    defId: `${prefix}-${i}`,
    name,
    path: ["Root", name],
    nodePath: [{ key: "root", name: "Root" }, { key: `k-${i}`, name }],
    matrix: new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    mirrored: false,
    unitScaleToMm: 1,
  }));
  return {
    splittable: true,
    header: "",
    definitions,
    occurrences,
    instancedFaces: definitions.reduce((s, d) => s + d.faceCount, 0),
    uniqueFaces: definitions.reduce((s, d) => s + d.faceCount, 0),
    totalFaces: definitions.reduce((s, d) => s + d.faceCount, 0),
    fileBytes: 200_000,
    uniqueDefs: definitions.length,
    dedupRatio: 1,
    maxDefShare: 1 / Math.max(1, definitions.length),
    lptOrder: definitions.map((d) => d.defId).reverse(),
  };
}

function makeSceneFor(names, baseDefIds, headDefIds) {
  const base = names.map((name, i) => ({
    id: `b-${i}`,
    defId: baseDefIds ? baseDefIds[i] : `b-${i}`,
    name,
    path: `Root / ${name}`,
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    g: i,
  }));
  const head = names.map((name, i) => ({
    id: `h-${i}`,
    defId: headDefIds ? headDefIds[i] : `h-${i}`,
    name,
    path: `Root / ${name}`,
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    g: i,
  }));
  const pairs = names.map((_, i) => [i, i]);
  return { pairs, registration: null, meshes: [], base, head };
}

function makeReport(overrides = {}) {
  return {
    mode: "approximate",
    registration: null,
    reframed_placements: 0,
    symmetric_spins: 0,
    counts: {},
    changes: [],
    bom: [],
    geometry_bom: null,
    impacted_assemblies: [],
    notes: [],
    remarks: [],
    error_bounds: {
      sourcePrecisionMm: 1e-6,
      numericalErrorMm: 1e-5,
      significanceThresholdMm: 0.15,
      scaleBracket: "standard",
      tessellationDeflectionMm: 0.1,
      precisionTier: "standard",
    },
    ...overrides,
  };
}

function injectMockEnv(handler) {
  const prevWorker = globalThis.Worker;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevMatchMedia = globalThis.matchMedia;
  const prevLocation = globalThis.location;
  const workers = [];

  class MockWorker {
    constructor(url) {
      this.url = url;
      this.terminated = false;
      this.messages = [];
      this.listeners = { message: new Set(), error: new Set() };
      this.onmessage = null;
      this.onerror = null;
      workers.push(this);
    }
    addEventListener(type, fn) {
      this.listeners[type]?.add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners[type]?.delete(fn);
    }
    emit(data) {
      if (this.terminated) return;
      const evt = { data };
      this.onmessage?.(evt);
      for (const fn of [...this.listeners.message]) fn(evt);
    }
    emitError(message) {
      if (this.terminated) return;
      const evt = { message };
      this.onerror?.(evt);
      for (const fn of [...this.listeners.error]) fn(evt);
    }
    postMessage(data, transfer) {
      if (this.terminated) throw new Error("postMessage called on terminated worker");
      this.messages.push({ data, transfer });
      handler(this, data, transfer);
    }
    terminate() {
      this.terminated = true;
    }
  }

  Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: MockWorker });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { hardwareConcurrency: 4, deviceMemory: 8, maxTouchPoints: 0, vendor: "" },
  });
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({ matches: false }),
  });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    writable: true,
    value: { href: "https://example.test/compare/" },
  });

  const restore = () => {
    Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: prevWorker });
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    Object.defineProperty(globalThis, "matchMedia", { configurable: true, writable: true, value: prevMatchMedia });
    Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: prevLocation });
  };
  return { workers, restore };
}

function makeFakeDefResult(defId) {
  return {
    defId,
    meshes: [
      {
        name: defId,
        positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        index: new Uint32Array([0, 1, 2]),
      },
    ],
  };
}

function withTrailingStyleDamage(bytes) {
  const text = new TextDecoder().decode(bytes);
  // First ENDSEC is HEADER; append dangling non-shape style assignment before second ENDSEC (DATA).
  const first = text.indexOf("ENDSEC;");
  const second = text.indexOf("ENDSEC;", first + 7);
  assert.ok(second > first);
  return new TextEncoder().encode(
    text.slice(0, second) + "#999999 = PRESENTATION_STYLE_ASSIGNMENT((#888888));\n" + text.slice(second),
  );
}

// ---------------------------------------------------------------------------
// 1. createWatchdog
// ---------------------------------------------------------------------------

test("createWatchdog fires idle timeout for CAD (120s) and non-CAD (60s)", () => {
  const cadClock = makeFakeClock();
  const cadEvents = [];
  const cadDog = createWatchdog({
    bytes: 1_000,
    cad: true,
    onTimeout: (r) => cadEvents.push({ r, at: cadClock.now() }),
    ...cadClock,
  });
  assert.equal(cadDog.idleMs, CAD_IDLE_TIMEOUT_MS);
  cadClock.advance(CAD_IDLE_TIMEOUT_MS - 1);
  assert.equal(cadEvents.length, 0);
  cadClock.advance(1);
  assert.deepEqual(cadEvents, [{ r: "idle", at: CAD_IDLE_TIMEOUT_MS }]);
  assert.equal(cadDog.active, false);

  const meshClock = makeFakeClock();
  const meshEvents = [];
  const meshDog = createWatchdog({
    bytes: 1_000,
    cad: false,
    onTimeout: (r) => meshEvents.push({ r, at: meshClock.now() }),
    ...meshClock,
  });
  assert.equal(meshDog.idleMs, NON_CAD_IDLE_TIMEOUT_MS);
  meshClock.advance(NON_CAD_IDLE_TIMEOUT_MS);
  assert.deepEqual(meshEvents, [{ r: "idle", at: NON_CAD_IDLE_TIMEOUT_MS }]);
  assert.equal(meshDog.active, false);
});

test("createWatchdog extends past 120s on heartbeats, scales ceiling > 360s, and stops cleanly", () => {
  const clock = makeFakeClock();
  const events = [];
  const dog = createWatchdog({
    bytes: 100_000,
    cad: true,
    onTimeout: (r) => events.push({ r, at: clock.now() }),
    ...clock,
  });
  assert.equal(dog.ceilingMs, 360_000);
  for (let i = 0; i < 3; i++) {
    clock.advance(100_000);
    assert.equal(events.length, 0);
    dog.touch();
  }
  clock.advance(60_000);
  assert.deepEqual(events, [{ r: "ceiling", at: 360_000 }]);
  assert.equal(clock.activeTimers(), 0);

  // Large CAD (> 40 MB) scales ceiling beyond 360s (120s + 6s/MB).
  const bigClock = makeFakeClock();
  const bigEvents = [];
  const bigDog = createWatchdog({
    bytes: 90e6,
    cad: true,
    onTimeout: (r) => bigEvents.push({ r, at: bigClock.now() }),
    ...bigClock,
  });
  assert.equal(bigDog.ceilingMs, 660_000);
  bigDog.stop();
  assert.equal(bigClock.activeTimers(), 0);
  bigClock.advance(1_000_000);
  assert.equal(bigEvents.length, 0);
});

// ---------------------------------------------------------------------------
// 2. data.ts behavioral tests (mocked Worker, cancel race, fallback, damage)
// ---------------------------------------------------------------------------

test("compareFiles split flow forwards damagedStep warnings and runs Pass-2 refinement", async () => {
  const baseBytes = withTrailingStyleDamage(loadFixture("../../examples/gantry-review/base.step"));
  const headBytes = loadFixture("../../examples/gantry-review/head.step");
  const expectedPlan = decidePairSplitMode(baseBytes, headBytes, { cores: 4, warm: false, memoryBudgetMb: 220, maxWorkers: 3 });
  assert.equal(expectedPlan.mode, "split");
  const sampleBaseDef = expectedPlan.basePlan.definitions[0].defId;
  const sampleHeadDef = expectedPlan.headPlan.definitions[0].defId;

  let seenBaseDamaged;
  let seenRefine = false;
  const splitCalls = [];
  const progressLog = [];

  const env = injectMockEnv((worker, data) => {
    if (data.splitDef) {
      splitCalls.push(data.splitDef);
      queueMicrotask(() => worker.emit({ splitResult: { ...makeFakeDefResult(data.splitDef.defId), full: false } }));
      return;
    }
    if (data.compareSplit) {
      seenBaseDamaged = data.compareSplit.baseDamaged;
      queueMicrotask(() => {
        worker.emit({ heartbeat: true });
        worker.emit({
          result: {
            report: makeReport({
              remarks: [
                {
                  kind: "cad_threshold_unverified",
                  text: "gap",
                  differs: true,
                  parts: [{ name: "PartA", count: 1, mm: 0.04 }],
                },
              ],
            }),
            scene: {
              pairs: [[0, 0]],
              registration: null,
              meshes: [],
              base: [{ id: "0", defId: sampleBaseDef, name: "PartA", path: "Root / PartA", m: [], g: 0 }],
              head: [{ id: "0", defId: sampleHeadDef, name: "PartA", path: "Root / PartA", m: [], g: 0 }],
            },
            timing: { readMs: 5, diffMs: 3 },
          },
        });
      });
      return;
    }
    if (data.refineSplit) {
      seenRefine = true;
      assert.equal(data.refineSplit.mixedDeflection, true);
      assert.equal(data.refineSplit.effectiveDeflection, 0.1);
      queueMicrotask(() =>
        worker.emit({
          result: {
            report: makeReport({
              error_bounds: {
                sourcePrecisionMm: 1e-6,
                numericalErrorMm: 1e-5,
                significanceThresholdMm: 0.15,
                scaleBracket: "large",
                tessellationDeflectionMm: 0.02,
                precisionTier: "high",
              },
            }),
            scene: { pairs: [[0, 0]], registration: null, meshes: [], base: [], head: [] },
            timing: { readMs: 2, diffMs: 1 },
          },
        }),
      );
    }
  });

  try {
    const out = await compareFiles(
      [
        { name: "base.step", bytes: baseBytes },
        { name: "head.step", bytes: headBytes },
      ],
      (msg) => progressLog.push(msg),
      { ...defaults, precision: "standard" },
    );
    assert.match(seenBaseDamaged ?? "", /damaged/i);
    assert.equal(seenRefine, true);
    assert.equal(out.report.error_bounds.tessellationDeflectionMm, 0.1);
    assert.equal("precisionTier" in out.report.error_bounds, false);
    assert.ok(progressLog.includes("Planning STEP split…"));
    assert.ok(progressLog.includes("Looking closely at the changed parts…"));
    assert.ok(splitCalls.length > expectedPlan.basePlan.uniqueDefs + expectedPlan.headPlan.uniqueDefs);
    assert.ok(env.workers.every((w) => w.terminated));
  } finally {
    env.restore();
  }
});

test("compareFiles falls back symmetrically to unsplit on Pass-1 pool error with intact bytes", async () => {
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");
  let sawUnsplit = false;

  const env = injectMockEnv((worker, data) => {
    if (data.splitDef) {
      queueMicrotask(() => worker.emit({ splitError: "synthetic pool failure", defId: data.splitDef.defId }));
      return;
    }
    if (data.base && data.head) {
      sawUnsplit = true;
      assert.equal(data.base.bytes.byteLength, baseBytes.byteLength);
      assert.equal(data.head.bytes.byteLength, headBytes.byteLength);
      queueMicrotask(() =>
        worker.emit({
          result: {
            report: makeReport(),
            scene: { pairs: [], registration: null, meshes: [], base: [], head: [] },
            timing: { readMs: 1, diffMs: 1 },
          },
        }),
      );
    }
  });

  try {
    const out = await compareFiles(
      [
        { name: "base.step", bytes: baseBytes },
        { name: "head.step", bytes: headBytes },
      ],
      () => {},
      defaults,
    );
    assert.equal(sawUnsplit, true);
    assert.equal(out.report.mode, "approximate");
    assert.ok(env.workers.every((w) => w.terminated));
  } finally {
    env.restore();
  }
});

test("compareFiles rejects shape-damaged STEP before spawning any worker", async () => {
  const good = loadFixture("../../examples/gantry-review/head.step");
  const truncated = good.slice(0, Math.floor(good.length / 2));
  const env = injectMockEnv(() => {
    throw new Error("worker should never be created for damaged STEP");
  });
  try {
    await assert.rejects(
      compareFiles(
        [
          { name: "base.step", bytes: truncated },
          { name: "head.step", bytes: good },
        ],
        () => {},
        defaults,
      ),
      (err) => err instanceof Damaged,
    );
    assert.equal(env.workers.length, 0);
  } finally {
    env.restore();
  }
});

test("compareFiles hung Pass-2 compareRefined times out before outer watchdog and preserves Pass-1", async () => {
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");
  const expectedPlan = decidePairSplitMode(baseBytes, headBytes, { cores: 4, warm: false, memoryBudgetMb: 165 });
  assert.equal(expectedPlan.mode, "split");
  const sampleBaseDef = expectedPlan.basePlan.definitions[0].defId;
  const sampleHeadDef = expectedPlan.headPlan.definitions[0].defId;

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origDateNow = Date.now;
  let now = 1_000_000;
  let nextTimerId = 1;
  const timers = new Map();
  globalThis.Date.now = () => now;
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { at: now + ms, ms, fn });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  let compareWorkerRef;
  const env = injectMockEnv((worker, data) => {
    if (data.splitDef) {
      queueMicrotask(() => worker.emit({ splitResult: { ...makeFakeDefResult(data.splitDef.defId), full: false } }));
      return;
    }
    if (data.compareSplit) {
      compareWorkerRef = worker;
      queueMicrotask(() =>
        worker.emit({
          result: {
            report: makeReport({
              remarks: [
                {
                  kind: "cad_threshold_unverified",
                  text: "gap",
                  differs: true,
                  parts: [{ name: "PartA", count: 1, mm: 0.04 }],
                },
              ],
            }),
            scene: {
              pairs: [[0, 0]],
              registration: null,
              meshes: [],
              base: [{ id: "0", defId: sampleBaseDef, name: "PartA", path: "Root / PartA", m: [], g: 0 }],
              head: [{ id: "0", defId: sampleHeadDef, name: "PartA", path: "Root / PartA", m: [], g: 0 }],
            },
            timing: { readMs: 5, diffMs: 3 },
          },
        }),
      );
      return;
    }
    // Intentionally hang on data.refineSplit (never emit reply).
  });

  try {
    let settled = false;
    const promise = compareFiles(
      [
        { name: "base.step", bytes: baseBytes },
        { name: "head.step", bytes: headBytes },
      ],
      () => {},
      { ...defaults, precision: "standard" },
    ).finally(() => {
      settled = true;
    });

    // Wait for microtasks to reach hung refineSplit.
    for (let i = 0; i < 100 && !compareWorkerRef?.messages.some((m) => m.data.refineSplit); i++) {
      await new Promise((r) => origSetTimeout(r, 2));
    }
    assert.ok(compareWorkerRef?.messages.some((m) => m.data.refineSplit), "should reach refineSplit");

    // Pass-2 timer must be strictly below the 120s idle watchdog (115s).
    const active = [...timers.values()].sort((a, b) => a.at - b.at);
    assert.ok(active.length >= 2, "both Pass-2 timer and outer watchdog should be armed");
    assert.ok(active[0].at - now <= 115_000, `Pass-2 timer ${active[0].at - now}ms must be <= 115000ms`);
    assert.ok(active[0].at < active[1].at, "Pass-2 timer must fire before outer watchdog");

    // Fire ONLY the earliest timer (Pass-2 timeout).
    const first = active[0];
    now = first.at;
    timers.clear();
    first.fn();

    const out = await promise;
    assert.equal(settled, true);
    assert.ok(out.report.notes.some((n) => n.includes(PASS2_FALLBACK_MARKER) && n.includes("timed out")));
    assert.equal(out.report.remarks[0].kind, "cad_threshold_unverified");
    assert.equal(compareWorkerRef.terminated, true);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    globalThis.Date.now = origDateNow;
    env.restore();
  }
});

test("compareFiles settled guard prevents posting to terminated workers on cancel", async () => {
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");
  const ac = new AbortController();
  const env = injectMockEnv((worker, data) => {
    if (data.splitDef) {
      // Cancel before pool reply fires; subsequent emit must be ignored cleanly.
      ac.abort();
      queueMicrotask(() => worker.emit({ splitResult: makeFakeDefResult(data.splitDef.defId) }));
    }
  });
  try {
    await assert.rejects(
      compareFiles(
        [
          { name: "base.step", bytes: baseBytes },
          { name: "head.step", bytes: headBytes },
        ],
        () => {},
        defaults,
        ac.signal,
      ),
      /Comparison cancelled\./,
    );
    assert.ok(env.workers.length > 0);
    assert.ok(env.workers.every((w) => w.terminated));
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 3. decidePairSplitMode (strict pair-level parity)
// ---------------------------------------------------------------------------

test("decidePairSplitMode selects split symmetrically on gantry-review pair and respects options", () => {
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");

  const split = decidePairSplitMode(baseBytes, headBytes, { cores: 4, warm: true, memoryBudgetMb: 512 });
  assert.equal(split.mode, "split");
  assert.equal(split.basePlan.splittable, true);
  assert.equal(split.headPlan.splittable, true);
  assert.ok(split.workerPlan.workers >= 2 && split.workerPlan.workers <= 4);

  assert.equal(decidePairSplitMode(baseBytes, headBytes, { cores: 1, warm: true, memoryBudgetMb: 512 }).mode, "unsplit");
  assert.equal(decidePairSplitMode(baseBytes, headBytes, { cores: 8, warm: true, memoryBudgetMb: 40 }).mode, "unsplit");

  const capped = decidePairSplitMode(baseBytes, headBytes, { cores: 8, warm: true, memoryBudgetMb: 512, maxWorkers: 2 });
  assert.equal(capped.mode, "split");
  assert.equal(capped.workerPlan.workers, 2);
});

test("decidePairSplitMode forces symmetric unsplit when either side is corrupt or un-splittable", () => {
  const good = loadFixture("../../examples/gantry-review/base.step");
  const bad = new TextEncoder().encode("not a step file");

  const badHead = decidePairSplitMode(good, bad, { cores: 4, warm: true, memoryBudgetMb: 512 });
  assert.equal(badHead.mode, "unsplit");
  assert.match(badHead.reason, /New revision cannot be split/i);

  const badBase = decidePairSplitMode(bad, good, { cores: 4, warm: true, memoryBudgetMb: 512 });
  assert.equal(badBase.mode, "unsplit");
  assert.match(badBase.reason, /Old revision cannot be split/i);
});

// ---------------------------------------------------------------------------
// 4. runLptWorkerPool
// ---------------------------------------------------------------------------

test("runLptWorkerPool dispatches descending cost, honors concurrency, preserves order, and cleans up", async () => {
  const jobs = [
    { id: "tiny", cost: 1 },
    { id: "huge", cost: 100 },
    { id: "mid", cost: 50 },
    { id: "big", cost: 80 },
    { id: "small", cost: 5 },
  ];
  const startedOrder = [];
  const progressLog = [];
  const disposed = [];
  let maxConcurrent = 0;
  let current = 0;
  let cleaned = false;

  const out = await runLptWorkerPool(
    jobs,
    2,
    async (job, slot) => {
      startedOrder.push(job.id);
      current++;
      maxConcurrent = Math.max(maxConcurrent, current);
      await new Promise((r) => setTimeout(r, 5));
      current--;
      return `${job.id}@slot${slot}`;
    },
    {
      costOf: (j) => j.cost,
      onProgress: (p) => progressLog.push(p),
      onDisposeSlot: (s) => disposed.push(s),
      onCleanup: () => {
        cleaned = true;
      },
    },
  );

  assert.deepEqual(startedOrder.slice(0, 2), ["huge", "big"]);
  assert.deepEqual(startedOrder, ["huge", "big", "mid", "small", "tiny"]);
  assert.ok(maxConcurrent <= 2);
  assert.deepEqual(out.map((s) => s.split("@")[0]), ["tiny", "huge", "mid", "big", "small"]);
  for (let i = 1; i < progressLog.length; i++) {
    assert.ok(progressLog[i].done >= progressLog[i - 1].done);
  }
  assert.equal(progressLog.at(-1).done, jobs.length);
  assert.deepEqual(disposed.sort((a, b) => a - b), [0, 1]);
  assert.equal(cleaned, true);
});

test("runLptWorkerPool handles empty jobs, pre-aborted signal, error, and abort cleanup", async () => {
  let emptyCleaned = false;
  const emptyProgress = [];
  assert.deepEqual(
    await runLptWorkerPool([], 4, async () => 1, {
      onProgress: (p) => emptyProgress.push(p),
      onCleanup: () => {
        emptyCleaned = true;
      },
    }),
    [],
  );
  assert.equal(emptyCleaned, true);
  assert.deepEqual(emptyProgress, [{ done: 0, total: 0, active: 0 }]);

  const preAborted = new AbortController();
  preAborted.abort();
  let preCleaned = false;
  await assert.rejects(
    runLptWorkerPool([1, 2], 2, async () => 1, {
      signal: preAborted.signal,
      onCleanup: () => {
        preCleaned = true;
      },
    }),
    (err) => isAbortError(err),
  );
  assert.equal(preCleaned, true);

  let errCleaned = false;
  const disposedErr = [];
  await assert.rejects(
    runLptWorkerPool(
      [1, 2, 3, 4],
      2,
      async (n) => {
        if (n === 2) throw new Error("boom");
        await new Promise((r) => setTimeout(r, 10));
        return n;
      },
      {
        onDisposeSlot: (s) => disposedErr.push(s),
        onCleanup: () => {
          errCleaned = true;
        },
      },
    ),
    /boom/,
  );
  assert.deepEqual(disposedErr.sort((a, b) => a - b), [0, 1]);
  assert.equal(errCleaned, true);

  const ac = new AbortController();
  let abortCleaned = false;
  const disposedAbort = [];
  const promise = runLptWorkerPool(
    [1, 2, 3, 4],
    2,
    async (_n, _slot, sig) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(1), 200);
        sig.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true },
        );
      }),
    {
      signal: ac.signal,
      onDisposeSlot: (s) => disposedAbort.push(s),
      onCleanup: () => {
        abortCleaned = true;
      },
    },
  );
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(promise, (err) => isAbortError(err));
  assert.deepEqual(disposedAbort.sort((a, b) => a - b), [0, 1]);
  assert.equal(abortCleaned, true);
});

// ---------------------------------------------------------------------------
// 5. selectRefinementDefs (exact defId, no Cartesian product, headroom guards)
// ---------------------------------------------------------------------------

test("selectRefinementDefs enforces headroom guards, skips high/ultra, and caps at MAX_REFINE_DEFS", () => {
  assert.equal(nextRefinementTier("ultra"), undefined);
  assert.equal(nextRefinementTier("high"), undefined);
  assert.equal(nextRefinementTier("standard"), "high");
  assert.equal(nextRefinementTier("standard", 1.2), undefined);
  assert.equal(nextRefinementTier("coarse"), "standard");
  assert.equal(nextRefinementTier("coarse", 1.2), undefined);
  assert.equal(nextRefinementTier("coarse", 1.3), "standard");

  const names = Array.from({ length: MAX_REFINE_DEFS + 5 }, (_, i) => `Part_${i}`);
  const basePlan = makeFakePlan(names, "b");
  const headPlan = makeFakePlan(names, "h");
  const scene = makeSceneFor(names);
  const report = makeReport({
    changes: [{ category: "geometry_inconclusive", level: "part", name: "Part_2", occ: { base: [2], head: [2] } }],
    remarks: [
      {
        kind: "cad_threshold_unverified",
        text: "unverified",
        differs: true,
        parts: names.map((name, i) => ({ name, count: 1, mm: 0.05 + i * 0.001 })),
      },
    ],
  });

  assert.equal(selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "high" }).targetTier, undefined);
  assert.equal(selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "ultra" }).targetTier, undefined);
  assert.equal(selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "coarse", headroomRatio: 1.1 }).targetTier, undefined);
  assert.equal(selectRefinementDefs(makeReport(), scene, basePlan, headPlan, { pass1Tier: "standard" }).targetTier, undefined);

  const selected = selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "standard" });
  assert.equal(selected.targetTier, "high");
  assert.equal(selected.baseDefIds.length, MAX_REFINE_DEFS);
  assert.equal(selected.headDefIds.length, MAX_REFINE_DEFS);
  assert.equal(selected.capped, true);
  assert.equal(selected.baseDefIds[0], "b-2");
  assert.equal(selected.headDefIds[0], "h-2");
});

test("selectRefinementDefs uses exact occurrence defId with duplicate names, multi-mesh skew, and absent rem.parts", () => {
  const basePlan = makeFakePlan(["Screw", "Screw", "Other"], "b");
  const headPlan = makeFakePlan(["Screw", "Screw", "Other"], "h");
  // Simulate index skew from multi-mesh flattening: scene[0] actually came from def b-2 / h-2.
  const scene = {
    pairs: [
      [0, 0],
      [1, 1],
    ],
    registration: null,
    meshes: [],
    base: [
      { id: "0", defId: "b-2", name: "Screw", path: "Root / Screw", m: [], g: 0 },
      { id: "1", defId: "b-0", name: "Screw", path: "Root / Screw", m: [], g: 1 },
    ],
    head: [
      { id: "0", defId: "h-2", name: "Screw", path: "Root / Screw", m: [], g: 0 },
      { id: "1", defId: "h-1", name: "Screw", path: "Root / Screw", m: [], g: 1 },
    ],
  };

  // geometry_inconclusive targeting scene index 0 must resolve ONLY (b-2, h-2), never Cartesian product.
  const incReport = makeReport({
    changes: [{ category: "geometry_inconclusive", level: "part", name: "Screw", occ: { base: [0], head: [0] } }],
  });
  const incSel = selectRefinementDefs(incReport, scene, basePlan, headPlan, { pass1Tier: "standard" });
  assert.deepEqual(incSel.matchedPairs, [{ baseDefId: "b-2", headDefId: "h-2" }]);

  // Absent rem.parts refines exact paired defs (b-2,h-2) and (b-0,h-1).
  const unnamedReport = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true }],
  });
  const unnamedSel = selectRefinementDefs(unnamedReport, scene, basePlan, headPlan, { pass1Tier: "standard" });
  assert.deepEqual(unnamedSel.matchedPairs, [
    { baseDefId: "b-2", headDefId: "h-2" },
    { baseDefId: "b-0", headDefId: "h-1" },
  ]);
});

test("reshaped parts are read again until their triangles are finer than the threshold, with all their partners", () => {
  const names = ["Shell", "Motor", "Pin"];
  const [basePlan, headPlan] = [makeFakePlan(names, "b"), makeFakePlan(names, "h")];
  const scene = makeSceneFor(names);
  scene.pairs.push([0, 1]); // the same old shell is also compared with another new part
  const report = (significanceThresholdMm) => makeReport({
    changes: [{ category: "geometry_modified", level: "part", name: "Shell", occ: { base: [0], head: [0] } }],
    error_bounds: { significanceThresholdMm },
  });
  const select = (threshold, options) => selectRefinementDefs(report(threshold), scene, basePlan, headPlan, options);
  const found = select(0.15, { pass1Tier: "coarse" });
  assert.equal(found.targetTier, "high");
  assert.deepEqual(found.matchedPairs.map((p) => [p.baseDefId, p.headDefId]).sort(), [["b-0", "h-0"], ["b-0", "h-1"], ["b-1", "h-1"]]);
  assert.equal(select(0.15, { pass1Tier: "standard" }).targetTier, "high");
  assert.equal(select(0.3, { pass1Tier: "coarse" }).targetTier, "standard");
  assert.equal(select(0.15, { pass1Tier: "coarse", headroomRatio: 1.3 }).targetTier, "standard", "as fine as the memory allows");
  assert.equal(select(0.5, { pass1Tier: "coarse" }).targetTier, undefined, "already fine enough");
  assert.deepEqual(select(0.15, { pass1Tier: "coarse", maxDefs: 1 }).matchedPairs, [], "never only some of the partners");
});

// ---------------------------------------------------------------------------
// 6. runTwoPhaseSplitCompare
// ---------------------------------------------------------------------------

test("runTwoPhaseSplitCompare handles mixed/full error_bounds, shouldRefine=false, compareRefined error, and shared defId tainting", async () => {
  const names = ["Bracket", "Plate", "Pin"];
  const basePlan = makeFakePlan(names, "b");
  const headPlan = makeFakePlan(names, "h");
  const scene = makeSceneFor(names, ["b-0", "b-1", "b-2"], ["h-0", "h-1", "h-2"]);
  const pass1Report = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true, parts: [{ name: "Bracket", count: 1, mm: 0.04 }] }],
  });

  // 1. Mixed refinement retains coarser 0.1 mm and omits precisionTier.
  const mixedOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      out: { report: pass1Report, scene, timing: { readMs: 10, diffMs: 5 } },
    }),
    tessellateSubset: async (_side, defIds) => {
      assert.equal(defIds.length, 1);
      return new Map(defIds.map((id) => [id, makeFakeDefResult(id)]));
    },
    compareRefined: async (_b, _h, meta) => {
      assert.equal(meta.mixedDeflection, true);
      assert.equal(meta.effectiveDeflection, 0.1);
      return {
        report: makeReport({
          error_bounds: {
            sourcePrecisionMm: 1e-6,
            numericalErrorMm: 1e-5,
            significanceThresholdMm: 0.15,
            scaleBracket: "standard",
            tessellationDeflectionMm: 0.02,
            precisionTier: "high",
          },
        }),
        scene,
        timing: { readMs: 12, diffMs: 6 },
      };
    },
  });
  assert.equal(mixedOut.phase, "pass2");
  assert.equal(mixedOut.refinement.mixed, true);
  assert.equal(mixedOut.report.error_bounds.tessellationDeflectionMm, 0.1);
  assert.equal("precisionTier" in mixedOut.report.error_bounds, false);

  // 2. Full refinement updates both tessellationDeflectionMm and precisionTier.
  const allReport = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true, parts: names.map((name) => ({ name, count: 1, mm: 0.04 })) }],
  });
  const fullOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      out: { report: allReport, scene, timing: { readMs: 10, diffMs: 5 } },
    }),
    tessellateSubset: async (_side, defIds) => new Map(defIds.map((id) => [id, makeFakeDefResult(id)])),
    compareRefined: async (_b, _h, meta) => {
      assert.equal(meta.mixedDeflection, false);
      assert.equal(meta.effectiveDeflection, 0.02);
      return {
        report: makeReport({
          error_bounds: {
            sourcePrecisionMm: 1e-6,
            numericalErrorMm: 1e-5,
            significanceThresholdMm: 0.15,
            scaleBracket: "standard",
            tessellationDeflectionMm: 0.02,
            precisionTier: "high",
          },
        }),
        scene,
        timing: { readMs: 12, diffMs: 6 },
      };
    },
  });
  assert.equal(fullOut.phase, "pass2");
  assert.equal(fullOut.report.error_bounds.tessellationDeflectionMm, 0.02);
  assert.equal(fullOut.report.error_bounds.precisionTier, "high");

  // 3. shouldRefine: () => false preserves Pass-1 with fallback note.
  const skippedOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    shouldRefine: () => false,
    runPass1: async () => ({
      baseResults: new Map(),
      headResults: new Map(),
      out: { report: pass1Report, scene, timing: { readMs: 1, diffMs: 1 } },
    }),
    tessellateSubset: async () => {
      throw new Error("should not run");
    },
    compareRefined: async () => {
      throw new Error("should not run");
    },
  });
  assert.equal(skippedOut.phase, "pass1-preserved");
  assert.ok(skippedOut.report.notes.some((n) => n.includes(PASS2_FALLBACK_MARKER)));

  // 4. compareRefined throwing error preserves Pass-1 with fallback note.
  const refErrOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      out: { report: pass1Report, scene, timing: { readMs: 1, diffMs: 1 } },
    }),
    tessellateSubset: async (_side, defIds) => new Map(defIds.map((id) => [id, makeFakeDefResult(id)])),
    compareRefined: async () => {
      throw new Error("Pass-2 compare failed");
    },
  });
  assert.equal(refErrOut.phase, "pass1-preserved");
  assert.ok(refErrOut.report.notes.some((n) => n.includes("Pass-2 compare failed")));

  // 5. Multi-hop fixed-point taint propagation across (B1,H1), (B1,H2 fail), (B3,H1):
  // B1 tainted by H2 -> H1 tainted by B1 -> B3 tainted by H1; none should be overridden.
  const hopScene = makeSceneFor(["P1", "P2", "P3"], ["b-1", "b-1", "b-3"], ["h-1", "h-2", "h-1"]);
  const hopReport = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true }],
  });
  const hopOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      out: { report: hopReport, scene: hopScene, timing: { readMs: 1, diffMs: 1 } },
    }),
    tessellateSubset: async (side, defIds) => {
      if (side === "base") return new Map(defIds.map((id) => [id, makeFakeDefResult(id)]));
      // h-2 fails to refine, propagating taint B1 -> H1 -> B3.
      return new Map([["h-1", makeFakeDefResult("h-1")]]);
    },
    compareRefined: async () => {
      throw new Error("should not be called when multi-hop taint reaches all pairs");
    },
  });
  assert.equal(hopOut.phase, "pass1-preserved");
  assert.equal(hopOut.refinement.applied, false);

  // Also test partial multi-hop where an unrelated pair (B0,H0) remains clean and IS refined.
  const names4 = ["Clean", "P1", "P2", "P3"];
  const basePlan4 = makeFakePlan(names4, "b");
  const headPlan4 = makeFakePlan(names4, "h");
  const partialHopScene = makeSceneFor(names4, ["b-0", "b-1", "b-1", "b-3"], ["h-0", "h-1", "h-2", "h-1"]);
  let seenOverrides;
  const partialHopOut = await runTwoPhaseSplitCompare({
    basePlan: basePlan4,
    headPlan: headPlan4,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan4.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      headResults: new Map(headPlan4.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      out: { report: hopReport, scene: partialHopScene, timing: { readMs: 1, diffMs: 1 } },
    }),
    tessellateSubset: async (side, defIds) => {
      if (side === "base") return new Map(defIds.map((id) => [id, makeFakeDefResult(id)]));
      return new Map(defIds.filter((id) => id !== "h-2").map((id) => [id, makeFakeDefResult(id)]));
    },
    compareRefined: async (_b, _h, meta) => {
      seenOverrides = { base: [...meta.baseOverrides.keys()], head: [...meta.headOverrides.keys()] };
      return { report: makeReport(), scene: partialHopScene, timing: { readMs: 1, diffMs: 1 } };
    },
  });
  assert.equal(partialHopOut.phase, "pass2");
  assert.deepEqual(seenOverrides, { base: ["b-0"], head: ["h-0"] });
});

test("runTwoPhaseSplitCompare preserves Pass-1 on timeout and rethrows user abort", async () => {
  const names = ["Bracket", "Plate"];
  const basePlan = makeFakePlan(names, "b");
  const headPlan = makeFakePlan(names, "h");
  const scene = makeSceneFor(names, ["b-0", "b-1"], ["h-0", "h-1"]);
  const pass1Report = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true, parts: [{ name: "Bracket", count: 1, mm: 0.04 }] }],
  });

  const preserved = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
      out: { report: pass1Report, scene, timing: { readMs: 10, diffMs: 5 } },
    }),
    tessellateSubset: async () => {
      throw new Error("Pass-2 refinement timed out.");
    },
    compareRefined: async () => {
      throw new Error("should not be called");
    },
  });
  assert.equal(preserved.phase, "pass1-preserved");
  assert.ok(preserved.report.notes.some((n) => n.includes(PASS2_FALLBACK_MARKER) && n.includes("compair diff")));

  const ac = new AbortController();
  await assert.rejects(
    runTwoPhaseSplitCompare({
      basePlan,
      headPlan,
      pass1Tier: "standard",
      signal: ac.signal,
      runPass1: async () => ({
        baseResults: new Map(basePlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
        headResults: new Map(headPlan.definitions.map((d) => [d.defId, makeFakeDefResult(d.defId)])),
        out: { report: pass1Report, scene, timing: { readMs: 10, diffMs: 5 } },
      }),
      tessellateSubset: async () => {
        ac.abort();
        const err = new Error("Comparison cancelled.");
        err.name = "AbortError";
        throw err;
      },
      compareRefined: async () => {
        throw new Error("should not be called");
      },
    }),
    (err) => isAbortError(err),
  );
});

// ---------------------------------------------------------------------------
// 7. Real occt-import-js end-to-end split pool + finalizeCadRead + Pass-2
// ---------------------------------------------------------------------------

test("real occt-import-js end-to-end gantry-review split pool matches unsplit compare() and propagates defId", async () => {
  const api = await getKernel();
  const reader = async () => api;
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");
  const baseInput = { name: "base.step", bytes: baseBytes };
  const headInput = { name: "head.step", bytes: headBytes };

  const decision = decidePairSplitMode(baseBytes, headBytes, { cores: 4, warm: true, memoryBudgetMb: 512 });
  assert.equal(decision.mode, "split");

  const runSide = async (plan, defIds = plan.lptOrder, params = OCCT_PARAMS) => {
    const defById = new Map(plan.definitions.map((d) => [d.defId, d]));
    const jobs = defIds.map((id) => defById.get(id));
    const list = await runLptWorkerPool(
      jobs,
      decision.workerPlan.workers,
      async (def) => {
        const r = api.ReadStepFile(def.stepBytes, params);
        assert.equal(r.success, true, `ReadStepFile failed for ${def.defId}`);
        return {
          defId: def.defId,
          meshes: r.meshes.map((m) => ({
            name: unbroken(m.name || def.name || ""),
            positions: Float64Array.from(m.attributes.position.array),
            normals: m.attributes.normal?.array ? Float64Array.from(m.attributes.normal.array) : undefined,
            index: Uint32Array.from(m.index.array),
            color: m.color ? [...m.color] : undefined,
            brep_faces: m.brep_faces?.map((f) => ({
              first: f.first,
              last: f.last,
              color: f.color ? [...f.color] : f.color,
            })),
          })),
        };
      },
      { costOf: (def) => def.faceCount * 1024 + def.byteSize },
    );
    return new Map(list.map((item) => [item.defId, item]));
  };

  const baseResults = await runSide(decision.basePlan);
  const headResults = await runSide(decision.headPlan);
  const baseStitched = stitchSplitResults(decision.basePlan, baseResults);
  const headStitched = stitchSplitResults(decision.headPlan, headResults);

  const parsedBase = finalizeCadRead(baseStitched.root, baseStitched.meshes, baseBytes, "step", 1, resolveOcctParams("standard"));
  const parsedHead = finalizeCadRead(headStitched.root, headStitched.meshes, headBytes, "step", 1, resolveOcctParams("standard"));

  assert.ok(parsedBase.parts.every((p) => typeof p.defId === "string" && p.defId.length > 0));
  assert.ok(parsedHead.parts.every((p) => typeof p.defId === "string" && p.defId.length > 0));

  const splitOut = await compare(baseInput, headInput, reader, defaults, () => {}, undefined, {
    preParsed: { base: parsedBase, head: parsedHead },
    precisionTier: "standard",
  });
  const unsplitOut = await compare(baseInput, headInput, reader, defaults);

  assert.ok(splitOut.scene.base.every((o) => typeof o.defId === "string" && o.defId.length > 0));
  assert.ok(splitOut.scene.head.every((o) => typeof o.defId === "string" && o.defId.length > 0));
  assert.equal(splitOut.report.counts.geometry_modified, unsplitOut.report.counts.geometry_modified);
  assert.equal(splitOut.report.counts.added, unsplitOut.report.counts.added);
  assert.equal(splitOut.report.counts.removed, unsplitOut.report.counts.removed);
  assert.equal(splitOut.report.counts.quantity_changed, unsplitOut.report.counts.quantity_changed);
  assert.equal(splitOut.report.counts.position_modified, unsplitOut.report.counts.position_modified);
  const splitMoves = splitOut.report.changes
    .filter((c) => c.category === "position_modified")
    .map((c) => [c.name, Math.round(c.evidence.centroid_moved_mm * 100) / 100])
    .sort();
  const unsplitMoves = unsplitOut.report.changes
    .filter((c) => c.category === "position_modified")
    .map((c) => [c.name, Math.round(c.evidence.centroid_moved_mm * 100) / 100])
    .sort();
  assert.deepEqual(splitMoves, unsplitMoves);
  const splitGaps = splitOut.report.changes
    .filter((c) => c.category === "geometry_modified")
    .map((c) => c.evidence.max_sample_mm)
    .sort((a, b) => a - b);
  const unsplitGaps = unsplitOut.report.changes
    .filter((c) => c.category === "geometry_modified")
    .map((c) => c.evidence.max_sample_mm)
    .sort((a, b) => a - b);
  assert.deepEqual(splitGaps, unsplitGaps);
  assert.equal(splitOut.report.error_bounds.tessellationDeflectionMm, 0.1);
  assert.equal(splitOut.report.error_bounds.precisionTier, "standard");
  assert.equal(splitOut.report.error_bounds.significanceThresholdMm, defaults.tolerance);
  assert.deepEqual(splitOut.report.error_bounds.scaleBracket, unsplitOut.report.error_bounds.scaleBracket);

  // Lightweight real partial Pass-2 refinement check on one matched pair from gantry-review.
  const [sampleBi, sampleHi] = splitOut.scene.pairs[0];
  const sampleBaseId = splitOut.scene.base[sampleBi].defId;
  const sampleHeadId = splitOut.scene.head[sampleHi].defId;
  const flaggedReport = {
    ...splitOut.report,
    remarks: [
      ...(splitOut.report.remarks ?? []),
      { kind: "cad_threshold_unverified", text: "gap", differs: true, parts: [{ name: splitOut.scene.head[sampleHi].name, count: 1, mm: 0.04 }] },
    ],
  };
  const pass2 = await runTwoPhaseSplitCompare({
    basePlan: decision.basePlan,
    headPlan: decision.headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({ baseResults, headResults, out: { ...splitOut, report: flaggedReport } }),
    tessellateSubset: async (side, defIds, params) =>
      runSide(side === "base" ? decision.basePlan : decision.headPlan, defIds, params),
    compareRefined: async (mergedBase, mergedHead, meta) => {
      const bS = stitchSplitResults(decision.basePlan, mergedBase);
      const hS = stitchSplitResults(decision.headPlan, mergedHead);
      const pB = finalizeCadRead(bS.root, bS.meshes, baseBytes, "step", 1, { ...resolveOcctParams(meta.effectiveTier), linearDeflection: meta.effectiveDeflection });
      const pH = finalizeCadRead(hS.root, hS.meshes, headBytes, "step", 1, { ...resolveOcctParams(meta.effectiveTier), linearDeflection: meta.effectiveDeflection });
      return compare(baseInput, headInput, reader, defaults, () => {}, undefined, {
        preParsed: { base: pB, head: pH },
        precisionTier: meta.mixedDeflection ? undefined : meta.effectiveTier,
        mixedDeflection: meta.mixedDeflection,
      });
    },
  });
  assert.equal(pass2.phase, "pass2");
  assert.equal(pass2.refinement.mixed, true);
  assert.ok(pass2.refinement.refinedBaseDefs.includes(sampleBaseId));
  assert.ok(pass2.refinement.refinedHeadDefs.includes(sampleHeadId));
  assert.equal(pass2.report.error_bounds.tessellationDeflectionMm, 0.1);
  assert.equal("precisionTier" in pass2.report.error_bounds, false);
});

// The old file takes 10 s and the new one 90 s, each read on its own or beside the other.
for (const [helper, answer, seconds] of [
  ["is too slow", undefined, 10 + patience(10_000, 1) / 1000 + 90],
  ["fails late", { error: "out of memory" }, 40 + 90],
  ["gives no shapes", { parsed: { parts: [] } }, 40 + 90],
]) test(`a new file that the helper could not read has its whole time again: the helper ${helper}`, async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const env = injectMockEnv((worker, data) => {
    const after = (ms, say) => setTimeout(() => say.forEach((one) => worker.emit(one)), ms);
    const alone = () => after(90_000, [{ result: "compared" }]);
    if (data.file) return answer && after(40_000, [answer]);
    if (data.second) return alone();
    assert.equal(data.helped, true);
    after(10_000, [{ progress: "Reading the new revision…" }]);
    if (!answer) setTimeout(() => (worker.emit({ alone: true }), alone()), 10_000 + patience(10_000, 1));
  });
  try {
    const file = (name) => ({ name, bytes: new Uint8Array(200_000).fill(32) });
    let end;
    const started = Date.now(), say = (what) => (end = [what, (Date.now() - started) / 1000]);
    compareFiles([file("old.iges"), file("new.iges")], () => {}, { ...defaults, precision: "standard" }).then(say, (error) => say(error.message));
    for (let second = 0; second < 300 && !end; second++) {
      for (let i = 0; i < 9; i++) await Promise.resolve();
      mock.timers.tick(1000);
      for (let i = 0; i < 9; i++) await Promise.resolve();
    }
    assert.deepEqual(end, ["compared", seconds]);
  } finally {
    env.restore();
    mock.timers.reset();
  }
});

test("small files have two readers on a computer, but BREP only from 1 MB on", async () => {
  const env = injectMockEnv((worker, data) => data.base && queueMicrotask(() => worker.emit({ result: "compared" })));
  try {
    const readers = async (type, size) => {
      const before = env.workers.length, file = (name) => ({ name: `${name}.${type}`, bytes: new Uint8Array(size).fill(32) });
      assert.equal(await compareFiles([file("old"), file("new")], () => {}, { ...defaults, precision: "standard" }), "compared");
      return env.workers.length - before;
    };
    assert.deepEqual([await readers("iges", 1000), await readers("brep", 499_999), await readers("brep", 500_000)], [2, 1, 2]);
  } finally {
    env.restore();
  }
});
