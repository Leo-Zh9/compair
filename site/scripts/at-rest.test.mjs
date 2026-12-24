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
  for (const asset of ["", "<asset/>", "<asset><up_axis>Y_UP</up_axis></asset>", '<asset><unit name=""/></asset>', '<asset/><extra><unit meter="0.001"/></extra>'])
    assert.deepEqual(await said(dae({ asset }), dae({ asset })), [[], ["At least one DAE file does not name its unit. It was read in meters."]], asset);
  const sizeless = dae({ asset: '<asset><unit name="millimeter"/></asset>' });
  assert.deepEqual(await said(sizeless, sizeless), [[], ["At least one DAE file names a unit but not its size. It was read in meters."]]);
  for (const asset of ['<asset><unit name="inch" meter="0.0254"/></asset>', '<asset><unit name="meter"/></asset>', "<asset>\n<created/><unit\n meter = '1'></unit></asset>"])
    assert.deepEqual(await said(dae({ asset }), dae({ asset })), [[], []], asset);
});

// A glTF with the corners above, and with four more numbers for each in every other list
function gltf(change = () => {}, ...more) {
  const lists = [corners(0.009).flat(), ...more].map((list) => Array.isArray(list) ? new Float32Array(list) : list), index = new Uint16Array(sides);
  const data = Buffer.concat([...lists, index].map((list) => Buffer.from(list.buffer)));
  let at = 0;
  const bufferViews = [...lists, index].map(({ byteLength }) => ({ buffer: 0, byteOffset: (at += byteLength) - byteLength, byteLength }));
  const accessors = [...lists.map((list, i) => ({ bufferView: i, componentType: list instanceof Uint16Array ? 5123 : 5126, count: 4, type: i ? "VEC4" : "VEC3" })), { bufferView: lists.length, componentType: 5123, count: 12, type: "SCALAR" }];
  const json = { asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "tip", mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: lists.length }] }],
    accessors, bufferViews, buffers: [{ byteLength: data.length, uri: "data:application/octet-stream;base64," + data.toString("base64") }] };
  change(json);
  return JSON.stringify(json);
}

test("extensions that scatter light in a material leave the shape alone", async () => {
  for (const name of ["KHR_materials_scatter", "KHR_materials_volume_scatter"])
    assert.deepEqual(await said(gltf(), gltf((json) => { json.extensionsUsed = [name]; json.materials = [{ extensions: { [name]: {} } }]; json.meshes[0].primitives[0].material = 0; }), "tip.gltf"), [[], []]);
});

const atRest = "At least one model has bones or animations. It was compared at rest, and its movement was left out.";
const tooMany = { message: "Export the model with at most four bones for each corner." };

// The first bone is 10 to the right, the second one 20 up. The last corner hangs on both.
const joints = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]), weights = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0];
const posed = [5, 19, 0, 10, 0, 9];
const figure = (up = 0.02, change = () => {}) => gltf((json) => {
  json.nodes = [{ name: "tip", mesh: 0, skin: 0, translation: [5, 5, 5] }, { translation: [0.01, 0, 0] }, { translation: [0, up, 0] }]; // the place of the mesh itself does not count
  json.scenes[0].nodes = [0, 1, 2];
  json.skins = [{ joints: [1, 2] }];
  Object.assign(json.meshes[0].primitives[0].attributes, { JOINTS_0: 1, WEIGHTS_0: 2 });
  change(json);
}, joints, weights);

test("a glTF with bones is compared at rest", async () => {
  const { parts } = await model(file("tip.gltf", figure()), "mm");
  assert.deepEqual([parts.length, parts[0].name, box(parts[0])], [1, "tip", posed]);
  assert.deepEqual(await said(figure(), figure(), "tip.gltf"), [[], [atRest]]);
  assert.deepEqual(await said(figure(), figure(0.06), "tip.gltf"), [["geometry_modified"], [atRest]]);
  await assert.rejects(model(file("tip.gltf", figure(0.02, (json) => { json.skins[0].joints = [1]; })), "mm"), /^Error: Export the model without bones\. Some/);
  const more = figure(0.02, (json) => Object.assign(json.meshes[0].primitives[0].attributes, { JOINTS_1: 1, WEIGHTS_1: 2 }));
  await assert.rejects(compare(file("tip.gltf", figure()), file("tip.gltf", more)), tooMany);
});

