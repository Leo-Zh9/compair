import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { browserLimits } from "../src/lib/browserLimits.ts";
import { known } from "./known-types.mjs";
import { extensions } from "../src/formats/settings.ts";
import { code, markdown } from "../src/lib/markdown.ts";
import { withoutChanges } from "../src/lib/remarks.ts";
import { delta, facts, modelShift } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

const occ = { base: [0], head: [0] };
const review = (changes, { title = "a.step → b.step", notes = [], decisions = {}, scene = { base: [], head: [] } } = {}) => {
  const counts = {};
  for (const c of changes) counts[c.category] = (counts[c.category] ?? 0) + 1;
  const report = { mode: "approximate", counts, changes };
  return markdown({ report, scene, title, notes }, changeRows(report, scene), decisions, "", "2026-01-02 03:04");
};
const lines = (text) => text.split("## Changes\n")[1].split("\n\n")[0].split("\n");

test("the Markdown export gives distances, angles, counts and values", () => {
  const text = review([
    { category: "position_modified", name: "Bracket", occ, evidence: { world_translation_mm: 12.5, world_rotation_deg: 90 } },
    { category: "position_modified", name: "Arm", occ, evidence: { centroid_moved_mm: 3, turned: true } },
    { category: "geometry_modified", name: "Plate", occ, evidence: { max_sample_mm: 2 },
      before: { volume_mm3: 1000, area_mm2: 500 }, after: { volume_mm3: 900, area_mm2: 510 } },
    { category: "quantity_changed", name: "Bolt", occ: { base: [], head: [] }, before: 4, after: 6 },
    { category: "metadata_changed", name: "Cover", occ, field: "name", before: "Lid", after: "Cover" },
    { category: "metadata_changed", name: "Cover", occ, field: "color", before: null, after: [1, 0, 0] },
    { category: "hierarchy_changed", name: "Pin", occ, before: "gantry", after: "" },
    { category: "geometry_modified", name: "Bracket", occ, evidence: { mirrored: true } },
    { category: "property_changed", name: "forearm", occ, field: "mass (kg)", before: "0.6", after: "0.82" },
  ], { decisions: { 1: "accepted" } });
  assert.deepEqual(lines(text), [
    "- **Moved 12.5 mm · 90°** · `Bracket`",
    "- **Moved 3 mm · turned** · `Arm` · accepted",
    "- **Reshaped · up to 2 mm** · `Plate` · 1,000.0 → 900.0 mm³; area 500.0 → 510.0 mm²",
    "- **Quantity 4 → 6** · `Bolt`",
    "- **Renamed** · `Cover` · name: Lid → Cover",
    "- **Recolored** · `Cover` · `color none → #ff0000`",
    "- **In another assembly** · `Pin` · assembly gantry → top level",
    "- **Mirrored** · `Bracket` · mirror image of the old shape, or a feature moved to the mirrored place",
    "- **Property changed** · `forearm · mass (kg)` · 0.60 → 0.82",
  ]);
  assert.match(text, /## Counts\n- 2 reshaped\n- 2 moved\n- 1 in another assembly\n- 1 quantity changed\n- 1 property changed\n- 2 renamed, renumbered or recolored\n/);
  // What a sampled distance can miss is said once, and only when there is one.
  const sampled = "Sampled, so the true distance can be larger.";
  assert.equal(text.split(sampled).length, 2);
  assert.ok(!review([{ category: "added", name: "Pin", occ }]).includes(sampled));
});

test("a reshaped part says how far in digits that sampling supports", () => {
  const said = (max_sample_mm) => delta(changeRows(
    { changes: [{ category: "geometry_modified", name: "Plate", occ, evidence: { max_sample_mm } }] }, { base: [], head: [] })[0]);
  assert.deepEqual([0.0123, 0.1567, 2.667, 8, 123.45].map(said),
    ["0.012", "0.16", "2.7", "8", "123.5"].map((n) => `Reshaped · up to ${n} mm`));
});

test("an undecided change says what is open and asks for a check", () => {
  const text = review([
    { category: "geometry_inconclusive", name: "Screw", occ },
    { category: "unresolved_identity", name: "Pin", occ },
  ]);
  assert.deepEqual(lines(text), [
    "- **Shape inconclusive** · `Screw` · The shape may be the same or changed. The exact check could not decide. Check this part yourself.",
    "- **Match inconclusive** · `Pin` · This may be the same part or another one. Several parts fit. Check which part it is.",
  ]);
});

test("the Markdown export names a shift of the whole model", () => {
  const registration = { translation_mm: [100, 50, 0], rotation_deg: 0, agreeing_occurrences: 8, of_occurrences: 8 };
  const text = markdown({ scene: { base: [], head: [] }, report: { mode: "approximate", registration, counts: {}, changes: [] }, title: "", notes: [] }, [], {}, "", "");
  assert.match(text, /## Changes\nWhole model moved 111\.803 mm\. No other changes found\.\n/);
  // What only the threshold hides stands in place of "no other changes". The list shows it after the shift.
  const said = (differs) => modelShift({ registration, changes: [], remarks: [{ kind: "below_threshold", text: "The surfaces differ.", differs }] });
  assert.equal(said(true), "Whole model moved 111.803 mm.");
  assert.equal(said(false), "Whole model moved 111.803 mm. No other changes found.");
});

test("every line of the export says what the list says", () => {
  for (const name of ["voron-tap-r6-r8", "jubilee-groovemount"]) {
    const read = (file) => JSON.parse(readFileSync(new URL(`../public/samples/${name}/${file}.json`, import.meta.url)));
    const report = read("report"), scene = read("scene");
    const rows = changeRows(report, scene);
    const out = lines(review(report.changes, { scene }));
    assert.equal(out.length, rows.length);
    rows.forEach((r, i) => {
      for (const said of [delta(r), r.name, ...facts(r).map((f) => f.text)]) assert.ok(out[i].includes(said.trim()), said);
    });
  }
});

test("text from a file cannot break the Markdown", () => {
  assert.equal(code("a\n# b\u2028\u202ec"), "`a # b c`");
  assert.equal(code("a`b``c"), "``` a`b``c ```");
  assert.equal(code("می\u200cخواهم 👩\u200d🔧"), "`می\u200cخواهم 👩\u200d🔧`");
  for (const blank of ["", " \n", "\u200b", "\u200d"]) assert.equal(code(blank), "`Unnamed part`");
  const bad = "x\n\n# y <img src=z> @team [a](b) **c**";
  const flat = "`x # y <img src=z> @team [a](b) **c**`";
  const text = review(
    [
      { category: "position_modified", name: bad, occ, evidence: { centroid_moved_mm: 1 } },
      { category: "metadata_changed", name: "", occ, field: "name", before: "A", after: bad },
    ],
    { title: bad, notes: [bad, "Units for unitless geometry · old mm · new mm."] },
  );
  assert.deepEqual(lines(text), [
    "- **Moved 1 mm** · " + flat,
    "- **Renamed** · `Unnamed part` · `name: A → " + flat.slice(1),
  ]);
  assert.ok(text.startsWith(`# ${flat}\n\n> ${flat}\n> Units for unitless geometry · old mm · new mm.\n`));
});

test("the export does not say that nothing changed when the threshold hides a difference", async () => {
  const text = (report) => markdown({ scene: { base: [], head: [] }, report: { mode: "approximate", counts: {}, changes: [], ...report }, title: "a", notes: [] }, [], {}, "", "");
  assert.match(text({}), /\n_No changes found_\n/);
  assert.match(text({ threshold_mm: 0.15 }), /\n_No changes found above 0\.15 mm_\n/);
  const remark = (kind, differs) => ({ kind, text: "The surfaces differ.", differs });
  assert.match(text({ remarks: [remark("below_threshold", true)] }), /\n_Only differences below the threshold_\n/);
  assert.match(text({ remarks: [remark("left_out", true), remark("below_threshold", true)] }),
    /\n_Only differences in what was left out and differences below the threshold_\n/);
  assert.match(text({ remarks: [remark("large_surface", true)] }), /\n_Only surfaces that could not be checked closely_\n/);
  const cad = await occt();
  const fixture = (name) => ({ name: `${name}.step`, bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/cad-threshold-uncertainty/${name}.step`, import.meta.url))) });
  const real = await compare(fixture("base"), fixture("head"), async () => cad, { base: "mm", head: "mm", tolerance: 0.15 });
  const uncertain = markdown({ scene: real.scene, report: real.report, title: "base.step → head.step", notes: real.report.notes ?? [] }, changeRows(real.report, real.scene), {}, "", "");
  assert.match(uncertain, /_Reported: CAD differences with unverified threshold_/);
  assert.match(uncertain, /Largest measured mesh gap is 0\.13 mm\./);
  assert.match(uncertain, /Some results are inconclusive/);
  assert.doesNotMatch(uncertain, /Only differences below the threshold/);
  assert.match(text({ remarks: [remark("left_out", false)] }), /_No changes found_/);
  // The list on the site shows the sentence itself.
  const [same, differs] = [{ kind: "left_out", text: "Left out: 1 text.", differs: false }, remark("below_threshold", true)];
  assert.equal(withoutChanges({ threshold_mm: 0.15 }), "No changes found above 0.15 mm.");
  assert.equal(withoutChanges({ remarks: [same] }), "No changes found. Left out: 1 text.");
  assert.equal(withoutChanges({ remarks: [same, differs] }), "The surfaces differ.");
});

test("the limits are those of the open formats", () => {
  const firstWords = (...formats) => browserLimits(...formats).map((text) => text.split(/[ ,]/)[0]);
  const all = ["Beta", "STEP", "FreeCAD", "STL", "Check", "Use", "Rhino", "IFC", "Surface", "URDF", "SDF", "MuJoCo", "ASCII", "SVG", "LightBurn", "KiCad", "DWG", "KiCad", "Eagle", "GDSII", "Gerber"];
  assert.deepEqual(firstWords(known), all);
  assert.deepEqual(browserLimits(), browserLimits(extensions));
  assert.deepEqual(firstWords(["stl", "stl"]), ["STL", "Surface"]);
  assert.deepEqual(firstWords(["step", "stl"]), ["STEP", "STL", "Check", "Surface"]);
  assert.deepEqual(firstWords(["brep", "igs"]), ["STEP", "STL", "Check", "Surface"]);
  assert.deepEqual(firstWords(["3mf", "glb"]), ["Check", "Use", "Surface"]);
  // Two formats can differ in unit and frame, two spellings of one format cannot.
  for (const pair of [["step", "glb"], ["step", "3mf"], ["step", "iges"], ["stl", "obj"]]) assert.ok(firstWords(pair).includes("Check"), pair.join());
  for (const pair of [["stp", "step"], ["igs", "iges"], ["glb", "gltf"], ["3mf", "3mf"], ["step"]]) assert.ok(!firstWords(pair).includes("Check"), pair.join());
  assert.deepEqual(firstWords(["urdf", "xacro"]), ["URDF"]);
  assert.deepEqual(firstWords(["dxf", "dxf"]), ["ASCII"]);
  assert.deepEqual(firstWords(["lbrn", "lbrn2"]), ["Beta", "LightBurn"]);
  assert.deepEqual(firstWords(["dwg", "dwg"]), ["Beta", "DWG"]);
  assert.deepEqual(firstWords(["gbr", "gtl"]), ["Gerber"]);
  for (const format of extensions) assert.ok(browserLimits([format]).length, format);
  assert.deepEqual(firstWords(["txt", "stl"]), ["STL", "Check", "Surface"]); // an unsupported file is refused elsewhere
});

test("the export names the parts behind a count, whatever they are called", () => {
  const remarks = [{ kind: "below_threshold", text: "Small.", differs: true, parts: [{ name: "a`<b>@me", count: 2, mm: 0.1234 }, { name: "", count: 1, mm: 0 }] }];
  const text = markdown({ scene: { base: [], head: [] }, report: { mode: "approximate", counts: {}, changes: [], remarks }, title: "a", notes: ["Small.", "Other."] }, [], {}, "", "now");
  assert.match(text, /\n> Small\. Parts: 2 × `` a`<b>@me `` up to 0\.12 mm, `Unnamed part`\.\n> Other\.\n/);
});

test("the list leaves out what says nothing to a reader", () => {
  const said = (before, after, path) => facts(changeRows(
    { changes: [{ category: "geometry_modified", level: "definition", name: "plate", occ, before, after }] },
    { base: [{ path }], head: [{ path }] })[0]).map(({ text }) => text);
  const plate = { volume_mm3: 30663.819055, faces: 163 };
  assert.deepEqual(said(plate, { ...plate, volume_mm3: 30663.82 }, "NAUO1 / NAUO36 / plate"), []);
  assert.deepEqual(said(plate, { volume_mm3: 30600, faces: 160 }, "NAUO1 / carriage / plate"),
    ["30,663.8 → 30,600.0 mm³", "Assembly · carriage", "Faces · 163 → 160"]);
  assert.deepEqual(said({ volume_mm3: 30663.8 }, plate, "plate"), []); // one report counts no faces
  // The areas still tell, where the volumes read the same.
  const [area] = facts(changeRows({ changes: [{ category: "geometry_modified", level: "part", name: "plate", occ,
    before: { volume_mm3: 100, area_mm2: 50 }, after: { volume_mm3: 100.01, area_mm2: 60 } }] }, { base: [{ path: "plate" }], head: [{ path: "plate" }] })[0]);
  assert.deepEqual(area, { text: "area 50.0 → 60.0 mm²", folded: false, caveat: false });
});

test("the export has one line for the bodies that are one row in the list", () => {
  const side = [0, 1, 2].map((i) => ({ name: "Frame", path: "Frame", def: "body " + i, partOf: 1 }));
  const body = (category, i, more) => ({ category, level: "part", name: "Frame", occ: { base: [i], head: [i] }, ...more });
  const said = (...changes) => lines(review(changes, { scene: { base: side, head: side, pairs: [], registration: null } }));
  const moved = (i, after) => body("position_modified", i, { before: [0, 0, 0], after, evidence: { centroid_moved_mm: 3 } });
  assert.deepEqual(said(moved(0, [3, 0, 0]), moved(1, [3, 0, 0])), ["- **2 of 3 bodies moved 3 mm** · `Frame`"]);
  assert.deepEqual(said(moved(0, [3, 0, 0]), moved(1, [0, 3, 0])), ["- **Body moved 3 mm** · `Frame`", "- **Body moved 3 mm** · `Frame`"]);
  const reshaped = (i, volume_mm3) => body("geometry_modified", i, { before: { volume_mm3 }, after: { volume_mm3: volume_mm3 + 1 }, evidence: { max_sample_mm: 1 } });
  assert.deepEqual(said(reshaped(0, 10), reshaped(1, 20)), ["- **2 of 3 bodies reshaped · up to 1 mm** · `Frame` · 10.0 → 11.0 mm³; 20.0 → 21.0 mm³"]);
});
