// A turned part as a STEP file. The profile is a list of [radius, height], from the axis outwards along the bottom,
// up and back to the axis. [radius, height, r] ends a rounding of that radius.
export function turnedPart(profile) {
  let n = 0;
  const lines = [], faces = [], put = (text) => (lines.push(`#${++n}=${text};`), "#" + n), num = (v) => v.toFixed(9);
  const way = (d) => put(`DIRECTION('',(${d.map(num)}))`), place = (p, z, x) => put(`AXIS2_PLACEMENT_3D('',${put(`CARTESIAN_POINT('',(${p.map(num)}))`)},${way(z)},${way(x)})`);
  const use = (edge, same) => put(`ORIENTED_EDGE('',*,*,${edge},.${same ? "T" : "F"}.)`), up = [0, 0, 1], across = [1, 0, 0];
  const rings = profile.map(([r, z]) => {
    const corner = r && put(`VERTEX_POINT('',${put(`CARTESIAN_POINT('',(${[r, 0, z].map(num)}))`)})`);
    return r && { corner, edge: put(`EDGE_CURVE('',${corner},${corner},${put(`CIRCLE('',${place([0, 0, z], up, across)},${num(r)})`)},.T.)`) };
  });
  profile.slice(1).forEach(([r, z, round], i) => {
    const [a, b] = [rings[i], rings[i + 1]], [r0, z0] = profile[i], long = Math.hypot(r - r0, z - z0), out = z > z0 || (z === z0 && r > r0), middle = round && [Math.min(r, r0), Math.min(z, z0)];
    const curve = round ? put(`CIRCLE('',${place([middle[0], 0, middle[1]], [0, -1, 0], across)},${num(round)})`) : put(`LINE('',${put(`CARTESIAN_POINT('',(${[r0, 0, z0].map(num)}))`)},${put(`VECTOR('',${way([(r - r0) / long, 0, (z - z0) / long])},1.)`)})`);
    const seam = a && b && put(`EDGE_CURVE('',${a.corner},${b.corner},${curve},.T.)`), wider = r > r0 === z > z0;
    const surface = z === z0 ? put(`PLANE('',${place([0, 0, z], [0, 0, r > r0 ? -1 : 1], across)})`)
      : round ? put(`TOROIDAL_SURFACE('',${place([0, 0, middle[1]], up, across)},${num(middle[0])},${num(round)})`)
      : r === r0 ? put(`CYLINDRICAL_SURFACE('',${place([0, 0, 0], up, across)},${num(r)})`)
      : put(`CONICAL_SURFACE('',${place([0, 0, wider ? z0 : z], [0, 0, wider === z > z0 ? 1 : -1], across)},${num(Math.min(r, r0))},${num(Math.atan(Math.abs(r - r0) / Math.abs(z - z0)))})`);
    const edges = [a && use(a.edge, true), seam && use(seam, true), b && use(b.edge, false), seam && use(seam, false)].filter(Boolean);
    faces.push(put(`ADVANCED_FACE('',(${put(`FACE_BOUND('',${put(`EDGE_LOOP('',(${edges}))`)},.T.)`)}),${surface},.${z === z0 || out ? "T" : "F"}.)`));
  });
  put(`MANIFOLD_SOLID_BREP('',${put(`CLOSED_SHELL('',(${faces}))`)})`);
  const units = ["LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)", "NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.)"].map((u) => put(`(${u})`));
  put(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${units}))REPRESENTATION_CONTEXT('',''))`);
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

// The same solid with the product records that the CAD kernel needs to read it.
export function turnedStepPart(profile) {
  const text = turnedPart(profile), id = (name) => text.match(new RegExp("(#\\d+)=" + name))[1];
  return text.replace(/ENDSEC;\nEND-ISO/, (end) => [
    `ADVANCED_BREP_SHAPE_REPRESENTATION('',(${id("MANIFOLD_SOLID_BREP")}),${id("\\(GEOMETRIC_REPRESENTATION_CONTEXT")})`,
    "APPLICATION_CONTEXT('')", "PRODUCT_CONTEXT('',#900001,'mechanical')", "PRODUCT('part','part','',(#900002))",
    "PRODUCT_DEFINITION_FORMATION('','',#900003)", "PRODUCT_DEFINITION_CONTEXT('part definition',#900001,'design')",
    "PRODUCT_DEFINITION('design','',#900004,#900005)", "PRODUCT_DEFINITION_SHAPE('','',#900006)",
    "SHAPE_DEFINITION_REPRESENTATION(#900007,#900000)",
  ].map((record, i) => `#${900000 + i}=${record};\n`).join("") + end);
}
