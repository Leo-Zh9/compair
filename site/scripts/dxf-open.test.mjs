import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { drawing } from "../src/formats/drawing.ts";
import { Unsupported } from "../src/formats/unsupported.ts";

const noCad = async () => {
  throw new Error("no CAD reader needed for DXF");
};
const dxfFile = (entities, { blocks = [], header = [] } = {}) => {
  let id = 0x20;
  const section = (name, rows) => ["0", "SECTION", "2", name, ...rows.flat().map(String), "0", "ENDSEC"];
  const withHandle = (entry) => (entry.includes(5) && entry.indexOf(5) % 2 === 1 ? entry : [entry[0], 5, (id++).toString(16), ...entry.slice(1)]);
  const lines = [
    ...(header.length ? section("HEADER", header) : []),
    ...(blocks.length
      ? section("BLOCKS", blocks.flatMap(([name, base, items]) => [
        ["BLOCK", 8, "0", 2, name, 70, 0, 10, base[0], 20, base[1], 30, 0],
        ...items.map(withHandle),
        ["ENDBLK"],
      ]).map((e) => ["0", ...e]))
      : []),
    ...section("ENTITIES", entities.map((e) => ["0", ...withHandle(e)])),
    "0", "EOF",
  ];
  return { name: "part.dxf", bytes: new TextEncoder().encode(lines.join("\n")) };
};
const run = (a, b, opts) => compare(dxfFile(a, opts), dxfFile(b, opts), noCad);
const changes = async (a, b, opts) =>
  (await run(a, b, opts)).report.changes.map((c) => [c.name, c.field, c.before, c.after]);

const line = (x1, y1, x2, y2, ...more) => ["LINE", 8, "0", 10, x1, 20, y1, 11, x2, 21, y2, ...more];
const circle = (x, y, r = 5, ...more) => ["CIRCLE", 8, "0", 10, x, 20, y, 40, r, ...more];
const arc = (x, y, r, start, end, ...more) => ["ARC", 8, "0", 10, x, 20, y, 40, r, 50, start, 51, end, ...more];
const ellipse = (x, y, mx, my, ratio = 0.5, ...more) => ["ELLIPSE", 8, "0", 10, x, 20, y, 11, mx, 21, my, 40, ratio, ...more];
const spline = (...more) => [
  "SPLINE", 8, "0", 70, 0, 71, 3, 72, 8, 73, 4,
  40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 1,
  10, 0, 20, 0, 10, 10, 20, 20, 10, 30, 20, 20, 10, 40, 20, 0,
  ...more,
];
const poly = (corners, closed = 1, ...more) => [
  "LWPOLYLINE", 8, "0", 90, corners.length, 70, closed,
  ...corners.flatMap(([x, y]) => [10, x, 20, y]),
  ...more,
];
const oldPoly = (corners, more = []) => [
  ["POLYLINE", 8, "0", 66, 1, 70, 1, 10, 0, 20, 0, 30, 0, ...more],
  ...corners.map(([x, y]) => ["VERTEX", 8, "0", 10, x, 20, y, 30, 0]),
  ["SEQEND"],
];
const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
const plate = [line(0, 0, 100, 0), line(100, 0, 100, 50)];
const viewport = (more = []) => ["VIEWPORT", 8, "0", 10, 150, 20, 100, 30, 0, 40, 297, 41, 210, ...more];

