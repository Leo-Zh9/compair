import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { OCCT_PARAMS, unbroken } from "../src/approx/flatten.ts";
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

/**
 * Tessellate each unique definition in a SplitPlan once via real occt-import-js,
 * returning a Map keyed by defId.
 */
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

/**
 * Nearest-vertex Hausdorff-style symmetric deviation between two mesh sets.
 * Exact when both meshes come from the same OCCT B-Rep tessellation (same or
 * rigidly-transformed vertices).
 */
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
    assert.ok(
      Math.abs(a.min[i] - b.min[i]) <= tol,
      `${label} min[${i}] delta=${Math.abs(a.min[i] - b.min[i])} (${a.min[i]} vs ${b.min[i]})`,
    );
    assert.ok(
      Math.abs(a.max[i] - b.max[i]) <= tol,
      `${label} max[${i}] delta=${Math.abs(a.max[i] - b.max[i])} (${a.max[i]} vs ${b.max[i]})`,
    );
  }
}

// ---------------------------------------------------------------------------
// Synthetic STEP box builder (parameterized id base, size, unit, optional void/open shell/color)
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

/**
 * Generates a valid closed 6-face rectangular box (or open 5-face shell) starting at entity id `base`.
 * Returns { lines, shellId, solidId, faceIds }.
 */
