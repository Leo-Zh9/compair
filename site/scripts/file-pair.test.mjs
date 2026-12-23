import test from "node:test";
import assert from "node:assert/strict";
import { addFiles, pairError, placed } from "../src/lib/filePair.ts";
import { defaults } from "../src/formats/settings.ts";

const file = (name, lastModified = 0) => new File(["geometry"], name, { lastModified });

test("a dropped pair fills both revisions in timestamp order", () => {
  const old = file("old.STL", 10),
    next = file("new.obj", 20);
  assert.deepEqual(addFiles({}, [next, old], "base"), { base: old, head: next });
  assert.deepEqual(addFiles({}, [old, next], "head"), { base: old, head: next });
});

test("what happened to files that came together is said", () => {
  const [old, next] = [file("a.stl", 10), file("b.stl", 20)];
  assert.match(placed([next, old]), /older date is the old revision\. Swap/);
  assert.match(placed([old, file("b.stl", 10)]), /same date\. Swap/);
  assert.match(placed([old, next, old]), /^Choose just two files/);
  assert.equal(placed([old]), "");
  assert.equal(placed([]), "");
});

test("a packed file is to be unpacked and not exported again", () => {
  for (const name of ["parts.zip", "parts.7Z", "parts.tar.gz"])
    assert.equal(pairError({ base: file(name) }, defaults), `Unpack ${name} first and choose a file from it.`);
});

test("replacing or removing one file preserves the other", () => {
  const base = file("base.step"),
    head = file("head.step"),
    replacement = file("new.step");
  assert.deepEqual(addFiles({ base, head }, [replacement], "base"), { base: replacement, head });
  assert.deepEqual(addFiles({ base, head }, [], "head"), { base, head: undefined });
  assert.deepEqual(addFiles({}, [base]), { base });
  assert.deepEqual(addFiles({ base }, [head]), { base, head });
  assert.deepEqual(addFiles({ base, head }, [base, head, replacement]), { base, head });
});

test("pair validation accepts different model formats and rejects different families", () => {
  assert.equal(pairError({ base: file("part.step"), head: file("part.stl") }, defaults), "");
  assert.equal(pairError({ base: file("old.urdf"), head: file("new.xacro") }, defaults), "");
  assert.match(pairError({ base: file("part.obj"), head: file("robot.urdf") }, defaults), /Select two/);
  assert.match(pairError({ base: file("part.stl"), head: file("bad.sldprt") }, defaults), /unsupported/);
  assert.match(pairError({ base: file("part.stl"), head: new File([], "empty.stl") }, defaults), /empty/);
  assert.match(
    pairError({ base: file("part.stl"), head: { name: "huge.step", size: 101 * 1024 * 1024 } }, defaults),
    /100 MB/,
  );
});

test("invalid surface settings block models without blocking robot review", () => {
  const settings = { ...defaults, tolerance: NaN };
  assert.match(pairError({ base: file("a.stl"), head: file("b.obj") }, settings), /threshold/);
  assert.equal(pairError({ base: file("a.urdf"), head: file("b.urdf") }, settings), "");
});

test("the extended file budget is specific to STL and bounded by face count", () => {
  const pair = size => pairError({ base: { name: "plate.STL", size } }, defaults);
  assert.equal(pair(200000084), "");
  assert.match(pair(200000085), /4 million/);
  assert.match(pairError({ base: { name: "plate.obj", size: 104857601 } }, defaults), /100 MB/);
});
