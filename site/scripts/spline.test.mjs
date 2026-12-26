import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { strToU8 } from "fflate";
import { compare } from "../src/formats/compare.ts";

const noCad = () => {
  throw new Error("Unexpected CAD reader");
};

const dxf = (entities, start = 0x30) => ({
  name: "drawing.dxf",
  bytes: strToU8(
    [
      "0", "SECTION", "2", "ENTITIES",
      ...entities.flatMap((entity, i) => [0, entity[0], 5, (start + i).toString(16), ...entity.slice(1)]),
      "0", "ENDSEC", "0", "EOF",
    ].join("\n"),
  ),
});

const spline = (points, { degree = 3, knots, flags = 8, layer = "0" } = {}) => {
  const n = points.length,
    inner = n - degree;
  knots ??= [
    ...Array(degree).fill(0),
    ...Array.from({ length: inner + 1 }, (_, i) => i),
    ...Array(degree).fill(inner),
  ];
  return [
    "SPLINE", 8, layer, 70, flags, 71, degree, 72, knots.length, 73, n, 74, 0,
    ...knots.flatMap((k) => [40, k]),
    ...points.flatMap(([, , w]) => (w ? [41, w] : [])),
    ...points.flatMap(([x, y]) => [10, x, 20, y, 30, 0]),
  ];
};

const fit = (points, { closed = 0, layer = "0" } = {}) => [
  "SPLINE", 8, layer, 70, closed, 71, 3, 74, points.length,
  ...points.flatMap(([x, y]) => [11, x, 21, y, 31, 0]),
];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

function equalExtentSplines(count, seed) {
  const r = rng(seed);
  return Array.from({ length: count }, (_, i) => {
    const y1 = 10 + ((i * 7) % 80) + r();
    const y2 = 10 + ((i * 13) % 80) + r();
    const x1 = 20 + r() * 20;
    const x2 = 60 + r() * 20;
    return spline([[0, 0], [x1, y1], [x2, y2], [100, 100]]);
  });
}

function sharedMidpointSplines(count, seed) {
  const offset = seed === 1 ? 0 : 0.05;
  return Array.from({ length: count }, (_, i) => {
    // Symmetric around (50, 50), staying strictly inside [0, 0]..[100, 100] with no accidental <= tolerance collisions.
    const dy = (i + 1) * 0.14 + offset;
    return spline([[0, 0], [25, 50 + dy], [75, 50 - dy], [100, 100]]);
  });
}

function scatteredPoints(count, seed) {
  const r = rng(seed);
  return Array.from({ length: count }, () => [+(r() * 1000).toFixed(3), +(r() * 1000).toFixed(3)]);
}

const rows = (result) =>
  result.report.changes.map((c) => [c.name, c.category, c.field ?? "", c.before ?? "", c.after ?? ""]);

test("100 different splines with equal extents finish well under 10 s", async () => {
  const a = dxf(equalExtentSplines(100, 1));
  const b = dxf(equalExtentSplines(100, 2), 0x900);
  const t0 = performance.now();
  const res = await compare(a, b, noCad);
  const ms = performance.now() - t0;
  assert.ok(ms < 10_000, `expected < 10s, took ${ms.toFixed(1)} ms`);
  assert.equal(res.report.changes.length, 200);
});

test("100 different splines with equal extents and matching handles report distances fast", async () => {
  const a = dxf(equalExtentSplines(100, 1));
  const b = dxf(equalExtentSplines(100, 2));
  const t0 = performance.now();
  const res = await compare(a, b, noCad);
  const ms = performance.now() - t0;
  assert.ok(ms < 10_000, `expected < 10s, took ${ms.toFixed(1)} ms`);
  assert.equal(res.report.changes.length, 100);
  for (const c of res.report.changes) {
    assert.equal(c.category, "property_changed");
    assert.match(c.after, /from the old curve/);
  }
});

test("300 different splines with equal extents (and shared midpoint variant) finish well under 10 s", async () => {
  for (const [label, gen] of [
    ["equal extents", equalExtentSplines],
    ["equal extents + shared midpoint", sharedMidpointSplines],
  ]) {
    const a = dxf(gen(300, 1));
    const b = dxf(gen(300, 2), 0x900);
    const t0 = performance.now();
    const res = await compare(a, b, noCad);
    const ms = performance.now() - t0;
    assert.ok(ms < 10_000, `${label}: expected < 10s, took ${ms.toFixed(1)} ms`);
    assert.equal(res.report.changes.length, 600, `${label}: expected all 300 removed + 300 added`);
  }
});

