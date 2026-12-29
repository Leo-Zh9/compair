import test from "node:test";
import assert from "node:assert/strict";
import occt from "occt-import-js";
import { BoxGeometry, ExtrudeGeometry, Path, Shape, Vector2, Vector3 } from "three";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { freshWhenFull } from "../src/formats/model.ts";
import { defaults } from "../src/formats/settings.ts";
import { surfaces } from "../src/formats/surface.ts";
import { CUT, open, pack, packCuts } from "../src/lib/packed.ts";
import { changeRegions, changeSpots, REGION_VERSION } from "../src/lib/regions.ts";

const AT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

// An 8 mm thick plate with round holes, whose flat faces are as few triangles as possible.
function extruded(holes, width = 100, height = 60) {
  const shape = new Shape([[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => new Vector2(x, y)));
  for (const [x, y, radius = 4] of holes) shape.holes.push(new Path().absarc(x, y, radius, 0, 2 * Math.PI, true));
  return new ExtrudeGeometry(shape, { depth: 8, bevelEnabled: false, curveSegments: 40 });
}
function part(...geometries) {
  const positions = Float32Array.from(geometries.flatMap((g) => [...(g.index ? g.toNonIndexed() : g).getAttribute("position").array]));
  const index = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  return { name: "", node: "", path: [], positions, index };
}
const plate = (...holes) => part(extruded(holes));

const scene = (meshes, base = [{ g: 0, m: AT }], head = [{ g: 1, m: AT }], registration = null) =>
  ({ meshes, base, head, pairs: [], registration });
const report = (category, base = [0], head = [0], mode = "approximate") =>
  ({ mode, changes: [{ category, name: "", level: "part", occ: { base, head } }] });

// Both revisions of one part, measured and marked as for the page.
function reshaped(before, after) {
  assert.ok(surfaces(0.15, 1)(before, after, [0, 0, 0]));
  const made = scene([before, after]);
  outlined({ meshes: made.meshes, base: made.base, pairs: [[0, 0]] });
  return made;
}

// Triangles given by their corners, all of them marked.
function patch(...triangles) {
  const positions = Float32Array.from(triangles.flat(2));
  const index = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  return { positions, index, changedFaces: new Uint8Array(triangles.length).fill(1) };
}
const corner = (x, y = 0, size = 1) => [[x, y, 0], [x + size, y, 0], [x, y + size, 0]];

const side = (found, name) => found.regions.filter((r) => r.side === name);
const centre = (r) => [0, 1].map((k) => (r.min[k] + r.max[k]) / 2);
const near = (r, [x, y]) => Math.hypot(centre(r)[0] - x, centre(r)[1] - y) < 0.1;
const places = (regions) => regions.map((r) => centre(r).map(Math.round).join()).sort();
const rounded = (values) => values.map((v) => Math.round(v * 1e3) / 1e3 + 0);

test("distant holes in one body are regions of their own, which cover every one", () => {
  const found = changeRegions(reshaped(plate([15, 15]), plate([15, 15], [70, 25], [45, 45])), report("geometry_modified"), 0);
  // The wall of each new hole in the new revision, and its outline on both old faces.
  assert.deepEqual(places(side(found, "head")), ["45,45", "70,25"]);
  assert.deepEqual(places(side(found, "base")), ["45,45", "45,45", "70,25", "70,25"]);
  for (const hole of [[70, 25], [45, 45]]) for (const name of ["base", "head"]) assert.ok(side(found, name).some((r) => near(r, hole)));
  for (const r of found.regions) {
    assert.equal(r.evidence, "marked");
    assert.ok(r.max[0] - r.min[0] < 8.1 && r.max[1] - r.min[1] < 8.1, "a region is as small as its hole");
    const area = r.side === "base" ? Math.PI * 16 : 2 * Math.PI * 4 * 8;
    assert.ok(Math.abs(r.area - area) < 0.02 * area, "area " + r.area);
  }
  assert.equal(new Set(found.regions.map((r) => r.id)).size, 6);
  assert.deepEqual([found.omitted, found.limits], [0, ["sampled"]]);
});

test("a small hole on a large plate is listed beside a large one", () => {
  const large = (...holes) => part(extruded(holes, 3000, 2000));
  const found = changeRegions(reshaped(large([100, 100]), large([100, 100], [2800, 1800], [1500, 1000, 30])), report("geometry_modified"), 0);
  for (const name of ["base", "head"]) {
    const holes = side(found, name).map((r) => [...centre(r), r.max[0] - r.min[0]].map(Math.round).join());
    assert.deepEqual([...new Set(holes)].sort(), ["1500,1000,60", "2800,1800,8"], name);
  }
});

test("a moved hole keeps its old and new places apart and pairs none of them", () => {
  const made = reshaped(plate([15, 15], [70, 25]), plate([15, 15], [40, 25]));
  // As computed, and with the cuts in two bytes a number, as a sample stores them.
  for (const stored of [false, true]) {
    if (stored)
      for (const mesh of made.meshes) mesh.changedCuts = Float32Array.from(packCuts(mesh.changedCuts), (v, k) => (k % CUT < 2 ? v : v / 4095));
    const found = changeRegions(made, report("geometry_modified"), 0);
    assert.deepEqual(places(side(found, "base")), ["40,25", "40,25", "70,25"]);
    assert.deepEqual(places(side(found, "head")), ["40,25", "70,25", "70,25"]);
    assert.deepEqual(Object.keys(found.regions[0]).sort(), ["area", "change", "evidence", "facing", "id", "max", "min", "occurrence", "side"]);
  }
});

test("the marks of both revisions at one place are one spot, and distant edits are spots of their own", () => {
  const spots = (before, after) => changeSpots(reshaped(before, after), report("geometry_modified"), 0).spots;
  assert.deepEqual(places(spots(plate([15, 15]), plate([15, 15], [70, 25], [45, 45]))), ["45,45", "70,25"]);
  assert.deepEqual(places(spots(plate([15, 15], [70, 25]), plate([15, 15], [40, 25]))), ["40,25", "70,25"]);
  for (const { min, max } of spots(plate([15, 15]), plate([15, 15], [70, 25])))
    assert.deepEqual([max[0] - min[0], max[1] - min[1], max[2] - min[2]].map(Math.round), [8, 8, 8]);
});

test("a spot inside the outline of a plate is not lost in it", () => {
  const ring = [[[0, 0, 0], [100, 0, 0], [0, 100, 0]], [[100, 100, 0], [100, 0, 0], [0, 100, 0]]];
  const made = scene([patch(...ring), patch(corner(40, 40, 5))]);
  assert.equal(changeSpots(made, report("geometry_modified"), 0).spots.length, 2);
});

test("a spot faces where its marks can be seen from, and a round hole faces no way", () => {
  const facing = (made) => changeSpots(made, report("geometry_modified"), 0).spots.map((s) => new Vector3(...s.facing).normalize().toArray().map(Math.round));
  const half = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0], mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  for (const [m, z] of [[AT, 1], [half, -1], [mirror, 1]])
    assert.deepEqual(facing(scene([patch(corner(5)), patch()], [{ g: 0, m }])).map((v) => v.map((n) => n + 0)), [[0, 0, z]]);
  const wall = reshaped(plate([15, 15]), plate([15, 15], [70, 25]));
  wall.base = [];
  assert.deepEqual(changeSpots(wall, report("geometry_modified", [], [0]), 0).spots.map((s) => s.facing), [[0, 0, 0]]);
});

