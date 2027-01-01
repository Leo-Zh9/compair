import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { contents } from "../contents.ts";
import { spline } from "../spline.ts";
import { Unsupported } from "../unsupported.ts";
import { corrected } from "./splines.ts";
import { dwgReader } from "../../../scripts/dwg-reader.mjs";

const noCad = async () => assert.fail("no CAD kernel needed for a drawing");
const real = Object.assign(noCad.bind(), { dwg: dwgReader });
const saved = (year) => ({ name: "title.dwg", bytes: new Uint8Array(readFileSync(new URL(`../../../../fixtures/dwg/attrib-${year}.dwg`, import.meta.url))) });
const dxf = (...rows) => ["  0", "SECTION", "  2", "HEADER", "  9", "$INSUNITS", " 70", "     4", "  0", "ENDSEC", ...rows, "  0", "EOF", ""].join("\r\n");
const section = (name, ...entities) => ["  0", "SECTION", "  2", name, ...entities.flat(), "  0", "ENDSEC"];
// An entity as the library writes it: each code in three letters.
const entity = (type, ...tags) => ["  0", type, ...tags.map((tag, i) => (i % 2 ? String(tag) : String(tag).padStart(3)))];
const line = entity("LINE", 5, "2F", 8, "0", 10, 0, 20, 0, 11, 10, 21, 0);
const frame = (x) => dxf(
  ...section("BLOCKS", entity("BLOCK", 2, "TB", 10, 0, 20, 0), entity("LWPOLYLINE", 5, "2DC", 8, "0", 90, 4, 70, 1, 10, 0, 20, 0, 10, 180, 20, 0, 10, 180, 20, 40, 10, 0, 20, 40), entity("ENDBLK")),
  ...section("ENTITIES", entity("INSERT", 5, "2E4", 8, "0", 2, "TB", 10, x, 20, 0)),
);

// A DWG whose reader gives this answer
const start = (version, flags = 0) => Uint8Array.from({ length: 32 }, (_, i) => (i === 24 ? flags : version.charCodeAt(i) || 0));
const read = (text, more = {}, bytes = start("AC1032")) => {
  const file = { name: "a.dwg", bytes }, answer = { dxf: new TextEncoder().encode(text), skippedRecords: 0, diagnostics: [], ...more };
  return compare(file, file, Object.assign(noCad.bind(), { dwg: async () => () => answer }));
};
const drawn = (...entities) => dxf(...section("ENTITIES", line, ...entities));
const refused = (pattern) => (error) => error instanceof Unsupported && pattern.test(error.message);

test("a DWG is the same drawing as a DXF or a DWG of another version, and its texts are then only counted", async () => {
  for (const other of [saved(2013), { name: "title.dxf", bytes: new TextEncoder().encode(frame(0)) }]) {
    const { report } = await compare(saved(2018), other, real);
    assert.deepEqual(report.changes, []);
    assert.match(report.remarks[0].text, /^Not compared.*: 2 attribute definitions, 2 block attributes\./);
  }
  const moved = await compare(saved(2018), { name: "title.dxf", bytes: new TextEncoder().encode(frame(5)) }, real);
  assert.deepEqual(moved.report.changes.map((c) => [c.name, c.before, c.after]), [["TB 2E4", "0, 0", "5, 0"]]);
  const same = await compare(saved(2018), saved(2018), real);
  assert.match(same.report.remarks[0].text, /^Left out: 2 attribute definitions, 2 block attributes\. The same in both files\.$/);
  assert.match(same.report.notes[0], /^DWG centerlines/);
  assert.equal(await contents(saved(2018), "mm", real), undefined);
});

test("a DWG that cannot be read whole is refused", async () => {
  const cut = { name: "cut.dwg", bytes: saved(2018).bytes.subarray(0, 20_000) };
  await assert.rejects(compare(cut, cut, real), /^Error: (This DWG file cannot be read|Parts of this DWG cannot be read)/);
  await assert.rejects(read(drawn(), { skippedRecords: 1 }), refused(/^Parts of this DWG/));
  await assert.rejects(read(drawn(), { diagnostics: [{ code: "checksum-mismatch" }] }), refused(/^Parts of this DWG/));
  await read(drawn(), { diagnostics: [{ code: "auxiliary-object-preserved" }] });
  await assert.rejects(read(drawn(), {}, start("AC1032", 1)), refused(/has a password/));
  for (const version of ["AC1009", "AC1035"]) await assert.rejects(read(drawn(), {}, start(version)), refused(/AutoCAD R13 to 2018/));
  await assert.rejects(read(drawn(), {}, start("%PDF-1")), /This is not a DWG file/);
});