function makeBoxShell(base, x0, y0, z0, x1, y1, z1, { open = false, inward = false } = {}) {
  const lines = [];
  let next = base;
  const pt = (x, y, z) => {
    const id = next++;
    lines.push(`#${id} = CARTESIAN_POINT('',(${x}.,${y}.,${z}.));`);
    return id;
  };
  const vp = (pId) => {
    const id = next++;
    lines.push(`#${id} = VERTEX_POINT('',#${pId});`);
    return id;
  };
  const dir = (x, y, z) => {
    const id = next++;
    lines.push(`#${id} = DIRECTION('',(${x}.,${y}.,${z}.));`);
    return id;
  };
  const vec = (dId, mag = 1) => {
    const id = next++;
    lines.push(`#${id} = VECTOR('',#${dId},${mag}.);`);
    return id;
  };
  const line = (pId, vId) => {
    const id = next++;
    lines.push(`#${id} = LINE('',#${pId},#${vId});`);
    return id;
  };
  const edge = (va, vb, cId) => {
    const id = next++;
    lines.push(`#${id} = EDGE_CURVE('',#${va},#${vb},#${cId},.T.);`);
    return id;
  };
  const oedge = (eId, sense) => {
    const id = next++;
    lines.push(`#${id} = ORIENTED_EDGE('',*,*,#${eId},${sense ? ".T." : ".F."});`);
    return id;
  };
  const axis2 = (oId, zId, xId) => {
    const id = next++;
    lines.push(`#${id} = AXIS2_PLACEMENT_3D('',#${oId},#${zId},#${xId});`);
    return id;
  };
  const plane = (aId) => {
    const id = next++;
    lines.push(`#${id} = PLANE('',#${aId});`);
    return id;
  };
  const face = (oeIds, pId, sameSense) => {
    const elId = next++;
    lines.push(`#${elId} = EDGE_LOOP('',(${oeIds.map((i) => `#${i}`).join(",")}));`);
    const fbId = next++;
    lines.push(`#${fbId} = FACE_OUTER_BOUND('',#${elId},.T.);`);
    const fId = next++;
    lines.push(`#${fId} = ADVANCED_FACE('',(#${fbId}),#${pId},${sameSense ? ".T." : ".F."});`);
    return fId;
  };

  // 8 corners
  const c = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const p = c.map(([x, y, z]) => pt(x, y, z));
  const v = p.map((pId) => vp(pId));

  // 12 edges
  const ePairs = [
    [0, 1], [1, 2], [2, 3], [3, 0], // bottom 0..3
    [4, 5], [5, 6], [6, 7], [7, 4], // top    4..7
    [0, 4], [1, 5], [2, 6], [3, 7], // pillars 8..11
  ];
  const e = ePairs.map(([a, b]) => {
    const dx = c[b][0] - c[a][0];
    const dy = c[b][1] - c[a][1];
    const dz = c[b][2] - c[a][2];
    const len = Math.hypot(dx, dy, dz);
    const dId = dir(dx / len, dy / len, dz / len);
    return edge(v[a], v[b], line(p[a], vec(dId, len)));
  });

  // 6 outward-oriented faces
  const fDefs = [
    { edges: [[0, false], [3, false], [2, false], [1, false]], o: p[0], n: [0, 0, -1], ref: [1, 0, 0] }, // z=z0
    { edges: [[4, true], [5, true], [6, true], [7, true]], o: p[4], n: [0, 0, 1], ref: [1, 0, 0] }, // z=z1
    { edges: [[0, true], [9, true], [4, false], [8, false]], o: p[0], n: [0, -1, 0], ref: [1, 0, 0] }, // y=y0
    { edges: [[2, true], [11, true], [6, false], [10, false]], o: p[2], n: [0, 1, 0], ref: [-1, 0, 0] }, // y=y1
    { edges: [[3, true], [8, true], [7, false], [11, false]], o: p[3], n: [-1, 0, 0], ref: [0, 1, 0] }, // x=x0
    { edges: [[1, true], [10, true], [5, false], [9, false]], o: p[1], n: [1, 0, 0], ref: [0, 1, 0] }, // x=x1
  ];

  const useDefs = open ? fDefs.slice(0, 5) : fDefs;
  const faceIds = useDefs.map((fd) => {
    const oeIds = fd.edges.map(([ei, s]) => oedge(e[ei], inward ? !s : s));
    const finalEdges = inward ? [...oeIds].reverse() : oeIds;
    const pId = plane(axis2(fd.o, dir(...fd.n), dir(...fd.ref)));
    return face(finalEdges, pId, !inward);
  });

  const shellId = next++;
  const shellType = open ? "OPEN_SHELL" : "CLOSED_SHELL";
  lines.push(`#${shellId} = ${shellType}('',(${faceIds.map((i) => `#${i}`).join(",")}));`);
  return { lines, shellId, faceIds, next };
}

function makePartRep(base, name, x0, y0, z0, x1, y1, z1, { unit = "mm", open = false, voidBox = null, color = null } = {}) {
  const lines = [];
  let next = base;
  const ac = next++;
  const pc = next++;
  const pdc = next++;
  const prod = next++;
  const pdf = next++;
  const pd = next++;
  const pds = next++;
  const sdr = next++;
  const rep = next++;
  const originPt = next++;
  const zDir = next++;
  const xDir = next++;
  const origin = next++;
  const ctx = next;
  next += unit === "inch" ? 7 : 4;

  lines.push(`#${ac} = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`);
  lines.push(`#${pc} = PRODUCT_CONTEXT('',#${ac},'mechanical');`);
  lines.push(`#${pdc} = PRODUCT_DEFINITION_CONTEXT('part definition',#${ac},'design');`);
  lines.push(`#${prod} = PRODUCT('${name}','${name}','',(#${pc}));`);
  lines.push(`#${pdf} = PRODUCT_DEFINITION_FORMATION('','',#${prod});`);
  lines.push(`#${pd} = PRODUCT_DEFINITION('design','',#${pdf},#${pdc});`);
  lines.push(`#${pds} = PRODUCT_DEFINITION_SHAPE('','',#${pd});`);
  lines.push(`#${sdr} = SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep});`);
  lines.push(`#${originPt} = CARTESIAN_POINT('',(0.,0.,0.));`);
  lines.push(`#${zDir} = DIRECTION('',(0.,0.,1.));`);
  lines.push(`#${xDir} = DIRECTION('',(1.,0.,0.));`);
  lines.push(`#${origin} = AXIS2_PLACEMENT_3D('',#${originPt},#${zDir},#${xDir});`);
  lines.push(...makeUnitContext(ctx, unit));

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

  if (color) {
    const rgb = next++;
    const fasc = next++;
    const fas = next++;
    const ssfa = next++;
    const sss = next++;
    const ssu = next++;
    const psa = next++;
    const si = next++;
    const mdgpr = next++;
    lines.push(`#${rgb} = COLOUR_RGB('',${color[0]},${color[1]},${color[2]});`);
    lines.push(`#${fasc} = FILL_AREA_STYLE_COLOUR('',#${rgb});`);
    lines.push(`#${fas} = FILL_AREA_STYLE('',(#${fasc}));`);
    lines.push(`#${ssfa} = SURFACE_STYLE_FILL_AREA(#${fas});`);
    lines.push(`#${sss} = SURFACE_SIDE_STYLE('',(#${ssfa}));`);
    lines.push(`#${ssu} = SURFACE_STYLE_USAGE(.BOTH.,#${sss});`);
    lines.push(`#${psa} = PRESENTATION_STYLE_ASSIGNMENT((#${ssu}));`);
    lines.push(`#${si} = STYLED_ITEM('color',(#${psa}),#${itemId});`);
    lines.push(`#${mdgpr} = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(#${si}),#${ctx});`);
  }

  return { lines, pd, rep, origin, ctx, itemId, next };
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
// 1. chooseWorkerPlan() crossover rules
// ---------------------------------------------------------------------------

test("chooseWorkerPlan encodes all benchmark-grounded crossover thresholds", () => {
  const basePlan = (overrides = {}) => ({
    splittable: true,
    header: "",
    definitions: [],
    occurrences: [],
    totalFaces: 400,
    fileBytes: 500 * 1024,
    uniqueDefs: 25,
    dedupRatio: 2,
    maxDefShare: 0.25,
    lptOrder: [],
    ...overrides,
  });

  // Unsplittable
  const refused = chooseWorkerPlan({ splittable: false, reason: "cycle detected" }, { cores: 8 });
  assert.deepEqual(refused, { workers: 1, mode: "unsplit", reason: "cycle detected", estimatedWorkerMemMb: 29 });

  // Below thresholds -> unsplit
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 9 }), { cores: 8 }).mode, "unsplit");
  assert.equal(chooseWorkerPlan(basePlan({ fileBytes: 100 * 1024 - 1 }), { cores: 8 }).mode, "unsplit");
  assert.equal(chooseWorkerPlan(basePlan({ totalFaces: 129 }), { cores: 8 }).mode, "unsplit");
  assert.equal(chooseWorkerPlan(basePlan({ maxDefShare: 0.71 }), { cores: 8 }).mode, "unsplit");

  // Exact boundary accepted (10 defs, 100 KiB, 130 faces, 0.70 share)
  const boundary = chooseWorkerPlan(
    basePlan({ uniqueDefs: 10, fileBytes: 100 * 1024, totalFaces: 130, maxDefShare: 0.70 }),
    { cores: 8, warm: false },
  );
  assert.equal(boundary.mode, "split");
  assert.equal(boundary.workers, 2);
  assert.equal(boundary.estimatedWorkerMemMb, 59);

  // 10..19 defs: cold=2, warm=min(4, cores)
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 15 }), { cores: 8, warm: false }).workers, 2);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 15 }), { cores: 8, warm: true }).workers, 4);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 15 }), { cores: 3, warm: true }).workers, 3);

  // 20..149 defs: cold=min(4, cores), warm=min(8, cores)
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 20 }), { cores: 8, warm: false }).workers, 4);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 149 }), { cores: 8, warm: true }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 50 }), { cores: 3, warm: false }).workers, 3);

  // >= 150 defs: min(8, cores) regardless of warm/cold
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 150 }), { cores: 8, warm: false }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, warm: true }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 6, warm: false }).workers, 6);

  // maxWorkers cap
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, maxWorkers: 3 }).workers, 3);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, maxWorkers: 1 }).mode, "unsplit");

  // memoryBudgetMb cap (29 MiB base + 30 MiB per additional worker)
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 239 }).workers, 8);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 120 }).workers, 4);
  assert.equal(chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 60 }).workers, 2);
  const tight = chooseWorkerPlan(basePlan({ uniqueDefs: 200 }), { cores: 8, memoryBudgetMb: 50 });
  assert.equal(tight.workers, 1);
  assert.equal(tight.mode, "unsplit");
});

