import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { judge, sourceUrl, table, takePart, twice } from "./scorecard/judge.mjs";

const pairs = JSON.parse(readFileSync(new URL("scorecard/pairs.json", import.meta.url), "utf8"));
const page = (changes, more = {}) => ({
  answer: "compared", said: changes.length ? "1 design change" : "No changes found.", rows: changes.length ? 1 : 0, clicks: 0,
  colored: 500, ms: 1000, width: 1280, changes: changes.map((category) => ({ category, name: "a" })), remarks: [], faults: [],
  requests: [], ...more,
});
const faults = (pair, seen) => {
  const { counts, ...rest } = judge(pair, seen);
  return [...Object.keys(rest).filter((name) => name !== "compared" && rest[name]), ...counts];
};
const reshaped = { changed: true, reshaped: true, counts: { geometry_modified: 1 } };
const times = (n, category) => Array(n).fill(category);

test("a change is missed when nothing where a person looks says so", () => {
  const colors = { changed: true, counts: {} };
  assert.deepEqual(faults(reshaped, page(["geometry_modified"])), []);
  const said = "The surfaces differ by up to 0.1 mm.";
  const remarks = [{ kind: "below_threshold", differs: true, text: said }];
  assert.deepEqual(faults(colors, page([], { remarks, said })), ["sentence"]);
  assert.deepEqual(faults(reshaped, page([], { remarks, said })), ["sentence"]); // and no word about the counts
  assert.deepEqual(faults({ changed: false }, page([], { remarks, said })), []);
  for (const none of ["No changes found.", "No changes found above 0.15 mm.", "No changes detected."]) {
    assert.deepEqual(faults(colors, page([], { said: none })), ["missed"]);
    assert.deepEqual(faults(colors, page([], { remarks, said: none + " " + said })), ["missed"]);
    // The saved report has the change, and the list does not.
    assert.ok(faults(reshaped, page(["geometry_modified"], { said: none, rows: 0 })).includes("missed"));
  }
  assert.ok(faults(reshaped, page(["position_modified", "metadata_changed"])).includes("missed"));
  // A new name in the list, and the sentence about the shape above it.
  assert.deepEqual(faults(reshaped, page(["metadata_changed"], { remarks })), ["sentence"]);
  assert.deepEqual(faults(reshaped, page(["metadata_changed"])), ["missed"]);
  assert.deepEqual(faults(reshaped, page(["metadata_changed"], { remarks: [{ ...remarks[0], differs: false }] })), ["missed"]);
  assert.deepEqual(faults(reshaped, page(["metadata_changed", "position_modified"], { remarks })), ["missed"]);
});

test("a model that moved as a whole is said above the list", () => {
  const said = "Whole model moved 8.268 mm · 90°. No other changes found above 0.15 mm.";
  assert.deepEqual(faults({ changed: true, reshaped: false, counts: { position_modified: 1 } }, page([], { said })), ["sentence"]);
  assert.deepEqual(faults({ changed: false }, page([], { said })), ["alarm"]);
  assert.deepEqual(faults(reshaped, page([], { said })), ["missed"]);
});

test("the change has to be on the part that changed", () => {
  const bore = { ...reshaped, parts: ["gear_1"] };
  const on = (...names) => page(names.map(() => "geometry_modified"), { changes: names.map((name) => ({ category: "geometry_modified", name })) });
  assert.deepEqual(faults(bore, on("Gear 1")), []);
  assert.deepEqual(faults(bore, on("plate_2")), ["missed", "wrongPart"]);
  assert.deepEqual(faults(bore, on("gear_1", "plate_2")), ["wrongPart", "2 geometry modified, not 1"]);
  assert.deepEqual(faults({ changed: true, reshaped: false, counts: { position_modified: 1 }, parts: ["gear_1"] }, on("plate_2")), ["missed", "alarm", "wrongPart"]);
});

