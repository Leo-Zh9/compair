import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { coverageText } from "../src/lib/coverage.ts";

const source = readFileSync(new URL("../../fixtures/external/gltf/MultipleScenes.gltf", import.meta.url));
const fixture = JSON.parse(source.toString());
const settings = { base: "mm", head: "mm", tolerance: 0.001 };
const expectedHash = "4eed12d2b5663e6c187a143a6cfa5c85456b5b1f4552914c4dacc8d7608709ed";
const input = (json = fixture, glb = false) => {
  const bytes = Buffer.from(JSON.stringify(json));
  if (!glb) return { name: "MultipleScenes.gltf", bytes };
  const size = Math.ceil(bytes.length / 4) * 4, out = Buffer.alloc(20 + size, 32);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(size, 12); out.writeUInt32LE(0x4e4f534a, 16); bytes.copy(out, 20);
  return { name: "MultipleScenes.glb", bytes: out };
};

test("Khronos fixture is the original upstream CC0 sample", () => {
  assert.equal(createHash("sha256").update(source).digest("hex"), expectedHash);
  assert.equal(fixture.scenes.length, 2);
  assert.equal(fixture.scene, 1);
});
for (const glb of [false, true]) test((glb ? "GLB" : "glTF") + " discloses omitted scene edits and preserves default scene comparison", async () => {
  const a = input(fixture, glb);
  const parsed = await model(a, "mm");
  assert.deepEqual(parsed.gltfScenes, { selected: 1, total: 2 });
  assert.equal(parsed.parts.length, 1);
  assert.equal(parsed.parts[0].index.length, 6); // selected square, not hidden triangle
  const hidden = structuredClone(fixture);
  hidden.nodes[0].translation = [0.001, 0, 0]; // 1 mm in non-default scene
  const report = (await compare(a, input(hidden, glb), undefined, settings)).report;
  assert.deepEqual(report.changes, []);
  assert.equal(report.coverage.state, "partial");
  assert.ok(report.remarks.some((r) =>
    r.kind === "not_compared" &&
    r.differs &&
    r.text.includes("scene 2 of 2") &&
    r.text.includes("old file") &&
    r.text.includes("new file") &&
    r.text.includes("cannot be ruled out")));
  assert.match(coverageText(report), /not fully compared/);
  const visible = structuredClone(fixture);
  visible.nodes[1].translation = [0.001, 0, 0];
  const changed = (await compare(a, input(visible, glb), undefined, settings)).report;
  assert.equal(changed.coverage.state, "partial");
  assert.ok(changed.changes.some((c) => c.category === "position_modified" && Math.abs(c.evidence.centroid_moved_mm - 1) < 0.001));

  const switched = structuredClone(fixture);
  switched.scene = 0;
  const result = await compare(a, input(switched, glb), undefined, settings);
  assert.ok(result.report.remarks.some((r) => r.kind === "not_compared" && r.text.includes("scene 1 of 2 in the new file")));
  assert.equal(result.scene.meshes[1].index.length, 3);
});

test("single-scene files retain ordinary coverage and invalid selections are refused", async () => {
  const single = structuredClone(fixture);
  single.scenes = [single.scenes[1]];
  single.scene = 0;
  const report = (await compare(input(single), input(single), undefined, settings)).report;
  assert.equal(report.coverage.state, "limited");
  assert.ok(!report.remarks?.some((r) => r.kind === "not_compared"));
  const asymmetricOld = (await compare(input(fixture), input(single), undefined, settings)).report;
  assert.equal(asymmetricOld.coverage.state, "partial");
  assert.ok(asymmetricOld.remarks.some((r) =>
    r.kind === "not_compared" &&
    r.differs &&
    r.text.includes("scene 2 of 2") &&
    r.text.includes("old file") &&
    !r.text.includes("new file")));
  const asymmetricNew = (await compare(input(single), input(fixture), undefined, settings)).report;
  assert.equal(asymmetricNew.coverage.state, "partial");
  assert.ok(asymmetricNew.remarks.some((r) =>
    r.kind === "not_compared" &&
    r.differs &&
    r.text.includes("scene 2 of 2") &&
    r.text.includes("new file") &&
    !r.text.includes("old file")));
  const noScenes = structuredClone(fixture);
  delete noScenes.scenes;
  for (const invalid of [
    { ...fixture, scene: 2 },
    { ...fixture, scene: null },
    { ...fixture, scene: -1 },
    { ...fixture, scene: 0.5 },
    { ...fixture, scene: "0" },
    { ...noScenes, scene: null },
    { ...noScenes, scene: -1 },
    { ...noScenes, scene: 0.5 },
    { ...noScenes, scene: "0" },
    { ...fixture, scene: 0, scenes: [] },
    { ...fixture, scene: 0, scenes: {} },
  ]) {
    await assert.rejects(model(input(invalid), "mm"), /Invalid glTF default scene/);
  }
  const implicit = structuredClone(fixture);
  delete implicit.scene;
  const parsed = await model(input(implicit), "mm");
  assert.deepEqual(parsed.gltfScenes, { selected: 0, total: 2 });
  assert.equal(parsed.parts[0].index.length, 3);
});
