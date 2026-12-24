import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8 } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";

const file = (name, text) => ({ name, bytes: strToU8(text) });
const corners = (size) => [[0, 0, 0], [size, 0, 0], [0, size, 0], [0, 0, size]], sides = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
const box = ({ positions }) => [0, 1, 2].map((k) => positions.filter((_, i) => i % 3 === k)).flatMap((v) => [Math.min(...v), Math.max(...v)]).map((v) => +v.toFixed(3));
const source = (id, list, names, type = "float_array") => `<source id="${id}"><${type} id="${id}-a" count="${list.split(" ").length}">${list}</${type}><technique_common><accessor source="#${id}-a" count="${list.split(" ").length / names.split(" ").length}" stride="${names.split(" ").length}">${names.split(" ").map((n) => `<param name="${n}" type="float"/>`).join("")}</accessor></technique_common></source>`;
function dae({ size = 9, asset = '<asset><unit meter="0.001"/></asset>', diffuse = "<color>1 0 0 1</color>", before = "", libraries = "", nodes = '<node id="n" name="tip"><instance_geometry url="#g"><bind_material><technique_common><instance_material symbol="m" target="#red"/></technique_common></bind_material></instance_geometry></node>' } = {}) {
  return `<?xml version="1.0"?>${before}<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">${asset}
    <library_effects><effect id="e"><profile_COMMON><newparam sid="s"><surface type="2D"><init_from>i</init_from></surface></newparam><newparam sid="t"><sampler2D><source>s</source></sampler2D></newparam>
      <technique sid="c"><phong><diffuse>${diffuse}</diffuse></phong></technique></profile_COMMON></effect></library_effects><library_materials><material id="red"><instance_effect url="#e"/></material></library_materials>
    <library_geometries><geometry id="g"><mesh>${source("p", corners(size).flat().join(" "), "X Y Z")}<vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
      <triangles count="4" material="m"><input semantic="VERTEX" source="#v" offset="0"/><p>${sides.join(" ")}</p></triangles></mesh></geometry></library_geometries>${libraries}
    <library_visual_scenes><visual_scene id="w">${nodes}</visual_scene></library_visual_scenes><scene><instance_visual_scene url="#w"/></scene></COLLADA>`;
}
const said = async (a, b, name = "tip.dae") => {
  const { report } = await compare(file(name, a), file(name, b));
  return [report.changes.map((c) => c.category), (report.remarks ?? []).map((r) => r.text)];
};

test("a DAE with textures is compared by its shape, and no image is fetched", async () => {
  const told = "At least one DAE file has textures. Its colors and textures were not compared.";
  const image = '<library_images><image id="i"><init_from>http://example.com/skin.png</init_from></image></library_images>';
  const { fetch } = globalThis;
  globalThis.fetch = () => assert.fail("nothing is fetched");
  try {
    const plain = dae();
    for (const diffuse of ['<texture texture="t" texcoord="UV"/>', '<texture texture="t" texcoord="UV"><extra><technique profile="MAYA"/></extra></texture>']) {
      const painted = dae({ libraries: image, diffuse });
      assert.deepEqual(await said(painted, painted), [[], [told]]);
      assert.deepEqual(await said(plain, painted), [[], [told]]); // and no color is called new
      assert.deepEqual(await said(painted, dae({ size: 12, libraries: image, diffuse })), [["geometry_modified"], [told]]);
    }
    // Bumps are a texture too, and the only one here.
    const bumps = dae({ libraries: image }).replace("</phong>", '</phong><extra><technique profile="FCOLLADA"><bump><texture texture="t" texcoord="UV"/></bump></technique></extra>');
    assert.deepEqual(await said(plain, bumps), [[], [told]]);
    // An image that nothing uses is no texture.
    assert.deepEqual(await said(dae(), dae({ libraries: image })), [[], []]);
    assert.deepEqual((await said(dae(), dae({ diffuse: "<color>0 1 0 1</color>", libraries: image })))[0], ["metadata_changed"]);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("a DAE without a header is read in the units and with the axis of the standard", async () => {
  const read = async (asset) => box((await model(file("tip.dae", dae({ asset })), "mm")).parts[0]);
  assert.deepEqual(await read(""), await read('<asset><unit meter="1"/><up_axis>Y_UP</up_axis></asset>'));
  assert.deepEqual(await read(""), [0, 9000, 0, 9000, 0, 9000]);
});

// A glTF with the corners above, and with more numbers after them for bones
function gltf(change = () => {}, ...more) {
  const lists = [corners(0.009).flat(), ...more].map((list) => new Float32Array(list)), index = new Uint16Array(sides);
  const data = Buffer.concat([...lists, index].map((list) => Buffer.from(list.buffer)));
  let at = 0;
  const bufferViews = [...lists, index].map(({ byteLength }) => ({ buffer: 0, byteOffset: (at += byteLength) - byteLength, byteLength }));
  const accessors = [...lists.map((list, i) => ({ bufferView: i, componentType: 5126, count: i ? list.length : 4, type: i ? "SCALAR" : "VEC3" })), { bufferView: lists.length, componentType: 5123, count: 12, type: "SCALAR" }];
  const json = { asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "tip", mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: lists.length }] }],
    accessors, bufferViews, buffers: [{ byteLength: data.length, uri: "data:application/octet-stream;base64," + data.toString("base64") }] };
  change(json);
  return JSON.stringify(json);
}

test("extensions that scatter light in a material leave the shape alone", async () => {
  for (const name of ["KHR_materials_scatter", "KHR_materials_volume_scatter"])
    assert.deepEqual(await said(gltf(), gltf((json) => { json.extensionsUsed = [name]; json.materials = [{ extensions: { [name]: {} } }]; json.meshes[0].primitives[0].material = 0; }), "tip.gltf"), [[], []]);
});
