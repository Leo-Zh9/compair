import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { pairError } from "../src/lib/filePair.ts";
import { delta, partName } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

// A layout from cells, each a name with its elements. Lengths are in nanometers, as they are in most files.
const record = (type, format, data = Buffer.alloc(0)) => Buffer.concat([Buffer.from([(data.length + 4) >> 8, (data.length + 4) & 255, type, format]), data]);
const shorts = (...all) => Buffer.concat(all.map((n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; }));
const longs = (...all) => Buffer.concat(all.map((n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; }));
const words = (text) => Buffer.from(text + "\0".repeat(text.length % 2));
function real(value) {
  let power = 64;
  while (value && value < 1 / 16) [value, power] = [value * 16, power - 1];
  while (value >= 1) [value, power] = [value / 16, power + 1];
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE((BigInt(power) << 56n) | BigInt(Math.round(value * 2 ** 53)) << 3n);
  return b;
}
const on = (layer, type = 0x0e, datatype = 20) => [record(0x0d, 2, shorts(layer)), record(type, 2, shorts(datatype))];
const end = record(0x11, 0);
const polygon = (layer, ...points) => Buffer.concat([record(0x08, 0), ...on(layer), record(0x10, 3, longs(...points)), end]);
const box = (layer, x, y, w, h) => polygon(layer, x, y, x + w, y, x + w, y + h, x, y + h, x, y);
const path = (layer, width, ...points) => Buffer.concat([record(0x09, 0), ...on(layer), record(0x0f, 3, longs(width)), record(0x10, 3, longs(...points)), end]);
const text = (layer, words_, x, y) => Buffer.concat([record(0x0c, 0), ...on(layer, 0x16), record(0x10, 3, longs(x, y)), record(0x19, 6, words(words_)), end]);
const place = (name, x, y, angle = 0) =>
  Buffer.concat([record(0x0a, 0), record(0x12, 6, words(name)), record(0x1a, 1, shorts(0)), record(0x1c, 5, real(angle)), record(0x10, 3, longs(x, y)), end]);
const array = (name, columns, rows, step) =>
  Buffer.concat([record(0x0b, 0), record(0x12, 6, words(name)), record(0x13, 2, shorts(columns, rows)), record(0x10, 3, longs(0, 0, columns * step, 0, 0, rows * step)), end]);
const layout = (cells, { unit = 1e-9, library = "LIB", date = 1 } = {}) => Buffer.concat([
  record(0x00, 2, shorts(600)), record(0x01, 2, shorts(...Array(12).fill(date))), record(0x02, 6, words(library)), record(0x03, 5, Buffer.concat([real(unit * 1e6), real(unit)])),
  ...Object.entries(cells).flatMap(([name, elements]) => [record(0x05, 2, shorts(...Array(12).fill(date))), record(0x06, 6, words(name)), ...elements, record(0x07, 0)]),
  record(0x04, 0),
]);
const file = (bytes) => ({ name: "chip.gds", bytes: new Uint8Array(bytes) });
async function rows(old, now) {
  const { report, scene } = await compare(file(old), file(now));
  return changeRows(report, scene).map((row) => [partName(row), delta(row), row.detail].filter(Boolean).join(" | "));
}

const via = [box(67, 0, 0, 170, 170), box(68, -60, -60, 290, 290)];
const top = [box(68, 0, 0, 5000, 400), box(68, 0, 2000, 5000, 400), box(69, 9000, 0, 600, 600), text(68, "VDD", 100, 100), place("via", 200, 200), place("via", 3000, 200), place("nand", 0, 3000)];
const nand = [box(65, 0, 0, 800, 1200), box(66, 300, -100, 150, 1400)];
const cells = { via, nand, top }, base = layout(cells);

test("the same layout written in another way has no changes", async () => {
  const other = [
    layout({ top: [...top].reverse(), nand, via }, { date: 7 }),
    layout({ via, nand, top: [polygon(68, 5000, 400, 5000, 0, 2000, 0, 0, 0, 0, 0, 0, 400, 5000, 400), ...top.slice(1)] }), // another start and direction, and needless points
    layout({ via, nand, top: [box(68, 0, 0, 3000, 400), box(68, 2500, 0, 2500, 400), path(68, 400, 0, 2200, 5000, 2200), ...top.slice(2)] }), // cut in another way
  ];
  for (const one of other) assert.deepEqual(await rows(base, one), []);
  const grid = { via: [place("x", 0, 0), array("x", 3, 2, 500)], x: [box(67, 0, 0, 170, 170)] };
  const singles = [0, 500, 1000].flatMap((x) => [0, 500].map((y) => place("x", x, y)));
  assert.deepEqual(await rows(layout(grid), layout({ ...grid, via: singles })), []);
  const finer = { x: [box(67, 0, 0, 340, 340)], via: [array("x", 3, 2, 1000)] };
  assert.deepEqual(await rows(layout(grid), layout(finer, { unit: 5e-10 })), []);
});

