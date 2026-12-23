import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { ExtrudeGeometry, Path, Shape, Vector2 } from "three";
import { compare } from "../src/formats/compare.ts";
import { defaults } from "../src/formats/settings.ts";
import { facts } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

// Round parts as a CAD program exports them: the corners of the flat facets lie on the curve, and
// no facet is further from it than the deviation.
const turn = (radius, deviation) => Math.max(6, Math.ceil(Math.PI / Math.acos(1 - deviation / radius)));
const at = (r, i, n, z, x = 0) => [x + r * Math.cos((2 * Math.PI * (i % n)) / n + 0.1), r * Math.sin((2 * Math.PI * (i % n)) / n + 0.1), z];
// A disc or, with a bore, a ring. The bore can be off the centre.
const tube = (outer, bore, height, deviation, off = 0) => {
  const [n, m] = [turn(outer, deviation), turn(bore, deviation)], list = [];
  const [out, inner] = [(i, z) => at(outer, i, n, z), (i, z) => at(bore, i, m, z, off)];
  for (let i = 0; i < n; i++) list.push([out(i, 0), out(i + 1, 0), out(i + 1, height)], [out(i, 0), out(i + 1, height), out(i, height)]);
  for (let i = 0; i < m; i++) list.push([inner(i, 0), inner(i + 1, height), inner(i + 1, 0)], [inner(i, 0), inner(i, height), inner(i + 1, height)]);
  for (let i = 0, j = 0; i < n || j < m; ) {
    if (j === m || (i < n && (i + 1) / n <= (j + 1) / m)) list.push([out(i, height), out(i + 1, height), inner(j, height)], [out(i + 1, 0), out(i, 0), inner(j, 0)]), i++;
    else list.push([out(i, height), inner(j + 1, height), inner(j, height)], [out(i, 0), inner(j, 0), inner(j + 1, 0)]), j++;
  }
  return list;
};
// A ball, or a ball that is flat on one side when it is cut at a height.
const ball = (radius, deviation, cut = -radius) => {
  const n = turn(radius, deviation / 2), low = Math.asin(cut / radius), rows = Math.ceil((n * (Math.PI / 2 - low)) / (2 * Math.PI)), list = [];
  const ring = (k) => low + ((Math.PI / 2 - low) * k) / rows, point = (k, i) => at(radius * Math.cos(ring(k)), i, n, radius * Math.sin(ring(k)));
  for (let k = 0; k < rows; k++) for (let i = 0; i < n; i++) {
    if (k > 0 || cut > -radius) list.push([point(k, i), point(k, i + 1), point(k + 1, i + 1)]);
    if (k < rows - 1) list.push([point(k, i), point(k + 1, i + 1), point(k + 1, i)]);
  }
  if (cut > -radius) for (let i = 0; i < n; i++) list.push([[0, 0, cut], point(0, i + 1), point(0, i)]);
  return list;
};
// An outline that sees its first corner from everywhere, as a bar of the given length.
const bar = (outline, length) => outline.flatMap((a, i) => {
  const b = outline[(i + 1) % outline.length], o = outline[0], up = ([x, y], z) => [x, y, z];
  return [[up(a, 0), up(b, 0), up(b, length)], [up(a, 0), up(b, length), up(a, length)],
    ...(i && i < outline.length - 1 ? [[up(o, length), up(a, length), up(b, length)], [up(o, 0), up(b, 0), up(a, 0)]] : [])];
});
const arc = (radius, from, to, deviation) => {
  const n = Math.ceil(((to - from) / (2 * Math.PI)) * turn(radius, deviation));
  return Array.from({ length: n + 1 }, (_, i) => [radius * Math.cos(from + ((to - from) * i) / n), radius * Math.sin(from + ((to - from) * i) / n)]);
};
// A shaft with a flat at this distance from its axis, and a block with one round end.
const flatted = (radius, flat, deviation) => bar(arc(radius, Math.acos(flat / radius), 2 * Math.PI - Math.acos(flat / radius), deviation), 40);
const rounded = (deviation) => bar([[-60, 20], [-60, -20], ...arc(20, -Math.PI / 2, Math.PI / 2, deviation)], 10);
const prism = (shape, depth) => {
  const p = new ExtrudeGeometry(shape, { depth, bevelEnabled: false }).getAttribute("position").array;
  return Array.from({ length: p.length / 9 }, (_, t) => [0, 1, 2].map((k) => [...p.slice(9 * t + 3 * k, 9 * t + 3 * k + 3)]));
};
const shapes = {
  spacer: (d, edit = 0, off = 0) => tube(4, 1.7 + edit, 6, d, off),
  "small bushing": (d, edit = 0, off = 0) => tube(2.5, 1.2 + edit, 3, d, off),
  ring: (d, edit = 0, off = 0) => tube(20, 18 + edit, 3, d, off),
  "300 mm ring": (d, edit = 0, off = 0) => tube(150, 100 + edit, 10, d, off),
  ball: (d, edit = 0) => ball(8 + edit, d),
  "flat ball": (d, edit = 0) => ball(8 + edit, d, -3),
};
const stl = (triangles, scale = 1) => {
  const view = new DataView(new ArrayBuffer(84 + 50 * triangles.length));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((t, i) => t.flat().forEach((v, k) => view.setFloat32(96 + 50 * i + 4 * k, v * scale, true)));
  return { name: "part.stl", bytes: new Uint8Array(view.buffer) };
};
const obj = (bodies) => {
  let first = 1;
  return { name: "parts.obj", bytes: strToU8(Object.entries(bodies).map(([name, triangles], i) => `o ${name}\n` + triangles.map((t) =>
    t.map(([x, y, z]) => `v ${x + 400 * i} ${y} ${z}\n`).join("") + `f ${first++} ${first++} ${first++}\n`).join("")).join("")) };
};
const run = async (a, b, settings) => {
  const { changes, remarks = [] } = (await compare(a, b, () => {}, { ...defaults, ...settings })).report;
  return { changes, text: remarks.map((r) => r.text).join(" "), differs: remarks.some((r) => r.differs) };
};
const peak = ({ changes }) => changes[0]?.evidence?.max_sample_mm;

