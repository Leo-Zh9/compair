import assert from "node:assert/strict";
import { test } from "node:test";
import { BufferAttribute, BufferGeometry, Mesh, PerspectiveCamera, Raycaster, Vector2 } from "three";
import { compare } from "../src/formats/compare.ts";
import { records } from "../src/formats/records.ts";
import { centerLine, pickLine, viewHeight } from "../src/lib/lines.ts";
import { openResult } from "../src/lib/checkResult.ts";
import { pack } from "../src/lib/packed.ts";
import { defaults } from "../src/formats/settings.ts";

const noCad = () => {
  throw new Error("Unexpected CAD reader");
};

const dxf = (entities, name = "plan.dxf", unitCode) => {
  const header = unitCode !== undefined
    ? ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", String(unitCode), "0", "ENDSEC"]
    : [];
  const text = [
    ...header,
    "0", "SECTION", "2", "ENTITIES",
    ...entities.flat().map(String),
    "0", "ENDSEC", "0", "EOF",
  ].join("\n");
  return { name, bytes: new TextEncoder().encode(text) };
};

const line = (h, x1, y1, x2, y2) => ["0", "LINE", "5", h, "8", "0", 10, x1, 20, y1, 11, x2, 21, y2];
const circle = (h, x, y, r) => ["0", "CIRCLE", "5", h, "8", "0", 10, x, 20, y, 40, r];
const arc = (h, x, y, r, start, end) => ["0", "ARC", "5", h, "8", "0", 10, x, 20, y, 40, r, 50, start, 51, end];
const ellipse = (h, x, y, mx, my, ratio, start = 0, end = 2 * Math.PI) => [
  "0", "ELLIPSE", "5", h, "8", "0", 10, x, 20, y, 11, mx, 21, my, 40, ratio, 41, start, 42, end,
];
const poly = (h, corners, closed = true) => [
  "0", "LWPOLYLINE", "5", h, "8", "0", 90, corners.length, 70, closed ? 1 : 0,
  ...corners.flatMap(([x, y, b]) => [10, x, 20, y, ...(b ? [42, b] : [])]),
];
const spline = (h, pts) => [
  "0", "SPLINE", "5", h, "8", "0", 70, 8, 71, 2, 72, pts.length + 3, 73, pts.length, 74, 0,
  ...[0, 0, 0, ...Array.from({ length: pts.length - 3 }, (_, i) => i + 1), pts.length - 2, pts.length - 2, pts.length - 2].flatMap((k) => [40, k]),
  ...pts.flatMap(([x, y]) => [10, x, 20, y, 30, 0]),
];

// Extract centerline points via centerLine(), matching Viewer3D.tsx.
function lineGeometry(meshData) {
  assert.ok(meshData.positions instanceof Float32Array);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(meshData.positions, 3));
  g.setIndex(new BufferAttribute(meshData.index, 1));
  g.computeBoundingSphere();
  centerLine(g);
  return g;
}

function ringCenters(g) {
  const { array, count } = g.getAttribute("center");
  const pts = [];
  for (let i = 0; i < count; i += 7) pts.push([array[4 * i], array[4 * i + 1], array[4 * i + 2], array[4 * i + 3]]);
  return pts;
}

function packRoundTrip(name, result, settings) {
  const block = pack({
    made: { by: "site", app: "test", at: "2026-12-26T00:00Z" },
    title: name,
    files: { old: "old.dxf", new: "new.dxf" },
    formats: ["dxf", "dxf"],
    settings,
    notes: [],
    report: result.report,
    scene: result.scene,
  });
  return openResult(block);
}