test("paper-space VIEWPORT opens cleanly while model-space and block VIEWPORT are refused", async () => {
  // Paper-space sheet viewport (67=1, 69=1) is ignored silently.
  const same = await run([...plate, viewport([67, 1, 69, 1])], plate);
  assert.deepEqual(same.report.changes, []);
  assert.equal(same.report.remarks, undefined);

  // Additional paper-space viewport (67=1, 69=2) opens and is reported honestly as not compared.
  const extra = await run([...plate, viewport([67, 1, 69, 2])], [...plate, viewport([67, 1, 69, 2])]);
  assert.deepEqual(extra.report.changes, []);
  assert.deepEqual(extra.report.remarks?.map((r) => [r.kind, r.text, r.differs]), [
    ["not_compared", "Not compared: 1 viewport.", false],
  ]);

  // Viewport inside a stored *Paper_Space block is skipped cleanly.
  const stored = await compare(
    dxfFile(plate, { blocks: [["*Paper_Space0", [0, 0], [viewport([69, 1]), viewport([69, 2])]]] }),
    dxfFile(plate),
    noCad,
  );
  assert.deepEqual(stored.report.changes, []);
  assert.deepEqual(stored.report.remarks?.map((r) => r.text), [
    "Not compared in the old file: 1 viewport. In the new one: nothing.",
  ]);

  // Model-space VIEWPORT (67 omitted or 67=0) is still refused with a plain reason.
  for (const space of [[], [67, 0], [67, 0, 69, 1]]) {
    const err = await run([...plate, viewport(space)], plate).then(() => assert.fail("expected refusal"), (e) => e);
    assert.ok(err instanceof Unsupported);
    assert.match(err.message, /Unsupported DXF entity VIEWPORT in model space or a block/);
  }

  // A VIEWPORT inside a regular model-space block is also refused.
  const blockErr = await compare(
    dxfFile([...plate, ["INSERT", 8, "0", 2, "V", 10, 0, 20, 0]], { blocks: [["V", [0, 0], [viewport([67, 1, 69, 2])]]] }),
    dxfFile(plate),
    noCad,
  ).then(() => assert.fail("expected refusal"), (e) => e);
  assert.ok(blockErr instanceof Unsupported);
  assert.match(blockErr.message, /VIEWPORT in model space or a block/);

  // A paper-space VIEWPORT with a decimal comma is still rejected.
  await assert.rejects(
    run([...plate, ["VIEWPORT", 67, 1, 8, "0", 10, "4,2", 20, 10]], plate),
    /decimal comma, as in 4,2/,
  );
});

