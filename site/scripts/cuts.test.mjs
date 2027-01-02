import test from "node:test";
import assert from "node:assert/strict";
import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Line3, Path, Shape, SphereGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { surfaces as measured } from "../src/formats/surface.ts";
import { cut, NEAR, outlined } from "../src/formats/cuts.ts";
import { CUT } from "../src/lib/packed.ts";
import { geometriesOf } from "../src/components/studio/builtGeometry.ts";
import { markedGeometry } from "../src/lib/marks.ts";

// Marks both parts exactly after measuring them, as the page does.
const exact = (a, b) => outlined({ meshes: [a, b], base: [{ g: 0 }], pairs: [[0, 0]] });
const surfaces = (tolerance, count) => {
  const check = measured(tolerance, count);
  return (a, b, ...rest) => {
    const found = check(a, b, ...rest);
    exact(a, b);
    return found;
  };
};

// A 100 x 60 x 8 plate whose flat faces are as few triangles as possible, with 8 mm holes.
function plate(...holes) {
  const shape = new Shape([[0, 0], [100, 0], [100, 60], [0, 60]].map(([x, y]) => new Vector3(x, y, 0)));
  for (const [x, y] of holes) shape.holes.push(new Path().absarc(x, y, 4, 0, 2 * Math.PI, true));
  return part(new ExtrudeGeometry(shape, { depth: 8, bevelEnabled: false, curveSegments: 40 }));
}
const part = (geometry) => {
  const positions = new Float32Array(geometry.getAttribute("position").array);
  const index = geometry.index ? new Uint32Array(geometry.index.array) : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  return { name: "", node: "", path: [], positions, index };
};
function drawn(mesh) {
  const source = new BufferGeometry();
  source.setAttribute("position", new BufferAttribute(mesh.positions, 3));
  source.setIndex(new BufferAttribute(mesh.index, 1));
  source.computeVertexNormals();
  const { geometry, hot } = markedGeometry(source, mesh);
  return [...hot].map((marked, i) => ({
    marked: !!marked,
    corners: [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(geometry.getAttribute("position"), 3 * i + k)),
    normal: new Vector3().fromBufferAttribute(geometry.getAttribute("normal"), 3 * i),
  }));
}
const area = (list) => list.reduce((sum, { corners: [a, b, c] }) => sum + b.clone().sub(a).cross(c.clone().sub(a)).length() / 2, 0);
const marked = (mesh) => drawn(mesh).filter((t) => t.marked);
const circle = Math.PI * 16;

test("a new hole marks its outline on the old face, and all of its wall", () => {
  const before = plate([15, 15]), after = plate([15, 15], [70, 25]);
  assert.ok(surfaces(0.15, 1)(before, after, [0, 0, 0], false, false));
  const old = marked(before);
  assert.ok(Math.abs(area(old) - 2 * circle) < 0.02 * circle, "marked " + area(old));
  for (const { corners } of old) for (const p of corners) assert.ok(Math.hypot(p.x - 70, p.y - 25) < 4.01);
  const wall = marked(after);
  assert.ok(Math.abs(area(wall) - 8 * Math.PI * 8) < 1, "marked " + area(wall));
  // and the same for a hole that was filled
  const [open, filled] = [plate([15, 15], [70, 25]), plate([15, 15])];
  surfaces(0.15, 1)(open, filled, [0, 0, 0], false, false);
  assert.ok(Math.abs(area(marked(filled)) - 2 * circle) < 0.02 * circle);
});

test("many new holes, as in a circuit board, mark only their outlines on the old face", () => {
  const holes = Array.from({ length: 24 }, (_, i) => [10 + 10 * (i % 8), 15 + 15 * Math.floor(i / 8)]);
  const before = plate(), after = plate(...holes);
  assert.ok(surfaces(0.15, 1)(before, after, [0, 0, 0]));
  const found = area(marked(before));
  assert.ok(Math.abs(found - 2 * holes.length * circle) < 0.02 * holes.length * circle, "marked " + found);
});

