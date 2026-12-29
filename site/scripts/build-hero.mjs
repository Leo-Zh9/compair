// Builds the homepage display mesh from the licensed Jubilee sample: node scripts/build-hero.mjs
// Every triangle is kept, and each distinct part is stored once for both revisions.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const site = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const sample = site("public/samples/jubilee-groovemount/");
const scene = JSON.parse(readFileSync(sample + "scene.json", "utf8"));
const source = readFileSync(sample + "geometry.bin");
// The orthographic camera of the two Cycles renders, 183 mm across.
const camera = [[.530131, -.845155, .068372], [.618596, .440646, .650515], [-.579914, -.302564, .756409]];
const centre = [-5, 62, 10], half = 91.5;
const CREASE = Math.cos(35 * Math.PI / 180);
const DARK = ["LDO-42STH25", "heatsink", "tool plate", "blower_fan"];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const length = Math.hypot(...a) || 1; return [a[0] / length, a[1] / length, a[2] / length]; };

// Smooth normals within a surface, split where two faces meet at an edge.
function smooth(mesh) {
  const points = Array.from({ length: mesh.v }, (_, i) => [0, 1, 2].map((k) => source.readFloatLE(mesh.po + 12 * i + 4 * k)));
  const index = Array.from({ length: mesh.i }, (_, i) => mesh.u16 ? source.readUInt16LE(mesh.io + 2 * i) : source.readUInt32LE(mesh.io + 4 * i));
  const corners = new Map(), out = [], triangles = [];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => points[index[t + k]]);
    const area = cross(minus(b, a), minus(c, a)), face = unit(area);
    for (const point of [a, b, c]) {
      const key = point.join();
      const groups = corners.get(key) ?? corners.set(key, []).get(key);
      let group = groups.find((g) => dot(g.face, face) > CREASE);
      if (!group) {
        groups.push(group = { face, sum: [0, 0, 0], at: out.length, point });
        out.push(group);
      }
      group.sum = group.sum.map((n, k) => n + area[k]);
      triangles.push(group.at);
    }
  }
  if (out.length > 65535) throw new Error("A part has too many corners for 16-bit indices");
  const low = [0, 1, 2].map((k) => Math.min(...points.map((p) => p[k])));
  const size = Math.max(...[0, 1, 2].map((k) => Math.max(...points.map((p) => p[k])) - low[k])) || 1;
  return { v: out.length, i: triangles.length, low, size, data: pack(out, triangles, low, size) };
}

// Made to gzip well: 12-bit positions as differences, 6-bit normals, each index as its distance below the
// highest corner used so far, and the low and high bytes of 16-bit numbers kept apart.
function pack(corners, triangles, low, size) {
  const v = corners.length, i = triangles.length;
  const data = Buffer.alloc(9 * v + 2 * i);
  const last = [0, 0, 0];
  corners.forEach((g, n) => {
    const normal = unit(g.sum);
    for (let k = 0; k < 3; k++) {
      const q = Math.round((g.point[k] - low[k]) / size * 4095), d = (q - last[k]) & 0xffff;
      last[k] = q;
      data[k * v + n] = d & 255;
      data[(3 + k) * v + n] = d >> 8;
      data.writeInt8(Math.round(normal[k] * 31), (6 + k) * v + n);
    }
  });
  let next = 0;
  triangles.forEach((corner, n) => {
    const d = next - corner;
    data[9 * v + n] = d & 255;
    data[9 * v + i + n] = d >> 8;
    if (corner === next) next++;
  });
  return data;
}

const meshes = [], ids = new Map(), blocks = [];
let offset = 0;
function meshOf(g) {
  if (!ids.has(g)) {
    const { data, ...mesh } = smooth(scene.meshes[g]);
    ids.set(g, meshes.length);
    meshes.push({ ...mesh, at: offset });
    blocks.push(data);
    offset += data.length;
  }
  return ids.get(g);
}

// Each occurrence: mesh, finish, then the 3x4 rows that place its stored corners in view space.
const place = (part) => {
  const id = meshOf(part.g), { low, size } = meshes[id], m = part.m;
  const rows = camera.map((axis) => {
    const turned = [0, 1, 2].map((c) => axis[0] * m[c] + axis[1] * m[4 + c] + axis[2] * m[8 + c]);
    const moved = dot(axis, minus([m[3], m[7], m[11]], centre)) + dot(turned, low);
    return [...turned.map((n) => n * size / half), moved / half];
  });
  const finish = part.name.includes("fan_with_shroud") ? 2 : DARK.some((name) => part.name.includes(name)) ? 1 : 0;
  return [id, finish, ...rows.flat().map((n) => +n.toFixed(6))];
};

const head = scene.head.map(place), base = scene.base.map(place);
let header = JSON.stringify({ meshes: meshes.map(({ v, i, at }) => ({ v, i, at })), revisions: [base, head] });
header += " ".repeat((4 - header.length % 4) % 4);
const length = Buffer.alloc(4);
length.writeUInt32LE(header.length);
const file = gzipSync(Buffer.concat([length, Buffer.from(header), ...blocks]), { level: 9 });
writeFileSync(site("public/media/jubilee-parts.mesh"), file);
console.log(`${meshes.length} parts, ${base.length} and ${head.length} occurrences, ${file.length} bytes`);
