import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import { drawnDepth, isRenderedHit, pickHit, shownMeshes } from "../src/components/studio/pickVisibility.ts";

const cam = new PerspectiveCamera(60, 1, 1, 20);
cam.updateMatrixWorld();
const front = new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial());
const rear = new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial());
front.position.z = -5;
rear.position.z = -10;
front.updateMatrixWorld();
rear.updateMatrixWorld();
const ray = new Raycaster();
ray.setFromCamera(new Vector2(), cam);
const hits = ray.intersectObjects([front, rear]);
const x = new Plane(new Vector3(1, 0, 0), -1);
const y = new Plane(new Vector3(0, 1, 0), 1);

test("the clipped front intersection cannot obscure a rendered rear part", () => {
  front.material.clippingPlanes = [x];
  assert.equal(hits[0].object, front);
  assert.equal(hits.find(h => isRenderedHit(h, cam, true)).object, rear);
  assert.equal(hits.find(h => isRenderedHit(h, cam, false)).object, front);
});

test("local clipping respects union, intersection and the boundary", () => {
  const h = hits[0];
  front.material.clippingPlanes = [x, y];
  front.material.clipIntersection = false;
  assert.equal(isRenderedHit(h, cam, true), false);
  front.material.clipIntersection = true;
  assert.equal(isRenderedHit(h, cam, true), true);
  front.material.clippingPlanes = [x, y.clone().negate()];
  assert.equal(isRenderedHit(h, cam, true), false);
  front.material.clippingPlanes = [new Plane(new Vector3(1, 0, 0), 0)];
  assert.equal(isRenderedHit(h, cam, true), true);
});

test("view-space depth, not radial distance, determines near and far", () => {
  const camera = new PerspectiveCamera(90, 1, 2, 5);
  camera.position.set(10, 0, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const h = { ...hits[0], point: new Vector3(6, 3, 3), object: rear };
  assert.equal(isRenderedHit(h, camera, true), true);
  assert.equal(isRenderedHit({ ...h, point: new Vector3(9, 0, 0) }, camera, true), false);
  assert.equal(isRenderedHit({ ...h, point: new Vector3(4, 0, 0) }, camera, true), false);
});

test("hidden meshes and the actual face material are respected", () => {
  const mesh = new Mesh(new BoxGeometry(), [new MeshBasicMaterial(), new MeshBasicMaterial({ visible: false })]);
  const h = { ...hits[0], object: mesh, face: { ...hits[0].face, materialIndex: 1 } };
  assert.equal(isRenderedHit(h, cam, true), false);
  h.face.materialIndex = 0;
  assert.equal(isRenderedHit(h, cam, true), true);
  mesh.visible = false;
  assert.equal(isRenderedHit(h, cam, true), false);
});

test("hidden meshes are not raycast, and the other hits keep their order", () => {
  // Coincident parts tie on distance, so the order they are cast in decides the pick.
  const parts = [-5, -5, -10, -5].map((z) => {
    const mesh = new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial());
    mesh.position.z = z;
    return new Group().add(mesh);
  });
  const targets = [new Group().add(parts[0], parts[1]), new Group().add(parts[2], parts[3])];
  targets.forEach((g) => g.updateMatrixWorld(true));
  const hidden = parts[1].children[0];
  hidden.visible = false;
  const all = ray.intersectObjects(targets, true).filter((h) => h.object.visible);
  hidden.raycast = () => assert.fail("a hidden mesh was raycast");
  const cast = ray.intersectObjects(shownMeshes(targets), false);
  assert.ok(cast.length > 3);
  assert.deepEqual(cast.map((h) => [h.object.id, h.distance]), all.map((h) => [h.object.id, h.distance]));
});

test("a click picks the small part inside faded ones, and nothing behind a solid one", () => {
  const part = (size, z, scale = 1) => {
    const mesh = new Mesh(new BoxGeometry(size, size, size), new MeshBasicMaterial());
    mesh.position.z = z;
    mesh.scale.setScalar(scale);
    mesh.updateMatrixWorld();
    return mesh;
  };
  const housing = part(4, -10), screw = part(0.5, -10), sleeve = part(2, -10), plate = part(4, -15);
  const picked = (parts, ...solid) => pickHit(ray.intersectObjects(parts), (mesh) => !solid.includes(mesh))?.object;
  const all = [housing, sleeve, screw, plate];
  assert.equal(picked(all), screw);
  assert.equal(picked(all, plate), screw, "in front of a large solid part");
  assert.equal(picked(all, housing), housing, "inside a solid part");
  assert.equal(picked(all, sleeve), sleeve, "a solid part is seen through the housing and hides the screw");
  assert.equal(picked([housing, sleeve, plate], plate), plate, "the sleeve is not much smaller than the solid part");
  assert.equal(picked([housing, plate]), housing, "the nearer of two alike");
  assert.equal(picked([housing, part(40, -10, 0.05)]).scale.x, 0.05, "sizes are as drawn");
  assert.equal(picked([]), undefined);
});

test("where parts share a face, a click picks the one drawn in front", () => {
  const camera = new PerspectiveCamera(35, 1, 60, 340);
  const place = new Group();
  place.rotation.set(0.37, -0.61, 1.13);
  const part = (cells, rank, z = 0) => {
    const mesh = new Mesh(new BoxGeometry(60, 60, 8, cells, cells, 1), new MeshBasicMaterial({ polygonOffset: true, polygonOffsetFactor: rank / 8, polygonOffsetUnits: rank * 5 }));
    mesh.position.z = z;
    place.add(mesh);
    return mesh;
  };
  const front = part(1, 1), behind = part(13, 2), lower = part(1, -7, -1);
  place.updateMatrixWorld(true);
  const near = new Set();
  for (let i = 0; i < 200; i++) {
    const up = 0.2 + 1.3 * ((i * 0.618) % 1), turn = i * 2.4;
    camera.position.set(Math.cos(up) * Math.cos(turn), Math.cos(up) * Math.sin(turn), Math.sin(up)).multiplyScalar(200).applyMatrix4(place.matrixWorld);
    camera.up.set(0, 0, 1);
    camera.lookAt(new Vector3(20 * Math.sin(i), 20 * Math.cos(3 * i), 4).applyMatrix4(place.matrixWorld));
    camera.updateMatrixWorld();
    ray.setFromCamera(new Vector2(), camera);
    const cast = ray.intersectObjects([behind, lower, front]);
    near.add(cast[0].object);
    const drawn = cast.map((h) => ({ object: h.object, depth: drawnDepth(h, camera, 800) })).sort((a, b) => a.depth - b.depth);
    assert.equal(pickHit(drawn, () => false).object, front, "view " + i);
  }
  assert.ok(near.has(behind), "by distance alone, the other part wins in some views");
});
