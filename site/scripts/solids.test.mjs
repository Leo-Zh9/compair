import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { exactFaces, solidsOf } from "../src/formats/solids.ts";

const fixture = (path) => readFileSync(new URL(`../../fixtures/controlled/${path}.step`, import.meta.url), "utf8");
const step = (text) => ({ name: "frame.step", bytes: strToU8(text) });
let cad;
const reader = async () => (cad ??= await occt());
// Where each part of the new file lies against the part with the same number in the old one.
async function look(old, now, names) {
  const [a, b] = [await model(step(old), "mm", reader), await model(step(now), "mm", reader)], exact = exactFaces(solidsOf(strToU8(old), strToU8(now)));
  const at = (parts, name) => parts.filter((p) => p.name === name || p.node === name);
  return names.map((name) => exact(at(a.parts, name)[0], at(b.parts, name)[0], [0, 0, 0]));
}
// The reader makes wrong triangles for one part of the second file, as it does across a thread: a
// tooth of 0.4 mm on its largest triangle.
const damaged = (name, files = 0) => async () => {
  const api = await reader();
  return { ...api, ReadStepFile: (...file) => {
    const read = api.ReadStepFile(...file);
    if (++files === 1) return read;
    for (const mesh of read.meshes.filter((m) => m.name === name)) {
      const p = [...mesh.attributes.position.array], index = [...mesh.index.array], at = (i) => p.slice(3 * i, 3 * i + 3);
      let best = { size: 0 };
      for (let i = 0; i < index.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => at(index[i + k])), [u, v] = [b, c].map((q) => q.map((x, k) => x - a[k]));
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], size = Math.hypot(...n);
        if (size > best.size) best = { size, i, top: a.map((x, k) => (x + b[k] + c[k]) / 3 + (0.4 * n[k]) / size) };
      }
      const [a, b, c] = index.slice(best.i, best.i + 3), top = p.push(...best.top) / 3 - 1;
      index.push(a, b, top, b, c, top, c, a, top);
      mesh.attributes.position.array = p;
      mesh.index.array = index;
      mesh.brep_faces.at(-1).last += 3;
    }
    return read;
  } };
};
const frame = fixture("c04_resize_rail/base");
const edit = (from, to) => { const text = frame.replaceAll(from, to); assert.notEqual(text, frame); return text; };

