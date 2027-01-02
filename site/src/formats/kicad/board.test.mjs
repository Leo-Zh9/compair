import assert from "node:assert/strict";
import { test } from "node:test";
import { boards } from "../boards.ts";
import { compare } from "../compare.ts";
import { board as read } from "./board.ts";
import { changeRows } from "../../lib/rows.ts";
import { delta, modelShift, partName } from "../../lib/review.ts";

const file = (text, name = "a.kicad_pcb") => ({ name, bytes: new TextEncoder().encode(text) });
const nets = ["", "GND", "VCC", "Net-(R1-Pad2)"];
let ids = 0;
const id = () => `(uuid "${String(++ids).padStart(8, "0")}-0000-4000-8000-000000000000")`;
const net = (name, numbers = nets) => `(net ${numbers.indexOf(name)} "${name}")`;

// A resistor with two pads. In the file the angles of its pads and texts include its own.
const resistor = (ref, x, y, { angle = 0, value = "10k", to = "VCC", back = false, width = 0.12, numbers, own = id(), extra = "" } = {}) => {
  const side = back ? "B" : "F", flip = back ? -1 : 1;
  const pads = [["1", -0.5, "GND"], ["2", 0.5, to]].map(([n, px, on]) => `(pad "${n}" smd rect (at ${px} ${0.1 * flip} ${angle}) (size 0.5 0.6)
    (layers "${side}.Cu" "${side}.Mask") ${net(on, numbers)} ${id()})`);
  return `(footprint "lib:R_0402" (layer "${side}.Cu") ${own} (at ${x} ${y} ${angle})
    (property "Reference" "${ref}" (at 0 ${-1 * flip} ${angle}) (layer "${side}.SilkS") (effects (font (size 1 1))${back ? " (justify mirror)" : ""}))
    (property "Value" "${value}" (at 0 ${1 * flip} ${angle}) (layer "${side}.Fab") hide ${id()} (effects (font (size 1 1))))
    (fp_line (start -1 ${-0.5 * flip}) (end 1 ${-0.5 * flip}) (stroke (width ${width}) (type solid)) (layer "${side}.SilkS")) ${extra} ${pads.join(" ")})`;
};
const track = (x1, y1, x2, y2, on = "GND", { width = 0.25, layer = "F.Cu", numbers } = {}) =>
  `(segment (start ${x1} ${y1}) (end ${x2} ${y2}) (width ${width}) (layer "${layer}") (net ${(numbers ?? nets).indexOf(on)}) ${id()})`;
const via = (x, y, on = "GND", numbers = nets) => `(via (at ${x} ${y}) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net ${numbers.indexOf(on)}) ${id()})`;
const zone = ({ right = 30, gap = 0.5, fill = 29, numbers } = {}) => `(zone ${net("GND", numbers)} (net_name "GND") (layer "B.Cu") ${id()} (hatch edge 0.5)
  (connect_pads (clearance ${gap})) (min_thickness 0.25) (fill yes (thermal_gap 0.5)) (polygon (pts (xy 0 0) (xy ${right} 0) (xy ${right} 20) (xy 0 20)))
  (filled_polygon (layer "B.Cu") (pts (xy 1 1) (xy ${fill} 1) (xy ${fill} 19))))`;
const edge = (w = 30) => [[0, 0, w, 0], [w, 0, w, 20], [w, 20, 0, 20], [0, 20, 0, 0]].map(([a, b, c, d]) =>
  `(gr_line (start ${a} ${b}) (end ${c} ${d}) (stroke (width 0.05) (type default)) (layer "Edge.Cuts") ${id()})`);
const board = (items, { version = 20221018, numbers = nets, head = "" } = {}) => file(`(kicad_pcb (version ${version}) (generator pcbnew)
  (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user)) ${head}
  ${numbers.map((name, i) => `(net ${i} "${name}")`).join(" ")} ${items.flat().join("\n")})`);
const same = (...names) => names.map((_, i) => `(uuid "0000000${i}-1111-4000-8000-000000000000")`);
const [r1, r2] = same("R1", "R2");

async function found(a, b) {
  const { report, scene } = await compare(a, b);
  return { report, rows: changeRows(report, scene).map((row) => [partName(row), delta(row), row.detail].filter(Boolean).join(" | ")) };
}
const rows = async (a, b) => (await found(board(a), board(b))).rows;

