import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOccurrenceKeys } from "../src/components/studio/occurrenceIdentity.ts";

const occ = (path, id, partOf) => ({ path, name: path, id: String(id), g: id, m: [], ...(partOf === undefined ? {} : {partOf}) });
const scene = (base, head, pairs) => ({ base, head, pairs, meshes: [], registration: null });
const revision = (id, base, head, pairs) => ({ id, scene: scene(base, head, pairs) });

test("same-named occurrences retain separate identity and follow authoritative reordered pairs", () => {
  const v = revision("v1", [occ("pin",0),occ("pin",1)], [occ("pin",0),occ("pin",1)], [[0,1],[1,0]]);
  const k = buildOccurrenceKeys([v]);
  assert.notEqual(k.key("v1","base",0),k.key("v1","base",1));
  assert.equal(k.key("v1","base",0),k.key("v1","head",1));
  assert.equal(k.key("v1","base",1),k.key("v1","head",0));
  assert.equal(k.resolve("v1","pin"),null);
  assert.deepEqual([...k.restoreHidden(["pin"])],[]);
  assert.equal(k.resolve("v1",k.key("v1","head",1)),k.key("v1","base",0));
  assert.deepEqual([...k.restoreHidden([k.key("v1","head",1)])],[k.key("v1","base",0)]);
});

test("only explicit whole-part grouping joins bodies, including an unmatched body in the same part", () => {
  const v = revision("v1",
    [occ("frame",0,3),occ("frame",1,3),occ("frame",2,4)],
    [occ("frame",0,7),occ("frame",1,7),occ("frame",2,7),occ("frame",3,8)],
    [[0,0],[1,1],[2,3]]);
  const k = buildOccurrenceKeys([v]);
  assert.equal(k.key("v1","base",0), k.key("v1","base",1));
  assert.equal(k.key("v1","base",0), k.key("v1","head",2));
  assert.equal(k.key("v1","base",2), k.key("v1","head",3));
  assert.notEqual(k.key("v1","base",0), k.key("v1","base",2));
  assert.equal(k.resolve("v1","frame"),null);
});

test("split or merged groups and unmatched equal paths never acquire a false counterpart", () => {
  const split = revision("v1",[occ("frame",0,3),occ("frame",1,3),occ("removed",2)],
    [occ("frame",0),occ("frame",1),occ("removed",2)],[[0,0],[1,1]]);
  const merge = revision("v2",split.scene.head,split.scene.base,[[0,0],[1,1]]);
  for (const v of [split,merge]) {
    const k=buildOccurrenceKeys([v]), id=v.id;
    assert.notEqual(k.key(id,"base",0),k.key(id,"head",0));
    assert.notEqual(k.key(id,"base",1),k.key(id,"head",1));
    assert.notEqual(k.key(id,"base",2),k.key(id,"head",2));
    assert.equal(k.resolve(id,"removed"),null);
  }
});

test("only unambiguous common-original paths share keys across revision pairs", () => {
  const a=revision("v1",[occ("common",0),occ("pin",1),occ("pin",2),occ("missing",3)],
    [occ("different name",0),occ("pin",1),occ("pin",2)],[[0,0],[1,1],[2,2]]);
  const b=revision("v2",[occ("pin",0),occ("common",1),occ("pin",2)],
    [occ("pin",0),occ("another name",1),occ("pin",2)],[[0,0],[1,1],[2,2]]);
  const k=buildOccurrenceKeys([a,b]);
  assert.equal(k.key("v1","head",0),k.key("v2","head",1));
  assert.notEqual(k.key("v1","base",1),k.key("v2","base",0));
  assert.notEqual(k.key("v1","base",2),k.key("v2","base",2));
  assert.equal(k.resolve("v1","common"),k.key("v2","head",1));
  assert.deepEqual([...k.restoreHidden(["common","pin","does not exist"])],[k.key("v1","base",0)]);
  assert.equal(k.resolve("v1","missing"),k.key("v1","base",3));
  assert.deepEqual([...k.restoreHidden(["missing"])],[k.key("v1","base",3)]);
});

test("new keys contain no path separators or comma-delimited ambiguity and restore stable exact pairs", () => {
  const v=revision("v1",[occ("assembly, a / part",0)],[occ("renamed, b",0)],[[0,0]]);
  const k=buildOccurrenceKeys([v]), key=k.key("v1","head",0);
  assert.doesNotMatch(key,/[,/]/);
  assert.equal(buildOccurrenceKeys([v]).resolve("v1",key),key);
  assert.equal(k.resolve("v1","assembly, a / part"),key);
  assert.equal(k.resolve("v1","renamed, b"),key);
});

test("a legacy path matching a generated key never selects or hides another part", () => {
  const v = revision("v1", [occ("frame",0),occ("o:v1:b:0",1)],
    [occ("frame",0),occ("o:v1:b:0",1)], [[0,0],[1,1]]);
  const k = buildOccurrenceKeys([v]);
  const a = k.key("v1","base",0), b = k.key("v1","base",1);
  assert.notEqual(a, "o:v1:b:0");
  assert.equal(k.resolve("v1","o:v1:b:0"), b);
  assert.deepEqual([...k.restoreHidden(["o:v1:b:0"])], [b]);
  assert.equal(k.resolve("v1",a), a);
  assert.deepEqual([...k.restoreHidden([a,b])], [a,b]);
  assert.equal(buildOccurrenceKeys([v]).key("v1","base",0), a);
});

test("many occupied namespace prefixes choose the first hole regardless of order", () => {
  const paths = Array.from({length:128}, (_,i) => "_".repeat(i) + "o:part");
  paths.push("_".repeat(129) + "o:part");
  const base = paths.map((path,i)=>occ(path,i));
  const pairs = base.map((_,i)=>[i,i]);
  for (const ordered of [base,[...base].reverse()]) {
    const k = buildOccurrenceKeys([revision("v1",ordered,ordered,pairs)]);
    const expected = "_".repeat(128) + "o:v1:b:0";
    assert.equal(k.key("v1","base",0),expected);
    assert.equal(k.resolve("v1",ordered[0].path),expected);
    assert.deepEqual([...k.restoreHidden([ordered[0].path])],[expected]);
  }
});