test("a part without marks has no spots", () => {
  const made = scene([plate(), plate([15, 15])]);
  assert.deepEqual(changeSpots(made, report("geometry_modified"), 0), { spots: [], omitted: 0 });
  assert.deepEqual(changeSpots(made, report("added", [], [0]), 0).spots, []);
});

test("an edit inside a closed body is found where it is", () => {
  const hollow = (inner) => part(new BoxGeometry(40, 40, 40), new BoxGeometry(inner, inner, inner));
  const found = changeRegions(reshaped(hollow(10), hollow(14)), report("geometry_modified"), 0);
  assert.deepEqual(found.regions.map((r) => r.side).sort(), ["base", "head"]);
  for (const r of found.regions) {
    const half = r.side === "base" ? 5 : 7;
    assert.deepEqual([r.min, r.max].map(rounded), [[-half, -half, -half], [half, half, half]]);
  }
});

test("added and removed parts are shown whole, and record changes have no place", () => {
  const made = scene([plate(), plate()]);
  for (const [category, base, head] of [["added", [], [0]], ["removed", [0], []]]) {
    const found = changeRegions(made, report(category, base, head), 0);
    assert.deepEqual(found.regions.map((r) => [r.evidence, r.side, r.min, r.max, r.area]),
      [["occurrence", head.length ? "head" : "base", [0, 0, 0], [100, 60, 8], undefined]]);
    assert.equal(found.regions[0].id, `${REGION_VERSION}.0.${found.regions[0].side}.0`);
  }
  for (const category of ["metadata_changed", "hierarchy_changed", "quantity_changed"])
    assert.deepEqual(changeRegions(made, report(category), 0), { regions: [], omitted: 0, limits: [] });
});

