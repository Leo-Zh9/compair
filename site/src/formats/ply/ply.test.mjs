import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../compare.ts";

// A 20 x 10 x 5 mm block with an inward corner, as its polygons: the top is one face with six corners.
const outline = [[0, 0], [20, 0], [20, 5], [10, 5], [10, 10], [0, 10]];
function block(depth = 5) {
  const vertices = [0, depth].flatMap((z) => outline.map(([x, y]) => [x, y, z]));
  const sides = outline.map((_, i) => [i, (i + 1) % 6, ((i + 1) % 6) + 6, i + 6]);
  return { vertices, faces: [[5, 4, 3, 2, 1, 0], [6, 7, 8, 9, 10, 11], ...sides] };
}
const head = (format, { vertices, faces }, extra = "") =>
  `ply\nformat ${format} 1.0\ncomment made by hand\nelement vertex ${vertices.length}\nproperty double x\nproperty double y\nproperty double z\n${extra}element face ${faces.length}\nproperty list uchar int vertex_indices\nend_header\n`;
const ascii = (shape) => new TextEncoder().encode(head("ascii", shape) + [...shape.vertices, ...shape.faces.map((f) => [f.length, ...f])].map((row) => row.join(" ")).join("\n") + "\n");
function binary(shape, little = true) {
  const start = new TextEncoder().encode(head(`binary_${little ? "little" : "big"}_endian`, shape));
  const size = 24 * shape.vertices.length + shape.faces.reduce((n, f) => n + 1 + 4 * f.length, 0), body = new DataView(new ArrayBuffer(size));
  let at = 0;
  for (const value of shape.vertices.flat()) body.setFloat64((at += 8) - 8, value, little);
  for (const face of shape.faces) {
    body.setUint8(at++, face.length);
    for (const v of face) body.setInt32((at += 4) - 4, v, little);
  }
  return new Uint8Array([...start, ...new Uint8Array(body.buffer)]);
}
const run = async (base, next, names = ["a.ply", "b.ply"]) => (await compare({ name: names[0], bytes: base }, { name: names[1], bytes: next }, () => assert.fail("no CAD reader"))).report;
const hard = (report) => report.changes.map((c) => c.category);

test("text and both binary forms of one PLY are the same model", async () => {
  for (const other of [binary(block()), binary(block(), false)]) assert.deepEqual(hard(await run(ascii(block()), other)), []);
});

test("a PLY whose lines end with a carriage return alone, as Rhino writes, is the same model", async () => {
  const bytes = binary(block()), start = new TextDecoder("latin1").decode(bytes).indexOf("end_header\n") + 11;
  assert.deepEqual(hard(await run(ascii(block()), bytes.map((byte, i) => (i < start && byte === 10 ? 13 : byte)))), []);
});

test("a PLY that got thicker is reshaped, and equals the same model as OBJ", async () => {
  assert.deepEqual(hard(await run(ascii(block()), binary(block(6)))), ["geometry_modified"]);
  const { vertices, faces } = block(), obj = [...vertices.map((v) => "v " + v.join(" ")), ...faces.map((f) => "f " + f.map((i) => i + 1).join(" "))].join("\n") + "\n";
  assert.deepEqual(hard(await run(ascii(block()), new TextEncoder().encode(obj), ["a.ply", "b.obj"])), []);
});

test("a PLY that cannot be read in full is refused", async () => {
  const whole = binary(block()), good = ascii(block()), text = new TextDecoder().decode(good);
  const edited = (from, to) => new TextEncoder().encode(text.replace(from, to));
  for (const bad of [whole.slice(0, -3), new Uint8Array([...whole, 0]), edited("\n6 5 4", "\n6 99 4"), edited("element vertex 12", "element vertex 13")])
    await assert.rejects(run(good, bad), /cut off or damaged/);
  const points = new TextEncoder().encode("ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n1 2 3\n");
  await assert.rejects(run(good, points), /only points/);
  await assert.rejects(run(good, new TextEncoder().encode("<html>")), /web page, not the PLY file/);
  await assert.rejects(run(good, new TextEncoder().encode("a shopping list")), /not a PLY/);
});
