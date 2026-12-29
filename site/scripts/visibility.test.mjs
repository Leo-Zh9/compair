import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { changeView, followView, indexParts, maskFor, onlyPart, updateHidden } from "../src/lib/visibility.ts";

const part = (name, g = 0) => ({ name, path: name, g });

test("reordered twins keep separate visibility across revisions", () => {
  const { parts, lookup, ids } = indexParts({
    base: [part("bolt"), part("bolt"), part("plate")],
    head: [part("bolt"), part("bolt"), part("clip")],
    pairs: [
      [1, 0],
      [0, 1],
    ],
  });
  assert.equal(parts.length, 4);
  assert.equal(lookup.base[1], lookup.head[0]);
  assert.deepEqual(ids({ base: [1], head: [0] }), [0]);
  assert.deepEqual(maskFor(parts, [0]), { base: new Set([1]), head: new Set([0]) });
  assert.deepEqual(maskFor(parts, [2, 3]), { base: new Set([2]), head: new Set([2]) });
});

test("only a part that is alone in both revisions leaves nothing to list or hide", () => {
  const only = (base, head, pairs) => onlyPart(indexParts({ base, head, pairs }).parts);
  const plate = part("plate"), bolt = part("bolt");
  assert.equal(only([plate], [plate], [[0, 0]]).name, "plate");
  assert.equal(only([plate], [plate, bolt], [[0, 0]]), undefined);
  assert.equal(only([plate, bolt], [plate], [[0, 0]]), undefined);
  assert.equal(only([plate], [bolt], []), undefined); // one went, another came
  assert.equal(only([], [plate], []), undefined);
  assert.equal(only([plate], [], []), undefined);
  assert.equal(only([], [], []), undefined);
});

test("bulk actions are reversible and ignore rows without meshes", () => {
  const { parts, ids } = indexParts({ base: [], head: [part("a"), part("b"), part("c", -1)], pairs: [] });
  const before = new Set([1]);
  assert.equal(updateHidden(parts, before, "isolate", ids({ base: [], head: [2] })), before);
  const all = updateHidden(parts, before, "hide", [0, 1]);
  assert.deepEqual(all, new Set([0, 1]));
  assert.deepEqual(updateHidden(parts, all, "isolate", [1]), new Set([0]));
  assert.deepEqual(updateHidden(parts, all, "show", [0, 1]), new Set());
  assert.deepEqual(before, new Set([1]));
});

test("after Isolate the chosen part takes the place of the last one", () => {
  const { parts } = indexParts({ base: [], head: ["a", "b", "c", "d"].map((name) => part(name)), pairs: [] });
  const shown = (view) => parts.map((p) => p.id).filter((i) => !view.hidden.has(i));
  const whole = { hidden: new Set() };
  assert.equal(followView(parts, whole, [1]), whole, "nothing was isolated");
  const hidden = changeView(parts, whole, "hide", [3]);
  assert.equal(followView(parts, hidden, [3]), hidden);
  let view = changeView(parts, hidden, "isolate", [0]);
  view = followView(parts, view, [1]);
  assert.deepEqual(shown(view), [1]);
  assert.equal(followView(parts, view, [3]), view, "a part hidden before stays hidden");
  assert.equal(followView(parts, view, []), view, "a change without a shape");
  view = changeView(parts, view, "hide", [1]);
  assert.deepEqual(shown(followView(parts, view, [1])), []);
  view = followView(parts, view, [2]);
  assert.deepEqual(shown(view), [2]);
  view = changeView(parts, view, "show", [1]);
  assert.deepEqual(shown(view), [1, 2]);
  assert.deepEqual(shown(followView(parts, view, [1])), [1]);
  const all = changeView(parts, view, "show", [0, 1, 2, 3]);
  assert.deepEqual(shown(followView(parts, all, [1])), [0, 1, 2, 3], "Show all ends it");
  const wanted = followView(parts, changeView(parts, hidden, "isolate", [3]), [0]);
  assert.deepEqual(shown(followView(parts, wanted, [3])), [3], "a hidden part that was isolated on purpose");
});

