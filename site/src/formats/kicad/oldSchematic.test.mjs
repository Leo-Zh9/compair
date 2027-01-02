import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { Unsupported } from "../unsupported.ts";
import { changeRows } from "../../lib/rows.ts";
import { delta, partName } from "../../lib/review.ts";

const file = (text, name = "a.sch") => ({ name, bytes: new TextEncoder().encode(text) });
const symbol = (ref, stamp, x, y, { lib = "Device:R", value = "10k", print = "Lib:0603", turn = "1    0    0    -1", more = "" } = {}) => `$Comp
L ${lib} ${ref}
U 1 1 ${stamp}
P ${x} ${y}
${more}F 0 "${ref}" H ${x + 70} ${y - 46} 50  0000 L CNN
F 1 "${value}" H ${x + 70} ${y + 45} 50  0000 L CNN
F 2 "${print}" V ${x} ${y} 50  0001 C CNN
F 3 "~" H ${x} ${y} 50  0001 C CNN
F 4 "a \\"good\\" one" H ${x} ${y} 50  0001 C CIB "Note"
\t1    ${x} ${y}
\t${turn}
$EndComp`;
const r1 = symbol("R1", "5A000001", 2000, 3000), r2 = symbol("R2", "5A000002", 4000, 3000);
const ground = (number) => symbol(number, "5A000003", 2000, 4000, { lib: "power:GND", value: "GND" });
const wire = "Wire Wire Line\n\t2000 3200 2000 4000", dot = "Connection ~ 2000 3500", label = (text, x = 2000) => `Text Label ${x} 3700 0    50   ~ 0\n${text}`;
const other = `$Sheet
S 6000 2000 1000 500
U 5A000009
F0 "Power" 50
F1 "power.sch" 50
F2 "EN" I L 6000 2200 50
$EndSheet`;
const all = [r1, r2, ground("#PWR01"), wire, dot, "NoConn ~ 4000 3200", label("VCC"), "Text GLabel 5000 3700 0    50   Input ~ 0\nRESET", "Text Notes 1000 1000 0    50   ~ 0\nfirst\\nsecond", "Wire Notes Line style solid\n\t100 100 900 100", "Entry Wire Line\n\t3000 3000 3100 3100", other];
const sheet = (items = all, { rev = "1", version = 4 } = {}) => file(`EESchema Schematic File Version ${version}
LIBS:device
EELAYER 30 0
EELAYER END
$Descr A4 11693 8268
encoding utf-8
Sheet 1 2
Title "Driver"
Rev "${rev}"
$EndDescr
${items.join("\n")}
$EndSCHEMATC
`);
const now = (from, to) => all.map((item) => (item === from ? to : item)).filter(Boolean);

async function found(a, b) {
  const { report, scene } = await compare(a, b);
  return { report, rows: changeRows(report, scene).map((row) => [partName(row), delta(row), row.detail].filter(Boolean).join(" | ")) };
}
const told = ({ remarks }) => remarks.filter(({ kind, text }) => kind === "not_compared" && /^Pins and connections were not compared/.test(text)).length;

test("an old schematic opens, and always says that its connections were not compared", async () => {
  const same = await found(sheet(), sheet());
  assert.deepEqual(same.rows, []);
  assert.equal(told(same.report), 1);
  const edited = await found(sheet(), sheet(now(wire, "")));
  assert.equal(told(edited.report), 1);
  assert.ok(!edited.report.changes.some(({ field }) => field === "connection"));
  // Under the name of a newer one, and with the line ends of Windows
  const text = new TextDecoder().decode(sheet().bytes);
  assert.deepEqual((await found(sheet(), file(text.replaceAll("\n", "\r\n"), "b.kicad_sch"))).rows, []);
});

test("each edit of an old schematic is one change", async () => {
  for (const [what, to, expected] of [
    ["value", now(r1, symbol("R1", "5A000001", 2000, 3000, { value: "22k" })), ["R1 · value | Property changed | 10k → 22k"]],
    ["footprint", now(r1, symbol("R1", "5A000001", 2000, 3000, { print: "Lib:0805" })), ["R1 · “Footprint” | Property changed | Lib:0603 → Lib:0805"]],
    ["reference", now(r1, symbol("R7", "5A000001", 2000, 3000)), ["R7 · reference | Property changed | R1 → R7"]],
    ["moved", now(r1, symbol("R1", "5A000001", 2100, 3000)), ["R1 | Moved 2.54 mm"]],
    ["turned", now(r1, symbol("R1", "5A000001", 2000, 3000, { turn: "0    1    1    0" })), ["R1 | Turned 90°"]],
    ["mirrored", now(r1, symbol("R1", "5A000001", 2000, 3000, { turn: "-1    0    0    -1" })), ["R1 · orientation | Property changed | 0° → 0°, mirrored"]],
    ["removed", now(r2, ""), ["R2 · 10k · Device:R | Removed"]],
    ["wire", now(wire, ""), ["1 wire, VCC | Removed"]],
    ["junction", now(dot, ""), ["1 junction | Removed"]],
    ["label", now(label("VCC"), label("VDD")), ["Label VCC · text | Property changed | VCC → VDD"]],
    ["line style", now(all[9], "Wire Notes Line\n\t100 100 900 100"), ["1 line · line | Property changed | solid → —"]],
    ["sheet", now(other, other.replace("power.sch", "supply.sch")), ["Sheet Power · file | Property changed | power.sch → supply.sch"]],
  ]) assert.deepEqual((await found(sheet(), sheet(to))).rows, expected, what);
  assert.deepEqual((await found(sheet(), sheet(all, { rev: "2" }))).rows, ["Sheet · rev | Property changed | 1 → 2"]);
});

