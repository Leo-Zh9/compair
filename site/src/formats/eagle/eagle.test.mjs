import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { changeRows } from "../../lib/rows.ts";
import { delta, partName } from "../../lib/review.ts";

const bytes = (text) => (typeof text === "string" ? new TextEncoder().encode(text) : Uint8Array.from(text));
async function found(type, a, b) {
  const { report, scene } = await compare({ name: "a." + type, bytes: bytes(a) }, { name: "b." + type, bytes: bytes(b) });
  return { report, scene, rows: changeRows(report, scene).map((row) => [partName(row), delta(row), row.detail].filter(Boolean).join(" | ")) };
}
const rows = async (...args) => (await found(...args)).rows;

const layers = [[1, "Top"], [16, "Bottom"], [20, "Dimension"], [21, "tPlace"], [22, "bPlace"], [25, "tNames"], [26, "bNames"], [91, "Nets"], [94, "Symbols"], [95, "Names"]];
const eagle = (body, { version = "9.6.2", named = layers } = {}) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE eagle SYSTEM "eagle.dtd">
<eagle version="${version}"><drawing><layers>${named.map(([n, name]) => `<layer number="${n}" name="${name}" color="7" fill="1"/>`).join("")}</layers>${body}</drawing></eagle>`;
const wire = (x1, y1, x2, y2, { layer = 1, width = 0.2, more = "" } = {}) => `<wire x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" width="${width}" layer="${layer}"${more}/>`;

// A package with pad 1 at the left and pad 2 above the middle, so that a wrong turn or mirror shows.
const print = ({ dx = 1 } = {}) => `<package name="P"><smd name="1" x="-1" y="0" dx="${dx}" dy="0.5" layer="1"/><smd name="2" x="0" y="2" dx="1" dy="0.5" layer="1"/><text x="0" y="3" size="1" layer="25">&gt;NAME</text></package>`;
const part = (name, x, y, { rot = "R0", value = "10k", more = "" } = {}) => `<element name="${name}" library="lib" package="P" value="${value}" x="${x}" y="${y}"${rot === "R0" ? "" : ` rot="${rot}"`}${more}/>`;
const signal = (name, pads, more = "") => `<signal name="${name}">${pads.map((pad) => `<contactref element="${pad.split(".")[0]}" pad="${pad.split(".")[1]}"/>`).join("")}${more}</signal>`;
const board = (parts, signals, { plain = "", lib, rules = "", ...file } = {}) => eagle(`<board><plain>${plain}</plain><libraries><library name="lib"><packages>${print(lib)}</packages></library></libraries>
  <designrules name="default">${rules}</designrules><elements>${parts.join("")}</elements><signals>${signals.join("")}</signals></board>`, file);
const two = [part("R1", 10, 10), part("R2", 30, 10)], gnd = signal("GND", ["R1.1", "R2.1"], wire(9, 10, 29, 10) + '<via x="20" y="10" extent="1-16" drill="0.3"/>'), out = signal("N$1", ["R1.2", "R2.2"], wire(10, 12, 30, 12));

test("a board that was saved again has no changes", async () => {
  const again = board([...two].reverse(), [signal("N$1", ["R2.2", "R1.2"], wire(30, 12, 10, 12)), gnd]);
  assert.deepEqual(await rows("brd", board(two, [gnd, out]), again), []);
});

test("the names of the layers do not stay for the next comparison", async () => {
  const pair = (name) => [board(two, [gnd, out], { named: [[1, name], ...layers.slice(1)] }), board(two, [signal("GND", ["R1.1", "R2.1"], wire(9, 10, 29, 10, { width: 0.4 }) + '<via x="20" y="10" extent="1-16" drill="0.3"/>'), out], { named: [[1, name], ...layers.slice(1)] })];
  for (const name of ["Top", "Front"]) assert.deepEqual(await rows("brd", ...pair(name)), [`1 track on ${name}, GND · width (mm) | Property changed | 0.20 → 0.40`]);
});

