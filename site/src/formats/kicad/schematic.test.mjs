import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { changeRows } from "../../lib/rows.ts";
import { delta, partName } from "../../lib/review.ts";

const file = (text, name = "a.kicad_sch") => ({ name, bytes: new TextEncoder().encode(text) });
let ids = 0;
const id = () => `(uuid "${String(++ids).padStart(8, "0")}-0000-4000-8000-000000000000")`;
const [r1, r2, r3, l1] = [1, 2, 3, 4].map((i) => `(uuid "0000000${i}-1111-4000-8000-000000000000")`);

// Pin 1 is at the left and pin 2 at the right. A power symbol has one pin, at its place.
const library = ({ right = 2.54 } = {}) => `(lib_symbols
  (symbol "Device:R" (symbol "R_0_1" (rectangle (start -1 -0.5) (end 1 0.5) (stroke (width 0.2)) (fill (type none))))
    (symbol "R_1_1" ${[["1", -2.54, 0], ["2", right, 180]].map(([n, x, a]) => `(pin passive line (at ${x} 0 ${a}) (length 1.5) (name "~") (number "${n}"))`).join(" ")}))
  (symbol "power:GND" (power) (symbol "GND_1_1" (pin power_in line (at 0 0 270) (length 0) (name "GND") (number "1")))))`;
const symbol = (lib, ref, value, x, y, { angle = 0, own = id(), extra = "" } = {}) => `(symbol (lib_id "${lib}") (at ${x} ${y} ${angle}) (unit 1) (in_bom yes) (on_board yes) ${own}
  (property "Reference" "${ref}" (at ${x} ${y - 2} 0)) (property "Value" "${value}" (at ${x} ${y + 2} 0)) ${extra})`;
const resistor = (ref, x, y, { value = "10k", ...more } = {}) => symbol("Device:R", ref, value, x, y, more);
const ground = (x, y, number = "#PWR01") => symbol("power:GND", number, "GND", x, y);
const wire = (x1, y1, x2, y2) => `(wire (pts (xy ${x1} ${y1}) (xy ${x2} ${y2})) (stroke (width 0) (type default)) ${id()})`;
const label = (name, x, y, own = id(), kind = "label") => `(${kind} "${name}" (at ${x} ${y} 0) ${own})`;
const sheet = (items, { version = 20230121, lib } = {}) => file(`(kicad_sch (version ${version}) (generator eeschema) (paper "A4") ${library(lib)} ${items.flat().join("\n")})`);

async function found(a, b) {
  const { report, scene } = await compare(a, b);
  return { report, rows: changeRows(report, scene).map((row) => [partName(row), delta(row), row.detail].filter(Boolean).join(" | ")) };
}
const rows = async (a, b) => (await found(sheet(a), sheet(b))).rows;

// R1 and R2 in a row, joined by a wire, with a label on it, and R2 to ground
const row = ({ x = 10, name = "OUT" } = {}) => [resistor("R1", x, 10, { own: r1 }), resistor("R2", 30, 10, { own: r2 }), wire(x + 2.54, 10, 27.46, 10), label(name, 20, 10, l1), wire(32.54, 10, 40, 10), ground(40, 10)];

test("a schematic that was saved again has no changes", async () => {
  const again = [ground(40, 10, "#PWR07"), wire(40, 10, 32.54, 10), label("OUT", 20, 10), wire(20, 10, 12.54, 10), wire(20, 10, 27.46, 10), resistor("R2", 30, 10), resistor("R1", 10, 10)];
  const { report, rows } = await found(sheet(row()), sheet(again));
  assert.deepEqual(rows, []);
  assert.deepEqual(report.remarks.map(({ text }) => text), ["Left out: 1 power symbol number. 1 power symbol number differs."]);
});

