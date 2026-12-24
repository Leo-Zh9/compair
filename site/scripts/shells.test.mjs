import assert from "node:assert/strict";
import { test } from "node:test";
import occt from "occt-import-js";
import { approximateDiff } from "../src/approx/diff.ts";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { joinFaces } from "../src/formats/shells.ts";
import { markdown } from "../src/lib/markdown.ts";
import { changeRows } from "../src/lib/rows.ts";

// A STEP file with one component of boxes [x, length]. As in some exports, each face of a shell has
// edges of its own. In a solid the faces share them.
function step(boxes, { solid = false, faces = [0, 1, 2, 3, 4, 5] } = {}) {
  const lines = [], known = new Map();
  const add = (text) => "#" + (lines.push(text) + 100);
  const list = (items) => `(${items.join()})`;
  const real = (v) => list(v.map((n) => n.toFixed(4)));
  const shared = (key, make) => {
    if (!solid) return make();
    if (!known.has(key)) known.set(key, make());
    return known.get(key);
  };
  const bodies = boxes.map(([x, length]) => {
    const corner = (i) => [x + (i & 1 ? length : 0), i & 2 ? 20 : 0, i & 4 ? 10 : 0];
    const point = (i) => add(`CARTESIAN_POINT('',${real(corner(i))})`);
    const direction = (v) => add(`DIRECTION('',${real(v)})`);
    const vertex = (i) => shared(`${x} ${i}`, () => add(`VERTEX_POINT('',${point(i)})`));
    const sides = [[[0, 2, 3, 1], [0, 0, -1]], [[4, 5, 7, 6], [0, 0, 1]], [[0, 1, 5, 4], [0, -1, 0]], [[2, 6, 7, 3], [0, 1, 0]], [[0, 4, 6, 2], [-1, 0, 0]], [[1, 3, 7, 5], [1, 0, 0]]];
    const shell = faces.map((n) => sides[n]).map(([ring, normal]) => {
      const edges = ring.map((from, k) => {
        const to = ring[(k + 1) % 4], [a, b] = [Math.min(from, to), Math.max(from, to)], along = corner(b).map((v, i) => Math.sign(v - corner(a)[i]));
        const edge = shared(`${x} ${a} ${b}`, () =>
          add(`EDGE_CURVE('',${vertex(a)},${vertex(b)},${add(`LINE('',${point(a)},${add(`VECTOR('',${direction(along)},1.)`)})`)},.T.)`));
        return add(`ORIENTED_EDGE('',*,*,${edge},.${from === a ? "T" : "F"}.)`);
      });
      const across = normal[0] ? [0, 1, 0] : [1, 0, 0];
      const plane = add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${point(ring[0])},${direction(normal)},${direction(across)})`)})`);
      return add(`ADVANCED_FACE('',(${add(`FACE_BOUND('',${add(`EDGE_LOOP('',${list(edges)})`)},.T.)`)}),${plane},.T.)`);
    });
    return solid ? add(`MANIFOLD_SOLID_BREP('',${add(`CLOSED_SHELL('',${list(shell)})`)})`)
      : add(`SHELL_BASED_SURFACE_MODEL('',(${add(`OPEN_SHELL('',${list(shell)})`)}))`);
  });
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('');
#2=PRODUCT('Adapter','Adapter','',(#3));
#3=PRODUCT_CONTEXT('',#1,'mechanical');
#4=PRODUCT_DEFINITION_FORMATION('','',#2);
#5=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#6=PRODUCT_DEFINITION('','',#4,#5);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);
#8=SHAPE_DEFINITION_REPRESENTATION(#7,#9);
#9=${solid ? "ADVANCED_BREP" : "MANIFOLD_SURFACE"}_SHAPE_REPRESENTATION('',${list(bodies)},#10);
#10=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#14))GLOBAL_UNIT_ASSIGNED_CONTEXT((#11,#12,#13))REPRESENTATION_CONTEXT('',''));
#11=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#12=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#13=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
#14=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-04),#11,'','');
${lines.map((line, i) => `#${i + 101}=${line};`).join("\n")}
ENDSEC;
END-ISO-10303-21;
`;
  return { name: "adapter.step", bytes: new TextEncoder().encode(text) };
}

const cad = await occt(), reader = async () => cad;
const triangles = async (file) => (await model(file, "mm", reader)).parts.map((p) => p.index.length / 3);
const changes = async (a, b) => (await compare(a, b, reader)).report.changes.map((c) => c.category);

test("the faces of one shell are one part, also when they share no edges", async () => {
  assert.equal(cad.ReadStepFile(step([[0, 60]]).bytes, null).meshes.length, 6); // what the reader gives
  assert.deepEqual(await triangles(step([[0, 60]])), [12]);
  assert.deepEqual(await triangles(step([[0, 60]], { faces: [0, 2, 3, 4, 5] })), [10]);
  assert.deepEqual((await model(step([[0, 60]]), "mm", reader)).parts.map((p) => p.path.at(-1)), ["Adapter"]);
});

test("shells that lie apart stay separate parts, and so do loose faces", async () => {
  assert.deepEqual(await triangles(step([[0, 60], [100, 40]])), [12, 12]);
  assert.deepEqual(await triangles(step([[0, 60]], { faces: [0, 1] })), [2, 2]);
});

test("faces that a rounding error keeps apart are still one part", () => {
  const parts = (gap) => {
    const { root, meshes } = cad.ReadStepFile(step([[0, 60]]).bytes, null);
    meshes.forEach((mesh, i) => { mesh.attributes.position.array = mesh.attributes.position.array.map((v) => v + i * gap); });
    const joined = joinFaces(root, meshes).root, count = (node) => node.meshes.length + node.children.reduce((sum, child) => sum + count(child), 0);
    return count(joined);
  };
  assert.deepEqual([0, 1e-13, 1e-7, 1e-6, 1].map(parts), [1, 1, 1, 1, 6]);
});

test("a shell is compared with the solid of the same part", async () => {
  const solid = (...boxes) => step(boxes, { solid: true });
  assert.deepEqual(await triangles(solid([0, 60])), [12]);
  assert.deepEqual(await changes(step([[0, 60]]), solid([0, 60])), []);
  assert.deepEqual(await changes(solid([0, 60]), step([[0, 62]])), ["geometry_modified"]);
  // Two more bodies are no change of the first one, and it is still one part.
  assert.deepEqual(await changes(step([[0, 60]]), solid([0, 60], [100, 8], [120, 8])), ["added", "added"]);
});

test("a part with several bodies is one part in the sentence, the parts list and the export", async () => {
  const adapter = (...boxes) => step(boxes, { solid: true });
  const review = async (old, now, decisions = {}) => {
    const { report, scene } = await compare(old, now, reader);
    const text = markdown({ report, scene, title: "", notes: [] }, changeRows(report, scene), decisions, "", "");
    return { report, counts: text.split("## Counts\n")[1].split("\n\n")[0], lines: text.split("## Changes\n")[1].split("\n\n")[0].split("\n") };
  };
  const old = adapter([0, 60], [100, 8], [120, 6], [140, 4]);
  // One body moved, and another one by less than counts as a move.
  const { report, lines } = await review(old, adapter([0.015, 60], [103, 8], [120, 6], [140, 4]));
  assert.match(report.remarks[0].text, /^The surfaces of another body of a listed part differ by up to /);
  assert.deepEqual(lines, ["- **Body moved 3 mm** · `Adapter`"]);
  const less = await review(old, adapter([0, 60], [100, 8]), { 0: "accepted" });
  assert.deepEqual([less.counts, less.lines], ["- 1 removed", ["- **2 of 4 bodies removed** · `Adapter` · 1 of 2 accepted"]]);
  assert.deepEqual(less.report.geometry_bom, []);
  // The faces of a shell are no bodies.
  assert.deepEqual((await review(step([[0, 60], [100, 8]]), step([[0, 60]]))).lines, ["- **Body removed** · `Adapter`"]);
  const [shift] = (await review(step([[0, 60]]), step([[5, 60]]))).lines;
  assert.match(shift, /^- \*\*Whole model moved 5 mm\*\* |^Whole model moved 5 mm\./);
  // It is one piece to buy, not four.
  const [{ parts }, other] = await Promise.all([old, step([[0, 30]])].map((file) => model(file, "mm", reader)));
  for (const p of other.parts) p.partOf = 2;
  const bom = approximateDiff({ parts: [...parts, ...other.parts] }, other).report.geometry_bom;
  assert.deepEqual(bom, [{ name: "Adapter", kind: "part", base_qty: 1, head_qty: 0, delta: -1 }]);
});
