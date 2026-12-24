import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { besideRows, partsOf, withoutChanges } from "../src/lib/remarks.ts";

// A slicer can switch a part off. It stays in the project, but the printer does not make it.
const noCad = () => assert.fail("asked for the CAD kernel");
const faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
const corners = (w) => [[0, 0, 0], [w, 0, 0], [0, 2 * w, 0], [0, 0, 3 * w]];
const mesh = (w) => `<mesh><vertices>${corners(w).map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices>
  <triangles>${faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh>`;
// Every item is an object, where it stands, and what else is written on it.
const sizes = { 1: 10, 2: 20, 3: 30 };
function project(items, { edit = {}, more = "", files = {} } = {}) {
  const objects = Object.entries({ ...sizes, ...edit }).map(([id, w]) => `<object id="${id}" name="part ${id}">${mesh(w)}</object>`);
  const build = items.map(([id, x, set = ""]) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${x} 0 0" ${set}/>`);
  const model = `<model unit="millimeter"><resources>${objects.join("")}${more}</resources><build>${build.join("")}</build></model>`;
  return { name: "plate.3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8(model), ...files }) };
}
const off = 'printable="0"', on = 'printable="1"';
const three = (...set) => project([[1, 0, set[0]], [2, 100, set[1]], [3, 200, set[2]]]);
const last = " Such parts are still compared, shown and counted like the others.";
async function says(old, next) {
  const { report } = await compare(old, next, noCad);
  const found = (report.remarks ?? []).filter((r) => r.kind === "not_printed");
  return { report, changes: report.changes.map((c) => `${c.category} ${c.name}`), found: found.map((r) => [r.text, r.differs]) };
}

test("a part that was switched off or on is said", async () => {
  const gone = await says(three(), three("", off));
  assert.deepEqual([gone.changes, gone.found], [[], [["1 part is no longer printed.", true], ["Set to not print: 1 of 3 parts in the new file, none in the old file." + last, true]]]);
  assert.equal(withoutChanges(gone.report), gone.found.map(([text]) => text).join(" "));
  assert.equal(besideRows(gone.report).heading, "Only differences in which parts are printed");
  assert.deepEqual(partsOf(gone.report, "1 part is no longer printed."), { listed: [{ name: "part 2", count: "", size: "" }], more: 0 });

  const back = await says(three("", off), three());
  assert.deepEqual([back.changes, back.found], [[], [["1 part is now printed.", true], ["Set to not print: 1 of 3 parts in the old file, none in the new file." + last, true]]]);
  const both = await says(three(off, off, on), three(on, on, off));
  assert.deepEqual(both.found.map(([text]) => text.replace(last, "")), ["1 part is no longer printed.", "2 parts are now printed.", "Set to not print: 2 of 3 parts in the old file, 1 of 3 parts in the new file."]);
  const all = await says(three(), three(off, off, off));
  assert.deepEqual(all.found[0], ["3 parts are no longer printed.", true]);
});

test("a part that is off in both files is counted apart, and its changes are listed", async () => {
  const same = [["Set to not print in both files: 1 of 3 parts." + last, false]];
  const rest = await says(three("", off), three("", off));
  assert.deepEqual([rest.changes, rest.found], [[], same]);
  assert.match(withoutChanges(rest.report), /^No changes found above 0\.15 mm\. Set to not print in both files/);
  const shaped = await says(three("", off), project([[1, 0], [2, 100, off], [3, 200]], { edit: { 2: 22 } }));
  assert.deepEqual([shaped.changes, shaped.found], [["geometry_modified part 2"], same]);
  // Switched off and moved at once.
  const moved = await says(three(), project([[1, 0], [2, 140, off], [3, 200]]));
  assert.deepEqual([moved.changes, moved.found[0]], [["position_modified part 2"], ["1 part is no longer printed.", true]]);
  // An added part that is off was never printed, so nothing stopped.
  const added = await says(project([[1, 0], [2, 100]]), three("", "", off));
  assert.deepEqual([added.changes.filter((c) => c.startsWith("added")), added.found], [["added part 3"], [["Set to not print: 1 of 3 parts in the new file, none in the old file." + last, true]]]);
});

test("projects without the setting read as before", async () => {
  for (const [a, b] of [[three(), three()], [three(), three(on, on, on)], [three(on), three('printable="true"')], [three(), three('printable=""')]])
    assert.deepEqual((await says(a, b)).found, []);
  for (const set of ['printable="false"', 'printable=" 0 "']) assert.deepEqual((await says(three(), three(set))).found[0], ["1 part is no longer printed.", true], set);
});

test("copies of one object are switched one by one", async () => {
  const copies = (...items) => project(items.map(([x, set]) => [1, x, set]));
  const texts = async (a, b) => (await says(a, b)).found.map(([text]) => text.replace(last, ""));
  assert.equal((await texts(copies([0], [50], [100]), copies([0], [50, off], [100])))[0], "1 part is no longer printed.");
  // The order in the file says nothing.
  assert.deepEqual(await texts(copies([0], [50, off]), copies([50, off], [0])), ["Set to not print in both files: 1 of 2 parts."]);
  // The other one of two is off now, which prints on another place.
  assert.deepEqual((await texts(copies([0], [50, off]), copies([0, off], [50]))).slice(0, 2), ["1 part is no longer printed.", "1 part is now printed."]);
  // When both went elsewhere nobody can tell which copy is which.
  for (const [x, y] of [[300, 900], [900, 300], [25, -70], [-70, 25]])
    assert.deepEqual(await texts(copies([0], [50, off]), copies([x], [y, off])), [unclear(1, 2)], `${x} ${y}`);
});

test("everything in an item goes with it", async () => {
  const more = '<object id="9" name="pair"><components><component objectid="1"/><component objectid="2" transform="1 0 0 0 1 0 0 0 1 50 0 0"/></components></object>';
  const pair = (set) => project([[9, 0, set], [3, 200]], { more });
  assert.deepEqual((await says(pair(), pair(off))).found[0], ["2 parts are no longer printed.", true]);
  const deep = '<object id="8" name="outer"><components><component objectid="9"/></components></object>';
  const outer = (set) => project([[8, 0, set], [3, 200]], { more: more + deep });
  assert.deepEqual((await says(outer(), outer(off))).found[0], ["2 parts are no longer printed.", true]);
  // What is cut away is no part, also in an item that is off.
  const files = { "Metadata/model_settings.config": strToU8('<config><object id="9"><part id="2" subtype="negative_part"/></object></config>') };
  const cut = (set) => project([[9, 0, set], [3, 200]], { more, files });
  const { report, found } = await says(cut(), cut(off));
  assert.deepEqual(found.map(([text]) => text.replace(last, "")), ["1 part is no longer printed.", "Set to not print: 1 of 2 parts in the new file, none in the old file."]);
  assert.ok(report.remarks.some((r) => r.text === "Left out: 1 negative part. The same in both files."));
});

test("the second copy of an object in PrusaSlicer, and a model in a file of its own", async () => {
  const more = '<object id="8"><components><component objectid="1"/></components></object>';
  const files = { "Metadata/Slic3r_PE_model.config": strToU8('<config><object id="1"><metadata type="object" key="name" value="leg"/><volume firstid="0" lastid="3"><metadata type="volume" key="name" value="shin"/></volume></object></config>') };
  const prusa = (set) => project([[1, 0], [8, 100, set]], { more, files });
  const { report, found } = await says(prusa(), prusa(off));
  assert.deepEqual([found[0], partsOf(report, found[0][0]).listed[0].name], [["1 part is no longer printed.", true], "shin"]);

  const space = 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';
  const bambu = (set) => ({ name: "plate.3mf", bytes: zipSync({
    "_rels/.rels": strToU8('<Relationships><Relationship Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    "3D/Objects/a.model": strToU8(`<model unit="millimeter"><resources><object id="1">${mesh(10)}</object></resources><build/></model>`),
    "3D/3dmodel.model": strToU8(`<model unit="millimeter" ${space} requiredextensions="p"><resources><object id="2"><components><component p:path="/3D/Objects/a.model" objectid="1"/></components></object></resources>
      <build><item objectid="2" printable="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 90 0 0" ${set}/></build></model>`),
  }) });
  assert.deepEqual((await says(bambu(on), bambu(off))).found[0], ["1 part is no longer printed.", true]);
});

test("only a 3MF says what is printed", async () => {
  const at = (id, x) => corners(sizes[id]).map(([a, b, c]) => [a + x, b, c]);
  const all = [[1, 0], [2, 100], [3, 200]];
  const stl = (items) => ({ name: "plate.stl", bytes: strToU8("solid\n" + items.flatMap(([id, x]) => faces.map((f) =>
    `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${at(id, x)[i].join(" ")}\n`).join("")}endloop\nendfacet\n`)).join("") + "endsolid\n") });
  const obj = { name: "plate.obj", bytes: strToU8(all.map(([id, x], k) => `o part ${id}\n` + at(id, x).map((v) => `v ${v.join(" ")}\n`).join("") +
    faces.map((f) => `f ${f.map((i) => 4 * k + i + 1).join(" ")}\n`).join("")).join("")) };
  const one = (set) => project([[2, 0, set]]);
  for (const [other, own, count] of [[stl(all), three(off), "1 of 3 parts"], [stl(all), three("", off), "1 of 3 parts"], [obj, three("", off), "1 of 3 parts"], [stl([[2, 0]]), one(off), "1 of 1 part"]]) {
    for (const [a, b, side] of [[other, own, "new"], [own, other, "old"]]) {
      const { changes, found, report } = await says(a, b);
      assert.deepEqual([changes, found], [[], [[`Set to not print: ${count} in the ${side} file.` + last, false]]]);
      assert.match(withoutChanges(report), /^No changes found above 0\.15 mm\. Set to not print: /);
    }
  }
});

// Objects with a name and a mesh of their own, as Bambu Studio writes them: name, width, place, setting.
function objects(...list) {
  const text = list.map(([name, w], i) => `<object id="${i + 1}"${name && ` name="${name}"`}>${mesh(w)}</object>`).join("");
  const items = list.map(([, , x, set = ""], i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${x} 0 0" ${set}/>`).join("");
  return { name: "plate.3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8(`<model unit="millimeter"><resources>${text}</resources><build>${items}</build></model>`) }) };
}
const short = async (a, b) => (await says(a, b)).found.map(([text]) => text.replace(last, ""));
const equal = (n, all) => `Set to not print in both files: ${n} of ${all} parts.`;
const doubt = " For some parts, such as copies that moved, it is not known whether they were switched off or on.";
const unclear = (n, all) => equal(n, all) + doubt;

test("copies that moved are not called switched, and it is said that nobody knows", async () => {
  const old = objects(["clip", 10, 40], ["clip", 10, 90, off]), base = ["base", 30, 500];
  for (const [x, y] of [[140, 220], [220, 140], [90, 300], [300, 40], [110, 10]])
    for (const w of [10, 11]) assert.deepEqual(await short(old, objects(["clip", w, x], ["clip", w, y, off])), [unclear(1, 2)], `${x} ${y} ${w}`);
  // The number says that one was switched, but not which one.
  assert.deepEqual(await short(objects(["clip", 10, 0], ["clip", 10, 50]), objects(["clip", 10, 300, off], ["clip", 10, 900])), ["Set to not print: 1 of 2 parts in the new file, none in the old file." + doubt]);
  // Another part that is certain is said beside them.
  assert.deepEqual(await short(objects(["clip", 10, 0], ["clip", 10, 50, off], base), objects(["clip", 10, 300], ["clip", 10, 900, off], ["base", 30, 500, off])),
    ["1 part is no longer printed.", "Set to not print: 1 of 3 parts in the old file, 2 of 3 parts in the new file." + doubt]);
  // A row that went one place on: only the first and the last copy seem to have moved.
  const row = (from) => objects(...[0, 1, 2, 3, 4].map((i) => ["clip", 10, 30 * (i + from), i === 1 ? off : ""]));
  assert.deepEqual(await short(row(0), row(1)), [unclear(1, 5)]);
  // So a copy that stood still is only certain when all others of its name did.
  assert.deepEqual(await short(objects(["clip", 10, 0], ["clip", 10, 50, off], ["clip", 10, 100]), objects(["clip", 10, 0, off], ["clip", 10, 50, off], ["clip", 10, 140])),
    ["Set to not print: 1 of 3 parts in the old file, 2 of 3 parts in the new file." + doubt]);
  // The one that is off went elsewhere, and the one that prints stood still.
  assert.deepEqual(await short(objects(["clip", 10, 0, off], ["clip", 10, 50], base), objects(["clip", 10, 50], base, ["clip", 10, 900, off])), [equal(1, 3)]);
  assert.deepEqual(await short(objects(["clip", 10, 0, off], base), objects(["clip", 10, 0, off], base, ["lid", 20, 900])),
    ["Set to not print: 1 of 2 parts in the old file, 1 of 3 parts in the new file."]);
  // The part that was off went, and another one is off now.
  assert.deepEqual(await short(objects(["arm", 10, 0, off], ["leg", 20, 100], base), objects(["leg", 20, 100, off], base)),
    ["1 part is no longer printed.", "Set to not print: 1 of 3 parts in the old file, 1 of 2 parts in the new file."]);
  // A part that came is off, which says nothing about the others.
  assert.deepEqual(await short(objects(["arm", 10, 0, off], base), objects(["arm", 10, 0], base, ["lid", 20, 900, off])),
    ["1 part is now printed.", "Set to not print: 1 of 2 parts in the old file, 1 of 3 parts in the new file."]);
  // Both went one place on, so the one that prints stands where the other one was. The same when that one was deleted.
  assert.deepEqual(await short(objects(["clip", 10, 0], ["clip", 10, 50, off]), objects(["clip", 10, 50], ["clip", 10, 100, off])), [unclear(1, 2)]);
  assert.deepEqual(await short(objects(["clip", 10, 0, off], ["clip", 10, 50], base), objects(["clip", 10, 0], base)), ["Set to not print: 1 of 3 parts in the old file, none in the new file." + doubt]);
  assert.deepEqual(await short(objects(["clip", 10, 0], ["clip", 10, 50, off], base), objects(["clip", 10, 0, off], base)), ["Set to not print: 1 of 3 parts in the old file, 1 of 2 parts in the new file." + doubt]);
  // The arm has the name of the clip in one of the files, so either can have gone to the other place.
  const [apart, alike] = [objects(["clip", 10, 0], ["arm", 10, 100, off]), objects(["clip", 10, 900, off], ["clip", 10, 100])];
  assert.deepEqual([await short(apart, alike), await short(alike, apart)], [[unclear(1, 2)], [unclear(1, 2)]]);
  assert.deepEqual(await short(objects(["clip", 10, 0], base), objects(["clip", 10, 0, off], ["clip", 10, 50], base)), ["Set to not print: 1 of 3 parts in the new file, none in the old file." + doubt]);
  const [near, renamed] = [objects(["clip", 10, 0], ["arm", 10, 1000, off]), objects(["clip", 10, 30, off], ["clip", 10, 1000])];
  assert.deepEqual([await short(near, renamed), await short(renamed, near)], [[unclear(1, 2)], [unclear(1, 2)]]);
  // Two copies at one place, in another order: nothing was switched.
  const twins = (...set) => objects(...set.map((s) => ["clip", 10, 0, s]), ["clip", 10, 80]);
  assert.deepEqual(await short(twins("", off), twins(off, "")), [equal(1, 3)]);
  assert.deepEqual(await short(twins("", off), twins("", off)), [equal(1, 3)]);
  // One of two is off now, whichever it is, and at another place one of two is on.
  const spots = (...set) => objects(...set.map((s, i) => ["clip", 10, i < 2 ? 0 : 80, s]));
  assert.deepEqual(await short(spots("", "", off, ""), spots("", off, "", "")), ["1 part is no longer printed.", "1 part is now printed.", equal(1, 4)]);
  // Two that changed their order do not hide a switch of others with their name.
  assert.deepEqual(await short(objects(["clip", 10, 0], ["clip", 10, 0, off], ["clip", 10, 80], ["clip", 10, 160, off]), objects(["clip", 10, 0, off], ["clip", 10, 0], ["clip", 10, 80, off], ["clip", 10, 160])),
    ["1 part is no longer printed.", "1 part is now printed.", equal(2, 4)]);
  // The size tells two parts around one middle apart.
  const ring = (w, set) => [w, -w / 4, -w / 2, (-3 * w) / 4, set];
  const around = (name, ...rings) => ({ name: "plate.3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8(`<model unit="millimeter"><resources>${rings.map(([w], i) => `<object id="${i + 1}"${name}>${mesh(w)}</object>`).join("")}</resources>
    <build>${rings.map(([, x, y, z, set], i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${x} ${y} ${z}" ${set}/>`).join("")}</build></model>`) }) });
  for (const name of ["", ' name="ring"'])
    assert.deepEqual(await short(around(name, ring(10, ""), ring(20, off)), around(name, ring(10, off), ring(20, ""))), ["1 part is no longer printed.", "1 part is now printed.", equal(1, 2)], name);
  // Two parts at one place that have the same name in only one of the files.
  const [mixed, same] = [objects(["clip", 10, 0], ["arm", 10, 0, off]), objects(["clip", 10, 0, off], ["clip", 10, 0])];
  assert.deepEqual([await short(mixed, same), await short(same, mixed)], [[equal(1, 2)], [equal(1, 2)]]);
  assert.deepEqual((await short(twins("", ""), twins(off, off)))[0], "2 parts are no longer printed.");
  // Two names tell them apart.
  assert.deepEqual(await short(mixed, objects(["clip", 10, 0, off], ["arm", 10, 0])), ["1 part is no longer printed.", "1 part is now printed.", equal(1, 2)]);
  // A name that is there twice in only one of the files.
  const [single, several] = [objects(["clip", 10, 0], base), objects(["clip", 10, 200, off], ["clip", 10, 700, off], base)];
  assert.deepEqual(await short(single, several), ["Set to not print: 2 of 3 parts in the new file, none in the old file." + doubt]);
  assert.deepEqual(await short(several, single), ["Set to not print: 2 of 3 parts in the old file, none in the new file." + doubt]);
  // Where all copies are off, none can have been switched. A copy that prints and stood still is none of those that moved.
  assert.deepEqual(await short(objects(["clip", 10, 0, off], ["clip", 10, 50, off], base), objects(["clip", 10, 300, off], ["clip", 10, 900, off], base)), [equal(2, 3)]);
  assert.deepEqual(await short(old, objects(["clip", 10, 40], ["clip", 10, 300, off])), [equal(1, 2)]);
});

test("different parts that were switched against each other are said", async () => {
  const both = ["1 part is no longer printed.", "1 part is now printed.", equal(1, 2)];
  // The names tell them apart, also with the same shape and when both were resized.
  for (const [one, two, by] of [[10, 20, 0], [10, 10, 0], [10, 10, 1]])
    assert.deepEqual(await short(objects(["arm", one, 0], ["leg", two, 100, off]), objects(["arm", one + by, 15, off], ["leg", two + by, 130])), both, `${one} ${two} ${by}`);
  // Numbers that a program gave to parts without a name say nothing, and neither does a number after a copy.
  for (const [one, two] of [["", ""], ["arm", "arm (1)"]])
    assert.deepEqual(await short(objects([one, 10, 0], [two, 10, 50, off]), objects([one, 10, 900, off], [two, 10, 300])), [unclear(1, 2)]);
  assert.equal((await short(objects(["arm", 10, 0], ["base", 30, 500]), objects(["leg", 10, 0, off], ["base", 30, 500])))[0], "1 part is no longer printed.");
  // A copy with a new name can be any of them.
  assert.deepEqual(await short(objects(["arm", 10, 0], ["arm", 10, 100, off]), objects(["arm", 10, 300, off], ["leg", 10, 900])), [unclear(1, 2)]);
  // The name of an assembly tells its parts from those of another one, unless they were paired crosswise, as two that are alike can be.
  const side = (id, name, parts) => `<object id="${id}" name="${name}"><components>${parts.map((p, i) => `<component objectid="${p}" transform="1 0 0 0 1 0 0 0 1 ${60 * i} 0 0"/>`).join("")}</components></object>`;
  for (const [left, right, n] of [[[1, 2], [1, 3], 2], [[1], [1], 1]]) {
    const more = side(8, "left", left) + side(9, "right", right), old = project([[8, 0], [9, 300, off]], { more });
    assert.deepEqual(await short(old, project([[8, 10, off], [9, 315]], { more })), [`${n} part${n > 1 ? "s are" : " is"} no longer printed.`, `${n} part${n > 1 ? "s are" : " is"} now printed.`, equal(n, 2 * n)]);
    assert.deepEqual(await short(old, project([[8, 290], [9, 20, off]], { more })), [n > 1 ? equal(2, 4) : unclear(1, 2)]);
  }
});

test("the switched parts are named", async () => {
  const base = ["base", 30, 500];
  const { report } = await says(objects(["arm", 10, 0], ["arm", 10, 100], ["arm", 10, 200], base), objects(["arm", 10, 0, off], ["arm", 10, 100, off], ["leg", 10, 200, off], base));
  assert.deepEqual(partsOf(report, "3 parts are no longer printed.").listed.map(({ name, count }) => count + name), ["2 × arm", "leg"]);
  // A name that is not from the file is not given, and neither is the only part of a file.
  const parts = async (a, b) => (await says(a, b)).report.remarks.find((r) => r.text.endsWith("no longer printed.")).parts;
  assert.deepEqual(await parts(objects(["", 10, 0], ["leg", 20, 100]), objects(["", 10, 0, off], ["leg", 20, 100, off])), [{ name: "", count: 1, mm: 0 }, { name: "leg", count: 1, mm: 0 }]);
  assert.equal(await parts(objects(["", 10, 0], ["leg", 20, 100]), objects(["", 10, 0, off], ["leg", 20, 100])), undefined);
  assert.equal(await parts(objects(["leg", 20, 100]), objects(["leg", 20, 100, off])), undefined);
});
