import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";

const kernel = await occt(), load = async () => kernel;
const file = (name, bytes) => ({ name, bytes: typeof bytes === "string" ? strToU8(bytes) : new Uint8Array(bytes) });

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