test("fields with the same name, and fields without an alignment, are kept apart", async () => {
  const fields = (one, two, value) => now(r1, symbol("R1", "5A000001", 2000, 3000, { value }).replace(/F 4 .*/, `F 4 "${one}" H 2000 3000 50  0001 C CNN "MPN"\nF 5 "${two}" H 2000 3000 50  0001 C CNN "MPN"\nF 6 "x" H 2000 3000 50  0001 C CNN "Value"`));
  const old = sheet(fields("a", "b", "10k"));
  assert.deepEqual((await found(old, sheet(fields("c", "b", "10k")))).rows, ["R1 · “MPN” | Property changed | a → c"]);
  assert.deepEqual((await found(old, sheet(fields("a", "c", "10k")))).rows, ["R1 · “MPN 5” | Property changed | b → c"]);
  assert.deepEqual((await found(old, sheet(fields("a", "b", "22k")))).rows, ["R1 · value | Property changed | 10k → 22k"]);
  const plain = sheet(all.map((item) => item.replaceAll("0000 L CNN", "0000")));
  assert.deepEqual((await found(plain, plain)).rows, []);
});

test("references on other uses of an old sheet are compared", async () => {
  const use = (ref) => symbol("R1", "5A000001", 2000, 3000, { more: `AR Path="/5A000008/5A000001" Ref="R1"  Part="1" \nAR Path="/5A000009/5A000001" Ref="${ref}"  Part="1" \n` });
  assert.deepEqual((await found(sheet(now(r1, use("R21"))), sheet(now(r1, use("R31"))))).rows, ["R1 · reference | Property changed | R1, R21 → R1, R31"]);
  const unit = (part) => sheet(now(r1, use("R21").replace(/Part="1" \nF 0/, `Part="${part}" \nF 0`)));
  assert.deepEqual((await found(unit(1), unit(2))).rows, ["R1 · units on other sheets | Property changed | — → 2"]);
});

test("what an old schematic holds and is not compared is counted", async () => {
  const picture = "$Bitmap\nPos 100 100\nScale 1.0\nData\n89 50\nEndData\n$EndBitmap", { report } = await found(sheet([...all, picture]), sheet([...all, picture.replace("89 50", "89 51"), "Kmarq 1", r2.replace("$EndComp", "Xy 1 2\n$EndComp").replaceAll("5A000002", "5A000012")]));
  assert.match(JSON.stringify(report.remarks), /1 picture/);
  assert.match(JSON.stringify(report.remarks), /2 unknown items/);
  assert.match(JSON.stringify((await found(sheet(), sheet(now(ground("#PWR01"), ground("#PWR02"))))).report.remarks), /power symbol number/);
});

test("converted, cut off and damaged old schematics are refused with the reason", async () => {
  const text = new TextDecoder().decode(sheet().bytes), newer = file(`(kicad_sch (version 20230121) (generator eeschema) (paper "A4") (lib_symbols))`, "a.kicad_sch");
  for (const pair of [[sheet(), newer], [newer, sheet()]])
    await assert.rejects(compare(...pair), (error) => error instanceof Unsupported && /The project was converted/.test(error.message));
  await assert.rejects(compare(sheet(), file(`<?xml version="1.0"?><eagle version="7.0"></eagle>`)), /One schematic is from KiCad and the other one from Eagle/);
  for (const [what, broken, message] of [
    ["the end", text.replace("$EndSCHEMATC\n", ""), /damaged/],
    ["the end of a symbol", text.slice(0, text.lastIndexOf("$EndSheet")), /damaged/],
    ["the end of a symbol inside", text.replace("$EndComp\n", ""), /damaged/],
    ["the end of a sheet inside", text.replace(other, other.replace("\n$EndSheet", "") + "\n" + other), /damaged/],
    ["how a symbol is turned", text.replace("\t1    0    0    -1", "\t1    0    0"), /cannot be read/],
    ["the unit", text.replace("U 1 1 5A000001\n", ""), /cannot be read/],
    ["a place", text.replace("P 2000 3000", "P 2000"), /cannot be read/],
    ["a number", text.replace("P 2000 3000", "P 2000 x"), /cannot be read/],
    ["a field", text.replace(`F 1 "10k"`, `F 1 "10k`), /cannot be read/],
    ["a wire", text.replace("2000 3200 2000 4000", "2000 3200"), /cannot be read/],
  ]) await assert.rejects(compare(sheet(), file(broken)), message, what);
});
