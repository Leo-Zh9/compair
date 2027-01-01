import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../src/formats/compare.ts";
import { Unsupported } from "../src/formats/unsupported.ts";

const file = (text, name = "arm.xml") => ({ name, bytes: new TextEncoder().encode(text) });
const noCad = () => assert.fail("MJCF needs no CAD kernel");
const report = async (a, b) => (await compare(file(a), file(b), noCad)).report;
const run = async (a, b) => (await report(a, b)).changes.map((c) => [c.name, c.field ?? c.category, c.before, c.after]);
const edit = (text, ...pairs) => pairs.reduce((t, [from, to]) => {
  assert.ok(t.includes(from), from);
  return t.replace(from, to);
}, text);

const arm = `<?xml version="1.0"?>
<!-- An arm --><mujoco model="arm">
  <compiler angle="radian" meshdir="assets/"/>
  <default><geom friction="0.6"/><joint damping="1"/>
    <default class="look"><geom type="mesh" contype="0" conaffinity="0" group="2"/></default>
    <default class="hull"><geom type="capsule" size="0.02 0.3" group="3"/><default class="thick"><geom size="0.05"/></default></default></default>
  <asset><mesh name="base" file="base.stl"/><mesh file="tip.v2.stl"/></asset>
  <worldbody><light pos="0 0 3"/><geom name="floor" type="plane" size="0 0 0.05"/>
    <body name="base" pos="0 0 1" quat="0.7071067811865476 0 0 0.7071067811865476" childclass="hull">
      <inertial pos="0 0 0" mass="2" diaginertia="0.1 0.1 0.1"/><freejoint/>
      <geom class="look" mesh="base"/><geom class="thick"/><geom name="lid" type="box" size="0.1 0.2 0.3" group="0"/>
      <site name="imu" pos="0 0 0.1"/>
      <body name="tip" pos="1 0 0">
        <joint name="elbow" axis="0 1 0" range="-1 1"/><joint name="wrist" type="slide" range="0 0.1"/>
        <geom class="look" mesh="tip.v2"/><geom fromto="0 0 0 0 0 1"/></body></body></worldbody>
  <actuator><motor name="drive" joint="elbow" gear="2"/></actuator>
</mujoco>`;

test("a MuJoCo model lists the value that was edited, and no other", async () => {
  const again = edit(arm, ['mass="2" diaginertia="0.1 0.1 0.1"', 'diaginertia=".1 1e-1 0.10" mass="2.0"'], ["assets/", "./assets"],
    ['<geom class="look" mesh="base"/><geom class="thick"/>', '<geom class="thick"/><geom mesh="base" class="look"/>'], ['range="-1 1"', 'limited="true" range="-1 1"']);
  const same = await report(arm, again);
  assert.deepEqual([same.changes, same.remarks.map((r) => r.differs)], [[], [false]]);
  for (const [from, to, name, field, before, after] of [
    ['range="-1 1"', 'range="-1 1.001"', "elbow", "limit upper (rad)", "1", "1.001"],
    ['axis="0 1 0"', 'axis="1 0 0"', "elbow", "axis xyz", "0 1 0", "1 0 0"],
    ['type="slide"', 'type="slide" damping="3"', "wrist", "damping", "1", "3"],
    ['mass="2"', 'mass="2.00001"', "base", "mass (kg)", "2", "2.00001"],
    ["base.stl", "new.stl", "base", "filename", "base.stl", "new.stl"],
    ['file="tip.v2.stl"', 'file="tip.v2.stl" scale="2 2 2"', "tip.v2", "scale", "1 1 1", "2 2 2"],
    ['size="0.1 0.2 0.3"', 'size="0.1 0.2 0.4"', "base", "geom 3 geometry box half-size (m)", "0.1 0.2 0.3", "0.1 0.2 0.4"],
    // The class only writes the first size. The other one comes from the class around it.
    ['size="0.05"', 'size="0.06"', "base", "collision 2 geometry capsule radius (m)", "0.05", "0.06"],
    // The tip stands on the base, but only the base was moved.
    ['pos="0 0 1"', 'pos="0 0 2"', "base", "pose xyz (m)", "0 0 1", "0 0 2"],
    ['class="thick"/>', 'class="thick" group="0"/>', "base", "collision 2 group", "3", "0"],
    ['pos="0 0 0.1"', 'pos="0 0 0.2"', "base", "site pose xyz (m)", "0 0 0.1", "0 0 0.2"],
    ['model="arm"', 'model="leg"', "leg", "name", "arm", "leg"],
  ]) assert.deepEqual(await run(arm, edit(arm, [from, to])), [[name, field, before, after]]);
  const moved = edit(arm, ['<geom fromto="0 0 0 0 0 1"/>', ""]);
  assert.deepEqual((await run(arm, moved)).filter(([, , , after]) => after !== undefined), []);
  assert.deepEqual(new Set((await run(moved, arm)).map(([name, field]) => name + " " + field.split(" ").slice(0, 2).join(" "))), new Set(["tip collision 2"]));
});

