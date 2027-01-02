// Every file type in the registry passes the same short list of cases. A type without an entry fails by its name.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import rhino3dm from "rhino3dm";
import { IfcAPI } from "web-ifc";
import { compare } from "../src/formats/compare.ts";
import { extensions } from "../src/formats/registry.ts";
import { Damaged, Unsupported } from "../src/formats/unsupported.ts";
import { dwgReader } from "./dwg-reader.mjs";
import { pin, plate, stop } from "./shared-cases.mjs";

// From cases.mjs in each folder: the writer, the changes that an edit has to list, and how a message calls the type.
// A writer gets its parts in the order of the file, and `again` when it has to write them another way.
const folders = new URL("../src/formats/", import.meta.url);
const files = readdirSync(folders).map((name) => new URL(name + "/cases.mjs", folders)).filter((file) => existsSync(file));
const types = Object.assign({}, ...(await Promise.all(files.map((file) => import(file)))).map(({ cases }) => cases));

const kernel = await occt(), reader = Object.assign(async () => kernel, { dwg: dwgReader, rhino: rhino3dm, ifc: async () => ({ api: new IfcAPI() }) });
const page = "<!DOCTYPE html><html><head><title>Page not found</title></head><body>404: Not Found</body></html>";
const listed = ({ category, name, field, before, after }) => category === "position_modified" ? [category, name, ...(Array.isArray(after) ? [after.map((x, i) => +(x - before[i]).toFixed(6)).join(", ")] : [before, after])]
  : category === "property_changed" ? [category, name, field, before, after] : [category, name];

for (const type of extensions) test(`.${type} passes the shared cases`, async () => {
  assert.ok(types[type], `.${type} has no entry in cases.mjs of its folder. Add a writer and the changes that it has to list.`);
  const [write, changes, called] = types[type];
  const run = (...pair) => compare(...pair.map((data) => ({ name: "part." + type, bytes: typeof data === "string" ? strToU8(data) : new Uint8Array(data) })), reader);
  const lists = async (edit, base, head, expected) => {
    const { report } = await run(base, head);
    assert.deepEqual(report.changes.map(listed), expected, edit);
    assert.ok(!report.remarks?.some((remark) => remark.differs), edit);
  };
  const all = write([plate, pin, stop]), two = write([plate, pin]);
  await lists("the same file twice", all, all, []);
  await lists("saved again in another order", all, write([stop, pin, plate], true), []);
  for (const [edit, base, head] of [
    ["moved", all, write([plate, { ...pin, at: [7, 5, 4] }, stop])], ["reshaped", all, write([plate, { ...pin, size: [4, 3, 10] }, stop])],
    ["removed", all, two], ["added", two, all],
  ]) if (changes[edit]) await lists(edit, base, head, changes[edit]);

  // A refusal is one of our sentences. It names the type and says what to do. The other file is sound.
  const refuses = async (what, data, message) => {
    for (const pair of [[data, all], [all, data]]) {
      const error = await run(...pair).then(() => assert.fail(what + " is compared"), (error) => error);
      assert.ok([Error, Damaged, Unsupported].includes(error.constructor), `${what}: ${error.stack}`);
      for (const part of message) assert.match(error.message, part, what);
    }
  };
  const clear = [called, /(Export|Download|Save|Choose|Only) .+\.$/i];
  await refuses("an empty file", "", [/^Choose non-empty files\.$/]);
  await refuses("a file that is cut off", all.slice(0, 0.6 * all.length), clear);
  // Part of a file can be lost in a download or on a disk, and is then a hole of zero bytes. That is never listed as a change.
  const written = typeof all === "string" ? strToU8(all) : new Uint8Array(all);
  for (const place of [0.3, 0.5, 0.7]) {
    const from = Math.floor(place * written.length), holed = written.slice().fill(0, from, from + Math.min(128, 0.2 * written.length));
    if (!written.includes(0)) await refuses("a file with a hole", holed, clear);
    else assert.deepEqual((await run(all, holed).catch(() => ({ report: { changes: [] } }))).report.changes, [], "a file with a hole at " + place);
  }
  await refuses("a web page", page, [/^This is a web page, not the \S.* file\. Download .+\.$/]);
  await refuses("a file of another type", type === "obj" ? types.dae[0]([pin]) : types.obj[0]([pin]), clear);
});