test("flat entities with DXF thickness (39) are compared as flat and thickness changes are reported", async () => {
  // Same thickness produces no change, including explicit 0 vs omitted and sub-micron exporter noise.
  for (const [a, b] of [
    [[circle(10, 20, 5, 39, 3)], [circle(10, 20, 5, 39, 3)]],
    [[circle(10, 20, 5)], [circle(10, 20, 5, 39, 0)]],
    [[circle(10, 20, 5)], [circle(10, 20, 5, 39, 0.0003)]],
    [[circle(10, 20, 5, 39, 2)], [circle(10, 20, 5, 39, 2.00005)]],
  ]) {
    assert.deepEqual(await changes(a, b), []);
  }

  // Thickness converted from inches ($INSUNITS=1) matches equivalent mm thickness.
  const inch = dxfFile([circle(0, 0, 1, 39, 1)], { header: [[9, "$INSUNITS", 70, 1]] });
  const mm = dxfFile([circle(0, 0, 25.4, 39, 25.4)], { header: [[9, "$INSUNITS", 70, 4]] });
  assert.deepEqual((await compare(inch, mm, noCad)).report.changes, []);

  // Changed thickness is reported across supported flat entity types.
  assert.deepEqual(await changes([circle(10, 20, 5, 39, 2)], [circle(10, 20, 5, 39, 5)]), [["CIRCLE 20", "thickness (mm)", "2", "5"]]);
  assert.deepEqual(await changes([line(0, 0, 10, 0, 39, 1.5)], [line(0, 0, 10, 0, 39, 4)]), [["LINE 20", "thickness (mm)", "1.5", "4"]]);
  assert.deepEqual(await changes([arc(0, 0, 5, 0, 90, 39, 2)], [arc(0, 0, 5, 0, 90, 39, 3)]), [["ARC 20", "thickness (mm)", "2", "3"]]);
  assert.deepEqual(await changes([poly(square, 1, 39, 2)], [poly(square, 1, 39, 6)]), [["LWPOLYLINE 20", "thickness (mm)", "2", "6"]]);
  assert.deepEqual(await changes([ellipse(0, 0, 10, 0, 0.5, 39, 2)], [ellipse(0, 0, 10, 0, 0.5, 39, 7)]), [["ELLIPSE 20", "thickness (mm)", "2", "7"]]);
  assert.deepEqual(await changes([spline(39, 2)], [spline(39, 5)]), [["SPLINE 20", "thickness (mm)", "2", "5"]]);
  assert.deepEqual(await changes(oldPoly(square, [39, 5]), oldPoly(square, [39, 8])), [["POLYLINE 20", "thickness (mm)", "5", "8"]]);

  // Added, removed, and negative thickness are reported accurately.
  assert.deepEqual(await changes([circle(10, 20, 5)], [circle(10, 20, 5, 39, 5)]), [["CIRCLE 20", "thickness (mm)", undefined, "5"]]);
  assert.deepEqual(await changes([circle(10, 20, 5, 39, 5)], [circle(10, 20, 5)]), [["CIRCLE 20", "thickness (mm)", "5", undefined]]);
  assert.deepEqual(await changes([circle(10, 20, 5, 39, -2)], [circle(10, 20, 5, 39, -4)]), [["CIRCLE 20", "thickness (mm)", "-2", "-4"]]);

  // Combined geometry + thickness edit reports both fields, including on LWPOLYLINE outlines.
  assert.deepEqual(await changes([circle(10, 20, 5, 39, 2)], [circle(10, 20, 8, 39, 5)]), [
    ["CIRCLE 20", "radius (mm)", "5", "8"],
    ["CIRCLE 20", "thickness (mm)", "2", "5"],
  ]);
  assert.deepEqual(await changes([line(0, 0, 10, 0, 39, 2)], [line(0, 0, 15, 0, 39, 5)]), [
    ["LINE 20", "point 2 (mm)", "10, 0", "15, 0"],
    ["LINE 20", "thickness (mm)", "2", "5"],
  ]);
  assert.deepEqual(await changes([poly(square, 1, 39, 2)], [poly([[0, 0], [12, 0], [12, 10], [0, 10]], 1, 39, 5)]), [
    ["LWPOLYLINE 20", "outline", "4 corners", "4 corners: 2 corners moved, up to 2 mm"],
    ["LWPOLYLINE 20", "thickness (mm)", "2", "5"],
  ]);
  assert.deepEqual(await changes([poly(square, 1, 39, 2)], [poly(square, 0, 39, 5)]), [
    ["LWPOLYLINE 20", "closed", "true", "false"],
    ["LWPOLYLINE 20", "thickness (mm)", "2", "5"],
  ]);
  assert.deepEqual(await changes([poly(square, 1, 39, 2)], [poly([[0, 0], [12, 0], [10, 10], [0, 10]], 1, 39, 5)]), [
    ["LWPOLYLINE 20", "point 2 (mm)", "10, 0", "12, 0"],
    ["LWPOLYLINE 20", "thickness (mm)", "2", "5"],
  ]);

  // INSERT with non-zero thickness (39) or invalid thickness is still refused, and conflicting duplicate 39 values are rejected.
  await assert.rejects(
    compare(dxfFile([["INSERT", 8, "0", 2, "B", 10, 0, 20, 0, 39, 5]], { blocks: [["B", [0, 0], [circle(0, 0)]]] }), dxfFile(plate), noCad),
    /has a INSERT outside it/,
  );
  await assert.rejects(
    compare(dxfFile([["INSERT", 8, "0", 2, "B", 10, 0, 20, 0, 39, "4,2"]], { blocks: [["B", [0, 0], [circle(0, 0)]]] }), dxfFile(plate), noCad),
    /decimal comma, as in 4,2/,
  );
  assert.deepEqual(await changes([circle(10, 20, 5, 39, 2, 39, 2)], [circle(10, 20, 5, 39, 2)]), []);
  await assert.rejects(run([circle(10, 20, 5, 39, 2, 39, 5)], plate), /conflicting thickness values/);
  await assert.rejects(run([circle(10, 20, 5, 39, 2, 39, "4,2")], plate), /decimal comma, as in 4,2/);

  // A shape at another height than the others is still refused.
  await assert.rejects(run([...plate, circle(10, 20, 5, 30, 5, 39, 2)], plate), /has a CIRCLE outside it/);
});