// ---------------------------------------------------------------------------
// 2. Matrix math helpers
// ---------------------------------------------------------------------------

test("transformPositions and mat4Det3 operate in Float64 precision", () => {
  const m = new Float64Array([
    -1, 0, 0, 0,
    0, 2, 0, 0,
    0, 0, 3, 0,
    1000000.5, -2000000.25, 3.125, 1,
  ]);
  assert.equal(mat4Det3(m), -6);
  const out = transformPositions(new Float64Array([1, 2, 3]), m);
  assert.ok(out instanceof Float64Array);
  assert.deepEqual([...out], [999999.5, -1999996.25, 12.125]);
});

// ---------------------------------------------------------------------------
// 3. Real repo STEP fixture parity (examples/gantry-review/base.step)
// ---------------------------------------------------------------------------

test("differential parity vs unsplit on real fixture examples/gantry-review/base.step", async () => {
  const api = await getKernel();
  const bytes = loadFixture("../../examples/gantry-review/base.step");
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.uniqueDefs, 10);
  assert.ok(plan.dedupRatio > 1, `expected deduplication, got ${plan.dedupRatio}`);
  assert.equal(plan.occurrences.length, 45);
  assert.equal(plan.lptOrder.length, plan.uniqueDefs);

  // Verify LPT ordering descending by faceCount
  const defById = new Map(plan.definitions.map((d) => [d.defId, d]));
  for (let i = 1; i < plan.lptOrder.length; i++) {
    const prev = defById.get(plan.lptOrder[i - 1]);
    const curr = defById.get(plan.lptOrder[i]);
    assert.ok(
      prev.faceCount > curr.faceCount ||
        (prev.faceCount === curr.faceCount && prev.byteSize >= curr.byteSize),
      `LPT order violated at index ${i}`,
    );
  }

  const defResults = tessellateDefinitions(api, plan);
  const stitched = stitchSplitResults(plan, defResults);
  const unsplitRaw = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplitRaw.success, true);

  const sStats = meshStats(stitched.meshes);
  const uStats = meshStats(unsplitRaw.meshes);
  assert.equal(sStats.count, uStats.count, "mesh count mismatch");
  assert.equal(sStats.faces, uStats.faces, "face count mismatch");
  assert.equal(sStats.verts, uStats.verts, "vertex count mismatch");
  assert.equal(sStats.tris, uStats.tris, "triangle count mismatch");
  assertBboxClose(sStats.bbox, uStats.bbox, 1e-4, "gantry-review/base.step");

  const maxDev = maxVertexDeviation(stitched.meshes, unsplitRaw.meshes);
  assert.ok(maxDev < 1e-3, `max surface vertex deviation too large: ${maxDev}`);
});

