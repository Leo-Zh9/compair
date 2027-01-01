// Every file type in the registry passes the same short list of cases. A type without an entry here fails by its name.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import occt from "occt-import-js";
import rhino3dm from "rhino3dm";
import { IfcAPI } from "web-ifc";
import { compare } from "../src/formats/compare.ts";
import { extensions, formatForExtension } from "../src/formats/registry.ts";
import { Damaged, Unsupported } from "../src/formats/unsupported.ts";
import { turnedStepPart } from "./accuracy/turned.mjs";
import { dwgReader } from "./dwg-reader.mjs";
import { file as freecad, shape } from "./freecad-file.mjs";

// The design: a plate with a pin and a stop on it, in millimetres. A writer gets its parts in the order of the file.
const plate = { name: "plate", at: [0, 0, 0], size: [40, 20, 4] };
const pin = { name: "pin", at: [5, 5, 4], size: [3, 3, 10] };
const stop = { name: "stop", at: [30, 10, 4], size: [6, 6, 6] };

// A part as a box. `again` lists its corners and faces from the last to the first.
const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
const corners = ({ at: [x, y, z], size: [w, d, h] }) => [0, h].flatMap((up) => [[x, y, z + up], [x + w, y, z + up], [x + w, y + d, z + up], [x, y + d, z + up]]);
function box(part, again) {
  const points = corners(part), triangles = quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
  return again ? { points: points.reverse(), triangles: triangles.reverse().map(([a, b, c]) => [7 - b, 7 - c, 7 - a]) } : { points, triangles };
}
// The same box as faces that share their edges, for the CAD formats
const edges = quads.flatMap((q) => q.map((a, i) => [a, q[(i + 1) % 4]])).filter(([a, b]) => a < b);
const direction = (from, to) => to.map((x, i) => Math.sign(x - from[i]));
const faces = (points) => quads.map((q) => ({
  at: points[q[0]], along: direction(points[q[0]], points[q[1]]), up: direction(points[q[0]], points[q[3]]),
  ring: q.map((a, i) => [a, q[(i + 1) % 4]]).map(([a, b]) => ({ edge: edges.findIndex(([c, d]) => (c === a && d === b) || (c === b && d === a)), same: a < b })),
})).map((face) => ({ ...face, normal: [0, 1, 2].map((i) => face.along[(i + 1) % 3] * face.up[(i + 2) % 3] - face.along[(i + 2) % 3] * face.up[(i + 1) % 3]) }));