test("each edit of a board is one change", async () => {
  const old = board([...two, part("R3", 50, 10), part("R4", 70, 10)], [gnd, out], { plain: wire(0, 0, 80, 0, { layer: 20 }) });
  const now = board([part("R1", 10, 10, { value: "22k" }), part("R2", 30, 10, { rot: "R90" }), part("R3", 55, 10), part("R5", 90, 10)],
    [signal("VSS", ["R1.1", "R2.1"], wire(9, 10, 29, 10, { width: 0.4 }) + '<via x="20" y="10" extent="1-16" drill="0.3"/>'), signal("N$1", ["R1.2"]), signal("SDA", ["R2.2"], wire(10, 12, 30, 12))], { plain: wire(0, 0, 80, 0, { layer: 20 }) });
  const list = (await rows("brd", old, now)).sort();
  assert.deepEqual(list, [
    "1 track on Top, VSS · width (mm) | Property changed | 0.20 → 0.40",
    "Net GND | Renamed | name: GND → VSS",
    "R1 · value | Property changed | 10k → 22k",
    "R2 pad 2, 1 track on Top · net | Property changed | N$1 → SDA",
    "R2 | Turned 90°",
    "R3 | Moved 5 mm",
    "R4 · 10k · lib:P | Removed",
    "R5 · 10k · lib:P | Added",
  ]);
});

test("a first value is one change, and a polygon keeps its pair when the net has several", async () => {
  const area = (x, right) => `<polygon width="0.2" layer="1"><vertex x="${x}" y="0"/><vertex x="${right}" y="0"/><vertex x="${right}" y="9"/><vertex x="${x}" y="9.5"/></polygon>`.replace(`x="${right}" y="9"`, `x="${x + 9}" y="9"`);
  const filled = (value, right) => board([part("R1", 10, 10, { value })], [signal("GND", ["R1.1"], area(0, 9) + area(20, right))]).replace("</package>", '<text x="0" y="-3" size="1" layer="27">&gt;VALUE</text></package>');
  assert.deepEqual(await rows("brd", filled("", 29), filled("10k", 33)), [
    "R1 · value | Property changed | — → 10k",
    "Polygon on Top, GND · outline | Property changed | 4 corners, 9 × 9.5 mm → 4 corners, 13 × 9.5 mm, 1 moved up to 4 mm",
  ]);
});

test("a new corner before an arc is one change of the outline", async () => {
  const area = (more) => board([part("R1", 10, 10)], [signal("GND", ["R1.1"], `<polygon width="0.2" layer="1"><vertex x="0" y="0"/>${more}<vertex x="9" y="0"/><vertex x="9" y="9" curve="90"/><vertex x="0" y="9"/></polygon>`)]);
  const found = await rows("brd", area(""), area('<vertex x="5" y="1"/>'));
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /^Polygon on Top, GND · outline/);
});

test("a part is turned first and mirrored then", async () => {
  // Pad 2 is 2 mm above the middle. Turned by 90° it is at the left, and on the other side of the board at the right.
  const one = board([part("R1", 10, 10, { rot: "MR90" })], [signal("A", ["R1.2"])]);
  const { scene } = await found("brd", one, one);
  const { positions } = scene.meshes[scene.base.find(({ name }) => name === "R1").g], xs = [...positions].filter((_, i) => i % 3 === 0);
  assert.ok(Math.max(...xs) > 12 && Math.min(...xs) > 9, "pad 2 is at the right");
});

const symbols = `<symbols><symbol name="R"><wire x1="-1" y1="0" x2="1" y2="0" width="0.2" layer="94"/><pin name="1" x="-2.54" y="0" length="short" direction="pas"/><pin name="2" x="2.54" y="0" length="short" direction="pas" rot="R180"/><text x="0" y="1" size="1" layer="95">&gt;NAME</text></symbol>
  <symbol name="GND"><pin name="GND" x="0" y="0" length="point" direction="sup"/></symbol></symbols>`;
const set = (name, symbol) => `<deviceset name="${name}"><gates><gate name="G$1" symbol="${symbol}" x="0" y="0"/></gates><devices><device name=""><technologies><technology name=""/></technologies></device></devices></deviceset>`;
const resistor = (name, x, y, { value = "10k", rot = "" } = {}) => ({ part: `<part name="${name}" library="lib" deviceset="R" device="" value="${value}"/>`, at: `<instance part="${name}" gate="G$1" x="${x}" y="${y}"${rot && ` rot="${rot}"`}/>` });
const ground = (name, x, y) => ({ part: `<part name="${name}" library="lib" deviceset="GND" device=""/>`, at: `<instance part="${name}" gate="G$1" x="${x}" y="${y}"/>` });
const net = (name, pins, more = "") => `<net name="${name}" class="0"><segment>${pins.map((pin) => `<pinref part="${pin.split(".")[0]}" gate="G$1" pin="${pin.split(".")[1]}"/>`).join("")}${more}</segment></net>`;
const thin = (...at) => wire(...at, { layer: 91, width: 0.15 });
const schematic = (sheets, file) => eagle(`<schematic><libraries><library name="lib">${symbols}<devicesets>${set("R", "R")}${set("GND", "GND")}</devicesets></library></libraries>
  <parts>${sheets.flatMap(({ parts }) => parts.map((one) => one.part)).join("")}</parts><sheets>${sheets.map(({ parts, nets }) => `<sheet><plain/><instances>${parts.map((one) => one.at).join("")}</instances><busses/><nets>${nets.join("")}</nets></sheet>`).join("")}</sheets></schematic>`, file);
