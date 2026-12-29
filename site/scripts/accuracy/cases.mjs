// Ground truth is defined by construction, not by Compair, the renderer or a CAD kernel.
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { turnedStepPart } from "./turned.mjs";

const input = (name, bytes) => ({ name, bytes: typeof bytes === "string" ? strToU8(bytes) : new Uint8Array(bytes) });
const mesh = (vertices, triangles) => ({ vertices, triangles });
export function box(width = 10, x = 0, reverse = false) {
  const vertices = [[x, 0, 0], [x + width, 0, 0], [x + width, 10, 0], [x, 10, 0],
    [x, 0, 10], [x + width, 0, 10], [x + width, 10, 10], [x, 10, 10]];
  const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return mesh(vertices, quads.flatMap(([a, b, c, d]) => reverse ? [[a, b, d], [b, c, d]] : [[a, b, c], [a, c, d]]));
}

// Open planar square, with the optional open interior deleted. Its symmetric Hausdorff
// distance from the original plate is exactly half the opening width (the center is furthest).
export function plate(hole = 0) {
  const side = 200, x = 51.123, y = 70.321;
  const rectangles = hole ? [[0, 0, side, y], [0, y + hole, side, side], [0, y, x, y + hole],
    [x + hole, y, side, y + hole]] : [[0, 0, side, side]];
  const vertices = [], triangles = [];
  for (const [x0, y0, x1, y1] of rectangles) {
    const i = vertices.length;
    vertices.push([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]);
    triangles.push([i, i + 1, i + 2], [i, i + 2, i + 3]);
  }
  return mesh(vertices, triangles);
}

// Curved surfaces as polygon meshes. Every corner is on the circle or sphere, so growing the radius by d moves
// the surfaces apart by exactly d (a corner of the larger one is d from the smaller one, and no point is farther).
export function cylinder(radius, sides = 48, apex = 0, turn = 0) {
  const ring = (z) => Array.from({ length: sides }, (_, i) => {
    const angle = 2 * Math.PI * (i + turn) / sides;
    return [radius * Math.cos(angle), radius * Math.sin(angle), z];
  });
  const triangles = [];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    triangles.push([i, j, sides + j], [i, sides + j, sides + i]);
  }
  for (let i = 1; i < sides - 1; i++) {
    const [a, b, c] = [apex, (apex + i) % sides, (apex + i + 1) % sides];
    triangles.push([a, c, b], [sides + a, sides + b, sides + c]);
  }
  return mesh([...ring(0), ...ring(10)], triangles);
}
export function sphere(radius, sides = 24, rings = 12) {
  const vertices = [[0, 0, -radius], [0, 0, radius]], triangles = [];
  for (let k = 1; k < rings; k++) for (let i = 0; i < sides; i++) {
    const lat = Math.PI * (k / rings - 0.5), lon = 2 * Math.PI * i / sides;
    vertices.push([radius * Math.cos(lat) * Math.cos(lon), radius * Math.cos(lat) * Math.sin(lon), radius * Math.sin(lat)]);
  }
  const at = (k, i) => 2 + (k - 1) * sides + i % sides;
  for (let i = 0; i < sides; i++) {
    triangles.push([0, at(1, i + 1), at(1, i)], [1, at(rings - 1, i), at(rings - 1, i + 1)]);
    for (let k = 1; k < rings - 1; k++) triangles.push([at(k, i), at(k, i + 1), at(k + 1, i + 1)], [at(k, i), at(k + 1, i + 1), at(k + 1, i)]);
  }
  return mesh(vertices, triangles);
}

// Several shells as one mesh.
const joined = (...meshes) => {
  const vertices = [], triangles = [];
  for (const m of meshes) {
    triangles.push(...m.triangles.map((t) => t.map((i) => i + vertices.length)));
    vertices.push(...m.vertices);
  }
  return mesh(vertices, triangles);
};
// A cuboid from corner to corner, inside out for the wall of a cavity.
function cuboid([x0, y0, z0], [x1, y1, z1], inward = false) {
  const unit = box();
  return mesh(unit.vertices.map(([x, y, z]) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0]),
    inward ? unit.triangles.map(([a, b, c]) => [a, c, b]) : unit.triangles);
}
// The 10 mm cube with a square hole of width w through it.
function frame(w) {
  const a = 5 - w / 2, b = 5 + w / 2;
  const vertices = [0, 10].flatMap((z) => [[0, 0, z], [10, 0, z], [10, 10, z], [0, 10, z], [a, a, z], [b, a, z], [b, b, z], [a, b, z]]);
  const quads = [0, 1, 2, 3].flatMap((i) => {
    const j = (i + 1) % 4;
    return [[i, i + 4, j + 4, j], [8 + i, 8 + j, 12 + j, 12 + i], [i, j, 8 + j, 8 + i], [4 + i, 12 + i, 12 + j, 4 + j]];
  });
  return mesh(vertices, quads.flatMap(([p, q, r, t]) => [[p, q, r], [p, r, t]]));
}

