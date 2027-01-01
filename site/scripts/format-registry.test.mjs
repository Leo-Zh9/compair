import test from "node:test";
import assert from "node:assert/strict";
import { browserFormats, extensions, formatLabel } from "../src/formats/registry.ts";
import { defaults, kind } from "../src/formats/settings.ts";
import { pairError } from "../src/lib/filePair.ts";
import { beta, families, known } from "./known-types.mjs";

const all = extensions, added = all.filter((extension) => !known.includes(extension));
const input = (extension, size = 100) => ({ name: "model." + extension, size });

test("format registry names all accepted suffixes once, preserving picker order", () => {
  assert.deepEqual(all.filter((extension) => known.includes(extension)), known);
  const labels = browserFormats.map(formatLabel).join(" ");
  for (const extension of all) {
    assert.ok(labels.match(new RegExp("\\." + extension + "[,)]")), extension);
    assert.doesNotThrow(() => kind("model." + extension.toUpperCase()));
  }
  assert.match(labels, /AutoCAD DWG Beta \(\.dwg\)/);
  assert.equal(new Set(extensions).size, all.length);
  assert.match(labels, /SVG \(\.svg\) LightBurn Beta \(/);
  assert.match(labels, /Rhino Beta \(\.3dm\)/);
  assert.deepEqual(browserFormats.filter((format) => format.beta && known.includes(format.extensions[0])).map(({ name }) => name), beta);
  assert.match(labels, /IFC Beta \(\.ifc\)/);
});

test("the workbench's model family and two-file pairing agree with the registry", () => {
  for (const family of new Set([...families.map(([name]) => name), ...added.map((extension) => kind("model." + extension))])) {
    const list = [...(new Map(families).get(family) ?? []), ...added.filter((extension) => kind("model." + extension) === family)];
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
