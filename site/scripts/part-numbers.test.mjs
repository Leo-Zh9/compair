import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { changedNumbers } from "../src/formats/step/partNumbers.ts";
import { delta, facts, partName } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

// Each product is its part number and its name, as the file writes them.
const step = (...products) => new TextEncoder().encode(products.map(([number, name], i) => `#${i + 1}=PRODUCT('${number}','${name}',$,(#9));\n`).join(""));
const changed = (old, now) => changedNumbers(step(...old), step(...now))?.numbers.map(({ name, count, before, after }) => [name, count, before, after]);

test("a STEP file with other part numbers says how many and which", async () => {
  const written = readFileSync("../fixtures/controlled/c05_add_hole/base.step", "latin1");
  const edit = (from, to) => (text) => {
    assert.ok(text.includes(from));
    return text.replace(from, to);
  };
  const run = async (...edits) => {
    const file = (text) => ({ name: "a.step", bytes: new Uint8Array(Buffer.from(text, "latin1")) });
    const { report, scene } = await compare(file(written), file(edits.reduce((text, change) => change(text), written)), () => (cad ??= occt()));
    return { report, rows: changeRows(report, scene) };
  };
  let cad;
  const { report, rows } = await run(edit("'leg_tube','leg_tube'", "'PN-7','leg_tube'"), edit("'foot_pad','foot_pad'", "'PN-8','foot_pad'"));
  assert.deepEqual(report.counts, { metadata_changed: 1 });
  assert.deepEqual(rows.map((r) => [partName(r), delta(r)]), [["Part numbers", "2 changed"]]);
  assert.deepEqual(facts(rows[0]), ["leg_tube: leg_tube → PN-7", "foot_pad: foot_pad → PN-8"].map((text) => ({ text, folded: true, caveat: false })));
  // A program may end a line inside a name or a number. That is no change.
  assert.deepEqual((await run(edit("'leg_tube','leg_tube'", "'leg_\r\ntube','leg_tu\nbe'"))).report.changes, []);
});

test("only a number that surely changed counts", () => {
  assert.deepEqual(changed([["PN-1", "Lid"], ["PN-2", "Box"]], [["PN-3", "Lid"], ["PN-2", "Box"]]), [["Lid", 1, "PN-1", "PN-3"]]);
  assert.equal(changed([["PN-1", "Lid"]], [["PN-1", "Cover"]]), undefined); // renamed
  assert.equal(changed([["PN-1", "Lid"]], [["PN-2", "Cover"]]), undefined); // perhaps another part
  assert.equal(changed([["PN-1", "Lid"]], [["PN-1", "Lid"], ["PN-2", "Lid"]]), undefined); // one more
  // Two of three have another number, and nobody can say which one got which.
  assert.deepEqual(changed([["1", "Lid"], ["2", "Lid"], ["3", "Lid"]], [["5", "Lid"], ["4", "Lid"], ["1", "Lid"]]), [["Lid", 2, "2, 3", "4, 5"]]);
  // The program counts parts that have their name as the number. A count of its own is a number.
  assert.equal(changed([["Lid", "Lid"], ["Lid_1", "Lid"]], [["Lid_2", "Lid"], ["Lid", "Lid"]]), undefined);
  assert.deepEqual(changed([["PN-1_1", "Lid"]], [["PN-1_2", "Lid"]]), [["Lid", 1, "PN-1_1", "PN-1_2"]]);
  // No number, an apostrophe, and letters that the file writes as codes
  assert.deepEqual(changed([["", "Lid''s \\X2\\00FC\\X0\\"]], [["\\X\\D8 5", "Lid''s \\X2\\00\r\nFC\\X0\\"]]), [["Lid's ü", 1, "none", "Ø 5"]]);
  assert.deepEqual(changed([["1", "Geh\\S\\duse \\X4\\0001F600\\X0\\"]], [["2", "Gehäuse 😀"]]), [["Gehäuse 😀", 1, "1", "2"]]);
  const latin = (number) => new Uint8Array(Buffer.from(`#1=PRODUCT('${number}','Gehäuse',$,(#9));`, "latin1"));
  assert.equal(changedNumbers(latin("1"), latin("2")).numbers[0].name, "Gehäuse");
  // Without a name the number is the name, so this is another part.
  assert.equal(changed([["Lid", ""], ["PN-1", ""]], [["Motor", ""], ["PN-1", ""]]), undefined);
  // The quote that ends a text is missing in a damaged file.
  assert.equal(changedNumbers(step(["PN-1", "Lid"]), new TextEncoder().encode("#1=PRODUCT('" + "x".repeat(2e7))), undefined);
  assert.equal(changedNumbers(step(["PN-1", "Lid"]), new TextEncoder().encode("#1=PRODUCT('" + "''".repeat(1e7))), undefined);
});
