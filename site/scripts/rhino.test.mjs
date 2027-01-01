import test from "node:test";
import assert from "node:assert/strict";
import rhino3dm from "rhino3dm";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";

const r = await rhino3dm(), reader = Object.assign(async () => assert.fail("no CAD kernel"), { rhino: () => rhino3dm() });
const v = (X, Y = 0, Z = 0) => ({ X, Y, Z }), shift = (x) => r.Transform.translation(v(x));
const red = { r: 255, g: 0, b: 0, a: 255 }, blue = { r: 0, g: 0, b: 255, a: 255 };

// A solid box. Each of its faces has a saved mesh of n × n squares, or none.
function box(x, size = 10, n = 1) {
  const brep = r.Brep.createFromBox({ Min: v(x), Max: v(x + size, size, size) });
  for (const face of n ? brep.faces : []) {
    const mesh = new r.Mesh(), { Min, Max } = face.getBoundingBox(false), low = [Min.X, Min.Y, Min.Z], high = [Max.X, Max.Y, Max.Z];
    const flat = low.findIndex((value, k) => value === high[k]), [u, w] = [(flat + 1) % 3, (flat + 2) % 3], out = low[flat] > [x, 0, 0][flat];
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const at = [...low];
      at[u] += (size * i) / n;
      at[w] += (size * j) / n;
      mesh.vertices.add(...at);
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const a = i * (n + 1) + j, corners = [a, a + n + 1, a + n + 2, a + 1];
      mesh.faces.addFace(...(out ? corners : corners.reverse()));
    }
    face.setMesh(r.MeshType.Render, mesh);
  }
  return brep;
}
const attributes = (fields = {}) => Object.assign(new r.ObjectAttributes(), fields);
function file(build, version = 8) {
  const f = new r.File3dm(), options = new r.File3dmWriteOptions();
  f.settings.modelUnitSystem = r.UnitSystem.Millimeters;
  build(f);
  options.version = version;
  return f.toByteArray(options);
}
const ids = Array.from({ length: 9 }, (_, i) => `${i + 1}0000000-0000-4000-8000-000000000000`);
// Objects with ids that stay, as in Rhino.
const boxes = (...list) => file((f) => list.forEach((brep, i) => brep && f.objects.add(brep, attributes({ name: "Box " + i, objectId: ids[i] }))));
const read = (bytes) => model({ name: "a.3dm", bytes }, "mm", reader);
const diff = async (a, b) => (await compare({ name: "a.3dm", bytes: a }, { name: "b.3dm", bytes: b }, reader)).report;
const kinds = ({ changes }) => changes.map(({ category }) => category).filter((kind) => kind !== "quantity_changed");
const said = ({ remarks = [] }) => remarks.map(({ text }) => text).join(" ");
const left = ({ positions }) => Math.min(...positions.filter((_, i) => i % 3 === 0));

test("blocks, layers, colors and units are read as Rhino shows them", async () => {
  const { parts, warning } = await read(file((f) => {
    f.settings.modelUnitSystem = r.UnitSystem.Centimeters;
    const frame = f.layers.addLayer("Frame", red), off = f.layers.addLayer("Off", red), inner = f.layers.addLayer("Inner", blue, f.layers.findIndex(off).id);
    f.layers.findIndex(off).isVisible = false;
    const own = attributes({ layerIndex: frame, colorSource: r.ObjectColorSource.ColorFromParent });
    const bolt = f.instanceDefinitions.add("Bolt", "", v(0), [box(0)], [own]);
    const nested = new r.InstanceReferenceGeometry(f.instanceDefinitions.get(bolt).id, shift(100));
    const pair = f.instanceDefinitions.add("Pair", "", v(0), [box(0), nested], [attributes({ name: "Plate" }), own]);
    f.objects.addInstanceObject(pair, shift(1000), attributes({ layerIndex: frame, colorSource: r.ObjectColorSource.ColorFromObject, objectColor: blue }));
    f.objects.add(box(0), attributes({ layerIndex: inner }));
    f.objects.add(box(0), attributes({ name: "Gone", mode: r.ObjectMode.Hidden }));
  }));
  assert.deepEqual(parts.map(({ path }) => path.join("/")), ["Frame/Pair/Plate", "Frame/Pair/Bolt/Bolt"]);
  assert.deepEqual(parts.map(left), [10000, 11000]);
  assert.equal(parts[1].painted[0].color, "#0000ff");
  assert.equal(warning, undefined);
});

test("only an edit is a change, whatever mesh was saved", async () => {
  const old = boxes(box(0), box(50), box(100));
  for (const same of [old, boxes(box(0, 10, 4), box(50, 10, 3), box(100)), boxes(box(0), box(50, 10, 0), box(100, 10, 0))]) {
    const report = await diff(old, same);
    assert.deepEqual([kinds(report), said(report)], [[], ""]);
  }
  for (const [now, kind] of [
    [boxes(box(0), box(53), box(100)), "position_modified"],
    [boxes(box(0), undefined, box(100)), "removed"],
    [boxes(box(0), box(50), box(100), box(150)), "added"],
    [boxes(box(0), box(50, 12), box(100)), "geometry_modified"],
  ]) assert.deepEqual(kinds(await diff(old, now)), [kind]);
});