test("new holes in a sheet thinner than the threshold are marked in full", () => {
  const thin = (mesh) => {
    for (let i = 2; i < mesh.positions.length; i += 3) mesh.positions[i] /= 200; // 0.04 mm, as a copper layer
    return mesh;
  };
  const before = thin(plate([15, 15])), after = thin(plate([15, 15], [40, 20], [70, 25], [55, 45]));
  surfaces(0.15, 1)(before, after, [0, 0, 0]);
  const old = marked(before);
  assert.ok(Math.abs(area(old) - 6 * circle) < 0.02 * 6 * circle, "marked " + area(old));
  for (const { corners } of old) for (const p of corners) assert.ok([[40, 20], [70, 25], [55, 45]].some(([x, y]) => Math.hypot(p.x - x, p.y - y) < 4.01));
});

test("a piece that only touches a change is not marked along with it", () => {
  // The lower face went up by less than the threshold, so the old outline of the new hole is not quite on it.
  const thinner = (mesh) => {
    for (let i = 2; i < mesh.positions.length; i += 3) if (mesh.positions[i] === 0) mesh.positions[i] = 0.05;
    return mesh;
  };
  const before = plate([15, 15], [22, 40]), after = thinner(plate([15, 15.6], [22, 40], [70, 25]));
  surfaces(0.15, 1)(before, after, [0, 0, 0], false, false);
  for (const mesh of [before, after]) for (const { corners, normal } of marked(mesh)) {
    if (Math.abs(normal.z) < 0.9) continue;
    for (const p of corners) assert.ok([[15, 15], [15, 15.6], [70, 25]].some(([x, y]) => Math.hypot(p.x - x, p.y - y) < 4.4), `${p.x}, ${p.y}`);
  }
  assert.ok(area(marked(before)) > 1.9 * circle);
});

test("a large face stays clean when there are too many edges to cut along", () => {
  const before = plate([15, 15]), after = plate([15, 15], [70, 25]);
  const { index } = after, extra = 14000; // tiny triangles that differ, away from the face
  const positions = new Float32Array(after.positions.length + 9 * extra);
  positions.set(after.positions);
  for (let i = 0; i < extra; i++) for (let c = 0; c < 3; c++)
    positions.set([i % 100 + 0.01 * (c === 1), Math.floor(i / 100) * 0.4 + 0.01 * (c === 2), 40], after.positions.length + 9 * i + 3 * c);
  const all = Uint32Array.from({ length: index.length + 3 * extra }, (_, i) => i < index.length ? index[i] : after.positions.length / 3 + i - index.length);
  Object.assign(after, { positions, index: all });
  surfaces(0.15, 1)(before, after, [0, 0, 0], false, false);
  const old = area(marked(before).filter((t) => Math.abs(t.normal.z) > 0.9));
  assert.ok(old > 1.8 * circle && old < 2.4 * circle, "marked " + old);
});

test("cutting a mesh keeps its shape, its shading and its surface closed", () => {
  const before = plate([15, 15]);
  const whole = drawn({ ...before, changedFaces: new Uint8Array(before.index.length / 3) });
  surfaces(0.15, 1)(before, plate([15, 15], [70, 25]), [0, 0, 0], false, false);
  assert.ok(before.changedCuts.length);
  const pieces = drawn(before);
  assert.ok(Math.abs(area(pieces) - area(whole)) < 0.01);
  const sides = new Map();
  const key = (p) => p.toArray().map((x) => Math.round(x * 1e3)).join();
  for (const { corners, normal } of pieces) {
    assert.ok(Math.abs(normal.length() - 1) < 1e-3);
    const [a, b, c] = corners.map(key);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      sides.set(from + "/" + to, (sides.get(from + "/" + to) ?? 0) + 1);
      sides.set(to + "/" + from, (sides.get(to + "/" + from) ?? 0) - 1);
    }
  }
  assert.deepEqual([...sides].filter(([, n]) => n !== 0), []);
});

test("a small change is found on a much larger face", () => {
  const sheet = (hole) => {
    const shape = new Shape([[0, 0], [900, 0], [900, 500], [0, 500]].map(([x, y]) => new Vector3(x, y, 0)));
    if (hole) shape.holes.push(new Path().absarc(610, 170, 1.5, 0, 2 * Math.PI, true));
    return part(new ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false, curveSegments: 24 }));
  };
  const before = sheet(false);
  surfaces(0.15, 1)(before, sheet(true), [0, 0, 0], false, false);
  const size = area(marked(before));
  assert.ok(Math.abs(size - 2 * Math.PI * 1.5 ** 2) < 0.2, "marked " + size);
});

