import test from "node:test";
import assert from "node:assert/strict";
import { pairNames, versionLabel } from "../src/components/studio/pairNames.ts";

test("the top bar names what two files share once, then how they differ", () => {
  for (const [base, head, name, detail] of [
    ["Prosthetic-hand-before.step", "prosthetic-hand-after.step", "Prosthetic-hand", "before → after"],
    ["Housing rev a", "Housing rev b", "Housing rev", "a → b"],
    ["arm-v1.urdf", "arm-v2.urdf", "arm", "v1 → v2"],
    ["bracket v1.2.stl", "bracket v1.3.stl", "bracket", "v1.2 → v1.3"],
    ["old.obj", "meters.obj", "old", "→ meters"],
    ["plate.step", "plate-2.step", "plate", "→ plate-2"],
    ["part.step", "part.stp", "part", "old → new"],
    ["-a.stl", "-b.stl", "-a", "→ -b"],
  ]) assert.deepEqual(pairNames(base, head), { name, detail }, base);
});

test("one new file is After, several are numbered", () => {
  assert.equal(versionLabel(0, 1), "After");
  assert.deepEqual([0, 1, 2].map((i) => versionLabel(i, 3)), ["Version 1", "Version 2", "Version 3"]);
});