test("differential parity vs unsplit on real fixtures head.step and gantry.step", async () => {
  const api = await getKernel();
  for (const rel of ["../../examples/gantry-review/head.step", "../../examples/gantry.step"]) {
    const bytes = loadFixture(rel);
    const plan = planStepSplit(bytes);
    assert.equal(plan.splittable, true, `${rel}: ${plan.splittable ? "" : plan.reason}`);
    const defResults = tessellateDefinitions(api, plan);
    const stitched = stitchSplitResults(plan, defResults);
    const unsplitRaw = api.ReadStepFile(bytes, OCCT_PARAMS);
    assert.equal(unsplitRaw.success, true);
    const sStats = meshStats(stitched.meshes);
    const uStats = meshStats(unsplitRaw.meshes);
    assert.equal(sStats.count, uStats.count, `${rel} mesh count`);
    assert.equal(sStats.faces, uStats.faces, `${rel} face count`);
    assert.equal(sStats.tris, uStats.tris, `${rel} tri count`);
    assertBboxClose(sStats.bbox, uStats.bbox, 1e-4, rel);
  }
});

// ---------------------------------------------------------------------------
// 4. Synthetic NAUO repeated assembly + deduplication parity
// ---------------------------------------------------------------------------

test("synthetic NAUO assembly deduplicates repeated definitions with exact parity", async () => {
  const api = await getKernel();
  const a = makePartRep(100, "block_a", 0, 0, 0, 10, 20, 30);
  const b = makePartRep(500, "block_b", 0, 0, 0, 5, 5, 12);
  const rootLines = [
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
    // Placement 1: translate (50, 0, 0)
    `#15 = AXIS2_PLACEMENT_3D('',#16,#17,#18);`,
    `#16 = CARTESIAN_POINT('',(50.,0.,0.));`,
    `#17 = DIRECTION('',(0.,0.,1.));`,
    `#18 = DIRECTION('',(1.,0.,0.));`,
    // Placement 2: translate (100, 20, 5) + 90 deg rotation around Z
    `#19 = AXIS2_PLACEMENT_3D('',#20,#21,#22);`,
    `#20 = CARTESIAN_POINT('',(100.,20.,5.));`,
    `#21 = DIRECTION('',(0.,0.,1.));`,
    `#22 = DIRECTION('',(0.,1.,0.));`,
    // Placement 3: block_b at (-40, 10, 0)
    `#23 = AXIS2_PLACEMENT_3D('',#24,#25,#26);`,
    `#24 = CARTESIAN_POINT('',(-40.,10.,0.));`,
    `#25 = DIRECTION('',(0.,0.,1.));`,
    `#26 = DIRECTION('',(1.,0.,0.));`,
    ...makeUnitContext(30, "mm"),
    // NAUO 1: block_a at #15
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','a_1','',#7,#${a.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${a.origin},#15);`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${a.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    // NAUO 2: block_a (repeated!) at #19
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','a_2','',#7,#${a.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${a.origin},#19);`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${a.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
    // NAUO 3: block_b at #23
    `#60 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('3','b_1','',#7,#${b.pd},$);`,
    `#61 = PRODUCT_DEFINITION_SHAPE('Placement','',#60);`,
    `#62 = ITEM_DEFINED_TRANSFORMATION('','',#${b.origin},#23);`,
    `#63 = ( REPRESENTATION_RELATIONSHIP('','',#${b.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#62) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#64 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#63,#61);`,
  ];

  const bytes = wrapStep([...rootLines, ...a.lines, ...b.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.uniqueDefs, 2);
  assert.equal(plan.occurrences.length, 3);
  assert.equal(plan.dedupRatio, 1.5);

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);

  assert.equal(stitched.meshes.length, unsplit.meshes.length);
  assertBboxClose(bboxOf(stitched.meshes), bboxOf(unsplit.meshes), 1e-4, "nauo-dedup");
  assert.ok(maxVertexDeviation(stitched.meshes, unsplit.meshes) < 1e-4);
});