// Named OBJ objects, in this order.
const objects = (parts) => {
  let offset = 0;
  return input("assembly.obj", parts.map(([name, { vertices, triangles }]) => {
    const text = "o " + name + "\n" + vertices.map((p) => "v " + p.join(" ")).join("\n")
      + "\n" + triangles.map((t) => "f " + t.map((i) => i + 1 + offset).join(" ")).join("\n") + "\n";
    offset += vertices.length;
    return text;
  }).join(""));
};
const obj = ({ vertices, triangles }, k = 1) => input("part.obj", "o part\n"
  + vertices.map((p) => "v " + p.map((v) => v * k).join(" ")).join("\n")
  + "\n" + triangles.map((t) => "f " + t.map((i) => i + 1).join(" ")).join("\n") + "\n");
const normal = (a, b, c) => {
  const v = b.map((x, i) => x - a[i]), w = c.map((x, i) => x - a[i]);
  const n = [v[1] * w[2] - v[2] * w[1], v[2] * w[0] - v[0] * w[2], v[0] * w[1] - v[1] * w[0]];
  const norm = Math.hypot(...n);
  return n.map((x) => x / norm);
};
const stl = ({ vertices, triangles }) => input("part.stl", "solid part\n" + triangles.map((t) => {
  const v = t.map((i) => vertices[i]);
  return "facet normal " + normal(...v).join(" ") + "\nouter loop\n" + v.map((p) => "vertex " + p.join(" ")).join("\n") + "\nendloop\nendfacet";
}).join("\n") + "\nendsolid part\n");
const binaryStl = ({ vertices, triangles }) => {
  const bytes = new Uint8Array(84 + 50 * triangles.length), view = new DataView(bytes.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((t, j) => {
    const v = t.map((i) => vertices[i]);
    [normal(...v), ...v].flat().forEach((n, i) => view.setFloat32(84 + 50 * j + 4 * i, n, true));
  });
  return input("part.stl", bytes);
};
const threeMF = ({ vertices, triangles }, unit = "millimeter", k = 1, { model = "", inMesh = "" } = {}) => input("part.3mf", zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
  "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
  "3D/3dmodel.model": strToU8('<model unit="' + unit + '" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"' + model + '><resources><object id="1" name="part" type="model"><mesh><vertices>'
    + vertices.map(([x,y,z]) => '<vertex x="' + x*k + '" y="' + y*k + '" z="' + z*k + '"/>').join("")
    + '</vertices><triangles>' + triangles.map(([a,b,c]) => '<triangle v1="' + a + '" v2="' + b + '" v3="' + c + '"/>').join("")
    + '</triangles>' + inMesh + '</mesh></object></resources><build><item objectid="1"/></build></model>'),
}));
const gltf = ({ vertices, triangles }, binary = false, shift = 0, edit = () => {}) => {
  // glTF positions use meters and FLOAT accessors. The node offset is separate JSON data.
  const v = triangles.flatMap((t) => t.map((i) => vertices[i].map((x) => Math.fround(x / 1000))));
  const bin = Buffer.alloc(v.length * 12);
  v.flat().forEach((x, i) => bin.writeFloatLE(x, i * 4));
  const min = [0,1,2].map((axis) => Math.min(...v.map((p) => p[axis])));
  const max = [0,1,2].map((axis) => Math.max(...v.map((p) => p[axis])));
  const doc = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "part", mesh: 0, translation: [shift / 1000, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count: v.length, min, max }],
  };
  edit(doc);
  if (!binary) {
    doc.buffers[0].uri = "data:application/octet-stream;base64," + bin.toString("base64");
    return input("part.gltf", JSON.stringify(doc));
  }
  const raw = JSON.stringify(doc), json = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4));
  const words = (...n) => {
    const b = Buffer.alloc(4 * n.length);
    n.forEach((x, i) => b.writeUInt32LE(x, 4 * i));
    return b;
  };
  return input("part.glb", Buffer.concat([words(0x46546c67, 2, json.length + bin.length + 28, json.length, 0x4e4f534a), json, words(bin.length, 0x004e4942), bin]));
};
// A decimal COLLADA source, with optional shared geometry under two independent
// instances. Unit conversion and triangulation are encoded explicitly.
const dae = ({ vertices, triangles }, { meter = 0.001, parent = 0, child = 0, second = false } = {}) => {
  const scale = 0.001 / meter, coords = vertices.flatMap(p => p.map(x => x * scale));
  const node = (id, x, z = 0) => `<node id="${id}" name="${id}"><translate>${x * scale} 0 ${z * scale}</translate><instance_geometry url="#g"/></node>`;
  return input("part.dae", `<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><unit meter="${meter}"/><up_axis>Y_UP</up_axis></asset>
  <library_geometries><geometry id="g"><mesh>
  <source id="gp"><float_array id="ga" count="${coords.length}">${coords.join(" ")}</float_array>
  <technique_common><accessor source="#ga" count="${vertices.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
  <vertices id="gv"><input semantic="POSITION" source="#gp"/></vertices>
  <triangles count="${triangles.length}"><input semantic="VERTEX" source="#gv" offset="0"/><p>${triangles.flat().join(" ")}</p></triangles></mesh></geometry></library_geometries>
  <library_visual_scenes><visual_scene id="s"><node id="assembly" name="assembly"><translate>${parent * scale} 0 0</translate>${node("target", child)}${second ? node("fixed", 0, 30) : ""}</node></visual_scene></library_visual_scenes>
  <scene><instance_visual_scene url="#s"/></scene></COLLADA>`);
};
const dxf = (radius, x = 3, y = 2) => input("drawing.dxf", [
  0, "SECTION", 2, "ENTITIES", 0, "CIRCLE", 5, "A", 10, x, 20, y, 40, radius, 0, "ENDSEC", 0, "EOF",
].join("\n"));
const urdf = (mass, limit = "1", name = "robot.urdf") => input(name, '<robot name="r"><link name="base"><inertial><mass value="' + mass + '"/></inertial></link><link name="tip"/><joint name="joint" type="revolute"><parent link="base"/><child link="tip"/><limit lower="0" upper="' + limit + '" effort="1" velocity="1"/></joint></robot>');
const step = (profile) => input("part.step", turnedStepPart(profile));
const cylinderStep = (radius, rounding) => step([[0, 0], [radius, 0],
  ...(rounding ? [[radius, 10 - rounding], [radius - rounding, 10, rounding]] : [[radius, 10]]), [0, 10]]);
