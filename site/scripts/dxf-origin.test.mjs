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

const dxf = (entities, name = "plan.dxf", unitCode, blocks = []) => {
  const header = unitCode !== undefined
    ? ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", String(unitCode), "0", "ENDSEC"]
    : [];
  const blockSection = blocks.length
    ? [
        "0", "SECTION", "2", "BLOCKS",
        ...blocks.flatMap(([blockName, base, body]) => [
          "0", "BLOCK", "8", "0", "2", blockName, "70", "0", 10, base[0], 20, base[1], 30, 0,
          ...body.flat(),
          "0", "ENDBLK",
        ]),
        "0", "ENDSEC",
      ]
    : [];
  const text = [
    ...header,
    ...blockSection,
    "0", "SECTION", "2", "ENTITIES",
    ...entities.flat().map(String),
    "0", "ENDSEC", "0", "EOF",
  ].join("\n");
  return { name, bytes: new TextEncoder().encode(text) };
};

const line = (h, x1, y1, x2, y2, extra = []) => ["0", "LINE", "5", h, "8", "0", 10, x1, 20, y1, 11, x2, 21, y2, ...extra];
const circle = (h, x, y, r, extra = []) => ["0", "CIRCLE", "5", h, "8", "0", 10, x, 20, y, 40, r, ...extra];
const arc = (h, x, y, r, start, end, extra = []) => ["0", "ARC", "5", h, "8", "0", 10, x, 20, y, 40, r, 50, start, 51, end, ...extra];
const ellipse = (h, x, y, mx, my, ratio, start = 0, end = 2 * Math.PI, extra = []) => [
  "0", "ELLIPSE", "5", h, "8", "0", 10, x, 20, y, 11, mx, 21, my, 40, ratio, 41, start, 42, end, ...extra,
];
const poly = (h, corners, closed = true, extra = []) => [
  "0", "LWPOLYLINE", "5", h, "8", "0", 90, corners.length, 70, closed ? 1 : 0,
  ...corners.flatMap(([x, y, b]) => [10, x, 20, y, ...(b ? [42, b] : [])]),
  ...extra,
];
const spline = (h, pts) => [
  "0", "SPLINE", "5", h, "8", "0", 70, 8, 71, 2, 72, pts.length + 3, 73, pts.length, 74, 0,
  ...[0, 0, 0, ...Array.from({ length: pts.length - 3 }, (_, i) => i + 1), pts.length - 2, pts.length - 2, pts.length - 2].flatMap((k) => [40, k]),
  ...pts.flatMap(([x, y]) => [10, x, 20, y, 30, 0]),
];
const fitSpline = (h, pts) => [
  "0", "SPLINE", "5", h, "8", "0", 70, 8, 71, 3, 72, 0, 73, 0, 74, pts.length,
  ...pts.flatMap(([x, y]) => [11, x, 21, y, 31, 0]),
];
const insert = (h, name, x, y, extra = []) => ["0", "INSERT", "5", h, "8", "0", "2", name, 10, x, 20, y, 30, 0, ...extra];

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