test("each edit is one change", async () => {
  const old = [resistor("R1", 10, 10, { own: r1 }), resistor("R2", 30, 10, { own: r2 }), resistor("R3", 50, 10, { own: r3 }), resistor("R4", 70, 10), label("A", 10, 30, l1)];
  const now = [resistor("R1", 15, 10, { own: r1 }), resistor("R2", 30, 10, { own: r2, value: "22k", extra: '(dnp yes) (property "MPN" "X1" (at 0 0 0) (effects (hide yes)))' }),
    resistor("R3", 50, 10, { own: r3, angle: 180 }), resistor("R5", 90, 10), label("B", 10, 30, l1), label("C", 10, 40, id(), "global_label")];
  assert.deepEqual((await rows(old, now)).sort(), [
    "Global label C | Added",
    "Label A · text | Property changed | A → B",
    "R1 | Moved 5 mm",
    "R2 · do not populate | Property changed | — → yes",
    "R2 · value | Property changed | 10k → 22k",
    "R2 · “MPN” | Property changed | — → X1",
    "R3 | Turned 180°",
    "R3 · layout | Property changed | — → texts or sheet pins placed or styled differently",
    "R4 · 10k · Device:R | Removed",
    "R5 · 10k · Device:R | Added",
  ]);
});

test("a very small move has its distance", async () => {
  const { report } = await found(sheet([resistor("R1", 10, 10, { own: r1 })]), sheet([resistor("R1", 10, 10.00002, { own: r1 })]));
  assert.deepEqual(report.changes.map(({ name, evidence }) => [name, evidence.world_translation_mm]), [["R1", 0.00002]]);
});

test("a symbol that moved with its wire keeps its connections, and one that moved off it does not", async () => {
  assert.deepEqual(await rows(row(), row({ x: 5 })), ["R1 | Moved 5 mm", "1 wire, OUT | Added"]);
  const off = row();
  off[0] = resistor("R1", 10, 15, { own: r1 });
  assert.deepEqual(await rows(row(), off), ["R1 | Moved 5 mm", "R1 pin 2 · connection | Property changed | OUT → not connected"]);
});

test("a wire that was cut and one that now ends elsewhere change a connection", async () => {
  assert.deepEqual(await rows(row(), row().toSpliced(4, 1)), ["R2 pin 2 · connection | Property changed | GND → not connected", "1 wire, GND | Removed"]);
  assert.deepEqual(await rows([row(), wire(7.46, 10, 7.46, 20), resistor("R3", 10, 20, { own: r3 })], [row(), resistor("R3", 10, 20, { own: r3 })]),
    ["R3 pin 1 · connection | Property changed | net of R1 pin 1 → not connected", "1 wire, net of R1 pin 1 | Removed"]);
});

test("a pin stays on its net when the others on it are exchanged", async () => {
  const all = [resistor("R1", 10, 10, { own: r1 }), resistor("R2", 10, 20, { own: r2 }), resistor("R3", 10, 30, { own: r3 }), resistor("U1", 40, 10, { own: l1 })];
  const out = [wire(20, 10, 37.46, 10), label("OUT", 30, 10)], pair = [wire(12.54, 20, 20, 20), wire(12.54, 30, 20, 30), wire(20, 20, 20, 30)];
  const lines = await rows([...all, ...out, ...pair, wire(12.54, 10, 20, 10)], [...all, ...out, ...pair, wire(20, 10, 20, 20)]);
  assert.deepEqual(lines.filter((line) => line.includes("connection")).sort(), [
    "R1 pin 2 · connection | Property changed | OUT → not connected",
    "R2 pin 2, R3 pin 2 · connection | Property changed | net of R2 pin 2 → OUT",
  ]);
});

test("wires that only cross are not joined, and the same name joins two wires", async () => {
  const cross = [resistor("R1", 10, 10, { own: r1 }), wire(12.54, 10, 30, 10), resistor("R2", 22.54, 20, { own: r2 }), wire(20, 20, 20, 0)];
  assert.deepEqual(await rows(cross, [...cross, "(no_connect (at 90 90))"]), ["1 no-connect flag | Added"]);
  const name = [...cross, label("X", 30, 10)];
  assert.deepEqual(await rows(name, [...name, label("X", 20, 0)]), ["R2 pin 1 · connection | Property changed | not connected → X", "Label X | Added"]);
});

