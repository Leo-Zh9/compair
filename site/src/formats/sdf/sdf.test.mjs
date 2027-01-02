import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../compare.ts";
import { Unsupported } from "../unsupported.ts";

const file = (text, name = "arm.sdf") => ({ name, bytes: new TextEncoder().encode(text) });
const noCad = () => assert.fail("SDF needs no CAD kernel");
const report = async (a, b) => (await compare(file(a), file(b), noCad)).report;
const run = async (a, b) => (await report(a, b)).changes.map((c) => [c.name, c.field ?? c.category, c.before, c.after]);
const edit = (text, ...pairs) => pairs.reduce((t, [from, to]) => {
  assert.ok(t.includes(from), from);
  return t.replace(from, to);
}, text);

const arm = `<?xml version="1.0"?>
<sdf version="1.9"><model name="arm">
  <link name="base"><pose>0 0 1 0 0 1.5707963267948966</pose>
    <inertial><mass>2</mass><inertia><ixx>0.1</ixx><iyy>0.1</iyy><izz>0.1</izz></inertia></inertial>
    <collision name="hull"><geometry><box><size>1 2 3</size></box></geometry><surface><friction><ode><mu>1</mu></ode></friction></surface></collision>
    <visual name="look"><geometry><mesh><uri>base.stl</uri></mesh></geometry></visual></link>
  <link name="tip"><pose relative_to="elbow"/>
    <visual name="ball"><pose>0 0 0.5 0 0 0</pose><geometry><sphere><radius>0.1</radius></sphere></geometry></visual></link>
  <joint name="elbow" type="revolute"><pose relative_to="base">1 0 0 0 0 0</pose><parent>base</parent><child>tip</child>
    <axis><xyz>1 0 0</xyz><limit><lower>-1</lower><upper>1</upper></limit></axis></joint>
  <plugin name="drive" filename="drive.so"><gain>1</gain></plugin>
</model></sdf>`;

test("an SDF lists the value that was edited, and no other", async () => {
  // Other spaces, quotes, decimals, and defaults that are written or not
  const again = edit(arm, ['name="arm"', "name = 'arm'"], ["<mass>2</mass>", "<pose/>\n<mass> 2.000 </mass>"], ["<size>1 2 3<", "<size>\n1.0 2e0  3<"],
    ["<lower>-1<", "<effort>-1</effort><velocity>inf</velocity><lower>-1.0<"], ["<uri>base.stl</uri>", "<uri>base.stl</uri><scale>1 1 1</scale>"],
    ["<sdf", "<!-- gz sim -r --headless --><sdf"]); // Gazebo reads such a comment, which XML forbids
  const same = await report(arm, again);
  assert.deepEqual([same.changes, same.remarks.map((r) => r.differs)], [[], [false]]);
  for (const [from, to, name, field, before, after] of [
    ["<upper>1<", "<upper>1.001<", "elbow", "limit upper (rad)", "1", "1.001"],
    ["<mass>2<", "<mass>2.00001<", "base", "mass (kg)", "2", "2.00001"],
    ["<size>1 2 3<", "<size>1 2 3.1<", "base", "collision geometry box size (m)", "1 2 3", "1 2 3.1"],
    ["base.stl", "new.stl", "base", "visual geometry mesh uri", "base.stl", "new.stl"],
    ["<xyz>1 0 0<", "<xyz>0 1 0<", "elbow", "axis xyz", "1 0 0", "0 1 0"],
    // The tip stands on the elbow and the elbow on the base, but only the base was moved.
    ["<pose>0 0 1 ", "<pose>0 0 2 ", "base", "pose xyz (m)", "0 0 1", "0 0 2"],
    ['name="arm"', 'name="leg"', "leg", "name", "arm", "leg"],
    ['version="1.9"', 'version="1.10"', "arm", "SDF version", "1.9", "1.10"],
  ]) assert.deepEqual(await run(arm, edit(arm, [from, to])), [[name, field, before, after]]);
  // Two new joints can stand for one old joint. Only one of them has a new name.
  const [joint] = /<joint[^]*<\/joint>/.exec(arm);
  const pin = (name) => joint.replace("elbow", name);
  const fixed = edit(arm, ['relative_to="elbow"', ""]);
  assert.deepEqual(await run(fixed, edit(fixed, [joint, pin("a") + pin("b")])), [["a", "name", "elbow", "a"], ["b", "added", undefined, undefined]]);
});