test("what the library would leave out or what is not drawn is said", async () => {
  const wall = (used) => dxf(...section("CLASSES", entity("CLASS", 1, "AEC_WALL", 2, "AecDbWall", 281, used), entity("CLASS", 1, "LAYOUT", 281, 1)), ...section("ENTITIES", line));
  await assert.rejects(read(wall(1)), refused(/AutoCAD Architecture/));
  await read(wall(0));
  await assert.rejects(read(drawn(entity("3DSOLID", 5, "30", 8, "0"))), refused(/^This DWG holds 3D solids, .* as STEP\.$/));
  await assert.rejects(read(drawn(entity("3DFACE", 5, "30", 8, "0"))), refused(/^Unsupported DWG entity 3DFACE/));
  await assert.rejects(read(dxf(...section("ENTITIES"))), /This DWG has no shapes in model space\./);
  await assert.rejects(read(drawn(entity("CIRCLE", 5, "30", 8, "0", 10, 0, 20, 0))), /^Error: A shape in the DWG lacks a value \(CIRCLE\)\. Export it again\.$/);
  await assert.rejects(read(drawn(entity("NEWSHAPE", 5, "30", 8, "0", 60, 1, 40, "nan"))), /^Error: A number in the DWG cannot be read\. Export it again\.$/);
});

// The tags of a spline with these points on it, whose knots are the distances along it, as the library writes it.
const passing = (flags, points, more = {}) => {
  const steps = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1])), at = steps.reduce((all, step) => [...all, all.at(-1) + step], [0]);
  const coordinates = (code, list) => ({ [code]: list.map(([x]) => x), [code + 10]: list.map(([, y]) => y) });
  return { 70: [flags], 71: [3], 40: [0, 0, 0, ...at, at.at(-1), at.at(-1), at.at(-1)], ...coordinates(10, Array(points.length + 2).fill([0, 0])), ...coordinates(11, points), ...more };
};
const fixed = (tags) => corrected((code) => (tags[code] ?? []).map(String));
const course = (tags, control) => spline(control, 3, tags[40], control.map(() => 1)).curve.at;
const near = (a, b, by = 1e-9) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < by, a + " is not " + b);
const along = (list) => list.slice(1).reduce((all, p, i) => [...all, all.at(-1) + Math.hypot(p[0] - list[i][0], p[1] - list[i][1])], [0]);

test("a spline passes through its points, in the directions and with the speed that the file has", () => {
  const points = [[0, 0], [11, 7], [24, -4], [36, 12], [52, 5]], at = along(points);
  for (const more of [{ 12: [3], 22: [4] }, { 12: [3], 22: [4], 13: [0.6], 23: [-0.8] }]) {
    const tags = passing(1064, points, more), control = fixed(tags), curve = course(tags, control);
    points.forEach((p, i) => near(curve(at[i] / at.at(-1)), p));
    near([0, 1].map((k) => ((control[1][k] - control[0][k]) * 3) / at[1]), [3, 4]);
    if (more[13]) near([0, 1].map((k) => ((control.at(-1)[k] - control.at(-2)[k]) * 3) / (at[4] - at[3])), [0.6, -0.8]);
  }
  assert.equal(fixed(passing(1064, points)), undefined);
});

test("a ring with uneven knots is the same curve from whichever knot it starts", () => {
  const ring = [[0, 0], [23, -3], [30, 19], [9, 26], [-5, 14]], steps = [23, 9, 22, 18, 5], n = ring.length;
  // What the library makes of it: as if all steps were the same
  const opened = (s) => {
    const d = ring.map((_, i) => ring[(i + s) % n]), h = steps.map((_, i) => steps[(i + s) % n]), part = (p, q, t) => p.map((x, k) => x + t * (q[k] - x));
    const after = part(d[0], d[1], 1 / 3), before = part(d[0], d[n - 1], 1 / 3), at = h.reduce((all, step) => [...all, all.at(-1) + step], [0]);
    const control = [part(before, after, 0.5), after, ...d.slice(1), before, part(before, after, 0.5)];
    return { 70: [11], 71: [3], 40: [0, 0, 0, ...at, at[n], at[n], at[n]], 10: control.map(([x]) => x), 20: control.map(([, y]) => y) };
  };
  const [one, other] = [0, 2].map((s) => course(opened(s), fixed(opened(s)))), all = steps.reduce((sum, v) => sum + v), shift = (steps[0] + steps[1]) / all;
  for (let t = 0; t < 1; t += 0.05) near(one((t + shift) % 1), other(t));
  // Too small beside its place, and with two knots at one place
  const far = opened(0), twice = opened(0);
  for (const code of [10, 20]) far[code] = far[code].map((v) => v / 35 + 5e9);
  twice[40] = twice[40].map((v, i) => (i === 4 ? 0 : v));
  for (const tags of [far, twice]) assert.equal(fixed(tags), "unknown");
  assert.equal(fixed({ ...opened(0), 10: opened(0)[10].map((x, i) => x + +(i === 1)) }), undefined, "one that was open in the file stays as it is");
});