test("a board that was saved again has no changes, and another copper fill is a remark", async () => {
  const numbers = ["", "VCC", "Net-(R1-Pad2)", "GND"];
  const hole = () => `(footprint "" (layer "F.Cu") ${id()} (at 12 5) (pad "" np_thru_hole circle (at 0 0) (size 2 2) (drill 2) (layers "*.Cu") ${id()}))`;
  const old = [resistor("R1", 5, 5), resistor("R2", 9, 5, { angle: 90 }), hole(), track(1, 1, 5, 1), track(5, 1, 5, 4), via(5, 1), zone(), edge()];
  const again = [hole(), edge().reverse(), zone({ fill: 28, numbers }), via(5, 1, "GND", numbers), track(5, 4, 5, 1, "GND", { numbers }), track(1, 1, 5, 1, "GND", { numbers }),
    resistor("R2", 9, 5, { angle: 90, numbers }), resistor("R1", 5, 5, { numbers })];
  const { report, rows } = await found(board(old), board(again, { numbers }));
  assert.deepEqual(rows, []);
  assert.deepEqual(report.remarks.map(({ text, differs }) => [text, differs]), [["Left out: 1 copper fill, 2 hidden texts. 1 copper fill differs.", true]]);
});

test("each edit is one change, whatever it has in it", async () => {
  const old = [resistor("R1", 5, 5, { own: r1 }), resistor("R2", 9, 5, { own: r2 }), resistor("C_001", 20, 5), track(1, 1, 5, 1), zone(), edge()];
  const now = [resistor("R1", 7, 5, { own: r1, angle: 90 }), resistor("R2", 9, 5, { own: r2, value: "22k" }),
    track(1, 1, 5, 1, "GND", { width: 0.5 }), track(2, 9, 3, 9, "VCC"), track(3, 9, 4, 9, "VCC"), via(4, 9, "VCC"), zone({ right: 28, gap: 0.3 }), edge(32)];
  assert.deepEqual((await rows(old, now)).sort(), [
    "1 track on F.Cu, GND · width (mm) | Property changed | 0.25 → 0.50",
    "1 via, VCC | Added",
    "2 tracks on F.Cu, VCC | Added",
    "Board outline · shape | Property changed | 30 × 20 mm, 4 lines, 3 gone → 32 × 20 mm, 4 lines, 3 new",
    "C_001 · 10k · lib:R_0402 | Removed",
    "R1 | Moved 2 mm · 90°",
    "R2 · value | Property changed | 10k → 22k",
    "Zone on B.Cu, GND · connect pads clearance (mm) | Property changed | 0.50 → 0.30",
    "Zone on B.Cu, GND · outline | Property changed | 4 corners, 30 × 20 mm → 4 corners, 28 × 20 mm, 2 moved up to 2 mm",
  ]);
});

test("a footprint on the other side is not a change of each pad", async () => {
  assert.deepEqual(await rows([resistor("R1", 5, 5, { own: r1 })], [resistor("R1", 5, 5, { own: r1, back: true })]),
    ["R1 · side | Property changed | front, at 0° → back, at 0°"]);
});

test("items with the same settings share one table, and comparing changes none of them", () => {
  const extra = `(fp_line (start 0 0) (end 1 1) (width 0.12) (layers "F.Cu" "F.Mask"))`;
  const [old, now] = [false, true].map((back) => read(new TextDecoder().decode(board([resistor("R1", 5, 5, { own: r1, back, extra }), resistor("R2", 9, 5, { own: r2, extra }),
    track(1, 1, 5, 1), track(5, 1, 9, 1), track(1, 3, 5, 3, "GND", { width: 0.5 }), via(5, 1), via(9, 1)]).bytes)));
  const [one, two, wide, hole, other] = old.tracks.map(({ fields }) => fields), all = ({ tracks, footprints }) => [...tracks, ...footprints.flatMap(({ shapes }) => shapes)].map(({ fields }) => fields);
  assert.equal(one, two);
  assert.equal(hole, other);
  assert.notEqual(one, wide);
  assert.equal(old.footprints[0].shapes[0].fields, old.footprints[1].shapes[0].fields);
  const before = structuredClone([all(old), all(now)]);
  boards(old, now);
  assert.deepEqual([all(old), all(now)], before);
});

test("the same edit of many footprints is one row", async () => {
  const all = (width) => ["R1", "R2", "R3", "R4", "R5"].map((ref, i) => resistor(ref, 3 * i, 5, { width }));
  assert.deepEqual(await rows(all(0.12), all(0.1)), ["R1, R2, R3 and 2 more · line on F.SilkS, width (mm) | Property changed | 0.12 → 0.10"]);
});