test("an SDF pose in another frame or notation is the same pose", async () => {
  const world = [['<pose relative_to="elbow"/>', "<pose>0 1 1 0 0 1.5707963267948966</pose>"]];
  for (const pairs of [
    world,
    [['<pose relative_to="base">1 0 0 0 0 0<', "<pose>0 0 0 0 0 0<"], ...world],
    [["<pose>0 0 1 0 0 1.5707963267948966<", '<pose degrees="true">0 0 1 0 0 90<']],
    [["<pose>0 0 1 0 0 1.5707963267948966<", '<pose rotation_format="quat_xyzw" relative_to="__model__">0 0 1 0 0 0.7071067811865476 0.7071067811865476<']],
    [["<pose>0 0 0.5 ", '<pose relative_to="base">1 0 0.5 ']],
    [["<xyz>1 0 0<", '<xyz expressed_in="__model__">0 1 0<']],
  ]) assert.deepEqual(await run(arm, edit(arm, ...pairs)), [], JSON.stringify(pairs));
  // In the new frame it stands elsewhere.
  assert.deepEqual(await run(arm, edit(arm, ["<pose>0 0 0.5 ", '<pose relative_to="base">0 0 0.5 '])),
    [["tip", "visual pose relative_to", undefined, "base"]]);
  // Two poses that swap their frames and move: each one alone still looks right in its old frame.
  const two = (a, b) => `<sdf version="1.9"><model name="m"><link name="a">${a}</link><link name="b">${b}</link></model></sdf>`;
  const x = (at, frame = "") => `<pose${frame && ` relative_to="${frame}"`}>${at} 0 0 0 0 0</pose>`;
  assert.deepEqual((await run(two(x(1), x(1, "a")), two(x(-1, "b"), x(5)))).map(([name]) => name), ["a", "a", "b", "b"]);
  // Close to a right angle, a quaternion keeps its small turns.
  const quat = (turn) => two(`<pose rotation_format="quat_xyzw">0 0 0 ${turn}</pose>`, "");
  assert.notDeepEqual(await run(quat("0 0.70710678 0 0.70710678"), quat("0.0001 0.70710678 0.0001 0.70710678")), []);
  // Up to version 1.4 an axis is in the frame of the model.
  const old = two("", "<pose>0 0 0 0 0 1.5707963267948966</pose>").replace("</model>", '<joint name="j" type="revolute"><parent>a</parent><child>b</child><axis><xyz>1 0 0</xyz></axis></joint></model>');
  const axis = (version, from = "", to = "") => old.replace("1.9", version).replace(from, to);
  assert.deepEqual(await run(axis("1.4"), axis("1.5", "</xyz>", "</xyz><use_parent_model_frame>1</use_parent_model_frame>")), [["m", "SDF version", "1.4", "1.5"]]);
  assert.deepEqual((await run(axis("1.4"), axis("1.5"))).map(([name]) => name), ["m", "j"]);
});

test("nested models in an SDF keep their places", async () => {
  const nest = (pose, link) => `<sdf version="1.9"><world name="w"><model name="car"><link name="body"/>
    <model name="hand"${pose}<link name="palm">${link}</link></model>
    <joint name="grip" type="fixed"><parent>body</parent><child>hand::palm</child></joint></model></world></sdf>`;
  const plain = nest("><pose>0 0 2 0 0 0</pose>", "<pose>0 0 1 0 0 0</pose>");
  // The same place, given for the palm inside the hand
  assert.deepEqual(await run(plain, nest(' placement_frame="palm"><pose>0 0 3 0 0 0</pose>', "<pose>0 0 1 0 0 0</pose>")), [["car::hand", "placement_frame", undefined, "palm"]]);
  assert.deepEqual(await run(plain, nest("><pose>0 0 2 0 0 0</pose>", "<pose>0 0 1.5 0 0 0</pose>")), [["car::hand::palm", "pose xyz (m)", "0 0 1", "0 0 1.5"]]);
});