// ---------------------------------------------------------------------------
// 5. MAPPED_ITEM + CARTESIAN_TRANSFORMATION_OPERATOR_3D (scale + mirroring)
// ---------------------------------------------------------------------------

test("MAPPED_ITEM with CARTESIAN_TRANSFORMATION_OPERATOR_3D handles scale and mirroring (outward winding)", async () => {
  const api = await getKernel();
  const a = makePartRep(100, "part_a", 0, 0, 0, 10, 5, 4);
  const b = makePartRep(500, "part_b", 0, 0, 0, 3, 4, 5);
  const asm = [
    `#1 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3 = PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#5 = PRODUCT('mapped_asm','mapped_asm','',(#3));`,
    `#6 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#7 = PRODUCT_DEFINITION('design','',#6,#4);`,
    `#8 = PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9 = SHAPE_DEFINITION_REPRESENTATION(#8,#10);`,
    `#10 = SHAPE_REPRESENTATION('',(#40,#41,#42),#30);`,
    ...makeUnitContext(30, "mm"),
    // Mapping sources
    `#35 = REPRESENTATION_MAP(#${a.origin},#${a.rep});`,
    `#36 = REPRESENTATION_MAP(#${b.origin},#${b.rep});`,
    // Op 1: translate (20, 0, 0) + uniform scale 2.0
    `#50 = CARTESIAN_POINT('',(20.,0.,0.));`,
    `#51 = DIRECTION('',(1.,0.,0.));`,
    `#52 = DIRECTION('',(0.,1.,0.));`,
    `#53 = DIRECTION('',(0.,0.,1.));`,
    `#54 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#51,#52,#50,2.,#53);`,
    // Op 2: mirror across YZ plane (axis1 = -X) at (0, 15, 0) -> det = -1!
    `#60 = CARTESIAN_POINT('',(0.,15.,0.));`,
    `#61 = DIRECTION('',(-1.,0.,0.));`,
    `#62 = DIRECTION('',(0.,1.,0.));`,
    `#63 = DIRECTION('',(0.,0.,1.));`,
    `#64 = CARTESIAN_TRANSFORMATION_OPERATOR_3D('','',#61,#62,#60,1.,#63);`,
    // Op 3: translate part_b to (0, 0, 30)
    `#70 = CARTESIAN_POINT('',(0.,0.,30.));`,
    `#71 = AXIS2_PLACEMENT_3D('',#70,#53,#51);`,
    // Mapped items
    `#40 = MAPPED_ITEM('scaled',#35,#54);`,
    `#41 = MAPPED_ITEM('mirrored',#35,#64);`,
    `#42 = MAPPED_ITEM('other',#36,#71);`,
  ];

  const bytes = wrapStep([...asm, ...a.lines, ...b.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  assert.equal(plan.uniqueDefs, 2);
  assert.equal(plan.occurrences.length, 3);
  assert.equal(plan.occurrences[0].mirrored, false);
  assert.equal(plan.occurrences[1].mirrored, true);
  assert.ok(mat4Det3(plan.occurrences[1].matrix) < 0);

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  // Scaled box (20 x 10 x 8 = 1600 mm^3)
  assert.ok(Math.abs(signedVolume(stitched.meshes[0]) - 1600) < 1e-2, `scaled vol=${signedVolume(stitched.meshes[0])}`);
  // Mirrored box MUST still have positive signed volume (+200 mm^3) thanks to winding flip!
  assert.ok(Math.abs(signedVolume(stitched.meshes[1]) - 200) < 1e-2, `mirrored vol=${signedVolume(stitched.meshes[1])}`);
  // Outward normals on mirrored mesh must agree with flipped triangle face normals
  const mm = stitched.meshes[1];
  assert.ok(mm.attributes.normal, "mirrored mesh should retain normals");
  const pos = mm.attributes.position.array;
  const nor = mm.attributes.normal.array;
  const idx = mm.index.array;
  for (let i = 0; i < idx.length; i += 3) {
    const [i0, i1, i2] = [idx[i], idx[i + 1], idx[i + 2]];
    const e1 = [pos[i1 * 3] - pos[i0 * 3], pos[i1 * 3 + 1] - pos[i0 * 3 + 1], pos[i1 * 3 + 2] - pos[i0 * 3 + 2]];
    const e2 = [pos[i2 * 3] - pos[i0 * 3], pos[i2 * 3 + 1] - pos[i0 * 3 + 1], pos[i2 * 3 + 2] - pos[i0 * 3 + 2]];
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const dot = fn[0] * nor[i0 * 3] + fn[1] * nor[i0 * 3 + 1] + fn[2] * nor[i0 * 3 + 2];
    assert.ok(dot > 0, `mirrored triangle ${i / 3} normal disagrees with winding (dot=${dot})`);
  }

  // Verify exact analytical transformed bboxes:
  // - scaled: [0,0,0]..[10,5,4] scaled by 2 + translated (20,0,0) => [20,0,0]..[40,10,8]
  assertBboxClose(bboxOf([stitched.meshes[0]]), { min: [20, 0, 0], max: [40, 10, 8] }, 1e-4, "cto3d-scaled");
  // - mirrored: [0,0,0]..[10,5,4] mirrored in X + translated (0,15,0) => [-10,15,0]..[0,20,4]
  assertBboxClose(bboxOf([stitched.meshes[1]]), { min: [-10, 15, 0], max: [0, 20, 4] }, 1e-4, "cto3d-mirrored");
  // - part_b via AXIS2_PLACEMENT_3D translated (0,0,30) => [0,0,30]..[3,4,35]
  assertBboxClose(bboxOf([stitched.meshes[2]]), { min: [0, 0, 30], max: [3, 4, 35] }, 1e-4, "axis2-other");

  // Note: occt-import-js@0.0.23 ignores CARTESIAN_TRANSFORMATION_OPERATOR_3D on unsplit
  // reads (leaving part_a at origin) while still applying AXIS2_PLACEMENT_3D on part_b.
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);
  assert.equal(unsplit.meshes.length, stitched.meshes.length);
  assertBboxClose(bboxOf([stitched.meshes[2]]), bboxOf([unsplit.meshes[2]]), 1e-4, "mapped-axis2-parity");
});

test("MAPPED_ITEM with AXIS2_PLACEMENT_3D matches unsplit OCCT exactly (translation + rotation)", async () => {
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
  assert.equal(stitched.meshes.length, unsplit.meshes.length);
  assertBboxClose(bboxOf(stitched.meshes), bboxOf(unsplit.meshes), 1e-4, "mapped-axis2-full");
  assert.ok(maxVertexDeviation(stitched.meshes, unsplit.meshes) < 1e-4);
});

// ---------------------------------------------------------------------------
// 6. Mixed units (mm assembly referencing an inch part)
// ---------------------------------------------------------------------------

test("mixed units (mm assembly referencing inch part) matches unsplit 25.4x scaling exactly", async () => {
  const api = await getKernel();
  const inchPart = makePartRep(100, "inch_block", 0, 0, 0, 1, 2, 3, { unit: "inch" });
  const mmPart = makePartRep(500, "mm_block", 0, 0, 0, 10, 10, 10, { unit: "mm" });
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
    `#15 = AXIS2_PLACEMENT_3D('',#16,#17,#18);`,
    `#16 = CARTESIAN_POINT('',(100.,0.,0.));`,
    `#17 = DIRECTION('',(0.,0.,1.));`,
    `#18 = DIRECTION('',(1.,0.,0.));`,
    `#19 = AXIS2_PLACEMENT_3D('',#20,#21,#22);`,
    `#20 = CARTESIAN_POINT('',(-20.,5.,0.));`,
    `#21 = DIRECTION('',(0.,0.,1.));`,
    `#22 = DIRECTION('',(1.,0.,0.));`,
    ...makeUnitContext(30, "mm"),
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','inch_occ','',#7,#${inchPart.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = ITEM_DEFINED_TRANSFORMATION('','',#${inchPart.origin},#15);`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${inchPart.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
    `#50 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','mm_occ','',#7,#${mmPart.pd},$);`,
    `#51 = PRODUCT_DEFINITION_SHAPE('Placement','',#50);`,
    `#52 = ITEM_DEFINED_TRANSFORMATION('','',#${mmPart.origin},#19);`,
    `#53 = ( REPRESENTATION_RELATIONSHIP('','',#${mmPart.rep},#10) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#52) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#54 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#53,#51);`,
  ];

  const bytes = wrapStep([...asm, ...inchPart.lines, ...mmPart.lines]);
  const plan = planStepSplit(bytes);
  assert.equal(plan.splittable, true, plan.splittable ? "" : plan.reason);
  const inchDef = plan.definitions.find((d) => d.name === "inch_block");
  assert.ok(inchDef);
  assert.ok(Math.abs(inchDef.unitScaleToMm - 25.4) < 1e-9);

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);

  // Verify the 1x2x3 inch block sits at [100, 125.4] x [0, 50.8] x [0, 76.2] in mm.
  const inchMesh = stitched.meshes.find((m) => m.name === "inch_occ");
  assert.ok(inchMesh);
  assertBboxClose(bboxOf([inchMesh]), { min: [100, 0, 0], max: [125.4, 50.8, 76.2] }, 1e-4, "inch_occ");
  assertBboxClose(bboxOf(stitched.meshes), bboxOf(unsplit.meshes), 1e-4, "mixed-units");
});