test("another export of a round part is not a change", async () => {
  for (const [name, shape] of Object.entries(shapes)) {
    for (const [from, to] of [[0.1, 0.02], [0.02, 0.1], [0.1, 0.05]]) {
      const found = await run(stl(shape(from)), stl(shape(to)));
      assert.deepEqual(found.changes, [], `${name} ${from} ${to}`);
      assert.match(found.text, /^The surfaces differ by up to 0\.\d+ mm, too little .* That can be a small edit or another export of the same shape\./, name);
      assert.ok(found.differs && +/up to ([\d.]+)/.exec(found.text)[1] <= 0.12, found.text);
    }
  }
});

test("a small edit of a round part is found, also with another export", async () => {
  for (const [name, shape] of Object.entries(shapes)) {
    for (const [from, to] of [[0.05, 0.05], [0.1, 0.02]]) {
      for (const edit of [0.05, 0.1, -0.1]) { // 0.1 makes a hole 0.2 mm larger
        const found = await run(stl(shape(from)), stl(shape(to, edit)));
        const said = peak(found) ?? +/up to ([\d.]+)/.exec(found.text)?.[1];
        assert.ok(said >= 0.9 * Math.abs(edit), `${name} ${from} ${to} ${edit}: ${said}`);
        // An edit that is no larger than the facets cut can also be another export. It is named in any case.
        if (Math.abs(edit) > from) assert.doesNotMatch(found.text, /another export/, `${name} ${from} ${to} ${edit}`);
      }
      assert.ok(peak(await run(stl(shape(from)), stl(shape(to, 0.2)))) > 0.15);
      if (/ring|spacer|bushing/.test(name)) assert.ok(peak(await run(stl(shape(from)), stl(shape(to, 0, 0.2)))) > 0.15);
    }
  }
  // The issue's own hole: 3.4 mm to 3.5 and to 3.6 mm.
  for (const edit of [0.05, 0.1]) assert.ok(peak(await run(stl(shapes.spacer(0.05)), stl(shapes.spacer(0.01, edit)))) >= edit - 0.001);
});