test("a closed spline with even knots stays as the library gives it, also with weights or of degree 2", () => {
  const tags = (degree, knots, points, weights = []) => ({ 70: [11], 71: [degree], 40: knots, 41: weights, 10: points.map(([x]) => x), 20: points.map(([, y]) => y) });
  const circle = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]], s = Math.SQRT1_2;
  assert.equal(fixed(tags(2, [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], circle, [1, s, 1, s, 1, s, 1, s, 1])), undefined);
  assert.equal(fixed(tags(2, [0, 0, 0, 1, 2, 3, 4, 4, 4], [[0.5, 0], [1, 0], [1, 1], [0, 1], [0, 0], [0.5, 0]])), undefined);
  assert.equal(fixed(tags(3, [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 3, 3], [...circle.slice(0, 7), [1, 0]], [1, 0.5, 1, 1, 1, 1, 0.5, 1])), undefined);
  assert.equal(fixed(tags(2, [0, 0, 0, 1, 2, 3, 5, 5, 5], [[0.5, 0], [1, 0], [1, 1], [0, 1], [0, 0], [0.5, 0]])), "unknown");
});

test("the corrected points reach the comparison, and a spline that nobody can work out is refused", async () => {
  const entityOf = (tags) => entity("SPLINE", 5, "30", 8, "0", ...[70, 71, 40].flatMap((code) => tags[code].flatMap((v) => [code, v])), ...[10, 11, 12, 13].flatMap((code) => (tags[code] ?? []).flatMap((x, i) => [code, x, code + 10, tags[code + 10][i], code + 20, 0])), ...(tags[44] ?? []).flatMap((v) => [44, v]));
  const points = [[0, 0], [11, 7], [24, -4]], tags = passing(1064, points, { 12: [3], 22: [4] }), control = fixed(tags);
  const asDxf = { ...tags, 10: control.map(([x]) => x), 20: control.map(([, y]) => y) };
  const answer = { dxf: new TextEncoder().encode(drawn(entityOf(tags))), skippedRecords: 0, diagnostics: [] };
  const { report } = await compare({ name: "a.dwg", bytes: start("AC1032") }, { name: "a.dxf", bytes: new TextEncoder().encode(drawn(entityOf(asDxf))) }, Object.assign(noCad.bind(), { dwg: async () => () => answer }));
  assert.deepEqual(report.changes, []);
  // On a paper layout it is not compared, so there it refuses nothing
  const vague = entityOf({ ...tags, 44: [0.5] }), within = (name, ...placed) => read(dxf(...section("BLOCKS", entity("BLOCK", 2, name, 10, 0, 20, 0), vague, entity("ENDBLK")), ...section("ENTITIES", line, ...placed)));
  const one = await read(drawn([...vague, " 67", "1"]));
  assert.deepEqual([one.report.changes, one.scene.base.length], [[], 1]);
  assert.equal((await within("*Paper_Space8")).scene.base.length, 1);
  await assert.rejects(within("*Paper_Space8", entity("INSERT", 5, "31", 8, "0", 2, "*PAPER_SPACE8", 10, 0, 20, 0)), refused(/^A spline of this DWG/));
  await assert.rejects(within("TB"), refused(/^A spline of this DWG/));
  await assert.rejects(read(dxf(...section("BLOCKS", entity("BLOCK", 2, "*Paper_Space8", 10, 0, 20, 0), entity("ENDBLK")), ...section("ENTITIES", line, vague))), refused(/^A spline of this DWG/));
  for (const bad of [{ ...tags, 44: [0.5] }, { ...tags, 70: [1065] }, { ...tags, 10: [0], 20: [0] }, passing(1065, [...points, points[0]]), passing(1064, [[0, 0], [0, 0], [1, 1]], { 12: [3], 22: [4] })])
    await assert.rejects(read(drawn(entityOf(bad))), refused(/^A spline of this DWG .* as DXF/));
});