test("a face that moved is marked in full, the faces beside it only where they changed", () => {
  const before = part(new BoxGeometry(40, 40, 10).translate(0, 0, 5)), after = part(new BoxGeometry(40, 40, 12).translate(0, 0, 6));
  surfaces(0.15, 1)(before, after, [0, 0, 0], false, false);
  const top = (list) => list.filter((t) => t.normal.z > 0.9), beside = (list) => list.filter((t) => Math.abs(t.normal.z) < 0.1);
  assert.ok(Math.abs(area(top(marked(after))) - 1600) < 0.01);
  assert.ok(Math.abs(area(beside(marked(after))) - 4 * 40 * 2) < 0.01, "marked " + area(beside(marked(after))));
  assert.ok(marked(after).every((t) => t.normal.z > -0.5));
});

test("holes of any size and place are marked at their true size", () => {
  let seed = 11;
  const random = (low, high) => low + ((seed = (seed * 16807) % 2147483647) / 2147483647) * (high - low);
  for (let i = 0; i < 16; i++) {
    const [width, height, depth, r] = [random(60, 560), random(40, 340), random(1, 21), random(0.8, 9)];
    const segments = [8, 16, 40][i % 3];
    const holes = [];
    while (holes.length < 2 + (i % 3)) {
      const hole = [random(r + 1, width - r - 1), random(r + 1, height - r - 1)];
      if (holes.every(([x, y]) => Math.hypot(hole[0] - x, hole[1] - y) > 2 * r + 1)) holes.push(hole);
    }
    const sheet = (list) => {
      const shape = new Shape([[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => new Vector3(x, y, 0)));
      for (const [x, y] of list) shape.holes.push(new Path().absarc(x, y, r, 0, 2 * Math.PI, true));
      return part(new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: segments }));
    };
    const before = sheet(holes.slice(0, 1));
    surfaces(0.15, 1)(before, sheet(holes), [0, 0, 0], false, false);
    const expected = (holes.length - 1) * 2 * segments * 2 * r * r * Math.sin(Math.PI / segments) / 2;
    const ratio = area(marked(before)) / expected;
    assert.ok(ratio > 0.97 && ratio < 1.03, `plate ${i}: ${ratio}`);
  }
});

test("a change that no edge outlines is marked in full, not missed", () => {
  // A square hole turned about its centre: the old and new walls cross where neither has an edge.
  const square = (turn) => {
    const shape = new Shape([[0, 0], [100, 0], [100, 60], [0, 60]].map(([x, y]) => new Vector3(x, y, 0)));
    shape.holes.push(new Path([0, 3, 2, 1].map((i) => {
      const angle = turn + (i * Math.PI) / 2;
      return new Vector3(50 + 12 * Math.cos(angle), 30 + 12 * Math.sin(angle), 0);
    })));
    return part(new ExtrudeGeometry(shape, { depth: 8, bevelEnabled: false }));
  };
  const before = square(0.3), after = square(0.9);
  surfaces(0.15, 1)(before, after, [0, 0, 0], false, false);
  for (const mesh of [before, after]) {
    const walls = drawn(mesh).filter((t) => t.corners.every((p) => Math.hypot(p.x - 50, p.y - 30) < 13) && Math.abs(t.normal.z) < 0.1);
    assert.ok(Math.abs(area(walls) - 4 * 12 * Math.SQRT2 * 8) < 0.01);
    assert.ok(walls.every((t) => t.marked));
  }
});

test("a notch in a side is found where its first faces hardly differ", () => {
  const arc = Array.from({ length: 41 }, (_, i) => [100 - 3 * Math.sin((i * Math.PI) / 40), 27 + 3 * (1 - Math.cos((i * Math.PI) / 40))]);
  const bar = (...side) => part(new ExtrudeGeometry(
    new Shape([[0, 0], [100, 0], ...side, [100, 60], [0, 60]].map(([x, y]) => new Vector3(x, y, 0))), { depth: 8, bevelEnabled: false }));
  const before = bar();
  surfaces(0.15, 1)(before, bar(...arc), [0, 0, 0], false, false);
  const side = area(marked(before).filter((t) => t.corners.every((p) => p.x > 99.99)));
  assert.ok(side > 6 * 8 * 0.98 && side < 6 * 8 * 1.15, "marked " + side);
});