test("a model that moved shows its links in color, and nothing else", async () => {
  const link = (name, x = 0) => `<link name="${name}"><pose>${x} 0 0 0 0 0</pose><visual name="v"><geometry><box><size>1 1 1</size></box></geometry></visual></link>`;
  const model = (name, x, inside) => `<model name="${name}"><pose>${x} 0 0 0 0 0</pose>${inside}</model>`;
  const world = (...models) => `<sdf version="1.9"><world name="w">${models.join("")}</world></sdf>`;
  const shown = async (a, b) => {
    const { report, scene } = await compare(file(a), file(b), noCad), names = (side, list) => list.map((i) => scene[side][i].name);
    return [["base", "head"].map((side) => scene[side].filter((o) => o.s).map((o) => `${o.name} ${o.s}`)), report.changes.map((c) => [c.name, c.field ?? c.category, names("base", c.occ.base), names("head", c.occ.head)])];
  };
  const old = world(model("tower", 0, link("foot") + model("lamp", 2, link("bulb"))), model("tree", 9, link("trunk"))), changed = (...names) => names.map((name) => name + " property_changed");
  const parts = ["tower", "tower::foot", "tower::lamp::bulb"], lamp = ["tower::lamp", "tower::lamp::bulb"];
  // Also the links of a model inside it, but not the other model
  assert.deepEqual(await shown(old, edit(old, ['"tower"><pose>0', '"tower"><pose>3'])), [[changed(...parts), changed(...parts)], [["tower", "pose xyz (m)", parts, parts]]]);
  assert.deepEqual(await shown(old, edit(old, ['"lamp"><pose>2', '"lamp"><pose>3'])), [[changed(...lamp), changed(...lamp)], [["tower::lamp", "pose xyz (m)", lamp, lamp]]]);
  // A link with an edit of its own has its own row too. One that only one file has is no part of the move.
  const both = await shown(old, world(model("tower", 3, link("foot", 1) + link("new") + model("lamp", 2, "")), model("tree", 9, link("trunk"))));
  assert.deepEqual(both[1], [["tower", "pose xyz (m)", ["tower", "tower::foot"], ["tower", "tower::foot"]], ["tower::foot", "pose xyz (m)", ["tower::foot"], ["tower::foot"]], ["tower::lamp::bulb", "removed", ["tower::lamp::bulb"], []], ["tower::new", "added", [], ["tower::new"]]]);
  // Another placement frame moves the links only when the pose does not make up for it.
  const pair = (x, frame = "") => world(model("a", x, link("l") + link("m", 3)).replace('name="a"', 'name="a"' + frame)), on = ' placement_frame="m"';
  assert.deepEqual((await shown(pair(0), pair(3, on)))[1], [["a", "placement_frame", ["a"], ["a"]]]);
  assert.deepEqual((await shown(pair(0), pair(0, on)))[1], [["a", "placement_frame", ["a", "a::l", "a::m"], ["a", "a::l", "a::m"]]]);
  // Another name moves nothing.
  const [, [named]] = await shown(arm, edit(arm, ['name="arm"', 'name="leg"']));
  assert.deepEqual(named, ["leg", "name", ["arm"], ["leg"]]);
});