function bboxOf(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function tubeRadiusOf(meshData) {
  // First ring vertices lie on a circle of tubeRadius in the plane perpendicular to the tangent.
  const p = meshData.positions;
  const cx = (p[0] + p[9]) / 2, cy = (p[1] + p[10]) / 2, cz = (p[2] + p[11]) / 2;
  return Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz);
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

  const oldViewHeight = viewHeight.value;
  try {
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
  } finally {
    viewHeight.value = oldViewHeight;
  }

  // Circle retains smooth curvature (no 0.5 mm Float32 staircase).
  const circleOcc = scene.base.find((o) => o.name === "CIRCLE C1");
  const cPts = ringCenters(lineGeometry(scene.meshes[circleOcc.g]));
  const cBox = bboxOf(cPts);
  const ccx = (cBox.minX + cBox.maxX) / 2, ccy = (cBox.minY + cBox.maxY) / 2;
  assert.ok(cPts.length > 60);
  for (const [x, y] of cPts) {
    assert.ok(Math.abs(Math.hypot(x - ccx, y - ccy) - 10) < 1e-3, `circle point off radius: ${Math.hypot(x - ccx, y - ccy)}`);
  }

  // Arc retains smooth curvature and exact radius.
  const arcOcc = scene.base.find((o) => o.name === "ARC A1");
  const aPts = ringCenters(lineGeometry(scene.meshes[arcOcc.g]));
  const aBox = bboxOf(aPts);
  const acx = (aBox.minX + aBox.maxX) / 2, acy = aBox.minY;
  assert.ok(aPts.length > 30);
  for (const [x, y] of aPts) {
    assert.ok(Math.abs(Math.hypot(x - acx, y - acy) - 12) < 1e-3);
  }

  // Ellipse, bulged LWPOLYLINE, and spline stay centered and retain their proportions.
  const ellipseOcc = scene.base.find((o) => o.name === "ELLIPSE E1");
  const eBox = bboxOf(ringCenters(lineGeometry(scene.meshes[ellipseOcc.g])));
  assert.ok(Math.abs(eBox.maxX - eBox.minX - 20) < 0.01 && Math.abs(eBox.maxY - eBox.minY - 10) < 0.01);

  const polyOcc = scene.base.find((o) => o.name === "LWPOLYLINE P1");
  const pPts = ringCenters(lineGeometry(scene.meshes[polyOcc.g]));
  const pBox = bboxOf(pPts);
  assert.ok(pPts.length > 30, "bulged polyline arc is subdivided");
  assert.ok(Math.abs(pBox.maxX - pBox.minX - 30) < 0.01, `expected bulged width 30, got ${pBox.maxX - pBox.minX}`);

  const splineOcc = scene.base.find((o) => o.name === "SPLINE S1");
  const sPts = ringCenters(lineGeometry(scene.meshes[splineOcc.g]));
  const sBox = bboxOf(sPts);
  assert.ok(sPts.length > 20);
  assert.ok(Math.abs(sBox.maxX - sBox.minX - 20) < 0.01);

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

test("DXF in map coordinates (metres, > 5e9 mm) renders intact on both sides and validates through pack/openResult", async () => {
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

  // 50 mm circle on both base and head keeps accurate radius and +10 mm X shift.
  const baseCircle = ringCenters(lineGeometry(scene.meshes[scene.base.find((o) => o.name === "CIRCLE H1").g]));
  const headCircle = ringCenters(lineGeometry(scene.meshes[scene.head.find((o) => o.name === "CIRCLE H1").g]));
  const baseBox = bboxOf(baseCircle), headBox = bboxOf(headCircle);
  const bcx = (baseBox.minX + baseBox.maxX) / 2, bcy = (baseBox.minY + baseBox.maxY) / 2;
  const hcx = (headBox.minX + headBox.maxX) / 2, hcy = (headBox.minY + headBox.maxY) / 2;
  assert.ok(baseCircle.length > 60 && headCircle.length > 60);
  for (const [x, y] of baseCircle) {
    assert.ok(Math.abs(Math.hypot(x - bcx, y - bcy) - 50) < 0.05, `base map circle off radius: ${Math.hypot(x - bcx, y - bcy)}`);
  }
  for (const [x, y] of headCircle) {
    assert.ok(Math.abs(Math.hypot(x - hcx, y - hcy) - 50) < 0.05, `head map circle off radius: ${Math.hypot(x - hcx, y - hcy)}`);
  }
  assert.ok(Math.abs(hcx - bcx - 10) < 0.05, `expected +10 mm X shift on head circle, got ${hcx - bcx}`);

  // 150 mm arc retains smooth curvature.
  const aOcc = scene.base.find((o) => o.name === "ARC A1");
  const aPts = ringCenters(lineGeometry(scene.meshes[aOcc.g]));
  const aBox = bboxOf(aPts);
  const acx = (aBox.minX + aBox.maxX) / 2, acy = aBox.minY;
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

test("rounded LWPOLYLINE corners keep exact fillet radius and center around (5812345, 412345)", async () => {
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
  const box = bboxOf(pts);
  assert.ok(Math.abs(box.maxX - box.minX - 40) < 0.01 && Math.abs(box.maxY - box.minY - 30) < 0.01);
  // Fillet center is (minX + r, minY + r); every point in the lower-left fillet quadrant sits on radius r.
  const fcx = box.minX + r, fcy = box.minY + r;
  const filletPts = pts.filter(([x, y]) => x < fcx - 1e-3 && y < fcy - 1e-3);
  assert.ok(filletPts.length >= 10, `expected smooth fillet arc, got ${filletPts.length} points`);
  for (const [x, y] of filletPts) {
    assert.ok(Math.abs(Math.hypot(x - fcx, y - fcy) - r) < 1e-3, `fillet point off radius: ${Math.hypot(x - fcx, y - fcy)}`);
  }
});

test("rotated and mirrored far-origin drawings keep base untransformed when rebased", async () => {
  const ox = 5812345, oy = 412345;
  // Asymmetric plate with 10 holes so laidOut detects whole-drawing mirroring/rotation.
  const makePlate = (to) => {
    const holes = [[10, 10], [22, 12], [35, 11], [48, 15], [62, 12], [75, 18], [88, 14], [25, 38], [55, 42], [80, 48]];
    const corners = [[0, 0], [100, 0], [100, 60], [0, 60]].map(to);
    return [poly("OUT", corners), ...holes.map((p, i) => circle("H" + i, ...to(p), 3))];
  };
  // Base is drawn at (ox, oy)..(ox+100, oy+60); head is mirrored top-to-bottom across y=oy.
  const basePlate = makePlate(([x, y]) => [ox + x, oy + y]);
  const headPlate = makePlate(([x, y]) => [ox + x, oy - y]);
  const { scene, report } = await compare(dxf(basePlate), dxf(headPlate), noCad, defaults);
  assert.equal(report.changes[0].field, "mirrored");

  const baseOut = bboxOf(ringCenters(lineGeometry(scene.meshes[scene.base.find((o) => o.name === "LWPOLYLINE OUT").g])));
  const headOut = bboxOf(ringCenters(lineGeometry(scene.meshes[scene.head.find((o) => o.name === "LWPOLYLINE OUT").g])));
  // Combined Y spans [oy-60, oy+60] -> centered at oy; base stays in [0, +60], head in [-60, 0].
  assert.ok(Math.abs(baseOut.minY) < 0.05 && Math.abs(baseOut.maxY - 60) < 0.05, JSON.stringify(baseOut));
  assert.ok(Math.abs(headOut.minY - -60) < 0.05 && Math.abs(headOut.maxY) < 0.05, JSON.stringify(headOut));
  // Reported hole positions stay at original world coordinates.
  assert.equal(report.changes[0].after.startsWith("top to bottom"), true);

  // Rotate 90° around (ox, oy): base stays wide (100×60), head renders tall (60×100).
  const rotPlate = makePlate(([x, y]) => [ox - y, oy + x]);
  const rotResult = await compare(dxf(basePlate), dxf(rotPlate), noCad, defaults);
  assert.equal(rotResult.report.registration?.rotation_deg, 90);
  const rotBase = bboxOf(ringCenters(lineGeometry(rotResult.scene.meshes[rotResult.scene.base.find((o) => o.name === "LWPOLYLINE OUT").g])));
  const rotHead = bboxOf(ringCenters(lineGeometry(rotResult.scene.meshes[rotResult.scene.head.find((o) => o.name === "LWPOLYLINE OUT").g])));
  assert.ok(Math.abs(rotBase.maxX - rotBase.minX - 100) < 0.05 && Math.abs(rotBase.maxY - rotBase.minY - 60) < 0.05, JSON.stringify(rotBase));
  assert.ok(Math.abs(rotHead.maxX - rotHead.minX - 60) < 0.05 && Math.abs(rotHead.maxY - rotHead.minY - 100) < 0.05, JSON.stringify(rotHead));
});

test("INSERT blocks (nested, rotated, scaled, gridded) and mirrored entities rebase cleanly at far origin", async () => {
  const ox = 5812345, oy = 412345;
  const blocks = [
    ["PIN", [0, 0], [circle("C0", 0, 0, 2), line("L0", 0, -4, 0, 4)]],
    ["PAIR", [0, 0], [insert("I0", "PIN", 0, 0), insert("I1", "PIN", 10, 0, [41, 2, 42, 2, 50, 90])]],
  ];
  const entities = [
    insert("TOP", "PAIR", ox, oy, [70, 2, 71, 1, 44, 30, 45, 0]),
    arc("MA", -ox - 50, oy + 20, 8, 0, 90, [210, 0, 220, 0, 230, -1]), // mirrored arc lands at (ox+50, oy+20)
  ];
  const { scene } = await compare(dxf(entities, "b.dxf", undefined, blocks), dxf(entities, "h.dxf", undefined, blocks), noCad, defaults);
  assert.equal(scene.base.length, 9); // 2×2×2 from nested gridded blocks + 1 mirrored arc
  for (const m of scene.meshes) {
    for (const v of m.positions) assert.ok(Math.abs(v) < 200, `expected centered block vertex, got ${v}`);
  }
  const arcPts = ringCenters(lineGeometry(scene.meshes[scene.base.find((o) => o.name === "ARC MA").g]));
  const aBox = bboxOf(arcPts);
  assert.ok(Math.abs(aBox.maxX - aBox.minX - 8) < 0.05 && Math.abs(aBox.maxY - aBox.minY - 8) < 0.05, JSON.stringify(aBox));
  // Scaled/rotated PIN circle has radius 4 mm (2 * scale 2).
  const scaledCircle = scene.base.find((o) => o.name.endsWith("CIRCLE C0") && bboxOf(ringCenters(lineGeometry(scene.meshes[o.g]))).maxX - bboxOf(ringCenters(lineGeometry(scene.meshes[o.g]))).minX > 6);
  assert.ok(scaledCircle, "expected scaled nested block circle");
  const scPts = ringCenters(lineGeometry(scene.meshes[scaledCircle.g]));
  const scBox = bboxOf(scPts);
  const sccx = (scBox.minX + scBox.maxX) / 2, sccy = (scBox.minY + scBox.maxY) / 2;
  for (const [x, y] of scPts) assert.ok(Math.abs(Math.hypot(x - sccx, y - sccy) - 4) < 1e-3);
});

test("partial ELLIPSE (ratio < 0, angle >= 180), fit-point SPLINE, and mixed mm/um units preserve geometry and tubeRadius", async () => {
  const ox = 5812345, oy = 412345;
  const baseEntities = [
    ellipse("E1", ox + 20, oy + 20, -10, -5, -0.5, Math.PI / 6, Math.PI), // negative ratio, axis > 180°
    fitSpline("FS", [[ox + 50, oy], [ox + 60, oy + 15], [ox + 75, oy + 5], [ox + 90, oy + 20]]),
  ];
  const { scene } = await compare(dxf(baseEntities), dxf(baseEntities), noCad, defaults);
  const ePts = ringCenters(lineGeometry(scene.meshes[scene.base.find((o) => o.name === "ELLIPSE E1").g]));
  assert.ok(ePts.length > 20);
  const eBox = bboxOf(ePts);
  assert.ok(eBox.maxX - eBox.minX > 5 && eBox.maxY - eBox.minY > 5, JSON.stringify(eBox));
  const fsPts = ringCenters(lineGeometry(scene.meshes[scene.base.find((o) => o.name === "SPLINE FS").g]));
  assert.ok(fsPts.length > 20);
  const fsBox = bboxOf(fsPts);
  assert.ok(Math.abs(fsBox.maxX - fsBox.minX - 40) < 0.05 && Math.abs(fsBox.maxY - fsBox.minY - 20) < 0.05, JSON.stringify(fsBox));

  // Mixed $INSUNITS: base in mm (scale=1 -> tubeRadius=0.15), head in um (scale=0.001 -> tubeRadius=0.00015).
  const mmFile = dxf([line("L", ox, oy, ox + 10, oy)], "base-mm.dxf", 4);
  const umFile = dxf([line("L", ox * 1000, oy * 1000, (ox + 10) * 1000, oy * 1000)], "head-um.dxf", 13);
  const mixed = await compare(mmFile, umFile, noCad, defaults);
  assert.ok(Math.abs(tubeRadiusOf(mixed.scene.meshes[mixed.scene.base[0].g]) - 0.15) < 1e-4);
  assert.ok(Math.abs(tubeRadiusOf(mixed.scene.meshes[mixed.scene.head[0].g]) - 0.00015) < 1e-6);
});

test("REBASE_AT boundary (49999 vs symmetric ±100000) and empty/non-finite direct records() inputs", async () => {
  // Below REBASE_AT (50,000): world-space coordinates preserved.
  const below = await compare(dxf([line("L", 49990, 0, 49999, 0)]), dxf([line("L", 49990, 0, 49999, 0)]), noCad, defaults);
  assert.ok(Math.abs(below.scene.meshes[0].positions[0] - 49990) < 0.05);

  // Symmetric ±100,000: maxAbs >= REBASE_AT triggers clean handling with center (0, 0).
  const sym = await compare(dxf([line("L", -100000, 0, 100000, 0)]), dxf([line("L", -100000, 0, 100000, 0)]), noCad, defaults);
  const sPts = ringCenters(lineGeometry(sym.scene.meshes[0]));
  assert.ok(Math.abs(sPts[0][0] - -100000) < 1 && Math.abs(sPts[1][0] - 100000) < 1);

  // Empty documents.
  const empty = records({ items: new Map(), notes: [] }, { items: new Map(), notes: [] });
  assert.equal(empty.scene.meshes.length, 0);
  assert.equal(empty.report.changes.length, 0);

  // Non-finite coordinate input does not produce NaN/Infinity origin subtraction.
  const bad = {
    items: new Map([
      ["bad", {
        name: "bad",
        level: "link",
        fields: new Map(),
        parts: [{
          name: "bad",
          node: "bad",
          path: ["bad"],
          positions: new Float64Array([5812345, NaN, 0, 5812346, 0, 0, 5812345, 1, 0]),
          index: new Uint32Array([0, 1, 2]),
        }],
      }],
    ]),
    notes: [],
  };
  const badOut = records(bad, bad);
  assert.equal(badOut.scene.meshes[0].positions[0], 5812345);
  assert.ok(Number.isNaN(badOut.scene.meshes[0].positions[1]));
});

test("records() preserves near-origin coordinates and rebases far Float64 record items without shape", () => {
  const makeDoc = (x, y, z = 0) => ({
    items: new Map([
      ["p", {
        name: "part",
        level: "link",
        fields: new Map(),
        parts: [{
          name: "part",
          node: "part",
          path: ["part"],
          positions: new Float64Array([x, y, z, x + 0.25, y, z, x, y + 10, z]),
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

  // Far origin (including Z): rebased in Float64 before Float32 conversion, keeping 0.25 mm edge.
  const far = records(makeDoc(5812345.1, 412345.2, 100000), makeDoc(5812345.1, 412345.2, 100000));
  const p = far.scene.meshes[0].positions;
  assert.ok(p instanceof Float32Array);
  assert.ok(Math.abs(p[0]) < 1 && Math.abs(p[1]) < 10 && Math.abs(p[2]) < 1);
  assert.ok(Math.abs(p[3] - p[0] - 0.25) < 1e-5, `expected 0.25, got ${p[3] - p[0]}`);
});