test("a curved face that changed is marked in full", () => {
  const rod = (r) => part(new CylinderGeometry(r, r, 60, 48));
  const before = rod(10), after = rod(10.5);
  surfaces(0.15, 1)(before, after, [0, 0, 0], false, false);
  for (const mesh of [before, after]) assert.ok(drawn(mesh).filter((t) => Math.abs(t.normal.y) < 0.1).every((t) => t.marked));
});

test("revisions that did not change have no marks", () => {
  const before = plate([15, 15]), after = plate([15, 15]);
  assert.equal(surfaces(0.15, 1)(before, after, [0, 0, 0], false, false), undefined);
  assert.ok(!before.changedFaces && !before.changedCuts && !after.changedFaces && !after.changedCuts);
});

test("many edited parts share one limit on cutting", () => {
  const compare = surfaces(0.15, 5000);
  let rows = 0;
  for (let i = 0; i < 1500; i++) {
    const before = part(new BoxGeometry(100, 60, 8)), after = part(new BoxGeometry(100, 60, 8 + (i % 7)));
    const found = compare(before, after, [0, 0, 0], false, false);
    assert.equal(!!found, i % 7 > 0);
    if (found) assert.ok(after.changedFaces.some(Boolean));
    rows += ((before.changedCuts?.length ?? 0) + (after.changedCuts?.length ?? 0)) / CUT;
  }
  assert.ok(rows > 0 && rows < 100000, "pieces " + rows);
});

test("a block that is set on a plate is marked, and the plate below it stays gray", () => {
  const merge = (a, b) => ({ ...a, positions: Float32Array.from([...a.positions, ...b.positions]), index: Uint32Array.from([...a.index, ...b.index.map((i) => i + a.positions.length / 3)]) });
  const before = plate(), after = merge(plate(), part(new BoxGeometry(6, 6, 6).translate(30, 30, 11)));
  assert.ok(surfaces(0.15, 1)(before, after, [0, 0, 0], false, false));
  const pair = (...meshes) => geometriesOf({ meshes, pairs: [[0, 0]], base: [{ g: 0 }], head: [{ g: 1 }] });
  const [old, now] = pair(before, after).map(({ mesh, marked }) => ({ marked, gray: mesh.groups[0].count / 3, orange: mesh.groups[1].count / 3 }));
  assert.deepEqual(old, { marked: true, gray: before.index.length / 3, orange: 0 });
  assert.deepEqual([now.marked, now.orange], [true, 10]); // all sides of the block but the one that lies on the plate
  // Only the corners of this cube are beyond the threshold, so no face is marked in either version: all of it is colored.
  const cubes = [20, 20.2].map((size) => part(new BoxGeometry(size, size, size)));
  assert.ok(surfaces(0.15, 1)(...cubes, [0, 0, 0], false, false));
  for (const cube of cubes) cube.changedFaces = cube.changedFaces.map(() => 0);
  assert.deepEqual(pair(...cubes).map(({ marked }) => marked), [false, false]);
});

test("exact marks are only computed when somebody asks, and once for both revisions", () => {
  const before = plate([15, 15]), after = plate([15, 15], [70, 25]);
  assert.ok(measured(0.15, 1)(before, after, [0, 0, 0], false, false));
  assert.ok(before.outline && !before.changedCuts && !after.changedCuts);
  assert.equal(before.outline(), before.outline());
  exact(before, after);
  assert.ok(before.changedCuts.length);
  assert.ok(structuredClone({ ...before, beyond: undefined })); // the page gets it from a worker
});

