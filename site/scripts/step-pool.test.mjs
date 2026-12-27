import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { OCCT_PARAMS, resolveOcctParams, unbroken } from "../src/approx/flatten.ts";
import { compare } from "../src/formats/compare.ts";
import { CAD_IDLE_TIMEOUT_MS, createWatchdog, NON_CAD_IDLE_TIMEOUT_MS } from "../src/formats/limits.ts";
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
} from "../src/formats/stepPool.ts";
import { stitchSplitResults } from "../src/formats/stepSplit.ts";

const require = createRequire(import.meta.url);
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

function makeSceneFor(names) {
  const base = names.map((name, i) => ({
    id: `b-${i}`,
    name,
    path: `Root / ${name}`,
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    g: i,
  }));
  const head = names.map((name, i) => ({
    id: `h-${i}`,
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

test("createWatchdog extends past 120s on heartbeats and stops at hard ceiling", () => {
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
    assert.equal(events.length, 0, `heartbeat ${i} keeps watchdog alive`);
    dog.touch();
  }
  assert.equal(clock.now(), 300_000);
  clock.advance(60_000);
  assert.deepEqual(events, [{ r: "ceiling", at: 360_000 }]);
  assert.equal(clock.activeTimers(), 0);
});

test("createWatchdog stop cancels pending timers cleanly", () => {
  const clock = makeFakeClock();
  let fired = false;
  const dog = createWatchdog({
    bytes: 500_000,
    cad: true,
    onTimeout: () => {
      fired = true;
    },
    ...clock,
  });
  assert.equal(clock.activeTimers(), 1);
  dog.stop();
  assert.equal(dog.active, false);
  assert.equal(clock.activeTimers(), 0);
  clock.advance(1_000_000);
  assert.equal(fired, false);
});

test("data.ts preserves BREP stuck-reading message and settled cancellation guard", () => {
  const source = readFileSync(new URL("../src/data.ts", import.meta.url), "utf8");
  assert.match(source, /let settled = false;/);
  assert.match(source, /The BREP files could not be read in time\. One of them may be damaged\. Export it again\./);
  assert.match(source, /Comparison timed out\. Try a smaller model\./);
  assert.match(source, /Planning STEP split…/);
  assert.match(source, /if \(settled\) return;/);
  assert.match(source, /def\.stepBytes\.slice\(\)/);
});

// ---------------------------------------------------------------------------
// 2. decidePairSplitMode (strict pair-level parity)
// ---------------------------------------------------------------------------

test("decidePairSplitMode selects split symmetrically on gantry-review pair and respects options", () => {
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");

  const split = decidePairSplitMode(baseBytes, headBytes, { cores: 4, warm: true, memoryBudgetMb: 512 });
  assert.equal(split.mode, "split");
  assert.equal(split.basePlan.splittable, true);
  assert.equal(split.headPlan.splittable, true);
  assert.ok(split.workerPlan.workers >= 2 && split.workerPlan.workers <= 4);

  const singleCore = decidePairSplitMode(baseBytes, headBytes, { cores: 1, warm: true, memoryBudgetMb: 512 });
  assert.equal(singleCore.mode, "unsplit");

  const tightMem = decidePairSplitMode(baseBytes, headBytes, { cores: 8, warm: true, memoryBudgetMb: 40 });
  assert.equal(tightMem.mode, "unsplit");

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
// 3. runLptWorkerPool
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

  // Largest two start first.
  assert.deepEqual(startedOrder.slice(0, 2), ["huge", "big"]);
  assert.deepEqual(startedOrder, ["huge", "big", "mid", "small", "tiny"]);
  assert.ok(maxConcurrent <= 2);
  // Results aligned to original input order.
  assert.deepEqual(out.map((s) => s.split("@")[0]), ["tiny", "huge", "mid", "big", "small"]);
  // Monotonic progress.
  for (let i = 1; i < progressLog.length; i++) {
    assert.ok(progressLog[i].done >= progressLog[i - 1].done);
  }
  assert.equal(progressLog.at(-1).done, jobs.length);
  assert.deepEqual(disposed.sort((a, b) => a - b), [0, 1]);
  assert.equal(cleaned, true);
});

test("runLptWorkerPool disposes all slots on error and abort", async () => {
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
      { onDisposeSlot: (s) => disposedErr.push(s) },
    ),
    /boom/,
  );
  assert.deepEqual(disposedErr.sort((a, b) => a - b), [0, 1]);

  const ac = new AbortController();
  const disposedAbort = [];
  const promise = runLptWorkerPool(
    [1, 2, 3, 4],
    2,
    async (_n, _slot, sig) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(1), 200);
        sig.addEventListener("abort", () => {
          clearTimeout(t);
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        }, { once: true });
      }),
    { signal: ac.signal, onDisposeSlot: (s) => disposedAbort.push(s) },
  );
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(promise, (err) => isAbortError(err));
  assert.deepEqual(disposedAbort.sort((a, b) => a - b), [0, 1]);
});