test("an include in an SDF is one item, and its file stays closed", async () => {
  const world = (...includes) => `<sdf version="1.9"><world name="w">${includes.map((i) => `<include>${i}</include>`).join("")}</world></sdf>`;
  const sun = "<uri>model://sun</uri>", mug = "<uri>https://fuel.gazebosim.org/1.0/someone/models/Mug/2</uri>", table = "<uri>model://table</uri><name>desk</name><pose>1 0 0 0 0 0</pose>";
  const old = world(sun, mug, table), same = await report(old, world(table, sun, mug));
  assert.deepEqual(same.changes, []);
  assert.deepEqual(same.remarks, [{ kind: "not_compared", text: "Included files were not opened, so changes inside them are not shown.", differs: false }]);
  const origin = "An include without a pose in this file is drawn at the origin.";
  assert.ok(same.notes.includes(origin) && !(await report(world(table), world(table))).notes.includes(origin));
  assert.deepEqual(await run(old, world(sun, mug, table.replace("1 0 0", "1 2 0"))), [["desk", "pose xyz (m)", "1 0 0", "1 2 0"]]);
  assert.deepEqual(await run(old, world(sun, mug, table.replace("//table", "//bench"))), [["desk", "include uri", "model://table", "model://bench"]]);
  assert.deepEqual(await run(old, world(sun, table)), [["Mug", "removed", undefined, undefined]]);
  assert.deepEqual(await run(old, world(sun, mug, mug, table)), [["Mug", "added", undefined, undefined]]);
  // Without a pose here it has the one in its file, which nobody knows. The same for the name.
  assert.deepEqual(await run(old, world(sun + "<pose>0 0 0 0 0 0</pose>", mug, table)), [["sun", "pose from", "the included file", "this file"]]);
  assert.deepEqual(await run(old, world(sun + "<name>sun</name>", mug, table)), [["sun", "name from", "the included file", "this file"]]);
  assert.deepEqual(await run(world(sun), world(sun, sun + "<name>sun</name>")), [["sun", "added", undefined, undefined]]);
  // Two without a name are told apart by what they say.
  const at = (x) => `<uri>model://cone</uri><pose>${x} 0 0 0 0 0</pose>`;
  assert.deepEqual(await run(world(at(1), at(2)), world(at(2), at(1))), []);
  assert.deepEqual(await run(world(at(1), at(2)), world(at(2))), [["cone", "removed", undefined, undefined]]);
  assert.deepEqual(await run(world(at(1), at(2)), world(at(1), at(3))), [["cone", "pose xyz (m)", "2 0 0", "3 0 0"]]);
  // What else an include says is only counted.
  const { changes, remarks } = await report(old, world(sun, mug, table + "<static>true</static>"));
  assert.deepEqual([changes, remarks.map((r) => r.differs)], [[], [true, false]]);
  // A part of this file can stand on the included model itself.
  const on = (x) => edit(arm, ["<link", `<include><name>hand</name><uri>model://hand</uri><pose>${x} 0 0 0 0 0</pose></include><link`], ['relative_to="elbow"', 'relative_to="hand"']);
  assert.deepEqual(await run(on(1), on(3)), [["hand", "pose xyz (m)", "1 0 0", "3 0 0"]]);
});

