import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { damagedStep } from "../src/formats/step/damagedStep.ts";
import { withoutEmptyHidden } from "../src/formats/step/emptyHidden.ts";

const sound = readFileSync(new URL("../../fixtures/controlled/c16_hole_shift/base.step", import.meta.url), "latin1");
const bytes = (text) => new Uint8Array(Buffer.from(text, "latin1"));
const file = (text) => ({ name: "gantry.step", bytes: bytes(text) });
const damaged = "This STEP file is damaged, and parts may be missing from it. Download or export it again.";
const cut = "This STEP file is cut off. Its end is missing. Download or export it again.";
const told = "At least one STEP file is damaged. Data such as a color or a property is missing from it.";

test("a damaged STEP file is refused, because the kernel would drop parts of it without a word", async () => {
  const middle = sound.indexOf("\n", sound.length / 2) + 1;
  const holes = { zeros: sound.slice(0, middle) + "\0".repeat(4096) + sound.slice(middle + 4096), gone: sound.slice(0, middle) + sound.slice(sound.indexOf(";\n", middle + 4096) + 2) };
  const kernel = await occt(), parts = (text) => kernel.ReadStepFile(bytes(text), null).meshes.length;
  for (const [name, text] of Object.entries(holes)) {
    assert.ok(parts(text) < parts(sound), name); // and it says that all is well
    const load = async () => assert.fail("the kernel is not needed");
    await assert.rejects(compare(file(text), file(sound), load), { message: damaged }, name);
    await assert.rejects(compare(file(sound), file(text), async () => kernel), { message: damaged }, name);
  }
  for (const part of [0.1, 0.5, 0.9]) assert.throws(() => damagedStep(bytes(sound.slice(0, sound.length * part))), { message: cut });
  assert.throws(() => damagedStep(bytes(sound.trimEnd().slice(0, -8))), { message: cut });
  assert.equal(damagedStep(bytes("/* made by hand */\n" + sound)), undefined);
  assert.throws(() => damagedStep(bytes("/* made by hand */\n" + sound.slice(0, sound.length / 2))), { message: cut });
});

test("a STEP file is judged by the same cases as in the exact check", () => {
  const cases = JSON.parse(readFileSync(new URL("damaged-step.json", import.meta.url), "utf8"));
  const step = (data, after = "") => bytes(`ISO-10303-21;\nHEADER;\nFILE_NAME('#77','',(''),(''),'','','');\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;${after}`);
  for (const data of cases.sound) assert.equal(damagedStep(step(data)), undefined, data);
  for (const data of cases.worn) assert.equal(damagedStep(step(data)), told, data);
  for (const data of cases.damaged) assert.throws(() => damagedStep(step(data)), { message: damaged }, data);
  for (const data of cases.cut) assert.throws(() => damagedStep(step(data)), { message: cut }, data);
  assert.equal(damagedStep(bytes(sound)), undefined);
  assert.equal(damagedStep(step("#1=PRODUCT('','');", "\n\0\0(#9)")), undefined);
  assert.equal(damagedStep(bytes(Buffer.from(step("#1=PRODUCT('');")).toString().toLowerCase())), undefined);
  assert.equal(damagedStep(bytes("no STEP file (#1)")), undefined); // the kernel refuses it
});

test("a STEP file in which a part has lost its shape or its place is refused", async () => {
  const kernel = await occt();
  for (const type of ["SHAPE_DEFINITION_REPRESENTATION", "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION"]) {
    const lines = [...sound.matchAll(new RegExp(String.raw`#\d+ = ${type}\([^;]*;\r?\n`, "g"))], text = sound.replace(lines.at(-1)[0], "");
    await assert.rejects(compare(file(sound), file(text), async () => kernel), { message: damaged }, type);
  }
  const more = (data) => bytes(sound.replace(/ENDSEC;\s*END-ISO/, (end) => data + "\n" + end));
  assert.throws(() => damagedStep(more("#900001=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11),#10);")), { message: damaged });
  // Triangles or a sketch beside the solid, and a second shape definition for a property, are no damage.
  const part = sound.match(/#(\d+) = PRODUCT_DEFINITION\(/)[1], place = sound.match(/#(\d+) = NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/)[1];
  for (const data of ["#900001=TESSELLATED_SHAPE_REPRESENTATION('',(#11),#10);", "#900001=SHAPE_REPRESENTATION('sketch',(#11),#10);", `#900001=PRODUCT_DEFINITION_SHAPE('','',#${part});`,
    `#900001=PRODUCT_DEFINITION_SHAPE('','',#${place});`, "#900001=PRODUCT_DEFINITION_SHAPE('','',#900002);\n#900002=SHAPE_ASPECT('','',#900001,.T.);"])
    assert.equal(damagedStep(more(data)), undefined, data);
});

test("a STEP file without a color or a property is compared, and the report says that it is damaged", async () => {
  const kernel = await occt(), worn = sound.replace(/ENDSEC;\s*END-ISO/, (end) => "#900001=STYLED_ITEM('color',(#900002),#10);\n" + end);
  for (const [old, now, said] of [[sound, sound, []], [worn, sound, [told]], [sound, worn, [told]], [worn, worn, [told]]]) {
    const { report } = await compare(file(old), file(now), async () => kernel);
    assert.deepEqual([report.changes, report.remarks?.map((r) => r.text) ?? []], [[], said]);
  }
});

test("an empty list of hidden things does not stop a STEP file from being read", async () => {
  const kernel = await occt(), ending = /ENDSEC;\s*END-ISO/, hidden = sound.replace(ending, (end) => "#900001 = INVISIBILITY(());\n" + end);
  assert.throws(() => kernel.ReadStepFile(bytes(hidden), null)); // without the repair
  for (const [old, now] of [[hidden, sound], [sound, hidden], [hidden, hidden]]) {
    const { report } = await compare(file(old), file(now), occt);
    assert.deepEqual([report.changes, report.remarks ?? []], [[], []]);
  }
  const step = (data) => bytes(`ISO-10303-21;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;`), text = (data) => Buffer.from(withoutEmptyHidden(step(data))).toString("latin1");
  const empty = "#2=INVISIBILITY(());", kept = "#1=PRODUCT('it''s','',$);", after = "#3=PRODUCT('');";
  for (const entry of [empty, "#2 = INVISIBILITY(());", "#2\r\n =\n INVISIBILITY (\r\n ( )\n ) ;"])
    assert.equal(text(kept + entry + after + entry), Buffer.from(step(kept + " ".repeat(entry.length) + after + " ".repeat(entry.length))).toString("latin1"));
  for (const data of [`#1=PRODUCT('${empty}','');`, `#1=PRODUCT('it''s ${empty}');`, `/* ${empty} */`, `/* it's */#1=PRODUCT(';${empty}');`, "#2=INVISIBILITY((#1));", "#2=INVISIBILITY(());".replace("#2", "2"), "#2=MY_INVISIBILITY(());", "#2=INVISIBILITY(('()'));", "#2=INVISIBILITY(())"]) {
    const given = step(data);
    assert.equal(withoutEmptyHidden(given), given, data); // the same bytes, and no copy of them
  }
  // The word again and again, with nothing else near it, takes no longer than the file is long.
  for (const data of ["INVISIBILITY\n", "INVISIBILITY(", "#1=INVISIBILITY(\n"]) {
    const given = bytes(`/*${data.repeat(200_000)}*/`), from = performance.now();
    assert.equal(withoutEmptyHidden(given), given);
    assert.ok(performance.now() - from < 2000, data);
  }
});
