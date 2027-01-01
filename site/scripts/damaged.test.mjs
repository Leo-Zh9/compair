import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { checkDae, checkObj } from "../src/formats/damaged.ts";
import { model } from "../src/formats/model.ts";

const damaged = (type) => ({ message: `This ${type} file is damaged, and parts may be missing from it. Download or export it again.` });
const cut = { message: "This OBJ file is cut off. Its end is missing. Download or export it again." };
const file = (name, text) => ({ name, bytes: typeof text === "string" ? strToU8(text) : text });
const read = (name, text) => model(file(name, text), "mm");

// Two tetrahedra, the second one 50 to the right
const corners = (x) => [[x, 0, 0], [x + 9, 0, 0], [x, 9, 0], [x, 0, 9]], sides = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
const obj = [0, 1].map((k) => `o tip_${k}\n` + corners(50 * k).map((v) => `v ${v.join(" ")}\n`).join("") + sides.map((f) => `f ${f.map((i) => i + 1 + 4 * k).join(" ")}\n`).join("")).join("");
const mesh = (k) => `<geometry id="g${k}"><mesh><source id="s${k}"><float_array id="a${k}" count="12">${corners(50 * k).flat().join(" ")}</float_array><technique_common><accessor source="#a${k}" count="4" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v${k}"><input semantic="POSITION" source="#s${k}"/></vertices><triangles count="4"><input semantic="VERTEX" source="#v${k}" offset="0"/><p>${sides.flat().join(" ")}</p></triangles></mesh></geometry>`;
const node = (k) => `<node id="n${k}" name="tip_${k}"><instance_geometry url="#g${k}"/></node>`;
const dae = `<?xml version="1.0"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="0.001"/><up_axis>Z_UP</up_axis></asset><library_geometries>${mesh(0)}${mesh(1)}</library_geometries><library_visual_scenes><visual_scene id="w">${node(0)}${node(1)}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#w"/></scene></COLLADA>\n`;

test("a damaged DAE is refused and does not list a removed part", async () => {
  assert.equal((await read("tips.dae", dae)).parts.length, 2);
  const at = dae.indexOf('id="g1"');
  const holes = {
    zeros: dae.slice(0, at) + "\0".repeat(40) + dae.slice(at + 40),
    zero: dae.replace("tip_1", "tip\0_1"),
    numbers: dae.replace("59 0 0 50 9 0", "59 0 0"),
    corners: dae.replace("0 2 1 0 1 3 ", "0 2 1 "),
    "from one list into another": dae.replace(/59 0 0[^]*?0 2 1/, ""),
  };
  for (const [name, text] of Object.entries(holes)) {
    assert.notEqual(text, dae, name);
    await assert.rejects(compare(file("tips.dae", dae), file("tips.dae", text)), damaged("DAE"), name);
  }
});

test("a DAE with a broken tag is refused, which the loader would skip", async () => {
  for (const [tag, broken] of [["</source><vertices id=\"v1\"", "</sourc=><vertices id=\"v1\""], ['<geometry id="g1"><mesh><source', '<geometry id="g1"><mesh><fource'], ['id="a1" count', 'id="a1< count']]) {
    assert.ok(dae.includes(tag));
    await assert.rejects(compare(file("tips.dae", dae), file("tips.dae", dae.replace(tag, broken))), /^Error: This DAE file cannot be read\..* The fault is at line 2, /);
  }
});

test("a DAE is read with all lists of its triangles", async () => {
  const lists = (between) => dae.replace(/<p>0 2 1 0 1 3 1 2 3 2 0 3<\/p>/g, `<p>0 2 1</p>${between}<p>0 1 3 1 2 3</p>${between}<p>2 0 3</p>`);
  for (const between of ["", "\n  ", " <!-- the <p> of the lid --> "]) {
    assert.notEqual(lists(between), dae);
    assert.deepEqual((await read("tips.dae", lists(between))).parts.map((p) => p.index.length), [12, 12]);
    assert.deepEqual((await compare(file("tips.dae", dae), file("tips.dae", lists(between)))).report.changes, []);
  }
});