for (const sample of JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url)))) {
  test(sample.name + " has a one-to-one placement index", () => {
    const read = (name) =>
      JSON.parse(readFileSync(new URL(`../public/samples/${sample.name}/${name}.json`, import.meta.url)));
    const scene = read("scene");
    const { parts, ids, lookup } = indexParts(scene);
    assert.equal(parts.length, scene.base.length + scene.head.length - scene.pairs.length);
    for (const [b, h] of scene.pairs) assert.equal(lookup.base[b], lookup.head[h]);
    for (const change of read("report").changes) {
      const mask = maskFor(parts, ids(change.occ));
      for (const side of ["base", "head"]) {
        for (const i of change.occ[side]) assert.ok(mask[side].has(i));
      }
    }
  });
}

import { decisionText, groupsFor, groupText, isUncertain, tellApart, saved, savedDecisions, githubLink, sectionFor } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

function review(sample) {
  const load = (name) => JSON.parse(readFileSync(new URL(`../public/samples/${sample}/${name}.json`, import.meta.url)));
  const report = load("report");
  const scene = load("scene");
  const rows = changeRows(report, scene);
  const groups = groupsFor(rows, scene, report);
  assert.deepEqual(
    groups
      .flat()
      .map((r) => r.i)
      .sort((a, b) => a - b),
    rows.map((r) => r.i),
  );
  return { rows, groups };
}
test("Jubilee groups placements of one part", () => {
  const { groups } = review("jubilee-groovemount");
  assert.deepEqual(groups.map((g) => g.length).sort(), [1, 1, 1, 1, 1, 3, 3]);
});
test("a row that is not certain cannot be accepted", () => {
  const { rows } = review("voron-tap-r6-r8");
  const unsure = rows.find(isUncertain).i, sure = rows.find((r) => !isUncertain(r)).i;
  const saved = { [unsure]: "accepted", [sure]: "investigate", 9999: "accepted" };
  assert.deepEqual(savedDecisions(JSON.stringify(saved), rows), { [sure]: "investigate" });
  assert.deepEqual(savedDecisions(JSON.stringify({ [sure]: "accepted" }), rows), { [sure]: "accepted" });
});
test("a review saved under the earlier name is read until it is saved again", () => {
  const entries = new Map([["datum:sample:tap:r8", '{"0":"accepted"}']]);
  const storage = { getItem: (key) => entries.get(key) ?? null };
  assert.equal(saved(storage, "compair:sample:tap:r8"), '{"0":"accepted"}');
  assert.equal(saved(storage, "compair:sample:other:r1"), null);
  entries.set("compair:sample:tap:r8", "{}"); // every decision cleared
  assert.equal(saved(storage, "compair:sample:tap:r8"), "{}");
});
test("Tap retains each piece of evidence for each cover", () => {
  const { groups } = review("voron-tap-r6-r8");
  const covers = groups.filter((g) => g[0].part.includes("belt cover"));
  assert.equal(covers.length, 2);
  for (const g of covers)
    assert.deepEqual(
      g.map((r) => r.cat),
      ["added", "added", "quantity_changed"],
    );
});
test("discussion links are restricted to GitHub issues and pull requests", () => {
  const url = "https://github.com/VoronDesign/Voron-Tap/pull/62";
  assert.equal(githubLink(url), url);
  assert.equal(githubLink("javascript:alert(1)"), "");
  assert.equal(githubLink("https://github.com.example.org/owner/repo/issues/4"), "");
});

test("Tap distinguishes design changes, uncertain matches and file details", () => {
  const { groups, rows } = review("voron-tap-r6-r8");
  const counts = {};
  for (const group of groups) {
    const section = sectionFor(group[0]);
    counts[section] = (counts[section] ?? 0) + 1;
    if (group.some((r) => r.cat === "removed")) assert.equal(group[0].cat, "removed");
  }
  assert.equal(rows.length, 181);
  assert.deepEqual(counts, {
    "Shape & properties": 8, Placement: 14, "Parts & quantities": 44,
    "Needs verification": 5, "File details": 15,
  });
});