test("a net with a new name is one change, and a pad on another net is one too", async () => {
  const old = [resistor("R1", 5, 5), resistor("R2", 9, 5), track(5.5, 5.1, 9.5, 5.1, "VCC")];
  const numbers = ["", "GND", "+5V", "Net-(R1-Pad2)"], named = [resistor("R1", 5, 5, { to: "+5V", numbers }), resistor("R2", 9, 5, { to: "+5V", numbers }), track(5.5, 5.1, 9.5, 5.1, "+5V", { numbers })];
  assert.deepEqual((await found(board(old), board(named, { numbers }))).rows, ["Net VCC | Renamed | name: VCC → +5V"]);
  assert.deepEqual(await rows(old, [resistor("R1", 5, 5, { to: "GND" }), ...old.slice(1)]), ["R1 pad 2 · net | Property changed | VCC → GND"]);
});

test("a whole board elsewhere on the sheet is said once, and edits are apart from it", async () => {
  const at = (x, value) => [...Array.from({ length: 12 }, (_, i) => resistor("R" + i, x + 3 * i, 5, { value: i === 4 ? value : "10k" })), track(x + 1, 1, x + 5, 1)];
  const { report, rows } = await found(board(at(0, "10k")), board(at(40, "22k")));
  assert.deepEqual(rows, ["R4 · value | Property changed | 10k → 22k"]);
  assert.match(modelShift(report), /^Whole drawing moved 40 mm/);
  // Also where the other board has more than twice as much on it, whichever is the old one
  const more = [...at(40, "10k"), ...Array.from({ length: 20 }, (_, i) => track(i, 30, i, 40))];
  assert.deepEqual([(await found(board(at(0, "10k")), board(more))).rows, (await found(board(more), board(at(0, "10k")))).rows], [["20 tracks on F.Cu, GND | Added"], ["20 tracks on F.Cu, GND | Removed"]]);
});

