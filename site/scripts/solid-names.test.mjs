import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { flatten } from "../src/approx/flatten.ts";
import { compare } from "../src/formats/compare.ts";
import { nameSolids } from "../src/formats/step/solidNames.ts";
import { delta, facts, groupsFor, groupText, rowText } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

const gantry = readFileSync("../fixtures/controlled/c05_add_hole/base.step", "latin1");
const edit = (text, from, to) => {
  assert.ok(text.includes(from));
  return text.replace(from, to);
};
const [tube, screw] = ["#433", "#1607"]; // the solids of two parts
// The tube, a part of each leg, has a second body with the shape of a screw.
const two = edit(gantry, `(#11,${tube})`, `(#11,${tube},#9000)`).replace(`${screw} =`, `#9000 = MANIFOLD_SOLID_BREP('',#1608);\n${screw} =`);
const bytes = (text) => new Uint8Array(Buffer.from(text, "latin1"));
let cad;
const kernel = () => (cad ??= occt());

test("a part with several bodies has its own name, not that of the assembly", async () => {
  const file = (text) => ({ name: "a.step", bytes: bytes(text) });
  const { report, scene } = await compare(file(two), file(gantry), kernel);
  assert.deepEqual([...new Set(report.changes.filter((c) => c.category === "removed").map((c) => c.name))], ["leg_tube"]);
  // Each of the four tubes lost one body, and there are still four.
  assert.deepEqual(report.counts, { removed: 4 });
  const [group, ...others] = groupsFor(changeRows(report, scene), scene, report);
  assert.deepEqual([groupText(group, report), delta(group[0]), facts(group[0])[0].text, others], [{ name: "Leg tube", label: "4 bodies removed" }, "Body removed", "Assembly · gantry / leg_assembly", []]);
  // An assembly can have bodies of its own. The kernel puts them behind its parts.
  const whole = edit(two, "#5 = PRODUCT_DEFINITION(", `#9999 = SHAPE_DEFINITION_REPRESENTATION(#9998,#9997);
#9998 = PRODUCT_DEFINITION_SHAPE('','',#400);
#9997 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11,${tube}),#387);
#5 = PRODUCT_DEFINITION(`);
  const node = { name: "leg_assembly", meshes: [0, 1, 2, 3], children: [] };
  const count = (id) => new RegExp(`${id} = CLOSED_SHELL\\('',\\(([^)]*)\\)`).exec(gantry)[1].split(",").length;
  const faces = [count("#434"), count("#1608"), count("#545"), count("#434")], names = ["", "", "foot_pad", "SOLID"];
  const named = (text, names, faces) => {
    const meshes = names.map((name, i) => ({ name, brep_faces: Array(faces[i]).fill({ first: 0, last: 0 }) }));
    const others = ["base_plate", "leg_assembly", "leg_assembly", "leg_assembly", "leg_assembly", "linear_rail", "linear_rail", "carriage_assembly", "carriage_assembly", "m5_screw", "m5_screw", "m5_screw", "m5_screw"];
    const top = { name: "gantry", meshes: [], children: others.map((name, i) => (i === 1 ? node : { name, meshes: [], children: [] })) };
    nameSolids(bytes(text), { name: "", meshes: [], children: [top] }, meshes);
    return meshes.map((mesh) => mesh.name);
  };
  assert.deepEqual(named(whole, names, faces), ["leg_tube", "leg_tube", "foot_pad", "leg_assembly"]);
  // Where the file and the kernel do not agree, nobody knows whose body it is.
  assert.deepEqual(named(whole, names, faces.with(0, faces[0] - 1)), names);
  assert.deepEqual(named(whole, names.with(2, "foot"), faces), names.with(2, "foot"));
  assert.deepEqual(named(two, names, faces), names);
  assert.deepEqual(named(gantry, names, faces), names);
});

