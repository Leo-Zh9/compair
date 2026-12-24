import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { ExtrudeGeometry, Path, Shape, Vector2 } from "three";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { defaults } from "../src/formats/settings.ts";

// A plate of 60 x 40 x 5 mm with holes, and a block beside it in the same file. Every hole has a radius, a place
// and a number of facets.
const HOLES = [[1.7, -20, -10], [1.7, 20, -10], [1.7, 0, 12]];
const extruded = (outline, holes, depth) => {
  const shape = new Shape(outline.map(([x, y]) => new Vector2(x, y)));
  shape.holes = holes.map((points) => new Path(points.map(([x, y]) => new Vector2(x, y))));
  const p = new ExtrudeGeometry(shape, { depth, bevelEnabled: false }).getAttribute("position").array;
  return Array.from({ length: p.length / 9 }, (_, t) => [0, 1, 2].map((k) => [...p.slice(9 * t + 3 * k, 9 * t + 3 * k + 3)]));
};
const ring = (r, x, y, n, turn = 0) => Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * (i + turn)) / n), y + r * Math.sin((2 * Math.PI * (i + turn)) / n)]);
const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const plate = (n, { holes = HOLES, high = 5, wide = 60, turn = 0 } = {}) =>
  [...extruded(box(-30, -20, wide, 40), holes.map(([r, x, y]) => ring(r, x, y, n, turn)), 5), ...extruded(box(100, 0, 10, 10), [], high)];
const wider = (by, count = 3) => HOLES.map(([r, x, y], i) => [i < count ? r + by : r, x, y]);
const stl = (triangles) => {
  const view = new DataView(new ArrayBuffer(84 + 50 * triangles.length));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((t, i) => t.flat().forEach((v, k) => view.setFloat32(96 + 50 * i + 4 * k, v, true)));
  return { name: "part.stl", bytes: new Uint8Array(view.buffer) };
};
const run = async (a, b, settings) => {
  const { report, scene } = await compare(stl(a), stl(b), () => {}, { ...defaults, ...settings });
  outlined(scene); // as in the viewer
  const colored = [scene.base[0], scene.head[0]].map(({ g }) => {
    const { positions, index, changedFaces = [] } = scene.meshes[g];
    return [...changedFaces].flatMap((v, t) => (v ? [[0, 1, 2].map((k) => [...positions.slice(3 * index[3 * t + k], 3 * index[3 * t + k] + 3)])] : []));
  });
  return { changes: report.changes, evidence: report.changes.find((c) => c.category === "geometry_modified")?.evidence, colored, text: (report.remarks ?? []).map((r) => r.text).join(" ") };
};
const close = (x, y) => assert.ok(Math.abs(x - y) < 0.001, `${x} is not ${y}`);
const inHoles = (triangles) => triangles.every((t) => HOLES.some(([, x, y]) => t.every((p) => Math.hypot(p[0] - x, p[1] - y) < 2.5)));

test("holes that are 0.2 mm wider are listed, colored and measured, also with other facets", async () => {
  for (const [old, now] of [[72, 36], [36, 72], [48, 48]]) {
    const { changes, evidence, colored, text } = await run(plate(old), plate(now, { holes: wider(0.1) }));
    assert.deepEqual(changes.map((c) => c.category), ["geometry_modified"]);
    close(evidence.max_sample_mm, 0.1);
    assert.deepEqual([evidence.round_faces, evidence.other_changes, text], [[{ hollow: true, before: 3.4, after: 3.6, count: 3 }], undefined, ""]);
    assert.deepEqual(colored.map((list) => list.length), [6 * old, 6 * now]);
    assert.ok(colored.every(inHoles));
  }
  const one = await run(plate(72), plate(36, { holes: wider(0.1, 1) }));
  assert.deepEqual([one.evidence.round_faces.map((r) => r.count), one.colored.map((list) => list.length)], [[1], [144, 72]]);
});

test("a larger edit of the same part does not hide the small ones", async () => {
  const { evidence, colored } = await run(plate(72), plate(36, { holes: wider(0.1), high: 7 }));
  close(evidence.max_sample_mm, 2);
  assert.deepEqual([evidence.round_faces, evidence.other_changes], [[{ hollow: true, before: 3.4, after: 3.6, count: 3 }], true]);
  assert.ok(colored.every((list) => list.filter((t) => inHoles([t])).length >= 6 * 36));
});

test("a hole that moved and a side that is hardly longer are listed with their true size", async () => {
  const moved = await run(plate(48), plate(32, { holes: HOLES.with(1, [1.7, 20.05, -10]) }));
  close(moved.evidence.max_sample_mm, 0.05);
  assert.deepEqual(moved.evidence.round_faces, [{ hollow: true, before: 3.4, after: 3.4, count: 1, distance: 0.05 }]);
  const longer = await run(plate(48), plate(48, { wide: 60.03 }));
  close(longer.evidence.max_sample_mm, 0.03);
  assert.ok(longer.colored.every((list) => list.length === 2 && list.flat().every(([x]) => Math.abs(x - 30) < 0.04)));
});

