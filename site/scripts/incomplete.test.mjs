import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { incomplete } from "../src/formats/incomplete.ts";

const bytes = (text) => new Uint8Array(Buffer.from(text, "latin1"));

// Two vertices and an edge between them.
const brep = `DBRep_DrawableShape

CASCADE Topology V1, (c) Matra-Datavision
Locations 0
Curve2ds 0
Curves 1
1 0 0 0 1 0 0 
Polygon3D 0
PolygonOnTriangulations 0
Surfaces 0
Triangulations 0

TShapes 3
Ve
1e-07
0 0 0
0 0

0101101
*
Ve
1e-07
9 0 0
0 0

0101101
*
Ed
 1e-07 1 1 0
1  1 0 0 9
0

0101000
+3 0 -2 0 *

+1 0 `;
const line = (data, section, n) => data.padEnd(72) + section + String(n).padStart(7) + "\n";
const iges = [
  ["An aces plate", "S"], ["1H,,1H;,5Hplate,9Hplate.igs,2HOC,1H8,32,38,6,308,15,,1.,2,2HMM,1;", "G"],
  ["     116       1       0       0       0       0       0       000000000", "D"], ["     116       0       0       1       0", "D"],
  ["116,1.,2.,3.,0;                                                        1", "P"],
].map(([data, section], i) => line(data, section, i === 3 ? 2 : 1)).join("") + line("S      1G      1D      2P      1", "T", 1);

test("a BREP or IGES file that holds less than it announces is refused before the kernel reads it", async () => {
  const kernel = async () => Object.fromEntries(["ReadBrepFile", "ReadIgesFile"].map((name) => [name, () => assert.fail("the kernel reads it")]));
  const zeros = (text, at) => text.slice(0, at) + "\0".repeat(9) + text.slice(at + 9), without = (text, n) => text.split("\n").toSpliced(n, 1).join("\n");
  const cuts = (text, ends) => ends.map((end) => text.slice(0, end * text.length));
  for (const [type, sound, broken] of [
    ["brep", brep, [...cuts(brep, [0.4, 0.7, 0.9]), brep.slice(0, -5), zeros(brep, 160), brep.replace("Ve\n", ""), brep.replace("TShapes 3", "TShapes 4")]],
    ["iges", iges, [...cuts(iges, [0.3, 0.7, 0.85]), zeros(iges, 330), ...[1, 2, 4].map((n) => without(iges, n))]],
  ]) {
    assert.equal(incomplete(type, bytes(sound)), false);
    for (const text of broken) {
      assert.notEqual(text, sound);
      const file = (name, text) => ({ name: `${name}.${type}`, bytes: bytes(text) });
      await assert.rejects(compare(file("a", text), file("b", sound), kernel),
        { message: `This ${type.toUpperCase()} file is cut off or damaged. A part of it is missing. Download or export it again.` }, text.slice(-60));
    }
  }
});

test("a sound BREP or IGES file is never called incomplete", () => {
  // As older programs, Windows and the test harness of Open CASCADE write them.
  for (const text of [brep.replace("DBRep_DrawableShape\n", ""), brep.replaceAll("\n", "\r\n"), brep + "\n0\n\n", brep.replace("+1 0 ", "i1 12\n"), brep + "\n\0\0"])
    assert.equal(incomplete("brep", bytes(text)), false, text.slice(-9));
  for (const text of [iges.replaceAll("\n", "\r\n"), iges.replace(/([SGDPT])( +)(\d)$/gm, (_, s, zeros, n) => s + "0".repeat(zeros.length) + n), iges.trimEnd(),
    iges.replace("S      1G      1D      2P      1", "S0000001G0000001D0000002P0000001"), iges.replace("aces", "\xfc\xfcs"), iges + "\n\0\0", iges.replace("aces", "\xc3\xbcces")])
    assert.equal(incomplete("iges", bytes(text)), false, text.slice(-90));
  // The kernel refuses these at once.
  for (const type of ["brep", "igs"]) for (const text of ["", "x", "\0\0", "<html></html>"]) assert.equal(incomplete(type, bytes(text)), false);
});