test("DXF around (5812345, 412345) mm rebases for Float32 rendering and keeps reported world coordinates", async () => {
  const ox = 5812345, oy = 412345;
  const baseEntities = [
    line("L1", ox + 0.125, oy + 0.25, ox + 0.125, oy + 40.25), // vertical line with sub-mm offset
    line("L2", ox + 10, oy, ox + 50, oy),
    circle("C1", ox + 25.3, oy + 20.4, 10),
    arc("A1", ox + 60, oy + 20, 12, 0, 180),
    ellipse("E1", ox + 90, oy + 20, 10, 0, 0.5),
    poly("P1", [[ox + 110, oy], [ox + 130, oy, 1], [ox + 130, oy + 20], [ox + 110, oy + 20]]),
    spline("S1", [[ox + 150, oy], [ox + 160, oy + 20], [ox + 170, oy]]),
  ];
  const headEntities = [
    line("L1", ox + 0.145, oy + 0.25, ox + 0.145, oy + 40.25), // shifted 0.02 mm in X
    line("L2", ox + 10, oy, ox + 50, oy),
    circle("C1", ox + 25.55, oy + 20.4, 10), // moved 0.25 mm in X
    arc("A1", ox + 60, oy + 20, 12, 0, 180),
    ellipse("E1", ox + 90, oy + 20, 10, 0, 0.5),
    poly("P1", [[ox + 110, oy], [ox + 130, oy, 1], [ox + 130, oy + 20], [ox + 110, oy + 20]]),
    spline("S1", [[ox + 150, oy], [ox + 160, oy + 20], [ox + 170, oy]]),
  ];

  const result = await compare(dxf(baseEntities), dxf(headEntities), noCad, defaults);
  const { scene, report } = result;

  // All rendered positions are compact Float32 centered near (0, 0).
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const m of scene.meshes) {
    assert.ok(m.positions instanceof Float32Array);
    for (let i = 0; i < m.positions.length; i += 3) {
      minX = Math.min(minX, m.positions[i]);
      maxX = Math.max(maxX, m.positions[i]);
      minY = Math.min(minY, m.positions[i + 1]);
      maxY = Math.max(maxY, m.positions[i + 1]);
    }
  }
  assert.ok(Math.abs((minX + maxX) / 2) < 1, `expected centered X, got [${minX}, ${maxX}]`);
  assert.ok(Math.abs((minY + maxY) / 2) < 1, `expected centered Y, got [${minY}, ${maxY}]`);
  assert.ok(maxX - minX > 150 && maxX - minX < 180);

  // Vertical line retains exact sub-mm alignment, perpendicular width normals, and pickability.
  const baseLineOcc = scene.base.find((o) => o.name === "LINE L1");
  const headLineOcc = scene.head.find((o) => o.name === "LINE L1");
  const baseLineG = lineGeometry(scene.meshes[baseLineOcc.g]);
  const headLineG = lineGeometry(scene.meshes[headLineOcc.g]);
  const bl = ringCenters(baseLineG);
  const hl = ringCenters(headLineG);
  assert.equal(bl.length, 2);
  assert.ok(Math.abs(bl[0][0] - bl[1][0]) < 1e-4, "vertical line stays vertical");
  assert.ok(Math.abs(bl[1][1] - bl[0][1] - 40) < 1e-3, "vertical line keeps full length");
  assert.ok(Math.abs(Math.abs(bl[0][2]) - 1) < 1e-4 && Math.abs(bl[0][3]) < 1e-4, "vertical line has horizontal stroke normal");
  assert.ok(Math.abs(hl[0][0] - bl[0][0] - 0.02) < 1e-3, "0.02 mm shift preserved in Float32 render buffer");

  viewHeight.value = 500;
  const lineMesh = new Mesh(baseLineG);
  const camera = new PerspectiveCamera(35, 1, 0.1, 1e5);
  camera.position.set(bl[0][0], (bl[0][1] + bl[1][1]) / 2, 100);
  camera.updateMatrixWorld();
  const hits = [];
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(0, 0), camera);
  pickLine.call(lineMesh, ray, hits);
  assert.equal(hits.length, 1, "rebased vertical line is pickable");

  // Circle retains smooth curvature (no 0.5 mm Float32 staircase).
  const circleOcc = scene.base.find((o) => o.name === "CIRCLE C1");
  const cPts = ringCenters(lineGeometry(scene.meshes[circleOcc.g]));
  const ccx = (Math.min(...cPts.map((p) => p[0])) + Math.max(...cPts.map((p) => p[0]))) / 2;
  const ccy = (Math.min(...cPts.map((p) => p[1])) + Math.max(...cPts.map((p) => p[1]))) / 2;
  assert.ok(cPts.length > 60);
  for (const [x, y] of cPts) {
    assert.ok(Math.abs(Math.hypot(x - ccx, y - ccy) - 10) < 1e-3, `circle point off radius: ${Math.hypot(x - ccx, y - ccy)}`);
  }

  // Arc retains smooth curvature and exact radius.
  const arcOcc = scene.base.find((o) => o.name === "ARC A1");
  const aPts = ringCenters(lineGeometry(scene.meshes[arcOcc.g]));
  const acx = (Math.min(...aPts.map((p) => p[0])) + Math.max(...aPts.map((p) => p[0]))) / 2;
  const acy = Math.min(...aPts.map((p) => p[1]));
  assert.ok(aPts.length > 30);
  for (const [x, y] of aPts) {
    assert.ok(Math.abs(Math.hypot(x - acx, y - acy) - 12) < 1e-3);
  }

  // Ellipse, bulged LWPOLYLINE, and spline stay centered and retain their proportions.
  const ellipseOcc = scene.base.find((o) => o.name === "ELLIPSE E1");
  const ePts = ringCenters(lineGeometry(scene.meshes[ellipseOcc.g]));
  const eWidth = Math.max(...ePts.map((p) => p[0])) - Math.min(...ePts.map((p) => p[0]));
  const eHeight = Math.max(...ePts.map((p) => p[1])) - Math.min(...ePts.map((p) => p[1]));
  assert.ok(Math.abs(eWidth - 20) < 0.01 && Math.abs(eHeight - 10) < 0.01);

  const polyOcc = scene.base.find((o) => o.name === "LWPOLYLINE P1");
  const pPts = ringCenters(lineGeometry(scene.meshes[polyOcc.g]));
  assert.ok(pPts.length > 30, "bulged polyline arc is subdivided");
  const pWidth = Math.max(...pPts.map((p) => p[0])) - Math.min(...pPts.map((p) => p[0]));
  assert.ok(Math.abs(pWidth - 30) < 0.01, `expected bulged width 30, got ${pWidth}`);

  const splineOcc = scene.base.find((o) => o.name === "SPLINE S1");
  const sPts = ringCenters(lineGeometry(scene.meshes[splineOcc.g]));
  assert.ok(sPts.length > 20);
  const sWidth = Math.max(...sPts.map((p) => p[0])) - Math.min(...sPts.map((p) => p[0]));
  assert.ok(Math.abs(sWidth - 20) < 0.01);

  // Reported coordinates stay at original full-precision world coordinates.
  const circleChange = report.changes.find((c) => c.name === "CIRCLE C1" && c.field === "center (mm)");
  assert.ok(circleChange, JSON.stringify(report.changes));
  assert.equal(circleChange.before, `${ox + 25.3}, ${oy + 20.4}`);
  assert.equal(circleChange.after, `${ox + 25.55}, ${oy + 20.4}`);
  const lineChange = report.changes.find((c) => c.name === "LINE L1" && c.field === "point 1 (mm)");
  assert.ok(lineChange);
  assert.equal(lineChange.before, `${ox + 0.125}, ${oy + 0.25}`);
  assert.equal(lineChange.after, `${ox + 0.145}, ${oy + 0.25}`);

  // Packed shared review validates cleanly.
  const opened = packRoundTrip("far-mm", result, defaults);
  assert.equal(opened.report.changes.length, report.changes.length);
  assert.equal(opened.scene.meshes.length, scene.meshes.length);
});

