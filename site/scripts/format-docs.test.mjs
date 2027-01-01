import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { lists } from "./format-docs.mjs";
import * as list from "../src/formats/list.ts";

const at = (path) => new URL("../" + path, import.meta.url);

test("README, the guides and the Action list the file types of the folders", () => {
  for (const [path, text] of lists)
    assert.equal(readFileSync(at(path), "utf8"), text, `${path} is not up to date. Run node scripts/format-docs.mjs in site/.`);
});

test("every folder of a file type is listed, and says how the guides name it", () => {
  const folders = readdirSync(at("src/formats"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  const listed = [...readFileSync(at("src/formats/list.ts"), "utf8").matchAll(/"\.\/([^/]+)\/format\.ts"/g)].map(([, name]) => name);
  assert.deepEqual(listed.toSorted(), folders.toSorted());
  assert.equal(Object.keys(list).length, folders.length);
  const read = [...readFileSync(at("src/formats/readers.ts"), "utf8").matchAll(/"\.\/([^/]+)\/read\.ts"/g)].map(([, name]) => name);
  assert.deepEqual(read.toSorted(), folders.filter((name) => existsSync(at(`src/formats/${name}/read.ts`))).toSorted());
  for (const name of folders) assert.ok(existsSync(at(`src/formats/${name}/docs.mjs`)), name);
});
