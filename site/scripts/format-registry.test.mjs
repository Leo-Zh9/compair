import test from "node:test";
import assert from "node:assert/strict";
import { browserFormats, extensions, formatLabel } from "../src/formats/registry.ts";
import { defaults, kind } from "../src/formats/settings.ts";
import { pairError } from "../src/lib/filePair.ts";

const models = ["step", "stp", "iges", "igs", "brep", "fcstd", "stl", "obj", "ply", "3mf", "glb", "gltf", "dae", "3dm", "ifc"];
const robots = ["urdf", "xacro", "sdf", "xml"];
const drawings = ["dxf", "dwg", "svg", "lbrn2", "lbrn", "gbr", "ger", "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gtp", "gbp", "gko", "gm1", "g1", "g2", "g3", "g4", "drl", "xln"], boards = ["kicad_pcb"], schematics = ["kicad_sch"], eagle = ["brd", "sch"], layouts = ["gds", "gdsii", "gds2"];
const all = [...models, ...robots, ...drawings, ...boards, ...schematics, ...eagle, ...layouts];
const input = (extension, size = 100) => ({ name: "model." + extension, size });

test("format registry names all accepted suffixes once, preserving picker order", () => {
  assert.deepEqual(extensions, all);
  const labels = browserFormats.map(formatLabel).join(" ");
  for (const extension of all) {
    assert.ok(labels.match(new RegExp("\\." + extension + "[,)]")), extension);
    assert.doesNotThrow(() => kind("model." + extension.toUpperCase()));
  }
  assert.match(labels, /AutoCAD DWG Beta \(\.dwg\)/);
  assert.equal(new Set(extensions).size, all.length);
  assert.match(labels, /SVG \(\.svg\) LightBurn Beta \(/);
  assert.match(labels, /Rhino Beta \(\.3dm\)/);
  assert.deepEqual(browserFormats.filter(({ beta }) => beta).map(({ name }) => name), ["Rhino", "IFC", "AutoCAD DWG", "LightBurn"]);
  assert.match(labels, /IFC Beta \(\.ifc\)/);
});

test("the workbench's model family and two-file pairing agree with the registry", () => {
  for (const [family, list] of [["model", models], ["robot", robots], ["drawing", drawings], ["board", boards], ["schematic", schematics], ["eagle board", ["brd"]], ["eagle schematic", ["sch"]], ["layout", layouts]]) {
    for (const extension of list) {
      assert.equal(kind("model." + extension), family);
      for (const other of all) {
        const error = pairError({ base: input(extension), head: input(other) }, defaults);
        assert.equal(error === "", list.includes(other) && (extension === "sdf") === (other === "sdf"), extension + " with " + other);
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