// ---------------------------------------------------------------------------
// 7. STYLED_ITEM color preservation vs unsplit
// ---------------------------------------------------------------------------

test("STYLED_ITEM colors are preserved across split sub-files and match unsplit", async () => {
  const api = await getKernel();
  const red = makePartRep(100, "red_part", 0, 0, 0, 10, 10, 10, { color: [1.0, 0.0, 0.0] });
  const blue = makePartRep(600, "blue_part", 0, 0, 0, 10, 10, 10, { color: [0.0, 0.0, 1.0] });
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

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);

  const redS = stitched.meshes.find((m) => m.name === "red");
  const blueS = stitched.meshes.find((m) => m.name === "blue");
  assert.ok(redS?.color, "red mesh lost color");
  assert.ok(blueS?.color, "blue mesh lost color");
  assert.deepEqual(redS.color, [1, 0, 0]);
  assert.deepEqual(blueS.color, [0, 0, 1]);
  assert.deepEqual(
    stitched.meshes.map((m) => m.color),
    unsplit.meshes.map((m) => m.color),
  );
});

// ---------------------------------------------------------------------------
// 8. BREP_WITH_VOIDS and OPEN_SHELL handling
// ---------------------------------------------------------------------------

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
  // 12 faces in hollow block (6 outer + 6 void) + 5 faces in open tray = 17 faces
  assert.equal(plan.totalFaces, 17);

  const stitched = stitchSplitResults(plan, tessellateDefinitions(api, plan));
  const unsplit = api.ReadStepFile(bytes, OCCT_PARAMS);
  assert.equal(unsplit.success, true);

  const sStats = meshStats(stitched.meshes);
  const uStats = meshStats(unsplit.meshes);
  assert.equal(sStats.count, uStats.count);
  assert.equal(sStats.faces, uStats.faces);
  assert.equal(sStats.tris, uStats.tris);
  assertBboxClose(sStats.bbox, uStats.bbox, 1e-4, "void-and-open");
});