test("a very coarse export is not called a change, and not the same either", async () => {
  const ring = shapes["300 mm ring"];
  for (const [from, to] of [[0.4, 0.02], [0.02, 0.4]]) {
    const { report, scene } = await compare(stl(ring(from)), stl(ring(to)), () => {});
    assert.deepEqual(report.changes.map((c) => c.category), ["geometry_inconclusive"]);
    assert.ok(report.changes[0].evidence.max_sample_mm > 0.3);
    const [said] = facts(changeRows(report, scene)[0]).slice(-1);
    assert.match(said.text, /^The shape may be the same or changed\. .* another export of the same shape\. .* export both revisions with the same settings\.$/);
    // An edit next to it is one, whatever the export.
    const edited = await run(stl(ring(from)), stl(ring(to, 0.5)));
    assert.deepEqual(edited.changes.map((c) => c.category), ["geometry_modified"]);
  }
});

test("another export of a round part that is cut after it got its facets is not a change", async () => {
  // Half a ring as OpenSCAD makes it: the cut goes through the facets, so its corners are not on the circles.
  const arch = (n, bore, low = 1) => {
    const above = (r) => {
      const all = Array.from({ length: n }, (_, i) => at(r, i, n, 0));
      const cut = all.flatMap((a, i) => {
        const b = all[(i + 1) % n], k = (low - a[1]) / (b[1] - a[1]);
        return [...(a[1] >= low ? [a] : []), ...(k > 0 && k < 1 ? [[a[0] + k * (b[0] - a[0]), low]] : [])];
      });
      return cut.sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
    };
    const outline = [...above(6), ...above(bore).reverse()].map(([x, y]) => new Vector2(x, y));
    return prism(new Shape(outline), 12);
  };
  for (const [from, to] of [[24, 200], [200, 24], [24, 64]]) {
    const found = await run(stl(arch(from, 4.5)), stl(arch(to, 4.5)));
    assert.deepEqual([found.changes, found.differs], [[], true], `${from} ${to}`);
    const edited = await run(stl(arch(from, 4.5)), stl(arch(to, 4.7)));
    assert.deepEqual(edited.changes.map((c) => c.category), ["geometry_modified"], `${from} ${to}`);
  }
  // Of a very coarse facet the cut leaves a narrow piece, which is as far off as the whole one was.
  assert.deepEqual((await run(stl(arch(16, 4.5)), stl(arch(200, 4.5)))).changes, []);
});

test("a program that merged triangles did not edit the part", async () => {
  // Two of three corners of the bore then lie in the middle of facets, and not on the circle.
  const washer = (n, bore) => {
    const circle = (r, n) => Array.from({ length: n }, (_, i) => new Vector2(...at(r, i, n, 0)));
    const shape = new Shape(circle(20, 60));
    shape.holes.push(new Path(bore(circle(10, n))));
    return prism(shape, 2);
  };
  const merged = (all) => all.filter((_, i) => i % 2 === 0).map((p, i) => (i % 3 ? p.clone().lerp(all[2 * i + 1], 0.5) : p));
  for (const pair of [[240, 48], [48, 240]]) {
    const found = await run(...pair.map((n) => stl(washer(n, n === 48 ? merged : (all) => all))));
    assert.deepEqual([found.changes, found.differs], [[], true]);
  }
});