// Each record of a turned part gets numbers of its own, and its points move to the place of the part.
const step = (parts) => parts.map(({ name, at, size: [width, , height] }, i) =>
  turnedStepPart([[0, 0], [width / 2, 0], [width / 2, height], [0, height]])
    .replace(/#(\d+)/g, (_, n) => "#" + (+n + i * 1_000_000)).replace("PRODUCT('part','part'", `PRODUCT('${name}','${name}'`)
    .replace(/(CARTESIAN_POINT\('',\()([^)]+)/g, (_, start, p) => start + p.split(",").map((x, k) => (+x + at[k]).toFixed(6))))
  .reduce((all, one) => all.replace("ENDSEC;\nEND-ISO", () => one.split("DATA;\n")[1].trim()));

function iges(parts) {
  const entities = [], add = (type, values, form = 1, status = "00010000") => 2 * entities.push({ type, text: [type, ...values].join() + ";", form, status }) - 1;
  for (const part of parts) {
    const points = corners(part);
    const corner = add(502, [8, ...points.flat()]);
    const edge = add(504, [12, ...edges.flatMap(([a, b]) => [add(110, [...points[a], ...points[b]], 0), corner, a + 1, corner, b + 1])], 1, "00010001");
    const shell = faces(points).flatMap(({ at, normal, along, ring }) => {
      const surface = add(190, [add(116, [...at, 0], 0, "00010400"), add(123, normal, 0, "00010200"), add(123, along, 0, "00010200")]);
      return [add(510, [surface, 1, 1, add(508, [4, ...ring.flatMap(({ edge: n, same }) => [0, edge, n + 1, +same, 0])])]), 1];
    });
    add(186, [add(514, [6, ...shell]), 1, 0], 0, "00000000");
  }
  const line = (data, section, n) => data.padEnd(72) + section + String(n).padStart(7) + "\n", cell = (...list) => list.map((x) => String(x).padStart(8)).join("");
  let p = 0, D = "", P = "";
  entities.forEach(({ type, text, form, status }, i) => {
    const rows = text.match(/.{1,63}(?:,|;)/g);
    D += line(cell(type, p + 1, 0, 0, 0, 0, 0, 0) + status, "D", 2 * i + 1) + line(cell(type, 0, 0, rows.length, form), "D", 2 * i + 2);
    for (const row of rows) P += line(row.padEnd(64) + cell(2 * i + 1), "P", ++p);
  });
  return line("Compair", "S", 1) + line("1H,,1H;,5Hplate,9Hplate.igs,2HOC,1H8,32,38,6,308,15,,1.,2,2HMM,1;", "G", 1) + D + P
    + line(`S      1G      1D${String(2 * entities.length).padStart(7)}P${String(p).padStart(7)}`, "T", 1);
}

function brep(parts) {
  const curves = [], surfaces = [], shapes = [], bodies = [];
  const add = (type, flags, data, uses) => shapes.push({ type, flags, data, uses }) - 1;
  for (const part of parts) {
    const points = corners(part), vertices = points.map((p) => add("Ve", "0101101", `1e-07\n${p.join(" ")}\n0 0\n`, []));
    const lines = edges.map(([a, b]) => {
      const curve = curves.push([1, ...points[a], ...direction(points[a], points[b])].join(" ")), long = Math.hypot(...points[b].map((x, i) => x - points[a][i]));
      return add("Ed", "0101000", ` 1e-07 1 1 0\n1  ${curve} 0 0 ${long}\n0\n`, [["+", vertices[a]], ["-", vertices[b]]]);
    });
    const shell = faces(points).map(({ at, normal, along, up, ring }) => {
      const wire = add("Wi", "0101100", "", ring.map(({ edge, same }) => [same ? "+" : "-", lines[edge]]));
      return ["+", add("Fa", "0101000", `0  1e-07 ${surfaces.push([1, ...at, ...normal, ...along, ...up].join(" "))} 0\n`, [["+", wire]])];
    });
    bodies.push(["+", add("So", "1100000", "", [["+", add("Sh", "0101100", "", shell)]])]);
  }
  add("Co", "1100000", "", bodies);
  const use = ([sign, n]) => `${sign}${shapes.length - n} 0 `;
  return `DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nCurve2ds 0\nCurves ${curves.length}\n${curves.join("\n")}\nPolygon3D 0\nPolygonOnTriangulations 0\n`
    + `Surfaces ${surfaces.length}\n${surfaces.join("\n")}\nTriangulations 0\n\nTShapes ${shapes.length}\n`
    + shapes.map(({ type, flags, data, uses }) => `${type}\n${data}\n${flags}\n${uses.map(use).join("")}*\n`).join("") + "\n+1 0 \n";
}

const stl = (parts, again) => parts.map((part) => {
  const { points, triangles } = box(part, again);
  return `solid ${part.name}\n${triangles.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${points[i].join(" ")}\n`).join("")}endloop\nendfacet\n`).join("")}endsolid ${part.name}\n`;
}).join("");

const obj = (parts, again) => parts.map((part, n) => {
  const { points, triangles } = box(part, again);
  return `o ${part.name}\n${points.map((p) => `v ${p.join(" ")}\n`).join("")}${triangles.map((t) => `f ${t.map((i) => i + 1 + 8 * n).join(" ")}\n`).join("")}`;
}).join("");

const threeMF = (parts, again) => {
  const objects = parts.map((part, n) => {
    const { points, triangles } = box(part, again);
    return `<object id="${n + 1}" name="${part.name}"><mesh><vertices>${points.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices>`
      + `<triangles>${triangles.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh></object>`;
  });
  return zipSync({ "3D/3dmodel.model": strToU8(`<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects.join("")}</resources>`
    + `<build>${parts.map((_, n) => `<item objectid="${n + 1}"/>`).join("")}</build></model>`) });
};

