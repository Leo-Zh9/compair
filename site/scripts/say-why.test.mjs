import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { Damaged, Unsupported } from "../src/formats/unsupported.ts";

const kernel = await occt(), load = async () => kernel;
const file = (name, bytes) => ({ name, bytes: typeof bytes === "string" ? strToU8(bytes) : new Uint8Array(bytes) });
const refused = async (name, bytes, message, kind) => {
  const one = file(name, bytes), error = await compare(one, one, load).then(() => assert.fail(name + " opens"), (error) => error);
  assert.deepEqual([error.message, error.constructor], [message, kind], name);
};
const line = (data, section, n) => data.padEnd(72) + section + String(n).padStart(7) + "\n";
// Entities as pairs of a type and its numbers
const iges = (...entities) => line("Compair", "S", 1) + line("1H,,1H;,5Hplate,9Hplate.igs,2HOC,1H8,32,38,6,308,15,,1.,2,2HMM,1;", "G", 1) +
  entities.map(([type], i) => line(String(type).padStart(8) + String(i + 1).padStart(8) + "       0".repeat(6) + "00000000", "D", 2 * i + 1) + line(String(type).padStart(8) + "       0       0       1       0", "D", 2 * i + 2)).join("") +
  entities.map(([type, numbers], i) => line(`${type},${numbers};`.padEnd(64) + String(2 * i + 1).padStart(8), "P", i + 1)).join("") + line(`S      1G      1D${String(2 * entities.length).padStart(7)}P${String(entities.length).padStart(7)}`, "T", 1);

test("a file that is no STEP, IGES, BREP or OBJ file says so", async () => {
  const page = "<!DOCTYPE html><html><head><title>Page not found</title></head><body>404: Not Found</body></html>";
  const noise = Uint8Array.from({ length: 20000 }, (_, i) => (i * i * 7919 + i * 31) >> 5);
  for (const [name, type] of [["a.step", "a STEP"], ["a.stp", "a STEP"], ["a.iges", "an IGES"], ["a.igs", "an IGES"], ["a.brep", "a BREP"], ["a.obj", "an OBJ"]])
    for (const bytes of [new Uint8Array(33499), noise, page])
      await refused(name, bytes, `This is not ${type} file, or it is damaged. Download or export it again.`, Damaged);
});

test("a sound file in a form that the kernel does not know is not called damaged", async () => {
  const compressed = line("", "C", 1) + line("Compair", "S", 1) + "1H,,1H;;".padEnd(72) + "G      1\nD1@1_110;110,0.,0.,0.,9.,0.,0.;\n" + line("S      1G      1D      2P      1", "T", 1);
  const binary = Buffer.concat([Buffer.from("\nOpen CASCADE Topology V4, (c) Open Cascade\nLocations 0\n"), Buffer.alloc(200)]);
  const xml = (root) => `<?xml version="1.0" encoding="UTF-8"?>\n<${root}><uos/></${root.split(" ")[0]}>`;
  for (const [name, bytes, message] of [
    ["a.brep", binary, "Export the BREP file as text. The binary form cannot be read."],
    ["a.igs", compressed, "Export the IGES file as text without compression. This form cannot be read."],
    ["a.step", xml('iso_10303_28 version="2.0"'), "Export the STEP file in the usual form. The XML form cannot be read."],
    ["a.stp", xml('n0:Uos xmlns:n0="http://standards.iso.org/iso/ts/10303/-3001"'), "Export the STEP file in the usual form. The XML form cannot be read."],
  ]) await refused(name, bytes, message, Unsupported); // the check on GitHub does not call these damaged
  await refused("a.step", '<?xml version="1.0"?><html/>', "This is not a STEP file, or it is damaged. Download or export it again.", Damaged);
});

const onlyLines = (type) => `This ${type} file holds only lines or points. Export the solid or surface body.`;
const notFound = (type) => `No surface or solid was found in this ${type} file. Export the part again.`;
const noShape = (type) => `This ${type} file has no shape. Export the part again.`;

test("an OBJ, DAE or glTF without a surface says what it holds instead", async () => {
  for (const text of ["# empty scene", "\n\n  o tip\n", "\ufeffg a\n"]) await refused("a.obj", text, noShape("OBJ"), Unsupported);
  for (const text of ["x 1\nv 0 0 0\nv 1 0 0\n", "v 0 0 0\nv 1 0 0\ng wire\nl 1 2\n", "v 0 0 0\np 1\n"]) await refused("a.obj", text, onlyLines("OBJ"), Unsupported);

  // These may hold a surface that nobody reads, so they do not say that there is none.
  for (const text of ["v 0 0 0\nv 1 0 0\nv 0 1 0\nF 1 2 3\n", "# top\ncall part.obj\n"]) await refused("a.obj", text, notFound("OBJ"), Error);

  const dae = (mesh) => `<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="0.001"/></asset><library_lights><light id="l"><technique_common><point><color>1 1 1</color></point></technique_common></light></library_lights>
    <library_geometries>${mesh && `<geometry id="g"><mesh><source id="s"><float_array id="a" count="6">0 0 0 9 0 0</float_array><technique_common><accessor source="#a" count="2" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v"><input semantic="POSITION" source="#s"/></vertices>${mesh}</mesh></geometry>`}</library_geometries>
    <library_visual_scenes><visual_scene id="w"><node id="n"><instance_light url="#l"/>${mesh && '<instance_geometry url="#g"/>'}</node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#w"/></scene></COLLADA>`;
  await refused("a.dae", dae(""), noShape("DAE"), Unsupported);
  // A surface that the scene does not show is not "no shape".
  const hidden = dae('<triangles count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 0</p></triangles>').replace('<instance_geometry url="#g"/>', "");
  await refused("a.dae", hidden, notFound("DAE"), Error);
  await refused("a.dae", dae('<lines count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1</p></lines>'), onlyLines("DAE"), Unsupported);

  const points = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer).toString("base64");
  const gltf = (mode, nodes = [{ mesh: 0 }]) => JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes,
    ...(mode !== undefined && { meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36, uri: "data:application/octet-stream;base64," + points }] }) });
  await refused("a.gltf", gltf(undefined, [{ name: "empty" }]), noShape("glTF"), Unsupported);
  for (const mode of [0, 1, 3]) await refused("a.gltf", gltf(mode), onlyLines("glTF"), Unsupported);
  await refused("a.gltf", gltf(4, [{ name: "empty" }]), notFound("GLTF"), Error);
});