test("a page that cannot tell has not missed the change, and has not found it", () => {
  assert.deepEqual(faults(reshaped, page(["geometry_inconclusive"])), ["uncertain"]);
  assert.deepEqual(faults(reshaped, page(["geometry_inconclusive", "position_modified"])), ["uncertain"]);
  assert.deepEqual(faults({ changed: false }, page(["geometry_inconclusive"])), []);
});

test("a part with the same shape is not changed", () => {
  const same = { changed: false };
  assert.deepEqual(faults(same, page([])), []);
  assert.deepEqual(faults(same, page(["geometry_modified"])), ["alarm"]);
  assert.deepEqual(faults(same, page([], { rows: 1 })), ["alarm"]); // a row that the saved report does not have
  const moved = { changed: true, reshaped: false, counts: { position_modified: 1 } };
  assert.deepEqual(faults(moved, page(["position_modified"])), []);
  assert.deepEqual(faults(moved, page(["position_modified", "geometry_modified"])), ["alarm", "1 geometry modified, not 0"]);
});

test("changes that the facts do not name are faults", () => {
  const hole = { changed: true, counts: { added: [1, 2] } };
  assert.deepEqual(faults(hole, page(["added", "added"])), []);
  assert.deepEqual(faults(hole, page(["added", ...times(9, "geometry_modified")])), ["9 geometry modified, not 0"]);
  assert.deepEqual(faults(hole, page(times(3, "added"))), ["3 added, not 1 or 2"]);
  assert.deepEqual(faults(hole, page(["added", "geometry_inconclusive"])), ["1 geometry inconclusive, not 0"]);
  assert.deepEqual(faults(hole, page(["added", "quantity_changed", "metadata_changed"])), []); // these follow from it
  const some = { changed: true, counts: { geometry_modified: 1, position_modified: null } };
  assert.deepEqual(faults(some, page(["geometry_modified", ...times(20, "position_modified")])), []);
  assert.deepEqual(faults(some, page(times(6, "geometry_modified"))), ["6 geometry modified, not 1"]);
});

test("a changed pair without counts is not judged", () => {
  assert.deepEqual(faults({ changed: true }, page(times(1000, "property_changed"))), ["open"]);
  assert.deepEqual(faults({ changed: true, reshaped: true }, page(times(14, "geometry_modified"))), ["open"]);
  assert.deepEqual(faults({ changed: true }, page([])), ["missed", "open"]);
});

test("a change out of view, a lost click and a script error are faults", () => {
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { colored: 3 })), ["unseen"]);
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { colored: undefined })), ["unseen"]);
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { clicks: 2 })), ["unseen"]);
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { colored: null })), []); // no place in the model
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { lost: true })), ["lost"]);
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { lost: false })), []);
  assert.deepEqual(faults(reshaped, page(["geometry_modified"], { faults: ["x is not a function"] })), ["broken"]);
});

test("the table tells a refusal, no answer and a pair that did not run apart, for two runs", () => {
  const list = ["a", "b", "c", "d", "e"].map((id) => ({ id, facts: "A | hole", ...reshaped }));
  const refused = { answer: "refused", said: "Could not compare.", width: 1280, faults: [], requests: [] };
  const now = new Map([
    ["a", page(["geometry_modified"])], ["b", refused], ["c", { answer: "none", width: 1280, faults: ["Timeout <b> ![x](y)"], requests: ["POST x"] }],
    ["e", { answer: "no files", width: 1280, faults: ["404 for x.stl"], requests: [] }],
  ]);
  const text = table(list, [{ where: "old", results: new Map([["a", page([], { width: 390, faults: ["x"], lost: true })], ["b", { ...refused, width: 390 }]]) }, { where: "new", results: now }]);
  assert.match(text, /\| Found by the script \| old, 390 px wide \| new, 1280 px wide \|\n\| --- \| --- \| --- \|/);
  assert.match(text, /Changed, but shown as unchanged \| 1 of 1 \| 0 of 1 \|/);
  assert.match(text, /Script errors in the page \| 1 of 1 \| 0 of 1 \|/);
  assert.match(text, /Click lost \| 1 of 1 \| 0 of 0 \|/);
  assert.match(text, /Refused with a reason \| 1 of 5 \| 1 of 5 \|/);
  assert.match(text, /No answer \| 0 of 5 \| 1 of 5 \|/);
  assert.match(text, /could not be loaded \| 3 of 5 \| 2 of 5 \|/);
  assert.match(text, /Requests to other addresses \| 0 of 5 \| 1 of 5 \|/);
  assert.match(text, /\| a \| missed, click lost, script error \| nothing \| 1 design change \| A \\\| hole \|/);
  assert.match(text, /\| c \| not run \| no answer \| Timeout b \\!\\\[x\\\]\(y\) \|/);
  assert.match(text, /\| d \| not run \| not run \|/);
  assert.throws(() => table(list, [{ where: "new", results: new Map() }]), /without results/);
  assert.throws(() => table([], [{ where: "new", results: now }]), /without results/);
});