test("a glTF with an animation is compared where its nodes stand", async () => {
  const moving = (x) => gltf((json) => {
    json.nodes[0].translation = [x, 0, 0];
    json.accessors[1] = { ...json.accessors[1], count: 2, type: "SCALAR" };
    json.accessors[2] = { ...json.accessors[2], count: 2, type: "VEC3" };
    json.animations = [{ channels: [{ sampler: 0, target: { node: 0, path: "translation" } }], samplers: [{ input: 1, output: 2 }] }];
  }, [0, 1], [7, 7, 7, 8, 8, 8]);
  const still = gltf((json) => { json.nodes[0].translation = [0.001, 0, 0]; });
  assert.deepEqual(box((await model(file("tip.gltf", moving(0.001)), "mm")).parts[0]), [1, 10, 0, 9, 0, 9]);
  assert.deepEqual(await said(still, moving(0.001), "tip.gltf"), [[], [atRest]]);
  assert.deepEqual(await said(still, moving(0.05), "tip.gltf"), [["position_modified"], [atRest]]);
});

test("a DAE with bones or an animation is compared at rest", async () => {
  const one = "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1";
  const nodes = '<node id="a" sid="a" type="JOINT"><translate>10 0 0</translate></node><node id="b" sid="b" type="JOINT"><translate>0 20 0</translate></node><node id="n" name="tip"><instance_controller url="#k"><skeleton>#a</skeleton><skeleton>#b</skeleton></instance_controller></node>';
  const skin = (counts, list) => `<library_controllers><controller id="k"><skin source="#g"><bind_shape_matrix>${one}</bind_shape_matrix>${source("j", "a b", "JOINT", "Name_array")}${source("i", `${one} ${one}`, "A B C D E F G H I J K L M N O P")}${source("w", "1 0.5 0.2", "WEIGHT")}
    <joints><input semantic="JOINT" source="#j"/><input semantic="INV_BIND_MATRIX" source="#i"/></joints><vertex_weights count="4"><input semantic="JOINT" source="#j" offset="0"/><input semantic="WEIGHT" source="#w" offset="1"/><vcount>${counts}</vcount><v>${list}</v></vertex_weights></skin></controller></library_controllers>`;
  const boned = dae({ nodes, libraries: skin("1 1 1 2", "0 0 0 0 0 0 0 1 1 1") });
  assert.deepEqual((await model(file("tip.dae", boned), "mm")).parts.map(box), [posed]);
  assert.deepEqual(await said(boned, boned), [[], [atRest]]);
  await assert.rejects(model(file("tip.dae", dae({ nodes, libraries: skin("1 1 1 5", "0 0 0 0 0 0 0 2 1 2 0 2 1 2 0 2") })), "mm"), tooMany);
  // A bone that the loader does not find would only move the corners somewhere else.
  const lost = { message: "Export the model without bones. Some of its bones cannot be found." };
  for (const [part, other] of [['sid="b"', ""], ['sid="a"', ""], ['type="JOINT"><translate>0 20', "><translate>0 20"], ["<skeleton>#b</skeleton>", ""], [/<skeleton>#.<\/skeleton>/g, ""],
    [/Name_array/g, "IDREF_array"], ["0 1 1 1</v>", "0 1 -1 1</v>"], ["0 1 1 1</v>", "0 1 2 1</v>"], ["0 0 0 0 0 0 0 1 1 1</v>", "-1 0 0 0 0 0 0 1 1 1</v>"]]) {
    const text = boned.replace(part, other);
    assert.notEqual(text, boned);
    await assert.rejects(model(file("tip.dae", text), "mm"), lost, String(part));
  }
  await assert.rejects(model(file("tip.dae", dae({ libraries: '<library_controllers><controller id="k"><morph source="#g"/></controller></library_controllers>' })), "mm"), /without morph targets/);
  const animation = `<library_animations><animation>${source("t", "0 1", "TIME")}${source("o", "5 8", "X")}<sampler id="q"><input semantic="INPUT" source="#t"/><input semantic="OUTPUT" source="#o"/></sampler><channel source="#q" target="n/x.X"/></animation></library_animations>`;
  assert.deepEqual(await said(dae(), dae({ libraries: animation })), [[], [atRest]]);
});