// One mesh and one node for each part, in metres
function gltfParts(parts, again) {
  const all = parts.map((part) => box(part, again)), corner = (p) => p.map((x) => Math.fround(x / 1000));
  const data = Buffer.concat(all.flatMap(({ points, triangles }) => [Buffer.from(new Float32Array(points.flatMap(corner)).buffer), Buffer.from(new Uint32Array(triangles.flat()).buffer)]));
  const limit = (points, pick) => [0, 1, 2].map((i) => pick(...points.map((p) => corner(p)[i]))), size = 96 + 144;
  return { data, doc: {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: parts.map((_, n) => n) }], nodes: parts.map(({ name }, n) => ({ name, mesh: n })),
    meshes: parts.map((_, n) => ({ primitives: [{ attributes: { POSITION: 2 * n }, indices: 2 * n + 1 }] })), buffers: [{ byteLength: data.length }],
    bufferViews: parts.flatMap((_, n) => [{ buffer: 0, byteOffset: n * size, byteLength: 96 }, { buffer: 0, byteOffset: n * size + 96, byteLength: 144 }]),
    accessors: all.flatMap(({ points }, n) => [{ bufferView: 2 * n, componentType: 5126, count: 8, type: "VEC3", min: limit(points, Math.min), max: limit(points, Math.max) },
      { bufferView: 2 * n + 1, componentType: 5125, count: 36, type: "SCALAR" }]),
  } };
}
const gltf = (...design) => {
  const { data, doc } = gltfParts(...design);
  doc.buffers[0].uri = "data:application/octet-stream;base64," + data.toString("base64");
  return JSON.stringify(doc);
};
const glb = (...design) => {
  const { data, doc } = gltfParts(...design), raw = JSON.stringify(doc), json = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4));
  const words = (...list) => Buffer.from(new Uint32Array(list).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + json.length + data.length, json.length, 0x4e4f534a), json, words(data.length, 0x004e4942), data]);
};

const dae = (parts, again) => `<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset><library_geometries>${parts.map((part) => {
  const { points, triangles } = box(part, again), id = part.name;
  return `<geometry id="${id}"><mesh><source id="${id}-p"><float_array id="${id}-a" count="24">${points.flat().join(" ")}</float_array><technique_common><accessor source="#${id}-a" count="8" stride="3">`
    + `<param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="${id}-v"><input semantic="POSITION" source="#${id}-p"/></vertices>`
    + `<triangles count="12"><input semantic="VERTEX" source="#${id}-v" offset="0"/><p>${triangles.flat().join(" ")}</p></triangles></mesh></geometry>`;
}).join("")}</library_geometries><library_visual_scenes><visual_scene id="s">${parts.map(({ name }) => `<node id="${name}-n" name="${name}"><instance_geometry url="#${name}"/></node>`).join("")}</visual_scene></library_visual_scenes>`
  + `<scene><instance_visual_scene url="#s"/></scene></COLLADA>`;

// A link for each part, and a joint that puts it on the plate
const robot = (parts) => `<robot name="r">${parts.map(({ name, at, size }) =>
  `<link name="${name}"><visual><geometry><box size="${size.map((x) => x / 1000).join(" ")}"/></geometry></visual></link>`
  + (name === "plate" ? "" : `<joint name="${name}-joint" type="fixed"><parent link="plate"/><child link="${name}"/><origin xyz="${at.map((x) => x / 1000).join(" ")}"/></joint>`)).join("")}</robot>`;

const sdf = (parts) => `<sdf version="1.9"><model name="m">${parts.map(({ name, at, size }) => `<link name="${name}"><pose>${at.map((x) => x / 1000).join(" ")} 0 0 0</pose>`
  + `<visual name="look"><geometry><box><size>${size.map((x) => x / 1000).join(" ")}</size></box></geometry></visual></link>`).join("")}</model></sdf>`;