test("equal-extent spline index preserves exact and reversed matches and layer changes", async () => {
  const basePts = Array.from({ length: 100 }, (_, i) => [
    [0, 0],
    [20 + (i % 10), 10 + ((i * 7) % 80)],
    [60 + Math.floor(i / 10), 10 + ((i * 13) % 80)],
    [100, 100],
  ]);
  const oldEnts = basePts.map((pts) => spline(pts));
  // Keep spline 0 reversed (same curve), spline 1 on another layer (same curve), replace the rest.
  const newEnts = basePts.map((pts, i) => {
    if (i === 0) return spline(pts.toReversed());
    if (i === 1) return spline(pts, { layer: "logo" });
    return spline([[0, 0], [35, 12 + ((i * 11) % 75)], [75, 12 + ((i * 17) % 75)], [100, 100]]);
  });
  const res = await compare(dxf(oldEnts), dxf(newEnts, 0x900), noCad);
  const changed = rows(res);
  // 98 removed + 98 added + 1 layer change = 197
  assert.equal(changed.length, 197);
  assert.deepEqual(
    changed.filter(([, , field]) => field === "layer").map((r) => r.slice(2)),
    [["layer", "0", "logo"]],
  );
});

test("one spline with 2,000 scattered control points finishes well under 10 s", async () => {
  const pts = scatteredPoints(2000, 42);
  const edited = pts.with(1000, [pts[1000][0] + 1, pts[1000][1]]);
  const t0 = performance.now();
  const res = await compare(dxf([spline(pts)]), dxf([spline(edited)]), noCad);
  const ms = performance.now() - t0;
  assert.ok(ms < 10_000, `expected < 10s, took ${ms.toFixed(1)} ms`);
  assert.equal(res.report.changes.length, 1);
  assert.match(res.report.changes[0].after, /from the old curve/);

  // Completely different 2,000-point scattered spline also finishes quickly with an honest result or reason.
  const other = scatteredPoints(2000, 43);
  const t1 = performance.now();
  const res2 = await compare(dxf([spline(pts)]), dxf([spline(other)]), noCad);
  const ms2 = performance.now() - t1;
  assert.ok(ms2 < 10_000, `all-different 2000-ctrl: expected < 10s, took ${ms2.toFixed(1)} ms`);
  assert.equal(res2.report.changes.length, 1);
  assert.match(res2.report.changes[0].after, /from the old curve|comparison limit/);
});

test("5,000 scattered fit points finish well under 10 s (unchanged, edited, and replaced)", async () => {
  const pts = scatteredPoints(5000, 99);
  const t0 = performance.now();
  const same = await compare(dxf([fit(pts)]), dxf([fit(pts)]), noCad);
  assert.ok(performance.now() - t0 < 10_000);
  assert.deepEqual(same.report.changes, []);

  const edited = pts.with(2500, [pts[2500][0] + 1, pts[2500][1]]);
  const t1 = performance.now();
  const res = await compare(dxf([fit(pts)]), dxf([fit(edited)]), noCad);
  const ms1 = performance.now() - t1;
  assert.ok(ms1 < 10_000, `edited 5000-fit: expected < 10s, took ${ms1.toFixed(1)} ms`);
  assert.equal(res.report.changes.length, 1);
  assert.match(res.report.changes[0].after, /from the old curve|comparison limit/);

  const other = scatteredPoints(5000, 100);
  const t2 = performance.now();
  const res2 = await compare(dxf([fit(pts)]), dxf([fit(other)]), noCad);
  const ms2 = performance.now() - t2;
  assert.ok(ms2 < 10_000, `all-different 5000-fit: expected < 10s, took ${ms2.toFixed(1)} ms`);
  assert.equal(res2.report.changes.length, 1);
  assert.match(res2.report.changes[0].after, /from the old curve|comparison limit/);
});

test("unchanged and edited spline controls preserve exact reports", async () => {
  const wave = [[0, 0], [10, 20], [30, 25], [45, -10], [60, 5], [70, 30]];
  assert.deepEqual((await compare(dxf([spline(wave)]), dxf([spline(wave)]), noCad)).report.changes, []);
  assert.deepEqual((await compare(dxf([spline(wave)]), dxf([spline(wave.toReversed())], 0x900), noCad)).report.changes, []);

  const moved = await compare(dxf([spline(wave)]), dxf([spline(wave.map(([x, y]) => [x + 5, y - 2]))]), noCad);
  assert.equal(moved.report.changes[0].after, "same shape, moved by 5, -2 mm");

  const bent = await compare(dxf([spline(wave)]), dxf([spline(wave.with(0, [0, -3]))]), noCad);
  assert.equal(bent.report.changes[0].after, "107 mm long, up to about 3 mm from the old curve");

  const straight = [[0, 0], [100, 0], [200, 0], [300, 0]];
  const reparam = await compare(
    dxf([spline(straight)]),
    dxf([spline([[0, 0], [300, 0]], { degree: 1 })]),
    noCad,
  );
  assert.equal(
    reparam.report.changes[0].after,
    "same curve from 2 control points of degree 1 instead of 4 control points of degree 3",
  );
});