test("beside another file, a DWG of R13 or R14 is read in the unit that the other one states", async () => {
  const unit = (id, ...entities) => drawn(...entities).replace("$INSUNITS\r\n 70\r\n     4", "$INSUNITS\r\n 70\r\n     " + id);
  const hole = (y) => entity("CIRCLE", 5, "40", 8, "0", 10, 4, 20, y, 40, 2), old = unit(0, hole(3));
  const run = async (base, head, settings = {}) => {
    const reader = Object.assign(noCad.bind(), { dwg: async () => (bytes) => ({ dxf: new TextEncoder().encode(bytes[6] ? head[1] : base[1]), skippedRecords: 0, diagnostics: [] }) });
    const file = ([version], i) => ({ name: "a.dwg", bytes: start(version).fill(i, 6, 7) });
    const { report } = await compare(file(base, 0), file(head, 1), reader, { base: "mm", head: "mm", tolerance: 0.15, ...settings });
    return [report.changes.map((c) => [c.name, c.before, c.after].join(" | ")), ...(report.remarks ?? []).map(({ text }) => text)];
  };
  const said = (side, release, unit, other) => `The ${side} file is in the format of AutoCAD ${release}, which holds no unit. It was read in ${unit}, the unit of the ${other} file.`;
  assert.deepEqual(await run(["AC1014", old], ["AC1032", unit(6, hole(3))]), [[], said("old", "R14", "meters", "new")]);
  assert.deepEqual(await run(["AC1032", unit(1, hole(3))], ["AC1012", old]), [[], said("new", "R13", "inches", "old")]);
  assert.deepEqual(await run(["AC1014", old], ["AC1015", unit(4, hole(3))]), [[], said("old", "R14", "millimeters", "new")]);
  const [[moved], text] = await run(["AC1014", old], ["AC1032", unit(2, hole(4))]);
  assert.match(moved, /^CIRCLE 40 \| 1219\.2, 914\.4 \| 1219\.2, 1219\.2$/);
  assert.equal(text, said("old", "R14", "feet", "new"));
  // Both are that old, or the other one does not say its unit either
  for (const head of [["AC1012", old], ["AC1032", old]]) assert.deepEqual(await run(["AC1014", old], head), [[]]);
  const [rows, chosen] = await run(["AC1014", old], ["AC1032", unit(4, hole(3))], { base: "in" });
  assert.equal(rows.length, 3);
  assert.equal(chosen, "The old file is in the format of AutoCAD R14, which holds no unit. It was read in inches, as chosen. The new file is in millimeters.");
  // What is flat in millimeters may not be in meters
  await assert.rejects(run(["AC1014", unit(0, entity("LINE", 5, "41", 8, "0", 10, 0, 20, 0, 30, 0.0005, 11, 9, 21, 0))], ["AC1032", unit(6, hole(3))]), /^Error: Use flat DWG model space/);
});

test("the blocks that AutoCAD R13 makes of hatches are explained", async () => {
  const block = [section("BLOCKS", entity("BLOCK", 2, "*X12", 10, 0, 20, 0), line, entity("ENDBLK")), section("ENTITIES", line, entity("INSERT", 5, "A2", 8, "0", 2, "*X12", 10, 0, 20, 5))].flat();
  const run = async (version) => {
    const reader = Object.assign(noCad.bind(), { dwg: async () => (bytes) => ({ dxf: new TextEncoder().encode(bytes[6] ? drawn() : dxf(...block)), skippedRecords: 0, diagnostics: [] }) });
    const { report } = await compare({ name: "a.dwg", bytes: start("AC1012").fill(0, 6, 7) }, { name: "a.dwg", bytes: start(version).fill(1, 6, 7) }, reader);
    assert.equal(report.changes.length, 1);
    return (report.remarks ?? []).some(({ text }) => text.startsWith("The format of AutoCAD R13 holds a hatch as a block named *X."));
  };
  assert.deepEqual([await run("AC1032"), await run("AC1012")], [true, false]);
});
