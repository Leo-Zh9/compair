import test from "node:test";
import assert from "node:assert/strict";
import { SphereGeometry } from "three";
import { compare } from "../src/formats/compare.ts";

const N = 24, SIZE = 60;
// A stand-in for the CAD reader: a free-form dome. The reading puts it `error` times the asked precision too high,
// with the other sign in the new file, and the new file can really be `edit` mm higher.
function dome(error, edit = 0, asked = []) {
  const file = (name) => ({ name, bytes: new TextEncoder().encode(`ISO-10303-21;${name};DATA;ENDSEC;END-ISO-10303-21;`) });
  const reader = async () => ({
    HEAP8: { length: 1e6 },
    ReadStepFile: (bytes, { linearDeflection }) => {
      const now = new TextDecoder().decode(bytes).includes("new.step");
      asked.push(linearDeflection);
      const array = [], index = [];
      for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) {
        const bump = Math.sin((Math.PI * x) / N) * Math.sin((Math.PI * y) / N);
        array.push((SIZE * x) / N, (SIZE * y) / N, bump * (10 + (now ? edit + error * linearDeflection : -error * linearDeflection)));
      }
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const a = y * (N + 1) + x, b = a + 1, c = a + N + 1;
        index.push(a, b, c, b, c + 1, c);
      }
      const mesh = { name: "Dome", attributes: { position: { array } }, index: { array: index }, brep_faces: [{ first: 0, last: index.length / 3 - 1, color: null }] };
      return { success: true, root: { name: "", meshes: [0], children: [] }, meshes: [mesh] };
    },
  });
  return compare(file("old.step"), file("new.step"), reader, { base: "mm", head: "mm", tolerance: 0.15, precision: "standard" });
}
const found = async (...args) => (await dome(...args)).report.changes.map((c) => [c.category, c.evidence?.max_sample_mm.toFixed(1)]);

test("a difference that a finer reading takes away is not a change", async () => {
  const asked = [];
  assert.deepEqual(await found(1, 0, asked), []);
  assert.deepEqual(asked, [0.1, 0.1, 0.02, 0.02]);
});

test("a small edit keeps its size in a finer reading, and a large one needs none", async () => {
  const small = [], large = [];
  assert.deepEqual(await found(0, 0.3, small), [["geometry_modified", "0.3"]]);
  assert.equal(small.length, 4);
  assert.deepEqual(await found(1, 2, large), [["geometry_modified", "2.2"]]);
  assert.equal(large.length, 2);
});

test("a surface that the reader lost without a word is no change of shape", async () => {
  const P = [[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0], [0, 0, 20], [20, 0, 20], [20, 20, 20], [0, 20, 20]];
  const Q = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const run = async (kind) => {
    const file = (name) => ({ name, bytes: new TextEncoder().encode(`ISO-10303-21;${name};DATA;#1=${kind}('',());ENDSEC;END-ISO-10303-21;`) });
    const reader = async () => ({ ReadStepFile: (bytes) => {
      const quads = Q.slice(new TextDecoder().decode(bytes).includes("new.step") ? 1 : 0);
      const mesh = { name: "Box", attributes: { position: { array: P.flat() } }, index: { array: quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]) },
        brep_faces: quads.map((_, i) => ({ first: 2 * i, last: 2 * i + 1, color: null })) };
      return { success: true, root: { name: "", meshes: [0], children: [] }, meshes: [mesh] };
    } });
    return (await compare(file("old.step"), file("new.step"), reader)).report.changes.map((c) => c.category);
  };
  assert.deepEqual(await run("CLOSED_SHELL"), ["geometry_inconclusive"]);
  assert.deepEqual(await run("OPEN_SHELL"), ["geometry_modified"]);
});

test("a dent in a part hardly larger than the threshold marks the dent, not the whole part", async () => {
  const ball = (dent) => {
    const { attributes, index } = new SphereGeometry(1, 32, 24), p = [...attributes.position.array];
    for (let i = 1; i < p.length; i += 3) if (p[i] > 0.85) p[i] -= dent;
    const rows = (letter, list, by = 0) => Array.from({ length: list.length / 3 }, (_, i) => `${letter} ${[...list.slice(3 * i, 3 * i + 3)].map((v) => v + by).join(" ")}`);
    return { name: "ball.obj", bytes: new TextEncoder().encode(["o ball", ...rows("v", p), ...rows("f", index.array, 1), ""].join("\n")) };
  };
  const { report, scene } = await compare(ball(0), ball(0.12), async () => assert.fail());
  assert.deepEqual(report.changes.map((c) => c.category), ["geometry_modified"]);
  for (const { positions, index, changedFaces } of scene.meshes) {
    const high = [0, 1].map((hot) => [...changedFaces].flatMap((mark, i) => (mark === hot ? [positions[3 * index[3 * i] + 1]] : [])));
    assert.ok(high[0].length > 2 * high[1].length && high[1].length, `${high.map((h) => h.length)}`);
    assert.ok(high[1].every((y) => y > 0.6), "only the top");
  }
});
