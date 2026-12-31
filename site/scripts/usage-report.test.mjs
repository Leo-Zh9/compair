import test from "node:test";
import assert from "node:assert/strict";
import { repositories, table } from "./usage.mjs";

const cells = (text) => text.split("\n").map((line) => line.trim().split(/\s{2,}/));

test("a line for each day with a comparison, newest last, and the totals", () => {
  const text = table([
    "2027-01-09 own-files", "4", "2026-12-30 own-files", "12", "2027-01-09 pull-request", "1",
    "2027-01-09 action", "7", "2027-01-09 command-line", "2",
  ]);
  assert.deepEqual(cells(text), [
    ["day (UTC)", "own files", "pull requests", "Action", "command line", "total"],
    ["2026-12-30", "12", "0", "0", "0", "12"],
    ["2027-01-09", "4", "1", "7", "2", "14"],
    ["total", "16", "1", "7", "2", "26"],
  ]);
  assert.equal(new Set(text.split("\n").map((line) => line.length)).size, 1);
});

test("unknown fields are ignored", () => {
  const known = ["2026-12-30 own-files", "3"];
  const unknown = ["2026-12-30 other", "9", "2026-12-31 constructor", "9", "own-files", "9", "2026-12-30 own-files x", "9", "2026-12-30 sample", "9", "", "9"];
  assert.equal(table([...unknown, ...known]), table(known));
});

test("an empty counter says so", () => {
  assert.equal(table([]), "No comparisons counted yet.");
  assert.equal(table(["2026-12-30 other", "9"]), "No comparisons counted yet.");
});

test("private, own and repeated repositories are dropped", () => {
  const file = (login, name, hidden = false) => ({ repository: { full_name: `${login}/${name}`, owner: { login }, private: hidden } });
  assert.deepEqual(repositories([
    file("zoe", "arm"), file("acme", "robot"), file("acme", "robot"), file("acme", "hidden", true), file("Leo-Zh9", "compair"),
  ]), ["acme/robot", "zoe/arm"]);
  assert.deepEqual(repositories([]), []);
});