test("the table of a group of made pairs lists those with a finding", () => {
  const list = ["e-stl-000", "e-stl-001", "e-stl-002", "e-stl-003"].map((id) => ({ id, facts: "Facts of " + id, ...reshaped }));
  list[2].small = true;
  const said = "The surfaces differ by up to 0.1 mm.";
  const results = new Map([["e-stl-000", page(["geometry_modified"])], ["e-stl-001", page([])], ["e-stl-002", page([])],
    ["e-stl-003", page([], { said, remarks: [{ differs: true, text: said }] })]]);
  const text = table(list, [{ where: "now", results }], "Edits");
  assert.match(text, /^## Edits\n/);
  assert.match(text, /Changed, but shown as unchanged \| 2 of 4 \|/);
  assert.match(text, /Changed, and only a sentence says so \| 1 of 4 \|/);
  assert.match(text, /\| e-stl-001 \| missed \|/);
  assert.match(text, /\| e-stl-002 \| missed, at the threshold \|/);
  assert.match(text, /\| e-stl-003 \| only a sentence \|/);
  assert.doesNotMatch(text, /Facts of e-stl-000/);
  assert.match(table(list, [{ where: "now", results }]), /Facts of e-stl-000/);
});

test("a change that needs a click to be seen is counted apart", () => {
  const list = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, facts: "A hole", ...reshaped }));
  const results = new Map([
    ["a", page(["geometry_modified"])], ["b", page(["geometry_modified"], { opening: 4, clicks: 1, colored: 444 })],
    ["c", page(["geometry_modified"], { opening: 0, clicks: 1, colored: 0 })], ["d", page(["geometry_modified"], { clicks: 1 })], // clicked at once
    ["e", page(["geometry_modified"], { colored: 4 })], // a result from before that click was made
    ["f", page(["metadata_changed"], { colored: null })],
  ]);
  const text = table(list, [{ where: "now", results }]);
  assert.match(text, /Not in color when it opens \| 3 of 5 \|/);
  assert.match(text, /Not in color after one click \| 2 of 6 \|/);
});

test("a damaged file has to be refused, or something has to be listed", () => {
  const cut = { changed: true, broken: true };
  assert.deepEqual(faults(cut, { answer: "refused", said: "Could not read STEP geometry." }), []);
  assert.deepEqual(faults(cut, page(["removed"])), []);
  assert.deepEqual(faults(cut, page([])), ["missed"]);
});

test("a damaged file that opens has to be called damaged", () => {
  const hole = { changed: true, broken: true, damaged: true };
  assert.deepEqual(faults(hole, page(["removed"])), ["quiet"]);
  assert.deepEqual(faults(hole, page([])), ["missed", "quiet"]);
  const text = "The new file is damaged. Some of its parts may be missing.";
  assert.deepEqual(faults(hole, page(["removed"], { remarks: [{ differs: false, text }] })), []);
  assert.deepEqual(faults(hole, page(["removed"], { said: text })), []);
  assert.deepEqual(faults(reshaped, page(["geometry_modified"])), []);
});

