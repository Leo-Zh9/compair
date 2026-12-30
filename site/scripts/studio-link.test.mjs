import assert from "node:assert/strict";
import test from "node:test";
import { linkedFiles, linkView, pairUnits, safeLinkedView } from "../src/components/studio/studioLink.ts";
import { localDefaults } from "../src/components/studio/localComparison.ts";

const base = "a".repeat(64), head = "b".repeat(64), next = "c".repeat(64);
const camera = [100, -200, 50.5, 1, 2, 3];
// Undefined values say that the link leaves something as it is.
const view = (...link) => JSON.parse(JSON.stringify(linkView(...link)));

test("a Studio link keeps its layout, selection, hidden parts, wipe and camera", () => {
  assert.deepEqual(view(`?sample=x&layout=split&mode=wipe&fade=1&sync=0&v=v2&sel=c:3&isolate=1&hide=o:v1:b:0,o:v1:h:2&pos=140&tab=bom&cam=${camera}`, ""), {
    layout: "split", mode: "wipe", fade: true, sync: false, wipe: 100, tab: "bom", camera, variantId: "v2", change: 3,
    hide: ["o:v1:b:0", "o:v1:h:2"], isolate: true,
  });
  assert.deepEqual(view("?sample=x&sel=p:Frame/c:1&names=" + encodeURIComponent('{"v1":" New ","v2":3}'), ""),
    { names: { v1: "New" }, part: "Frame/c:1", isolate: false });
  assert.deepEqual(view("?sample=x&sel=c:3&sel=p:Frame/c:1&sel=c:7", ""), { change: 3, also: [{ part: "Frame/c:1" }, { change: 7 }], isolate: false });
  assert.deepEqual(view("?sample=x&without=removed,other,added", ""), { without: ["removed", "added"], isolate: false });
  assert.deepEqual(view("?sample=x&layout=wide&mode=x&sel=c:-1&cam=1,2,3,1,2,3&pos=&names=[1]", ""), { isolate: false });
});

test("a link to local files has its view behind the #", () => {
  const found = view("?files=1", `#pair=${base}-${head}&units=mm,cm,0.15,auto&layout=single&mode=overlay&sel=p:o:v1:b:4&cam=${camera}`);
  assert.deepEqual(found, { layout: "single", mode: "overlay", camera, part: "o:v1:b:4", isolate: false });
});

test("a link of the earlier viewer opens the same view", () => {
  assert.deepEqual(view(`?view=wipe&tab=changes&sample=x&rev=abc-def&pos=30&wipeCam=${camera},1&hide=2,x,5&change=0&part=7&solid=1`, ""), {
    earlier: true, layout: "single", mode: "wipe", sync: true, wipe: 30, camera, revision: "abc-def", change: 0, isolate: false, hideNumbers: [2, 5],
  });
  assert.deepEqual(view(`?review=pair&view=split&tab=about&sample=x&baseCam=9,9,9,0,0,0&headCam=${camera}&only=1,4&unlinked=1`, ""), {
    earlier: true, layout: "split", sync: false, wipe: "selection", tab: "about", camera, isolate: false, onlyNumbers: [1, 4],
  });
  // Isolate named what stays hidden without it, and the part that it was used on.
  const isolated = view("?files=1", `#view=overlay&pair=${base}-${head}&units=mm,mm,0.15&only=7&held=3&change=0&part=7`);
  assert.deepEqual([isolated.mode, isolated.partNumber, isolated.isolate, isolated.hideNumbers], ["overlay", 7, true, [3]]);
  assert.equal(isolated.change, undefined);
  assert.equal(isolated.onlyNumbers, undefined);
  assert.equal(view("?sample=x&change=2", "").mode, "overlay");
  assert.deepEqual(view("?preview=1", "#repo=o/r&old=a.stl&change=2"),
    { earlier: true, layout: "single", mode: "wipe", sync: true, wipe: "selection", change: 2, isolate: false });
});

test("earlier row and part indexes are not restored without a report identity", () => {
  for (const fragment of ["view=wipe&change=0", "view=overlay&part=1&only=2", "view=split&hide=3", "view=wipe&only=", "view=wipe&only=bad", "view=wipe&change=0&held=2"]) {
    const original = linkView("?files=1", "#" + fragment + "&pos=30&headCam=" + camera + "&wipeCam=" + camera);
    const safe = safeLinkedView(original);
    assert.equal(safe.omittedEarlierIndices, true);
    for (const key of ["change", "partNumber", "onlyNumbers", "hideNumbers"]) assert.equal(safe.view[key], undefined);
    assert.equal(safe.view.isolate, false);
    assert.equal(safe.view.wipe, 30);
    assert.equal(safe.view.layout, original.layout);
    assert.deepEqual(safe.view.camera, original.camera);
  }
  assert.equal(safeLinkedView(linkView("", "#view=wipe&change=0")).view.wipe, undefined);
  for (const fragment of ["view=split&unlinked=1", "mode=wipe&sel=c:0&isolate=1&hide=o:v1:b:1"]) {
    const original = linkView("", "#" + fragment);
    assert.deepEqual(safeLinkedView(original), { view: original, omittedEarlierIndices: false });
  }
});

test("the files of a link are named by fingerprints, units and settings", () => {
  const plain = { digests: [base, head], base: "mm", heads: ["mm"], options: localDefaults };
  assert.equal(linkedFiles(""), null);
  assert.equal(linkedFiles("#source=https://github.com/o/r/pull/7"), null);
  assert.deepEqual(linkedFiles(`#pair=${base}-${head}`), plain);
  assert.deepEqual(linkedFiles("#units=in,cm,0.2"), { digests: null, base: "in", heads: ["cm"], options: { tolerance: 0.2, precision: "auto" } });
  for (const units of ["mm,ft,1", "mm,mm,0", "mm,mm,1,best", "mm,mm|cm,1", "toString,mm,1"])
    assert.deepEqual(linkedFiles(`#pair=${base}-${head}&units=${units}`), plain, units);
  assert.equal(linkedFiles(`#pair=${base}`), null);
  assert.equal(linkedFiles("#pair=secret-name"), null);
});

test("a link to several revisions names each of them", () => {
  const units = pairUnits({ baseUnit: "cm", options: { tolerance: 0.02, precision: "high" }, nameSlots: [{ unit: "mm" }, { unit: "in" }] });
  assert.deepEqual(linkedFiles("#" + new URLSearchParams({ pair: [base, head, next].join("-"), units })),
    { digests: [base, head, next], base: "cm", heads: ["mm", "in"], options: { tolerance: 0.02, precision: "high" } });
});