test("DXF refusal messages explain the reason in plain words", async () => {
  // Polyline wrong vertex count vs too many corners.
  await assert.rejects(
    run([["LWPOLYLINE", 8, "0", 90, 3, 70, 1, 10, 0, 20, 0, 10, 10, 20, 0]], plate),
    /wrong number of corners/,
  );
  await assert.rejects(run([poly([], 1)], plate), /wrong number of corners/);
  await assert.rejects(run([poly(Array(10_001).fill([1, 2]), 0)], plate), /too many corners \(at most 10,000\)/);
  await assert.rejects(run(oldPoly(Array(10_001).fill([1, 2])), plate), /too many corners \(at most 10,000\)/);

  // Decimal comma numbers name the comma and show 4,2 / 4.2, while TEXT strings keep commas.
  for (const bad of ["4,2", "-4,2", "4,2e-3", "1.234,56", ",5"]) {
    await assert.rejects(run([line(bad, 0, 10, 0)], plate), /uses a decimal comma, as in 4,2.*\(4\.2\)/, bad);
  }
  await assert.rejects(run([circle(1, 2, 5, 39, "4,2")], plate), /decimal comma, as in 4,2/);
  assert.deepEqual(await changes([...plate, ["TEXT", 8, "0", 10, 0, 20, 0, 40, 2, 1, "bolt 4,2"]], [...plate, ["TEXT", 8, "0", 10, 0, 20, 0, 40, 2, 1, "bolt 4,2"]]), []);

  // Any other fault is named with the shape and its line, and without the words of the file.
  const said = async (entities, text, blocks) => {
    const error = await run(entities, entities, { blocks }).then(() => assert.fail("it opened"), (e) => e), line = Number(/line (\d+)\)/.exec(error.message)?.[1]);
    assert.equal(error.message.replace(/line \d+/, "line N"), text + " Export it again.");
    return new TextDecoder().decode(dxfFile(entities, { blocks }).bytes).split(/\r?\n/)[line - 1].trim();
  };
  const curve = (...rest) => ["SPLINE", 8, "0", 70, 0, 71, 3, ...rest], wave = [[0, 0], [1, 2], [2, 2], [3, 0]].flatMap(([x, y]) => [10, x, 20, y]), knots = (...all) => all.flatMap((k) => [40, k]);
  for (const bad of ["1x", "@UNITS@", "nan", "0x10"]) assert.equal(await said([circle(1, 1), line(bad, 0, 10, 0)], "A number in the DXF cannot be read (LINE, line N)."), "LINE");
  for (const [entity, text] of [
    [["LINE", 8, "0", 11, 4, 21, 4], "A shape in the DXF lacks a coordinate (LINE, line N)."],
    [["CIRCLE", 8, "0", 10, 4, 20, 4], "A shape in the DXF lacks a value (CIRCLE, line N)."],
    [["LWPOLYLINE", 8, "0", 10, 4, 20, 4], "A shape in the DXF lacks the number of its corners (LWPOLYLINE, line N)."],
    [[...line(0, 0, 9, 0), 39, ""], "A shape in the DXF lacks a value (LINE, line N)."],
    [["MTEXT", 8, "0", 10, 1, 20, 1, 1, "hi", 90, ""], "A shape in the DXF lacks a value (MTEXT, line N)."],
    [curve(...knots(0, 0, 0, 1, 1), ...wave), "A spline in the DXF lacks knots (SPLINE, line N)."],
    [curve(...knots(0, 0, 0, 0, 1, 1, 0.5, 1), ...wave), "A spline in the DXF cannot be read (SPLINE, line N)."],
    [curve(), "A spline in the DXF lacks points (SPLINE, line N)."],
  ]) assert.equal(await said([...plate, entity], text), entity[0]);
  // A name that the format does not have can be any text, also on a layout or hidden.
  for (const code of [67, 60]) assert.equal(await said([...plate, ["Safe to merge", 8, "0", code, 1, 40, "nan"]], "A number in the DXF cannot be read (line N)."), "Safe to merge");
  // In a block it is the line of the shape there, or of the block
  const place = ["INSERT", 8, "0", 2, "B", 10, 0, 20, 0];
  assert.equal(await said([...plate, place], "A number in the DXF cannot be read (CIRCLE, line N).", [["B", [0, 0], [circle("?", 0)]]]), "CIRCLE");
  assert.equal(await said([...plate, place], "A number in the DXF cannot be read (BLOCK, line N).", [["B", ["?", 0], [circle(0, 0)]]]), "BLOCK");
  assert.equal(await said([...plate, [...place, 50, "?"]], "A number in the DXF cannot be read (INSERT, line N).", [["B", [0, 0], [circle(0, 0)]]]), "INSERT");
  await assert.rejects(run([line("1".repeat(501), 0, 10, 0)], plate), /number in the DXF is too long/);

  // Other plain refusal messages.
  await assert.rejects(run([["MYSTERY"]], plate), /Unknown DXF entity\./);
  await assert.rejects(run([line(0, 0, 1, 0, 5, "A"), line(0, 1, 1, 1, 5, "A")], plate), /share the same ID \(handle\)/);
  await assert.rejects(run([["LINE", 5, "A", 8, "L".repeat(501), 10, 0, 20, 0, 11, 1, 21, 0]], plate), /layer, handle or block name cannot be read/);
  await assert.rejects(run([["SPLINE", 8, "0", 70, 0, 71, 3, ...Array(10_001).fill([10, 0, 20, 0]).flat()]], plate), /too many points \(at most 10,000\)/);
  await assert.rejects(
    compare(dxfFile([["INSERT", 8, "0", 2, "B", 10, 0, 20, 0, 41, 0]], { blocks: [["B", [0, 0], [circle(0, 0)]]] }), dxfFile(plate), noCad),
    /scale of zero/,
  );
  await assert.rejects(
    compare(dxfFile([["INSERT", 8, "0", 2, "B", 10, 0, 20, 0, 70, -1]], { blocks: [["B", [0, 0], [circle(0, 0)]]] }), dxfFile(plate), noCad),
    /invalid row or column count/,
  );
  await assert.rejects(run(oldPoly(square).slice(0, -1), plate), /end marker \(SEQEND\) is missing/);
  await assert.rejects(run(plate, plate, { header: [[9, "$INSUNITS", 70, 99]] }), /unit code that cannot be read/);
  assert.throws(() => drawing("not\na dxf", "mm"), /not a DXF file/);
  assert.throws(() => drawing("0\nSECTION\n2\nENTITIES\n0\nENDSEC", "mm"), /end marker \(EOF\) or shapes are missing/);
});

