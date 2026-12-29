import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../src/formats/compare.ts";
import { linkedFiles, pairUnits } from "../src/components/studio/studioLink.ts";
import { localComparison, localDefaults, needsCadPrecision, refitLocalBatch, replaceLocalFile, unitlessModel, usesFallbackUnits } from "../src/components/studio/localComparison.ts";

const file = name => new File(["data"], name);
const slot = (id, name, unit = "mm", customName = "") => ({ id, file: name === null ? null : file(name), unit, customName });

test("the workbench retains its default request and model family", () => {
  const result = localComparison(file("BASE.OBJ"), "mm", [slot(1, "head.STL")], localDefaults);
  assert.deepEqual(result[0].settings, { base: "mm", head: "mm", tolerance: 0.15, precision: "auto" });
  assert.ok(Object.isFrozen(result[0].settings));
  assert.equal(unitlessModel(file("old.BREP")), true);
  assert.equal(unitlessModel(file("old.DXF")), false);
  assert.equal(needsCadPrecision(file("old.IGS")), true);
  assert.equal(needsCadPrecision(file("old.GLTF")), false);
});

test("base settings are shared; filled stable slots retain their own units and names", () => {
  const base = file("base.obj");
  const slots = [slot(7, "v1.STL", "m", "first"), slot(11, null), slot(13, "v3.BREP", "in", "third"), slot(18, "v4.3MF", "cm")];
  const draft = { tolerance: 0.02, precision: "high" };
  const pairs = localComparison(base, "cm", slots, draft);
  assert.deepEqual(pairs.map(p => [p.id, p.customName, p.settings]), [
    [7, "first", { base: "cm", head: "m", tolerance: 0.02, precision: "auto" }],
    [13, "third", { base: "cm", head: "in", tolerance: 0.02, precision: "high" }],
    [18, "", { base: "cm", head: "mm", tolerance: 0.02, precision: "auto" }],
  ]);
  slots[0].unit = "mm";
  slots[0].file = file("replacement.obj");
  draft.tolerance = 0.5;
  assert.equal(pairs[0].file.name, "v1.STL");
  assert.equal(pairs[0].settings.head, "m");
  assert.equal(pairs[0].settings.tolerance, 0.02);
  assert.deepEqual(localComparison(base, "cm", slots.filter(s => s.id !== 7), draft).map(p => p.id), [13, 18]);
});

test("replacement resets only the replaced file's unit; embedded units are not overridden", () => {
  const original = slot(4, "old.obj", "m", "named");
  const replacement = file("new.obj");
  assert.deepEqual(replaceLocalFile(original, replacement), { ...original, file: replacement, unit: "mm" });
  assert.equal(original.unit, "m");
  assert.deepEqual(replaceLocalFile(original, null), { ...original, file: null, unit: "mm" });
  assert.deepEqual(localComparison(file("base.step"), "in", [slot(2, "head.glb", "cm")], { tolerance: 1, precision: "ultra" })[0].settings,
    { base: "mm", head: "mm", tolerance: 1, precision: "ultra" });
});

test("validation rejects an invalid later pair before returning a plan", () => {
  const base = file("base.obj");
  for (const threshold of [NaN, Infinity, 0, 0.0009, 101]) {
    assert.throws(() => localComparison(base, "mm", [slot(1, "ok.obj")], { ...localDefaults, tolerance: threshold }), /threshold/);
  }
  assert.throws(() => localComparison(base, "bad", [slot(1, "ok.obj")], localDefaults), /units/);
  assert.throws(() => localComparison(base, "mm", [slot(1, "ok.obj"), slot(2, "bad.zip")], localDefaults), /Unpack/);
  assert.throws(() => localComparison(base, "mm", [slot(1, "ok.obj"), slot(2, "robot.urdf")], localDefaults), /two 3D models/);
  assert.throws(() => localComparison(file("base.urdf"), "mm", [slot(1, "head.urdf"), slot(2, "next.urdf")], localDefaults), /one pair at a time/);
  assert.throws(() => localComparison(base, "mm", [{ ...slot(1, "empty.obj"), file: new File([], "empty.obj") }], localDefaults), /empty/);
  assert.throws(() => localComparison(base, "mm", Array.from({ length: 5 }, (_, i) => slot(i, "head.obj")), localDefaults), /four revisions/);
  assert.throws(() => localComparison(base, "mm", [slot(1, null)], localDefaults), /four revisions/);
  assert.equal(localComparison(base, "mm", Array.from({ length: 4 }, (_, i) => slot(i, "head.obj")), localDefaults).length, 4);
});