import { partChanges } from "../src/lib/partChanges.ts";

test("Tap links movement and shape while keeping the two overlapping screws distinct", () => {
  const read = file => readFileSync(new URL("../public/samples/voron-tap-r6-r8/" + file, import.meta.url));
  const scene = JSON.parse(read("scene.json"));
  const report = JSON.parse(read("report.json"));
  const bin = read("geometry.bin");
  scene.meshes = scene.meshes.map(m => ({
    positions: new Float32Array(bin.buffer, bin.byteOffset + m.po, 3 * m.v),
    index: { length: m.i },
  }));
  const { lookup, changes, stacks, model } = partChanges(scene, report);
  assert.deepEqual(changes[lookup.head[8]].map((i) => [report.changes[i].category, report.changes[i].name]), [
    ["geometry_modified", "OPB970 v2"], ["position_modified", "X Carriage Upper / Tap_Photosensor_PCB_v4_v3 v1:1 (Tap_Photosensor_PCB_v4_v3 v1)"],
  ]);
  assert.equal(lookup.base[9], lookup.head[8]);
  assert.equal(model.head[8].s, "geometry_modified");
  assert.deepEqual(stacks.head.get(7), [2, 7]);
  assert.equal(stacks.head.size, 2);
  assert.equal(stacks.base.size, 0);
  assert.notEqual(lookup.head[2], lookup.head[7]);
  assert.equal(model.head[2].s, "added");
  assert.equal(model.head[7].s, "position_modified");

  scene.head[7].m[3] += 1;
  assert.equal(partChanges(scene, report).stacks.head.size, 0);
});

test("change priority ignores input order and inherited assembly records", () => {
  const scene = {
    head: [{ ...part("body"), s: "position_modified" }, part("bolt")],
    base: [], pairs: [], meshes: [],
  };
  const report = { changes: ["metadata_changed", "position_modified", "geometry_modified", "quantity_changed"]
    .map((category, i) => ({ category, occ: { head: i === 0 || i === 3 ? [0, 1] : [0], base: [] } })) };
  const { changes, model } = partChanges(scene, report);
  assert.deepEqual(changes, [[2, 1], []]);
  assert.equal(model.head[0].s, "geometry_modified");
  assert.equal(model.head[1].s, undefined);
  assert.equal(scene.head[0].s, "position_modified");
});

test("crossing parts with the same center, dimensions and radii remain separate", () => {
  const occurrence = flip => ({
    ...part("bar"), m: [1,0,0,0, 0,flip,0,0, 0,0,flip,0],
  });
  const scene = {
    head: [occurrence(1), occurrence(-1)], base: [], pairs: [],
    meshes: [{ positions: new Float32Array([-3,-3,0, -3,-2,0, 3,3,0, 3,2,0]), index: [0,1,2,0,2,3] }],
  };
  const report = { changes: ["position_modified", "added"].map((category, i) => ({
    category, occ: { head: [i], base: [] },
  })) };
  assert.equal(partChanges(scene, report).stacks.head.size, 0);
});

import { BufferAttribute, BufferGeometry, Group, Mesh } from "three";
import { surfaces } from "../src/formats/surface.ts";
import { approximateDiff } from "../src/approx/diff.ts";
import { fromScene } from "../src/formats/parts.ts";
import { shapeIds } from "../src/formats/shapes.ts";