test("DXF in map coordinates (metres, > 5e9 mm) renders intact and validates through pack/openResult", async () => {
  // UTM-like coordinates in metres -> scaled to mm (581,234,567 mm, 5,412,345,678 mm).
  // Note Y > FAR (1e9 mm) in checkResult.ts!
  const mx = 581234.567, my = 5412345.678;
  const settings = { base: "m", head: "m", tolerance: defaults.tolerance };
  const baseEntities = [
    line("V1", mx, my, mx, my + 0.2), // 200 mm vertical line (would vanish at 512 mm Float32 ULP!)
    circle("H1", mx + 0.5, my + 0.1, 0.05), // 50 mm radius circle (would collapse to a point!)
    arc("A1", mx + 1.0, my + 0.1, 0.15, 0, 180), // 150 mm radius arc
  ];
  const headEntities = [
    line("V1", mx, my, mx, my + 0.2),
    circle("H1", mx + 0.51, my + 0.1, 0.05), // moved 10 mm in X
    arc("A1", mx + 1.0, my + 0.1, 0.15, 0, 180),
  ];

  const result = await compare(dxf(baseEntities, "map-old.dxf", 6), dxf(headEntities, "map-new.dxf", 6), noCad, settings);
  const { scene, report } = result;

  // All rendered positions are small Float32 values centered near (0, 0).
  for (const m of scene.meshes) {
    assert.ok(m.positions instanceof Float32Array);
    for (const v of m.positions) assert.ok(Math.abs(v) < 2000, `expected centered coord, got ${v}`);
  }

  // 200 mm vertical line keeps its vertical alignment and length.
  const vOcc = scene.base.find((o) => o.name === "LINE V1");
  const vPts = ringCenters(lineGeometry(scene.meshes[vOcc.g]));
  assert.equal(vPts.length, 2);
  assert.ok(Math.abs(vPts[0][0] - vPts[1][0]) < 1e-3);
  assert.ok(Math.abs(vPts[1][1] - vPts[0][1] - 200) < 0.05, `expected 200 mm length, got ${vPts[1][1] - vPts[0][1]}`);
  assert.ok(Math.abs(Math.abs(vPts[0][2]) - 1) < 1e-4 && Math.abs(vPts[0][3]) < 1e-4);

  // 50 mm circle does not collapse and keeps accurate radius.
  const cOcc = scene.base.find((o) => o.name === "CIRCLE H1");
  const cPts = ringCenters(lineGeometry(scene.meshes[cOcc.g]));
  const ccx = (Math.min(...cPts.map((p) => p[0])) + Math.max(...cPts.map((p) => p[0]))) / 2;
  const ccy = (Math.min(...cPts.map((p) => p[1])) + Math.max(...cPts.map((p) => p[1]))) / 2;
  assert.ok(cPts.length > 60);
  for (const [x, y] of cPts) {
    assert.ok(Math.abs(Math.hypot(x - ccx, y - ccy) - 50) < 0.05, `map circle off radius: ${Math.hypot(x - ccx, y - ccy)}`);
  }

  // 150 mm arc retains smooth curvature.
  const aOcc = scene.base.find((o) => o.name === "ARC A1");
  const aPts = ringCenters(lineGeometry(scene.meshes[aOcc.g]));
  const acx = (Math.min(...aPts.map((p) => p[0])) + Math.max(...aPts.map((p) => p[0]))) / 2;
  const acy = Math.min(...aPts.map((p) => p[1]));
  assert.ok(aPts.length > 30);
  for (const [x, y] of aPts) {
    assert.ok(Math.abs(Math.hypot(x - acx, y - acy) - 150) < 0.05);
  }

  // Reported coordinates stay at original world coordinates in mm.
  const change = report.changes.find((c) => c.name === "CIRCLE H1" && c.field === "center (mm)");
  assert.ok(change, JSON.stringify(report.changes));
  assert.equal(change.before, "581235067, 5412345778");
  assert.equal(change.after, "581235077, 5412345778");

  // Packing and validation succeed despite original coordinates exceeding checkResult's FAR (1e9).
  const opened = packRoundTrip("map-m", result, settings);
  assert.equal(opened.report.changes[0].before, "581235067, 5412345778");
});