test("running out of time is no reason, and a refusal of a sound file has to be read", () => {
  const refused = (said) => ({ answer: "refused", said });
  const late = "Could not compare. Comparison timed out. Try a smaller model.";
  assert.deepEqual(faults({ changed: true, broken: true }, refused(late)), ["late"]);
  assert.deepEqual(faults({ changed: false, same: true }, refused(late)), ["late"]);
  assert.deepEqual(faults({ changed: false, same: true }, refused("The file has no shape.")), []);
  assert.deepEqual(faults(reshaped, refused("The file has no shape.")), ["refused"]);
});

test("the table counts the reasons of refusals, and does not list them again", () => {
  const list = ["a", "b", "c", "d"].map((id, i) => ({ id, facts: "Facts of " + id, changed: false, same: true, reader: i < 2 }));
  const refused = (said) => ({ answer: "refused", said, width: 1280, faults: [], requests: [] });
  const results = new Map([["a", refused("No shape.")], ["b", refused("No  shape.")], ["c", refused("It is cut off.")], ["d", refused("Comparison timed out.")]]);
  const text = table(list, [{ where: "now", results }], "Public files");
  assert.match(text, /2 of these 4 files come from the libraries/);
  assert.match(text, /\| No shape\. \| 2 \| a, b \|\n\| It is cut off\. \| 1 \| c \|/);
  assert.match(text, /Refused with a reason \| 3 of 4 \|\n\| Ran out of time \| 1 of 4 \|/);
  assert.match(text, /\| d \| ran out of time \|/);
  assert.doesNotMatch(text, /Facts of [abc]/);
});

test("every public file is compared with itself, at a fixed version", () => {
  const files = twice(JSON.parse(readFileSync(new URL("scorecard/files.json", import.meta.url), "utf8")));
  assert.equal(files.length, 300);
  assert.equal(new Set(files.map((pair) => sourceUrl(pair, "old"))).size, 300);
  assert.equal(new Set(files.map((pair) => pair.id)).size, 300);
  for (const pair of files) {
    assert.match(pair.old[0], /^[0-9a-f]{40}$/, pair.id);
    assert.match(pair.old[1], /\.(step|stp|iges|igs|brep|stl|obj|glb|dae|3mf|dxf|urdf)$/i, pair.id);
    assert.ok(pair.license, pair.id);
    assert.deepEqual(pair.old, pair.new);
    assert.deepEqual(faults(pair, page([])), []);
    assert.deepEqual(faults(pair, page(["geometry_modified"])), ["alarm"]);
    assert.deepEqual(faults(pair, page(["geometry_inconclusive"])), ["unsure"]);
  }
});

test("the parts hold every pair once", () => {
  const parts = [1, 2, 3, 4, 5].map((n) => takePart(pairs, n + "/5"));
  assert.deepEqual(parts.flat().map((p) => p.id).sort(), pairs.map((p) => p.id).sort());
  assert.throws(() => takePart(pairs, "6/5"), /no part/);
});

test("every pair names its facts, its license and two fixed versions of a file", () => {
  assert.equal(new Set(pairs.map((p) => p.id)).size, pairs.length);
  for (const pair of pairs) {
    assert.ok(pair.changed || !pair.counts && !("reshaped" in pair), pair.id);
    assert.ok(pair.facts && pair.license && typeof pair.changed === "boolean", pair.id);
    for (const side of ["old", "new"]) assert.match(pair[side][0], /^[0-9a-f]{40}$/, pair.id);
    assert.notDeepEqual(pair.old, pair.new, pair.id);
  }
  assert.equal(sourceUrl({ repo: "a/b", old: ["c0", "d e/#1.stl"] }, "old"), "https://raw.githubusercontent.com/a/b/c0/d%20e/%231.stl");
});
