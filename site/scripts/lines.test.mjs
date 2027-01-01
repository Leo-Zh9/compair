import assert from "node:assert/strict";
import { test } from "node:test";
import { BufferAttribute, BufferGeometry, Mesh, PerspectiveCamera, Raycaster, Vector2 } from "three";
import { centerLine, pickLine, viewHeight } from "../src/lib/lines.ts";
import { drawing } from "../src/formats/drawing.ts";
import { strokes } from "../src/formats/boardStrokes.ts";

// The geometry of a closed square, as the viewer gets it from the reader
function square(x, y, size) {
  const corners = [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
  const text = ["0", "SECTION", "2", "ENTITIES", "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1",
    ...corners.flatMap(([x, y]) => ["10", x, "20", y]), "0", "ENDSEC", "0", "EOF"].join("\n");
  const [item] = drawing(text, "mm").items.values();
  return lines(item.parts[0]);
}

function lines({ positions, index }) {
  const g = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  if (index) g.setIndex(new BufferAttribute(index, 1));
  g.computeBoundingSphere();
  centerLine(g);
  return g;
}

test("a line has the same width everywhere, and its corners are closed", () => {
  for (const at of [0, 5e6]) { // surveyors draw far from the origin
    const center = square(at, at, 100).getAttribute("center");
    assert.equal(center.count, 35);
    for (let i = 0; i < 5; i++) {
      const [x, y, dx, dy] = center.array.slice(28 * i, 28 * i + 4);
      const corner = [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]][i];
      assert.ok(Math.hypot(x - at - corner[0], y - at - corner[1]) <= 1e-6 * (at || 1));
      // Both lines of a corner reach its outer edge, one half width away in x and in y.
      assert.ok(Math.abs(Math.abs(dx) - 1) < 1e-6 && Math.abs(Math.abs(dy) - 1) < 1e-6, [dx, dy].join());
      const other = center.array.slice(28 * i + 12, 28 * i + 16);
      assert.ok(Math.abs(other[2] + dx) < 1e-6 && Math.abs(other[3] + dy) < 1e-6);
    }
  }
});

test("a line is picked a few pixels away, at every zoom", () => {
  viewHeight.value = 500;
  const mesh = new Mesh(square(0, 0, 100));
  for (const distance of [20, 2000]) {
    const camera = new PerspectiveCamera(35, 1, 0.1, 1e5);
    camera.position.set(0, 50, distance); // above the left side
    camera.updateMatrixWorld();
    const hits = (pixels) => {
      const found = [], ray = new Raycaster();
      ray.setFromCamera(new Vector2(-pixels / 250, 0), camera);
      pickLine.call(mesh, ray, found);
      return found.length;
    };
    assert.deepEqual([0, 5, 7].map(hits), [1, 1, 0]);
  }
});

test("several lines in one part are not joined, in the view or for the pointer", () => {
  viewHeight.value = 500;
  const g = lines(strokes([[[-50, 0], [-50, 40]], [[50, 0], [50, 40], [90, 40]]], "Tracks", []));
  const at = (ring) => [...g.getAttribute("center").array.slice(28 * ring, 28 * ring + 4)].map((v) => +v.toFixed(3) + 0);
  assert.deepEqual([at(1), at(2)], [[-50, -40, 1, 0], [50, 0, 1, 0]]); // straight ends, which do not lean to the other line
  const camera = new PerspectiveCamera(35, 1, 0.1, 1e5), mesh = new Mesh(g);
  camera.position.set(0, -20, 400);
  camera.updateMatrixWorld();
  const hits = (x) => {
    const found = [], ray = new Raycaster();
    ray.setFromCamera(new Vector2(x / (400 * Math.tan((35 * Math.PI) / 360)), 0), camera);
    pickLine.call(mesh, ray, found);
    return found.length;
  };
  assert.deepEqual([-50, 0, 50].map(hits), [1, 0, 1]);
});