test("shared center uses the combined bounding box of both drawings together", async () => {
  const ox = 5812345, oy = 412345;
  // base spans [ox, ox+100]; head adds an entity spanning [ox+300, ox+400] -> combined center x = ox+200.
  const baseEntities = [line("A", ox, oy, ox + 100, oy)];
  const headEntities = [line("A", ox, oy, ox + 100, oy), line("B", ox + 300, oy, ox + 400, oy)];
  const { scene, report } = await compare(dxf(baseEntities), dxf(headEntities), noCad, defaults);
  const aPts = ringCenters(lineGeometry(scene.meshes[scene.base[0].g]));
  const bPts = ringCenters(lineGeometry(scene.meshes[scene.head[1].g]));
  assert.ok(Math.abs(aPts[0][0] - -200) < 1e-3 && Math.abs(aPts[1][0] - -100) < 1e-3, JSON.stringify(aPts));
  assert.ok(Math.abs(bPts[0][0] - 100) < 1e-3 && Math.abs(bPts[1][0] - 200) < 1e-3, JSON.stringify(bPts));
  assert.equal(report.counts.added, 1);
});

test("rounded LWPOLYLINE corners rebase cleanly around (5812345, 412345)", async () => {
  const ox = 5812345, oy = 412345;
  const bulge = Math.SQRT2 - 1; // 90 deg CCW fillet of radius 5
  const r = 5;
  const corners = [
    [ox, oy + r, bulge],
    [ox + r, oy],
    [ox + 40, oy],
    [ox + 40, oy + 30],
    [ox, oy + 30],
  ];
  const { scene } = await compare(dxf([poly("RP", corners)]), dxf([poly("RP", corners)]), noCad, defaults);
  const pts = ringCenters(lineGeometry(scene.meshes[scene.base[0].g]));
  assert.ok(pts.length > 15, `expected rounded corner subdivision, got ${pts.length}`);
  const width = Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]));
  const height = Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
  assert.ok(Math.abs(width - 40) < 0.01 && Math.abs(height - 30) < 0.01, `${width} x ${height}`);
});