test("a change little deeper than the threshold is marked to its outline", () => {
  // A 100 x 60 x 8 block with a 20 x 20 pocket in its top, which is `deep` mm deep.
  const block = (deep) => {
    const ring = (x, y, w, d, z) => [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]];
    const band = (low, high) => low.map((p, i) => [p, low[(i + 1) % 4], high[(i + 1) % 4], high[i]]);
    const bottom = ring(0, 0, 100, 60, 0), top = ring(0, 0, 100, 60, 8);
    const rim = ring(40, 20, 20, 20, 8), floor = ring(40, 20, 20, 20, 8 - deep);
    const quads = [bottom.toReversed(), ...band(bottom, top), ...(deep ? [...band(top, rim), ...band(rim, floor), floor] : [top])];
    const corners = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
    return part(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(corners.flat()), 3)));
  };
  for (const deep of [0.2, 0.3, 0.44]) {
    const before = block(0), after = block(deep);
    assert.ok(surfaces(0.15, 1)(before, after, [0, 0, 0], false, false));
    assert.ok(Math.abs(area(marked(before)) - 400) < 1, deep + " mm marks " + area(marked(before)));
  }
});

test("a part with very many tiny triangles takes limited work, and the large face beside it is still cut", () => {
  // A ball 1 mm wide with 80,000 triangles far above the corner of a square, as when meters are read as mm
  const ball = part(new SphereGeometry(0.5, 200, 200).translate(0, 0, 10)), corners = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const positions = Float32Array.from([...corners.flatMap(([x, y]) => [x, y, 0]), ...ball.positions]);
  const index = Uint32Array.from([0, 1, 2, 0, 2, 3, ...ball.index.map((i) => i + 4)]);
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex(new BufferAttribute(index.slice(), 1));
  const tree = new MeshBVH(geometry, { indirect: true }), corner = (i) => new Vector3().fromArray(positions, 3 * index[i]);
  let looked = 0;
  const counted = { shapecast: ({ intersectsBounds, intersectsTriangle }) => tree.shapecast({
    intersectsBounds: (...args) => intersectsBounds(...args),
    intersectsTriangle: (...args) => {
      if (++looked > 20000000) throw new Error("The search beside the edges takes too long.");
      return intersectsTriangle(...args);
    },
  }) };
  const edges = Array.from({ length: 12000 }, (_, k) => new Line3(corner(18 * k + 6), corner(18 * k + 7)));
  const hole = [[60, 20], [80, 20], [80, 40], [60, 40]].map(([x, y]) => new Vector3(x, y, 0));
  edges.push(...hole.map((p, i) => new Line3(p, hole[(i + 1) % 4])));
  const away = (at) => at.z > 1 || (at.x > 60 && at.x < 80 && at.y > 20 && at.y < 40), faces = new Uint8Array(index.length / 3).fill(1);
  const allowance = { near: NEAR, tries: 16000000, pieces: 40000, halves: 40000, checks: 3000000 };
  const cuts = cut({ positions, index }, faces, edges, counted, away, 0.15, allowance, (at) => (away(at) ? 1 : -1));
  assert.ok(looked > NEAR / 4);
  const flat = drawn({ positions, index, changedFaces: faces, changedCuts: cuts }).filter((t) => t.marked && t.corners[0].z === 0);
  assert.ok(Math.abs(area(flat) - 400) < 0.01, String(area(flat)));
  assert.ok(faces.slice(2).every(Boolean));
});

test("a plate with hundreds of small holes keeps the mark of each one", () => {
  const sheet = (many) => {
    const shape = new Shape([[0, 0], [28, 0], [28, 28], [0, 28]].map(([x, y]) => new Vector3(x, y, 0)));
    for (let i = 0; i < many ** 2; i++) shape.holes.push(new Path().absarc(1 + 2 * (i % many), 1 + 2 * Math.floor(i / many), 0.5, 0, 2 * Math.PI, true));
    return part(new ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false, curveSegments: 12 }));
  };
  const before = sheet(0);
  assert.ok(surfaces(0.15, 1)(before, sheet(14), [0, 0, 0], false, false));
  const holes = new Map();
  for (const t of marked(before)) {
    const [x, y, z] = [0, 1, 2].map((k) => t.corners.reduce((sum, p) => sum + p.getComponent(k) / 3, 0)), hole = [x / 2, y / 2, z].map(Math.floor).join();
    holes.set(hole, (holes.get(hole) ?? 0) + area([t]));
  }
  assert.equal(holes.size, 2 * 14 ** 2);
  for (const [hole, size] of holes) assert.ok(size > 0.4 && size < 0.78, hole + " " + size);
});