test("robot descriptions and drawings keep applicable settings", () => {
  const custom = { tolerance: 2, precision: "ultra" }, plain = { base: "mm", head: "mm", tolerance: 0.15, precision: "auto" };
  const [robot, ...others] = localComparison(file("base.urdf"), "in", [slot(1, null), slot(2, "head.xacro", "cm")], custom);
  assert.equal(robot.file.name, "head.xacro");
  assert.deepEqual(robot.settings, plain);
  assert.equal(others.length, 0);
  assert.deepEqual(localComparison(file("old.DXF"), "in", [slot(1, "new.dxf", "cm")], custom)[0].settings, { ...plain, base: "in", head: "cm" });
  assert.equal(usesFallbackUnits(file("old.DXF")), true);
  assert.equal(unitlessModel(file("old.DXF")), false);
  assert.equal(usesFallbackUnits(file("old.urdf")), false);
  assert.equal(localComparison(file("base.obj"), "mm", [slot(1, "head.obj")], custom)[0].settings.tolerance, 2);
  assert.throws(() => localComparison(file("base.urdf"), "mm", [slot(1, "head.dxf")], custom), /two robot descriptions/);
  assert.throws(() => localComparison(file("base.urdf"), "mm", [slot(1, "notes.txt")], custom), /unsupported/);
  assert.throws(() => localComparison(file("base.urdf"), "mm", [slot(1, null)], custom), /four revisions/);
});

test("a refit changes the shared base or one installed head, without touching draft names", () => {
  const batch = {
    baseFile: file("base.obj"), baseUnit: "mm", options: { tolerance: 0.02, precision: "high" },
    nameSlots: [
      { id: 7, file: file("first.obj"), variantId: "v1", unit: "mm" },
      { id: 13, file: file("third.brep"), variantId: "v2", unit: "cm" },
      { id: 18, file: file("embedded.glb"), variantId: "v3", unit: "mm" },
    ],
  };
  const head = refitLocalBatch(batch, "v2", { side: "head", unit: "m" });
  assert.equal(head.baseFile, batch.baseFile);
  assert.deepEqual(head.slots.map(s => [s.id, s.unit, s.customName]), [[7, "mm", null], [13, "m", null], [18, "mm", null]]);
  assert.deepEqual(localComparison(head.baseFile, head.baseUnit, head.slots, head.options).map(p => p.settings.head), ["mm", "m", "mm"]);
  const base = refitLocalBatch(batch, "v1", { side: "base", unit: "in" });
  assert.deepEqual(localComparison(base.baseFile, base.baseUnit, base.slots, base.options).map(p => p.settings.base), ["in", "in", "in"]);
  assert.deepEqual(batch.nameSlots.map(s => s.unit), ["mm", "cm", "mm"]);
  assert.equal(batch.baseUnit, "mm");
  assert.equal(refitLocalBatch(batch, "v1", { side: "head", unit: "mm" }), null);
  assert.equal(refitLocalBatch(batch, "v3", { side: "head", unit: "m" }), null);
  assert.equal(refitLocalBatch(batch, "missing", { side: "base", unit: "m" }), null);
  assert.equal(refitLocalBatch(batch, "v1", { side: "base", unit: "invalid" }), null);
  assert.equal(refitLocalBatch({ ...batch, baseFile: file("base.step") }, "v1", { side: "base", unit: "m" }), null);
});


test("DXF fallback units from earlier and current links preserve physical size; written units win", async () => {
  const circle = (radius, insunits) => new File([(insunits === undefined ? [] :
    [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, insunits, 0, "ENDSEC"])
    .concat([0, "SECTION", 2, "ENTITIES", 0, "CIRCLE", 8, "Outline", 10, 0, 20, 0, 40, radius, 0, "ENDSEC", 0, "EOF"]).join("\n")], "drawing.dxf");
  const source = async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const earlier = linkedFiles("#units=in,mm,0.15");
  const roundtrip = linkedFiles("#units=" + pairUnits({ baseUnit: "in", nameSlots: [{ unit: "mm" }], options: localDefaults }));
  for (const [base, head, link] of [
    [circle(1), circle(25.4), earlier],
    [circle(1), circle(25.4), roundtrip],
    [circle(1, 1), circle(25.4, 4), linkedFiles("#units=mm,in,0.15")],
    [circle(1, 0), circle(25.4, 0), earlier],
  ]) {
    const [pair] = localComparison(base, link.base, [{ id: 1, file: head, customName: null, unit: link.heads[0] }], link.options);
    const out = await compare(await source(base), await source(head), () => { throw Error("Unexpected CAD reader"); }, pair.settings);
    assert.deepEqual(out.report.changes, []);
  }
  const [wrong] = localComparison(circle(1), "mm", [{ id: 1, file: circle(25.4), customName: null, unit: "mm" }], localDefaults);
  const out = await compare(await source(circle(1)), await source(circle(25.4)), () => { throw Error("Unexpected CAD reader"); }, wrong.settings);
  assert.ok(out.report.changes.length, "unspecified units are not inferred from equal shapes");
});