test("a moved part is shown whole even where its shape has marks", () => {
  const made = scene([patch(corner(0)), patch(corner(0))]);
  assert.deepEqual(changeRegions(made, report("position_modified"), 0).regions.map((r) => r.evidence), ["occurrence", "occurrence"]);
});

test("repeated occurrences of one mesh get its regions where each stands, in the frame of the old revision", () => {
  const mesh = patch(corner(2), corner(20));
  const turned = [0, -1, 0, 50, 1, 0, 0, 0, 0, 0, 1, 5]; // a quarter turn about z, then a shift
  const registration = [1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1, 0]; // the new file is 10 mm further along y
  const moved = turned.map((v, i) => (i === 7 ? v + 10 : v));
  const made = scene([mesh], [{ g: 0, m: AT }, { g: 0, m: turned }], [{ g: 0, m: moved }], registration);
  const found = changeRegions(made, report("geometry_modified", [0, 1], [0]), 0);
  const boxes = (name, occurrence) => side(found, name).filter((r) => r.occurrence === occurrence)
    .map((r) => [r.min, r.max].map(rounded)).sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1]);
  assert.deepEqual(boxes("base", 0), [[[2, 0, 0], [3, 1, 0]], [[20, 0, 0], [21, 1, 0]]]);
  assert.deepEqual(boxes("base", 1), [[[49, 2, 5], [50, 3, 5]], [[49, 20, 5], [50, 21, 5]]]);
  assert.deepEqual(boxes("head", 0), boxes("base", 1));
  assert.equal(new Set(found.regions.map((r) => r.id)).size, 6);
});

test("marks join where they touch and stay apart where they do not, at any scale", () => {
  for (const scale of [1e-3, 1, 1e3]) {
    // Two triangles that share a side, one a hair away from them, and one far off on the same part.
    const triangles = [corner(0), [[1, 0, 0], [1, 1, 0], [0, 1, 0]], corner(1.1), corner(100)];
    const mesh = patch(...triangles.map((t) => t.map((p) => p.map((v) => v * scale))));
    const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
    const spans = found.regions.map((r) => rounded([r.min[0] / scale, r.max[0] / scale])).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(spans, [[0, 1], [1.1, 2.1], [100, 101]], "scale " + scale);
  }
});