test("wrong triangles of an unchanged STEP part are no change", async () => {
  const run = async (now, name) => (await compare(step(frame), step(now), damaged(name))).report;
  const same = await run(frame, "carriage_plate");
  assert.deepEqual([same.changes, same.remarks], [[], undefined]);
  // Beside an edit of another part too, and never when the part itself was edited: its holes, 0.1 mm wider.
  const rail = await run(fixture("c04_resize_rail/head"), "carriage_plate");
  assert.deepEqual([...new Set(rail.changes.map((c) => c.name))], ["linear_rail"]);
  const wider = await run(edit(/(#(?:1400|1315|1230),)2\.5\)/g, "$12.55)"), "carriage_plate");
  assert.deepEqual([...new Set(wider.changes.map((c) => [c.name, c.category].join()))], ["carriage_plate,geometry_modified"]);
  // A part that is only made of round faces has no corners to find it by, so it stays listed.
  assert.ok((await run(frame, "foot_pad")).changes.length);
});

test("the exact faces of a part tell where it lies", async () => {
  const names = ["base_plate", "carriage_plate", "motor_mount", "nema17_motor"];
  assert.deepEqual(await look(fixture("c02_reexport_ap242/base"), fixture("c02_reexport_ap242/head"), names), names.map(() => "here"));
  const [plate, , mount] = await look(fixture("c09_rotate_motor/base"), fixture("c09_rotate_motor/head"), names);
  assert.equal(plate, "here");
  assert.ok(Math.abs(mount - Math.PI / 2) < 1e-6);
  assert.deepEqual(await look(fixture("c16_hole_shift/base"), fixture("c16_hole_shift/head"), names), ["here", undefined, "here", "here"]);
  assert.deepEqual(await look(fixture("c15_mirror_bracket/base"), fixture("c15_mirror_bracket/head"), names), ["here", "here", undefined, "here"]);
});

test("the unit of a file and the way an edge runs count", async () => {
  const metre = (text) => text.replaceAll("SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT(.CENTI.,.METRE.)");
  assert.notEqual(metre(frame), frame);
  assert.deepEqual(await look(metre(frame), metre(frame), ["motor_mount"]), ["here"]);
  const [a, b] = [frame, metre(frame)].map((text) => strToU8(text)), { parts } = await model(step(frame), "mm", reader);
  const mount = parts.find((p) => p.name === "motor_mount");
  assert.equal(exactFaces(solidsOf(a, a))(mount, mount, [0, 0, 0]), "here");
  assert.equal(exactFaces(solidsOf(a, b))(mount, mount, [0, 0, 0]), undefined);
  // The other half of a circle has the same ends, and a hole that became a disc the same edges.
  const other = (from, to) => exactFaces(solidsOf(a, strToU8(edit(from, to))));
  const holes = [...frame.matchAll(/#(\d+) = EDGE_CURVE\('',#(\d+),#(\d+),#(\d+),\.T\.\);/g)].map(([text, , , , curve]) => [text, curve]);
  const own = new Set(ownEntities(frame, 1737)), circles = holes.filter(([text, curve]) => own.has(Number(curve)) && new RegExp(`#${curve} = CIRCLE`).test(frame));
  assert.ok(circles.length);
  assert.equal(other(circles[0][0], circles[0][0].replace(".T.);", ".F.);"))(mount, mount, [0, 0, 0]), undefined);
});

test("only what defines a shape counts, not what a file says about it", async () => {
  const { parts } = await model(step(frame), "mm", reader), mount = parts.find((p) => p.name === "motor_mount");
  const compared = (old, now) => exactFaces(solidsOf(strToU8(old), strToU8(now)))(mount, mount, [0, 0, 0]);
  // Fusion writes the metre of a density beside the millimetre of the shapes.
  const add = (text, entity) => text.replace(/ENDSEC;\s*END-ISO/, (end) => entity + end);
  const density = add(frame, "#900001=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT($,.METRE.));");
  assert.notEqual(density, frame);
  assert.equal(compared(density, density), "here");
  // A face of the mount with poles, as the flank of a thread has them.
  const own = ownEntities(frame, 1737), plane = [...frame.matchAll(/#(\d+) = PLANE\('',#\d+\);/g)].find(([, id]) => own.has(Number(id)));
  const patch = ({ flag = ".F.", form = ".UNSPECIFIED.", pole = 0.2, weight = 1, knot = 1 } = {}) => add(frame.replace(plane[0], `#${plane[1]}=(BOUNDED_SURFACE()
    B_SPLINE_SURFACE(1,1,((#900002,#900003),(#900004,#900005)),${form},.F.,.F.,${flag})B_SPLINE_SURFACE_WITH_KNOTS((2,2),(2,2),(0.,${knot}.),(0.,1.),${form})
    GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE(((1.,1.),(1.,${weight})))REPRESENTATION_ITEM('')SURFACE());`),
  [[0, 0, 0], [0, 9, 0], [9, 0, 0], [9, 9, pole]].map((at, i) => `#${900002 + i}=CARTESIAN_POINT('',(${at.map((v) => v.toFixed(4))}));`).join(""));
  // SolidWorks wrote the same thread once as a surface that crosses itself and once as one that does not.
  assert.equal(compared(patch(), patch({ flag: ".T.", form: ".PLANE_SURF." })), "here");
  for (const other of [{ pole: 0.21 }, { weight: 1.01 }, { knot: 2 }]) assert.equal(compared(patch(), patch(other)), undefined, JSON.stringify(other));
  // One curve on the way between two corners, and the same curve again with one more pole.
  const [edge, id, from, to] = [...frame.matchAll(/#(\d+) = EDGE_CURVE\('',#(\d+),#(\d+),#\d+,\.T\.\);/g)].find(([, id]) => own.has(Number(id)));
  const corner = (id) => frame.match(new RegExp(`#${frame.match(new RegExp(`#${id} = VERTEX_POINT\\('',#(\\d+)`))[1]} = CARTESIAN_POINT\\('',\\(([^)]*)`))[1].split(",").map(Number);
  const [a, b] = [corner(from), corner(to)], middle = (height) => a.map((v, i) => (v + b[i]) / 2 + height);
  const third = (p, q) => p.map((v, i) => (v + 2 * q[i]) / 3);
  const curve = (...poles) => add(frame.replace(edge, `#${id}=EDGE_CURVE('',#${from},#${to},#900010,.T.);`),
    `#900010=B_SPLINE_CURVE_WITH_KNOTS('',${poles.length - 1},(${poles.map((_, i) => `#${900011 + i}`)}),.UNSPECIFIED.,.F.,.F.,(${poles.length},${poles.length}),(0.,1.),.UNSPECIFIED.);` +
    poles.map((at, i) => `#${900011 + i}=CARTESIAN_POINT('',(${at.map((v) => v.toFixed(9))}));`).join(""));
  assert.equal(compared(curve(a, middle(4), b), curve(a, third(a, middle(4)), third(b, middle(4)), b)), "here");
  assert.equal(compared(curve(a, middle(4), b), curve(a, middle(5), b)), undefined);
  // A damaged file is never the same, and never an error here.
  const good = curve(a, middle(4), b);
  for (const knots of ["(-3,3),(0.,1.)", "(3.5,3),(0.,1.)", "(3,3),(1.,0.)", "(),()", "(3,3),(0.5,0.,1.)"]) {
    const bad = good.replace("(3,3),(0.,1.)", knots);
    assert.notEqual(bad, good);
    assert.equal(compared(good, bad), undefined, knots);
  }
});

// All entities that one of them refers to.
function ownEntities(text, id) {
  const all = new Map([...text.matchAll(/#(\d+)\s*=\s*([^;]*);/g)].map(([, n, body]) => [Number(n), body])), seen = new Set(), next = [id];
  while (next.length) {
    const n = next.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    next.push(...[...all.get(n).matchAll(/#(\d+)/g)].map(([, m]) => Number(m)));
  }
  return seen;
}