test("each edit is one change, however often its cell is placed", async () => {
  const edit = (i, ...now) => layout({ via, nand, top: [...top.slice(0, i), ...now, ...top.slice(i + 1)] });
  const edits = [
    [edit(2, box(69, 9010, 0, 600, 600)), "1 shape on layer 69/20 in top | Moved 0.01 µm | 9, 0 → 9.01, 0"],
    [edit(2, box(69, 9000, 0, 600, 700)), "1 shape on layer 69/20 in top · outline | Property changed | 4 corners, 0.6 × 0.6 µm → 4 corners, 0.6 × 0.7 µm"],
    [edit(2), "1 shape on layer 69/20 in top | Removed"],
    [edit(2, top[2], box(70, 0, 0, 10, 10)), "1 shape on layer 70/20 in top | Added"],
    [edit(2, box(71, 9000, 0, 600, 600)), "1 shape in top · layer | Property changed | 69/20 → 71/20"],
    [edit(3, text(68, "VSS", 100, 100)), "Text “VSS” on layer 68/20 in top · text | Property changed | VDD → VSS"],
    [edit(5, place("via", 3000, 1200)), "1 × via in top | Moved 1 µm | 3, 0.2 → 3, 1.2"],
    [edit(6, place("nand", 0, 3000, 90)), "1 × nand in top | Turned 90° | 0, 3 at 0° → 0, 3 at 90°"],
    [edit(5), "1 × via in top | Removed"],
    [edit(5, place("nand", 3000, 200)), "1 × nand in top · cell | Property changed | via → nand"],
    [layout({ ...cells, via: [box(67, 0, 0, 180, 180), via[1]] }), "1 shape on layer 67/20 in via · outline | Property changed | 4 corners, 0.17 × 0.17 µm → 4 corners, 0.18 × 0.18 µm"],
    [layout({ via, nand2: nand, top: [...top.slice(0, 6), place("nand2", 0, 3000)] }), "Cell nand | Renamed | name: nand → nand2"],
  ];
  for (const [now, expected] of edits) assert.deepEqual(await rows(base, now), [expected]);
});

test("what is not compared is counted, and a change is drawn in micrometers on its layer", async () => {
  const { report, scene } = await compare(file(base), file(layout({ via, nand, top: [...top, box(70, 1000, 500, 20, 20)] }, { library: "OTHER" })));
  assert.match(report.remarks.map(({ text }) => text).join(" "), /1 library name.*1 library name differs/);
  const added = scene.head.find(({ s }) => s === "added"), { positions } = scene.meshes[added.g];
  assert.match(added.path, /Layer 70\/20/);
  assert.ok(positions.filter((_, i) => i % 3 === 0).every((x) => x > 0.9 && x < 1.1));
  assert.equal(scene.flat, true);
});

test("damaged, endless and foreign files are refused in one sentence", async () => {
  const refused = (bytes, reason) => assert.rejects(compare(file(bytes), file(base)), reason);
  await refused(base.subarray(0, base.length - 30), /damaged or cut off/);
  await refused(layout({ a: [place("b", 0, 0)], b: [place("a", 0, 0)] }), /placed inside itself/);
  await refused(Buffer.concat([layout({ a: [] }).subarray(0, -4), layout({ a: [] }).subarray(-42)]), /defines a cell twice/);
  await refused(Buffer.from("%SEMI-OASIS\r\n"), /Save it as GDSII first/);
  await refused(Buffer.from([0x1f, 0x8b, 8, 0, 0, 0]), /Unpack it first/);
  await refused(Buffer.from("ISO-10303-21;"), /does not begin like one/);
  const named = (name) => pairError({ base: { name, size: 9 } }, {});
  assert.match(named("chip.oas"), /^Save chip\.oas as GDSII first/);
  assert.match(named("chip.gds.gz"), /^Unpack chip\.gds\.gz first/);
});

test("a small file with a billion placements is compared without placing them", async () => {
  const many = (size) => layout({ dot: [box(1, 0, 0, size, size)], top: [array("dot", 30000, 30000, 500)] });
  assert.deepEqual(await rows(many(100), many(90)), ["1 shape on layer 1/20 in dot · outline | Property changed | 4 corners, 0.1 × 0.1 µm → 4 corners, 0.09 × 0.09 µm"]);
});
