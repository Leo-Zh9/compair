import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { changeRows, roundWords } from "../src/lib/rows.ts";
import { delta, facts } from "../src/lib/review.ts";

const fixture = (path) => readFileSync(new URL(`../../fixtures/controlled/${path}.step`, import.meta.url), "utf8");
const step = (text) => ({ name: "part.step", bytes: strToU8(text) });
let cad;
const rows = async (old, now) => {
  const { report, scene } = await compare(step(old), step(now), async () => (cad ??= await occt()));
  return changeRows(report, scene).filter((r) => r.cat === "geometry_modified");
};
const said = async (old, now) => (await rows(old, now)).map(delta);

// The same plate with a closed room inside.
function hollow(text, room = [[20, 30], [30, 30], [30, 35], [20, 35]]) {
  const inner = plate([room], 4, 1, 100000), [, faces] = inner.match(/=(CLOSED_SHELL\([^;]*);/);
  const own = inner.match(/DATA;\n([^]*?)#\d+=CLOSED_SHELL/)[1];
  return text.replace(/=MANIFOLD_SOLID_BREP\('',(#\d+)\)/, "=BREP_WITH_VOIDS('',$1,(#900002))")
    .replace("ENDSEC;\nEND", `${own}#900001=${faces};\n#900002=ORIENTED_CLOSED_SHELL('',*,#900001,.F.);\nENDSEC;\nEND`);
}
// The same plate with its round walls written as free-form faces.
function freeform(text) {
  let n = 500000;
  const more = [], at = (id) => text.match(new RegExp(`${id}=CARTESIAN_POINT\\('',\\(([^)]*)`))[1].split(",").map(Number);
  const result = text.replace(/=CYLINDRICAL_SURFACE\('',(#\d+),([\d.]+)\)/g, (_, place, radius) => {
    const [x, y] = at(text.match(new RegExp(`${place}=AXIS2_PLACEMENT_3D\\('',(#\\d+)`))[1]), r = Number(radius);
    const rows = [0, 5].map((z) => [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]]
      .map(([u, v]) => (more.push(`#${++n}=CARTESIAN_POINT('',(${[x + r * u, y + r * v, z].map((c) => c.toFixed(9))}));`), "#" + n)));
    // Along the arc and then along the axis, so that the normal points away from the axis.
    const w = [1, 0, 1, 0, 1, 0, 1, 0, 1].map((v) => (v ? "1." : String(Math.SQRT1_2)));
    return `=(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,1,(${rows[0].map((p, i) => `(${p},${rows[1][i]})`)}),.CYLINDRICAL_SURF.,.T.,.F.,.F.)` +
      `B_SPLINE_SURFACE_WITH_KNOTS((3,2,2,2,3),(2,2),(0.,1.,2.,3.,4.),(0.,1.),.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()` +
      `RATIONAL_B_SPLINE_SURFACE((${w.map((v) => `(${v},${v})`)}))REPRESENTATION_ITEM('')SURFACE())`;
  });
  return result.replace("ENDSEC;\nEND", more.join("\n") + "\nENDSEC;\nEND");
}
// A plate as a STEP file. An outline is a list of [x, y], or [x, y, cx, cy] for an arc about that centre to
// the point, against the clock when "left" follows. The first outline is the plate, the others are openings.
// One with a floor or a roof is closed at that height. One can also end in another: "above" its roof, or "below"
// its floor. A pin with a floor hangs under the plate, and one with a roof stands on it.
function plate(outlines, height = 5, floor = 0, first = 0) {
  let n = first, faces = [];
  const lines = [], put = (text) => (lines.push(`#${++n}=${text};`), "#" + n), num = (v) => v.toFixed(9);
  const point = (p) => put(`CARTESIAN_POINT('',(${p.map(num)}))`), way = (d) => put(`DIRECTION('',(${d.map(num)}))`);
  const place = (p, z, x) => put(`AXIS2_PLACEMENT_3D('',${point(p)},${way(z)},${way(x)})`);
  const edge = (a, b, curve) => put(`EDGE_CURVE('',${a},${b},${curve},.T.)`), use = (e, same) => put(`ORIENTED_EDGE('',*,*,${e},.${same ? "T" : "F"}.)`);
  const loop = (edges) => put(`FACE_BOUND('',${put(`EDGE_LOOP('',(${edges}))`)},.T.)`), face = (loops, surface, same) => faces.push(put(`ADVANCED_FACE('',(${loops}),${surface},.${same ? "T" : "F"}.)`));
  const line = (p, d) => put(`LINE('',${point(p)},${put(`VECTOR('',${way(d)},1.)`)})`);
  const ends = outlines.map((outline) => {
    const { pin } = outline, bottom = outline.floor ?? outline.above?.roof ?? (pin ? height : floor), top = outline.roof ?? outline.below?.floor ?? (pin ? floor : height);
    const at = outline.map(([x, y]) => [bottom, top].map((z) => put(`VERTEX_POINT('',${point([x, y, z])})`)));
    const up = outline.map(([x, y], i) => edge(at[i][0], at[i][1], line([x, y, bottom], [0, 0, 1]))), low = [], high = [];
    outline.forEach(([x, y, cx, cy, left], i) => {
      const k = (i + outline.length - 1) % outline.length, [px, py] = outline[k], d = [x - px, y - py], long = Math.hypot(...d), r = Math.hypot(x - cx, y - cy);
      const curve = (z) => cx === undefined ? line([px, py, z], [d[0] / long, d[1] / long, 0]) : put(`CIRCLE('',${place([cx, cy, z], [0, 0, left ? 1 : -1], [1, 0, 0])},${num(r)})`);
      const [b, t] = [0, 1].map((side) => edge(at[k][side], at[i][side], curve(side ? top : bottom)));
      low.push(b), high.push(t);
      const surface = cx === undefined ? put(`PLANE('',${place([px, py, 0], [d[1] / long, -d[0] / long, 0], [0, 0, 1])})`) : put(`CYLINDRICAL_SURFACE('',${place([cx, cy, 0], [0, 0, 1], [1, 0, 0])},${num(r)})`);
      face([loop([use(b, true), use(up[i], true), use(t, false), use(up[k], false)])], surface, cx === undefined || left);
    });
    if (outline.tip) {
      // Each half of the round wall goes on as half a cone.
      const [[x, y, cx, cy]] = outline, r = Math.hypot(x - cx, y - cy), end = [cx, cy, bottom - outline.tip], sharp = put(`VERTEX_POINT('',${point(end)})`);
      const down = outline.map(([u, v], i) => edge(at[i][0], sharp, line([u, v, bottom], [cx - u, cy - v, -outline.tip].map((c) => c / Math.hypot(r, outline.tip)))));
      low.forEach((e, i) => face([loop([use(e, false), use(down[(i + 1) % 2], true), use(down[i], false)])], put(`CONICAL_SURFACE('',${place([cx, cy, bottom], [0, 0, 1], [1, 0, 0])},${num(r)},${num(Math.atan(r / outline.tip))})`), false));
    }
    return [loop(low.map((e) => use(e, false)).reverse()), loop(high.map((e) => use(e, true)))];
  });
  const flat = (z, up, loops) => face(loops, put(`PLANE('',${place([0, 0, z], [0, 0, up], [1, 0, 0])})`), true);
  const pick = (side, which) => ends.filter((_, i) => which(outlines[i])).map((loops) => loops[side]);
  outlines.forEach((one, i) => {
    if (one.floor !== undefined && !one.tip) flat(one.floor, one.pin ? -1 : 1, [ends[i][0], ...pick(1, (o) => o.below === one)]);
    if (one.roof !== undefined) flat(one.roof, one.pin ? 1 : -1, [ends[i][1], ...pick(0, (o) => o.above === one)]);
  });
  flat(floor, -1, [...pick(0, (o) => o.floor === undefined && !o.above && !o.pin), ...pick(1, (o) => o.pin && o.floor !== undefined)]);
  flat(height, 1, [...pick(1, (o) => o.roof === undefined && !o.below && !o.pin), ...pick(0, (o) => o.pin && o.roof !== undefined)]);
  const solid = put(`MANIFOLD_SOLID_BREP('',${put(`CLOSED_SHELL('',(${faces}))`)})`);
  const units = ["LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)", "NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.)", "NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT()"].map((u) => put(`(${u})`));
  const context = put(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${units}))REPRESENTATION_CONTEXT('',''))`);
  const shape = put(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${place([0, 0, 0], [0, 0, 1], [1, 0, 0])},${solid}),${context})`);
  const app = put("APPLICATION_CONTEXT('automotive design')"), product = put(`PRODUCT('plate','plate','',(${put(`PRODUCT_CONTEXT('',${app},'mechanical')`)}))`);
  const definition = put(`PRODUCT_DEFINITION('','',${put(`PRODUCT_DEFINITION_FORMATION('','',${product})`)},${put(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`)})`);
  put(`SHAPE_DEFINITION_REPRESENTATION(${put(`PRODUCT_DEFINITION_SHAPE('','',${definition})`)},${shape})`);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
}
const around = [[0, 0], [60, 0], [60, 40], [0, 40]];
const hole = (x, y, d) => [[x + d / 2, y, x, y], [x - d / 2, y, x, y]];
const blind = (x, y, d, floor) => Object.assign(hole(x, y, d), { floor });
const tip = (x, y, d, floor) => Object.assign(blind(x, y, d, floor), { tip: 2 }); // as a drill leaves it, 2 mm deep
const joined = (x, y, d, ends) => Object.assign(hole(x, y, d), ends);
const stepped = (x, y, d, wide, floor) => { const step = blind(x, y, wide, floor); return [step, joined(x, y, d, { below: step })]; };
const box = (x, y, long, wide, ends) => Object.assign([[x, y], [x, y + wide], [x + long, y + wide], [x + long, y]], ends);
const slot = (x, y, d, long) => [[x, y - d / 2], [x, y + d / 2, x, y], [x + long, y + d / 2], [x + long, y - d / 2, x + long, y]];

test("a reshaped STEP part says which holes changed", async () => {
  const two = (words) => Array(2).fill("Reshaped · " + words); // the part is there twice
  assert.deepEqual(await said(fixture("c05_add_hole/base"), fixture("c05_add_hole/head")), two("new 8 mm hole"));
  assert.deepEqual(await said(fixture("c05_add_hole/head"), fixture("c05_add_hole/base")), two("removed 8 mm hole"));
  assert.deepEqual(await said(fixture("c16_hole_shift/base"), fixture("c16_hole_shift/head")), two("5 mm hole moved 2 mm"));
  const old = plate([around, hole(10, 10, 3.4), hole(30, 10, 3.4), hole(50, 10, 3.4), hole(30, 30, 8)]);
  const three = (d) => [hole(10, 10, d), hole(30, 10, d), hole(50, 10, d)];
  assert.deepEqual(await said(old, plate([around, ...three(3.8), hole(30, 30, 8)])), ["Reshaped · 3 holes 3.4 → 3.8 mm"]);
  assert.deepEqual(await said(old, plate([around, ...three(3.8), hole(32, 30, 8)])), ["Reshaped · 3 holes 3.4 → 3.8 mm and 8 mm hole moved 2 mm"]);
  // The old largest distance is still there, for the one who opens the row.
  const [row] = await rows(old, plate([around, ...three(5.4), hole(30, 30, 8)]));
  assert.ok(facts(row).some(({ text }) => text === "Up to 1 mm apart"));
});

test("a plate that grew by less than its exact faces can tell stays among the small differences", async () => {
  const small = [[0, 0], [20, 0], [20, 10], [0, 10]];
  const { report } = await compare(step(plate([small])), step(plate([small], 5.0009)), async () => (cad ??= await occt()));
  const text = "Largest measured mesh gap is 0.0009 mm (0.9 µm). Whether the source CAD exceeds the threshold of 0.15 mm is unverified. That can be a small edit or another export of the same shape.";
  assert.deepEqual([report.changes, report.remarks.map((r) => [r.kind, r.text]), report.coverage.state], [[], [["cad_threshold_unverified", text]], "inconclusive"]);
});

test("other changes of the part are never left out", async () => {
  const old = plate([around, hole(10, 10, 5), slot(30, 20, 6, 12)]);
  assert.deepEqual(await said(old, plate([around, hole(10, 10, 6), slot(30, 20, 6, 14)])), ["Reshaped · hole 5 → 6 mm and other changes"]);
  assert.deepEqual(await said(old, plate([[[0, 0], [60, 0], [60, 42], [0, 42]], hole(10, 10, 6), slot(30, 20, 6, 12)])), ["Reshaped · hole 5 → 6 mm and other changes"]);
  assert.deepEqual(await said(old, plate([around, hole(10, 10, 6), slot(30, 20, 6, 12)])), ["Reshaped · hole 5 → 6 mm"]);
});

test("an opening that came or went counts although all its surfaces are still there", async () => {
  // Four square openings on a grid: each wall of one lies in the same plane as a wall of another.
  const square = (x, y) => [[x, y], [x, y + 6], [x + 6, y + 6], [x + 6, y]], [a, b, c, d] = [square(30, 5), square(48, 5), square(30, 28), square(48, 28)];
  const [old, now] = [[hole(12, 20, 5)], [hole(12, 20, 6)]], words = "Reshaped · hole 5 → 6 mm";
  assert.deepEqual(await said(plate([around, ...old, a, b, c, d]), plate([around, ...now, a, b, c, d])), [words]);
  assert.deepEqual(await said(plate([around, ...old, a, b, c, d]), plate([around, ...now, a, b, c])), [words + " and other changes"]);
  assert.deepEqual(await said(plate([around, ...old, a, b, c]), plate([around, ...now, a, b, c, d])), [words + " and other changes"]);
  assert.deepEqual(await said(plate([around, ...old, a, d]), plate([around, ...now, b, c])), [words + " and other changes"]);
});

test("the end of a slot and a rounded edge are no holes, and one with a flat side is", async () => {
  const quiet = async (a, b) => { const [text, ...more] = await said(plate(a), plate(b)); assert.deepEqual(more, []); assert.match(text, /^Reshaped · up to /); };
  await quiet([around, slot(20, 20, 6, 12)], [around, slot(20, 20, 7, 12)]);
  const rounded = (r) => [[r, 0], [60, 0], [60, 40], [0, 40], [0, r], [r, 0, r, r, "left"]].slice(1);
  await quiet([rounded(4), hole(30, 20, 5)], [rounded(6), hole(30, 20, 5)]);
  // Most of a wall, and a flat side that stays where it is.
  const flat = (r, y = 3.5) => { const x = Math.sqrt(r * r - y * y); return [[30 + x, 20 + y], [30, 20 - r, 30, 20], [30 - x, 20 + y, 30, 20]]; };
  assert.deepEqual(await said(plate([around, flat(4)]), plate([around, flat(4.5)])), ["Reshaped · hole 8 → 9 mm"]);
  assert.deepEqual(await said(plate([around, flat(4)]), plate([around, flat(4.5, 3.9)])), ["Reshaped · hole 8 → 9 mm and other changes"]);
});

test("a part that turned a little about one of its holes has no hole that moved", async () => {
  // The hole at 30, 20 and the flat faces stay, everything else turns by half a degree about it.
  const by = Math.PI / 360, turn = ([x, y, cx, cy, ...more]) => {
    const at = (u, v) => [30 + (u - 30) * Math.cos(by) - (v - 20) * Math.sin(by), 20 + (u - 30) * Math.sin(by) + (v - 20) * Math.cos(by)];
    return [...at(x, y), ...(cx === undefined ? [] : at(cx, cy)), ...more];
  };
  const parts = [around, hole(30, 20, 8), hole(50, 30, 5)];
  for (const text of await said(plate(parts), plate(parts.map((outline) => outline.map(turn))))) assert.doesNotMatch(text, /hole/);
  // Beside another edit, which makes the part reshaped.
  const now = [around, hole(30, 20, 8), hole(50, 30, 5), hole(10, 30, 7)].map((outline) => outline.map(turn));
  for (const text of await said(plate(parts), plate(now))) assert.doesNotMatch(text, /moved/);
});

test("where more than one reading fits, the row says only what is certain", async () => {
  const row = (...x) => plate([around, ...x.map((v) => hole(v, 20, 4))]);
  // One hole went to the other end of the row, or all of them moved on by one place.
  assert.deepEqual(await said(row(10, 20, 30), row(20, 30, 40)), ["Reshaped · new 4 mm hole and removed 4 mm hole"]);
  // They did not all go equally far.
  const three = (up) => plate([[[0, 0], [60, 0], [60, 30], [50, 40], [0, 40]], hole(20, 20 + 3 * up, 5), hole(40, 20 + 3 * up, 5), hole(30, 20 - 6 * up, 5)]);
  assert.deepEqual(await said(three(1), three(-1)), ["Reshaped · 3 holes of 5 mm moved"]);
});

test("a hole that got deeper or less deep has other changes, wherever its floor is", async () => {
  // The floors of the holes that stay are level with the old and the new floor.
  const all = (...some) => plate([around, blind(50, 10, 4, 6), blind(50, 30, 4, 3), joined(35, 32, 4, { roof: 3 }), ...some], 10);
  const says = async (old, now, words) => assert.deepEqual(await said(all(...old), all(...now)), ["Reshaped · " + words]);
  const more = " and other changes", through = hole(20, 20, 8), low = blind(20, 20, 8, 6);
  await says([low], [blind(20, 20, 9, 3)], "hole 8 → 9 mm" + more);
  await says([low], [hole(20, 20, 9)], "hole 8 → 9 mm" + more);
  await says([through], [blind(20, 20, 9, 6)], "hole 8 → 9 mm" + more);
  await says([low], [blind(23, 20, 8, 3)], "8 mm hole moved 3 mm" + more);
  await says([through], [blind(23, 20, 8, 6)], "8 mm hole moved 3 mm" + more);
  await says(stepped(20, 20, 6, 11, 6), stepped(20, 20, 6, 13, 3), "hole 11 → 13 mm" + more);
  await says([low, blind(35, 20, 8, 6)], [blind(23, 20, 8, 6), blind(38, 20, 8, 3)], "2 holes of 8 mm moved 3 mm" + more);
  // Each of them went 3 mm and got the depth of the other one, or they changed places.
  await says([low, blind(35, 20, 8, 3)], [blind(23, 20, 8, 3), blind(38, 20, 8, 6)], "2 holes of 8 mm moved" + more);
  // Nothing but the diameter or the place.
  await says([low], [blind(20, 20, 9, 6)], "hole 8 → 9 mm");
  await says([low], [blind(23, 20, 8, 6)], "8 mm hole moved 3 mm");
  await says([through], [hole(20, 20, 9)], "hole 8 → 9 mm");
  await says([low, hole(35, 20, 8)], [blind(23, 20, 8, 6), hole(38, 20, 8)], "2 holes of 8 mm moved 3 mm");
  await says(stepped(20, 20, 6, 11, 6), stepped(20, 20, 6, 13, 6), "hole 11 → 13 mm");
  // From both sides, and then only from above. In the middle nothing but the smaller hole tells.
  const back = joined(20, 20, 11, { roof: 3 }), twice = (d) => { const step = blind(20, 20, d, 6); return [step, back, joined(20, 20, 6, { below: step, above: back })]; };
  await says(twice(11), stepped(20, 20, 6, 12, 6), "hole 11 → 12 mm" + more);
  await says(stepped(20, 20, 6, 12, 6), twice(11), "hole 12 → 11 mm" + more);
  // Wider on both sides, and the file has them in another order.
  const wide = [joined(20, 20, 12, { roof: 3 }), blind(20, 20, 12, 6)];
  await says(twice(11), [...wide, joined(20, 20, 6, { below: wide[1], above: wide[0] })], "hole 11 → 12 mm");
  // A pin of the same width under the hole has no part in it.
  const pin = (ends) => Object.assign([[24, 20, 20, 20, "left"], [16, 20, 20, 20, "left"]], { pin: true, ...ends }), under = pin({ floor: -4 }), over = pin({ roof: 14 });
  await says([low, under], [blind(20, 20, 9, 6), under], "hole 8 → 9 mm");
  await says([joined(20, 20, 8, { roof: 3 }), over], [joined(20, 20, 9, { roof: 3 }), over], "hole 8 → 9 mm");
  // Out of a pocket, and with half of it in a pocket of the same depth.
  const pocket = box(33, 12, 12, 16, { floor: 6 }), half = Math.sqrt(7);
  await says([pocket, joined(39, 20, 8, { below: pocket })], [pocket, hole(20, 20, 8)], "8 mm hole moved 19 mm");
  await says([pocket, low], [Object.assign([[33, 20 - half], [33, 20 + half, 30, 20], [33, 28], [45, 28], [45, 12], [33, 12]], { floor: 6 })], "8 mm hole moved 10 mm");
});

test("holes of two depths that all moved have no other changes, also by more than half of their pitch", async () => {
  const rest = [hole(10, 5, 3), hole(50, 5, 3), hole(10, 35, 3)];
  const says = async (old, now, words) => assert.deepEqual(await said(plate([around, ...rest, ...old], 10), plate([around, ...rest, ...now], 10)), ["Reshaped · " + words]);
  await says([tip(12, 20, 8, 6), hole(32, 20, 8)], [tip(24, 20, 8, 6), hole(44, 20, 8)], "2 holes of 8 mm moved");
  await says([tip(12, 20, 5, 7), hole(24, 20, 5)], [tip(20, 20, 5, 7), hole(32, 20, 5)], "2 holes of 5 mm moved");
  await says([tip(12, 20, 5, 3), tip(32, 20, 5, 8)], [tip(24, 20, 5, 3), tip(44, 20, 5, 8)], "2 holes of 5 mm moved");
  await says([blind(12, 20, 8, 6), hole(32, 20, 8)], [blind(24, 20, 8, 6), hole(44, 20, 8)], "2 holes of 8 mm moved");
  const room = box(5, 10, 50, 20, { floor: 3, roof: 6 }), entry = joined(8, 14, 4, { above: room }), into = (x) => joined(x, 20, 8, { above: room }), on = (x) => [into(x), joined(x, 20, 8, { below: room })];
  await says([room, entry, into(12), ...on(32)], [room, entry, into(24), ...on(44)], "2 holes of 8 mm moved");
});

test("a hole in one flange has nothing to do with a screw hole in the flange below it", async () => {
  const gap = box(5, 5, 50, 30, { floor: 5, roof: 25 }), at = (x, y) => joined(x, y, 8, { above: gap });
  const says = async (old, now, words) => {
    const [a, b] = [old, now].map((some) => plate([around, gap, joined(12, 20, 3, { below: gap }), joined(12, 30, 3, { below: gap }), ...some], 30));
    assert.deepEqual(await said(a, b), ["Reshaped · " + words]);
  };
  await says([at(12, 20)], [at(45, 20)], "8 mm hole moved 33 mm");
  await says([at(45, 20)], [at(12, 20)], "8 mm hole moved 33 mm");
  await says([at(12, 20), at(45, 20)], [at(12, 12), at(45, 12)], "2 holes of 8 mm moved 8 mm");
});

test("a through hole and a blind one far apart are not one hole that moved", async () => {
  const all = (...some) => plate([around, hole(50, 10, 4), blind(50, 30, 4, 6), ...some], 10), words = ["Reshaped · new 8 mm hole and removed 8 mm hole"];
  assert.deepEqual(await said(all(hole(10, 10, 8)), all(blind(35, 30, 8, 6))), words);
  assert.deepEqual(await said(all(blind(35, 30, 8, 6)), all(hole(10, 10, 8))), words);
  // One went a little and stayed open, so the blind one is not near a hole that it could have been.
  assert.deepEqual(await said(all(hole(10, 10, 8), hole(10, 30, 8)), all(hole(10, 16.5, 8), blind(35, 20, 8, 6))), ["Reshaped · 2 new holes of 8 mm and removed 2 holes of 8 mm"]);
  // Only one of the two can have become blind where it was.
  assert.deepEqual(await said(all(hole(10, 10, 8), hole(10, 30, 8)), all(blind(10, 16.5, 8, 6), blind(35, 20, 8, 6))), ["Reshaped · 2 new holes of 8 mm and removed 2 holes of 8 mm"]);
  assert.deepEqual(await said(all(hole(10, 10, 8)), all(hole(35, 30, 8))), ["Reshaped · 8 mm hole moved 32.016 mm"]);
});

test("the words for holes", () => {
  const words = (faces, others = false) => roundWords(faces.map((f) => ({ hollow: true, count: 1, ...f })), others);
  assert.equal(words([{ before: 7.25, after: 7.55 }], true), "hole 7.25 → 7.55 mm and other changes");
  assert.equal(words([{ after: 8, count: 2 }]), "2 new holes of 8 mm");
  assert.equal(words([{ before: 8, count: 2 }]), "removed 2 holes of 8 mm");
  assert.equal(words([{ before: 5.1, after: 5.1, count: 3 }]), "3 holes of 5.1 mm moved");
  assert.equal(words([{ hollow: false, before: 8, after: 9 }]), "cylinder 8 → 9 mm");
  const four = [{ after: 1 }, { after: 2 }, { after: 3 }, { after: 4 }];
  assert.equal(words(four), "new 1 mm hole, new 2 mm hole and 2 more");
  assert.equal(words(four, true), "new 1 mm hole, new 2 mm hole, 2 more and other changes");
});

test("a part with a room inside and round walls written as free-form faces are read too", async () => {
  const [old, now] = [5, 6].map((d) => plate([around, hole(10, 10, d), hole(50, 10, 5)])), words = ["Reshaped · hole 5 → 6 mm"];
  assert.deepEqual(await said(old, now), words);
  assert.deepEqual(await said(hollow(old), hollow(now)), words);
  assert.deepEqual(await said(old, freeform(now)), words);
  assert.deepEqual(await said(freeform(old), now), words);
  // A round room that nobody can reach is no hole.
  const [room, wider] = [6, 8].map((d) => hollow(old, [[25 + d / 2, 25, 25, 25, "left"], [25 - d / 2, 25, 25, 25, "left"]]));
  assert.deepEqual(await said(room, wider), ["Reshaped · up to 1 mm"]);
});
