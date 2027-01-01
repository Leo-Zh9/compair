import test from "node:test";
import assert from "node:assert/strict";
import { browserFormats, extensions, formatLabel } from "../src/formats/registry.ts";
import { defaults, kind } from "../src/formats/settings.ts";
import { pairError } from "../src/lib/filePair.ts";

const models = ["step", "stp", "iges", "igs", "brep", "stl", "obj", "3mf", "glb", "gltf", "dae"];
const robots = ["urdf", "xacro"];
const drawings = ["dxf"], boards = ["kicad_pcb"], schematics = ["kicad_sch"], eagle = ["brd", "sch"];
const all = [...models, ...robots, ...drawings, ...boards, ...schematics, ...eagle];
const input = (extension, size = 100) => ({ name: "model." + extension, size });

test("format registry names all accepted suffixes once, preserving picker order", () => {
  assert.deepEqual(extensions, all);
  const labels = browserFormats.map(formatLabel).join(" ");
  for (const extension of all) {
    assert.ok(labels.match(new RegExp("\\." + extension + "[,)]")), extension);
    assert.doesNotThrow(() => kind("model." + extension.toUpperCase()));
  }
  assert.equal(new Set(extensions).size, all.length);
});

test("the workbench's model family and two-file pairing agree with the registry", () => {
  for (const [family, list] of [["model", models], ["robot", robots], ["drawing", drawings], ["board", boards], ["schematic", schematics], ["eagle board", ["brd"]], ["eagle schematic", ["sch"]]]) {
    for (const extension of list) {
      assert.equal(kind("model." + extension), family);
      for (const other of all) {
        const error = pairError({ base: input(extension), head: input(other) }, defaults);
        assert.equal(error === "", list.includes(other), extension + " with " + other);
      }
    }
  }
  for (const extension of ["zip", "7z", "tar.gz", "sldprt", "f3d", "dwg", "fbx", "bin", "mtl"]) {
    assert.throws(() => kind("model." + extension), /Unsupported file/);
    assert.match(pairError({ base: input(extension) }, defaults), /unsupported|Unpack/);
  }
  assert.match(pairError({ base: input("step", 0) }, defaults), /empty/);
});
