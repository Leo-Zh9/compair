import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { flatten, OCCT_PARAMS, unbroken } from "../src/approx/flatten.ts";
import {
  chooseWorkerPlan,
  mat4Det3,
  planStepSplit,
  stitchSplitResults,
  transformPositions,
} from "../src/formats/stepSplit.ts";

const require = createRequire(import.meta.url);
let kernel;
const getKernel = async () => (kernel ??= await require("occt-import-js")());
const enc = (s) => new TextEncoder().encode(s);

function loadFixture(relPath) {
  return new Uint8Array(readFileSync(new URL(relPath, import.meta.url)));
}

function tessellateDefinitions(api, plan) {
  const results = new Map();
  for (const def of plan.definitions) {
    const r = api.ReadStepFile(def.stepBytes, OCCT_PARAMS);
    assert.equal(r.success, true, `occt-import-js failed on def ${def.defId} (${def.name})`);
    results.set(def.defId, {
      defId: def.defId,
      meshes: r.meshes.map((m) => ({
        name: unbroken(m.name || def.name || ""),
        positions: Float64Array.from(m.attributes.position.array),
        normals: m.attributes.normal?.array ? Float64Array.from(m.attributes.normal.array) : undefined,
        index: Uint32Array.from(m.index.array),
        color: m.color ? [...m.color] : undefined,
        brep_faces: m.brep_faces?.map((f) => ({
          first: f.first,
          last: f.last,
          color: f.color ? [...f.color] : f.color,
        })),
      })),
    });
  }
  return results;
}

function toFlatParts(root, meshes) {
  return flatten(
    root,
    meshes.map((m) => ({
      name: m.name || "",
      positions: Float32Array.from(m.attributes.position.array),
      index: Uint32Array.from(m.index.array),
      undrawn: 0,
      faces: m.brep_faces?.length,
      painted: [],
    })),
  ).parts;
}

function bboxOf(meshes) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const m of meshes) {
    const p = m.attributes.position.array;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function meshStats(meshes) {
  let verts = 0;
  let tris = 0;
  let faces = 0;
  for (const m of meshes) {
    verts += m.attributes.position.array.length / 3;
    tris += m.index.array.length / 3;
    faces += m.brep_faces?.length ?? 0;
  }
  return { count: meshes.length, verts, tris, faces, bbox: bboxOf(meshes) };
}

function signedVolume(mesh) {
  const p = mesh.attributes.position.array;
  const idx = mesh.index.array;
  let vol = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    vol +=
      (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) /
      6;
  }
  return vol;
}

function maxVertexDeviation(meshesA, meshesB) {
  const extract = (meshes) => {
    const pts = [];
    for (const m of meshes) {
      const p = m.attributes.position.array;
      for (let i = 0; i < p.length; i += 3) pts.push([p[i], p[i + 1], p[i + 2]]);
    }
    return pts;
  };
  const a = extract(meshesA);
  const b = extract(meshesB);
  const directed = (src, dst) => {
    let worst = 0;
    for (const [x, y, z] of src) {
      let best = Infinity;
      for (const [u, v, w] of dst) {
        const d = (x - u) ** 2 + (y - v) ** 2 + (z - w) ** 2;
        if (d < best) best = d;
      }
      if (best > worst) worst = best;
    }
    return Math.sqrt(worst);
  };
  return Math.max(directed(a, b), directed(b, a));
}

function assertBboxClose(a, b, tol = 1e-4, label = "") {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a.min[i] - b.min[i]) <= tol, `${label} min[${i}] delta=${Math.abs(a.min[i] - b.min[i])}`);
    assert.ok(Math.abs(a.max[i] - b.max[i]) <= tol, `${label} max[${i}] delta=${Math.abs(a.max[i] - b.max[i])}`);
  }
}

function assertVecClose(a, b, tol = 1e-9, label = "") {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a[i] - b[i]) <= tol, `${label}[${i}]: ${a[i]} vs ${b[i]}`);
  }
}

// ---------------------------------------------------------------------------
// Synthetic STEP builders
// ---------------------------------------------------------------------------

function makeUnitContext(id, unit = "mm") {
  if (unit === "inch") {
    return [
      `#${id} = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${id + 1},#${id + 2},#${id + 3})) REPRESENTATION_CONTEXT('Context #1','3D Context') );`,
      `#${id + 1} = ( CONVERSION_BASED_UNIT('INCH',#${id + 4}) LENGTH_UNIT() NAMED_UNIT(#${id + 5}) );`,
      `#${id + 2} = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );`,
      `#${id + 3} = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );`,
      `#${id + 4} = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#${id + 6});`,
      `#${id + 5} = DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);`,
      `#${id + 6} = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );`,
    ];
  }
  return [
    `#${id} = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${id + 1},#${id + 2},#${id + 3})) REPRESENTATION_CONTEXT('Context #1','3D Context') );`,
    `#${id + 1} = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );`,
    `#${id + 2} = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );`,
    `#${id + 3} = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );`,
  ];
}