// A box that is placed and sized, under a name and in an assembly.
const box = (name, x, size, assembly = "frame") => ({
  name, node: "", path: [assembly, name],
  positions: new Float32Array(Array.from({ length: 8 }, (_, k) =>
    [x + size[0] * (k & 1), size[1] * ((k >> 1) & 1), size[2] * (k >> 2)]).flat()),
  index: new Uint32Array([[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]
    .flatMap(([a, b, c, d]) => [a, b, c, a, c, d])),
});
// Parts as the CAD reader gives them, with an id for each shape.
const read = (parts) => {
  const ids = shapeIds(parts.map(({ positions, index }) => ({ position: [...positions], index: [...index] })));
  return { parts: parts.map((p, i) => ({ ...p, shape: ids[i] })) };
};
// The closed rows of the list: name, text, what tells them apart and how many records they hold.
const closedRows = (base, head) => {
  const { report, scene } = approximateDiff(read(base), read(head));
  const groups = groupsFor(changeRows(report, scene), scene, report);
  assert.equal(groups.flat().length, report.changes.length);
  const places = tellApart(groups, report);
  return groups.map((g) => [groupText(g, report).name, groupText(g, report).label, places.get(g[0].i) ?? "", g.length]);
};

test("one edit to a repeated part is one row", () => {
  const plates = (z) => [0, 100, 200].map((x, i) => box("plate:" + (i + 1), x, [30, 20, z], "axis " + i));
  assert.deepEqual(closedRows(plates(4), plates(6)), [["Plate", "3 reshaped", "", 3]]);
  // One copy got another edit.
  assert.deepEqual(closedRows(plates(4), [...plates(6).slice(0, 2), box("plate:3", 200, [30, 20, 9], "axis 2")]), [
    ["Plate", "2 reshaped", "", 2],
    ["Plate:3", "Reshaped", "", 1],
  ]);
});

test("copies with different edits keep their own rows", () => {
  // A plate with a small block on it. Volume, area and distance are the same wherever the block is.
  const plate = (y, spot) => {
    const parts = [box("plate", 0, [100, 60, 5]), ...(spot ? [box("", spot[0], [10, 10, 1])] : [])];
    const positions = parts.flatMap((p, m) => Array.from(p.positions, (v, i) => v + (i % 3 === 1 ? y + (m ? spot[1] : 0) : i % 3 === 2 && m ? 5 : 0)));
    return { ...parts[0], positions: new Float32Array(positions), index: new Uint32Array(parts.flatMap((p, m) => Array.from(p.index, (v) => v + 8 * m))) };
  };
  const surface = (a, b) => (a.positions.length === b.positions.length ? undefined : { max_sample_mm: 1 });
  const rows = (...spots) => {
    const { report, scene } = approximateDiff(read(spots.map((_, i) => plate(200 * i))), read(spots.map((spot, i) => plate(200 * i, spot))), undefined, surface);
    return groupsFor(changeRows(report, scene), scene, report).map((g) => g.length).sort();
  };
  assert.deepEqual(rows([5, 5], [5, 5], [5, 5]), [3]);
  assert.deepEqual(rows([5, 5], [70, 30], [5, 5]), [1, 2]);
  assert.deepEqual(rows([5, 5], [85, 45]), [1, 1]); // the same after half a turn, but not in the same place
});

test("copies that moved together are one row and others are not", () => {
  const plates = (...shifts) => [0, 400, 800].map((x, i) => box("plate", x + shifts[i], [30, 20, 4]));
  const fixed = [1, 2, 3, 4].map((n) => box("post " + n, 2000 + 50 * n, [n, 9, 9]));
  const moved = (...shifts) => closedRows([...plates(0, 0, 0), ...fixed], [...plates(...shifts), ...fixed]).map(([, label, , n]) => [label, n]);
  assert.deepEqual(moved(5, 5, 5), [["3 moved 5 mm", 3]]);
  assert.deepEqual(moved(5, -5, 5), [["2 moved 5 mm", 2], ["Moved 5 mm", 1]]);
  // The same edit in the part's own frame is still a move to the other side.
  const turned = (parts) => parts.map((p, i) => (i % 2 ? { ...p, positions: p.positions.map((v, k) => (k % 3 < 2 ? -v : v)) } : p));
  const [before, after] = [[0, 0], [5, 5]].map((shift) => turned(shift.map((x) => box("plate", x, [30, 20, 4]))));
  assert.deepEqual(closedRows([...before, ...fixed], [...after, ...fixed]).map(([, label]) => label), ["Moved 5 mm", "Moved 5 mm"]);
  // Also when the whole model turned besides.
  const sizes = [[90, 9, 5], [70, 20, 8], [50, 30, 12], [40, 25, 25], [80, 14, 3], [60, 45, 7]].map((size, i) => box("beam " + i, 2000 + 100 * i, size));
  const quarter = (parts) => parts.map((p) => ({ ...p, positions: p.positions.map((v, k) => (k % 3 === 0 ? -p.positions[k + 1] : k % 3 === 1 ? p.positions[k - 1] : v)) }));
  assert.deepEqual(closedRows([...plates(0, 0, 0), ...sizes], quarter([...plates(5, 5, 5), ...sizes])).map(([, label, , n]) => [label, n]), [["3 moved 5 mm", 3]]);
});

test("copies that turned together are one row", () => {
  const spin = (part, degrees, [x, y], shift = 0) => {
    const [c, s] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)], p = part.positions;
    return { ...part, positions: p.map((v, k) => (k % 3 === 0 ? c * (v - x) - s * (p[k + 1] - y) + x + shift : k % 3 === 1 ? s * (p[k - 1] - x) + c * (v - y) + y : v)) };
  };
  const copies = (parts) => ({ parts: parts.map((p) => ({ ...p, shape: p.name })) }); // placed copies have one shape
  const rows = (old, now) => {
    const { report, scene } = approximateDiff(copies(old), copies(now), undefined, surfaces(0.15, old.length));
    return groupsFor(changeRows(report, scene), scene, report).map((rows) => rows.length).sort();
  };
  const fixed = [1, 2, 3, 4].map((n) => box("post " + n, 2000 + 50 * n, [n, 9, 9])), at = [0, 100, 200];
  const turned = (size, ...degrees) => rows([...at.map((x) => box("pin", x, size)), ...fixed],
    [...at.map((x, i) => spin(box("pin", x, size), degrees[i], [x + size[0] / 2, size[1] / 2], 5)), ...fixed]);
  assert.deepEqual(turned([30, 20, 4], 25, 25, 25), [3]); // by the same turn
  assert.deepEqual(turned([30, 20, 4], 25, 25, 60), [1, 2]);
  // A square looks different after another turn. Bolts and pins do not.
  assert.deepEqual(turned([40, 40, 4], 20, 90, 140), [1, 1, 1]);
  assert.deepEqual(turned([8, 8, 30], 20, 30, 40), [1, 1, 1]);
  const bolt = (x, i, now) => { // a hexagonal bar
    const ring = [0, 1, 2, 3, 4, 5].map((k) => k * Math.PI / 3 + (now ? 0.2 + 0.1 * i : 0)), middle = x + (now ? 5 : 0);
    const corners = [0, 25].flatMap((z) => [[0, 0], ...ring.map((a) => [7 * Math.cos(a), 7 * Math.sin(a)])].map(([p, q]) => [middle + p, q, z])).flat();
    const index = ring.flatMap((_, k) => { const [p, q] = [k + 1, ((k + 1) % 6) + 1]; return [0, q, p, 7, p + 7, q + 7, p, q, q + 7, p, q + 7, p + 7]; });
    return { ...box("bolt", x, [8, 8, 30]), positions: new Float32Array(corners), index: new Uint32Array(index) };
  };
  assert.deepEqual(rows([...at.map((x, i) => bolt(x, i, false)), ...fixed], [...at.map((x, i) => bolt(x, i, true)), ...fixed]), [3]); // each about its own axis
});