test("a label with a new name is one change", async () => {
  assert.deepEqual(await rows(row(), row({ name: "IN" })), ["Label OUT · text | Property changed | OUT → IN"]);
});

test("a change in the library is one row for all symbols that use it", async () => {
  const all = ["R1", "R2", "R3", "R4"].map((ref, i) => resistor(ref, 20 * i, 10));
  assert.deepEqual((await found(sheet(all), sheet(all, { lib: { right: 3.81 } }))).rows,
    ["Library symbol Device:R, R1, R2, R3 and 1 more · pin 2 place (mm) | Property changed | 2.54, 0.00 → 3.81, 0.00"]);
});

test("other sheets are listed by name and file", async () => {
  const box = (path, pin) => `(sheet (at 50 50) (size 20 10) (uuid "00000009-1111-4000-8000-000000000000") (property "Sheetname" "Power" (at 50 49 0)) (property "Sheetfile" "${path}" (at 50 61 0))
    (pin "${pin}" input (at 50 55 180) ${id()}))`;
  const { report, rows } = await found(sheet([box("power.kicad_sch", "EN")]), sheet([box("supply.kicad_sch", "ON")]));
  assert.deepEqual(rows, ["Sheet Power · file | Property changed | power.kicad_sch → supply.kicad_sch", "Sheet Power · pins | Property changed | EN gone → ON new"]);
  assert.ok(report.notes.some((note) => /not opened/.test(note)));
});

test("a sheet that is used twice lists each reference that changed, also when two were swapped", async () => {
  const used = (...names) => [resistor("R1", 10, 10, { own: r1, extra: `(instances (project "p" ${names.map((name, i) => `(path "/top/${i}" (reference "${name}") (unit 1))`).join(" ")}))` })];
  for (const [now, expected] of [[["R1", "R2"], []], [["R1", "R3"], ["R1, R2 → R1, R3"]], [["R2", "R1"], ["R1, R2 → R2, R1"]]])
    assert.deepEqual(await rows(used("R1", "R2"), used(...now)), expected.map((change) => `R1 · reference | Property changed | ${change}`));
});

test("a newer KiCad that writes more defaults makes no changes", async () => {
  const now = [resistor("R1", 10, 10, { own: r1, extra: '(exclude_from_sim no) (dnp no) (in_pos_files yes) (property "Description" "Resistor" (at 0 0 0) (effects (hide yes)))' })];
  const { report, rows } = await found(sheet([resistor("R1", 10, 10, { own: r1 })]), sheet(now, { version: 20250114 }));
  assert.deepEqual(rows, []);
  assert.match(report.remarks.find(({ kind }) => kind === "not_compared").text, /^The files are from different KiCad versions\. 1 setting /);
});

test("what is left out never reads as no changes", async () => {
  const picture = (data) => `(image (at 10 10) ${id()} (data "${data}"))`;
  const { report, rows } = await found(sheet([picture("AAAA")]), sheet([picture("AAAB"), "(new_thing 1)"]));
  assert.deepEqual(rows, []);
  assert.deepEqual([report.remarks[0].differs, report.coverage.state], [true, "partial"]);
  assert.match(report.remarks[0].text, /1 unknown item/);
});

test("old, damaged and other files are refused with the reason", async () => {
  const good = sheet(row()), refused = (other, why) => assert.rejects(compare(good, other), why);
  await refused(file("EESchema Schematic File Version 4\n"), /before KiCad 6/);
  await refused(sheet(row(), { version: 20200310 }), /before KiCad 6/);
  await refused(file("(kicad_sch (paper A4))"), /does not say which KiCad version/);
  await refused(file(new TextDecoder().decode(good.bytes).slice(0, -40)), /damaged or cut off/);
  await refused(file("(kicad_pcb (version 20221018))"), /This is not a KiCad schematic/);
  await refused(file("(kicad_pcb (version 20221018))", "a.kicad_pcb"), /two boards or two schematics from the same program/);
  await refused(sheet([symbol("Device:C", "C1", "1u", 0, 0)]), /missing in its library section/);
});