const mjcf = (parts) => `<mujoco model="m"><worldbody>${parts.map(({ name, at, size }) =>
  `<body name="${name}" pos="${at.map((x) => x / 1000).join(" ")}"><geom type="box" size="${size.map((x) => x / 2000).join(" ")}"/></body>`).join("")}</worldbody></mujoco>`;

// The plate from above, with a circle for each part on it
const dxf = (parts) => [0, "SECTION", 2, "ENTITIES", ...parts.flatMap(({ name, at: [x, y], size: [w, d] }) => name === "plate"
  ? [0, "LWPOLYLINE", 8, name, 90, 4, 70, 1, 10, x, 20, y, 10, x + w, 20, y, 10, x + w, 20, y + d, 10, x, 20, y + d]
  : [0, "CIRCLE", 8, name, 10, x, 20, y, 40, w / 2]), 0, "ENDSEC", 0, "EOF"].join("\n") + "\n";

const svg = (parts) => `<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="30mm" viewBox="0 0 50 30"><g fill="none" stroke="red">${parts.map(({ name, at: [x, y], size: [w, d] }) =>
  name === "plate" ? `<rect id="${name}" x="${x}" y="${y}" width="${w}" height="${d}"/>` : `<circle id="${name}" cx="${x}" cy="${y}" r="${w / 2}"/>`).join("")}</g></svg>`;

const lightburn = (parts) => `<LightBurnProject AppVersion="1.7.08" FormatVersion="1">${parts.map(({ name, at: [x, y], size: [w, d] }) => name === "plate"
  ? `<Shape Type="Rect" CutIndex="0" W="${w}" H="${d}" Cr="0"><XForm>1 0 0 1 ${x + w / 2} ${y + d / 2}</XForm></Shape>`
  : `<Shape Type="Ellipse" CutIndex="0" Rx="${w / 2}" Ry="${w / 2}"><XForm>1 0 0 1 ${x} ${y}</XForm></Shape>`).join("")}</LightBurnProject>`;

// The plate is the outline of the board. Each part on it is a footprint with one pad.
const board = (parts) => `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user)) (net 0 "")
  ${parts.map(({ name, at: [x, y], size: [w, d] }) => name === "plate" ? `(gr_rect (start ${x} ${y}) (end ${x + w} ${y + d}) (stroke (width 0.05) (type solid)) (layer "Edge.Cuts"))`
    : `(footprint "lib:${name}" (layer "F.Cu") (at ${x} ${y}) (property "Reference" "${name}" (at 0 0) (layer "F.SilkS")) (pad "1" smd rect (at 0 0) (size ${w} ${d}) (layers "F.Cu")))`).join("\n")})`;

// A resistor for each part, with its two pins
const sheet = (parts) => `(kicad_sch (version 20230121) (generator eeschema) (uuid 0) (paper "A4") (lib_symbols (symbol "lib:R" (property "Reference" "R" (at 0 0 0)) (property "Value" "R" (at 0 0 0))
  (symbol "R_1_1" ${[1, 2].map((n) => `(pin passive line (at 0 ${n === 1 ? 5 : -5} 0) (length 1) (name "~") (number "${n}"))`).join(" ")}))) ${parts.map(({ name, at: [x, y], size: [w] }) =>
  `(symbol (lib_id "lib:R") (at ${x} ${y} 0) (unit 1) (uuid ${name}) (property "Reference" "${name}" (at ${x} ${y} 0)) (property "Value" "${w}k" (at ${x} ${y} 0)))`).join("\n")})`;

// The same for Eagle, where the values and packages are in a library
const eagle = (inner) => `<?xml version="1.0" encoding="utf-8"?><eagle version="9.6.2"><drawing><layers><layer number="1" name="Top"/><layer number="20" name="Dimension"/><layer number="91" name="Nets"/><layer number="94" name="Symbols"/></layers>${inner}</drawing></eagle>`;
const brd = (parts) => eagle(`<board><plain>${parts.filter((part) => part.name === "plate").map(({ at: [x, y], size: [w, d] }) => `<rectangle x1="${x}" y1="${y}" x2="${x + w}" y2="${y + d}" layer="20"/>`).join("")}</plain>
  <libraries><library name="lib"><packages>${parts.map(({ name, size: [w, d] }) => `<package name="${name}"><smd name="1" x="0" y="0" dx="${w}" dy="${d}" layer="1"/></package>`).join("")}</packages></library></libraries>
  <elements>${parts.filter((part) => part.name !== "plate").map(({ name, at: [x, y] }) => `<element name="${name}" library="lib" package="${name}" value="" x="${x}" y="${y}"/>`).join("")}</elements><signals/></board>`);