test("a surface without a mesh is counted, or the file is refused", async () => {
  const report = await diff(boxes(box(0), box(50, 10, 0)), boxes(box(0), box(50, 12)));
  assert.deepEqual(kinds(report), []);
  assert.match(said(report), /Left out: 1 unmeshed object\. The unmeshed objects differ\..*shade the view/);
  await assert.rejects(read(boxes(box(0), box(50, 10, 0))), /no saved mesh/);
  await assert.rejects(diff(boxes(box(0, 10, 0)), boxes(box(0, 10, 0))), /no saved mesh/);
  // Without ids nobody can tell which one the other became.
  const fresh = (...list) => file((f) => list.forEach((brep) => f.objects.add(brep, null)));
  await assert.rejects(diff(fresh(box(0), box(50)), fresh(box(0), box(70, 30, 0))), /no saved mesh/);
  assert.deepEqual(kinds(await diff(fresh(box(0), box(50)), fresh(box(0), box(50, 10, 0)))), []);
});

test("a solid that is broken inside is not called unchanged", async () => {
  const whole = boxes(box(0)), first = (bytes) => [...(r.File3dm.fromByteArray(bytes)?.objects ?? [])][0]?.geometry;
  const sum = first(whole).dataCRC(0), view = new DataView(whole.buffer, whole.byteOffset);
  let at = 32, broken;
  while (view.getUint32(at, true) !== 0x10000013) at += 12 + Number(view.getBigInt64(at + 4, true));
  for (at += 60; !broken && at < whole.length; at++) {
    const bytes = whole.slice();
    bytes[at] ^= 1;
    const brep = first(bytes);
    if (brep && !brep.isValid && brep.dataCRC(0) === sum) broken = bytes;
  }
  const report = await diff(whole, broken);
  assert.deepEqual(kinds(report), []);
  assert.match(said(report), /The surface data of 1 object differs/);
  assert.equal(said(await diff(broken, broken)), "");
});

test("what is hidden or has no surface is said", async () => {
  const make = (mode, to) => file((f) => {
    f.objects.add(box(0), attributes({ objectId: ids[0], mode }));
    f.objects.add(box(50), attributes({ objectId: ids[1] }));
    f.objects.addLine(v(0), v(to), attributes({ objectId: ids[2] }));
    f.objects.addTextDot("A", v(1), attributes({ objectId: ids[3] }));
  });
  const { Normal, Hidden } = r.ObjectMode, one = await diff(make(Normal, 5), make(Hidden, 5)), both = await diff(make(Hidden, 5), make(Hidden, 6));
  assert.deepEqual([...kinds(one), ...kinds(both)], []);
  assert.match(said(one), /Left out: 1 curve, 1 text dot\. The same in both files\. 1 object is hidden in one of the files and was compared as well\./);
  assert.match(said(both), /Left out: 1 curve, 1 hidden object, 1 text dot\. The curves differ\./);
  const linked = file((f) => {
    f.objects.add(box(0), null);
    f.objects.addInstanceObject(f.instanceDefinitions.addLinked("other.3dm", "Other", ""), shift(5));
  });
  assert.match(said(await diff(linked, linked)), /1 linked block.*linked to other files/);
});

test("a SubD is measured on its smooth surface", async () => {
  const made = r.SubD.createFromCylinder(new r.Cylinder(new r.Circle(10), 30), 8, 4, r.SubDEndCapStyle.None, r.SubDEdgeTag.Smooth, r.SubDComponentLocation.Surface);
  const { parts: [{ positions }] } = await read(file((f) => f.objects.addSubD(made)));
  for (let i = 0; i < positions.length; i += 3) assert.ok(Math.abs(Math.hypot(positions[i], positions[i + 1]) - 10) < 0.1);
});

test("old, cut off and other files", async () => {
  const whole = boxes(box(0), box(50));
  for (const version of [2, 3, 4, 5, 6, 7]) assert.equal((await read(file((f) => f.objects.add(box(0), null), version))).parts.length, 1);
  // A record of the settings that says it is longer than the file, over which openNURBS takes half a minute
  const long = whole.slice(), view = new DataView(long.buffer, long.byteOffset);
  let table = 32;
  while (view.getUint32(table, true) !== 0x10000015) table += 12 + Number(view.getBigInt64(table + 4, true));
  long[table + 23] = 0x53;
  // The class in the first object says it is longer than the object.
  const inner = whole.slice(), inside = new DataView(inner.buffer, inner.byteOffset);
  let object = 32;
  while (inside.getUint32(object, true) !== 0x10000013) object += 12 + Number(inside.getBigInt64(object + 4, true));
  object += 12;
  while (inside.getUint32(object, true) !== 0x27ffa) object++;
  inner[object + 11] = 0x55;
  const unread = { rhino: async () => ({ File3dm: { fromByteArray: () => assert.fail("openNURBS reads it") } }) };
  for (const bytes of [long, inner]) await assert.rejects(model({ name: "a.3dm", bytes }, "mm", unread), /not a Rhino file, or it is incomplete/);
  for (const bytes of [whole.slice(0, -1), whole.slice(0, whole.length / 2), new TextEncoder().encode("3dm 2 1\ncone.png")]) await assert.rejects(read(bytes), /not a Rhino file, or it is incomplete/);
  const { warning } = await read(file((f) => { f.settings.modelUnitSystem = r.UnitSystem.None; f.objects.add(box(0), null); }));
  assert.match(warning, /read in millimeters/);
});
