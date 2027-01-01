import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { contents } from "../contents.ts";
import { Unsupported } from "../unsupported.ts";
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
  for (const version of ["AC1014", "AC1009", "AC1035"]) await assert.rejects(read(drawn(), {}, start(version)), refused(/AutoCAD 2000 to 2018/));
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

test("a spline whose control points the library works out in another way is refused", async () => {
  const spline = (flags, more = [], knots = [0, 0, 0, 0, 1, 2, 2, 2, 2]) => read(drawn(entity("SPLINE", 5, "30", 8, "0", 70, flags, 71, 3,
    ...knots.flatMap((k) => [40, k]), ...[[0, 0], [1, 2], [2, 2], [3, 0], [4, 1]].flatMap(([x, y]) => [10, x, 20, y]), ...more)));
  const points = [11, 0, 21, 0, 11, 2, 21, 1, 11, 4, 21, 1], ends = (long) => [12, long, 22, 0, 13, 0, 23, 1];
  for (const good of [[8], [1064, points], [1064, [...points, ...ends(1), 44, 1e-10]], [1065, [...points, ...ends(1)]], [11]]) await spline(...good);
  for (const bad of [[1064, [...points, 44, 0.5]], [1064, [...points, ...ends(5)]], [1065, points], [11, [], [0, 0, 0, 0, 1, 3, 3, 3, 3]]])
    await assert.rejects(spline(...bad), refused(/^A spline of this DWG .* as DXF/));
});