// ---------------------------------------------------------------------------
// 9. Safe fallback refusal tests
// ---------------------------------------------------------------------------

test("planStepSplit safely refuses invalid, cyclic, dangling, ambiguous, external, and unsupported files", () => {
  // Truncated / missing END-ISO-10303-21;
  const full = loadFixture("../../examples/gantry-review/base.step");
  const truncated = full.slice(0, Math.floor(full.length / 2));
  assert.equal(planStepSplit(truncated).splittable, false);

  // Single-definition box fixture
  const single = loadFixture("../../fixtures/accuracy/box.step");
  const singlePlan = planStepSplit(single);
  assert.equal(singlePlan.splittable, false);
  assert.match(singlePlan.reason, /Single unique definition/i);

  // External part reference
  const ext = wrapStep([
    `#1 = PROPERTY_DEFINITION('external definition','',#2);`,
    `#2 = PRODUCT_DEFINITION('design','',#3,#4);`,
    `#3 = PRODUCT_DEFINITION_FORMATION('','',#5);`,
    `#4 = PRODUCT_DEFINITION_CONTEXT('part definition',#6,'design');`,
    `#5 = PRODUCT('ext','ext','',(#7));`,
    `#6 = APPLICATION_CONTEXT('');`,
    `#7 = PRODUCT_CONTEXT('',#6,'mechanical');`,
  ]);
  assert.equal(planStepSplit(ext).splittable, false);

  // Cyclic assembly DAG (A -> B -> A)
  const a = makePartRep(100, "a", 0, 0, 0, 1, 1, 1);
  const b = makePartRep(500, "b", 0, 0, 0, 1, 1, 1);
  const cyclic = wrapStep([
    ...a.lines,
    ...b.lines,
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
  const cyclicPlan = planStepSplit(cyclic);
  assert.equal(cyclicPlan.splittable, false);
  assert.match(cyclicPlan.reason, /Cyclic/i);

  // Dangling geometry reference
  const baseText = new TextDecoder().decode(full);
  const danglingText = baseText.replace("#82 = CLOSED_SHELL(", "#999999 = CLOSED_SHELL(");
  assert.notEqual(danglingText, baseText);
  assert.equal(planStepSplit(enc(danglingText)).splittable, false);

  // Ambiguous conflicting length units in a representation context
  const ambig = wrapStep([
    ...a.lines.filter((l) => !l.startsWith(`#${a.ctx} =`)),
    `#${a.ctx} = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${a.ctx + 1},#950,#${a.ctx + 2},#${a.ctx + 3})) REPRESENTATION_CONTEXT('Context #1','3D Context') );`,
    `#950 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );`,
  ]);
  const ambigPlan = planStepSplit(ambig);
  assert.equal(ambigPlan.splittable, false);
  assert.match(ambigPlan.reason, /Ambiguous conflicting length units/i);

  // Wireframe GEOMETRIC_CURVE_SET refusal
  const wireframe = wrapStep([
    ...a.lines,
    `#990 = GEOMETRIC_CURVE_SET('curve',());`,
  ]);
  const wirePlan = planStepSplit(wireframe);
  assert.equal(wirePlan.splittable, false);
  assert.match(wirePlan.reason, /wireframe|GEOMETRIC_CURVE_SET/i);

  // Unsupported transformation type on CDSR
  const badTrans = wrapStep([
    ...a.lines,
    ...b.lines,
    `#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','ab','',#${a.pd},#${b.pd},$);`,
    `#41 = PRODUCT_DEFINITION_SHAPE('Placement','',#40);`,
    `#42 = CARTESIAN_POINT('',(0.,0.,0.));`,
    `#43 = ( REPRESENTATION_RELATIONSHIP('','',#${b.rep},#${a.rep}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#42) SHAPE_REPRESENTATION_RELATIONSHIP() );`,
    `#44 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#43,#41);`,
  ]);
  const badTransPlan = planStepSplit(badTrans);
  assert.equal(badTransPlan.splittable, false);
  assert.match(badTransPlan.reason, /Unsupported transformation type/i);

  // Unmapped stray solid not owned by any definition
  const strayShell = makeBoxShell(900, 0, 0, 0, 1, 1, 1);
  const stray = wrapStep([
    ...a.lines,
    ...b.lines,
    ...strayShell.lines,
    `#${strayShell.next} = MANIFOLD_SOLID_BREP('stray',#${strayShell.shellId});`,
  ]);
  const strayPlan = planStepSplit(stray);
  assert.equal(strayPlan.splittable, false);
  assert.match(strayPlan.reason, /Unmapped top-level solid/i);
});
