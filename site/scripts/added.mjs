// added.mjs FILE NAME. Prints what is in a file that a pull request adds as JSON, and nothing when a part of it was
// not read. NAME is the one in the repository.
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { contents } from "../src/formats/contents.ts";
import { freshWhenFull } from "../src/formats/model.ts";
import { dwgReader } from "./dwg-reader.mjs";

// Libraries may log what they read.
console.log = console.info = console.warn = console.error = () => {};
const [path, name] = process.argv.slice(2), unit = process.env.COMPAIR_HEAD_UNIT || process.env.COMPAIR_UNIT || "mm";
const reader = Object.assign(freshWhenFull(occt), {
  dwg: dwgReader,
  rhino: async () => (await import("rhino3dm")).default(),
  ifc: async () => ({ api: new (await import("web-ifc")).IfcAPI() }),
});
const found = await contents({ name, bytes: new Uint8Array(readFileSync(path)) }, unit, reader);
if (found) process.stdout.write(JSON.stringify(found));