const sch = (parts) => eagle(`<schematic><libraries><library name="lib"><packages/><symbols><symbol name="R"><pin name="1" x="0" y="5"/><pin name="2" x="0" y="-5"/></symbol></symbols>
  <devicesets><deviceset name="R" uservalue="yes"><gates><gate name="G" symbol="R" x="0" y="0"/></gates><devices><device name=""/></devices></deviceset></devicesets></library></libraries>
  <parts>${parts.map(({ name, size: [w] }) => `<part name="${name}" library="lib" deviceset="R" device="" value="${w}k"/>`).join("")}</parts>
  <sheets><sheet><instances>${parts.map(({ name, at: [x, y] }) => `<instance part="${name}" gate="G" x="${x}" y="${y}"/>`).join("")}</instances><nets/></sheet></sheets></schematic>`);

// Each part is a pad or a hole, and the order of the parts numbers them.
const gerber = (parts) => `%FSLAX46Y46*%\n%MOMM*%\n${parts.map(({ size: [w] }, i) => `%ADD${i + 10}C,${w}*%\n`).join("")}${parts.map(({ at: [x, y] }, i) => `D${i + 10}*\nX${x * 1e6}Y${y * 1e6}D03*\n`).join("")}M02*\n`;
const drill = (parts) => `M48\nMETRIC\n${parts.map(({ size: [w] }, i) => `T${i + 1}C${w}.0\n`).join("")}%\n${parts.map(({ at: [x, y] }, i) => `T${i + 1}\nX${x}.0Y${y}.0\n`).join("")}M30\n`;

const ply = (parts, again) => {
  const all = parts.map((part) => box(part, again)), points = all.flatMap((one) => one.points), triangles = all.flatMap((one, n) => one.triangles.map((t) => t.map((i) => i + 8 * n)));
  return `ply\nformat ascii 1.0\nelement vertex ${points.length}\nproperty float x\nproperty float y\nproperty float z\nelement face ${triangles.length}\nproperty list uchar int vertex_indices\nend_header\n`
    + [...points, ...triangles.map((t) => [3, ...t])].map((row) => row.join(" ") + "\n").join("");
};

const fcstd = (parts) => freecad(parts.map(({ name }) => [name, "Part::Feature", shape(name + ".brp"), true]), Object.fromEntries(parts.map((part) => [part.name + ".brp", strToU8(brep([part]))])));

// The library only reads DWG files, so these are two versions of one drawing that AutoCAD saved. An edit is read as in a DXF.
const dwg = (_, again) => readFileSync(new URL(`../../fixtures/dwg/attrib-${again ? 2013 : 2018}.dwg`, import.meta.url));

const r = await rhino3dm();
function rhino(parts, again) {
  const file = new r.File3dm();
  file.settings.modelUnitSystem = r.UnitSystem.Millimeters;
  for (const part of parts) {
    const { points, triangles } = box(part, again), mesh = new r.Mesh(), attributes = new r.ObjectAttributes();
    for (const point of points) mesh.vertices.add(...point);
    for (const [a, b, c] of triangles) mesh.faces.addFace(a, b, c, c);
    attributes.name = part.name;
    file.objects.add(mesh, attributes);
  }
  return file.toByteArray(new r.File3dmWriteOptions());
}

