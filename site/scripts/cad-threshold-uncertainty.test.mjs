import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { onlyRemarks, withoutChanges, besideRows } from "../src/lib/remarks.ts";
import { pack } from "../src/lib/packed.ts";
import { openResult } from "../src/lib/checkResult.ts";

let cad;
const reader = () => (cad ??= occt());
const file = (name, ext) => ({
  name: name + "." + ext,
  bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/cad-threshold-uncertainty/${name}.${ext}`, import.meta.url))),
});
const toBinaryStl = ({ positions, index }, name) => {
  const triCount = index.length / 3;
  const buf = new ArrayBuffer(84 + 50 * triCount);
  const view = new DataView(buf);
  view.setUint32(80, triCount, true);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = index[3 * t + k];
      for (let c = 0; c < 3; c++) view.setFloat32(96 + 50 * t + 12 * k + 4 * c, positions[3 * vi + c], true);
    }
  }
  return { name, bytes: new Uint8Array(buf) };
};
const makeSubdividedBox = (targetTriangles, zTop) => {
  const p = [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [0, 0, zTop], [10, 0, zTop], [10, 10, zTop], [0, 10, zTop],
  ];
  const tris = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
    [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5],
  ];
  while (tris.length < targetTriangles) {
    const [a, b, c] = tris.pop();
    const mid = p.push([0, 1, 2].map((k) => (p[a][k] + p[b][k]) / 2)) - 1;
    tris.push([a, mid, c], [mid, b, c]);
  }
  return { positions: p.flat(), index: tris.flat() };
};
const settings = { base: "mm", head: "mm", tolerance: .15 };

for (const ext of ["step", "iges", "brep"]) {
  test(`${ext}: 0.16 mm native curved cut is not declared below threshold on mesh evidence`, async () => {
    for (const [from, to] of [["base","head"], ["head","base"]]) {
      const a = file(from, ext), b = file(to, ext);
      const { report, scene } = await compare(a, b, reader, settings);
      if (ext === "iges") {
        // OCCT's IGES reader emits SOLID for base and COMPOUND for head; no shape change is reported.
        assert.deepEqual(
          report.changes.map(({ category, field, before, after }) => [category, field, before, after]),
          [["metadata_changed", "name", from === "base" ? "SOLID" : "COMPOUND", to === "base" ? "SOLID" : "COMPOUND"]],
        );
      } else {
        assert.equal(report.changes.length, 0);
      }
      const r = report.remarks.find(({kind}) => kind === "cad_threshold_unverified");
      assert.ok(r, JSON.stringify(report));
      assert.match(r.text, /Largest measured mesh gap is 0\.13 mm/);
      assert.match(r.text, /source CAD exceeds the threshold of 0\.15 mm is unverified/);
      assert.equal(r.differs, true);
      assert.equal(report.coverage.state, "inconclusive");
      assert.ok(!report.remarks.some(({kind}) => kind === "below_threshold"));
      assert.match(onlyRemarks(report), /unverified threshold/);
      assert.match(withoutChanges(report), /Some results are inconclusive/);
      assert.match(besideRows(report).heading, /unverified threshold/);
      const restored = openResult(pack({
        made: { by: "site", app: "12a94134", at: "2026-12-26T10:15Z" },
        title: "Native threshold control", files: { old: a.name, new: b.name }, formats: [ext, ext],
        settings, notes: report.notes ?? [], report, scene,
      }));
      assert.deepEqual(restored.report.remarks, report.remarks);
      assert.deepEqual(restored.report.coverage, report.coverage);
    }
    const a = file("base", ext);
    const { report } = await compare(a, a, reader, settings);
    assert.ok(!report.remarks?.some(({kind}) => kind === "cad_threshold_unverified"));
    assert.equal(report.changes.length, 0);
  });
}

test("step: flat-face shift >= 0.002 mm paired with curved cut stays unverified, while lower threshold detects change", async () => {
  const base = file("base", "step");
  const headText = readFileSync(new URL("../../fixtures/cad-threshold-uncertainty/head.step", import.meta.url), "utf8");
  const shiftedText = headText.replaceAll(",10.)", ",10.003)").replaceAll(",10.,", ",10.003,");
  assert.notEqual(shiftedText, headText);
  const head = file("head", "step");
  const shiftedHead = { name: "head.step", bytes: new TextEncoder().encode(shiftedText) };

  const both = await compare(base, shiftedHead, reader, settings);
  assert.equal(both.report.changes.length, 0);
  const r = both.report.remarks.find(({ kind }) => kind === "cad_threshold_unverified");
  assert.ok(r, JSON.stringify(both.report));
  assert.match(r.text, /Largest measured mesh gap is 0\.13 mm/);
  assert.equal(both.report.coverage.state, "inconclusive");

  const lowCurved = await compare(base, head, reader, { ...settings, tolerance: 0.1 });
  assert.deepEqual(lowCurved.report.changes.map((c) => c.category), ["geometry_inconclusive"]);
  assert.equal(lowCurved.report.coverage.state, "inconclusive");

  const lowFlat = await compare(head, shiftedHead, reader, { ...settings, tolerance: 0.001 });
  assert.deepEqual(lowFlat.report.changes.map((c) => c.category), ["geometry_modified"]);
});

test("mixed STEP + STL comparison uses source geometry phrasing and stays unverified", async () => {
  const base = file("base", "step");
  const headMesh = (await model(file("head", "step"), "mm", reader)).parts[0];
  const headStl = toBinaryStl(headMesh, "head.stl");
  const { report } = await compare(base, headStl, reader, settings);
  assert.equal(report.changes.length, 0);
  const r = report.remarks.find(({ kind }) => kind === "cad_threshold_unverified");
  assert.ok(r, JSON.stringify(report));
  assert.match(r.text, /Whether the source geometry exceeds the threshold of 0\.15 mm is unverified\./);
  assert.equal(report.coverage.state, "inconclusive");
});

test("hidden gap cache does not let a pure-flat CAD part suppress uncertainty on a curved part", async () => {
  const head = file("head", "brep");
  const headMesh = (await model(head, "mm", reader)).parts[0];
  const triCount = headMesh.index.length / 3;
  const flatBase = makeSubdividedBox(triCount, 10);
  const flatHead = makeSubdividedBox(triCount, 10.003);
  const shiftZ = (arr, dz) => {
    const out = new Float32Array(arr);
    for (let i = 2; i < out.length; i += 3) out[i] += dz;
    return out;
  };
  let call = 0;
  const twoPartReader = async () => {
    const api = await reader();
    return {
      ...api,
      ReadBrepFile: () => {
        const isHead = ++call === 2;
        const flat = isHead ? flatHead : flatBase;
        const curvedPos = isHead ? shiftZ(headMesh.positions, 0.003) : headMesh.positions;
        return {
          success: true,
          root: { name: "root", meshes: [0, 1], children: [] },
          meshes: [
            { name: "flat_box", attributes: { position: { array: flat.positions } }, index: { array: flat.index } },
            { name: "curved_part", attributes: { position: { array: curvedPos } }, index: { array: Array.from(headMesh.index) } },
          ],
        };
      },
    };
  };
  const { report } = await compare(head, head, twoPartReader, settings);
  assert.equal(report.changes.length, 0);
  const r = report.remarks.find(({ kind }) => kind === "cad_threshold_unverified");
  assert.ok(r, JSON.stringify(report));
  assert.equal(report.coverage.state, "inconclusive");
  assert.match(r.text, /A surface threshold of 0\.001 mm may help locate the difference\./);
  assert.match(r.text, /In 1 part it can also be another export of the same shape\./);
});