test("a part that got wider beside curves that stayed was not exported again", async () => {
  // Two of its sides meet at 22 degrees, like coarse facets that could cut as much as it grew.
  const block = (width) => {
    const shape = new Shape([[0, 0], [width, 0], [width, 20], [30, 45], [0, 45]].map((p) => new Vector2(...p)));
    for (const x of [7, 15, 23]) shape.holes.push(new Path(Array.from({ length: 32 }, (_, i) => new Vector2(...at(3, i, 32, 0, x)).add(new Vector2(0, 12)))));
    return prism(shape, 8);
  };
  const found = await run(stl(block(40)), stl(block(40.3).reverse()));
  assert.deepEqual(found.changes.map((c) => c.category), ["geometry_modified"]);
});

test("a flat that is cut deeper into a ball is an edit too", async () => {
  // A CAD program fills the flat with narrow triangles from rim to rim, no wider there than the facets beside them.
  const cut = (r, deviation, low) => {
    const all = ball(r, deviation, low), cap = all.filter((t) => t[0][0] === 0 && t[0][1] === 0 && t[0][2] === low), rim = cap.map((t) => t[2]), n = rim.length;
    const strip = [];
    for (let i = 0, j = n - 1; i + 1 < j; ) {
      strip.push([rim[i + 1], rim[i], rim[j]]);
      if (++i + 1 < j) strip.push([rim[j], rim[j - 1], rim[i]]), j--;
    }
    return [...all.filter((t) => !cap.includes(t)), ...strip];
  };
  for (const [r, low, deeper] of [[25, -20, 0.4], [10, -8, 0.2]])
    for (const deviation of [0.02, 0.05]) {
      const found = await run(stl(cut(r, deviation, low)), stl(cut(r, deviation, low + deeper)));
      assert.deepEqual(found.changes.map((c) => c.category), ["geometry_modified"], `${r} ${deviation}`);
    }
});

test("a flat that is cut deeper into a shaft is an edit, not one of its facets", async () => {
  for (const [from, to] of [[0.1, 0.1], [0.1, 0.02], [0.02, 0.1]])
    for (const deeper of [0.3, 0.8]) {
      const found = await run(stl(flatted(8, 6.5, from)), stl(flatted(8, 6.5 - deeper, to)));
      assert.deepEqual(found.changes.map((c) => c.category), ["geometry_modified"], `${from} ${to} ${deeper}`);
      assert.ok(Math.abs(peak(found) - deeper) < 0.01);
    }
  assert.deepEqual((await run(stl(flatted(8, 6.5, 0.1)), stl(flatted(8, 6.5, 0.02)))).changes, []);
});

test("an edit that is smaller than the facets is one when the file has the same triangles", async () => {
  // 0.08 mm deeper, where the facets cut the shaft 0.1 mm short
  const [before, after] = [flatted(8, 7.6, 0.1), flatted(8, 7.52, 0.1)];
  assert.equal(before.length, after.length);
  const found = await run(stl(before), stl(after));
  assert.ok(Math.abs((peak(found) ?? +/up to ([\d.]+)/.exec(found.text)?.[1]) - 0.08) < 0.005);
  assert.doesNotMatch(found.text, /another export/);
  // The same triangles in another order are the same part.
  assert.deepEqual(await run(stl(before), stl(before.toReversed())), { changes: [], text: "", differs: false });
});

test("other facets shift the centre of a part, but it did not move", async () => {
  for (const [from, to] of [[0.14, 0.01], [0.01, 0.14]]) {
    const found = await run(stl(rounded(from)), stl(rounded(to)));
    assert.deepEqual(found.changes, []);
    assert.match(found.text, /another export of the same shape/);
  }
  const moved = stl(rounded(0.05).map((t) => t.map(([x, y, z]) => [x + 0.1, y, z])));
  assert.deepEqual((await run(stl(rounded(0.05)), moved)).changes.map((c) => c.category), ["position_modified"]);
});