const first = { parts: [resistor("R1", 10, 10), resistor("R2", 30, 10), ground("GND1", 40, 10)], nets: [net("OUT", ["R1.2", "R2.1"], thin(12.54, 10, 27.46, 10) + '<label x="20" y="10" size="1.27" layer="95"/>'), net("GND", ["R2.2", "GND1.GND"], thin(32.54, 10, 40, 10))] };
const second = { parts: [resistor("R3", 10, 10), resistor("R4", 30, 10)], nets: [net("N$1", ["R3.2", "R4.1"], thin(12.54, 10, 27.46, 10))] };

test("sheets in another order are one change, and automatic net names are none", async () => {
  const again = [{ ...second, parts: [...second.parts].reverse(), nets: [net("N$7", ["R4.1", "R3.2"], thin(27.46, 10, 12.54, 10))] }, { ...first, nets: [...first.nets].reverse() }];
  const { report, rows } = await found("sch", schematic([first, second]), schematic(again));
  assert.deepEqual(rows, ["Schematic · order of sheets | Property changed | 1, 2 → 2, 1"]);
  assert.match(report.remarks[0].text, /1 automatic net name differs/);
});

test("each edit of a schematic is one change, and says what each pin is connected to", async () => {
  const now = [
    { parts: [resistor("R1", 10, 10, { value: "22k" }), resistor("R2", 30, 10), ground("GND1", 40, 10)], nets: [net("DATA", ["R1.2", "R2.1"], thin(12.54, 10, 27.46, 10) + '<label x="20" y="10" size="1.27" layer="95"/>'), net("GND", ["GND1.GND"], thin(32.54, 10, 40, 10))] },
    { ...second, parts: [resistor("R3", 10, 15), resistor("R9", 30, 10)], nets: [net("N$1", ["R3.2", "R9.1"], thin(12.54, 10, 27.46, 10))] },
  ];
  assert.deepEqual((await rows("sch", schematic([first, second]), schematic(now))).sort(), [
    "Net OUT | Renamed | name: OUT → DATA",
    "R1 · value | Property changed | 10k → 22k",
    "R2 pin 2 · connection | Property changed | GND → not connected",
    "R3 | Moved 5 mm",
    "R9 · reference | Property changed | R4 → R9",
  ]);
});

test("files of two versions are compared without what only one of them states", async () => {
  const rule = '<param name="rlMinPadTop" value="10mil"/>';
  const old = board(two, [gnd], { version: "6.5.0", rules: rule }), now = board(two, [gnd], { version: "9.6.2", rules: rule + '<param name="mdNew" value="1"/>', named: [...layers, [99, "New"]] });
  assert.deepEqual(await rows("brd", old, now), []);
  assert.deepEqual(await rows("brd", now, now.replace('value="10mil"', 'value="12mil"')), ["Board · design rule rlMinPadTop | Property changed | 10mil → 12mil"]);
});

test("other files with the same suffix are refused with the reason", async () => {
  const good = board(two, [gnd]), drawn = schematic([first]);
  for (const [type, file, message] of [
    ["brd", [0x10, 0, 1, 2], /before Eagle 6.*save it/], ["sch", [0x10, 0x80, 1, 2], /before Eagle 6.*save it/],
    ["sch", "EESchema Schematic File Version 4\n", /old KiCad.*KiCad 6/], ["brd", "PCBNEW-BOARD Version 1\n", /old KiCad.*KiCad 6/],
    ["sch", "v 20130925 2\nC 400 200 1", /not an Eagle schematic/], ["brd", drawn, /no Eagle board, but a schematic/], ["sch", good, /no Eagle schematic, but a board/],
    ["brd", good.slice(0, good.length / 2), /cannot be read/], ["brd", good.replace('x="10"', 'x="ten"'), /number in the Eagle file/],
    ["brd", eagle("<board>" + "<a>".repeat(99)), /too many parts/],
  ]) await assert.rejects(found(type, file, file), message, type + " " + message);
});