test("an empty list of triangles does not reach into what follows", async () => {
  const input = '<input semantic="VERTEX" source="#v0" offset="0"/>';
  const text = dae.replace("<triangles ", `<triangles count="0"/><polygons count="2">${input}<p>0 1 2</p><p>0 2 3</p></polygons>$&`);
  await assert.rejects(read("tips.dae", text), /^Error: Export the DAE with triangles\. Its "polygons" elements/);
});

test("comments and spaces in a DAE are no damage", async () => {
  const odd = dae.replaceAll("<p>0 2 1", "<p ><!-- first -->0 <!-- 9 9 --> 2 1").replaceAll("59 0 0", "59 <!-- x --> 0 0").replace("<library_geometries>", "<extra><![CDATA[<!--]]></extra>$&<!-- <polygons><p>1</p><p>2</p></polygons> -->");
  assert.equal(odd.match(/<!--/g).length, 7);
  assert.deepEqual((await compare(file("tips.dae", dae), file("tips.dae", odd))).report.changes, []);
});

test("a sound DAE is not called damaged", () => {
  const input = '<input semantic="VERTEX" source="#v" offset="0"/><input semantic="NORMAL" source="#n" offset="1"/>';
  for (const text of [
    dae, dae + "\0\0\0\n", dae.split("").join("\0"), // after the end, and the letters of UTF-16
    '<float_array id="a" count="0"/><p>1</p>', '<float_array count="0"></float_array>', '<float_array count="3">1 2 3 4 5 6</float_array>', '<float_array count="2">1\n\t2 </float_array>',
    `<triangles count="1">${input}<p >0 0 1 0 2 0</p></triangles>`, `<polylist count="1">${input}<vcount >3</vcount><p>0 0 1 0 2 0</p></polylist>`,
    `<triangles count="1">${input}<p><![CDATA[0 0 1 0 2 0]]></p></triangles>`, `<!-- <triangles count="9"/> --><triangles count="0"/>`,
    '<triangles count="0"/><triangles count="0"></triangles>', `<triangles count="2">${input}<p>0 0 1 0 2 0</p><p>0 0 2 0 3 0</p></triangles>`,
    `<polylist count="2">${input}<vcount>3 4</vcount><p>0 0 1 0 2 0 0 0 2 0 3 0 4 0</p></polylist>`,
  ]) assert.doesNotThrow(() => checkDae(text), text.slice(0, 80));
  for (const text of [
    `<triangles count="2">${input}<p>0 0 1 0 2 0</p></triangles>`,
    `<polylist count="2">${input}<vcount>3 4</vcount><p>0 0 1 0 2 0</p></polylist>`, `<polylist count="3">${input}<vcount>3 4</vcount><p>0 0 1 0 2 0 0 0 2 0 3 0 4 0</p></polylist>`,
  ]) assert.throws(() => checkDae(text), damaged("DAE"), text);
});

test("an OBJ that ends within a line is refused", async () => {
  assert.equal((await read("tips.obj", obj)).parts.length, 2);
  for (const end of ["v", "v 1 2", "v 1 2 -", "v 1 2 3.5e-", "vn 0 1", "vt", "f", "f 5 6", "f 5/1/1 6/1/1 7", "f 5//1 6//1 7/", "f 5 6 7 8/"])
    await assert.rejects(compare(file("tips.obj", obj), file("tips.obj", obj + end)), cut, end);
  await assert.rejects(read("tips.obj", obj.replace("o tip_1", "\0\0\0\0")), damaged("OBJ"));
  const sound = ["", "f 5 6 7", "f 5 6 7 8", "f 5//1 6//1 7//1", "f -1 -2 3", "f 5 6 7 # f 1", "v 1. 2. 3.\nf 5 6 9", "vt 0.5", "# End", "l 5 6", "p 5", "o", "s off", "f 5 6\nf 6 7", "\0\0\n", "f 5 6 7\x1a", "f 5/1 6 7", "f 5//1 6/1/1 7/1/1", "f 5/ 6/ 7/"];
  for (const end of sound) assert.equal(checkObj(obj + end), undefined, end);
  assert.equal(checkObj(obj.trimEnd()), undefined);
});