test("a finite distant plane finds the same connected patches as one near zero", () => {
  const plane = [
    [[0, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[0, 0, 1], [0, 1, 0], [0, 1, 1]],
    [[0, 3, 0], [0, 4, 0], [0, 3, 1]],
  ];
  for (const offset of [0, 1e15, -1e15]) {
    const mesh = patch(...plane.map((triangle) => triangle.map(([x, y, z]) => [x + offset, y, z])));
    const x = mesh.positions[0];
    const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
    assert.deepEqual(found.regions.map((r) => [r.min, r.max, r.area]),
      [[[x, 0, 0], [x, 1, 1], 1], [[x, 3, 0], [x, 4, 1], 0.5]]);
    assert.deepEqual(found.regions.map((r) => r.id),
      [0, 1].map((n) => `${REGION_VERSION}.0.base.0.${n}`));
  }
});

test("cut coordinates on a distant plane stay on the plane", () => {
  const mesh = patch([[1e15, 0, 0], [1e15, 1, 0], [1e15, 0, 1]]);
  const x = mesh.positions[0];
  mesh.changedCuts = new Float32Array([0, 1, 0.83, 0.1, 0.17, 0.71, 0.13, 0.24]);
  const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
  assert.equal(found.regions.length, 1);
  assert.equal(found.regions[0].min[0], x);
  assert.equal(found.regions[0].max[0], x);
  assert.ok(found.regions[0].area > 0);
  assert.deepEqual(found.limits, ["sampled"]);
});

test("a sliver that reaches from one patch to another does not join them", () => {
  const mesh = patch(corner(0), [[1, 0, 0], [100, 0, 0], [50, 1e-5, 0]], corner(100));
  const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
  assert.deepEqual(found.regions.map((r) => [r.min[0], r.max[0]]).sort((a, b) => a[0] - b[0]), [[0, 1], [100, 101]]);
});

test("a long triangle stays in its patch where the part is small enough for it to show", () => {
  const strip = [[1, 0, 0], [101, 0, 0], [101, 0.2, 0]];
  const found = changeRegions(scene([patch(corner(0), strip)]), report("geometry_modified", [0], []), 0);
  assert.deepEqual(found.regions.map((r) => rounded([r.min[0], r.max[0]])), [[0, 101]]);
});

test("a narrow band of marks is listed with its whole area beside other marks", () => {
  const band = [[[0, 0, 0], [1000, 0, 0], [1000, 0.2, 0]], [[0, 0, 0], [1000, 0.2, 0], [0, 0.2, 0]]];
  const found = changeRegions(scene([patch(...band, corner(500, 300, 10))]), report("geometry_modified", [0], []), 0);
  assert.deepEqual(found.regions.map((r) => [rounded(r.max), rounded([r.area])[0]]), [[[1000, 0.2, 0], 200], [[510, 310, 0], 50]]);
});

test("patches that mirror each other through a point have ids of their own", () => {
  const triangle = corner(10).map(([x, y]) => [x, y, 5]);
  const mesh = patch(triangle, triangle.map((p) => p.map((v) => -v)));
  const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
  assert.deepEqual(found.regions.map((r) => r.id), [0, 1].map((n) => `${REGION_VERSION}.0.base.0.${n}`));
});

test("marks have a place only on a part whose shape is known to differ", () => {
  const found = changeRegions(scene([patch(corner(0)), patch(corner(0))]), report("geometry_inconclusive"), 0);
  assert.deepEqual([found.regions.map((r) => r.evidence), found.limits], [["occurrence", "occurrence"], []]);
});

test("says what the marks may miss", () => {
  const made = scene([patch(corner(0)), { ...patch(corner(0)), changedFaces: undefined }]);
  made.head[0].undrawn = 2;
  const found = changeRegions(made, report("geometry_modified", [0], [0], "exact"), 0);
  assert.deepEqual(found.limits, ["sampled", "undrawn"]);
  assert.deepEqual(found.regions.map((r) => [r.side, r.evidence]), [["head", "occurrence"], ["base", "marked"]]);
});

test("a side whose marks cover nothing has no region", () => {
  const made = scene([{ ...patch(corner(0)), changedFaces: new Uint8Array(1) }, patch(corner(0))]);
  assert.deepEqual(changeRegions(made, report("geometry_modified"), 0).regions.map((r) => r.side), ["head"]);
});

test("empty marked evidence still declares sampled coverage", () => {
  const mesh = { ...patch(corner(0)), changedFaces: new Uint8Array(1) };
  assert.deepEqual(changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0),
    { regions: [], omitted: 0, limits: ["sampled"] });
});

test("lists the largest regions of many and counts the rest", () => {
  const mesh = patch(...Array.from({ length: 500 }, (_, i) => corner(3 * i, 0, i === 321 ? 2 : 1)));
  const occurrences = (n) => Array.from({ length: n }, () => ({ g: 0, m: AT }));
  const one = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
  assert.deepEqual([one.regions.length, one.omitted], [64, 436]);
  assert.equal(one.regions[0].area, 2);
  const many = changeRegions(scene([mesh], occurrences(100)), report("geometry_modified", Array.from({ length: 100 }, (_, i) => i), []), 0);
  // 36 occurrences are not looked at, 436 patches of each other one are not kept, and 64 regions are listed.
  assert.deepEqual([many.regions.length, many.omitted], [64, 36 + 64 * 436 + 63 * 64]);
});

// The same triangle over and over.
function stacked(triangles) {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const index = Uint32Array.from({ length: 3 * triangles }, (_, i) => i % 3);
  return { positions, index, changedFaces: new Uint8Array(triangles).fill(1) };
}

test("shows the whole part when the marks of a change are too many to group", () => {
  const found = changeRegions(scene([stacked(100_001)]), report("geometry_modified", [0], []), 0);
  assert.deepEqual(found.limits, ["too_many_marks"]);
  assert.deepEqual(found.regions.map((r) => [r.evidence, r.max]), [["occurrence", [1, 1, 0]]]);
  const both = changeRegions(scene([stacked(60_000), stacked(60_000)]), report("geometry_modified"), 0);
  assert.deepEqual(both.regions.map((r) => [r.side, r.evidence]), [["head", "occurrence"], ["base", "marked"]]);
});

