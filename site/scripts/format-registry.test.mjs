import test from "node:test";
import assert from "node:assert/strict";
import { betaLine, browserFormats, extensions, formatLabel } from "../src/formats/registry.ts";
import { defaults, kind } from "../src/formats/settings.ts";
import { pairError } from "../src/lib/filePair.ts";

const models = ["step", "stp", "iges", "igs", "brep", "stl", "obj", "3mf", "glb", "gltf", "dae"];
const robots = ["urdf", "xacro"];
const drawings = ["dxf", "dwg"];
const all = [...models, ...robots, ...drawings];
const input = (extension, size = 100) => ({ name: "model." + extension, size });

test("format registry names all accepted suffixes once, preserving picker order", () => {
  assert.deepEqual(extensions, all);
  const labels = browserFormats.map(formatLabel).join(" ");
  for (const extension of all) {
    assert.ok(labels.match(new RegExp("\\." + extension + "[,)]")), extension);
    assert.doesNotThrow(() => kind("model." + extension.toUpperCase()));
  }
  assert.match(labels, /AutoCAD DWG Beta \(\.dwg\)/);
  assert.equal(betaLine, "Beta, still being tested: AutoCAD DWG.");
  assert.equal(new Set(extensions).size, all.length);
});

test("the workbench's model family and two-file pairing agree with the registry", () => {
  for (const [family, list] of [["model", models], ["robot", robots], ["drawing", drawings]]) {
    for (const extension of list) {
      assert.equal(kind("model." + extension), family);
      for (const other of all) {
        const error = pairError({ base: input(extension), head: input(other) }, defaults);
        assert.equal(error === "", list.includes(other), extension + " with " + other);
      }
    }
  }
  for (const extension of ["zip", "7z", "tar.gz", "sldprt", "f3d", "fbx", "bin", "mtl"]) {
    assert.throws(() => kind("model." + extension), /Unsupported file/);
    assert.match(pairError({ base: input(extension) }, defaults), /unsupported|Unpack/);
  }
  assert.match(pairError({ base: input("step", 0) }, defaults), /empty/);
  assert.match(pairError({ base: input("dwg", 20 * 2 ** 20 + 1) }, defaults), /DWG files up to 20 MB/);
});
