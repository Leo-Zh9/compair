// Every file type in the registry passes the same short list of cases. A type without an entry here fails by its name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { extensions } from "../src/formats/registry.ts";
import { Damaged, Unsupported } from "../src/formats/unsupported.ts";
import { turnedStepPart } from "./accuracy/turned.mjs";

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

// The plate from above, with a circle for each part on it
const dxf = (parts) => [0, "SECTION", 2, "ENTITIES", ...parts.flatMap(({ name, at: [x, y], size: [w, d] }) => name === "plate"
  ? [0, "LWPOLYLINE", 8, name, 90, 4, 70, 1, 10, x, 20, y, 10, x + w, 20, y, 10, x + w, 20, y + d, 10, x, 20, y + d]
  : [0, "CIRCLE", 8, name, 10, x, 20, y, 40, w / 2]), 0, "ENDSEC", 0, "EOF"].join("\n") + "\n";

// What each type has to list for the edits below. A model gives the distance of a move.
const model = (pinName = "pin", stopName = "stop") => ({
  moved: [["position_modified", pinName, "2, 0, 0"]], reshaped: [["geometry_modified", pinName]],
  removed: [["removed", stopName], ["quantity_changed", stopName]], added: [["added", stopName], ["quantity_changed", stopName]],
});
const oneMesh = Object.fromEntries(["moved", "reshaped", "removed", "added"].map((edit) => [edit, [["geometry_modified", "Mesh"]]])); // an STL has no parts
const links = {
  moved: [["property_changed", "pin-joint", "origin xyz (m)", "0.005 0.005 0.004", "0.007 0.005 0.004"]],
  reshaped: [["property_changed", "pin", "visual geometry box size (m)", "0.003 0.003 0.01", "0.004 0.003 0.01"]],
  removed: [["removed", "stop"], ["removed", "stop-joint"]], added: [["added", "stop"], ["added", "stop-joint"]],
};
const shapes = {
  moved: [["property_changed", "CIRCLE #2", "center (mm)", "5, 5", "7, 5"]], reshaped: [["property_changed", "CIRCLE #2", "radius (mm)", "1.5", "2"]],
  removed: [["removed", "CIRCLE #3"]], added: [["added", "CIRCLE #3"]],
};
// The writer, the changes, and how a message calls the type
const types = {
  step: [step, model(), /STEP/], stp: [step, model(), /STEP/], iges: [iges, model("SOLID", "SOLID"), /IGES/], igs: [iges, model("SOLID", "SOLID"), /IGE?S/],
  brep: [brep, model("unnamed", "unnamed"), /BREP/], stl: [stl, oneMesh, /STL/], obj: [obj, model(), /OBJ/], "3mf": [threeMF, model(), /3MF/],
  glb: [glb, model(), /GLB/], gltf: [gltf, model(), /GLTF/], dae: [dae, model(), /DAE/],
  urdf: [robot, links, /URDF|robot description/], xacro: [robot, links, /XACRO|robot description/], dxf: [dxf, shapes, /DXF/],
};

const kernel = await occt();
const page = "<!DOCTYPE html><html><head><title>Page not found</title></head><body>404: Not Found</body></html>";
const listed = ({ category, name, field, before, after }) => category === "position_modified" ? [category, name, after.map((x, i) => +(x - before[i]).toFixed(6)).join(", ")]
  : category === "property_changed" ? [category, name, field, before, after] : [category, name];

for (const type of extensions) test(`.${type} passes the shared cases`, async () => {
  assert.ok(types[type], `.${type} has no entry in this file. Add a writer and the changes that it has to list.`);
  const [write, changes, called] = types[type];
  const run = (...pair) => compare(...pair.map((data) => ({ name: "part." + type, bytes: typeof data === "string" ? strToU8(data) : new Uint8Array(data) })), async () => kernel);
  const lists = async (edit, base, head, expected) => {
    const { report } = await run(base, head);
    assert.deepEqual(report.changes.map(listed), expected, edit);
    assert.ok(!report.remarks?.some((remark) => remark.differs), edit);
  };
  const all = write([plate, pin, stop]), two = write([plate, pin]);
  await lists("the same file twice", all, all, []);
  await lists("saved again in another order", all, write([stop, pin, plate], true), []);
  await lists("a moved part", all, write([plate, { ...pin, at: [7, 5, 4] }, stop]), changes.moved);
  await lists("a part of another size", all, write([plate, { ...pin, size: [4, 3, 10] }, stop]), changes.reshaped);
  await lists("a part less", all, two, changes.removed);
  await lists("a part more", two, all, changes.added);

  // A refusal is one of our sentences. It names the type and says what to do. The other file is sound.
  const refuses = async (what, data, message) => {
    for (const pair of [[data, all], [all, data]]) {
      const error = await run(...pair).then(() => assert.fail(what + " is compared"), (error) => error);
      assert.ok([Error, Damaged, Unsupported].includes(error.constructor), `${what}: ${error.stack}`);
      for (const part of message) assert.match(error.message, part, what);
    }
  };
  const clear = [called, /(Export|Download) .+\.$/];
  await refuses("an empty file", "", [/^Choose non-empty files\.$/]);
  await refuses("a file that is cut off", all.slice(0, 0.6 * all.length), clear);
  await refuses("a web page", page, clear);
  await refuses("a file of another type", type === "obj" ? step([pin]) : obj([pin]), clear);
});