test("a MuJoCo model with the same values in another form has no changes", async () => {
  const quat = 'quat="0.7071067811865476 0 0 0.7071067811865476"';
  for (const pairs of [
    ...['axisangle="0 0 2 1.5707963267948966"', 'euler="0 0 1.5707963267948966"', 'xyaxes="0 2 0 -1 1 0"', 'quat="0.707107 0 0 0.707106"'].map((turn) => [[quat, turn]]),
    [[quat, 'euler="0 0 90"'], ['angle="radian"', 'angle="degree"'], ['range="-1 1"', 'range="-57.29577951308232 57.29577951308232"']],
    [['fromto="0 0 0 0 0 1"', 'pos="0 0 0.5" size="0.02 0.5" zaxis="0 0 -1"']],
    [['<body name="tip" pos="1 0 0">', '<frame pos="1 1 0" euler="0 0 1"><body name="tip" pos="-0.8414709848078965 -0.5403023058681398 0" euler="0 0 -1">'], ["</body></body>", "</body></frame></body>"]],
    [['<default class="thick"><geom size="0.05"/></default>', ""], ['class="thick"', 'size="0.05"']],
  ]) assert.deepEqual(await run(arm, edit(arm, ...pairs)), [], JSON.stringify(pairs));
  const turned = (sequence, euler) => `<mujoco><compiler eulerseq="${sequence}"/><worldbody><body name="a" euler="${euler}"/></worldbody></mujoco>`;
  assert.deepEqual(await run(turned("xyz", "10 20 30"), turned("ZYX", "30 20 10")), []);
  assert.equal((await run(turned("xyz", "10 20 30"), turned("XYZ", "10 20 30"))).length, 1);
});

test("the bodies and joints of a MuJoCo model are paired without their names too", async () => {
  const leg = (x, name = "", inner = "") => `<body${name && ` name="${name}"`} pos="${x} 0 0"><joint axis="0 1 0"/><geom type="sphere" size="0.1"/>${inner}</body>`;
  const model = (...legs) => `<mujoco><worldbody>${legs.join("")}</worldbody></mujoco>`;
  const legs = model(leg(1), leg(2), leg(3));
  assert.deepEqual(await run(legs, model(leg(3), leg(1), leg(2))), []);
  assert.deepEqual(await run(legs, model(leg(2), leg(3))), [["body 1 in world", "removed", undefined, undefined], ["joint 1 in body 1 in world", "removed", undefined, undefined]]);
  assert.deepEqual(await run(legs, model(leg(1), leg(2.5), leg(3))), [["body 2 in world", "pose xyz (m)", "2 0 0", "2.5 0 0"]]);
  assert.deepEqual(await run(model(leg(1, "a", leg(1, "b"))), model(leg(1, "c", leg(1, "b")))), [["c", "name", "a", "c"]]);
  // The same place on another body
  const one = model(leg(1, "a"), leg(2, "b"));
  assert.deepEqual(await run(one, model(leg(1, "a", leg(1, "b")))), [["b", "parent body", "world", "a"]]);
  const mesh = (name) => edit(arm, ['name="base" file', `name="${name}" file`], ['mesh="base"', `mesh="${name}"`]);
  assert.deepEqual(await run(arm, mesh("foot")), [["foot", "name", "base", "foot"]]);
  const [elbow, wrist] = arm.match(/<joint name=[^>]*>/g);
  assert.deepEqual(await run(arm, edit(arm, [elbow + wrist, wrist + elbow])), [["tip", "joint order", "elbow, wrist", "wrist, elbow"]]);
});