test("what another export computes in the last digits is told once, and an edit is listed", async () => {
  const told = async (a, b, opts) => {
    const { changes, remarks = [] } = (await run(a, b, opts)).report;
    return [changes.length, remarks.find((r) => r.kind === "fewer_decimals")?.text];
  };
  const says = (what) => `${what}, as two exports of one shape can, and ${/^1 /.test(what) ? "is" : "are"} not listed. An edit as small as this would not show.`;
  const [x, y] = [654.5753548951568, 3894.12251056091];
  const outline = (list, closed = 1, layer = "0") => ["LWPOLYLINE", 8, layer, 90, list.length, 70, closed, ...list.flatMap(([u, v, bulge = 0]) => [10, x + u, 20, y + v, 42, bulge])];
  const slot = (d = 0, bulge = 0.4142135623731) => [[-d, 0], [75.7500002017, 0, bulge], [81.7500002017, 6], [81.7500002017, 18], [-d, 18]];
  const bow = (d) => [...spline().slice(0, 27), ...[[0, 0], [10, 20 + d], [30, -20], [40, 0]].flatMap(([u, v]) => [10, x + u, 20, y + v])];
  const wide = circle(x, y, 7.123456789), one = says("1 shape differs by up to 0.0009 mm");
  assert.deepEqual(await told([outline(slot()), wide], [outline(slot(0.0009)), wide]), [0, one]);
  assert.deepEqual(await told([outline(slot()), wide], [outline(slot(0.0009)), circle(x + 3, y, 7.123456789)]), [1, one]);
  assert.deepEqual(await told([outline(slot()), wide], [outline(slot(0.0009), 1, "CUT"), wide]), [1, one]);
  // From another corner, and the other way round
  const later = [...slot(0.0009).slice(2), ...slot(0.0009).slice(0, 2)];
  const back = slot(0.0009).map((_, i, all) => [...all[4 - i].slice(0, 2), -(all[(8 - i) % 5][2] ?? 0)]);
  for (const list of [later, back]) assert.deepEqual(await told([outline(slot()), wide], [outline(list), wide]), [0, one]);
  // Further away, an arc with other ends or height, another number of corners, and an open line
  for (const other of [outline(slot(0.0011)), outline(slot(0, 0.4146)), outline([...slot(), [-5, 9]]), outline(slot(0.0009), 0)])
    assert.deepEqual(await told([outline(slot()), wide], [other, wide]), [1, undefined]);
  for (const [a, b, n] of [
    [circle(x, y, 5), circle(x + 0.0005, y, 5.0004), 0], [circle(x, y, 5), circle(x, y, 5.002), 1],
    [line(x, y, x + 40, y), line(x + 40, y + 0.0004, x, y), 0], [line(x, y, x + 40, y), line(x, y, x + 40, y + 0.002), 1],
    [arc(x, y, 40, 10, 80), arc(x, y, 40, 10.001, 80), 0], [arc(x, y, 4000, 10, 80), arc(x, y, 4000, 10.001, 80), 1],
    [circle(x, y, 5, 39, 2), circle(x, y, 5, 39, 2.5), 1],
    [bow(0), bow(0.0008), 0], [bow(0), bow(0.3), 1],
    // Numbers that somebody typed, in both files or in one
    [circle(10, 20, 5), circle(10.0005, 20, 5), 1], [circle(10, 20, 5), circle(10.00050000123, 20, 5), 1],
  ]) assert.deepEqual((await told([a], [b])).map((v) => (typeof v === "string" ? "told" : v)), [n, n ? undefined : "told"], JSON.stringify([a, b]));
  // In micrometers a thousandth of that is the limit, which is less than what is listed at all.
  const micro = { header: [[9, "$INSUNITS", 70, 13]] };
  assert.deepEqual(await told([circle(x, y, 50)], [circle(x + 0.5, y, 50)], micro), [1, undefined]);
  // A block that is only a little elsewhere, one that moved with noise inside, and one that turned about a far point
  const holes = (d = 0, at = 0) => ({ blocks: [["PORT", [0, 0], [circle(at + 1.23456789, 0, 4), circle(at + 21.23456789 + d, 0, 4)]]] });
  const placed = (d, angle = 0) => ["INSERT", 8, "0", 2, "PORT", 10, x + d, 20, y, 50, angle];
  const pair = async (a, b) => {
    const { changes, remarks = [] } = (await compare(dxfFile(...a), dxfFile(...b), noCad)).report;
    return [changes.map((c) => c.field), remarks[0]?.text];
  };
  assert.deepEqual(await pair([[placed(0)], holes()], [[placed(0.0005)], holes()]), [[], says("2 shapes differ by up to 0.0005 mm")]);
  assert.deepEqual(await pair([[placed(0)], holes()], [[placed(30)], holes(0.0005)]), [["place (mm)"], says("1 shape differs by up to 0.0005 mm")]);
  assert.equal((await pair([[placed(0)], holes(0, 9000)], [[placed(0, 0.001)], holes(0, 9000)]))[0].length > 0, true);
});
