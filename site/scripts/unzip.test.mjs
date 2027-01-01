import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, Zip, ZipDeflate, zipSync } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { unzip } from "../src/formats/unzip.ts";

const name = "3D/3dmodel.model";
const text = `<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1"><mesh><vertices>
<vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="0" y="20" z="0"/><vertex x="0" y="0" z="20"/></vertices><triangles>
<triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
const stored = zipSync({ [name]: strToU8(text) }, { level: 0 });
const directory = Buffer.from(stored).lastIndexOf("PK\x01\x02");
const changed = (at, byte) => stored.with(at, byte);
const run = (bytes) => compare({ name: "old.3mf", bytes: stored }, { name: "new.3mf", bytes }, async () => assert.fail("no CAD kernel"));

test("a damaged 3MF is refused, and never shown as an edit", async () => {
  const digit = Buffer.from(stored).indexOf('x="20"') + 3;
  for (const [what, bytes] of [["a coordinate", changed(digit, 0x39)], ["the checksum", changed(directory + 16, stored[directory + 16] ^ 1)], ["the size", changed(directory + 24, stored[directory + 24] ^ 1)],
    ["a name", changed(directory + 46, 0x34)], ["the number of files", zipSync({ [name]: strToU8(text), more: new Uint8Array(9) }).with(-14, 1)]])
    await assert.rejects(run(bytes), { message: "This 3MF file is damaged, and parts may be missing from it. Download or export it again." }, what);
});

test("a sound zip opens however its program writes the checksum", async () => {
  const chunks = [], later = new Zip((error, chunk) => chunks.push(chunk)), entry = new ZipDeflate(name); // the checksum comes after the data
  later.add(entry);
  for (let i = 0; i < text.length; i += 99) entry.push(strToU8(text.slice(i, i + 99)), i + 99 >= text.length);
  later.end();
  const none = stored.slice().fill(0, directory + 16, directory + 20);
  for (const bytes of [stored, none, new Uint8Array(Buffer.concat(chunks))]) {
    assert.deepEqual((await run(bytes)).report.changes, []);
    assert.deepEqual(Object.keys(unzip(bytes, () => true)), [name]);
  }
  for (const length of [0, 1, 2, 3, 4, 5]) assert.equal(unzip(zipSync({ a: new Uint8Array(length).fill(200) }), () => true).a.length, length);
});
