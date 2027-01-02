import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { pairSettingsNotes } from "../src/lib/reviewExport.ts";
import { trueType } from "../src/formats/trueType.ts";
import { Damaged } from "../src/formats/unsupported.ts";

const occt = createRequire(import.meta.url)("occt-import-js");
const bytes = (text) => new Uint8Array(Buffer.from(text, "latin1")), type = (name, text) => trueType({ name, bytes: bytes(text) }).name.split(".").at(-1);
const step = (schema) => `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_SCHEMA(('${schema}'));\nENDSEC;`;

test("a file is read as what it holds, when its first bytes leave no doubt", () => {
  for (const [name, text, is] of [
    ["a.iges", step("AP214"), "step"], ["a.stp", step("IFC4"), "ifc"], ["a.ifc", step("AP242"), "step"], ["a.step", "S      1".padStart(80) + "\r\n", "iges"],
    ["a.dxf", "AC1027\0\0", "dwg"], ["a.dwg", "  0\r\nSECTION\r\n", "dxf"], ["a.svg", "0\nSECTION\n", "dxf"], ["a.glb", '{"asset":{"version":"2.0"}}', "gltf"], ["a.gltf", "glTF\x02\0\0\0", "glb"],
    ["a.step", "\nCASCADE Topology V3, (c) Open Cascade\n", "brep"], ["a.stl", "ply\nformat ascii 1.0\n", "ply"], ["a.obj", "3D Geometry File Format        5", "3dm"],
    ["a.svg", "999\nmade by hand\n  0\nSECTION\n", "dxf"], ["a.stl", "ply\ncomment made by hand\nformat ascii 1.0\n", "ply"],
  ]) assert.equal(type(name, text), is, name + " " + text.slice(0, 20));
  for (const [name, text] of [["a.STP", step("AP214")], ["a.igs", "S      1".padStart(80) + "\n"], ["a.stl", "solid a\n"], ["a.obj", "ISO-10303-21;"], ["a.step", ""], ["a.svg", "<svg>"], ["noending", step("AP214")]])
    assert.deepEqual(trueType({ name, bytes: bytes(text) }), { name, bytes: bytes(text) });
});

test("many comments at the start of a file do not hold it up", () => {
  // In a process of its own, as a pattern that hangs cannot be stopped from inside.
  const run = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `
    import { trueType } from ${JSON.stringify(new URL("../src/formats/trueType.ts", import.meta.url).href)};
    const read = (name, text) => { try { return trueType({ name, bytes: new TextEncoder().encode(text) }).name; } catch (error) { return error.message; } };
    const comments = "<!-- made by hand -->\\n".repeat(60);
    for (const [ending, root] of Object.entries({ urdf: "robot", xacro: "robot", sdf: "sdf", xml: "mujoco", svg: "svg", dae: "COLLADA", brd: "eagle", sch: "eagle", lbrn2: "LightBurnProject" }))
      for (const start of ["", '<?xml version="1.0"?>\\n']) console.log(read("a." + ending, start + comments + "<" + root + ">"));
    console.log(read("a.svg", "<!-- never closed ".repeat(1000)));
    console.log(read("a.svg", comments + "<!DOCTYPE html>"));`], { encoding: "utf8", timeout: 5000 });
  assert.equal(run.error, undefined);
  const names = ["urdf", "xacro", "sdf", "xml", "svg", "dae", "brd", "sch", "lbrn2"].flatMap((ending) => ["a." + ending, "a." + ending]);
  assert.deepEqual(run.stdout.trim().split("\n"), [...names, "a.svg", "This is a web page, not the SVG file. Download the file itself."], run.stderr);
});

test("the report says that a file has the ending of another type", async () => {
  const box = new Uint8Array(readFileSync(new URL("../../fixtures/accuracy/box.step", import.meta.url)));
  const remarks = async (...names) => (await compare(...names.map((name) => ({ name, bytes: box })), occt)).report.remarks?.map(({ text }) => text) ?? [];
  assert.deepEqual(await remarks("a.step", "b.iges"), ["The new file is named .iges, but holds STEP. Opened as STEP."]);
  assert.deepEqual(await remarks("a.igs", "b.step"), ["The old file is named .igs, but holds STEP. Opened as STEP."]);
  assert.deepEqual(await remarks("a.iges", "b.iges"), ["Both files are named .iges, but hold STEP. Opened as STEP."]);
  assert.deepEqual(await remarks("a.step", "b.stp"), []);
});

test("the review that is saved says the units and the precision of what the files hold", () => {
  const settings = { base: "mm", head: "in", tolerance: 0.15 }, notes = (file_types, ...names) => pairSettingsNotes({ file_types }, settings, ...names).join(" ");
  assert.equal(notes(["step", "step"], "a.stl", "b.stl"), "Requested CAD precision: standard.");
  assert.equal(notes(["step", "stl"], "a.step", "b.step"), "New file units (unitless input): in. Requested CAD precision: standard.");
  assert.equal(notes(undefined, "a.stl", "b.stl"), "Old file units (unitless input): mm. New file units (unitless input): in.");
});

test("files that hold different things are refused with the reason", async () => {
  const files = [step("AP214"), "0\nSECTION\n"].map((text) => ({ name: "a.step", bytes: bytes(text) }));
  await assert.rejects(compare(...files, occt), { message: "The new file is named .step, but holds DXF. Choose two files of the same kind." });
});

test("a web page with the name of a model is called a web page", () => {
  for (const text of ["<!DOCTYPE html><html>", "<?xml version='1.0'?><!-- a --><!DOCTYPE html PUBLIC>", "\xef\xbb\xbf\n<html lang='en'>"])
    assert.throws(() => type("a.3mf", text), (error) => error instanceof Damaged && error.message === "This is a web page, not the 3MF file. Download the file itself.");
});
