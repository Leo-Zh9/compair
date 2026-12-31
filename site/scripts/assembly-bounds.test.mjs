import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { Box3, Matrix4, Sphere, Vector3 } from "three";
import { assemblyBounds } from "../src/components/studio/assemblyBounds.ts";
import { unpack } from "../src/lib/packed.ts";

// Previous per-occurrence implementation, retained as an independent reference.
function legacyBounds(scenes) {
  const bounds = new Box3();
  const tmpBox = new Box3();
  const mat = new Matrix4();
  const worldMat = new Matrix4();
  for (const scene of scenes) {
    const regInv = new Matrix4();
    if (scene.registration) {
      const r = scene.registration;
      regInv.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1).invert();
    }
    for (const side of ["base", "head"]) {
      for (const o of scene[side]) {
        if (o.g < 0 || !scene.meshes[o.g]) continue;
        const pos = scene.meshes[o.g].positions;
        if (pos.length < 3) continue;
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = 0; i < pos.length; i += 3) {
          const x = pos[i], y = pos[i + 1], z = pos[i + 2];
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
        tmpBox.min.set(minX, minY, minZ);
        tmpBox.max.set(maxX, maxY, maxZ);
        const r = o.m;
        mat.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1);
        if (side === "head") worldMat.multiplyMatrices(regInv, mat);
        else worldMat.copy(mat);
        tmpBox.applyMatrix4(worldMat);
        bounds.union(tmpBox);
      }
    }
  }
  if (bounds.isEmpty()) {
    bounds.min.set(-50, -50, -50);
    bounds.max.set(50, 50, 50);
  }
  return bounds;
}

const sampleNames = ["gantry-review", "doomcube-frame", "jubilee-groovemount", "stealthburner-cw2", "voron-tap-r6-r8", "stealthchanger-sb-backplate", "glia-tourniquet", "rover-encoder-mount", "oresat-3u-frame", "wikihouse-floor"];
function sampleScene(name) {
  const dir = new URL(`../public/samples/${name}/`, import.meta.url);
  const scene = JSON.parse(readFileSync(new URL("scene.json", dir), "utf8"));
  const bytes = readFileSync(new URL("geometry.bin", dir));
  return { ...scene, meshes: unpack(scene.meshes, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) };
}
function assertSame(scenes) {
  const a = legacyBounds(scenes), b = assemblyBounds(scenes);
  assert.deepEqual(b.min.toArray(), a.min.toArray());
  assert.deepEqual(b.max.toArray(), a.max.toArray());
  assert.deepEqual(b.getCenter(new Vector3()).toArray(), a.getCenter(new Vector3()).toArray());
  assert.deepEqual(b.getSize(new Vector3()).toArray(), a.getSize(new Vector3()).toArray());
  assert.equal(b.getBoundingSphere(new Sphere()).radius, a.getBoundingSphere(new Sphere()).radius);
}

for (const name of sampleNames) test(`world bounds stay identical for ${name}`, () => assertSame([sampleScene(name)]));

test("shared mesh identity scans once across base, head and derived scenes", () => {
  const p = new Float32Array([-2,-3,1, 4,5,-6, 1,0,3]);
  let scans = 0;
  const mesh = { get positions() { scans++; return p; }, index: new Uint16Array([0,1,2]) };
  const occ = (g, m) => ({ g, m, id: "p", name: "part", path: "part" });
  const rot = [0,-1,0,13, 1,0,0,-7, 0,0,1,4];
  const mirror = [-2,0,0,-9, 0,3,0,8, 0,0,1,11];
  const registration = [0,0,1,30, 0,1,0,-40, -1,0,0,12];
  const scene = { pairs: [], registration, meshes: [mesh], base: [occ(0,rot),occ(0,mirror)], head: [occ(0,rot),occ(0,mirror)] };
  const derived = { ...scene, registration: null, base: [occ(0,mirror)], head: [occ(0,rot)] };
  const old = legacyBounds([scene,derived]);
  assert.equal(scans, 6);
  scans = 0;
  const updated = assemblyBounds([scene,derived]);
  assert.equal(scans, 1);
  assert.deepEqual(updated.min.toArray(), old.min.toArray());
  assert.deepEqual(updated.max.toArray(), old.max.toArray());
  assertSame([scene,derived]);
});

test("empty, missing and undrawn occurrences retain the fallback bounds", () => {
  const empty = { pairs: [], registration: null, meshes: [{ positions: new Float32Array(), index: new Uint16Array() }],
    base: [{ g: -1 },{ g: 0 },{ g: 2 }], head: [] };
  assertSame([empty]);
  assertSame([]);
  assert.deepEqual(assemblyBounds([empty]).min.toArray(), [-50,-50,-50]);
});