test("another export is no small edit", async () => {
  const round = (list, last) => list.map((t) => t.map((p) => p.map((v) => Math.round(v / last) * last)));
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5, places = new Map();
  const loose = plate(48).map((t) => t.map((p) => places.get(p.join()) ?? places.set(p.join(), p.map((v) => v + 0.03 * random())).get(p.join())));
  const odd = plate(48).map((t) => t.map(([x, y, z]) => [x * 1.00037 + y * 0.01, y, z * 1.0043])); // no corner on a tenth
  const exports = {
    "other facets": [plate(72), plate(36)],
    "turned facets": [plate(48), plate(48, { turn: 0.5 })],
    // So that the facets touch the circle, or cut it in the middle.
    "corners outside": [plate(24), plate(24, { holes: wider(1.7 / Math.cos(Math.PI / 24) - 1.7), turn: 0.5 })],
    "corners outside, other facets": [plate(64), plate(16, { holes: wider(1.7 / Math.cos(Math.PI / 16) - 1.7) })],
    "corners in between": [plate(16), plate(16, { holes: wider(0.85 / Math.cos(Math.PI / 16) - 0.85), turn: 0.5 })],
    "two decimals": [odd, round(odd, 0.01)],
    "one decimal": [odd, round(odd, 0.1)],
    "corners that a repair moved a little": [plate(48), loose],
  };
  for (const [name, [a, b]] of Object.entries(exports)) for (const [old, now] of [[a, b], [b, a]]) {
    // Corners that do not fit are said as before, but nothing gets a color or a size.
    const { evidence, colored } = await run(old, now);
    assert.deepEqual([evidence?.round_faces, colored], [undefined, [[], []]], name);
    if (!/decimal|repair/.test(name)) assert.equal(evidence, undefined, name);
  }
});

test("a larger threshold hides small edits, and the result says how large they are", async () => {
  const [a, b] = [plate(72), plate(36, { holes: wider(0.1) })];
  const hidden = await run(a, b, { tolerance: 0.2 });
  assert.deepEqual([hidden.changes, hidden.colored], [[], [[], []]]);
  assert.match(hidden.text, /^The surfaces differ by up to 0\.1 mm, too little to be listed as a change at the threshold of 0\.2 mm\./);
  assert.equal((await run(a, b, { tolerance: 0.05 })).evidence.round_faces.length, 1);
});

test("a part that lies a little elsewhere is not reshaped", async () => {
  const obj = (by) => {
    const bodies = { plate: plate(48).map((t) => t.map(([x, y, z]) => [x + by, y + by, z])), rail: extruded(box(0, 100, 300, 20), [], 20) };
    let n = 1;
    return { name: "a.obj", bytes: strToU8(Object.entries(bodies).map(([name, list]) => `o ${name}\n` + list.map((t) => t.map((p) => `v ${p.join(" ")}\n`).join("") + `f ${n++} ${n++} ${n++}\n`).join("")).join("")) };
  };
  const { report } = await compare(obj(0), obj(0.05), () => {});
  assert.deepEqual(report.changes.filter((c) => c.category !== "position_modified"), []);
});

test("holes of a STEP part that are 0.1 mm wider are listed and colored", async () => {
  const text = readFileSync(new URL("../../fixtures/controlled/c04_resize_rail/base.step", import.meta.url), "utf8");
  const wide = text.replace(/((?:CYLINDRICAL_SURFACE|CIRCLE)\('',#\d+,2\.)25\)/g, "$13)").replace(/(POINT\('',\(\d*2\.)25,/g, "$13,");
  assert.notEqual(wide, text);
  const cad = await occt(), step = (body) => ({ name: "frame.step", bytes: strToU8(body) });
  const { report, scene } = await compare(step(text), step(wide), async () => cad);
  assert.deepEqual([...new Set(report.changes.map((c) => c.name + " " + c.category))], ["linear_rail geometry_modified"]);
  for (const { evidence } of report.changes) close(evidence.max_sample_mm, 0.05);
  const [{ occ }] = report.changes, { changedFaces } = scene.meshes[scene.head[occ.head[0]].g];
  const count = changedFaces.reduce((sum, v) => sum + v, 0);
  assert.ok(count > 0 && count < changedFaces.length);
  const same = await compare(step(text), step(text.replaceAll("2.25)", "2.250)")), async () => cad);
  assert.deepEqual(same.report.changes, []);
});

test("a part that lies turned by a tenth of a degree is not reshaped", async () => {
  const lean = (degrees, list) => list.map((t) => t.map(([x, y, z]) => {
    const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    return [c * x - s * y, s * x + c * y, z];
  }));
  for (const n of [48, 36]) assert.equal((await run(plate(48), lean(0.06, plate(n)))).evidence, undefined, String(n));
  // Two holes that went such a way in a part that stayed were moved.
  const by = (0.1 * Math.PI) / 180, { evidence } = await run(plate(48), plate(36, { holes: HOLES.map(([r, x, y], i) => (i < 2 ? [r, x - by * y, y + by * x] : [r, x, y])) }));
  assert.deepEqual(evidence.round_faces, [{ hollow: true, before: 3.4, after: 3.4, count: 2, distance: 0.04 }]);
});