// A building with an object for each part. Its id is made from its name.
function ifc(parts) {
  const lines = [], add = (text) => "#" + lines.push(text), point = (...p) => add(`IFCCARTESIANPOINT((${p.map((x) => x.toFixed(3)).join()}))`);
  const axes = (...p) => add(`IFCAXIS2PLACEMENT3D(${point(...p)},$,$)`), place = (on, ...p) => add(`IFCLOCALPLACEMENT(${on},${axes(...p)})`), key = (name) => `'${name.padStart(22, "0")}'`;
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${axes(0, 0, 0)},$)`), up = add("IFCDIRECTION((0.,0.,1.))"), ground = place("$", 0, 0, 0);
  const units = add(`IFCUNITASSIGNMENT((${add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)")},${add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")}))`);
  const project = add(`IFCPROJECT(${key("p")},$,'Project',$,$,$,$,(${context}),${units})`), building = add(`IFCBUILDING(${key("b")},$,'Building',$,$,${ground},$,$,.ELEMENT.,$,$,$)`);
  const objects = parts.map(({ name, at, size: [w, d, h] }) => {
    const profile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${add(`IFCAXIS2PLACEMENT2D(${point(w / 2, d / 2)},$)`)},${w}.,${d}.)`), solid = add(`IFCEXTRUDEDAREASOLID(${profile},${axes(0, 0, 0)},${up},${h}.)`);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${context},'Body','SweptSolid',(${solid}))`)}))`);
    return add(`IFCBUILDINGELEMENTPROXY(${key(name)},$,'${name}',$,$,${place(ground, ...at)},${shape},$,$)`);
  });
  add(`IFCRELAGGREGATES(${key("a")},$,$,$,${project},(${building}))`);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${key("c")},$,$,$,(${objects}),${building})`);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.map((text, i) => `#${i + 1}=${text};\n`).join("")}ENDSEC;\nEND-ISO-10303-21;\n`;
}

// A cell with a rectangle for each part, on a layer of its own, in micrometers
function gds(parts, again) {
  const short = (...all) => all.flatMap((n) => [n >> 8 & 255, n & 255]), long = (...all) => all.flatMap((n) => [n >> 24 & 255, n >> 16 & 255, n >> 8 & 255, n & 255]);
  const record = (type, format, ...data) => [...short(data.length + 4), type, format, ...data], name = (text) => [...strToU8(text)];
  const shapes = parts.flatMap(({ name, at: [x, y], size: [w, d] }) => {
    const corners = [[0, 0], [w, 0], [w, d], [0, d]].map(([dx, dy]) => [1000 * (x + dx), 1000 * (y + dy)]);
    if (again) corners.reverse(); // the other way around
    return [...record(8, 0), ...record(0x0d, 2, ...short([plate.name, pin.name, stop.name].indexOf(name) + 1)), ...record(0x0e, 2, 0, 0), ...record(0x10, 3, ...long(...corners.flat(), ...corners[0])), ...record(0x11, 0)];
  });
  const units = [0x3e, 0x41, 0x89, 0x37, 0x4b, 0xc6, 0xa7, 0xf0, 0x39, 0x44, 0xb8, 0x2f, 0xa0, 0x9b, 0x5a, 0x54]; // a thousandth, and a nanometer
  return Uint8Array.from([...record(0, 2, ...short(600)), ...record(1, 2, ...short(...Array(12).fill(1))), ...record(2, 6, ...name("LIB")), ...record(3, 5, ...units),
    ...record(5, 2, ...short(...Array(12).fill(1))), ...record(6, 6, ...name("chip")), ...shapes, ...record(7, 0), ...record(4, 0)]);
}