test("a quantity joins the part that was added or removed", () => {
  const bolts = [0, 40, 80].map((x, i) => box("bolt:" + (i + 1), x, [5, 5, 20]));
  assert.deepEqual(closedRows(bolts, bolts.slice(0, 1)), [["Bolt", "2 removed", "", 3]]);
  assert.deepEqual(closedRows(bolts.slice(0, 2), bolts), [["Bolt:3", "Added", "", 2]]);
  // Two different parts share the name, so the quantity belongs to neither.
  assert.deepEqual(closedRows([box("rail", 0, [90, 9, 9])], [box("rail", 0, [90, 9, 9]), box("bolt", 40, [5, 5, 20]), box("bolt", 80, [5, 5, 30])]), [
    ["Bolt", "Added", "#1", 1],
    ["Bolt", "Added", "#2", 1],
    ["Bolt", "Quantity 0 → 2", "", 1],
  ]);
});

test("a closed row shows every flag and is accepted only as a whole", () => {
  const text = (levels, decisions) => decisionText(
    levels.map((level, i) => ({ i, cat: level === "name" ? "quantity_changed" : "removed" })), decisions, { changes: levels.map((level) => ({ level })) });
  const copies = ["part", "part", "part", "name"];
  assert.equal(text(copies, {}), "");
  assert.equal(text(copies, { 1: "investigate" }), "Investigate");
  assert.equal(text(copies, { 0: "accepted", 1: "investigate" }), "Investigate");
  assert.equal(text(copies, { 0: "accepted" }), "1 of 3 accepted");
  assert.equal(text(copies, { 0: "accepted", 1: "accepted", 2: "accepted" }), "Accepted");
  assert.equal(text(copies, { 3: "investigate" }), "Investigate");
  // The definition stands for its placements, as in the samples. A flag on one still shows.
  assert.equal(text(["definition", "instance", "name"], { 0: "accepted" }), "Accepted");
  assert.equal(text(["definition", "instance", "name"], { 1: "accepted" }), "");
  assert.equal(text(["definition", "instance", "name"], { 0: "accepted", 1: "investigate" }), "Investigate");
});