test("an STL or 3MF without a triangle says so", async () => {
  await refused("a.stl", "solid Empty\nendsolid Empty\n", notFound("STL"), Error);
  await refused("a.stl", new Uint8Array(84), notFound("STL"), Error);
  const unused = '<model unit="millimeter"><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build/></model>';
  await refused("a.3mf", zipSync({ "3D/3dmodel.model": strToU8(unused) }), notFound("3MF"), Error);
});

test("an IGES or BREP file with nothing but lines says so", async () => {
  const wire = "CASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nCurve2ds 0\nCurves 1\n1 0 0 0 1 0 0 \nPolygon3D 0\nPolygonOnTriangulations 0\nSurfaces 0\nTriangulations 0\n\nTShapes 3\n" +
    [0, 9].map((x) => `Ve\n1e-07\n${x} 0 0\n0 0\n\n0101101\n*\n`).join("") + "Ed\n 1e-07 1 1 0\n1  1 0 0 9\n0\n\n0101000\n+3 0 -2 0 *\n\n+1 0 ";
  await refused("a.brep", "DBRep_DrawableShape\n\n" + wire, onlyLines("BREP"), Unsupported);
  await refused("a.igs", iges([110, "0.,0.,0.,9.,0.,0."]), onlyLines("IGES"), Unsupported);
  const fails = async () => ({ ReadIgesFile: () => ({ success: false }) }), one = file("a.igs", iges([110, "0.,0.,0.,9.,0.,0."], [108, "0.,0.,1.,0.,0,0.,0.,0.,0."]));
  await assert.rejects(compare(one, one, fails), /cannot be read/); // a surface is there
});

test("a STEP or IGES file without a shape says so, also when the kernel cannot read it", async () => {
  const header = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
  assert.equal(kernel.ReadStepFile(strToU8(header), null).success, false);
  await refused("a.step", header, "This STEP file has no shape. Export the part again.", Unsupported);
  const group = [402, "0"], place = [124, "1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.,0."];
  for (const entities of [[group], [group, place]]) await refused("a.iges", iges(...entities), "This IGES file has no shape. Export the part again.", Unsupported);
  // Something is there, or in another file, so nobody says that there is no shape.
  for (const entity of [[110, "0.,0.,0.,9.,0.,0."], [416, "8Hpart.igs"]]) {
    const one = file("a.iges", iges(group, entity));
    await assert.rejects(compare(one, one, load), (error) => !/no shape/.test(error.message));
  }
});

test("a file that only the kernel cannot read gets a sentence that says what to do", async () => {
  const sound = readFileSync(new URL("../../fixtures/controlled/c16_hole_shift/base.step", import.meta.url));
  const fails = Object.fromEntries(["ReadStepFile", "ReadIgesFile"].map((name) => [name, () => ({ success: false })]));
  for (const [name, bytes, type] of [["a.step", sound, "STEP"], ["a.igs", iges([108, "0.,0.,1.,0.,0,0.,0.,0.,0."]), "IGS"]]) {
    const one = file(name, bytes);
    await assert.rejects(compare(one, one, async () => fails), { message: `This ${type} file cannot be read. It may be damaged, incomplete or too large. Export it again.` });
  }
});

test("a mesh in UTF-16 is read like one in UTF-8", async () => {
  const obj = "o tip\nv 0 0 0\nv 9 0 0\nv 0 9 0\nv 0 0 9\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n";
  const stl = "solid tip\n" + [[0, 0, 0, 0, 9, 0, 9, 0, 0], [0, 0, 0, 9, 0, 0, 0, 0, 9], [9, 0, 0, 0, 9, 0, 0, 0, 9], [0, 9, 0, 0, 0, 0, 0, 0, 9]]
    .map((v) => `facet normal 0 0 0\nouter loop\n${[0, 3, 6].map((i) => `vertex ${v.slice(i, i + 3).join(" ")}\n`).join("")}endloop\nendfacet\n`).join("") + "endsolid tip\n";
  for (const [name, text] of [["tip.obj", obj], ["tip.stl", stl]]) {
    const small = Buffer.from("\ufeff" + text, "utf16le"), big = Buffer.from(small).swap16();
    for (const bytes of [small, big, Buffer.from("\ufeff" + text)]) {
      assert.deepEqual((await compare(file(name, text), file(name, bytes), load)).report.changes, [], name);
      const other = await compare(file(name, bytes), file(name, text.replaceAll("9", "7")), load);
      assert.deepEqual(other.report.changes.map((c) => c.category), ["geometry_modified"], name);
    }
  }
});