test("a joint that leads to an included model is compared, but not drawn", async () => {
  const hand = ["<link", "<include><name>hand</name><uri>model://hand</uri></include><link"], said = "Joints to parts that are not in this file are compared, but not drawn.";
  const held = edit(arm, hand, ["<parent>base<", "<parent>hand::palm<"]);
  const { report: same, scene } = await compare(file(held), file(held), noCad);
  assert.deepEqual([same.changes, same.notes.includes(said), scene.head.map((o) => o.name).sort()], [[], true, ["arm", "base", "hand", "tip"]]);
  assert.ok(!(await report(edit(arm, hand), edit(arm, hand))).notes.includes(said));
  // The included part is the child, so the place of the joint is not known either. Then its numbers are compared as they are written.
  const held2 = edit(arm, hand, ["</model>", '<joint name="grip" type="revolute"><pose>1 0 0 0 0 0</pose><parent>tip</parent><child>hand::palm</child><axis><xyz>0 0 1</xyz></axis></joint></model>']);
  const grip = held2.slice(held2.indexOf('<joint name="grip"')), other = (from, to) => held2.replace(grip, edit(grip, [from, to]));
  for (const [from, to, field, before, after] of [
    ["<pose>1 0 0", "<pose>2 0 0", "pose xyz (m)", "1 0 0", "2 0 0"], ["<xyz>0 0 1", "<xyz>0 1 0", "axis xyz", "0 0 1", "0 1 0"],
    ["hand::palm", "hand::wrist", "child link", "hand::palm", "hand::wrist"], ['type="revolute"', 'type="continuous"', "type", "revolute", "continuous"],
  ]) assert.deepEqual(await run(held2, other(from, to)), [["grip", field, before, after]]);
  assert.deepEqual(await run(edit(arm, hand), held2), [["grip", "added", undefined, undefined]]);
  // The same place in other words is no change, also when nobody knows the place.
  for (const [from, to] of [["<pose>1 0 0", '<pose relative_to="hand::palm">1 0 0'], ["<xyz>0 0 1", '<xyz expressed_in="grip">0 0 1']]) assert.deepEqual(await run(held2, other(from, to)), [], to);
  assert.deepEqual(await run(other("<pose>1 0 0 0 0 0", "<pose>1 0 0 0 0 3.14159265359"), other("<pose>1 0 0 0 0 0", "<pose>1 0 0 0 0 -3.14159265359")), []);
  assert.deepEqual(await run(held2, other("<pose>1 0 0", '<pose relative_to="hand::thumb">1 0 0')), [["grip", "pose relative_to", undefined, "hand::thumb"]]);
  // A name that is nowhere is a fault, not a part of the include.
  for (const wrong of [["hand::palm", "hnad::palm"], ["<parent>tip", "<parent>tpi"], ["<pose>", '<pose relative_to="wrist">'], ["<xyz>", '<xyz expressed_in="wrist">']])
    await assert.rejects(run(held2, other(...wrong)), { message: "The file has a pose that cannot be worked out. Correct the file or export it again." }, wrong[1]);
  // In a merged model the part has no name before it.
  const merged = edit(arm, ["<link", '<include merge="true"><uri>model://hand</uri></include><link'], ["<parent>base<", "<parent>palm<"]);
  assert.deepEqual(await run(merged, edit(merged, ["<upper>1<", "<upper>2<"])), [["elbow", "limit upper (rad)", "1", "2"]]);
});

test("an SDF with its XML declaration after a comment is read, other XML faults are refused", async () => {
  const first = '<?xml version="1.0"?>';
  assert.ok(arm.startsWith(first));
  const body = arm.slice(first.length), late = "<!-- an arm -->\n" + first + body, heavier = ["<mass>2", "<mass>3"];
  assert.deepEqual(await run(arm, late), []);
  assert.equal((await run(late, edit(late, heavier))).length, 1);
  assert.deepEqual(await run(arm, "<!-- " + first + " -->" + body), []);
  for (const broken of [body.replace("<link", first + "<link"), "<!-- an arm " + first + body, "<!-- an arm --><?xml version" + body, "an arm" + late, late.replace("</model>", "")])
    await assert.rejects(report(arm, broken), { message: /^(This SDF file cannot be read|Only SDF files)/ }, broken.slice(0, 60));
});

test("what an SDF comparison leaves out is said", async () => {
  for (const [from, to, said] of [
    ["<gain>1<", "<gain>2<", "The plugins differ."],
    ["<mu>1<", "<mu>2<", "The contact settings differ."],
    ["</geometry></visual></link>\n  <link", '</geometry></visual><sensor name="s" type="imu"/></link>\n  <link', "The sensors differ."],
    ['<link name="tip">', '<link name="tip" new="1">', "The other robot elements differ."],
    ["<mass>2</mass>", "<mass>2</mass><mass>3</mass>", "The other robot elements differ."],
  ]) {
    const { changes, remarks } = await report(arm, edit(arm, [from, to]));
    assert.deepEqual(changes, []);
    assert.ok(remarks[0].differs && remarks[0].text.endsWith(said), remarks[0].text);
  }
});

