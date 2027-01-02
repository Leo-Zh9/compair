import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { pin, plate } from "../../../scripts/shared-cases.mjs";
import { compare } from "../compare.ts";
import { cases } from "./cases.mjs";

test("an IGES file in inches has the same size as one in millimeters", async () => {
  const [iges] = cases.iges, kernel = await occt();
  const inches = (part) => ({ ...part, at: part.at.map((x) => x / 25.4), size: part.size.map((x) => x / 25.4) });
  const text = iges([plate, pin].map(inches)), changed = text.replace("1.,2,2HMM", "1.,1,2HIN");
  assert.notEqual(changed, text);
  const list = async (...pair) => (await compare(...pair.map((data) => ({ name: "part.iges", bytes: strToU8(data) })), async () => kernel)).report.changes;
  assert.deepEqual(await list(iges([plate, pin]), changed), []);
  assert.ok((await list(iges([plate, pin]), text)).length, "the unit is read from the file");
});

test("a solid that an IGES file moves with a matrix is not called unchanged", async () => {
  const [iges] = cases.iges, kernel = await occt(), plain = iges([plate, pin]);
  // Gives one solid a matrix, which adds one entity to the file.
  const placed = (x, y, which = 0) => {
    const rows = plain.split("\n").filter(Boolean), of = (letter) => rows.filter((row) => row[72] === letter), number = (v) => String(v).padStart(8);
    const entries = of("D"), values = of("P"), n = entries.length + 1, solid = entries.flatMap((row, i) => (i % 2 === 0 && +row.slice(0, 8) === 186 ? [i] : []))[which];
    entries[solid] = entries[solid].slice(0, 48) + number(n) + entries[solid].slice(56);
    entries.push([124, values.length + 1, 0, 0, 0, 0, 0, 0].map(number).join("") + "00010000D" + String(n).padStart(7), [124, 0, 0, 1, 0].map(number).join("").padEnd(72) + "D" + String(n + 1).padStart(7));
    values.push(`124,1.,0.,0.,${x}.,0.,1.,0.,${y}.,0.,0.,1.,0.D0;`.padEnd(64) + number(n) + "P" + String(values.length + 1).padStart(7));
    const end = `S      1G      1D${String(entries.length).padStart(7)}P${String(values.length).padStart(7)}`.padEnd(72) + "T      1";
    return [...of("S"), ...of("G"), ...entries, ...values, end].join("\n") + "\n";
  };
  const report = async (...pair) => (await compare(...pair.map((data) => ({ name: "part.iges", bytes: strToU8(data) })), async () => kernel)).report;
  const said = async (...pair) => (await report(...pair)).remarks?.filter(({ text }) => /^1 solid in an IGES file has a place/.test(text)).map(({ differs }) => differs) ?? [];
  assert.deepEqual(await said(plain, placed(30, 0)), [true]);
  assert.deepEqual(await said(placed(30, 0), placed(0, 9)), [true]);
  assert.deepEqual(await said(placed(30, 0), placed(30, 0, 1)), [true], "the other solid");
  assert.deepEqual(await said(placed(30, 0), placed(30, 0)), [false]);
  const other = (text) => text.split("\n").map((row) => ("GP".includes(row[72]) ? row.slice(0, 64).replaceAll(",", "|").replaceAll(";", "#") + row.slice(64) : row)).join("\n"); // delimiters
  assert.deepEqual(await said(other(placed(30, 0)), other(placed(0, 9))), [true]);
  assert.deepEqual(await said(other(plain), other(placed(0, 0))), []);
  assert.deepEqual(await said(plain, placed(0, 0)), []);
  assert.deepEqual(await said(plain, plain), []);
});
