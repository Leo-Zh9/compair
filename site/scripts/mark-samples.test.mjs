import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { marked, marksOf } from "./mark-samples.ts";
import { CUT, packCuts, unpack } from "../src/lib/packed.ts";

function sample(name) {
  const read = (file) => readFileSync(new URL(`../public/samples/${name}/${file}`, import.meta.url));
  const scene = JSON.parse(read("scene.json")), file = read("geometry.bin"), bin = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
  const shape = (side, part) => scene[side].find((o) => o.name.endsWith(part)).g;
  return { scene, bin, shape, meshes: unpack(scene.meshes, bin) };
}

test("a sample marks what changed on a reshaped part, not the whole part", () => {
  const { shape, meshes } = sample("jubilee-groovemount");
  for (const side of ["base", "head"]) {
    const plate = meshes[shape(side, "tool_plate_tool plate")], { positions: p, index, changedFaces, changedCuts } = plate;
    assert.ok(marked(plate) > 0.05 && marked(plate) < 0.15);
    // Three holes and the pocket around them turned: 30 x 33 mm around the origin of a plate of 65 x 125 mm.
    const inside = (triangle, u, v) => {
      const [x, y] = [0, 1].map((k) => [u, v, 1 - u - v].reduce((sum, weight, c) => sum + weight * p[3 * index[3 * triangle + c] + k], 0));
      assert.ok(Math.abs(x) < 15 && Math.abs(y) < 16.6, `${x}, ${y}`);
    };
    const cut = new Set();
    for (let k = 0; k < changedCuts.length; k += CUT) {
      cut.add(changedCuts[k]);
      if (changedCuts[k + 1]) for (const c of [2, 4, 6]) inside(changedCuts[k], changedCuts[k + c], changedCuts[k + c + 1]);
    }
    changedFaces.forEach((changed, t) => {
      if (changed && !cut.has(t)) for (const [u, v] of [[1, 0], [0, 1], [0, 0]]) inside(t, u, v);
    });
  }
});

test("the marks in the samples are those of their meshes", () => {
  for (const name of ["jubilee-groovemount", "stealthchanger-sb-backplate"]) {
    const { scene, bin, meshes } = sample(name), found = marksOf(scene, bin);
    assert.ok(found.size);
    assert.deepEqual([...found.keys()].sort(), [...scene.meshes.keys()].filter((g) => scene.meshes[g].marks).sort());
    for (const [g, part] of found) assert.ok(Math.abs(marked(part) - marked(meshes[g])) < 0.002, name);
  }
});

test("every reshaped part of a sample shows where it changed, and its other faces stay unmarked", () => {
  for (const name of readdirSync(new URL("../public/samples/", import.meta.url))) {
    const { scene, meshes } = sample(name);
    const { changes } = JSON.parse(readFileSync(new URL(`../public/samples/${name}/report.json`, import.meta.url)));
    // A change below the threshold is listed, but too small for the marks.
    const small = new Set(changes.filter(({ evidence: e }) => e?.max_sample_mm < e?.threshold_mm).flatMap(({ occ }) => [...occ.base.map((i) => scene.base[i]), ...occ.head.map((i) => scene.head[i])]));
    for (const occurrence of [...scene.base, ...scene.head]) {
      const { s, g, name: part } = occurrence;
      if (s !== "geometry_modified" || g < 0 || small.has(occurrence)) continue;
      assert.ok(meshes[g].changedFaces, `${name}: ${part}`);
      assert.ok(marked(meshes[g]) < 1, `${name}: ${part}`);
    }
  }
  const { shape, meshes } = sample("voron-tap-r6-r8"), share = marked(meshes[shape("head", "Tap_Center_6mm_rods")]);
  assert.ok(share > 0.3 && share < 0.5, `${share}`);
});

test("the pieces of a cut triangle take two bytes for each number", () => {
  const cuts = Float32Array.of(70, 1, 1, 0, 0, 1, 0.3331, 0.25), packed = packCuts(cuts);
  assert.equal(packed.BYTES_PER_ELEMENT, 2);
  const [mesh] = unpack([{ v: 0, i: 0, po: 0, io: 0, u16: true, marks: { fo: 0, co: 0, c: CUT } }], packed.buffer);
  mesh.changedCuts.forEach((value, k) => assert.ok(Math.abs(value - cuts[k]) < 0.00013));
});

test("each sample keeps the license text of its design", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const { name, license, repo } of JSON.parse(read("../src/sample-index.json"))) {
    const text = read(`../public/samples/${name}/LICENSE.txt`), own = new URL(`../licenses/${name}.txt`, import.meta.url);
    assert.equal(text, read(`../licenses/${existsSync(own) ? name : license}.txt`), name);
    assert.match(read(`../public/samples/${name}/SOURCE.txt`), /in \w+ 20\d\d|Designed for/, name); // when it was changed, as GPL and CERN-OHL ask
    if (license === "MIT" && !/^Leo-Zh9\//i.test(repo)) assert.doesNotMatch(text, /Leo Zhang/, name);
  }
});