test("a number written in another way is no difference in what is only counted", async () => {
  const robot = (number) => `<robot name="r"><link name="base"/><transmission name="t"><actuator name="a"><ratio>${number}</ratio></actuator></transmission>
    <gazebo reference="base"><sensor name="s" rate="${number}" pose="0 0 ${number}"/></gazebo></robot>`;
  const same = async (a, b, name) => (await compare(file(a, name), file(b, name), noCad)).report.remarks?.[0]?.differs ?? false;
  for (const [number, other, differs] of [["0.1", "1.0e-1", false], ["0.1", "0.2", true], ["-0", "0", false], ["01", "1", true]]) {
    assert.equal(await same(robot(number), robot(other), "arm.urdf"), differs, number);
    assert.equal(await same(edit(arm, ["<gain>1<", `<gain>${number}<`]), edit(arm, ["<gain>1<", `<gain>${other}<`]), "arm.sdf"), differs, number);
  }
});

test("an SDF that cannot be compared in full is refused", async () => {
  const refuses = async (text, message, name) => assert.rejects(compare(file(arm), file(text, name), noCad), (error) => {
    assert.deepEqual([error.constructor, error.message], [Unsupported, message]);
    return true;
  });
  const unplaced = "The file has a pose that cannot be worked out. Correct the file or export it again.";
  // What stands on a part of an included model has no known place.
  const closed = "A part depends on an included file. Expand this file with gz sdf -p before comparing.", hand = ["<link", "<include><uri>model://hand</uri></include><link"];
  for (const more of [['relative_to="elbow"', 'relative_to="hand::palm"'], ["</uri></include>", "</uri><placement_frame>palm</placement_frame></include>"],
    ['relative_to="elbow"', 'relative_to="hand"'], // its pose and its name are in the other file
    [["</uri></include>", "</uri><name>hand</name></include>"], ['relative_to="elbow"', 'relative_to="hand"']],
    [["</uri></include>", "</uri><name>hand</name><pose>1 0 0 0 0 0</pose></include>"], ["<include>", '<include merge="true">'], ['relative_to="elbow"', 'relative_to="hand"']]]) await refuses(edit(arm, hand, ...(Array.isArray(more[0]) ? more : [more])), closed);
  for (const template of [["<mass>2", "<mass>${m}"], ["<mass>2", "<mass><%= m %>"], ["<link", "{% if a < b %}<link"], ["base.stl", "$(find arm)/base.stl"]])
    await refuses(edit(arm, template), "Expand the template to plain SDF before comparing.");
  await refuses(edit(arm, ["?>", "?><!DOCTYPE sdf>"]), "This is not a robot description, or it has a DOCTYPE. Export it again without one.");
  for (const pose of [['relative_to="elbow"', 'relative_to="wrist"'], ['relative_to="base"', 'relative_to="tip"'], ["0 0 1 0 0 1.5", "0 0 1 0 0 0 1.5"],
    ['<pose relative_to="base"', '<pose rotation_format="axis"'], ["<parent>base<", "<parent>bass<"]])
    await refuses(edit(arm, pose), unplaced);
  await refuses(edit(arm, ['version="1.9"', 'version="2.0"']), "Only SDFormat versions 1.3 to 1.12 can be compared.");
  await refuses("aspirin\n  tool\n\n 21 21  0\nM  END\n$$$$\n", "Only SDF files of Gazebo can be compared."); // molecules have the same extension
  await refuses(edit(arm, ["<model", '<world name="w"><model'], ["</model>", "</model></world>"]), "Compare a world with a world, or a model with a model.");
  await refuses('<robot name="r"><link name="base"/></robot>', "An SDF file can only be compared with another SDF file.", "arm.urdf");
  // A parameter of a plugin is no template.
  assert.deepEqual(await run(edit(arm, ["<gain>1", "<gain>$(find arm)"]), edit(arm, ["<gain>1", "<gain>$(find arm)"])), []);
});

test("a world from which the last model was taken is compared, two without one are not", async () => {
  const world = (inside) => `<sdf version="1.9"><world name="w">${inside}</world></sdf>`, mug = world("<include><name>mug</name><uri>model://mug</uri></include>");
  const [removed, ...others] = await run(mug, world(""));
  assert.deepEqual([removed.slice(0, 2), others], [["mug", "removed"], []]);
  await assert.rejects(report(world(""), world("")), { message: "There is no model in these SDF files." });
});