// Boxes in one mesh, placed by a turn about a skew axis and a shift.
const solid = (boxes, angle = 0, shift = 0, mirror = 1) => {
  const position = [], index = [], [c, d] = [Math.cos(angle), Math.sin(angle)];
  for (const [x, y, z, ...size] of boxes) {
    const start = position.length / 3;
    for (let k = 0; k < 8; k++) {
      const [u, v, w] = [mirror * (x + size[0] * (k & 1)), y + size[1] * ((k >> 1) & 1), z + size[2] * (k >> 2)];
      const [p, q] = [c * u - d * v, d * u + c * v];
      position.push(p + shift, c * q - d * w + shift / 3, d * q + c * w - shift / 7);
    }
    index.push(...box("", 0, [1, 1, 1]).index.map((n) => n + start));
  }
  return { position, index };
};
const kinds = (...meshes) => new Set(shapeIds(meshes)).size;

test("only true copies of a part share a shape", () => {
  const sheet = [0, 0, 0, 600, 400, 1], bar = [0, 0, 0, 2000, 4, 4];
  for (const part of [[sheet], [bar], [[0, 0, 0, 10, 10, 10]], [sheet, [300, 200, 1, 20, 20, 0.5]]]) {
    assert.equal(kinds(solid(part), solid(part, 0.7, 1234.567), solid(part, 2.9, -9876.5)), 1);
  }
  const pad = (z) => [sheet, [300, 200, z, 20, 20, 0.5]];
  assert.equal(kinds(solid(pad(1)), solid(pad(-0.5)), solid(pad(1), 1, 50), solid(pad(-0.5), 1, 50)), 2); // on top and underneath
  const notched = (y, z) => [bar, [1000, y, z, 10, 1, 1]];
  assert.equal(kinds(solid(notched(1, 4)), solid(notched(1, -1)), solid(notched(4, 1)), solid(notched(-1, 1))), 4);
  assert.equal(kinds(...Array.from({ length: 100 }, (_, i) => solid([[0, 0, 0, 5 + i / 100, 5, 20]], 0, 40 * i))), 100);
  // A mirrored copy is another part, also with the same index array.
  assert.equal(kinds(solid(pad(1)), solid(pad(1), 0, 0, -1), solid(pad(1), 1, 9, -1)), 2);
  // A flat part has a frame. One with all vertices in line has none and equals nothing.
  const flat = { position: [0, 0, 0, 9, 0, 0, 0, 5, 0], index: [0, 1, 2] }, line = { position: [0, 0, 0, 1, 1, 1, 2, 2, 2], index: [0, 1, 2] };
  assert.equal(kinds(flat, { ...flat, position: flat.position.map((v) => v + 7) }), 1);
  assert.equal(kinds(line, line), 2);
});