// What each type has to list for the edits below. A model gives the distance of a move.
const model = (pinName = "pin", stopName = "stop") => ({
  moved: [["position_modified", pinName, "2, 0, 0"]], reshaped: [["geometry_modified", pinName]],
  removed: [["removed", stopName], ["quantity_changed", stopName]], added: [["added", stopName], ["quantity_changed", stopName]],
});
const oneMesh = Object.fromEntries(["moved", "reshaped", "removed", "added"].map((edit) => [edit, [["geometry_modified", "Mesh"]]])); // an STL or PLY has no parts
const links = {
  moved: [["property_changed", "pin-joint", "origin xyz (m)", "0.005 0.005 0.004", "0.007 0.005 0.004"]],
  reshaped: [["property_changed", "pin", "visual geometry box size (m)", "0.003 0.003 0.01", "0.004 0.003 0.01"]],
  removed: [["removed", "stop"], ["removed", "stop-joint"]], added: [["added", "stop"], ["added", "stop-joint"]],
};
const poses = {
  moved: [["property_changed", "pin", "pose xyz (m)", "0.005 0.005 0.004", "0.007 0.005 0.004"]], reshaped: links.reshaped, removed: [["removed", "stop"]], added: [["added", "stop"]],
};
const footprints = {
  moved: model().moved, reshaped: [["property_changed", "pin pad 1", "size (mm)", "3, 3", "4, 3"]], removed: [["removed", "stop · lib:stop"]], added: [["added", "stop · lib:stop"]],
};
const resistors = {
  moved: model().moved, reshaped: [["property_changed", "pin", "value", "3k", "4k"]], removed: [["removed", "stop · 6k · lib:R"]], added: [["added", "stop · 6k · lib:R"]],
};
const pads = (noun, field, before, after) => ({
  moved: [["property_changed", noun + " 2", "center (mm)", "5, 5", "7, 5"]], reshaped: [["property_changed", noun + " 2", field, before, after]],
  removed: [["removed", noun + " 3"]], added: [["added", noun + " 3"]],
});
const shapes = (pinName, stopName, y = "5") => ({
  moved: [["property_changed", pinName, "center (mm)", "5, " + y, "7, " + y]], reshaped: [["property_changed", pinName, "radius (mm)", "1.5", "2"]],
  removed: [["removed", stopName]], added: [["added", stopName]],
});
const areas = {
  moved: [["position_modified", "1 shape on layer 2/0 in chip", "5, 5", "7, 5"]], reshaped: [["property_changed", "1 shape on layer 2/0 in chip", "outline", "4 corners, 3 × 3 µm", "4 corners, 4 × 3 µm"]],
  removed: [["removed", "1 shape on layer 3/0 in chip"]], added: [["added", "1 shape on layer 3/0 in chip"]],
};
// The writer, the changes that an edit has to list, and how a message calls the type
const types = {
  step: [step, model(), /STEP/], stp: [step, model(), /STEP/], iges: [iges, model("SOLID", "SOLID"), /IGES/], igs: [iges, model("SOLID", "SOLID"), /IGE?S/],
  brep: [brep, model("unnamed", "unnamed"), /BREP/], stl: [stl, oneMesh, /STL/], obj: [obj, model(), /OBJ/], "3mf": [threeMF, model(), /3MF/],
  glb: [glb, model(), /GLB/], gltf: [gltf, model(), /GLTF/], dae: [dae, model(), /DAE/],
  urdf: [robot, links, /URDF|robot description/], xacro: [robot, links, /XACRO|robot description/], dxf: [dxf, shapes("CIRCLE #2", "CIRCLE #3"), /DXF/],
  ply: [ply, oneMesh, /PLY/], fcstd: [fcstd, model(), /FreeCAD/], "3dm": [rhino, model(), /Rhino/], sdf: [sdf, poses, /SDF|robot description/], kicad_pcb: [board, footprints, /KiCad/],
  svg: [svg, shapes("circle pin", "circle stop", "25"), /SVG/], lbrn: [lightburn, shapes("ellipse #2", "ellipse #3"), /LightBurn|LBRN/], lbrn2: [lightburn, shapes("ellipse #2", "ellipse #3"), /LightBurn|LBRN2/],
  dwg: [dwg, {}, /DWG/], brd: [brd, footprints, /Eagle|BRD/], sch: [sch, resistors, /Eagle|SCH/], kicad_sch: [sheet, resistors, /KiCad/], ifc: [ifc, model(), /IFC/],
  xml: [mjcf, { ...poses, reshaped: [["property_changed", "pin", "geom geometry box half-size (m)", "0.0015 0.0015 0.005", "0.002 0.0015 0.005"]] }, /MuJoCo|XML/],
  ...Object.fromEntries(formatForExtension("gds").extensions.map((type) => [type, [gds, areas, /GDSII/]])),
  ...Object.fromEntries(formatForExtension("gbr").extensions.map((type) => [type, [gerber, pads("pad", "shape", "round 3 mm", "round 4 mm"), /Gerber/]])),
  ...Object.fromEntries(formatForExtension("drl").extensions.map((type) => [type, [drill, pads("hole", "diameter (mm)", "3", "4"), /drill/]])),
};

