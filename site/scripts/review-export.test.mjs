import assert from "node:assert/strict";
import test from "node:test";
import { pairSettingsNotes, previewReviewNotes, reportNotes, reviewExport } from "../src/lib/reviewExport.ts";
import { changeRows } from "../src/lib/rows.ts";
import { markdown } from "../src/lib/markdown.ts";

test("both viewers use one review-only JSON schema", () => {
  const report = { mode: "approximate", changes: [{
    category: "position_modified", name: "Bracket", occ: { base: [], head: [] },
    evidence: { world_translation_mm: 12.5, world_rotation_deg: 90 }
  }], counts: { position_modified: 1 }, coverage: { state: "partial", method: "mesh" },
    remarks: [{ kind: "left_out", text: "Some faces were left out.", differs: true }] };
  const scene = { base: [], head: [], meshes: [{ payload: "do not export model geometry" }] };
  const data = { report, scene, title: "base.step → revised.step", notes: ["Derived variant", ...reportNotes(report)] };
  const rows = changeRows(report, scene);
  const decisions = { 0: "investigate" };
  const source = "https://github.com/owner/repo/pull/1";
  const file = reviewExport("json", data, rows, decisions, source, "now");
  assert.equal(file.filename, "compair-review.json");
  assert.equal(file.mime, "application/json");
  assert.deepEqual(JSON.parse(file.content), { title: data.title, notes: data.notes, report: { ...report, geometry_bom: [] }, review: decisions, source });
  assert.doesNotMatch(file.content, /do not export model geometry/);
  const md = reviewExport("md", data, rows, decisions, source, "now");
  assert.equal(md.filename, "compair-review.md");
  assert.equal(md.mime, "text/markdown");
  assert.equal(md.content, markdown(data, rows, decisions, source, "now"));
  assert.match(md.content, /\*\*Generated:\*\* now UTC/);
  assert.match(md.content, /investigate/);
  assert.match(md.content, /Derived variant/);
  assert.match(md.content, /Coverage:.*Mesh comparison uses surface samples/);
  assert.match(md.content, /Some input data was not fully compared/);
  assert.match(md.content, /Some faces were left out/);
});

test("preview exports retain file scope, requested settings and render limitations", () => {
  const preview = {
    repo: "owner/repo", pr: "12", run: "", base: "a".repeat(40), head: "b".repeat(40), index: 1,
    files: [{ old: "a.step", next: "b.step" }, { old: "old.obj", next: "new.obj" }],
    settings: { base: "cm", head: "cm", tolerance: 0.4 },
    note: "Showing 2 of 3 CAD files."
  };
  const mesh = { threshold_mm: 0.5 };
  const notes = previewReviewNotes(preview, mesh, { ...preview.settings, precision: "auto" });
  assert.ok(notes.includes("Report covers file pair 2 of 2 shown in this preview."));
  assert.ok(notes.some(note => note.includes("Showing 2 of 3 CAD files.") && note.includes("read in cm")));
  assert.ok(notes.includes("Old file units (unitless input): cm."));
  assert.ok(notes.includes("New file units (unitless input): cm."));
  assert.ok(notes.includes("Surface threshold requested: 0.4 mm. Reported: 0.5 mm."));
  assert.ok(notes.some(note => /triangle can extend beyond the edit/.test(note)));
  const action = previewReviewNotes({ ...preview, index: 0, run: "123" }, {}, { ...preview.settings, precision: "auto" });
  assert.ok(action.includes("See the GitHub report for exact STEP checks."));
  assert.ok(action.includes("https://github.com/owner/repo/actions/runs/123"));
  assert.ok(action.includes("Requested CAD precision: auto."));
  assert.ok(!action.some(note => note.startsWith("Surface threshold requested")));
  assert.deepEqual(pairSettingsNotes({}, { base: "mm", head: "in", tolerance: 0.15 }, "base.stl", "head.obj"),
    ["Old file units (unitless input): mm.", "New file units (unitless input): in."]);
});

test("saved JSON has an empty list or no field where the report has null", () => {
  const change = { category: "metadata_changed", name: "Bracket", occ: { base: [], head: [] }, before: null, after: null, evidence: null };
  const report = { mode: "exact", counts: {}, registration: null, geometry_bom: null, changes: [change] };
  const { content } = reviewExport("json", { report, scene: { base: [], head: [] }, title: "a", notes: [] }, [], {}, "", "now");
  assert.doesNotMatch(content, /\bnull\b/);
  assert.deepEqual(JSON.parse(content).report,
    { mode: "exact", counts: {}, geometry_bom: [], changes: [{ category: "metadata_changed", name: "Bracket", occ: change.occ }] });
  assert.equal(change.before, null, "the report on screen is not changed");
});