test("records() preserves near-origin coordinates and rebases far Float64 record items without shape", () => {
  const makeDoc = (x, y) => ({
    items: new Map([
      ["p", {
        name: "part",
        level: "link",
        fields: new Map(),
        parts: [{
          name: "part",
          node: "part",
          path: ["part"],
          positions: new Float64Array([x, y, 0, x + 0.25, y, 0, x, y + 10, 0]),
          index: new Uint32Array([0, 1, 2]),
        }],
      }],
    ]),
    notes: [],
  });
  // Near origin: unchanged world space.
  const near = records(makeDoc(50, 30), makeDoc(50, 30));
  assert.equal(near.scene.meshes[0].positions[0], 50);
  assert.equal(near.scene.meshes[0].positions[1], 30);

  // Far origin: rebased in Float64 before Float32 conversion, keeping 0.25 mm edge.
  const far = records(makeDoc(5812345.1, 412345.2), makeDoc(5812345.1, 412345.2));
  const p = far.scene.meshes[0].positions;
  assert.ok(p instanceof Float32Array);
  assert.ok(Math.abs(p[0]) < 1 && Math.abs(p[1]) < 10);
  assert.ok(Math.abs(p[3] - p[0] - 0.25) < 1e-5, `expected 0.25, got ${p[3] - p[0]}`);
});
