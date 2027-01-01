import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compare } from "../src/formats/compare.ts";
import { incomplete } from "../src/formats/incomplete.ts";
process.env.DO_NOT_TRACK = "1"; // review.mjs runs here as a program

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
// The same edge with a stored mesh, as most programs save it after they have shown the part.
const placed = brep.replace("Locations 0", "Locations 2\n1\n1 0 0 7\n0 1 0 0\n0 0 1 0\n2  1 -1 2 1 0");
const meshed = brep.replace("PolygonOnTriangulations 0", "PolygonOnTriangulations 1\n2 1 2 \np 0.1 1 0 9 ");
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
    ["brep", brep, [...cuts(brep, [0.4, 0.7, 0.9]), brep.slice(0, -5), zeros(brep, 160), brep.replace("Ve\n", ""), brep.replace("TShapes 3", "TShapes 4"),
      brep.replace("1  1 0", "1  z 0"), brep.replace("+3 0", "+3 B"), brep.replace("1 0 0 0 1 0 0", "1 g 0 0 1 0 0"), brep.replace("9 0 0", "900 0"), brep.replace("1  1 0", "1  C1 0"), brep.replace("+3 0", "+3 *"), brep.replace("1e-07\n0 0", "1e-0700 0"),
      brep.replace("DBRep_Draw", "DBRep_Drew").slice(0, -5),
      ...cuts(meshed, [0.45, 0.7, 0.9]), meshed.replace("p 0.1 1", "p 0.1 x"), meshed.replace("p 0.1 1", "p"), meshed.replace("2 1 2 \np", "2 1 2 p"), meshed.replace("p 0.1", "q 0.1"), brep.replace("+3 0", "p 3 0"),
      brep.replace("\n0 0\n", "\n0 \n"), brep.replace(" 1e-07 1 1 0\n", "$&$&"), brep.replace("1  1 0 0 9", "1  10 0 9"), brep.replace("1  1 0 0 9", "1  99999999999 0 0 9"), brep.replace("0 0 9\n", "0 0 9e999\n"),
      brep.replace("1  1 0 0 9", "1  1 0 0 628318530717959"), placed.replace("2 1 0\nC", "2 1 1\nC"), placed.replace("2 1 0\nC", "2 1\nC"), placed.replace("Locations 2", "Locations 3"), placed.replace("Locations 2", "Locations 1"), placed.replace("1 0 0 7", "1 0 7")]], // the kernel never ends, or takes 10 s
    ["iges", iges, [...cuts(iges, [0.3, 0.7, 0.85]), zeros(iges, 330),
      iges.replace("D      2", "D      3"), iges.replace("     116       0", "     110       0"), iges.replace("     116       1", "     116      x1"), iges.replace("       1P", "      x1P"),
      ...[1, 2, 4].map((n) => without(iges, n))]],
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
  for (const text of [meshed, placed, brep.replace("1  1 0 0 9", "1  1 0 -1.79769313486232e+308 1.79769313486232e+308"), brep.replace("1  1 0 0 9", "1  1 0 -20000000000000000318.000 9"), meshed.replaceAll("\n", "\r\n"), brep.replace("DBRep_DrawableShape\n", ""), brep.replace("1  1 0 0 9", "3  1 2CN 1 0 0 9"), brep.replace("1  1 0 0 9", "1  1 0 0 9\n4 CN 1 0 2 0"), brep.replace("1  1 0 0 9", "1  1 0 0 9\n2  1 1 0 0 9\n3  1 2C0 1 0 0 9\n5  1 0\n7  1 2 1 0"), brep.replace("V1", "V2").replace("1  1 0 0 9", "2  1 1 0 0 9\n0 0 9 1"),
    brep.replace("0 0 0\n0 0", "0 0 0\n0.5 1 1 0\n0 2 1 1 0\n0 3 0.5 1 0\n0 0"), brep.replaceAll("\n", "\r\n"), brep + "\n0\n\n", brep.replace("+1 0 ", "i1 12\n"), brep + "\n\0\0"])
    assert.equal(incomplete("brep", bytes(text)), false, text.slice(-9));
  for (const text of [iges.replaceAll("\n", "\r\n"), iges.replace(/([SGDPT])( +)(\d)$/gm, (_, s, zeros, n) => s + "0".repeat(zeros.length) + n), iges.trimEnd(),
    iges.replace("S      1G      1D      2P      1", "S0000001G0000001D0000002P0000001"), iges.replace("aces", "\xfc\xfcs"), iges + "\n\0\0", iges.replace("aces", "\xc3\xbcces")])
    assert.equal(incomplete("iges", bytes(text)), false, text.slice(-90));
  // The kernel refuses these at once.
  for (const type of ["brep", "igs"]) for (const text of ["", "x", "\0\0", "<html></html>"]) assert.equal(incomplete(type, bytes(text)), false);
});

test("a BREP file with a stored mesh is read, and the mesh alone is no change", async () => {
  const kernel = createRequire(import.meta.url)("occt-import-js"), box = (name) => ({ name: name + ".brep", bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/accuracy/${name}.brep`, import.meta.url))) });
  const categories = async (a, b) => (await compare(box(a), box(b), kernel)).report.changes.map((c) => c.category);
  assert.deepEqual(await categories("box", "box-mesh"), []);
  assert.deepEqual(await categories("box-mesh", "box"), []);
  assert.deepEqual(await categories("box-mesh", "box-grown"), ["geometry_modified"]);
});

test("the review on GitHub gets the reason for a damaged file, as fixed words", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "incomplete-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const review = (...files) => {
    const paths = files.map(([name, text], i) => {
      writeFileSync(join(dir, i + name), bytes(text));
      return join(dir, i + name);
    });
    const { status, stdout } = spawnSync(process.execPath, ["--no-warnings", "scripts/review.mjs", ...paths], { encoding: "utf8" });
    return [status, stdout];
  };
  const half = (text) => text.slice(0, 0.7 * text.length), rest = "Download or export it again.\n";
  const mesh = ["b.stl", "solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 9 0 0\nvertex 0 9 0\nendloop\nendfacet\nendsolid a\n"];
  const step = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=PRODUCT('secret','',$,(#2));\nENDSEC;\n";
  assert.deepEqual(review(mesh, ["a.brep", half(brep)]), [66, "This BREP file is cut off or damaged. A part of it is missing. " + rest]);
  assert.deepEqual(review(["a.igs", half(iges)], mesh), [66, "This IGS file is cut off or damaged. A part of it is missing. " + rest]);
  assert.deepEqual(review(mesh, ["a.step", step]), [66, "This STEP file is cut off. Its end is missing. " + rest]);
  assert.deepEqual(review(mesh, ["a.stp", step + "END-ISO-10303-21;"]), [66, "This STEP file is damaged, and parts may be missing from it. " + rest]);
  assert.equal(review(mesh, ["a.stl", "x"])[0], 2);
});