test("groups many triangles at one place without comparing each with all others", () => {
  const start = performance.now();
  assert.equal(changeRegions(scene([stacked(10_000)]), report("geometry_modified", [0], []), 0).regions.length, 1);
  assert.ok(performance.now() - start < 2_000);
});

test("stops placing large occurrences, on both sides alike, and counts the rest", () => {
  const mesh = { positions: new Float32Array(3_000_000).fill(1), index: new Uint32Array(3) };
  const ten = Array.from({ length: 10 }, () => ({ g: 0, m: AT }));
  const found = changeRegions(scene([mesh], ten, ten), report("position_modified", [...ten.keys()], [...ten.keys()]), 0);
  assert.deepEqual(found.regions.map((r) => r.side + r.occurrence), ["base0", "head0", "base1", "head1"]);
  assert.equal(found.omitted, 16);
});

test("an oversized occurrence is omitted before reading vertices; a small one still fits", () => {
  const mesh = { positions: new Float32Array(3 * 4_000_001), index: new Uint32Array(3) };
  const small = patch(corner(0));
  const read = Vector3.prototype.fromArray;
  let reads = 0;
  Vector3.prototype.fromArray = function (...args) {
    reads++;
    return read.apply(this, args);
  };
  try {
    const found = changeRegions(scene([mesh, small]), report("position_modified"), 0);
    assert.deepEqual(found.regions.map((r) => r.side), ["head"]);
    assert.equal(found.omitted, 1);
    assert.equal(reads, 3);
  } finally {
    Vector3.prototype.fromArray = read;
  }
});

test("cuts and masks stop acquisition before overflowing the region budget", () => {
  const bounded = (length, value, limit) => {
    let reads = 0;
    return new Proxy({ length }, { get(target, key) {
      if (key === "length") return target.length;
      assert.ok(++reads <= limit, "read beyond the acquisition cap");
      return value(Number(key));
    } });
  };
  const base = stacked(1);
  const tooManyFaces = { ...base, changedFaces: bounded(100_002, () => 1, 100_001) };
  const tooManyCuts = { ...base, changedCuts: bounded(100_002 * CUT, (i) => i % CUT === 1 ? 1 : 0, 2 * 100_001) };
  const oversizedSparse = { ...base, changedFaces: bounded(4_000_001, () => 0, 0) };
  for (const mesh of [tooManyFaces, tooManyCuts, oversizedSparse]) {
    const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
    assert.deepEqual(found.limits, ["too_many_marks"]);
    assert.deepEqual(found.regions.map((r) => r.evidence), ["occurrence"]);
  }
});

test("the budget includes the scale scan and leaves out unfitted patches", () => {
  const source = patch(corner(0), corner(100));
  const mesh = { ...source, positions: new Float32Array(3 * 3_999_995) };
  mesh.positions.set(source.positions);
  const found = changeRegions(scene([mesh]), report("geometry_modified", [0], []), 0);
  assert.deepEqual(found.limits, ["sampled"]);
  assert.equal(found.regions.length, 1);
  assert.equal(found.omitted, 1);
});

test("a compared pair gives the same regions again and from a shared review, and stays as it was", async () => {
  const stl = (name, mesh) => {
    const lines = [];
    for (let i = 0; i < mesh.positions.length; i += 9)
      lines.push("facet normal 0 0 0\nouter loop", ...[0, 3, 6].map((k) => "vertex " + mesh.positions.slice(i + k, i + k + 3).join(" ")), "endloop\nendfacet");
    return { name, bytes: new TextEncoder().encode(`solid plate\n${lines.join("\n")}\nendsolid plate\n`) };
  };
  const { report: compared, scene: made } = await compare(
    stl("old.stl", plate([15, 15])), stl("new.stl", plate([15, 15], [70, 25], [45, 45])), freshWhenFull(occt), defaults);
  outlined(made);
  const change = compared.changes.findIndex((c) => c.category === "geometry_modified");
  const packed = () => pack({
    made: { by: "site", app: "0", at: "2026-01-01T00:00Z" }, title: "", files: { old: "old.stl", new: "new.stl" },
    formats: ["stl", "stl"], settings: defaults, notes: [], report: compared, scene: made,
  });
  const before = packed();
  const found = changeRegions(made, compared, change);
  assert.equal(found.regions.length, 6);
  assert.deepEqual(packed(), before);
  assert.deepEqual(changeRegions(made, compared, change), found);
  const shared = open(before);
  assert.deepEqual(changeRegions(shared.scene, shared.report, change), found);
});