test("what a MuJoCo comparison leaves out is said", async () => {
  for (const [from, to, said] of [
    ['gear="2"', 'gear="3"', "The actuators differ."],
    ['friction="0.6"', 'friction="0.7"', "The contact settings differ."],
    ['pos="0 0 3"', 'pos="0 0 4"', "The lights differ."],
    ['<site', '<composite type="cable" count="9"/><site', "The composite objects differ."],
    ['<site', '<replicate count="9"><geom size="1"/></replicate><site', "The replicated groups differ."],
    ['<asset>', '<asset><hfield name="hills" file="hills.png" size="1 1 1 1"/>', "The height fields differ."],
    ['<worldbody>', '<option gravity="0 0 0"/><worldbody>', "The physics settings differ."],
    ['<freejoint/>', '<freejoint align="true"/>', "The other robot elements differ."],
  ]) {
    const { changes, remarks } = await report(arm, edit(arm, [from, to]));
    assert.deepEqual(changes, []);
    assert.ok(remarks[0].differs && remarks[0].text.endsWith(said), remarks[0].text);
  }
});

test("an XML file that cannot be compared in full is refused", async () => {
  const refuses = async (text, message, name) => assert.rejects(compare(file(arm), file(text, name), noCad), (error) => {
    assert.deepEqual([error.constructor, error.message], [Unsupported, message]);
    return true;
  });
  const other = "Only MuJoCo and URDF models can be compared as XML files.";
  for (const text of ['<?xml version="1.0"?><!DOCTYPE plist><plist/>', "<project><mujoco/></project>", "no xml"]) await refuses(text, other);
  await refuses("<mujocoinclude/>", "Choose the whole model. This file is a part that other MuJoCo models include.");
  await refuses(edit(arm, ["<asset>", '<include file="a.xml"/><asset>']), "Expand the includes with the compile tool of MuJoCo before comparing.");
  await refuses(edit(arm, ['mass="2"', 'mass="${m}"']), "Expand the template to plain MJCF before comparing.");
  await refuses(edit(arm, ['class="thick"/>', 'class="thin"/>']), "The model uses a default class that is not in the file.");
  await refuses(edit(arm, ['angle="radian"', 'coordinate="global"']), "Save the model with local coordinates in MuJoCo 2.3.3 before comparing.");
  await refuses("<mujoco><worldbody/></mujoco>", "There is no model in this MuJoCo file.");
  // A URDF can have this extension as well.
  const urdf = (mass) => `<robot name="r"><link name="base"><inertial><mass value="${mass}"/><inertia ixx="1" ixy="0" ixz="0" iyy="1" iyz="0" izz="1"/></inertial></link></robot>`;
  for (const name of ["arm.xml", "arm.urdf"]) await refuses(urdf(1), "A MuJoCo model can only be compared with another MuJoCo model.", name);
  const { report: both } = await compare(file(urdf(1)), file(urdf(2), "arm.urdf"), noCad);
  assert.deepEqual(both.changes.map((c) => [c.field, c.before, c.after]), [["mass (kg)", "1", "2"]]);
});
