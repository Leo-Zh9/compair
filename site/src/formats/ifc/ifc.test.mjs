import test from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { IfcAPI } from "web-ifc";
import { compare } from "../compare.ts";
import { model } from "../model.ts";

const reader = Object.assign(async () => assert.fail("no CAD kernel"), { ifc: async () => ({ api: new IfcAPI() }) });
const id = (n) => String(n).padStart(22, "0");

// A building with one storey and the given objects: { type, name, x, size, hole, props, body, color, id }.
function file(objects, { schema = "IFC4", at = [0, 0, 0], unit = ".MILLI.", renumber = (n) => n, newIds = false } = {}) {
  const lines = [], k = unit === "$" ? 1000 : 1;
  const add = (text) => { lines.push(text); return "#" + lines.length; };
  const real = (v) => { const s = String(v / k); return s.includes(".") ? s : s + "."; };
  const point = (...v) => add(`IFCCARTESIANPOINT((${v.map(real).join()}))`), list = (refs) => `(${refs.join()})`;
  const axes = (...v) => add(`IFCAXIS2PLACEMENT3D(${point(...v)},$,$)`), place = (on, ...v) => add(`IFCLOCALPLACEMENT(${on},${axes(...v)})`);
  const key = (n) => `'${id(newIds ? n + 5000 : n)}'`;
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${axes(0, 0, 0)},$)`);
  const units = add(`IFCUNITASSIGNMENT((${add(`IFCSIUNIT(*,.LENGTHUNIT.,${unit},.METRE.)`)},${add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")}))`);
  const project = add(`IFCPROJECT(${key(1)},$,'Test',$,$,$,$,(${context}),${units})`);
  const ground = place("$", ...at), building = add(`IFCBUILDING(${key(2)},$,'House',$,$,${ground},$,$,.ELEMENT.,$,$,$)`);
  const storey = add(`IFCBUILDINGSTOREY(${key(3)},$,'Ground floor',$,$,${place(ground, 0, 0, 0)},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES(${key(4)},$,$,$,${project},(${building}))`);
  add(`IFCRELAGGREGATES(${key(5)},$,$,$,${building},(${storey}))`);
  const shape = (body, form) => add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${context},'Body','${form}',(${body}))`)}))`);
  const block = ([x, y, z]) => add(`IFCEXTRUDEDAREASOLID(${add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${real(x)},${real(y)})`)},${axes(0, 0, 0)},${add("IFCDIRECTION((0.,0.,1.))")},${real(z)})`);
  const post = ([d, , z]) => add(`IFCEXTRUDEDAREASOLID(${add(`IFCCIRCLEPROFILEDEF(.AREA.,$,$,${real(d / 2)})`)},${axes(0, 0, 0)},${add("IFCDIRECTION((0.,0.,1.))")},${real(z)})`);
  const made = objects.map(({ type = "IFCWALL", name = "Wall", x = 0, size = [4000, 200, 3000], hole, props, round, color, body, rest }, i) => {
    const own = place(ground, x, 0, 0), solid = body?.(add) ?? (round ? post(size) : block(size)), n = 100 + 10 * (objects[i].id ?? i);
    if (color) add(`IFCSTYLEDITEM(${solid},(${add(`IFCSURFACESTYLE($,.BOTH.,(${add(`IFCSURFACESTYLERENDERING(${add(`IFCCOLOURRGB($,${color})`)},0.,$,$,$,$,$,$,.NOTDEFINED.)`)}))`)}),$)`);
    const object = add(`${type}(${key(n)},$,'${name}',$,$,${own},${shape(solid, "SweptSolid")},$${rest ?? ",$"})`);
    if (hole) {
      const opening = add(`IFCOPENINGELEMENT(${key(n + 1)},$,'Opening',$,$,${place(own, hole, 0, 1000)},${shape(block([500, 400, 1000]), "SweptSolid")},$,$)`);
      add(`IFCRELVOIDSELEMENT(${key(n + 2)},$,$,$,${object},${opening})`);
    }
    if (props) {
      const values = Object.entries(props).map(([name, value]) => add(`IFCPROPERTYSINGLEVALUE('${name}',$,${value},$)`));
      add(`IFCRELDEFINESBYPROPERTIES(${key(n + 3)},$,$,$,(${object}),${add(`IFCPROPERTYSET(${key(n + 4)},$,'Pset',$,${list(values)})`)})`);
    }
    return object;
  });
  if (made.length) add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${key(6)},$,$,$,${list(made)},${storey})`);
  const numbered = lines.map((text, i) => `#${renumber(i + 1)}=${text.replace(/#(\d+)/g, (_, n) => "#" + renumber(+n))};`);
  if (renumber(1) !== 1) numbered.reverse();
  return new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${numbered.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`);
}
const edited = (bytes, from, to) => new TextEncoder().encode(new TextDecoder().decode(bytes).replace(from, to));
const read = (bytes) => model({ name: "a.ifc", bytes }, "mm", reader);
const diff = async (a, b) => (await compare({ name: "a.ifc", bytes: a }, { name: "b.ifc", bytes: b }, reader)).report;
const kinds = ({ changes }) => changes.filter(({ category }) => category !== "quantity_changed").map(({ category, name }) => `${category} ${name}`);
const said = ({ remarks = [] }) => remarks.map(({ text }) => text).join(" ");
const range = ({ positions }, k) => positions.filter((_, i) => i % 3 === k).reduce(([low, high], v) => [Math.min(low, v), Math.max(high, v)], [Infinity, -Infinity]).map(Math.round);

const wall = { name: "North", hole: 500, props: { FireRating: "IFCLABEL('F30')", Width: "IFCLENGTHMEASURE(200.)" }, color: "1.,0.,0." };
const house = [wall, { name: "South", x: 6000, hole: 500 }, { type: "IFCCOLUMN", name: "Post", x: 12000, size: [300, 0, 3000], round: true }, { type: "IFCBEAM", name: "Beam", x: 20000 }];
const but = (i, change) => house.map((object, k) => (k === i ? { ...object, ...change } : { id: k, ...object })).map((object, k) => ({ id: k, ...object }));

test("objects are read with their place, size, path, opening and color", async () => {
  for (const schema of ["IFC2X3", "IFC4", "IFC4X1", "IFC4X3_RC2", "IFC4X3_ADD2"]) {
    const { parts } = await read(file(house, { schema, unit: "$" }));
    const [north, , post] = house.map(({ name }) => parts.find((p) => p.name === name));
    assert.deepEqual(parts.map(({ name, kind }) => `${kind} ${name}`).sort(), ["IfcBeam Beam", "IfcColumn Post", "IfcWall North", "IfcWall South"]);
    assert.deepEqual(north.path, ["House", "Ground floor", "North"]);
    assert.deepEqual([0, 1, 2].map((k) => range(north, k)), [[-2000, 2000], [-100, 100], [0, 3000]]);
    assert.ok(north.index.length / 3 > 12, "the opening is cut out");
    assert.equal(north.painted[0].color, "#ff0000");
    assert.equal(post.index.length / 3, 4 * 31 - 4);
  }
});

test("a terrain is drawn, also as a draft of IFC4.3 writes it, and what only a draft has is left out with a word", async () => {
  const ground = (type, height, schema, rest, flags = "0,0") => file([{ type, name: "Ground", rest, body: (add) =>
    add(`IFCTRIANGULATEDIRREGULARNETWORK(${add(`IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(9000.,0.,0.),(9000.,9000.,${height}.),(0.,9000.,0.)))`)},$,.F.,((1,2,3),(1,3,4)),$,(${flags}))`) }], { schema });
  const draft = ground("IFCSOLIDSTRATUM", 0, "IFC4X3_RC1", ""), now = ground("IFCGEOTECHNICALSTRATUM", 0, "IFC4X3_ADD2", ",.SOLID.");
  assert.equal((await read(draft)).parts[0].index.length, 6);
  assert.ok(kinds(await diff(draft, ground("IFCSOLIDSTRATUM", 500, "IFC4X3_RC1", ""))).includes("geometry_modified Ground"));
  assert.deepEqual(kinds(await diff(draft, now)), []);
  assert.deepEqual(kinds(await diff(draft, ground("IFCVOIDSTRATUM", 0, "IFC4X3_RC1", ""))), ["property_changed Ground"]);
  // One of the triangles becomes a hole.
  assert.ok(kinds(await diff(now, ground("IFCGEOTECHNICALSTRATUM", 0, "IFC4X3_ADD2", ",.SOLID.", "0,-1"))).includes("geometry_modified Ground"));
  const line = (length) => edited(draft, "ENDSEC;\nEND", `#9001=IFCLINESEGMENT2D(#1,0.,${length}.);\nENDSEC;\nEND`);
  assert.match(said(await diff(line(10), line(20))), /1 unreadable piece\. .*differ/);
});

