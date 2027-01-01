import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import occt from "occt-import-js";
import { OCCT_PARAMS, PRECISION_PROFILES, PRECISION_TIERS, resolveOcctParams } from "../src/approx/flatten.ts";
import { adaptivePrecision, budget, counted } from "../src/formats/budget.ts";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { model } from "../src/formats/model.ts";
import { flatGapDetails, remeshed } from "../src/formats/remeshed.ts";
import { defaults, PRECISION_MODES, SCALE_BRACKETS, scaleBracket, validate } from "../src/formats/settings.ts";
import { openResult } from "../src/lib/checkResult.ts";
import { pack } from "../src/lib/packed.ts";

let cad;
const reader = () => (cad ??= occt());
const thresholdFile = (name, ext) => ({
  name: `${name}.${ext}`,
  bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/cad-threshold-uncertainty/${name}.${ext}`, import.meta.url))),
});

test("PRECISION_PROFILES and resolveOcctParams match spec and stay immutable", () => {
  assert.deepEqual(PRECISION_PROFILES.ultra, {
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.01,
    angularDeflection: 0.20,
  });
  assert.deepEqual(PRECISION_PROFILES.high, {
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.02,
    angularDeflection: 0.25,
  });
  assert.deepEqual(PRECISION_PROFILES.standard, {
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.1,
    angularDeflection: 0.5,
  });
  assert.deepEqual(PRECISION_PROFILES.coarse, {
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.25,
    angularDeflection: 0.70,
  });
  assert.deepEqual(OCCT_PARAMS, PRECISION_PROFILES.standard);
  assert.deepEqual(resolveOcctParams(), PRECISION_PROFILES.standard);

  const copy = resolveOcctParams("ultra");
  copy.linearDeflection = 99;
  assert.equal(PRECISION_PROFILES.ultra.linearDeflection, 0.01);
  assert.ok(Object.isFrozen(PRECISION_TIERS));
  assert.ok(Object.isFrozen(PRECISION_MODES));
  assert.ok(Object.isFrozen(PRECISION_PROFILES));
  for (const tier of PRECISION_TIERS) assert.ok(Object.isFrozen(PRECISION_PROFILES[tier]));
  assert.throws(() => resolveOcctParams("bogus"), /Invalid precision tier/);
  assert.throws(() => resolveOcctParams("toString"), /Invalid precision tier/);
});

test("scaleBracket maps all ISO 2768-1 bands and boundary values", () => {
  assert.equal(SCALE_BRACKETS.length, 4);
  assert.ok(Object.isFrozen(SCALE_BRACKETS));
  for (const b of SCALE_BRACKETS) assert.ok(Object.isFrozen(b));
  const cases = [
    [-10, "micro", 0.02],
    [-Infinity, "micro", 0.02],
    [Number.NaN, "micro", 0.02],
    [0, "micro", 0.02],
    [19.999, "micro", 0.02],
    [20, "standard", 0.15],
    [500, "standard", 0.15],
    [500.001, "large", 0.50],
    [5000, "large", 0.50],
    [5000.001, "site", 2.0],
    [Infinity, "site", 2.0],
  ];
  for (const [extent, name, threshold] of cases) {
    const bracket = scaleBracket(extent);
    assert.equal(bracket.name, name, `extent=${extent}`);
    assert.equal(bracket.defaultThresholdMm, threshold, `extent=${extent}`);
  }
});

test("validate accepts valid precision modes and rejects invalid ones", () => {
  for (const precision of [undefined, "auto", "ultra", "high", "standard", "coarse"]) {
    assert.doesNotThrow(() => validate({ ...defaults, precision }));
  }
  for (const precision of ["fast", "ULTRA", "", 123]) {
    assert.throws(() => validate({ ...defaults, precision }), /precision mode/i);
  }
});

test("adaptivePrecision selects tiers across sizes, headroom, refusals, and overrides", () => {
  const mk = (faces, curvedFaces, mb, kernel = 30 + 0.1 * faces) => ({
    type: "step",
    mb,
    faces,
    curvedFaces,
    kernel,
    low: Math.max(30, 0.75 * kernel),
  });
  const laptop = { memory: 8, touch: false, touches: 0, apple: false };

  // Tiny / small -> ultra
  const tiny = mk(50, 20, 1);
  assert.equal(adaptivePrecision(tiny, tiny, budget(tiny, tiny, laptop), { mode: "auto" }).tier, "ultra");
  assert.equal(adaptivePrecision(mk(200, 80, 5), mk(200, 80, 5), undefined, { mode: "auto" }).tier, "ultra");

  // Medium -> high
  const medium = mk(201, 80, 5);
  assert.equal(adaptivePrecision(medium, medium, budget(medium, medium, laptop), { mode: "auto" }).tier, "high");
  assert.equal(adaptivePrecision(mk(1000, 400, 20), mk(1000, 400, 20), undefined, { mode: "auto" }).tier, "high");

  // Large -> standard
  const large = mk(1001, 400, 20);
  assert.equal(adaptivePrecision(large, large, undefined, { mode: "auto" }).tier, "standard");
  assert.equal(adaptivePrecision(mk(4000, 800, 60), mk(4000, 800, 60), undefined, { mode: "auto" }).tier, "standard");

  // Heavy -> coarse
  assert.equal(adaptivePrecision(mk(16000, 5000, 60), mk(16000, 5000, 60), undefined, { mode: "auto" }).tier, "standard");
  assert.equal(adaptivePrecision(mk(16001, 5000, 60), mk(16001, 5000, 60), undefined, { mode: "auto" }).tier, "coarse");
  const many = mk(4001, 800, 60), room = (share) => ({ mode: "auto", maxMemoryMb: share * many.kernel });
  assert.deepEqual([1.3, 1.4].map((share) => adaptivePrecision(many, many, undefined, room(share)).tier), ["coarse", "standard"]);
  assert.equal(adaptivePrecision(mk(100, 10, 61), mk(100, 10, 61), undefined, { mode: "auto" }).tier, "coarse");

  // Tight headroom -> coarse
  assert.equal(adaptivePrecision(tiny, tiny, undefined, { mode: "auto", maxMemoryMb: 40 }).tier, "coarse");

  // Refused plan -> coarse
  assert.equal(adaptivePrecision(tiny, tiny, { refuse: "No room" }, { mode: "auto" }).tier, "coarse");

  // Explicit override always honored (even when plan is refused)
  assert.equal(adaptivePrecision(tiny, tiny, { refuse: "No room" }, { mode: "high" }).tier, "high");
  assert.equal(adaptivePrecision(mk(5000, 2000, 80), mk(5000, 2000, 80), undefined, { mode: "ultra" }).tier, "ultra");

  // Non-CAD mesh formats -> standard
  const stl = counted({ name: "part.stl", bytes: new Uint8Array(1024) });
  assert.equal(adaptivePrecision(stl, stl, undefined, { mode: "auto" }).tier, "standard");

  // Reason is always factual and non-empty
  assert.ok(adaptivePrecision(tiny, tiny, undefined, { mode: "auto" }).reason.length > 0);
});

test("remeshed and flatGapDetails respect dynamic linearDeflection parameter", () => {
  // Build a closed extruded 20-gon prism (radius 10 mm, height 10 mm):
  // Side normal angle = 2*pi/20 = 18 deg (< CURVE=35 deg),
  // edge width ~ 3.14 mm, half*tan(9 deg) ~ 0.124 mm cut (lies between 4*0.01=0.04 and 4*0.1=0.4).
  const n = 20, r = 10, h = 10;
  const positions = [];
  const index = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    positions.push(r * Math.cos(a), r * Math.sin(a), 0);
    positions.push(r * Math.cos(a), r * Math.sin(a), h);
  }
  const botCenter = positions.length / 3;
  positions.push(0, 0, 0);
  const topCenter = positions.length / 3;
  positions.push(0, 0, h);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const b0 = 2 * i, t0 = b0 + 1, b1 = 2 * j, t1 = b1 + 1;
    index.push(b0, b1, t1, b0, t1, t0);
    index.push(botCenter, b1, b0);
    index.push(topCenter, t0, t1);
  }
  const part = {
    name: "prism",
    node: "prism",
    path: ["prism"],
    positions: new Float32Array(positions),
    index: new Uint32Array(index),
  };

  assert.equal(flatGapDetails(part, part, [0, 0, 0], 0.1).allFlat, false);
  assert.equal(flatGapDetails(part, part, [0, 0, 0], 0.01).allFlat, true);
  // Default remains OCCT_PARAMS.linearDeflection (0.1)
  assert.equal(flatGapDetails(part, part, [0, 0, 0]).allFlat, false);
  const res = remeshed(part, part, [0, 0, 0], 500, true, 0, 0.01);
  assert.ok(res && res.gap < 1e-12);
  // A 0.005 mm height shift on the flat end cap is measured accurately under both deflections,
  // while only ultra (0.01) treats the 20-gon side facets as flat (4*0.01 = 0.04 < 0.124 < 0.4 = 4*0.1).
  const shiftedPositions = new Float32Array(positions);
  for (let i = 2; i < shiftedPositions.length; i += 3) if (shiftedPositions[i] === h) shiftedPositions[i] = h + 0.005;
  const shifted = { ...part, positions: shiftedPositions };
  const gStd = flatGapDetails(part, shifted, [0, 0, 0], 0.1);
  const gUltra = flatGapDetails(part, shifted, [0, 0, 0], 0.01);
  assert.equal(gStd.allFlat, false);
  assert.equal(gUltra.allFlat, true);
  assert.ok(Math.abs(gUltra.gap - 0.005) < 1e-4);
});

test("compare on cad-threshold-uncertainty separates error_bounds and tightens under auto", async () => {
  const base = thresholdFile("base", "step");
  const head = thresholdFile("head", "step");

  const std = await compare(base, head, reader, { ...defaults, precision: "standard" });
  const omitted = await compare(base, head, reader, defaults);
  const auto = await compare(base, head, reader, { ...defaults, precision: "auto" });

  // standard and omitted preserve cad_threshold_unverified behavior
  for (const res of [std, omitted]) {
    assert.equal(res.report.changes.length, 0);
    assert.ok(res.report.remarks?.some((r) => r.kind === "cad_threshold_unverified"));
    assert.equal(res.report.coverage.state, "inconclusive");
    assert.equal(res.report.error_bounds.precisionTier, "standard");
    assert.equal(res.report.error_bounds.tessellationDeflectionMm, 0.1);
    assert.equal(res.report.error_bounds.significanceThresholdMm, 0.15);
    assert.equal(res.report.error_bounds.scaleBracket, "standard");
    assert.ok(res.report.error_bounds.sourcePrecisionMm > 0);
    assert.ok(res.report.error_bounds.numericalErrorMm > 0);
    assert.ok(res.report.error_bounds.numericalErrorMm < res.report.error_bounds.tessellationDeflectionMm);
    assert.ok(res.report.error_bounds.tessellationDeflectionMm < res.report.error_bounds.significanceThresholdMm);
  }

  // auto selects ultra (0.01 mm) on this tiny curved STEP pair and detects the 0.16 mm cut
  assert.deepEqual(auto.report.changes.map((c) => c.category), ["geometry_modified"]);
  assert.ok(!auto.report.remarks?.some((r) => r.kind === "cad_threshold_unverified"));
  assert.equal(auto.report.coverage.state, "limited");
  assert.equal(auto.report.error_bounds.precisionTier, "ultra");
  assert.equal(auto.report.error_bounds.tessellationDeflectionMm, 0.01);
  assert.equal(auto.report.error_bounds.significanceThresholdMm, 0.15);
  assert.equal(auto.report.error_bounds.scaleBracket, "standard");

  // CPR1 round-trip preserves error_bounds and precision
  outlined(auto.scene);
  const settings = { ...defaults, precision: "auto" };
  const packed = pack({
    made: { by: "site", app: "5776f19", at: "2026-12-27T07:00Z" },
    title: "Adaptive precision check",
    files: { old: base.name, new: head.name },
    formats: ["step", "step"],
    settings,
    notes: auto.report.notes ?? [],
    report: auto.report,
    scene: auto.scene,
  });
  const restored = openResult(packed);
  assert.deepEqual(restored.report.error_bounds, auto.report.error_bounds);
  assert.equal(restored.settings.precision, "auto");

  // Older CPR1 reports without error_bounds / precision still open cleanly
  const legacyReport = { ...auto.report };
  delete legacyReport.error_bounds;
  const legacySettings = { base: "mm", head: "mm", tolerance: 0.15 };
  const legacyRestored = openResult(pack({
    made: { by: "site", app: "5776f19", at: "2026-12-27T07:00Z" },
    title: "Legacy check",
    files: { old: base.name, new: head.name },
    formats: ["step", "step"],
    settings: legacySettings,
    notes: legacyReport.notes ?? [],
    report: legacyReport,
    scene: auto.scene,
  }));
  assert.equal(legacyRestored.report.error_bounds, undefined);
  assert.equal(legacyRestored.settings.precision, undefined);
});

test("compare handles asymmetric/unknown second-worker deflections and mixed CAD+mesh honestly", async () => {
  const base = thresholdFile("base", "step");
  const head = thresholdFile("head", "step");

  // Case 1: second worker ran at standard (0.1) while auto resolved ultra (0.01) for base.
  const headStd = await model(head, "mm", reader, resolveOcctParams("standard"));
  assert.equal(headStd.linearDeflection, 0.1);
  const asym = await compare(base, head, reader, { ...defaults, precision: "auto" }, () => {}, async () => headStd);
  assert.equal(asym.report.error_bounds.tessellationDeflectionMm, 0.1);
  assert.equal(asym.report.error_bounds.precisionTier, undefined);

  // Case 2a: auto + second worker without linearDeflection -> omit deflection/tier and stay inconclusive.
  const headUnknown = { parts: headStd.parts };
  const unknownAuto = await compare(base, head, reader, { ...defaults, precision: "auto" }, () => {}, async () => headUnknown);
  assert.equal(unknownAuto.report.error_bounds.tessellationDeflectionMm, undefined);
  assert.equal(unknownAuto.report.error_bounds.precisionTier, undefined);
  assert.deepEqual(unknownAuto.report.changes.map((c) => c.category), ["geometry_inconclusive"]);
  assert.equal(unknownAuto.report.coverage.state, "inconclusive");

  // Case 2b: standard + second worker without linearDeflection -> omit deflection/tier and refuse allFlat (cad_threshold_unverified).
  const unknownStd = await compare(base, head, reader, { ...defaults, precision: "standard" }, () => {}, async () => headUnknown);
  assert.equal(unknownStd.report.error_bounds.tessellationDeflectionMm, undefined);
  assert.equal(unknownStd.report.error_bounds.precisionTier, undefined);
  assert.ok(unknownStd.report.remarks?.some((r) => r.kind === "cad_threshold_unverified"));
  assert.equal(unknownStd.report.coverage.state, "inconclusive");

  // Case 3: mixed STEP + STL must not imply the mesh shares the CAD kernel's deflection.
  const triCount = headStd.parts[0].index.length / 3;
  const buf = new ArrayBuffer(84 + 50 * triCount);
  const view = new DataView(buf);
  view.setUint32(80, triCount, true);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = headStd.parts[0].index[3 * t + k];
      for (let c = 0; c < 3; c++) view.setFloat32(96 + 50 * t + 12 * k + 4 * c, headStd.parts[0].positions[3 * vi + c], true);
    }
  }
  const mixed = await compare(base, { name: "head.stl", bytes: new Uint8Array(buf) }, reader, { ...defaults, precision: "auto" });
  assert.equal(mixed.report.error_bounds.tessellationDeflectionMm, undefined);
  assert.equal(mixed.report.error_bounds.precisionTier, undefined);
});