// ---------------------------------------------------------------------------
// 4. selectRefinementDefs
// ---------------------------------------------------------------------------

test("selectRefinementDefs skips high/ultra, maps flagged parts, and enforces MAX_REFINE_DEFS", () => {
  assert.equal(nextRefinementTier("ultra"), undefined);
  assert.equal(nextRefinementTier("high"), undefined);
  assert.equal(nextRefinementTier("standard"), "high");
  assert.equal(nextRefinementTier("coarse"), "standard");
  assert.equal(nextRefinementTier("standard", 1.2), undefined);

  const names = Array.from({ length: MAX_REFINE_DEFS + 5 }, (_, i) => `Part_${i}`);
  const basePlan = makeFakePlan(names, "b");
  const headPlan = makeFakePlan(names, "h");
  const scene = makeSceneFor(names);
  const report = makeReport({
    changes: [
      {
        category: "geometry_inconclusive",
        level: "part",
        name: "Part_2",
        occ: { base: [2], head: [2] },
      },
    ],
    remarks: [
      {
        kind: "cad_threshold_unverified",
        text: "unverified",
        differs: true,
        parts: names.map((name, i) => ({ name, count: 1, mm: 0.05 + i * 0.001 })),
      },
    ],
  });

  // Skip on high/ultra.
  assert.equal(
    selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "high" }).targetTier,
    undefined,
  );
  assert.equal(
    selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "ultra" }).targetTier,
    undefined,
  );

  // Skip when no unverified or inconclusive entries.
  assert.equal(
    selectRefinementDefs(makeReport(), scene, basePlan, headPlan, { pass1Tier: "standard" }).targetTier,
    undefined,
  );

  const selected = selectRefinementDefs(report, scene, basePlan, headPlan, { pass1Tier: "standard" });
  assert.equal(selected.targetTier, "high");
  assert.equal(selected.baseDefIds.length, MAX_REFINE_DEFS);
  assert.equal(selected.headDefIds.length, MAX_REFINE_DEFS);
  assert.equal(selected.capped, true);
  // Prioritizes geometry_inconclusive Part_2 first.
  assert.equal(selected.baseDefIds[0], "b-2");
  assert.equal(selected.headDefIds[0], "h-2");
});

// ---------------------------------------------------------------------------
// 5. runTwoPhaseSplitCompare
// ---------------------------------------------------------------------------

test("runTwoPhaseSplitCompare keeps honest error_bounds on mixed refinement and updates on full refinement", async () => {
  const names = ["Bracket", "Plate", "Pin"];
  const basePlan = makeFakePlan(names, "b");
  const headPlan = makeFakePlan(names, "h");
  const scene = makeSceneFor(names);
  const pass1Report = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true, parts: [{ name: "Bracket", count: 1, mm: 0.04 }] }],
  });

  const mixedOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
      out: { report: pass1Report, scene, timing: { readMs: 10, diffMs: 5 } },
    }),
    tessellateSubset: async (_side, defIds) => {
      assert.equal(defIds.length, 1);
      return new Map(defIds.map((id) => [id, { defId: id, meshes: [] }]));
    },
    compareRefined: async (_b, _h, meta) => {
      assert.equal(meta.mixedDeflection, true);
      assert.equal(meta.effectiveDeflection, 0.1);
      // Even if downstream tried to claim 0.02, runTwoPhaseSplitCompare must enforce 0.1 and omit precisionTier.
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
  assert.ok(mixedOut.report.notes.some((n) => n.includes("remaining parts kept Pass-1 0.1 mm deflection")));

  // Full refinement updates both tessellationDeflectionMm and precisionTier.
  const allReport = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true, parts: names.map((name) => ({ name, count: 1, mm: 0.04 })) }],
  });
  const fullOut = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
      out: { report: allReport, scene, timing: { readMs: 10, diffMs: 5 } },
    }),
    tessellateSubset: async (_side, defIds) => new Map(defIds.map((id) => [id, { defId: id, meshes: [] }])),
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
  assert.equal(fullOut.refinement.mixed, false);
  assert.equal(fullOut.report.error_bounds.tessellationDeflectionMm, 0.02);
  assert.equal(fullOut.report.error_bounds.precisionTier, "high");
});