test("an OBJ that ends with corners without a face is compared, and the report says that it may be cut off", async () => {
  const told = "At least one OBJ file may be cut off. It ends with corners that no face uses.";
  const short = obj.slice(0, obj.lastIndexOf("f 5")).replace(/f [^]*/, (faces) => faces.replace(/(o tip_1[^]*?)f [^]*/, "$1"));
  assert.match(short, /v 50 0 9\n$/);
  const { report } = await compare(file("tips.obj", obj), file("tips.obj", short));
  assert.deepEqual([report.changes.filter((c) => c.category === "removed").length, report.remarks.map((r) => r.text)], [1, [told]]);
  // Points, corners that come after their faces, and corners alone are meant like that.
  for (const text of [short + "p 5 6 7 8\n", short + "l -4 -3 -2 -1\n", short + "curv 0 1 5 6 7 8\nend\n", "f 1 2 4\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\n", "v 0 0 0\nv 1 0 0\n", obj.replace("o tip_1", "o empty\nv 1 1 1\no tip_1").replace(/f ([5-8]) ([5-8]) ([5-8])/g, (_, ...n) => "f " + n.slice(0, 3).map((i) => +i + 1).join(" "))])
    assert.equal(checkObj(text), undefined, text);
});

test("a glTF with less data than it announces is refused", async () => {
  const points = new Float32Array(corners(0).flat()), index = new Uint16Array(sides.flat());
  const data = Buffer.concat([Buffer.from(points.buffer), Buffer.from(index.buffer), Buffer.alloc(24)]); // and a picture that nobody reads
  const json = (buffer) => ({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "tip", mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [9, 9, 9] }, { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" }],
    bufferViews: [{ buffer: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 24 }, { buffer: 0, byteOffset: 72, byteLength: 24 }], buffers: [{ byteLength: data.length, ...buffer }] });
  const text = (bytes) => JSON.stringify(json({ uri: "data:application/octet-stream;base64," + bytes.toString("base64") }));
  const binary = (bytes) => {
    const words = Buffer.from(JSON.stringify(json()).padEnd(Math.ceil(JSON.stringify(json()).length / 4) * 4)), head = Buffer.alloc(20), chunk = Buffer.alloc(8);
    [0x46546c67, 2, 28 + words.length + bytes.length, words.length, 0x4e4f534a].forEach((n, i) => head.writeUInt32LE(n, 4 * i));
    [bytes.length, 0x004e4942].forEach((n, i) => chunk.writeUInt32LE(n, 4 * i));
    return new Uint8Array(Buffer.concat([head, words, chunk, bytes]));
  };
  const rounded = JSON.parse(text(data)), short = JSON.parse(text(data));
  rounded.buffers[0].byteLength += 3;
  short.buffers[0].byteLength += 4;
  assert.equal((await read("tip.gltf", JSON.stringify(rounded))).parts.length, 1);
  await assert.rejects(read("tip.gltf", JSON.stringify(short)), damaged("glTF"));
  const less = Buffer.concat([data.subarray(0, 12), data.subarray(24)]);
  for (const [name, make, type] of [["tip.gltf", text, "glTF"], ["tip.glb", binary, "GLB"]]) {
    assert.equal((await read(name, make(data))).parts[0].index.length, 12, name);
    await assert.rejects(read(name, make(less)), damaged(type));
  }
});