test("mesh formats share a shape through the object that copies use", () => {
  const geometry = () => new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 9, 0, 0, 0, 5, 0]), 3));
  const shared = geometry(), scene = new Group();
  const add = (g, scale = [1, 1, 1], x = 0) => {
    const mesh = new Mesh(g);
    mesh.scale.set(...scale);
    mesh.position.x = x;
    mesh.rotation.z = x;
    scene.add(mesh);
  };
  add(shared); add(shared, [1, 1, 1], 0.3); add(shared, [2, 1, 1]); add(shared, [-1, 1, 1]); add(geometry());
  const [first, copy, ...others] = fromScene(scene, 1).parts.map((p) => p.shape);
  assert.equal(copy, first);
  assert.equal(new Set([first, ...others]).size, 4);
});

test("different parts with one name stay apart and show their assembly", () => {
  const bodies = (z, last = "door") => [box("body", 0, [30, 20, z], "frame"), box("body", 100, [50, 40, z], last)];
  assert.deepEqual(closedRows(bodies(4), bodies(6)), [["Body", "Reshaped", "frame", 1], ["Body", "Reshaped", "door", 1]]);
  assert.deepEqual(closedRows(bodies(4, "frame"), bodies(6, "frame")), [["Body", "Reshaped", "#1", 1], ["Body", "Reshaped", "#2", 1]]);
});

test("rows of the samples read as before", () => {
  const read = (file) => JSON.parse(readFileSync(new URL(`../public/samples/jubilee-groovemount/${file}.json`, import.meta.url)));
  const report = read("report"), scene = read("scene");
  const groups = groupsFor(changeRows(report, scene), scene, report);
  assert.deepEqual(groups.map((g) => groupText(g, report).label).sort(),
    ["3 moved", "3 moved", "Moved 11.227 mm · 177.075°", "Moved 19.56 mm · 180°", "Recolored", "Reshaped", "Turned 180°"]);
  assert.equal(tellApart(groups, report).size, 0);
  // Keep the exact measured change and the sample's rounded hook consistent.
  // The cover now demonstrates the revisions visually, with a nonvisual description.
  const { focus, hook } = JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url))).find((s) => s.name === "jubilee-groovemount");
  const { label } = groupText(groups.find(([r]) => r.name.endsWith(focus)), report);
  const home = readFileSync(new URL("../src/components/Revision.tsx", import.meta.url), "utf8");
  const rounded = label.replace(/[\d.]+(?= mm)/, (mm) => +(+mm).toFixed(1));
  assert.equal(label, "Moved 19.56 mm · 180°");
  assert.equal(rounded, "Moved 19.6 mm · 180°");
  for (const value of rounded.match(/[\d.]+(?: mm|°)/g)) assert.ok(hook.includes(value), hook);
  assert.doesNotMatch(home, /(?:\d+(?:\.\d+)?\s*mm|\d+(?:\.\d+)?°)/, "cover does not repeat measured movement");
  assert.match(home, /aria-describedby="jubilee-preview-description"/);
  assert.match(home, /className="assembly-description" id="jubilee-preview-description">The hotend fan changes position and orientation/);
});