test("runTwoPhaseSplitCompare preserves Pass-1 on Pass-2 failure/timeout and rethrows user abort", async () => {
  const names = ["Bracket", "Plate"];
  const basePlan = makeFakePlan(names, "b");
  const headPlan = makeFakePlan(names, "h");
  const scene = makeSceneFor(names);
  const pass1Report = makeReport({
    remarks: [{ kind: "cad_threshold_unverified", text: "gap", differs: true, parts: [{ name: "Bracket", count: 1, mm: 0.04 }] }],
  });

  const preserved = await runTwoPhaseSplitCompare({
    basePlan,
    headPlan,
    pass1Tier: "standard",
    runPass1: async () => ({
      baseResults: new Map(basePlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
      headResults: new Map(headPlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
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
  assert.equal(preserved.refinement.applied, false);
  assert.equal(preserved.report.remarks[0].kind, "cad_threshold_unverified");
  assert.ok(preserved.report.notes.some((n) => n.includes(PASS2_FALLBACK_MARKER) && n.includes("datum diff")));

  const ac = new AbortController();
  await assert.rejects(
    runTwoPhaseSplitCompare({
      basePlan,
      headPlan,
      pass1Tier: "standard",
      signal: ac.signal,
      runPass1: async () => ({
        baseResults: new Map(basePlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
        headResults: new Map(headPlan.definitions.map((d) => [d.defId, { defId: d.defId, meshes: [] }])),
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
// 6. Real occt-import-js end-to-end split pool -> finalizeCadRead -> compare()
// ---------------------------------------------------------------------------

test("real occt-import-js end-to-end gantry-review split pool matches unsplit compare()", async () => {
  const api = await getKernel();
  const reader = async () => api;
  const baseBytes = loadFixture("../../examples/gantry-review/base.step");
  const headBytes = loadFixture("../../examples/gantry-review/head.step");
  const baseInput = { name: "base.step", bytes: baseBytes };
  const headInput = { name: "head.step", bytes: headBytes };

  const decision = decidePairSplitMode(baseBytes, headBytes, { cores: 4, warm: true, memoryBudgetMb: 512 });
  assert.equal(decision.mode, "split");

  const runSide = async (plan) => {
    const defById = new Map(plan.definitions.map((d) => [d.defId, d]));
    const jobs = plan.lptOrder.map((id) => defById.get(id));
    const list = await runLptWorkerPool(
      jobs,
      decision.workerPlan.workers,
      async (def) => {
        const r = api.ReadStepFile(def.stepBytes, OCCT_PARAMS);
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

  const splitOut = await compare(baseInput, headInput, reader, defaults, () => {}, undefined, {
    preParsed: { base: parsedBase, head: parsedHead },
    precisionTier: "standard",
  });
  const unsplitOut = await compare(baseInput, headInput, reader, defaults);

  assert.equal(splitOut.report.counts.geometry_modified, unsplitOut.report.counts.geometry_modified);
  assert.equal(splitOut.report.counts.added, unsplitOut.report.counts.added);
  assert.equal(splitOut.report.counts.removed, unsplitOut.report.counts.removed);
  assert.equal(splitOut.report.counts.quantity_changed, unsplitOut.report.counts.quantity_changed);
  // stepSplit preserves NAUO occurrence names (m5_0..m5_3) rather than collapsing to PRODUCT.name
  // (m5_screw), so all 15 moved carriage parts resolve their exact 70 mm shift (unsplit matches 13).
  assert.equal(splitOut.report.counts.position_modified, 15);
  assert.equal(unsplitOut.report.counts.position_modified, 13);
  for (const ch of splitOut.report.changes.filter((c) => c.category === "position_modified")) {
    assert.ok(Math.abs(ch.evidence.centroid_moved_mm - 70) < 0.01, `${ch.name} moved ${ch.evidence.centroid_moved_mm}`);
  }
  // Identical sampled deviations on both reshaped carriage plates.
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
  assert.ok(splitOut.report.error_bounds.significanceThresholdMm === defaults.tolerance);
  assert.deepEqual(splitOut.report.error_bounds.scaleBracket, unsplitOut.report.error_bounds.scaleBracket);
});
