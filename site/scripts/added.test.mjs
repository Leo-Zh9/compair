import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import occt from "occt-import-js";
import { contents } from "../src/formats/contents.ts";
import { freshWhenFull } from "../src/formats/model.ts";

const load = freshWhenFull(occt), at = (path) => new URL("../../" + path, import.meta.url);
const holds = (name, bytes, unit = "mm", reader = load) => contents({ name, bytes: typeof bytes === "string" ? strToU8(bytes) : bytes }, unit, reader);
const sound = readFileSync(at("examples/instrument-enclosure/enclosure.step"));

test("the Action gets the size and the parts of an added STEP and STL file", () => {
  const added = (path, name, env = {}) => {
    const run = spawnSync(process.execPath, ["--no-warnings", "scripts/added.mjs", at(path).pathname, name], { encoding: "utf8", env: { ...process.env, ...env } });
    return [run.status, run.stdout && JSON.parse(run.stdout)];
  };
  assert.deepEqual(added("examples/instrument-enclosure/enclosure.step", "new.step", { COMPAIR_UNIT: "in" }), [0, { dimensionsMm: [120, 84, 24], parts: 3 }]);
  assert.deepEqual(added("examples/bench-arm/mount.stl", "new.stl"), [0, { dimensionsMm: [100, 60, 8], assumedUnit: "mm" }]);
  assert.deepEqual(added("examples/bench-arm/mount.stl", "new.stl", { COMPAIR_UNIT: "cm" }), [0, { dimensionsMm: [1000, 600, 80], assumedUnit: "cm" }]);
  assert.deepEqual(added("examples/bench-arm/mount.stl", "new.step"), [1, ""]);
});

test("the size of a round part is that of its surface, not of the triangles in it", async () => {
  for (const type of ["step", "iges", "brep"]) {
    const { dimensionsMm } = await holds("a." + type, readFileSync(at("fixtures/accuracy-extended/sphere-grown." + type)));
    assert.deepEqual(dimensionsMm, [10.04, 10.04, 10.04], type);
  }
  // Two hundredths of a millimetre are enough to tell two boxes apart.
  for (const [name, x] of [["box", 10], ["box-grown", 10.02]])
    assert.deepEqual(await holds("a.step", readFileSync(at(`fixtures/accuracy/${name}.step`))), { dimensionsMm: [x, 10, 10], parts: 1 });
});

test("without a part of the file there is no size", async () => {
  const obj = "v 0 0 0\nv 9 0 0\nv 0 5 0\nv 0 0 3\nv 99 99 99\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n";
  // A corner that no triangle uses is not a part of the shape.
  assert.deepEqual(await holds("a.obj", obj), { dimensionsMm: [9, 5, 3], parts: 1, assumedUnit: "mm" });
  assert.equal(await holds("a.obj", obj + "l 1 5\n"), undefined);
  // A STEP or IGES file can have lines beside a solid, which the kernel does not mention.
  const text = sound.toString("latin1");
  assert.equal(await holds("a.step", text.replace(/\nENDSEC;\s*END-ISO/, "\n#999999=GEOMETRIC_CURVE_SET('',(#1));$&")), undefined);
  const iges = readFileSync(at("fixtures/accuracy/box.iges"), "latin1");
  assert.ok(await holds("a.iges", iges));
  assert.equal(await holds("a.iges", iges.replace(/^( {5}110.{56})00010000D/m, "$100000000D")), undefined);
  // The kernel can make no triangles for a body, or not for each of its faces.
  const { ReadStepFile } = await load();
  const without = (change) => holds("a.step", sound, "mm", async () => ({ ReadStepFile: (...file) => {
    const read = ReadStepFile(...file);
    change(read.meshes);
    return read;
  } }));
  assert.equal((await without(() => {})).parts, 3);
  assert.equal(await without((meshes) => (meshes[0].index.array = [])), undefined);

  const mesh = '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="5" z="0"/><vertex x="0" y="0" z="3"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="2" v2="0" v3="3"/></triangles></mesh>';
  const threeMF = (printable) => zipSync({ "3D/3dmodel.model": strToU8(`<model unit="inch"><resources><object id="1">${mesh}</object></resources><build><item objectid="1"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 20 0 0"${printable}/></build></model>`) });
  assert.deepEqual(await holds("a.3mf", threeMF("")), { dimensionsMm: [29 * 25.4, 5 * 25.4, 3 * 25.4], parts: 2 });
  assert.equal(await holds("a.3mf", threeMF(' printable="0"')), undefined);
  assert.equal(await holds("a.urdf", '<robot name="a"><link name="b"/></robot>'), undefined);
  for (const type of ["svg", "lbrn2"]) assert.equal(await holds("a." + type, "<svg/>"), undefined);
});

test("a drawing has a width and a height, also around an arc", async () => {
  const dxf = (shapes, header = "") => `${header}0\nSECTION\n2\nENTITIES\n${shapes}0\nENDSEC\n0\nEOF\n`;
  const arc = "0\nARC\n8\n0\n10\n0\n20\n0\n40\n100\n50\n1\n51\n179\n", line = "0\nLINE\n8\n0\n10\n-100\n20\n0\n11\n100\n21\n0\n";
  assert.deepEqual(await holds("a.dxf", dxf(arc + line)), { dimensionsMm: [200, 100], assumedUnit: "mm" });
  assert.deepEqual(await holds("a.dxf", dxf(arc + line, "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n5\n0\nENDSEC\n")), { dimensionsMm: [2000, 1000] });
  assert.equal(await holds("a.dxf", dxf(arc + line + "0\nTEXT\n8\n0\n10\n500\n20\n0\n40\n5\n1\nnote\n")), undefined);
});
