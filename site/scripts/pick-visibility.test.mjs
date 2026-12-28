import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import { isRenderedHit } from "../src/components/studio/pickVisibility.ts";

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