function makeBoxShell(base, x0, y0, z0, x1, y1, z1, { open = false, inward = false } = {}) {
  const lines = [];
  let next = base;
  const pt = (x, y, z) => { const id = next++; lines.push(`#${id} = CARTESIAN_POINT('',(${x}.,${y}.,${z}.));`); return id; };
  const vp = (pId) => { const id = next++; lines.push(`#${id} = VERTEX_POINT('',#${pId});`); return id; };
  const dir = (x, y, z) => { const id = next++; lines.push(`#${id} = DIRECTION('',(${x}.,${y}.,${z}.));`); return id; };
  const vec = (dId, mag = 1) => { const id = next++; lines.push(`#${id} = VECTOR('',#${dId},${mag}.);`); return id; };
  const line = (pId, vId) => { const id = next++; lines.push(`#${id} = LINE('',#${pId},#${vId});`); return id; };
  const edge = (va, vb, cId) => { const id = next++; lines.push(`#${id} = EDGE_CURVE('',#${va},#${vb},#${cId},.T.);`); return id; };
  const oedge = (eId, sense) => { const id = next++; lines.push(`#${id} = ORIENTED_EDGE('',*,*,#${eId},${sense ? ".T." : ".F."});`); return id; };
  const axis2 = (oId, zId, xId) => { const id = next++; lines.push(`#${id} = AXIS2_PLACEMENT_3D('',#${oId},#${zId},#${xId});`); return id; };
  const plane = (aId) => { const id = next++; lines.push(`#${id} = PLANE('',#${aId});`); return id; };
  const face = (oeIds, pId, sameSense) => {
    const elId = next++; lines.push(`#${elId} = EDGE_LOOP('',(${oeIds.map((i) => `#${i}`).join(",")}));`);
    const fbId = next++; lines.push(`#${fbId} = FACE_OUTER_BOUND('',#${elId},.T.);`);
    const fId = next++; lines.push(`#${fId} = ADVANCED_FACE('',(#${fbId}),#${pId},${sameSense ? ".T." : ".F."});`);
    return fId;
  };
  const c = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const p = c.map(([x, y, z]) => pt(x, y, z));
  const v = p.map((pId) => vp(pId));
  const ePairs = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  const e = ePairs.map(([a, b]) => {
    const dx = c[b][0] - c[a][0], dy = c[b][1] - c[a][1], dz = c[b][2] - c[a][2];
    const len = Math.hypot(dx, dy, dz);
    return edge(v[a], v[b], line(p[a], vec(dir(dx / len, dy / len, dz / len), len)));
  });
  const fDefs = [
    { edges: [[0,false],[3,false],[2,false],[1,false]], o: p[0], n: [0,0,-1], ref: [1,0,0] },
    { edges: [[4,true],[5,true],[6,true],[7,true]], o: p[4], n: [0,0,1], ref: [1,0,0] },
    { edges: [[0,true],[9,true],[4,false],[8,false]], o: p[0], n: [0,-1,0], ref: [1,0,0] },
    { edges: [[2,true],[11,true],[6,false],[10,false]], o: p[2], n: [0,1,0], ref: [-1,0,0] },
    { edges: [[3,true],[8,true],[7,false],[11,false]], o: p[3], n: [-1,0,0], ref: [0,1,0] },
    { edges: [[1,true],[10,true],[5,false],[9,false]], o: p[1], n: [1,0,0], ref: [0,1,0] },
  ];
  const faceIds = (open ? fDefs.slice(0, 5) : fDefs).map((fd) => {
    const oeIds = fd.edges.map(([ei, s]) => oedge(e[ei], inward ? !s : s));
    return face(inward ? [...oeIds].reverse() : oeIds, plane(axis2(fd.o, dir(...fd.n), dir(...fd.ref))), !inward);
  });
  const shellId = next++;
  lines.push(`#${shellId} = ${open ? "OPEN_SHELL" : "CLOSED_SHELL"}('',(${faceIds.map((i) => `#${i}`).join(",")}));`);
  return { lines, shellId, faceIds, next };
}

function makePartRep(base, name, x0, y0, z0, x1, y1, z1, { unit = "mm", open = false, voidBox = null, color = null, faceOverrideColor = null } = {}) {
  const lines = [];
  let next = base;
  const ac = next++, pc = next++, pdc = next++, prod = next++, pdf = next++, pd = next++, pds = next++, sdr = next++, rep = next++;
  const originPt = next++, zDir = next++, xDir = next++, origin = next++, ctx = next;
  next += unit === "inch" ? 7 : 4;
  lines.push(
    `#${ac} = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#${pc} = PRODUCT_CONTEXT('',#${ac},'mechanical');`,
    `#${pdc} = PRODUCT_DEFINITION_CONTEXT('part definition',#${ac},'design');`,
    `#${prod} = PRODUCT('${name}','${name}','',(#${pc}));`,
    `#${pdf} = PRODUCT_DEFINITION_FORMATION('','',#${prod});`,
    `#${pd} = PRODUCT_DEFINITION('design','',#${pdf},#${pdc});`,
    `#${pds} = PRODUCT_DEFINITION_SHAPE('','',#${pd});`,
    `#${sdr} = SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep});`,
    `#${originPt} = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#${zDir} = DIRECTION('',(0.,0.,1.));`,
    `#${xDir} = DIRECTION('',(1.,0.,0.));`,
    `#${origin} = AXIS2_PLACEMENT_3D('',#${originPt},#${zDir},#${xDir});`,
    ...makeUnitContext(ctx, unit),
  );
  const outer = makeBoxShell(next, x0, y0, z0, x1, y1, z1, { open });
  lines.push(...outer.lines);
  next = outer.next;

  let itemId = next++;
  let repType = "ADVANCED_BREP_SHAPE_REPRESENTATION";
  if (open) {
    repType = "MANIFOLD_SURFACE_SHAPE_REPRESENTATION";
    lines.push(`#${itemId} = SHELL_BASED_SURFACE_MODEL('',(#${outer.shellId}));`);
  } else if (voidBox) {
    const inner = makeBoxShell(next, voidBox[0], voidBox[1], voidBox[2], voidBox[3], voidBox[4], voidBox[5], { inward: true });
    lines.push(...inner.lines);
    next = inner.next;
    const ocs = next++;
    lines.push(`#${ocs} = ORIENTED_CLOSED_SHELL('',*,#${inner.shellId},.F.);`);
    itemId = next++;
    lines.push(`#${itemId} = BREP_WITH_VOIDS('${name}',#${outer.shellId},(#${ocs}));`);
  } else {
    lines.push(`#${itemId} = MANIFOLD_SOLID_BREP('${name}',#${outer.shellId});`);
  }
  lines.push(`#${rep} = ${repType}('',(#${origin},#${itemId}),#${ctx});`);

  let baseStyleId = null;
  if (color) {
    const rgb = next++, fasc = next++, fas = next++, ssfa = next++, sss = next++, ssu = next++, psa = next++, si = next++, mdgpr = next++;
    baseStyleId = si;
    lines.push(
      `#${rgb} = COLOUR_RGB('',${color[0]},${color[1]},${color[2]});`,
      `#${fasc} = FILL_AREA_STYLE_COLOUR('',#${rgb});`,
      `#${fas} = FILL_AREA_STYLE('',(#${fasc}));`,
      `#${ssfa} = SURFACE_STYLE_FILL_AREA(#${fas});`,
      `#${sss} = SURFACE_SIDE_STYLE('',(#${ssfa}));`,
      `#${ssu} = SURFACE_STYLE_USAGE(.BOTH.,#${sss});`,
      `#${psa} = PRESENTATION_STYLE_ASSIGNMENT((#${ssu}));`,
      `#${si} = STYLED_ITEM('color',(#${psa}),#${itemId});`,
    );
    const mdItems = [`#${si}`];
    if (faceOverrideColor) {
      const rgb2 = next++, fasc2 = next++, fas2 = next++, ssfa2 = next++, sss2 = next++, ssu2 = next++, psa2 = next++, osi = next++;
      lines.push(
        `#${rgb2} = COLOUR_RGB('',${faceOverrideColor[0]},${faceOverrideColor[1]},${faceOverrideColor[2]});`,
        `#${fasc2} = FILL_AREA_STYLE_COLOUR('',#${rgb2});`,
        `#${fas2} = FILL_AREA_STYLE('',(#${fasc2}));`,
        `#${ssfa2} = SURFACE_STYLE_FILL_AREA(#${fas2});`,
        `#${sss2} = SURFACE_SIDE_STYLE('',(#${ssfa2}));`,
        `#${ssu2} = SURFACE_STYLE_USAGE(.BOTH.,#${sss2});`,
        `#${psa2} = PRESENTATION_STYLE_ASSIGNMENT((#${ssu2}));`,
        `#${osi} = OVER_RIDING_STYLED_ITEM('face_override',(#${psa2}),#${outer.faceIds[0]},#${si});`,
      );
      mdItems.push(`#${osi}`);
    }
    lines.push(`#${mdgpr} = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${mdItems.join(",")}),#${ctx});`);
  }
  return { lines, pd, rep, origin, ctx, itemId, baseStyleId, faceIds: outer.faceIds, next };
}

function wrapStep(bodyLines, desc = "Test STEP Model") {
  return enc([
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION(('${desc}'),'2;1');`,
    "FILE_NAME('test.step','2026-01-01T00:00:00',('Author'),(''),'Compair Test','Test','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
    ...bodyLines,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n"));
}

// ---------------------------------------------------------------------------
// 1. chooseWorkerPlan() crossover thresholds + real fixtures + NaN guards
// ---------------------------------------------------------------------------

test("chooseWorkerPlan encodes benchmark-grounded thresholds, real fixtures, and finite guards", () => {
  const basePlan = (overrides = {}) => ({
    splittable: true,
    header: "",
    definitions: [],
    occurrences: [],
    instancedFaces: 400,
    uniqueFaces: 200,
    totalFaces: 400,
    fileBytes: 500_000,
    uniqueDefs: 25,
    dedupRatio: 2,
    maxDefShare: 0.25,
    lptOrder: [],
    ...overrides,
  });

  // Unsplittable
  assert.deepEqual(
    chooseWorkerPlan({ splittable: false, reason: "cycle detected" }, { cores: 8 }),
    { workers: 1, mode: "unsplit", reason: "cycle detected", estimatedWorkerMemMb: 29 },
  );

  // Below thresholds -> unsplit
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 9 }), { cores: 8 }).mode, "unsplit");
  assert.equal(chooseWorkerPlan(basePlan({ fileBytes: 99_999 }), { cores: 8 }).mode, "unsplit");
  assert.equal(chooseWorkerPlan(basePlan({ instancedFaces: 129, totalFaces: 129 }), { cores: 8 }).mode, "unsplit");
  assert.equal(chooseWorkerPlan(basePlan({ maxDefShare: 0.71 }), { cores: 8 }).mode, "unsplit");

  // Real fixtures: gantry-review/base.step (10 defs, 100,963 B, 220 instanced faces) & head.step (11 defs, 114,955 B, 225 instanced faces)
  const baseStepPlan = planStepSplit(loadFixture("../../examples/gantry-review/base.step"));
  assert.equal(baseStepPlan.splittable, true);
  assert.equal(baseStepPlan.uniqueFaces, 66);
  assert.equal(baseStepPlan.instancedFaces, 220);
  assert.deepEqual(
    { mode: chooseWorkerPlan(baseStepPlan, { cores: 8, warm: false }).mode, workers: chooseWorkerPlan(baseStepPlan, { cores: 8, warm: false }).workers },
    { mode: "split", workers: 2 },
  );
  assert.deepEqual(
    { mode: chooseWorkerPlan(baseStepPlan, { cores: 8, warm: true }).mode, workers: chooseWorkerPlan(baseStepPlan, { cores: 8, warm: true }).workers },
    { mode: "split", workers: 4 },
  );

  const headStepPlan = planStepSplit(loadFixture("../../examples/gantry-review/head.step"));
  assert.equal(headStepPlan.splittable, true);
  assert.equal(chooseWorkerPlan(headStepPlan, { cores: 8, warm: false }).workers, 2);
  assert.equal(chooseWorkerPlan(headStepPlan, { cores: 8, warm: true }).workers, 4);

  // Tiers & caps
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 15 }), { cores: 8, warm: false }).workers, 2);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 15 }), { cores: 8, warm: true }).workers, 4);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 20 }), { cores: 8, warm: false }).workers, 4);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 149 }), { cores: 8, warm: true }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 150 }), { cores: 8, warm: false }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 6, warm: false }).workers, 6);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, maxWorkers: 3 }).workers, 3);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 239 }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 120 }).workers, 4);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 60 }).workers, 2);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 50 }).mode, "unsplit");

  // Finite guards: NaN / Infinity / negative never produce NaN workers or bypass budgets
  for (const opts of [
    { cores: NaN },
    { cores: 0 },
    { cores: Infinity },
    { maxWorkers: NaN },
    { maxWorkers: -2 },
    { memoryBudgetMb: NaN },
    { memoryBudgetMb: -10 },
  ]) {
    const wp = chooseWorkerPlan(basePlan(), opts);
    assert.equal(wp.mode, "unsplit");
    assert.equal(wp.workers, 1);
    assert.ok(Number.isFinite(wp.workers) && Number.isFinite(wp.estimatedWorkerMemMb));
  }
});

// ---------------------------------------------------------------------------
// 2. Normal transforms: +90 deg Z rotation, non-uniform scale, shear, mirror+rotation
// ---------------------------------------------------------------------------

test("transformPositions, mat4Det3, and stitchSplitResults transform normals accurately (column-major A^{-T})", () => {
  const m = new Float64Array([
    -1, 0, 0, 0,
    0, 2, 0, 0,
    0, 0, 3, 0,
    1000000.5, -2000000.25, 3.125, 1,
  ]);
  assert.equal(mat4Det3(m), -6);
  assert.deepEqual([...transformPositions(new Float64Array([1, 2, 3]), m)], [999999.5, -1999996.25, 12.125]);

  const makeUnitTri = (name, matrix, normal = [1, 0, 0]) => {
    const plan = {
      splittable: true,
      header: "",
      definitions: [{ defId: "d0", name: "tri", entityIds: [], faceCount: 1, byteSize: 1, stepBytes: new Uint8Array(), unitScaleToMm: 1 }],
      occurrences: [{
        id: "o0",
        defId: "d0",
        name,
        path: [name],
        nodePath: [{ key: "o0", name }],
        matrix,
        mirrored: mat4Det3(matrix) < 0,
        unitScaleToMm: 1,
      }],
      instancedFaces: 1,
      uniqueFaces: 1,
      totalFaces: 1,
      fileBytes: 1,
      uniqueDefs: 1,
      dedupRatio: 1,
      maxDefShare: 1,
      lptOrder: ["d0"],
    };
    const results = new Map([["d0", {
      defId: "d0",
      meshes: [{
        name: "tri",
        positions: new Float64Array([0, 0, 0, 0, 1, 0, 0, 0, 1]),
        normals: new Float64Array([...normal, ...normal, ...normal]),
        index: new Uint32Array([0, 1, 2]),
      }],
    }]]);
    return stitchSplitResults(plan, results).meshes[0];
  };

  // +90 deg rotation around Z: [1,0,0] -> [0,+1,0]
  const rot90Z = new Float64Array([
    0, 1, 0, 0,
    -1, 0, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  const rMesh = makeUnitTri("rot90z", rot90Z, [1, 0, 0]);
  assertVecClose(rMesh.attributes.normal.array.slice(0, 3), [0, 1, 0], 1e-12, "rot90z normal");

  // Non-uniform scale + shear: x' = 2x + y, y' = y, z' = z
  // A = [[2,1,0],[0,1,0],[0,0,1]], A^{-T} = [[0.5,0,0],[-0.5,1,0],[0,0,1]]
  // [1,0,0] -> normalize([0.5, -0.5, 0]) = [sqrt(0.5), -sqrt(0.5), 0]
  const shear = new Float64Array([
    2, 0, 0, 0,
    1, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  const sMesh = makeUnitTri("shear", shear, [1, 0, 0]);
  assertVecClose(sMesh.attributes.normal.array.slice(0, 3), [Math.SQRT1_2, -Math.SQRT1_2, 0], 1e-12, "shear normal");

  // Mirror X + +90 deg rotation around Z: x' = y, y' = -x -> det = -1
  // [1,0,0] -> [0,-1,0] (matches flipped triangle winding!)
  const mirrorRot = new Float64Array([
    0, -1, 0, 0,
    -1, 0, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  assert.ok(mat4Det3(mirrorRot) < 0);
  const mrMesh = makeUnitTri("mirrorRot", mirrorRot, [1, 0, 0]);
  assertVecClose(mrMesh.attributes.normal.array.slice(0, 3), [0, -1, 0], 1e-12, "mirrorRot normal");
  assert.deepEqual(mrMesh.index.array, [0, 2, 1]);
});

// ---------------------------------------------------------------------------
// 3. Real repo STEP fixture parity (including flatten() paths & maxVertexDeviation)
// ---------------------------------------------------------------------------

test("differential parity + flatten() paths on base.step, head.step, and gantry.step", async () => {
  const api = await getKernel();
  for (const [rel, expectedDefs, expectedOccs] of [
    ["../../examples/gantry-review/base.step", 10, 45],
    ["../../examples/gantry-review/head.step", 11, 44],
    ["../../examples/gantry.step", 10, 45],
  ]) {
    const bytes = loadFixture(rel);
    const plan = planStepSplit(bytes);
    assert.equal(plan.splittable, true, `${rel}: ${plan.splittable ? "" : plan.reason}`);
    assert.equal(plan.uniqueDefs, expectedDefs, `${rel} uniqueDefs`);
    assert.equal(plan.occurrences.length, expectedOccs, `${rel} occurrences`);

    const defById = new Map(plan.definitions.map((d) => [d.defId, d]));
    for (let i = 1; i < plan.lptOrder.length; i++) {
      const prev = defById.get(plan.lptOrder[i - 1]);
      const curr = defById.get(plan.lptOrder[i]);
      assert.ok(prev.faceCount > curr.faceCount || (prev.faceCount === curr.faceCount && prev.byteSize >= curr.byteSize));
    }

    const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
    const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
    assert.equal(unsplit.success, true);

    const sStats = meshStats(stitched.meshes);
    const uStats = meshStats(unsplit.meshes);
    assert.equal(sStats.count, uStats.count, `${rel} mesh count`);
    assert.equal(sStats.faces, uStats.faces, `${rel} face count`);
    assert.equal(sStats.verts, uStats.verts, `${rel} vert count`);
    assert.equal(sStats.tris, uStats.tris, `${rel} tri count`);
    assertBboxClose(sStats.bbox, uStats.bbox, 1e-4, rel);
    assert.ok(maxVertexDeviation(stitched.meshes, unsplit.meshes) < 1e-3, `${rel} maxVertexDeviation`);
    assert.deepEqual(stitched.meshes.map((m) => m.color), unsplit.meshes.map((m) => m.color), `${rel} colors`);

    // Verify shared-root flatten() consistency (uniform root handling, exact 1-to-1 with plan paths)
    const flatStitched = toFlatParts(stitched.root, stitched.meshes);
    const flatUnsplit = toFlatParts(unsplit.root, unsplit.meshes);
    assert.equal(flatStitched.length, flatUnsplit.length, `${rel} flatten() count`);
    assert.equal(stitched.root.name, "gantry", `${rel} shared root name`);
    const sPaths = flatStitched.map((p) => p.path.join(" / ")).sort();
    const expectedPlanPaths = plan.occurrences.map((o) => o.path.join(" / ")).sort();
    assert.deepEqual(sPaths, expectedPlanPaths, `${rel} flatten() paths must match plan.occurrences paths exactly`);

    // Note: occt-import-js@0.0.23 flattens sub-assemblies below depth 1 and names nodes by
    // PRODUCT.name (e.g. leg_assembly / leg_tube), while stepSplit preserves full NAUO.name
    // hierarchy (e.g. leg_0 / tube). Verify the multiset of definition PRODUCT names matches 1-to-1.
    const sProdNames = plan.occurrences.map((o) => defById.get(o.defId).name).sort();
    const uProdNames = flatUnsplit.map((p) => p.name).sort();
    assert.deepEqual(sProdNames, uProdNames, `${rel} PRODUCT name multiset must match unsplit OCCT`);
  }
});

// ---------------------------------------------------------------------------
// 4. Synthetic multi-root & repeated sibling sub-assemblies & multi-mesh names
// ---------------------------------------------------------------------------

test("stitchSplitResults keeps multi-root depth uniform, sibling same-named sub-assemblies distinct, and multi-mesh names", () => {
  const identity = new Float64Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  // Multi-root: occ[0] and occ[1] have different roots -> root.name must be "" and depth uniform
  const multiRootPlan = {
    splittable: true,
    header: "",
    definitions: [{ defId: "d0", name: "part", entityIds: [], faceCount: 6, byteSize: 100, stepBytes: new Uint8Array(), unitScaleToMm: 1 }],
    occurrences: [
      {
        id: "o0", defId: "d0", name: "part", path: ["rootA", "sub", "part"],
        nodePath: [{ key: "rA", name: "rootA" }, { key: "sA", name: "sub" }, { key: "p0", name: "part" }],
        matrix: identity, mirrored: false, unitScaleToMm: 1,
      },
      {
        id: "o1", defId: "d0", name: "part", path: ["rootB", "sub", "part"],
        nodePath: [{ key: "rB", name: "rootB" }, { key: "sB", name: "sub" }, { key: "p1", name: "part" }],
        matrix: identity, mirrored: false, unitScaleToMm: 1,
      },
    ],
    instancedFaces: 12, uniqueFaces: 6, totalFaces: 12, fileBytes: 200, uniqueDefs: 1, dedupRatio: 2, maxDefShare: 1, lptOrder: ["d0"],
  };
  const defRes = new Map([["d0", {
    defId: "d0",
    meshes: [
      { name: "body_a", positions: new Float64Array([0,0,0, 1,0,0, 0,1,0]), index: new Uint32Array([0,1,2]) },
      { name: "body_b", positions: new Float64Array([0,0,0, 1,0,0, 0,0,1]), index: new Uint32Array([0,1,2]) },
    ],
  }]]);
  const stitched = stitchSplitResults(multiRootPlan, defRes);
  assert.equal(stitched.root.name, "");
  assert.deepEqual(stitched.root.children.map((c) => c.name), ["rootA", "rootB"]);
  assert.deepEqual(stitched.meshes.slice(0, 2).map((m) => m.name), ["body_a", "body_b"]);

  // Repeated sibling sub-assemblies with identical name "wheel_asm" stay distinct nodes
  const sibPlan = {
    ...multiRootPlan,
    occurrences: [
      {
        id: "o0", defId: "d0", name: "tire", path: ["car", "wheel_asm", "tire"],
        nodePath: [{ key: "car", name: "car" }, { key: "nauo_1", name: "wheel_asm" }, { key: "t1", name: "tire" }],
        matrix: identity, mirrored: false, unitScaleToMm: 1,
      },
      {
        id: "o1", defId: "d0", name: "tire", path: ["car", "wheel_asm", "tire"],
        nodePath: [{ key: "car", name: "car" }, { key: "nauo_2", name: "wheel_asm" }, { key: "t2", name: "tire" }],
        matrix: identity, mirrored: false, unitScaleToMm: 1,
      },
    ],
  };
  const sibStitched = stitchSplitResults(sibPlan, new Map([["d0", { defId: "d0", meshes: [defRes.get("d0").meshes[0]] }]]));
  assert.equal(sibStitched.root.name, "car");
  assert.equal(sibStitched.root.children.length, 2, "two same-named wheel_asm siblings must stay distinct");
});

// ---------------------------------------------------------------------------
// 5. NAUO dedup, CDSR reversed direction (!childIsFirst), MAPPED_ITEM naming
// ---------------------------------------------------------------------------

test("synthetic NAUO assembly (including reversed CDSR !childIsFirst) deduplicates with exact parity", async () => {
  const api = await getKernel();
  const a = makePartRep(100, "block_a", 0, 0, 0, 10, 20, 30);
  const b = makePartRep(500, "block_b", 0, 0, 0, 5, 5, 12);
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('asm','asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#11,#15,#19,#23),#30);`,
    `#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);`,
    `#12 = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#13 = DIRECTION('',(0.,0.,1.));`,
    `#14 = DIRECTION('',(1.,0.,0.));`,
    `#15 = AXIS2_PLACEMENT_3D('',#16,#17,#18);`,
    `#16 = CARTESIAN_POINT('',(50.,0.,0.));`,
    `#17 = DIRECTION('',(0.,0.,1.));`,
    `#18 = DIRECTION('',(1.,0.,0.));`,
    `#19 = AXIS2_PLACEMENT_3D('',#20,#21,#22);`,
    `#20 = CARTESIAN_POINT('',(100.,20.,5.));`,
    `#21 = DIRECTION('',(0.,0.,1.));`,
    `#22 = DIRECTION('',(0.,1.,0.));`,
    `#23 = AXIS2_PLACEMENT_3D('',#24,#25,#26);`,
    `#24 = CARTESIAN_POINT('',(-40.,10.,0.));`,
    `#25 = DIRECTION('',(0.,0.,1.));`,
    `#26 = DIRECTION('',(1.,0.,0.));`,
    ...makeUnitContext(30, "mm"),
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','a_1','',#7,#${a.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${a.origin},#15);`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${a.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    // Reversed endpoint order: parent #10 first, child a.rep second (!childIsFirst)
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','a_2','',#7,#${a.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#19,#${a.origin});`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#10,#${a.rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
    `#60 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('3','b_1','',#7,#${b.pd},$);`,
    `#61 = PRODUCT_DEFINITION_SHAPE('Placement','',#60);`,
    `#62 = ITEM_DEFINED_TRANSFORMATION('','',#${b.origin},#23);`,
    `#63 = ( REPRESENTATION_RELATIONSHIP('','',#${b.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#62) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#64 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#63,#61);`,
  ];
  const bytes = wrapStep([...asm, ...a.lines, ...b.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.uniqueDefs, 2);
  assert.equal(plan.occurrences.length, 3);
  assert.equal(plan.dedupRatio, 1.5);
  assert.equal(plan.uniqueFaces, 12);
  assert.equal(plan.instancedFaces, 18);

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);
  assertBboxClose(bboxOf(stitched.meshes), bboxOf(unsplit.meshes), 1e-4, "nauo-reversed");
  assert.ok(maxVertexDeviation(stitched.meshes, unsplit.meshes) < 1e-4);
});

test("MAPPED_ITEM + AXIS2_PLACEMENT_3D matches unsplit OCCT geometry and naming", async () => {
  const api = await getKernel();
  const a = makePartRep(100, "part_a", 0, 0, 0, 10, 5, 4);
  const b = makePartRep(500, "part_b", 0, 0, 0, 3, 4, 5);
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('mapped_axis2_asm','mapped_axis2_asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#40,#41,#42),#30);`,
    ...makeUnitContext(30, "mm"),
    `#35 = REPRESENTATION_MAP(#${a.origin},#${a.rep});`,
    `#36 = REPRESENTATION_MAP(#${b.origin},#${b.rep});`,
    `#50 = CARTESIAN_POINT('',(20.,10.,5.));`,
    `#51 = DIRECTION('',(1.,0.,0.));`,
    `#52 = DIRECTION('',(0.,1.,0.));`,
    `#53 = DIRECTION('',(0.,0.,1.));`,
    `#54 = AXIS2_PLACEMENT_3D('',#50,#53,#51);`,
    `#60 = CARTESIAN_POINT('',(-15.,30.,0.));`,
    `#61 = AXIS2_PLACEMENT_3D('',#60,#53,#52);`,
    `#70 = CARTESIAN_POINT('',(0.,0.,30.));`,
    `#71 = AXIS2_PLACEMENT_3D('',#70,#53,#51);`,
    `#40 = MAPPED_ITEM('moved',#35,#54);`,
    `#41 = MAPPED_ITEM('rotated',#35,#61);`,
    `#42 = MAPPED_ITEM('other',#36,#71);`,
  ];
  const bytes = wrapStep([...asm, ...a.lines, ...b.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.uniqueDefs, 2);
  assert.equal(plan.occurrences.length, 3);

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);
  assertBboxClose(bboxOf(stitched.meshes), bboxOf(unsplit.meshes), 1e-4, "mapped-axis2");
  assert.ok(maxVertexDeviation(stitched.meshes, unsplit.meshes) < 1e-4);
  assert.deepEqual(stitched.meshes.map((m) => m.name), unsplit.meshes.map((m) => m.name));
});

test("CARTESIAN_TRANSFORMATION_OPERATOR_3D handles scale, mirroring, and partial-axis orthonormal derivations", async () => {
  const api = await getKernel();
  const a = makePartRep(100, "part_a", 0, 0, 0, 10, 5, 4);
  const b = makePartRep(500, "part_b", 0, 0, 0, 3, 4, 5);
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('mapped_cto_asm','mapped_cto_asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#40,#41,#42,#43),#30);`,
    ...makeUnitContext(30, "mm"),
    `#35 = REPRESENTATION_MAP(#${a.origin},#${a.rep});`,
    `#36 = REPRESENTATION_MAP(#${b.origin},#${b.rep});`,
    `#50 = CARTESIAN_POINT('',(20.,0.,0.));`,
    `#51 = DIRECTION('',(1.,0.,0.));`,
    `#52 = DIRECTION('',(0.,1.,0.));`,
    `#53 = DIRECTION('',(0.,0.,1.));`,
    `#54 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#51,#52,#50,2.,#53);`,
    `#60 = CARTESIAN_POINT('',(0.,15.,0.));`,
    `#61 = DIRECTION('',(-1.,0.,0.));`,
    `#64 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#61,#52,#60,1.,#53);`,
    // Partial axes: !a1 && a2 && a3 (non-orthogonal a2/a3 still yields orthonormal basis)
    `#70 = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#71 = DIRECTION('',(0.,1.,0.2));`,
    `#72 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',$,#71,#70,1.,#53);`,
    // Partial axes: a1 && !a2 && a3 (non-orthogonal a1/a3 re-orthogonalized to |det|=1)
    `#73 = DIRECTION('',(1.,0.,0.3));`,
    `#74 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#73,$,#70,1.,#53);`,
    `#40 = MAPPED_ITEM('scaled',#35,#54);`,
    `#41 = MAPPED_ITEM('mirrored',#35,#64);`,
    `#42 = MAPPED_ITEM('partial_no_a1',#36,#72);`,
    `#43 = MAPPED_ITEM('partial_no_a2',#36,#74);`,
  ];
  const bytes = wrapStep([...asm, ...a.lines, ...b.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.occurrences[1].mirrored, true);
  assert.ok(Math.abs(Math.abs(mat4Det3(plan.occurrences[2].matrix)) - 1) < 1e-12, "!a1 && a2 && a3 must be orthonormal");
  assert.ok(Math.abs(Math.abs(mat4Det3(plan.occurrences[3].matrix)) - 1) < 1e-12, "a1 && !a2 && a3 must be orthonormal");

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  assert.ok(Math.abs(signedVolume(stitched.meshes[0]) - 1600) < 1e-2);
  assert.ok(Math.abs(signedVolume(stitched.meshes[1]) - 200) < 1e-2);
  assertBboxClose(bboxOf([stitched.meshes[0]]), { min: [20, 0, 0], max: [40, 10, 8] }, 1e-4, "scaled");
  assertBboxClose(bboxOf([stitched.meshes[1]]), { min: [-10, 15, 0], max: [0, 20, 4] }, 1e-4, "mirrored");

  // Coplanar a1/a2/a3 must be refused
  const coplanar = wrapStep([
    ...asm.filter((l) => !l.startsWith("#64 =")),
    `#64 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#51,#52,#60,1.,#51);`,
    ...a.lines, ...b.lines,
  ]);
  assert.equal(planStepSplit(coplanar).splittable, false);
});

// ---------------------------------------------------------------------------
// 6. Mixed units (both directions: inch in mm AND mm in inch)
// ---------------------------------------------------------------------------

test("mixed units match unsplit OCCT in both directions (inch in mm AND mm in inch)", async () => {
  const api = await getKernel();
  for (const [asmUnit, partAUnit, partBUnit, expectABbox] of [
    ["mm", "inch", "mm", { min: [100, 0, 0], max: [125.4, 50.8, 76.2] }],
    ["inch", "mm", "inch", { min: [254, 0, 0], max: [255, 2, 3] }],
  ]) {
    const partA = makePartRep(100, "part_a", 0, 0, 0, 1, 2, 3, { unit: partAUnit });
    const partB = makePartRep(500, "part_b", 0, 0, 0, 10, 10, 10, { unit: partBUnit });
    const asm = [
      `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
      `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
      `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
      `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
      `#5 = PRODUCT('mixed_asm','mixed_asm','',(#3));`,
      `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
      `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
      `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
      `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
      `#10 = SHAPE_REPRESENTATION('',(#11,#15,#19),#30);`,
      `#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);`,
      `#12 = CARTESIAN_POINT('',(0.,0.,0.));`,
      `#13 = DIRECTION('',(0.,0.,1.));`,
      `#14 = DIRECTION('',(1.,0.,0.));`,
      `#15 = AXIS2_PLACEMENT_3D('',#16,#13,#14);`,
      `#16 = CARTESIAN_POINT('',(${asmUnit === "inch" ? 10 : 100}.,0.,0.));`,
      `#19 = AXIS2_PLACEMENT_3D('',#20,#13,#14);`,
      `#20 = CARTESIAN_POINT('',(-20.,5.,0.));`,
      ...makeUnitContext(30, asmUnit),
      `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','occ_a','',#7,#${partA.pd},$);`,
      `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
      `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${partA.origin},#15);`,
      `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${partA.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
      `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
      `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','occ_b','',#7,#${partB.pd},$);`,
      `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
      `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${partB.origin},#19);`,
      `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${partB.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
      `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
    ];
    const bytes = wrapStep([...asm, ...partA.lines, ...partB.lines]);
    const plan = planStepSplit(bytes);
    assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
    const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
    const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
    assert.equal(unsplit.success, true);
    assertBboxClose(bboxOf([stitched.meshes[0]]), expectABbox, 1e-4, `${partAUnit}-in-${asmUnit}`);
    assertBboxClose(bboxOf(stitched.meshes), bboxOf(unsplit.meshes), 1e-4, `mixed-${asmUnit}`);
  }
});

// ---------------------------------------------------------------------------
// 7. STYLED_ITEM, OVER_RIDING_STYLED_ITEM, BREP_WITH_VOIDS, OPEN_SHELL
// ---------------------------------------------------------------------------

test("STYLED_ITEM and OVER_RIDING_STYLED_ITEM preserve colors and order base styles before overrides", async () => {
  const api = await getKernel();
  const red = makePartRep(100, "red_part", 0, 0, 0, 10, 10, 10, { color: [1, 0, 0], faceOverrideColor: [0, 1, 0] });
  const blue = makePartRep(600, "blue_part", 0, 0, 0, 10, 10, 10, { color: [0, 0, 1] });
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('color_asm','color_asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#11,#15),#30);`,
    `#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);`,
    `#12 = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#13 = DIRECTION('',(0.,0.,1.));`,
    `#14 = DIRECTION('',(1.,0.,0.));`,
    `#15 = AXIS2_PLACEMENT_3D('',#16,#13,#14);`,
    `#16 = CARTESIAN_POINT('',(25.,0.,0.));`,
    ...makeUnitContext(30, "mm"),
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','red','',#7,#${red.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${red.origin},#11);`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${red.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','blue','',#7,#${blue.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${blue.origin},#15);`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${blue.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
  ];
  const bytes = wrapStep([...asm, ...red.lines, ...blue.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);

  // Verify synthesized MDGPR places STYLED_ITEM before OVER_RIDING_STYLED_ITEM
  const redText = new TextDecoder().decode(plan.definitions.find((d) => d.name === "red_part").stepBytes);
  const mdMatch = /MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION\('',\(([^)]*)\)/.exec(redText);
  assert.ok(mdMatch, "missing synthesized MDGPR");
  const refs = mdMatch[1].split(",").map((s) => s.trim());
  assert.equal(refs.length, 2);
  assert.equal(refs[0], `#${red.baseStyleId}`, "base STYLED_ITEM must precede OVER_RIDING_STYLED_ITEM");

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);
  assert.deepEqual(stitched.meshes.map((m) => m.color), unsplit.meshes.map((m) => m.color));
  // Split sub-file preserves the face-level OVER_RIDING_STYLED_ITEM green override ([0, 1, 0])
  // on face 0 (unsplit occt-import-js@0.0.23 drops this override in multi-part assemblies).
  assert.deepEqual(stitched.meshes[0].brep_faces[0].color, [0, 1, 0]);
  assert.ok(stitched.meshes[0].brep_faces.slice(1).every((f) => f.color === null));
});

test("BREP_WITH_VOIDS and OPEN_SHELL split cleanly with exact parity vs unsplit", async () => {
  const api = await getKernel();
  const hollow = makePartRep(100, "hollow_block", 0, 0, 0, 20, 20, 20, { voidBox: [5, 5, 5, 15, 15, 15] });
  const open = makePartRep(900, "open_tray", 0, 0, 0, 10, 10, 5, { open: true });
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('special_asm','special_asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#11,#15),#30);`,
    `#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);`,
    `#12 = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#13 = DIRECTION('',(0.,0.,1.));`,
    `#14 = DIRECTION('',(1.,0.,0.));`,
    `#15 = AXIS2_PLACEMENT_3D('',#16,#13,#14);`,
    `#16 = CARTESIAN_POINT('',(40.,0.,0.));`,
    ...makeUnitContext(30, "mm"),
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','hollow','',#7,#${hollow.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${hollow.origin},#11);`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${hollow.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','tray','',#7,#${open.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${open.origin},#15);`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${open.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
  ];
  const bytes = wrapStep([...asm, ...hollow.lines, ...open.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.instancedFaces, 17);
  assert.equal(plan.uniqueFaces, 17);
  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  const sStats = meshStats(stitched.meshes), uStats = meshStats(unsplit.meshes);
  assert.equal(sStats.count, uStats.count);
  assert.equal(sStats.faces, uStats.faces);
  assert.equal(sStats.tris, uStats.tris);
  assertBboxClose(sStats.bbox, uStats.bbox, 1e-4, "void-and-open");
});

// ---------------------------------------------------------------------------
// 8. Exhaustive fail-safe refusal & DoS / safety guards
// ---------------------------------------------------------------------------

test("planStepSplit safely refuses all malformed, unsupported, cyclic, external, style-override, and DoS inputs", () => {
  const full = loadFixture("../../examples/gantry-review/base.step");
  const a = makePartRep(100, "a", 0, 0, 0, 1, 1, 1);
  const b = makePartRep(500, "b", 0, 0, 0, 1, 1, 1);

  // Truncated / single def / external / cyclic / dangling / ambiguous unit / wireframe / bad transform / stray solid
  assert.equal(planStepSplit(full.slice(0, Math.floor(full.length / 2))).splittable, false);
  assert.match(planStepSplit(loadFixture("../../fixtures/accuracy/box.step")).reason, /Single unique definition/i);
  assert.equal(planStepSplit(wrapStep([`#1 = PROPERTY_DEFINITION('external definition','',#2);`])).splittable, false);
  assert.equal(planStepSplit(wrapStep([`#1 = EXTERNAL_REFERENCED_ITEM('');`])).splittable, false);

  const cyclic = wrapStep([
    ...a.lines, ...b.lines,
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','ab','',#${a.pd},#${b.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${b.origin},#${a.origin});`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${b.rep},#${a.rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','ba','',#${b.pd},#${a.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${a.origin},#${b.origin});`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${a.rep},#${b.rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
  ]);
  assert.match(planStepSplit(cyclic).reason, /Cyclic/i);

  assert.equal(planStepSplit(enc(new TextDecoder().decode(full).replace("#82 = CLOSED_SHELL(", "#999999 = CLOSED_SHELL("))).splittable, false);

  const ambig = wrapStep([
    ...a.lines.filter((l) => !l.startsWith(`#${a.ctx} =`)),
    `#${a.ctx} = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${a.ctx + 1},#950,#${a.ctx + 2},#${a.ctx + 3})) REPRESENTATION_CONTEXT('Context #1','3D Context') );`,
    `#950 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );`,
  ]);
  assert.match(planStepSplit(ambig).reason, /Ambiguous conflicting length units/i);

  assert.equal(planStepSplit(wrapStep([...a.lines, `#990 = GEOMETRIC_CURVE_SET('curve',());`])).splittable, false);
  assert.equal(planStepSplit(wrapStep([...a.lines, `#991 = FACE_BASED_SURFACE_MODEL('fb',());`])).splittable, false);
  assert.equal(planStepSplit(wrapStep([...a.lines, `#992 = GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION('',(),#${a.ctx});`])).splittable, false);
  assert.equal(planStepSplit(wrapStep([...a.lines, `#993 = ASSEMBLY_COMPONENT_USAGE('u','u','',#${a.pd},#${b.pd},$);`])).splittable, false);
  assert.equal(planStepSplit(wrapStep([...a.lines, ...b.lines, `#994 = REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION('','',#${a.rep},#${b.rep},#${a.origin});`])).splittable, false);

  // Complex entity wrapping unsupported/external type
  assert.equal(planStepSplit(wrapStep([...a.lines, `#995 = ( EXTERNAL_SOURCE() REPRESENTATION_ITEM('') );`])).splittable, false);

  // Mixed solidItems + mappedItems in same rep
  const mixedRep = wrapStep([
    ...a.lines.filter((l) => !l.startsWith(`#${a.rep} =`)),
    ...b.lines,
    `#960 = REPRESENTATION_MAP(#${b.origin},#${b.rep});`,
    `#961 = MAPPED_ITEM('m',#960,#${a.origin});`,
    `#${a.rep} = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${a.origin},#${a.itemId},#961),#${a.ctx});`,
  ]);
  assert.match(planStepSplit(mixedRep).reason, /mixes direct solid items and MAPPED_ITEMs/i);

  // Per-occurrence STYLED_ITEM targeting MAPPED_ITEM
  const styledMapped = wrapStep([
    ...a.lines,
    `#970 = REPRESENTATION_MAP(#${a.origin},#${a.rep});`,
    `#971 = MAPPED_ITEM('m',#970,#${a.origin});`,
    `#972 = STYLED_ITEM('override',(),#971);`,
  ]);
  assert.match(planStepSplit(styledMapped).reason, /Per-occurrence/i);

  // Duplicate ID, ID 0, oversized ID
  assert.match(planStepSplit(wrapStep([`#1 = CARTESIAN_POINT('',(0.,0.,0.));`, `#1 = CARTESIAN_POINT('',(1.,0.,0.));`])).reason, /Duplicate/i);
  assert.match(planStepSplit(wrapStep([`#0 = CARTESIAN_POINT('',(0.,0.,0.));`])).reason, /positive/i);
  assert.match(planStepSplit(wrapStep([`#9007199254740999 = CARTESIAN_POINT('',(0.,0.,0.));`])).reason, /safe integer/i);

  // Trailing comma in entity args
  assert.equal(planStepSplit(wrapStep([`#1 = CARTESIAN_POINT('',(0.,0.,0.,));`])).splittable, false);
  // MYENDSEC; inside header must not terminate HEADER prematurely
  const trickyHeader = enc([
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('MYENDSEC;'),'2;1');",
    "ENDSEC;",
    "DATA;",
    ...a.lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n"));
  assert.match(planStepSplit(trickyHeader).reason, /Single unique definition/i);

  // Deep unit conversion nesting (no RangeError)
  const deepLines = [
    ...a.lines.filter((l) => !l.startsWith(`#${a.ctx} =`)),
    `#${a.ctx} = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1000,#${a.ctx + 2},#${a.ctx + 3})) REPRESENTATION_CONTEXT('Context #1','3D Context') );`,
  ];
  for (let i = 0; i < 80; i++) {
    deepLines.push(`#${1000 + i * 2} = ( CONVERSION_BASED_UNIT('U',#${1001 + i * 2}) LENGTH_UNIT() NAMED_UNIT(*) );`);
    deepLines.push(`#${1001 + i * 2} = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.),#${1000 + (i + 1) * 2});`);
  }
  deepLines.push(`#${1000 + 160} = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );`);
  assert.match(planStepSplit(wrapStep(deepLines)).reason, /nesting depth/i);

  // Diamond DAG exponential expansion capped cleanly by MAX_OCCURRENCES
  const diamondLines = [...a.lines];
  let nid = 2000;
  let prevPd = a.pd;
  let prevRep = a.rep;
  let prevOrigin = a.origin;
  for (let lvl = 0; lvl < 18; lvl++) {
    const ac = nid++, pc = nid++, pdc = nid++, prod = nid++, pdf = nid++, pd = nid++, pds = nid++, sdr = nid++, rep = nid++, ctx = nid;
    nid += 4;
    const oPt = nid++, zD = nid++, xD = nid++, orig = nid++;
    diamondLines.push(
      `#${ac} = APPLICATION_CONTEXT('');`,
      `#${pc} = PRODUCT_CONTEXT('',#${ac},'mechanical');`,
      `#${pdc} = PRODUCT_DEFINITION_CONTEXT('part definition',#${ac},'design');`,
      `#${prod} = PRODUCT('L${lvl}','L${lvl}','',(#${pc}));`,
      `#${pdf} = PRODUCT_DEFINITION_FORMATION('','',#${prod});`,
      `#${pd} = PRODUCT_DEFINITION('design','',#${pdf},#${pdc});`,
      `#${pds} = PRODUCT_DEFINITION_SHAPE('','',#${pd});`,
      `#${sdr} = SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep});`,
      `#${oPt} = CARTESIAN_POINT('',(0.,0.,0.));`,
      `#${zD} = DIRECTION('',(0.,0.,1.));`,
      `#${xD} = DIRECTION('',(1.,0.,0.));`,
      `#${orig} = AXIS2_PLACEMENT_3D('',#${oPt},#${zD},#${xD});`,
      ...makeUnitContext(ctx, "mm"),
      `#${rep} = SHAPE_REPRESENTATION('',(#${orig}),#${ctx});`,
    );
    for (let k = 0; k < 2; k++) {
      const nauo = nid++, npds = nid++, idt = nid++, rel = nid++, cdsr = nid++;
      diamondLines.push(
        `#${nauo} = NEXT_ASSEMBLY_USAGE_OCCURRENCE('${k}','c${k}','',#${pd},#${prevPd},$);`,
        `#${npds} = PRODUCT_DEFINITION_SHAPE('','',#${nauo});`,
        `#${idt} = ITEM_DEFINED_TRANSFORMATION('','',#${prevOrigin},#${orig});`,
        `#${rel} = ( REPRESENTATION_RELATIONSHIP('','',#${prevRep},#${rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${idt}) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
        `#${cdsr} = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${rel},#${npds});`,
      );
    }
    prevPd = pd; prevRep = rep; prevOrigin = orig;
  }
  assert.match(planStepSplit(wrapStep(diamondLines)).reason, /MAX_OCCURRENCES|exceeded 50000/i);

  // Empty-node binary diamond DAG refusal via MAX_DAG_VISITS (no geometry leaves)
  const emptyDiamondLines = [];
  let eid = 5000;
  let prevEPd = null;
  let prevERep = null;
  let prevEOrigin = null;
  for (let lvl = 0; lvl < 20; lvl++) {
    const ac = eid++, pc = eid++, pdc = eid++, prod = eid++, pdf = eid++, pd = eid++, pds = eid++, sdr = eid++, rep = eid++, ctx = eid;
    eid += 4;
    const oPt = eid++, zD = eid++, xD = eid++, orig = eid++;
    emptyDiamondLines.push(
      `#${ac} = APPLICATION_CONTEXT('');`,
      `#${pc} = PRODUCT_CONTEXT('',#${ac},'mechanical');`,
      `#${pdc} = PRODUCT_DEFINITION_CONTEXT('part definition',#${ac},'design');`,
      `#${prod} = PRODUCT('E${lvl}','E${lvl}','',(#${pc}));`,
      `#${pdf} = PRODUCT_DEFINITION_FORMATION('','',#${prod});`,
      `#${pd} = PRODUCT_DEFINITION('design','',#${pdf},#${pdc});`,
      `#${pds} = PRODUCT_DEFINITION_SHAPE('','',#${pd});`,
      `#${sdr} = SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep});`,
      `#${oPt} = CARTESIAN_POINT('',(0.,0.,0.));`,
      `#${zD} = DIRECTION('',(0.,0.,1.));`,
      `#${xD} = DIRECTION('',(1.,0.,0.));`,
      `#${orig} = AXIS2_PLACEMENT_3D('',#${oPt},#${zD},#${xD});`,
      ...makeUnitContext(ctx, "mm"),
      `#${rep} = SHAPE_REPRESENTATION('',(#${orig}),#${ctx});`,
    );
    if (prevEPd !== null) {
      for (let k = 0; k < 2; k++) {
        const nauo = eid++, npds = eid++, idt = eid++, rel = eid++, cdsr = eid++;
        emptyDiamondLines.push(
          `#${nauo} = NEXT_ASSEMBLY_USAGE_OCCURRENCE('${k}','e${k}','',#${pd},#${prevEPd},$);`,
          `#${npds} = PRODUCT_DEFINITION_SHAPE('','',#${nauo});`,
          `#${idt} = ITEM_DEFINED_TRANSFORMATION('','',#${prevEOrigin},#${orig});`,
          `#${rel} = ( REPRESENTATION_RELATIONSHIP('','',#${prevERep},#${rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${idt}) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
          `#${cdsr} = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${rel},#${npds});`,
        );
      }
    }
    prevEPd = pd; prevERep = rep; prevEOrigin = orig;
  }
  assert.match(planStepSplit(wrapStep(emptyDiamondLines)).reason, /exceeded 250000 visits/i);

  // Deep paren nesting in parseArgs returns splittable: false (no RangeError)
  const deepParens = "(".repeat(80) + "0." + ")".repeat(80);
  assert.equal(planStepSplit(wrapStep([...a.lines, `#999 = STYLED_ITEM('',${deepParens},#${a.itemId});`])).splittable, false);

  // OVER_RIDING_STYLED_ITEM referencing base style on external geometry outside owning rep
  const extA = makePartRep(100, "ext_a", 0, 0, 0, 1, 1, 1, { color: [1, 0, 0] });
  const extB = makePartRep(600, "ext_b", 0, 0, 0, 2, 2, 2, { color: [0, 0, 1] });
  const badOverride = wrapStep([
    ...extA.lines,
    ...extB.lines,
    `#980 = OVER_RIDING_STYLED_ITEM('bad',(),#${extA.faceIds[0]},#${extB.baseStyleId});`,
  ]);
  assert.match(planStepSplit(badOverride).reason, /outside this definition/i);
});

test("CTO3D inside CDSR with reversed endpoints (!childIsFirst) inverts transform accurately", () => {
  const a = makePartRep(100, "part_a", 0, 0, 0, 1, 1, 1);
  const b = makePartRep(500, "part_b", 0, 0, 0, 1, 1, 1);
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('cto_cdsr_asm','cto_cdsr_asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#11),#30);`,
    `#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);`,
    `#12 = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#13 = DIRECTION('',(0.,0.,1.));`,
    `#14 = DIRECTION('',(1.,0.,0.));`,
    ...makeUnitContext(30, "mm"),
    // Reversed endpoints: parent #10 first, child a.rep second (!childIsFirst).
    // Operator translates (10, 0, 0) with scale 2 -> inverse translates (-5, 0, 0) with scale 0.5.
    `#35 = CARTESIAN_POINT('',(10.,0.,0.));`,
    `#36 = DIRECTION('',(1.,0.,0.));`,
    `#37 = DIRECTION('',(0.,1.,0.));`,
    `#38 = DIRECTION('',(0.,0.,1.));`,
    `#39 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#36,#37,#35,2.,#38);`,
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','a_rev','',#7,#${a.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#10,#${a.rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#39) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    // Second child for >= 2 unique definitions
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','b_norm','',#7,#${b.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${b.origin},#11);`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${b.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
  ];
  const plan = planStepSplit(wrapStep([...asm, ...a.lines, ...b.lines]));
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  const aOcc = plan.occurrences.find((o) => o.name === "a_rev");
  assert.ok(aOcc);
  const p = transformPositions(new Float64Array([10, 0, 0]), aOcc.matrix);
  assertVecClose(p, [0, 0, 0], 1e-12, "inverse CTO3D origin");
  const p1 = transformPositions(new Float64Array([12, 2, 4]), aOcc.matrix);
  assertVecClose(p1, [1, 1, 2], 1e-12, "inverse CTO3D scale+translate");

  // Guard NaN instancedFaces/totalFaces in chooseWorkerPlan (#N4)
  assert.equal(
    chooseWorkerPlan({ ...plan, uniqueDefs: 20, fileBytes: 500_000, maxDefShare: 0.2, instancedFaces: NaN, totalFaces: NaN }).mode,
    "unsplit",
  );
});