test("changed rules of a net class and nets in another class are listed", async () => {
  const rules = (name, { width = 0.25, drill = 0.4, more = "", of = [] } = {}) => `(net_class ${name} "" (clearance 0.2) (trace_width ${width}) (via_dia 0.8) (via_drill ${drill}) ${more} ${of.map((one) => `(add_net ${JSON.stringify(one)})`).join(" ")})`;
  const old = (...head) => board([resistor("R1", 5, 5, { own: r1 })], { version: 20171130, head: head.join("\n") });
  const before = [rules("Default", { of: ["GND", "VCC", "Net-(R1-Pad2)"] }), rules("Power", { width: 0.5 })];
  const said = ({ remarks }) => remarks.map(({ text }) => text).join(" ");
  const same = await found(old(...before), old(...before));
  assert.deepEqual([same.rows, said(same.report)], [[], "Left out: 1 hidden text. The same in both files."]);
  const { report, rows } = await found(old(...before), old(rules("Default", { drill: 0.3, more: "(diff_pair_gap 0.15)", of: ["GND", "new"] }), rules("Power", { width: 0.5, of: ["VCC"] }), rules("Fine", { width: 0.1 })));
  assert.deepEqual(rows, [
    "Board · net class Default, via drill (mm) | Property changed | 0.40 → 0.30",
    "Board · net class Default, differential pair gap (mm) | Property changed | — → 0.15",
    "Board · net class Fine | Property changed | — → clearance 0.2, track width 0.1, via size 0.8, via drill 0.4",
    "Net VCC · net class | Property changed | Default → Power",
  ]);
  assert.doesNotMatch(said(report), /class/);
  // A net with another name is the one with the same copper.
  const named = (names, power) => board([track(1, 1, 9, 1, names[1], { numbers: names }), track(1, 5, 9, 5, names[2], { numbers: names })],
    { version: 20171130, numbers: names, head: rules("Default", { of: names.slice(1).filter((name) => name !== power) }) + rules("Power", { width: 0.5, of: [power] }) });
  const classRows = async (...sides) => (await found(...sides)).rows.filter((row) => /class/.test(row));
  assert.deepEqual(await classRows(named(["", "GND", "VCC"], "VCC"), named(["", "GND", "+5V"], "GND")), ["Net +5V · net class | Property changed | Power → Default", "Net GND · net class | Property changed | Default → Power"]);
  assert.deepEqual(await classRows(named(["", "Net-(R1-Pad1)", "Net-(R2-Pad1)"], "Net-(R1-Pad1)"), named(["", "Net-(R2-Pad1)", "Net-(R1-Pad1)"], "Net-(R2-Pad1)")), []);
  // A new net in a class and a net that is joined to another one are listed in both directions.
  const nets = (names, power) => board([track(1, 1, 9, 1, "GND", { numbers: names }), track(1, 5, 9, 5, names.includes("VCC") ? "VCC" : "GND", { numbers: names }), ...(names.includes("+5V") ? [track(1, 9, 9, 9, "+5V", { numbers: names })] : [])],
    { version: 20171130, numbers: names, head: rules("Default", { of: names.slice(1).filter((name) => !power.includes(name)) }) + rules("Power", { width: 0.5, of: power }) });
  const [two, three, one] = [nets(["", "GND", "VCC"], ["VCC"]), nets(["", "GND", "VCC", "+5V"], ["VCC", "+5V"]), nets(["", "GND"], [])];
  assert.deepEqual([await classRows(two, three), await classRows(three, two)], [["Net +5V · net class | Property changed | — → Power"], ["Net +5V · net class | Property changed | Power → —"]]);
  assert.deepEqual([await classRows(one, two), await classRows(two, one)], [["Net VCC · net class | Property changed | Default → Power"], ["Net VCC · net class | Property changed | Power → Default"]]);
  // A new net on a pad of a net that lives on is new, and did not leave the class of that one. With another name only, it is the same net.
  const pad = (to, names, power) => board([track(1, 1, 9, 1, "GND", { numbers: names }), resistor("R1", 5, 5, { own: r1, to, numbers: names })],
    { version: 20171130, numbers: names, head: rules("Default", { of: names.slice(1).filter((name) => !power.includes(name)) }) + rules("Power", { width: 0.5, of: power }) });
  const [onGround, onNew, alsoPower] = [pad("GND", ["", "GND"], ["GND"]), pad("Net-(R1-Pad2)", ["", "GND", "Net-(R1-Pad2)"], ["GND"]), pad("SIG", ["", "GND", "SIG"], ["GND", "SIG"])];
  assert.deepEqual([await classRows(onGround, onNew), await classRows(onNew, onGround)], [[], []]);
  assert.deepEqual([await classRows(onGround, alsoPower), await classRows(alsoPower, onGround)], [["Net SIG · net class | Property changed | — → Power"], ["Net SIG · net class | Property changed | Power → —"]]);
  assert.deepEqual(await classRows(onNew, pad("OUT", ["", "GND", "OUT"], ["GND", "OUT"])), ["Net OUT · net class | Property changed | Default → Power"]);
  // An automatic name that another net has now does not live on.
  const twice = (names, power) => board([resistor("R1", 5, 5, { own: r1, to: names[2], numbers: names }), resistor("R2", 15, 5, { own: r2, to: names[3], numbers: names })],
    { version: 20171130, numbers: names, head: rules("Default", { of: names.slice(1).filter((name) => name !== power) }) + rules("Power", { width: 0.5, of: [power] }) });
  const [first, renumbered] = [twice(["", "GND", "Net-(R1-Pad2)", "Net-(R2-Pad2)"], "Net-(R1-Pad2)"), twice(["", "GND", "Net-(R2-Pad2)", "Net-(R3-Pad2)"], "Net-(R2-Pad2)")];
  assert.deepEqual([await classRows(first, renumbered), await classRows(renumbered, first)], [[], []]);
  // KiCad 6 and later have them in another file.
  const { report: crossed, rows: none } = await found(old(...before), board([resistor("R1", 5, 5, { own: r1 })]));
  assert.ok(!none.some((row) => /class/.test(row)));
  assert.match(said(crossed), /2 net classes/);
});

test("between two KiCad versions, what only one of them says is counted and not listed", async () => {
  const old = [resistor("R1", 5, 5, { own: r1, extra: "(attr smd)" })], now = [resistor("R1", 5, 5, { own: r1, value: "1k", extra: "(attr smd) (locked yes)" })];
  const { report, rows } = await found(board(old), board(now, { version: 20241229 }));
  assert.deepEqual(rows, ["R1 · value | Property changed | 10k → 1k"]);
  const remark = report.remarks.find(({ kind }) => kind === "not_compared");
  assert.deepEqual([remark.text, remark.differs], ["The files are from different KiCad versions. 1 setting that only one of them has was not compared.", true]);
  assert.deepEqual((await found(board(old), board(now))).rows.sort(), ["R1 · locked | Property changed | — → yes", "R1 · value | Property changed | 10k → 1k"]);
});