const arc = (radius, end) => input("drawing.dxf", [
  0, "SECTION", 2, "ENTITIES", 0, "ARC", 5, "B", 10, 0, 20, 0, 40, radius, 50, 0, 51, end, 0, "ENDSEC", 0, "EOF",
].join("\n"));
const cad = (ext, name) => input("part." + ext, readFileSync(new URL("../../../fixtures/accuracy/" + name + "." + ext, import.meta.url)));

const surface = (value) => ({ kind: "surface", unit: "mm", value, errorLimit: 0.001 });
const moved = (value) => ({ kind: "movement", unit: "mm", value, errorLimit: 0.001 });
const property = (field, value, unit, errorLimit = 1e-9) => ({ kind: "property", unit, field, value, errorLimit });

// One known change per pair (or none). Numeric expectations describe input geometry rather than
// guessed exporter intent. For binary meshes, use the values actually representable in the source.
export function cases() {
  const all = [];
  const add = (format, name, base, head, category = null, measurement = null, settings = {}, detail) =>
    all.push({ id: format + "/" + name, format, base, head, settings: { base: "mm", head: "mm", tolerance: 0.001, ...settings },
      expected: { category, measurement, coverageMethod: format === "DXF" ? "drawing" :
        format === "URDF" || format === "URDF/Xacro" ? "robot" : "mesh" }, detail });
  const resize = (format, id, codec, delta, origin = 0, encodedDelta = delta) =>
    add(format, id, codec(box(10, origin)), codec(box(10 + delta, origin)), encodedDelta === 0 ? null : "geometry_modified",
      encodedDelta === 0 ? null : surface(encodedDelta), {}, encodedDelta === 0 ? "Source coordinates round to the same binary values." : undefined);
  // Repeat the reported OBJ precision failures at several distances from the origin.
  for (const x of [0, 1000, 100000, 1000000]) resize("OBJ", "grow-0.02-at-" + x, obj, 0.02, x);
  for (const delta of [0.005, 0.05]) resize("OBJ", "grow-" + delta, obj, delta);
  for (const width of [0.02, 0.1, 0.5, 2]) add("OBJ", "opening-" + width, obj(plate()), obj(plate(width)), "geometry_modified", surface(width / 2));
  add("OBJ", "move-0.5", obj(box()), obj(box(10, 0.5)), "position_modified", moved(0.5));
  add("OBJ", "retriangulated", obj(box()), obj(box(10, 0, true)));
  add("OBJ", "same-at-1000000", obj(box(10, 1000000)), obj(box(10, 1000000)));
  add("OBJ", "unit-reexport", obj(box()), obj(box(), 1/25.4), null, null, { head: "in" });
  for (const x of [0, 1000000]) resize("STL-ASCII", "grow-0.02-at-" + x, stl, 0.02, x);
  add("STL-ASCII", "retriangulated", stl(box()), stl(box(10, 0, true)));
  resize("STL-binary", "grow-0.02", binaryStl, 0.02, 0, Math.fround(10.02) - Math.fround(10));
  // At a large x, 0.02 mm is not present in the actual binary STL input. Do not score this as a missed edit.
  resize("STL-binary", "source-quantization-control", binaryStl, 0.02, 1000000, Math.fround(1000010.02) - Math.fround(1000010));
  resize("3MF", "grow-0.02", threeMF, 0.02);
  resize("3MF", "grow-0.02-at-1000000", threeMF, 0.02, 1000000);
  add("3MF", "unit-reexport", threeMF(box()), threeMF(box(), "inch", 1/25.4));
  const deltaFloatMeters = (Math.fround(10.02 / 1000) - Math.fround(10 / 1000)) * 1000;
  resize("glTF", "grow-0.02", gltf, 0.02, 0, deltaFloatMeters);
  add("glTF", "grow-0.02-at-node-offset", gltf(box(), false, 1000000), gltf(box(10.02), false, 1000000), "geometry_modified", surface(deltaFloatMeters));
  add("glTF", "node-move-0.5", gltf(box()), gltf(box(), false, 0.5), "position_modified", moved(0.5));
  add("GLB", "grow-0.02", gltf(box(), true), gltf(box(10.02), true), "geometry_modified", surface(deltaFloatMeters));
  add("glTF/GLB", "encoding-reexport", gltf(box()), gltf(box(), true));
  add("OBJ/STL", "encoding-reexport", obj(box()), stl(box()));
  add("DAE", "grow-0.02-at-1000000", dae(box(10, 1000000)), dae(box(10.02, 1000000)), "geometry_modified", surface(0.02));
  add("DAE", "unit-and-triangulation-reexport", dae(box(10, 1000000)), dae(box(10, 1000000, true), { meter: 0.0254 }));
  add("DAE", "nested-shared-instance-move-0.5", dae(box(), { parent: 30, second: true }),
    dae(box(), { parent: 30, child: 0.5, second: true }), "position_modified", moved(0.5));
  for (const ext of ["step", "iges", "brep"]) {
    const format = ext.toUpperCase();
    add(format, "grow-0.02", cad(ext, "box"), cad(ext, "box-grown"), "geometry_modified", surface(0.02));
    add(format, "move-0.5", cad(ext, "box"), cad(ext, "box-moved"), "position_modified", moved(0.5));
    add(format, "same", cad(ext, "box"), cad(ext, "box"));
  }
  add("DXF", "radius-0.02", dxf(5), dxf(5.02), "property_changed", property("radius (mm)", 0.02, "mm"));
  add("DXF", "radius-0.02-at-1000000", dxf(5, 1000000), dxf(5.02, 1000000), "property_changed", property("radius (mm)", 0.02, "mm"));
  add("DXF", "unit-reexport", dxf(5, 0, 0), dxf(5/25.4, 0, 0), null, null, { head: "in" });
  add("URDF", "mass-0.00001", urdf("1"), urdf("1.00001"), "property_changed", property("mass (kg)", 0.00001, "kg"));
  add("URDF", "limit-0.001", urdf("1"), urdf("1", "1.001"), "property_changed", property("limit upper (rad)", 0.001, "rad"));
  add("URDF", "numeric-spelling", urdf("1"), urdf("1.0000", "1.0000"));
  add("URDF/Xacro", "expanded-limit-0.001", urdf("1"), urdf("1", "1.001", "robot.xacro"),
    "property_changed", property("limit upper (rad)", 0.001, "rad"));
  add("URDF/Xacro", "expanded-numeric-spelling", urdf("1"), urdf("1.0000", "1.0000", "robot.xacro"));
  // Curved surfaces.
  add("OBJ", "cylinder-radius-0.02", obj(cylinder(10)), obj(cylinder(10.02)), "geometry_modified", surface(0.02));
  add("OBJ", "cylinder-caps-retriangulated", obj(cylinder(10)), obj(cylinder(10, 48, 7)));
  add("OBJ", "cylinder-turned-one-side", obj(cylinder(10)), obj(cylinder(10, 48, 0, 1)));
  add("STL-ASCII", "sphere-radius-0.05", stl(sphere(10)), stl(sphere(10.05)), "geometry_modified", surface(0.05));
  add("STEP", "cylinder-radius-0.02", cylinderStep(10), cylinderStep(10.02), "geometry_modified", surface(0.02));
  add("STEP", "cylinder-same", cylinderStep(10), cylinderStep(10));
  add("DXF", "arc-radius-0.02", arc(5, 90), arc(5.02, 90), "property_changed", property("radius (mm)", 0.02, "mm"));

  // Changed topology. The truth is the farthest point of either surface from the other one.
  add("OBJ", "through-hole-2", obj(box()), obj(frame(2)), "geometry_modified", surface(4));
  add("OBJ", "cavity-2", obj(box()), obj(joined(box(), cuboid([4, 4, 4], [6, 6, 6], true))), "geometry_modified", surface(4));

  // Assemblies of named parts. A bracket and pins of one size, which only their places tell apart.
  const bracket = ["bracket", cuboid([0, 0, 0], [40, 20, 4])], pin = (x, height = 10) => ["pin", cuboid([x, 0, 4], [x + 3, 3, 4 + height])];
  const pins = [bracket, pin(2), pin(12), pin(22)];
  add("OBJ", "assembly-part-added", objects(pins), objects([...pins, ["stop", cuboid([32, 10, 4], [38, 16, 8])]]), "added");
  add("OBJ", "assembly-part-removed", objects([...pins, ["stop", cuboid([32, 10, 4], [38, 16, 8])]]), objects(pins), "removed");
  add("OBJ", "assembly-one-of-three-moved-0.5", objects(pins), objects([bracket, pin(2), pin(12.5), pin(22)]),
    "position_modified", moved(0.5));
  add("OBJ", "assembly-reordered", objects(pins), objects([pin(22), bracket, pin(2), pin(12)]));
  add("OBJ", "assembly-one-part-longer", objects([bracket, pin(2)]), objects([bracket, pin(2, 10.02)]),
    "geometry_modified", surface(0.02));

  // Another format for the same model, and an edit that comes with the change of format.
  add("OBJ/3MF", "conversion", obj(box()), threeMF(box()));
  add("STL-binary/GLB", "conversion", binaryStl(box()), gltf(box(), true));
  add("DAE/OBJ", "conversion", dae(box()), obj(box()));
  add("STEP/STL", "conversion", cad("step", "box"), stl(box()));
  add("3MF/OBJ", "inch-conversion", threeMF(box(), "inch", 1/25.4), obj(box()));
  add("OBJ/STL", "conversion-grow-0.02", obj(box()), stl(box(10.02)), "geometry_modified", surface(0.02));
  // Named source entities and before/after values below are prescribed by
  // the constructors, not derived from any comparator output.
  const expectedDetails = {
    // The part and its count are the same fact.
    "OBJ/assembly-part-added": { identity: "stop", also: "quantity_changed" },
    "OBJ/assembly-part-removed": { identity: "stop", also: "quantity_changed" },
    // A plain 3MF beside another format still says that its colors and settings were not compared.
    "OBJ/3MF/conversion": { coverageState: "partial" },
    "3MF/OBJ/inch-conversion": { coverageState: "partial" },
    "OBJ/assembly-one-of-three-moved-0.5": { identity: "pin", direction: { before: [13.5, 1.5, 9], after: [14, 1.5, 9] } },
    "OBJ/assembly-one-part-longer": { identity: "pin" },
    "DXF/arc-radius-0.02": { identity: "ARC B", direction: { before: 5, after: 5.02 } },
    "DAE/grow-0.02-at-1000000": { identity: "target" },
    "DAE/nested-shared-instance-move-0.5": { identity: "target", direction: { before: [35, 5, 5], after: [35.5, 5, 5] } },
    "URDF/Xacro/expanded-limit-0.001": { identity: "joint", direction: { before: 1, after: 1.001 } },
    "OBJ/move-0.5": { identity: "part", direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "glTF/node-move-0.5": { identity: "part", direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "STEP/move-0.5": { direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "IGES/move-0.5": { direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "BREP/move-0.5": { direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "DXF/radius-0.02": { identity: "CIRCLE A", direction: { before: 5, after: 5.02 } },
    "DXF/radius-0.02-at-1000000": { identity: "CIRCLE A", direction: { before: 5, after: 5.02 } },
    "URDF/mass-0.00001": { identity: "base", direction: { before: 1, after: 1.00001 } },
    "URDF/limit-0.001": { identity: "joint", direction: { before: 1, after: 1.001 } },
  };
  for (const test of all) Object.assign(test.expected, expectedDetails[test.id] ?? {});
  return all;
}

// Pairs that cannot be answered in full. The right answer to each is a refusal, a limit that is said, or a change
// with a number that is not certified. None of them may read as unchanged.
export function limits() {
  const all = [];
  const add = (id, base, head, expected) => all.push({ id, format: id.split("/")[0], base, head,
    settings: { base: "mm", head: "mm", tolerance: 0.001 }, expected });
  // A damaged file beside itself has equal bytes, and still must not pass as unchanged.
  const refused = (id, file, message) => add(id, file, file, { result: "refused", message });
  const cut = ({ name, bytes }, share = 0.5) => input(name, bytes.slice(0, Math.floor(bytes.length * share)));
  const edited = ({ name, bytes }, from, to) => input(name, new TextDecoder().decode(bytes).replace(from, to));
  const cube = box();
  refused("OBJ/cut-off", edited(obj(cube), / \d+\n$/, " "), /cut off/);
  refused("OBJ/not-a-number", edited(obj(cube), "v 0 0 0", "v nan 0 0"), /Invalid vertices/);
  refused("OBJ/git-lfs-pointer", input("part.obj", "version https://git-lfs.github.com/spec/v1\n"), /Git LFS/);
  refused("STL-binary/cut-off", cut(binaryStl(cube)), /triangle count/);
  refused("STL-ASCII/cut-off", cut(stl(cube)), /cut off/);
  refused("3MF/cut-off", cut(threeMF(cube)), /damaged/);
  refused("3MF/required-extension", threeMF(cube, "millimeter", 1, { model: ' xmlns:x="urn:x" requiredextensions="x"' }), /extension/);
  refused("GLB/cut-off", cut(gltf(cube, true), 0.9), /Incomplete/);
  refused("glTF/external-buffer", edited(gltf(cube), /data:[^"]+/, "part.bin"), /External assets/);
  refused("DAE/cut-off", cut(dae(cube), 0.6), /cannot be read/);
  for (const ext of ["step", "iges", "brep"]) refused(ext.toUpperCase() + "/cut-off", cut(cad(ext, "box")), /cut off/);
  refused("DXF/cut-off", cut(dxf(5), 0.7), /Incomplete/);
  refused("URDF/cut-off", cut(urdf("1")), /cannot be read/);
  refused("URDF/Xacro/unexpanded-macro", urdf("${mass}", "1", "robot.xacro"), /Expand Xacro/);

  // Geometry and data that are not measured. A difference in them has to be said.
  const disclosed = (id, base, head, expected) => add(id, base, head, { result: "disclosed", changes: [], ...expected });
  const wired = (records) => input("part.obj", new TextDecoder().decode(obj(cube).bytes) + records);
  disclosed("OBJ/line-moved", wired("v 0 0 20\nv 10 0 20\nl 9 10\n"), wired("v 0 0 20\nv 50 0 20\nl 9 10\n"));
  disclosed("OBJ/line-removed", wired("v 0 0 20\nv 10 0 20\nl 9 10\n"), obj(cube));
  disclosed("OBJ/point-moved", wired("v 0 0 20\np 9\n"), wired("v 0 0 30\np 9\n"));
  disclosed("OBJ/curve-moved", wired("v 0 0 20\nv 10 0 20\ncurv 0 1 9 10\n"), wired("v 0 0 20\nv 50 0 20\ncurv 0 1 9 10\n"));
  const line = (z) => gltf(cube, false, 0, (doc) => {
    const data = Buffer.from(new Float32Array([0, 0, z, 0.01, 0, z]).buffer);
    doc.buffers.push({ byteLength: 24, uri: "data:application/octet-stream;base64," + data.toString("base64") });
    doc.bufferViews.push({ buffer: 1, byteLength: 24 });
    doc.accessors.push({ bufferView: 1, type: "VEC3", componentType: 5126, count: 2, min: [0, 0, z], max: [0.01, 0, z] });
    doc.meshes[0].primitives.push({ attributes: { POSITION: 1 }, mode: 1 });
  });
  disclosed("glTF/line-moved", line(0.02), line(0.05));
  const edges = (z) => edited(dae(cube), "</mesh></geometry></library_geometries>", '</mesh></geometry><geometry id="w"><mesh>'
    + '<source id="wp"><float_array id="wa" count="6">0 0 ' + z + " 10 0 " + z + '</float_array><technique_common><accessor source="#wa" count="2" stride="3">'
    + '<param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>'
    + '<vertices id="wv"><input semantic="POSITION" source="#wp"/></vertices><lines count="1"><input semantic="VERTEX" source="#wv" offset="0"/><p>0 1</p></lines>'
    + "</mesh></geometry></library_geometries>");
  const wireNode = (file) => edited(file, "</visual_scene>", '<node id="w-node"><instance_geometry url="#w"/></node></visual_scene>');
  disclosed("DAE/line-moved", wireNode(edges(20)), wireNode(edges(50)));
  const lattice = (radius) => threeMF(cube, "millimeter", 1, { model: ' xmlns:b="http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02"',
    inMesh: '<b:beamlattice radius="' + radius + '" minlength="0.1"><b:beams><b:beam v1="0" v2="6"/></b:beams></b:beamlattice>' });
  disclosed("3MF/beam-lattice-radius", lattice(1), lattice(3));
  const gear = (ratio) => edited(urdf("1"), "</robot>", '<transmission name="t"><mechanicalReduction>' + ratio + "</mechanicalReduction></transmission></robot>");
  disclosed("URDF/transmission-ratio", gear(1), gear(50));
  const scenes = (x) => gltf(cube, false, 0, (doc) => {
    doc.nodes.push({ mesh: 0, translation: [x, 0, 0] });
    doc.scenes.push({ nodes: [1] });
  });
  disclosed("glTF/unselected-scene-moved", scenes(0), scenes(1));
  // Without its top the mesh is open. The center of the missing face is 5 mm from what is left.
  disclosed("OBJ/face-removed", obj(cube), obj(mesh(cube.vertices, cube.triangles.filter((t) => !t.every((i) => i > 3)))),
    { changes: ["geometry_modified"], truth: 5, within: 0.001 });

  // Found and measured, but without bounds that certify the number.
  const uncertified = (id, base, head, truth, within) =>
    add(id, base, head, { result: "uncertified", changes: ["geometry_modified"], truth, within });
  uncertified("OBJ/split-in-two", obj(cube), obj(joined(cuboid([0, 0, 0], [4.5, 10, 10]), cuboid([5.5, 0, 0], [10, 10, 10]))), 4.5, 0.001);
  uncertified("STEP/STL/conversion-grow-0.02", cad("step", "box"), stl(box(10.02)), 0.02, 0.001);
  // A quarter circle of radius r stays r (sqrt 2 - 1) from the sharp corner that it replaces. The browser measures
  // the triangles of the two faces, which may be off by the deflection that the report states.
  uncertified("STEP/rounding-2-to-3", cylinderStep(10, 2), cylinderStep(10, 3), Math.SQRT2 - 1);
  return all;
}