test("a damaged file keeps the names that the kernel gives", () => {
  const read = (text) => {
    const meshes = ["", ""].map((name) => ({ name, brep_faces: [{ first: 0, last: 0 }] }));
    nameSolids(bytes(text), { name: "", meshes: [], children: [{ name: "A", meshes: [0, 1], children: [] }] }, meshes);
    return meshes.map((mesh) => mesh.name);
  };
  const product = (more) => `#1=PRODUCT('A','A','',());#2=PRODUCT_DEFINITION_FORMATION('','',#1);#3=PRODUCT_DEFINITION('','',#2,$);${more}`;
  const body = "#4=PRODUCT_DEFINITION_SHAPE('','',#3);#5=SHAPE_DEFINITION_REPRESENTATION(#4,#6);#6=SHAPE_REPRESENTATION('',(#7));#7=MANIFOLD_SOLID_BREP('',#8);#8=CLOSED_SHELL('',(#90,#91));";
  assert.deepEqual(read(product(body)), ["A", "A"]);
  assert.deepEqual(read(product(body + "#9=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#3,#3,$);")), ["", ""]); // it is a part of itself
  assert.deepEqual(read(product(body.replace("#8=CLOSED_SHELL('',(#90,#91));", "#8=BREP_WITH_VOIDS('',#7,());"))), ["", ""]); // in a circle
  assert.deepEqual(read("#1=CLOSED_SHELL('',(" + "#22,".repeat(1e6)), ["", ""]);
});

test("a body that was split is no reshaped body", async () => {
  const box = ([from, to], n) => {
    const at = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${i & 1 ? to : from} ${i & 2 ? 5 : 0} ${i & 4 ? 5 : 0}`);
    const sides = ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 7 8 4", "1 5 7 3", "2 4 8 6"].map((f) => "f " + f.split(" ").map((i) => +i + 8 * n).join(" "));
    return ["o screw", ...at, ...sides].join("\n");
  };
  const file = (...boxes) => ({ name: "a.obj", bytes: bytes(boxes.map(box).join("\n") + "\n") });
  const counts = async (old, now) => (await compare(file(...old), file(...now), kernel)).report.counts;
  assert.deepEqual(await counts([[0, 20]], [[0, 13], [13, 20]]), { removed: 1, added: 2, quantity_changed: 1 });
  // One of two was taken out, and the other is a little shorter.
  assert.deepEqual(await counts([[0, 20], [50, 70]], [[0, 18]]), { geometry_modified: 1, removed: 1, quantity_changed: 1 });
});

test("the bodies of one part that went are one row", () => {
  // Bodies of three parts: all of the first, two of three of the second, and one of the third.
  const base = [1, 1, 2, 2, 2, 3, 3].map((partOf, i) => ({ id: String(i), name: "Part " + partOf, path: "Part " + partOf, def: "shape " + i, partOf, m: [], g: i }));
  const changes = [0, 1, 2, 3, 5].map((i) => ({ category: "removed", level: "part", name: base[i].name, occ: { base: [i], head: [] } }));
  const report = { changes, counts: { removed: 5 }, registration: null }, scene = { base, head: [], pairs: [], registration: null };
  assert.deepEqual(groupsFor(changeRows(report, scene), scene, report).map((group) => [groupText(group, report).label, group.map(delta).join(", ")]),
    [["Removed", "Body removed, Body removed"], ["2 of 3 bodies removed", "Body removed, Body removed"], ["Body removed", "Body removed"]]);
});

test("a move of one body is no move of its part, and equal parts are one row", () => {
  // Two equal parts of two bodies, and one of three. The open row says the same, but shows only one of two parts.
  const head = [1, 1, 2, 2, 3, 3, 3].map((partOf, i) => ({ id: String(i), name: partOf < 3 ? "Rail" : "Frame", path: "", def: partOf < 3 ? "rail " + (i % 2) : "frame " + i, partOf, m: [], g: i }));
  const label = (moved, by = () => 3) => {
    const changes = moved.map((i) => ({ category: "position_modified", level: "part", name: head[i].name, occ: { base: [i], head: [i] }, before: [i, 0, 0], after: [i + by(i), 0, 0], evidence: { centroid_moved_mm: by(i) } }));
    const report = { changes, counts: {}, registration: null }, scene = { base: head, head, pairs: [], registration: null };
    return groupsFor(changeRows(report, scene), scene, report).map((group) => {
      const { label } = groupText(group, report), open = rowText(group, true, report)?.label;
      return open === label ? label : label + " | " + open;
    });
  };
  assert.deepEqual(label([0]), ["Body moved 3 mm"]);
  assert.deepEqual(label([0, 1]), ["Moved 3 mm"]);
  assert.deepEqual(label([0, 1, 2, 3]), ["2 moved 3 mm | undefined"]);
  assert.deepEqual(label([0, 2]), ["2 bodies moved 3 mm | undefined"]);
  assert.deepEqual(label([4, 6]), ["2 of 3 bodies moved 3 mm"]);
  assert.deepEqual(label([4, 5, 6], (i) => (i === 5 ? 1 : 3)), ["2 of 3 bodies moved 3 mm", "Body moved 1 mm"]);
});
