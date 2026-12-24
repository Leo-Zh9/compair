import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { Damaged, Unsupported } from "../src/formats/unsupported.ts";

const kernel = await occt(), load = async () => kernel;
const file = (name, bytes) => ({ name, bytes: typeof bytes === "string" ? strToU8(bytes) : new Uint8Array(bytes) });
const refused = async (name, bytes, message, kind) => {
  const one = file(name, bytes), error = await compare(one, one, load).then(() => assert.fail(name + " opens"), (error) => error);
  assert.deepEqual([error.message, error.constructor], [message, kind], name);
};
const line = (data, section, n) => data.padEnd(72) + section + String(n).padStart(7) + "\n";
// Entities as pairs of a type and its numbers
const iges = (...entities) => line("Compair", "S", 1) + line("1H,,1H;,5Hplate,9Hplate.igs,2HOC,1H8,32,38,6,308,15,,1.,2,2HMM,1;", "G", 1) +
  entities.map(([type], i) => line(String(type).padStart(8) + String(i + 1).padStart(8) + "       0".repeat(6) + "00000000", "D", 2 * i + 1) + line(String(type).padStart(8) + "       0       0       1       0", "D", 2 * i + 2)).join("") +
  entities.map(([type, numbers], i) => line(`${type},${numbers};`.padEnd(64) + String(2 * i + 1).padStart(8), "P", i + 1)).join("") + line(`S      1G      1D${String(2 * entities.length).padStart(7)}P${String(entities.length).padStart(7)}`, "T", 1);

test("a file that is no STEP, IGES, BREP or OBJ file says so", async () => {
  const page = "<!DOCTYPE html><html><head><title>Page not found</title></head><body>404: Not Found</body></html>";
  const noise = Uint8Array.from({ length: 20000 }, (_, i) => (i * i * 7919 + i * 31) >> 5);
  for (const [name, type] of [["a.step", "a STEP"], ["a.stp", "a STEP"], ["a.iges", "an IGES"], ["a.igs", "an IGES"], ["a.brep", "a BREP"], ["a.obj", "an OBJ"]])
    for (const bytes of [new Uint8Array(33499), noise, page])
      await refused(name, bytes, `This is not ${type} file, or it is damaged. Download or export it again.`, Damaged);
});

test("a sound file in a form that the kernel does not know is not called damaged", async () => {
  const compressed = line("", "C", 1) + line("Compair", "S", 1) + "1H,,1H;;".padEnd(72) + "G      1\nD1@1_110;110,0.,0.,0.,9.,0.,0.;\n" + line("S      1G      1D      2P      1", "T", 1);
  const binary = Buffer.concat([Buffer.from("\nOpen CASCADE Topology V4, (c) Open Cascade\nLocations 0\n"), Buffer.alloc(200)]);
  const xml = (root) => `<?xml version="1.0" encoding="UTF-8"?>\n<${root}><uos/></${root.split(" ")[0]}>`;
  for (const [name, bytes, message] of [
    ["a.brep", binary, "Export the BREP file as text. The binary form cannot be read."],
    ["a.igs", compressed, "Export the IGES file as text without compression. This form cannot be read."],
    ["a.step", xml('iso_10303_28 version="2.0"'), "Export the STEP file in the usual form. The XML form cannot be read."],
    ["a.stp", xml('n0:Uos xmlns:n0="http://standards.iso.org/iso/ts/10303/-3001"'), "Export the STEP file in the usual form. The XML form cannot be read."],
  ]) await refused(name, bytes, message, Unsupported); // the check on GitHub does not call these damaged
  await refused("a.step", '<?xml version="1.0"?><html/>', "This is not a STEP file, or it is damaged. Download or export it again.", Damaged);
});

test("an OBJ without a face is still an OBJ", async () => {
  for (const text of ["# empty scene", "\n\n  o tip\n", "x 1\nv 0 0 0\nv 1 0 0\n", "\ufeffg a\n"]) await refused("a.obj", text, "No supported geometry found.", Error);
});

test("a STEP or IGES file without a shape says so, also when the kernel cannot read it", async () => {
  const header = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
  assert.equal(kernel.ReadStepFile(strToU8(header), null).success, false);
  await refused("a.step", header, "This STEP file has no shape. Export the part again.", Unsupported);
  const group = [402, "0"], place = [124, "1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.,0."];
  for (const entities of [[group], [group, place]]) await refused("a.iges", iges(...entities), "This IGES file has no shape. Export the part again.", Unsupported);
  // Something is there, or in another file, so nobody says that there is no shape.
  for (const entity of [[110, "0.,0.,0.,9.,0.,0."], [416, "8Hpart.igs"]]) {
    const one = file("a.iges", iges(group, entity));
    await assert.rejects(compare(one, one, load), (error) => !/no shape/.test(error.message));
  }
});

test("a file that only the kernel cannot read gets a sentence that says what to do", async () => {
  const sound = readFileSync(new URL("../../fixtures/controlled/c16_hole_shift/base.step", import.meta.url));
  const fails = Object.fromEntries(["ReadStepFile", "ReadIgesFile"].map((name) => [name, () => ({ success: false })]));
  for (const [name, bytes, type] of [["a.step", sound, "STEP"], ["a.igs", iges([110, "0.,0.,0.,9.,0.,0."]), "IGS"]]) {
    const one = file(name, bytes);
    await assert.rejects(compare(one, one, async () => fails), { message: `This ${type} file cannot be read. It may be damaged, incomplete or too large. Export it again.` });
  }
});

test("a mesh in UTF-16 is read like one in UTF-8", async () => {
  const obj = "o tip\nv 0 0 0\nv 9 0 0\nv 0 9 0\nv 0 0 9\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n";
  const stl = "solid tip\n" + [[0, 0, 0, 0, 9, 0, 9, 0, 0], [0, 0, 0, 9, 0, 0, 0, 0, 9], [9, 0, 0, 0, 9, 0, 0, 0, 9], [0, 9, 0, 0, 0, 0, 0, 0, 9]]
    .map((v) => `facet normal 0 0 0\nouter loop\n${[0, 3, 6].map((i) => `vertex ${v.slice(i, i + 3).join(" ")}\n`).join("")}endloop\nendfacet\n`).join("") + "endsolid tip\n";
  for (const [name, text] of [["tip.obj", obj], ["tip.stl", stl]]) {
    const small = Buffer.from("\ufeff" + text, "utf16le"), big = Buffer.from(small).swap16();
    for (const bytes of [small, big, Buffer.from("\ufeff" + text)]) {
      assert.deepEqual((await compare(file(name, text), file(name, bytes), load)).report.changes, [], name);
      const other = await compare(file(name, bytes), file(name, text.replaceAll("9", "7")), load);
      assert.deepEqual(other.report.changes.map((c) => c.category), ["geometry_modified"], name);
    }
  }
});
