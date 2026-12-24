import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { robot } from "../src/formats/robot.ts";
import { checkBrep, checkGltf, checkIges, checkStep } from "../src/formats/unfold.ts";

const bytes = (text) => new TextEncoder().encode(text), file = (name, text) => ({ name, bytes: typeof text === "string" ? bytes(text) : text });
const kernel = async () => Object.fromEntries(["ReadStepFile", "ReadBrepFile", "ReadIgesFile"].map((name) => [name, () => assert.fail("the kernel reads it")]));
const open = (name, text) => model(file(name, text), "mm", kernel);
const many = { message: "The file places its parts too many times. Choose an assembly with at most 5,000 parts." };
const steps = (n, one) => Array.from({ length: n }, (_, i) => one(i)).join("");

// A part, and n assemblies that each hold the one before it twice.
const dae = (n, place = `<instance_node url="#n${n}"/>`) => `<?xml version="1.0"?><COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset>
<library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="9">0 0 0 9 0 0 0 9 0</float_array><technique_common><accessor source="#a" count="3" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v"><input semantic="POSITION" source="#p"/></vertices><triangles count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles></mesh></geometry></library_geometries>
<library_nodes><node id="n0"><instance_geometry url="#g"/></node>${steps(n, (i) => `<node id="n${i + 1}"><instance_node url="#n${i}"/><instance_node url="#n${i}"/></node>`)}</library_nodes>
<library_visual_scenes><visual_scene id="s"><node>${place}</node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`;
const step = (data) => bytes(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${data}ENDSEC;\nEND-ISO-10303-21;\n`);
const assemblies = (n) => step(`#1=PRODUCT_DEFINITION('','',$,$);\n${steps(n, (i) => `#${i + 2}=PRODUCT_DEFINITION('','',$,$);
#${10 * i + 1000}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','a (#1; b','',#${i + 2},#${i + 1},$);\n#${10 * i + 1001} /* two */ = next_assembly_usage_occurrence ('2','','',#${i + 2},
 #${i + 1},$) ;\n`)}`);
const mapped = (n) => step(`#1=ADVANCED_BREP_SHAPE_REPRESENTATION('',(),$);\n${steps(n, (i) => `#${i + 2}=SHAPE_REPRESENTATION('',(#${10 * i + 1001},#${10 * i + 1002}),$);
#${10 * i + 1000}=REPRESENTATION_MAP(#900,#${i + 1});\n#${10 * i + 1001}=MAPPED_ITEM('',#${10 * i + 1000},#900);\n#${10 * i + 1002}=MAPPED_ITEM('',#${10 * i + 1000},#900);\n`)}#900=AXIS2_PLACEMENT_3D('',$,$,$);\n`);
const brep = (n) => bytes(`DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nTriangulations 0\n\nTShapes ${n + 1}\nSo\n\n0100000\n*\n${steps(n, (i) => `Co\n\n1100000\n+${n - i + 1} 0 +${n - i + 1} 1 *\n`)}\n+1 0 \n`);
const iges = (entities, comma = ",") => {
  const line = (data, section, i) => data.padEnd(72) + section + String(i + 1).padStart(7);
  const entry = entities.flatMap((text) => [text.slice(0, 3).padStart(8), text.slice(0, 3).padStart(8)]);
  const records = entities.flatMap((text, i) => (text.replaceAll(",", comma) + ";").match(/.{1,64}/g).map((part) => part.padEnd(64) + String(2 * i + 1).padStart(8)));
  return bytes([line("", "S", 0), line(comma === "," ? ",,1Ha" : `1H${comma}${comma}`, "G", 0), ...entry.map((text, i) => line(text, "D", i)), ...records.map((text, i) => line(text, "P", i)),
    line(`S      1G      1D${String(entry.length).padStart(7)}P${String(records.length).padStart(7)}`, "T", 0)].join("\n"));
};
const figures = (n) => ["118,1,1,0,0", ...Array.from({ length: n }, (_, i) => [`308,0,9Hab,2,1,3,c,${i ? 2 : 1},${i ? `${6 * i - 1},${6 * i + 1}` : 1}`, `408,${6 * i + 3},0.,0.,0.,1.`, `408,${6 * i + 3},9.,0.,0.,1.`]).flat()];
const groups = (n) => ["118,1,1,0,0", ...Array.from({ length: n }, (_, i) => `402,2,${2 * i + 1},${2 * i + 1}`)];

test("a small file that places its parts a million times is refused before the copies are made", async () => {
  for (const [name, make] of [["a.dae", dae], ["a.step", assemblies], ["a.stp", mapped], ["a.brep", brep], ["a.iges", (n) => iges(figures(n))], ["a.igs", (n) => iges(groups(n))], ["a.igs", (n) => iges(figures(n), "/")]]) {
    const started = performance.now();
    await assert.rejects(open(name, make(40)), many, name);
    assert.ok(performance.now() - started < 3000, name);
    await assert.rejects(compare(file(name, make(16)), file(name, make(1)), kernel), many, name);
  }
  assert.equal((await open("a.dae", dae(12))).parts.length, 4096);
  for (const check of [() => checkStep(assemblies(12)), () => checkStep(mapped(12)), () => checkBrep(brep(12)), () => checkIges(iges(figures(12))), () => checkIges(iges(groups(12)))]) check();
  // Assemblies that contain themselves
  await assert.rejects(open("a.dae", dae(1).replace('url="#n0"', 'url="#n1"')), many);
  assert.throws(() => checkBrep(bytes("\nTShapes 1\nCo\n\n0\n+1 0 *\n\n+1 0")), many);
  // A long chain is no reason to stop
  checkStep(step(steps(30000, (i) => `#${i + 60001}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#${i + 1},#${i + 2},$);\n`)));
  assert.throws(() => checkStep(step(steps(60000, (i) => `#${i + 60002}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#${i + 1},#${i + 2},$);\n`))), many);
});

test("another way of writing the same file hides no copies", () => {
  const twist = (make, ...changes) => {
    let text = new TextDecoder().decode(make);
    for (const [from, to] of changes) assert.notEqual(text, (text = text.replaceAll(from, to)));
    return bytes(text);
  };
  for (const changes of [
    [["=MAPPED_ITEM", "=MPPITM"], ["=REPRESENTATION_MAP", "=RPRMP"], ["=SHAPE_REPRESENTATION", "=SHPRPR"]],
    [["=SHAPE_REPRESENTATION", "=SHAPE_REPRESENTATION_WITH_PARAMETERS"]],
    [[/=SHAPE_REPRESENTATION(.*);/g, "=(REPRESENTATION$1SHAPE_REPRESENTATION());"]],
    [["MAPPED_ITEM(''", `MAPPED_ITEM('${"n".repeat(10001)}'`]],
    [["MAPPED_ITEM(''", `MAPPED_ITEM(${"'a',".repeat(100)}''`]],
    [["HEADER;", "HEADER;\n/* ' */ ' ;\nFILE_NAME('');"], ["=MAPPED_ITEM(", "/**/=/* it's */MAPPED_ITEM/* ( */("]],
    [["MAPPED_ITEM(''", "MAPPED_ITEM('it's;#7=('"]],
    [["=MAPPED_ITEM(''", "\r\n=\tMapped_Item\n( ''"], [",#", " ,\n#"]],
    [["ENDSEC;\nEND-ISO", "#20=DIRECTION('',(0.));#020=PLANE('',$);ENDSEC;\nEND-ISO"]],
  ]) {
    assert.throws(() => checkStep(twist(mapped(20), ...changes)), many, String(changes));
    checkStep(twist(mapped(8), ...changes));
  }
  assert.throws(() => checkStep(twist(assemblies(20), [/NEXT_ASSEMBLY_USAGE_OCCURRENCE/gi, "NAUO"])), many);
  for (const space of ["\n", "\t", "\r\n  "]) assert.throws(() => checkBrep(twist(brep(20), [/(\+\d+) (\d)/g, "$1" + space + "$2"])), many);
});

test("representations that are linked to each other do not hold each other", () => {
  const rep = (id, items) => `#${id}=SHAPE_REPRESENTATION('',(${items}),$);\n`, link = (id, one, two) => `#${id}=SHAPE_REPRESENTATION_RELATIONSHIP('','',#${one},#${two});\n`;
  const product = "#4=PRODUCT_DEFINITION_SHAPE('','',#5);\n#5=PRODUCT_DEFINITION('','',$,$);\n#6=SHAPE_DEFINITION_REPRESENTATION(#4,#9);\n";
  checkStep(step(`${product}${rep(9, "#10")}#10=MAPPED_ITEM('',#11,$);\n#11=REPRESENTATION_MAP($,#12);\n${rep(12, "#13")}#13=MANIFOLD_SOLID_BREP('',$);\n${link(14, 9, 12)}`));
  // Many linked to one, each with a product of its own
  checkStep(step(steps(8000, (i) => `#${i + 100000}=PRODUCT_DEFINITION_SHAPE('','',#${i + 200000});\n#${i + 300000}=SHAPE_DEFINITION_REPRESENTATION(#${i + 100000},#${i + 400000});\n${rep(i + 400000, "$")}${link(i + 500000, i + 400000, 1)}`) + rep(1, "$")));
  // What a product gets by a link counts for each place
  const shell = (n) => step(`${product}${rep(9, "$")}${link(8, 9, 12)}${rep(12, "#13")}#13=CLOSED_SHELL('',(${Array(n).fill("#7").join()}));\n${steps(4000, (i) => `#${i + 100}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#50,#5,$);\n`)}`);
  checkStep(shell(1000));
  assert.throws(() => checkStep(shell(1001)), many);
});

test("one part with many faces is refused when its copies have more than four million", () => {
  const faces = (n) => Array(n).fill("#7").join();
  const shells = (n) => step(`#1=CLOSED_SHELL('',(${faces(n)}));\n#2=MANIFOLD_SOLID_BREP('',#1);\n#3=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#2),$);\n#4=PRODUCT_DEFINITION_SHAPE('','',#5);\n#5=PRODUCT_DEFINITION('','',$,$);
#6=SHAPE_DEFINITION_REPRESENTATION(#4,#9);\n#8=SHAPE_REPRESENTATION_RELATIONSHIP('','',#9,#3);\n#9=SHAPE_REPRESENTATION('',(#7),$);\n#7=PLANE('',$);\n${steps(4000, (i) => `#${i + 100}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#10,#5,$);\n`)}`);
  checkStep(shells(1000));
  assert.throws(() => checkStep(shells(1001)), many);
  const solids = (n) => bytes(`\nTShapes 3\nSh\n\n0\n${"+9 0 ".repeat(n)}*\nSo\n\n0\n+3 0 *\nCo\n\n0\n${"+2 0 ".repeat(4000)}*\n\n+1 0`);
  checkBrep(solids(1000));
  assert.throws(() => checkBrep(solids(1001)), many);
});

test("a glTF is refused when its scene places nodes too often or its accessors are only announced", async () => {
  const points = Buffer.from(new Float32Array([0, 0, 0, 9, 0, 0, 0, 9, 0]).buffer).toString("base64");
  const gltf = (scene, nodes, more = {}) => JSON.stringify({
    asset: { version: "2.0" }, scenes: [{ nodes: scene }], nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36, uri: "data:application/octet-stream;base64," + points }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }], ...more,
  });
  assert.equal((await open("a.gltf", gltf([0], [{ children: [1, 2] }, { mesh: 0 }, { mesh: 0 }]))).parts.length, 2);
  await assert.rejects(open("a.gltf", gltf(Array(30000).fill(0), [{ mesh: 0 }])), many);
  const chain = Array.from({ length: 1000 }, (_, i) => (i < 999 ? { children: [i + 1] } : { mesh: 0 }));
  await assert.rejects(open("a.gltf", gltf([...chain.keys()], chain)), many);
  await assert.rejects(open("a.gltf", gltf([0], [{ mesh: 0, children: [0] }])), many);
  await assert.rejects(open("a.gltf", gltf([0], [{ mesh: 0 }], { meshes: [{ primitives: Array(50000).fill({ attributes: { POSITION: 0 } }) }] })), many);
  const empty = (count) => ({ accessors: [{ count }, { count, bufferView: 0 }, { count }] });
  checkGltf(empty(3e6));
  assert.throws(() => checkGltf(empty(3e6 + 1)), { message: "Invalid or oversized glTF accessor." });
  checkGltf({});
});

test("too many groups, robot shapes and letters are refused before they are built", async () => {
  const obj = "v 0 0 0\nv 9 0 0\nv 0 9 0\nf 1 2 3\n";
  assert.equal((await open("a.obj", obj + "g a\n".repeat(50000))).parts.length, 1);
  await assert.rejects(open("a.obj", obj + "g a\n".repeat(50001)), { message: "Choose an OBJ with at most 5,000 parts and 50,000 groups." });
  // Materials make no parts, and the report still compares their names.
  const colored = await open("a.obj", obj + "usemtl red\nf 1 2 3\nusemtl blue\nf 1 2 3\n");
  assert.deepEqual([colored.parts.length, colored.parts[0].index.length, colored.unread.text], [1, 9, "usemtl red\nusemtl blue"]);
  const arm = (n) => `<robot name="r"><link name="a">${'<visual><geometry><box size="1 1 1"/></geometry></visual>'.repeat(n)}</link></robot>`;
  assert.equal(robot(arm(5000)).items.size, 1);
  assert.throws(() => robot(arm(5001)), { message: "Choose a robot with at most 5,000 shapes." });

  const long = { message: "The names of the parts are too long. Shorten them and export the file again." };
  const mesh = (id, name) => `<object id="${id}" name="${name}"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;
  const print = (length) => zipSync({ "3D/a.model": strToU8(`<model><resources>${mesh(1, "n".repeat(length))}</resources><build>${'<item objectid="1"/>'.repeat(1000)}</build></model>`) });
  const box = file("b.3mf", print(3));
  assert.equal((await compare(box, box, kernel)).scene.head.length, 1000);
  assert.equal((await open("a.3mf", print(10000))).parts.length, 1000);
  await assert.rejects(open("a.3mf", print(10001)), long);
  const named = (length) => file("a.dae", dae(11, `<instance_node url="#n11"/>`).replace('<node id="n10">', `<node id="n10" name="${"n".repeat(length)}">`));
  await assert.rejects(compare(named(5000), named(3), kernel), long);
});