test("a board of KiCad 4 is compared, also with one of KiCad 5", async () => {
  // Names have no quotes, and fills can be made of segments.
  const old = (version, { x = 5, fill = 1 } = {}) => file(`(kicad_pcb (version ${version}) (host pcbnew 4.0.7)
    (general (links 1) (no_connects 0) (area 0 0 30 20) (thickness 1.6) (drawings 1) (tracks 1) (zones 0) (modules 1) (nets 2)) (page A4)
    (layers (0 F.Cu signal) (31 B.Cu signal) (37 F.SilkS user) (44 Edge.Cuts user) (49 F.Fab user)) (setup (trace_min 0.2)) (net 0 "") (net 1 GND)
    (module Resistors_SMD:R_0402 (layer F.Cu) (tedit 58307A8E) (tstamp 5A10B2C3) (at ${x} 5 90) (path /5A10AAAA) (attr smd)
      (fp_text reference R1 (at 0 -1 90) (layer F.SilkS) (effects (font (size 1 1) (thickness 0.15)))) (fp_text value 10k (at 0 1 90) (layer F.Fab) (effects (font (size 1 1) (thickness 0.15))))
      (pad 1 smd rect (at -0.5 0 90) (size 0.5 0.6) (layers F.Cu F.Paste F.Mask) (net 1 GND)))
    (gr_line (start 0 0) (end 30 0) (angle 90) (layer Edge.Cuts) (width 0.1)) (segment (start 5 5) (end 9 5) (width 0.25) (layer F.Cu) (net 1))
    (zone (net 1) (net_name GND) (layer B.Cu) (tstamp 5A10B2C4) (hatch edge 0.508) (connect_pads (clearance 0.2)) (min_thickness 0.254) (fill yes (mode segment) (arc_segments 16) (thermal_gap 0.5) (thermal_bridge_width 0.5))
      (polygon (pts (xy 0 0) (xy 9 0) (xy 9 9))) (fill_segments (pts (xy ${fill} 1) (xy 2 1)))))`);
  assert.deepEqual((await found(old(4), old(20171130))).rows, []);
  assert.deepEqual((await found(old(4), old(4, { x: 7 }))).rows, ["R1 | Moved 2 mm"]);
  const { report, rows } = await found(old(4), old(4, { fill: 1.5 }));
  assert.deepEqual([rows, report.remarks.map((r) => r.differs)], [[], [true]]);
});

test("KiCad 4 places 3D models in inches and leaves out the usual text size", async () => {
  const old = (version, { model = "at", x = 0, size = "" } = {}) => file(`(kicad_pcb (version ${version}) (host pcbnew x) (layers (0 F.Cu signal) (37 F.SilkS user))
    (module L:R (layer F.Cu) (at 5 5) (fp_text reference R1 (at 0 -1) (layer F.SilkS) (effects (font ${size} (thickness 0.3)))) (model a.wrl (${model} (xyz ${x} 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))))`);
  const later = { model: "offset", size: "(size 1.524 1.524)" }, rows = async (a, b) => (await found(a, b)).rows;
  assert.deepEqual(await rows(old(4, { x: 0.1 }), old(20171130, { ...later, x: 2.54 })), []);
  assert.deepEqual(await rows(old(4, { x: 0.1 }), old(20171114, { x: 2.54 })), []);
  assert.deepEqual(await rows(old(4), old(20171130, { ...later, model: "at" })), []);
  assert.deepEqual(await rows(old(4, { x: 0.1 }), old(20171130, { ...later, x: 9 })), ["R1 · 3D model offset xyz | Property changed | 2.54, 0, 0 → 9, 0, 0"]);
  assert.deepEqual(await rows(old(4), old(20171130, { ...later, size: "(size 3 3)" })), ["R1 · reference text size (mm) | Property changed | 1.524, 1.524 → 3.000, 3.000"]);
});

test("what is left out never reads as no changes", async () => {
  const dimension = (mm) => `(dimension (type aligned) (layer "Dwgs.User") ${id()} (pts (xy 0 0) (xy ${mm} 0)) (height 2))`;
  const { report, rows } = await found(board([edge(), dimension(10)]), board([edge(), dimension(11), "(new_thing 1)"]));
  assert.deepEqual(rows, []);
  assert.deepEqual([report.remarks[0].differs, report.coverage.state], [true, "partial"]);
  assert.match(report.remarks[0].text, /1 dimension differs, 1 unknown item differs/);
});

test("a board that cannot be read safely is refused", async () => {
  const good = board([edge()]), text = new TextDecoder().decode(good.bytes);
  await assert.rejects(compare(good, file(text.slice(0, -30))), /cut off/);
  await assert.rejects(compare(good, file("(kicad_pcb (version 3) (host pcbnew \"(2013-07-07 BZR 4022)-stable\"))")), /from before KiCad 4/);
  await assert.rejects(compare(good, file("(kicad_sch (version 20230121))")), /KiCad board/);
  await assert.rejects(compare(good, file(text.replace("(start 0 0)", "(start 0 x)"))), /number/);
});
