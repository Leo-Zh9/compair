import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { strToU8, zipSync } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";

const reader = createRequire(import.meta.url)("occt-import-js");
const fixture = (name) => new Uint8Array(readFileSync(new URL(`../../fixtures/accuracy/${name}.brep`, import.meta.url)));
const at = (x = 0) => `<Property name="Placement"><PropertyPlacement Px="${x}" Py="0" Pz="0" Q0="0" Q1="0" Q2="0" Q3="1"/></Property>`;
const links = (name, all) => `<Property name="${name}"><LinkList count="${all.length}">${all.map((value) => `<Link value="${value}"/>`).join("")}</LinkList></Property>`;
const shape = (file) => `<Property name="Shape"><Part file="${file}"/></Property>`;

// Objects are [name, type, properties, visible]. Without any `visible` the file has no view, as when a script saved it.
function file(objects, files = {}) {
  const document = `<Document><Objects>${objects.map(([name, type]) => `<Object type="${type}" name="${name}"/>`).join("")}</Objects><ObjectData>${objects
    .map(([name, , properties = ""]) => `<Object name="${name}"><Properties><Property name="Label"><String value="${name}"/></Property>${properties}</Properties></Object>`).join("")}</ObjectData></Document>`;
  const view = `<Document><ViewProviderData>${objects.map(([name, , , visible]) => `<ViewProvider name="${name}"><Property name="Visibility"><Bool value="${!!visible}"/></Property></ViewProvider>`).join("")}</ViewProviderData></Document>`;
  return zipSync({ "Document.xml": strToU8(document), ...(objects.some((o) => o.length > 3) && { "GuiDocument.xml": strToU8(view) }), "box.brp": fixture("box"), "grown.brp": fixture("box-grown"), ...files });
}
const read = async (bytes) => model({ name: "a.FCStd", bytes }, "mm", reader);
const names = ({ parts }) => parts.map(({ path }) => path.join("/"));
const left = ({ positions }) => Math.min(...positions.filter((_, i) => i % 3 === 0));

test("a FreeCAD file is read as FreeCAD shows it", async () => {
  const parsed = await read(file([
    ["Base", "Part::Box", shape("box.brp"), false],
    ["Cut", "Part::Cut", shape("box.brp") + links("Base", ["Base"]), true],
    ["Pad", "PartDesign::Pad", shape("box.brp"), true],
    ["Body", "PartDesign::Body", shape("box.brp") + links("Group", ["Pad"]), true],
    ["Sketch", "Sketcher::SketchObject", shape("box.brp"), true],
  ]));
  assert.deepEqual(names(parsed), ["Cut", "Body"]);
});

test("containers and links put a part in its place, and a hidden folder hides nothing", async () => {
  const link = (more) => at(70) + `<Property name="LinkedObject"><XLink file="" name="Box"/></Property>${more}`;
  const { parts } = await read(file([
    ["Box", "Part::Box", shape("box.brp") + at(5), true],
    ["Frame", "App::Part", at(100) + links("Group", ["Box"]), true],
    ["Folder", "App::DocumentObjectGroup", links("Group", ["Frame"]), false],
    ["Copy", "App::Link", link(""), true],
    ["Added", "App::Link", link(`<Property name="LinkTransform"><Bool value="true"/></Property>`), true],
  ]));
  assert.deepEqual(parts.map(({ path }) => path.join("/")), ["Folder/Frame/Box", "Copy", "Added"]);
  const own = left((await read(file([["Box", "Part::Box", shape("box.brp"), true]]))).parts[0]);
  assert.deepEqual(parts.map((p) => Math.round(left(p) - own)), [100, 65, 70]);
  assert.equal(new Set(parts.map((p) => p.shape)).size, 1);
});

test("a FreeCAD file without a view shows its finished objects", async () => {
  const parsed = await read(file([["Base", "Part::Box", shape("box.brp")], ["Cut", "Part::Cut", shape("box.brp") + links("Base", ["Base"])], ["Lid", "Part::Feature", shape("box.brp")]]));
  assert.deepEqual(names(parsed), ["Cut", "Lid"]);
});

test("a part that one version only hides is compared, and not called removed", async () => {
  const save = (name, visible) => file([["Lid", "Part::Feature", shape("box.brp"), true], ["Board", "App::Part", links("Group", ["Chip"]), visible], ["Chip", "Part::Feature", shape(name), visible]]);
  const run = async (a, b) => (await compare({ name: "a.fcstd", bytes: a }, { name: "b.fcstd", bytes: b }, reader)).report.changes.map((c) => c.name + " " + c.category);
  assert.deepEqual(await run(save("box.brp", true), save("box.brp", false)), []);
  assert.deepEqual(await run(save("box.brp", false), save("grown.brp", true)), ["Chip geometry_modified"]);
});

test("a changed FreeCAD part is reshaped, and what is not read is said", async () => {
  const one = (name) => file([["Box", "Part::Box", shape(name), true]]), run = async (a, b) => (await compare({ name: "a.fcstd", bytes: a }, { name: "b.fcstd", bytes: b }, reader)).report;
  assert.deepEqual((await run(one("box.brp"), one("grown.brp"))).changes.map((c) => c.category), ["geometry_modified"]);
  const same = await run(one("box.brp"), one("box.brp"));
  assert.deepEqual([same.changes, same.remarks ?? []], [[], []]);
  const elsewhere = `<Property name="LinkedObject"><XLink file="other.FCStd" name="Box"/></Property>`;
  assert.match((await read(file([["Box", "Part::Box", shape("box.brp"), true], ["Far", "App::Link", elsewhere, true], ["Net", "Mesh::Feature", "", true]]))).warning, /other FreeCAD files.*Meshes/);
});

test("a FreeCAD file that cannot be read in full is refused", async () => {
  const whole = file([["Box", "Part::Box", shape("box.brp"), true]]);
  for (const [bytes, why] of [
    [whole.slice(0, -40), /damaged/],
    [strToU8("<html>"), /damaged/],
    [file([["Box", "Part::Box", shape("lost.brp"), true]]), /damaged/],
    [file([["Box", "Part::Box", shape("cut.brp"), true]], { "cut.brp": fixture("box").slice(0, 2000) }), /damaged/],
    [file([["Box", "Part::Box", shape("box.bin"), true]]), /as STEP/],
    [file([["Folder", "App::DocumentObjectGroup", links("Group", ["Folder"]), true], ["Loop", "App::Part", links("Group", ["Loop"]), true], ["Top", "App::Link", `<Property name="LinkedObject"><XLink file="" name="Loop"/></Property>`, true]]), /damaged/],
    [file([["Sketch", "Sketcher::SketchObject", shape("box.brp"), true]]), /No part is shown/],
  ]) await assert.rejects(read(bytes), why);
});