test("a hole through a thin sheet is an edit although every corner lies on the old sheet", async () => {
  // 0.2 mm thick: no corner and no middle of a triangle is further than that from the old surface.
  const sheet = (bore) => {
    const n = 24, z = 0.2, list = [], corner = [[-60, -60], [60, -60], [60, 60], [-60, 60]];
    if (!bore) for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) list.push([[...corner[a], z], [...corner[b], z], [...corner[c], z]], [[...corner[c], 0], [...corner[b], 0], [...corner[a], 0]]);
    for (let i = 0; i < 4; i++) {
      const [a, b] = [corner[i], corner[(i + 1) % 4]];
      list.push([[...a, 0], [...b, 0], [...b, z]], [[...a, 0], [...b, z], [...a, z]]);
      if (!bore) continue;
      const rim = (k, h) => { const w = (2 * Math.PI * (k - n / 2 - n / 8)) / n; return [bore * Math.cos(w), bore * Math.sin(w), h]; };
      list.push([[...a, z], [...b, z], rim((i + 1) * n / 4, z)], [[...b, 0], [...a, 0], rim((i + 1) * n / 4, 0)]);
      for (let k = i * n / 4; k < (i + 1) * n / 4; k++) list.push([[...a, z], rim(k + 1, z), rim(k, z)], [[...a, 0], rim(k, 0), rim(k + 1, 0)], [rim(k, 0), rim(k, z), rim(k + 1, z)], [rim(k, 0), rim(k + 1, z), rim(k + 1, 0)]);
    }
    return list;
  };
  assert.ok(peak(await run(stl(sheet(0)), stl(sheet(10)))) > 5);
});

test("each body of a file is judged on its own", async () => {
  const bodies = (d, edit = 0, height = 6) => obj({ spacer: shapes.spacer(d), post: tube(3, 1, height, d), ring: shapes.ring(d, edit) });
  const same = await run(bodies(0.1), bodies(0.02));
  assert.deepEqual(same.changes, []);
  assert.match(same.text, /another export of the same shape/);
  const one = await run(bodies(0.1), bodies(0.02, 0, 8));
  assert.deepEqual(one.changes.map((c) => c.name), ["post"]);
  assert.match(one.text, /^The surfaces of 2 other parts differ by up to 0\.\d+ mm, .* another export of the same shape/);
  assert.deepEqual((await run(bodies(0.1), bodies(0.02, 0.1))).changes.map((c) => c.name), ["ring"]);
});

test("a difference below the threshold is named beside a change of another part", async () => {
  const plate = (half) => bar([[-half, -20], [half, -20], [half, 20], [-half, 20]], 5);
  const found = await run(obj({ plate: plate(200), post: plate(5) }), obj({ plate: plate(200.07), post: plate(6) }));
  assert.deepEqual(found.changes.map((c) => c.name), ["post"]);
  assert.match(found.text, /^The surfaces of 1 other part differ by up to 0\.07 mm, too little/);
});

test("a STEP part that is hardly longer is not without changes", async () => {
  // The rail is 360 mm long, and 0.1 mm longer afterwards.
  const text = readFileSync(new URL("../../fixtures/controlled/c04_resize_rail/base.step", import.meta.url), "utf8");
  const longer = text.replaceAll("'',(360.,", "'',(360.1,");
  assert.notEqual(longer, text);
  const cad = await occt(), step = (body) => ({ name: "frame.step", bytes: strToU8(body) });
  const { report } = await compare(step(text), step(longer), async () => cad);
  assert.deepEqual([report.changes, report.remarks.map((r) => [r.kind, r.differs])], [[], [["below_threshold", true]]]);
  assert.match(report.remarks[0].text, /^The surfaces differ by up to 0\.1 mm, too little/);
});

test("a round part that is read in the wrong unit still gets the warning", async () => {
  const same = await run(stl(shapes.spacer(0.1), 0.001), stl(shapes.spacer(0.02), 0.001));
  assert.deepEqual(same.changes, []);
  assert.match(same.text, /another export of the same shape.* read as mm\. If that is not its size, change the unit setting\.$/);
  const edited = await run(stl(shapes.spacer(0.1), 0.001), stl(shapes.spacer(0.02, 0.2), 0.001));
  assert.ok(peak(edited) > 0.00019);
});