// A cone with its tip at zero, which is there once for each triangle as many programs write it, and the same with one tip
const ring = (n, k) => [5 * Math.cos(2 * Math.PI * k / n), 5 * Math.sin(2 * Math.PI * k / n), 9];
const cone = (n, tips = n) => ({
  corners: [...Array(tips).fill([0, 0, 0]), ...Array.from({ length: n }, (_, k) => ring(n, k)), [0, 0, 9]],
  faces: Array.from({ length: n }, (_, k) => [[k % tips, tips + (k + 1) % n, tips + k], [tips + n, tips + k, tips + (k + 1) % n]]).flat(),
});
const glb = ({ corners, faces }) => {
  const points = Buffer.from(Float32Array.from(corners.flat()).buffer), order = Buffer.from(Uint32Array.from(faces.flat()).buffer), least = (f) => [0, 1, 2].map((i) => f(...corners.map((c) => c[i])));
  const json = JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: corners.length, type: "VEC3", min: least(Math.min).map(Math.fround), max: least(Math.max).map(Math.fround) }, { bufferView: 1, componentType: 5125, count: 3 * faces.length, type: "SCALAR" }],
    bufferViews: [{ buffer: 0, byteLength: points.length }, { buffer: 0, byteOffset: points.length, byteLength: order.length }], buffers: [{ byteLength: points.length + order.length }] });
  const text = Buffer.from(json.padEnd(4 * Math.ceil(json.length / 4))), word = (...n) => Buffer.from(Uint32Array.from(n).buffer), body = points.length + order.length;
  return { bytes: new Uint8Array(Buffer.concat([word(0x46546c67, 2, 28 + text.length + body, text.length, 0x4e4f534a), text, word(body, 0x4e4942), points, order])), start: 28 + text.length, order: 28 + text.length + points.length };
};
const ply = ({ corners, faces }) => new Uint8Array(Buffer.concat([
  Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex ${corners.length}\nproperty float x\nproperty float y\nproperty float z\nelement face ${faces.length}\nproperty list uchar int vertex_indices\nend_header\n`),
  Buffer.from(Float32Array.from(corners.flat()).buffer), ...faces.map((f) => Buffer.concat([Buffer.from([3]), Buffer.from(Int32Array.from(f).buffer)]))]));

test("corners at zero are no damage, and a hole in a GLB or PLY is", async () => {
  const sound = cone(32), { bytes, start, order } = glb(sound), count = (read) => read.parts[0].index.length / 3;
  assert.equal(count(await read("cone.glb", bytes)), 64);
  assert.equal(count(await read("cone.ply", ply(sound))), 64);
  const blank = (from) => bytes.slice().fill(0, from, from + 128);
  await assert.rejects(read("cone.glb", blank(start + 12 * 32)), damaged("GLB")); // the corner that reaches farthest
  await assert.rejects(read("cone.glb", blank(order + 128)), damaged("GLB"));
  assert.equal(count(await read("cone.glb", glb({ ...sound, faces: [...sound.faces, ...Array(20).fill([0, 0, 0])] }).bytes)), 84); // empty triangles at the end
  const grid = { corners: [], faces: [] }; // 9 x 9 corners that the faces share
  for (let i = 0; i < 81; i++) grid.corners.push([1 + i % 9, 1 + Math.floor(i / 9), 5]);
  for (let i = 0; i < 72; i++) if (i % 9 < 8) grid.faces.push([i, i + 1, i + 10], [i, i + 10, i + 9]);
  assert.equal(count(await read("grid.ply", ply(grid))), 128);
  grid.corners.fill([0, 0, 0], 28, 35);
  await assert.rejects(read("grid.ply", ply(grid)), { message: "This PLY file is cut off or damaged. Download or export it again." });
});

test("a zero byte in a 3MF or a URDF is refused", async () => {
  const xml = '<model unit="millimeter"><resources><object id="1" name="tip"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
  const print = (text) => file("tip.3mf", zipSync({ "3D/3dmodel.model": strToU8(text) }, { level: 0 }));
  assert.equal((await model(print(xml), "mm")).parts.length, 1);
  await assert.rejects(model(print(xml.replace('name="tip"', 'name="t\0p"')), "mm"), damaged("3MF"));
  await assert.rejects(model(print(xml.replace("<triangle v1", "\0\0\0\0\0\0\0\0\0\0\0\0 v1")), "mm"), damaged("3MF"));
  const robot = '<robot name="arm"><link name="base"/><link name="tip"/><joint name="j" type="fixed"><parent link="base"/><child link="tip"/></joint></robot>';
  await compare(file("arm.urdf", robot), file("arm.urdf", robot));
  await assert.rejects(compare(file("arm.urdf", robot), file("arm.urdf", robot.replace('type="fixed"', 'type="f\0xed"'))), /^Error: This URDF file cannot be read\. It may be damaged/);
});

test("a number of a robot with a letter in it is refused, and not read as a hexadecimal one", async () => {
  const arm = (size) => file("arm.urdf", `<robot name="r"><link name="a"><visual><geometry><box size="${size}"/></geometry></visual></link></robot>`);
  assert.deepEqual((await compare(arm("1 2e-3 .5"), arm("1 0.002 0.5"))).report.changes, []);
  await assert.rejects(compare(arm("1 0.003 0.5"), arm("1 0x003 0.5")), /Missing or invalid numeric value/);
});

test("many comments in a row and very long ones do not hold a file up", () => {
  // In a process of its own, as a pattern that hangs cannot be stopped from inside.
  const at = (path) => JSON.stringify(new URL(path, import.meta.url).href);
  const run = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `
    import { strToU8, zipSync } from "fflate";
    import { compare } from ${at("../src/formats/compare.ts")};
    import { damagedStep } from ${at("../src/formats/step/damagedStep.ts")};
    const step = (start, before) => damagedStep(strToU8("ISO-10303-21;" + start + "HEADER;ENDSEC;DATA;" + before + "#1=COLOUR_RGB(#77);ENDSEC;END-ISO-10303-21;"));
    const comment = "/* made by hand */ ", long = "/*" + "* made by hand ".repeat(700_000) + "*/";
    for (const many of [comment.repeat(60), comment.repeat(500_000), long]) console.log(step(many, "") === step("", many) && step(many, ""));
    const part = (prefix) => ({ name: "a.3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8("<!-- made by hand -->".repeat(60) + "<" + prefix + 'model unit="millimeter"></' + prefix + "model>") }) });
    for (const prefix of ["", "m:"]) await compare(part(prefix), part(prefix), () => {}).catch((error) => console.log(error.message));`],
  { encoding: "utf8", timeout: 5000, cwd: new URL("..", import.meta.url) });
  assert.equal(run.error, undefined);
  const said = run.stdout.trim().split("\n");
  for (const text of said.slice(0, 3)) assert.match(text, /^At least one STEP file is damaged\. Data such as a color or a property is missing/, run.stderr);
  assert.equal(said.length, 5, run.stdout);
});

test("a list of points with one that cannot be read does not hold an SVG up", () => {
  const run = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `
    import { numbersOf } from ${JSON.stringify(new URL("../src/formats/svgPath.ts", import.meta.url).href)};
    console.log(numbersOf("0.5,0.25 1.5.5-2e1 ", "point").join());
    for (const end of ["NaN,NaN", "1.5px"]) try { numbersOf("0.5,0.25 ".repeat(5000) + end, "point"); } catch (error) { console.log(error.message); }`],
  { encoding: "utf8", timeout: 5000 });
  assert.equal(run.error, undefined);
  const refused = "Invalid SVG. A point cannot be read. Export the drawing again.";
  assert.deepEqual(run.stdout.trim().split("\n"), ["0.5,0.25,1.5,0.5,-20", refused, refused], run.stderr);
});