test("an object that a draft places along a line, and that is moved there, is left out with a word", async () => {
  const along = (distance) => edited(edited(file(house, { schema: "IFC4X3_RC2" }), /IFCLOCALPLACEMENT\(\$,/, "IFCLINEARPLACEMENT($,$,$,#9001,"),
    "ENDSEC;\nEND", `#9001=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(${distance}.),$,$,$,$);\nENDSEC;\nEND`);
  assert.match(said(await diff(along(5), along(55))), /unreadable piece.*differ/);
});

test("another export of the same building is no change", async () => {
  const old = file(house);
  for (const now of [old, file(house, { renumber: (n) => 9000 - n }), file(house, { newIds: true }), file(house, { unit: "$" })])
    assert.deepEqual(kinds(await diff(old, now)), []);
  // Nor is it for a model in national coordinates.
  const far = [512345678.125, 5412345678.375, 412500];
  assert.deepEqual(kinds(await diff(file(house, { at: far }), file(house, { at: far, renumber: (n) => 9000 - n }))), []);
});

test("one edit is one change of that object", async () => {
  for (const at of [[0, 0, 0], [512345678.125, 5412345678.375, 412500]]) {
    const old = file(house, { at }), against = async (objects) => diff(old, file(objects, { at }));
    assert.deepEqual(kinds(await against(but(1, { x: 6001 }))), ["position_modified South"]);
    assert.deepEqual(kinds(await against(but(1, { size: [4000, 201, 3000] }))), ["geometry_modified South"]);
    assert.deepEqual(kinds(await against(but(1, { hole: 501 }))), ["geometry_modified South"]);
    assert.deepEqual(kinds(await against(but(2, { size: [302, 0, 3000] }))), ["geometry_modified Post"]);
  }
  const old = file(house);
  assert.deepEqual(kinds(await diff(old, file(but(1, {}).filter((_, i) => i !== 1)))), ["removed South"]);
  assert.deepEqual(kinds(await diff(file(but(1, {}).filter((_, i) => i !== 1)), old)), ["added South"]);
  const { changes } = await diff(old, file(but(1, { type: "IFCSLAB", name: "Plate" })));
  assert.deepEqual(changes.map(({ field, before, after }) => [field, before, after]), [["name", "South", "Plate"], ["IFC type", "IfcWall", "IfcSlab"]]);
});

test("property values are listed, or counted when they are many", async () => {
  const props = (rating, width) => ({ props: { FireRating: `IFCLABEL('${rating}')`, Width: `IFCLENGTHMEASURE(${width})` } });
  const old = file(house);
  const { changes, counts } = await diff(old, file(but(0, props("F90", "200.0000001"))));
  assert.deepEqual(changes.map(({ name, field, before, after }) => [name, field, before, after]), [["North", "Pset: FireRating", "F30", "F90"]]);
  assert.deepEqual(counts, { property_changed: 1 });
  const many = (v) => file([{ props: Object.fromEntries(Array.from({ length: 101 }, (_, i) => ["P" + i, `IFCINTEGER(${v})`])) }]);
  const report = await diff(many(1), many(2));
  assert.deepEqual(report.changes, []);
  assert.match(said(report), /101 property values of 1 object differ\. More than 100 are not listed\./);
});

test("what is not drawn is counted", async () => {
  const space = (size) => file([...house, { type: "IFCSPACE", name: "Room", size, rest: ",$,$,$" }], { schema: "IFC4" });
  const report = await diff(space([1000, 1000, 1000]), space([1000, 1000, 2000]));
  assert.deepEqual(kinds(report), []);
  assert.match(said(report), /1 space\b.*differ/);
  // A tube along a curve that the library does not know.
  const bad = { type: "IFCPIPESEGMENT", name: "Pipe", body: (add) => add(`IFCSWEPTDISKSOLID(${add(`IFCOFFSETCURVE3D(${add(`IFCPOLYLINE((${add("IFCCARTESIANPOINT((0.,0.,0.))")},${add("IFCCARTESIANPOINT((0.,0.,9.))")}))`)},1.,.F.,${add("IFCDIRECTION((1.,0.,0.))")})`)},5.,$,$,$)`) };
  const { parts, warning, unmeasured } = await read(file([...house, bad]));
  assert.equal(parts.length, 4);
  assert.match(warning, /could not be read in full/);
  assert.ok([...unmeasured.keys()].includes("undrawn object"));
});

test("an IFC file in a zip is unpacked", async () => {
  const good = file(house), packed = zipSync({ "house.ifc": good, "about.txt": good });
  assert.deepEqual((await diff(packed, good)).changes, []);
  assert.deepEqual((await diff(zipSync({ "a/house.IFC": good, "__MACOSX/a/._house.IFC": file([]) }), good)).changes, []);
});

test("files that cannot be compared are refused", async () => {
  const good = file(house), text = new TextDecoder().decode(good);
  await assert.rejects(diff(edited(good, "ISO-10303-21;", "PK\x03\x04"), good), /damaged/);
  await assert.rejects(diff(zipSync({ "a.ifc": good, "b.ifc": good }), good), /zip with 2 IFC files in it/);
  await assert.rejects(diff(zipSync({ "a.txt": good }), good), /zip with no IFC files in it/);
  await assert.rejects(read(new TextEncoder().encode('<?xml version="1.0"?><ifcXML/>')), /XML form cannot be read/);
  await assert.rejects(read(file(house, { schema: "IFC2X2_FINAL" })), /Export the IFC file as IFC2x3, IFC4 or IFC4\.3/);
  await assert.rejects(read(edited(good, "'IFC4'", "'AP214'")), /not an IFC file/);
  await assert.rejects(read(new TextEncoder().encode(text.slice(0, text.length * 0.7))), /damaged|cut off|incomplete/i);
  await assert.rejects(read(edited(good, /#\d+=IFCEXTRUDEDAREASOLID.*\n/, "")), /damaged/);
  await assert.rejects(read(file([])), /no object with a surface/);
});