const kernel = await occt(), reader = Object.assign(async () => kernel, { dwg: dwgReader, rhino: async () => r, ifc: async () => ({ api: new IfcAPI() }) });
const page = "<!DOCTYPE html><html><head><title>Page not found</title></head><body>404: Not Found</body></html>";
const listed = ({ category, name, field, before, after }) => category === "position_modified" ? [category, name, ...(Array.isArray(after) ? [after.map((x, i) => +(x - before[i]).toFixed(6)).join(", ")] : [before, after])]
  : category === "property_changed" ? [category, name, field, before, after] : [category, name];

for (const type of extensions) test(`.${type} passes the shared cases`, async () => {
  assert.ok(types[type], `.${type} has no entry in this file. Add a writer and the changes that it has to list.`);
  const [write, changes, called] = types[type];
  const run = (...pair) => compare(...pair.map((data) => ({ name: "part." + type, bytes: typeof data === "string" ? strToU8(data) : new Uint8Array(data) })), reader);
  const lists = async (edit, base, head, expected) => {
    const { report } = await run(base, head);
    assert.deepEqual(report.changes.map(listed), expected, edit);
    assert.ok(!report.remarks?.some((remark) => remark.differs), edit);
  };
  const all = write([plate, pin, stop]), two = write([plate, pin]);
  await lists("the same file twice", all, all, []);
  await lists("saved again in another order", all, write([stop, pin, plate], true), []);
  for (const [edit, base, head] of [
    ["moved", all, write([plate, { ...pin, at: [7, 5, 4] }, stop])], ["reshaped", all, write([plate, { ...pin, size: [4, 3, 10] }, stop])],
    ["removed", all, two], ["added", two, all],
  ]) if (changes[edit]) await lists(edit, base, head, changes[edit]);

  // A refusal is one of our sentences. It names the type and says what to do. The other file is sound.
  const refuses = async (what, data, message) => {
    for (const pair of [[data, all], [all, data]]) {
      const error = await run(...pair).then(() => assert.fail(what + " is compared"), (error) => error);
      assert.ok([Error, Damaged, Unsupported].includes(error.constructor), `${what}: ${error.stack}`);
      for (const part of message) assert.match(error.message, part, what);
    }
  };
  const clear = [called, /(Export|Download|Save|Choose|Only) .+\.$/i];
  await refuses("an empty file", "", [/^Choose non-empty files\.$/]);
  await refuses("a file that is cut off", all.slice(0, 0.6 * all.length), clear);
  // Part of a file can be lost in a download or on a disk, and is then a hole of zero bytes. That is never listed as a change.
  const written = typeof all === "string" ? strToU8(all) : new Uint8Array(all);
  for (const place of [0.3, 0.5, 0.7]) {
    const from = Math.floor(place * written.length), holed = written.slice().fill(0, from, from + Math.min(128, 0.2 * written.length));
    if (!written.includes(0)) await refuses("a file with a hole", holed, clear);
    else assert.deepEqual((await run(all, holed).catch(() => ({ report: { changes: [] } }))).report.changes, [], "a file with a hole at " + place);
  }
  await refuses("a web page", page, clear);
  await refuses("a file of another type", type === "obj" ? step([pin]) : obj([pin]), clear);
});

test("an IGES file in inches has the same size as one in millimeters", async () => {
  const inches = (part) => ({ ...part, at: part.at.map((x) => x / 25.4), size: part.size.map((x) => x / 25.4) });
  const text = iges([plate, pin].map(inches)), changed = text.replace("1.,2,2HMM", "1.,1,2HIN");
  assert.notEqual(changed, text);
  const list = async (...pair) => (await compare(...pair.map((data) => ({ name: "part.iges", bytes: strToU8(data) })), reader)).report.changes.map(listed);
  assert.deepEqual(await list(iges([plate, pin]), changed), []);
  assert.ok((await list(iges([plate, pin]), text)).length, "the unit is read from the file");
});
