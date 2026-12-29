import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const prefixes = { current: "COMPAIR_", earlier: "DATUM_" };
const dir = mkdtempSync(join(tmpdir(), "review-env-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const [base, head] = [20, 24].map((height) => {
  const path = join(dir, height + ".obj");
  writeFileSync(path, `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`);
  return path;
});
const clean = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => key !== "FAIL_ON" && !Object.values(prefixes).some((prefix) => key.startsWith(prefix))));

function review(settings) {
  const output = join(dir, "report.json");
  rmSync(output, { force: true });
  const env = { ...clean };
  for (const [age, values] of Object.entries(settings))
    for (const [name, value] of Object.entries(values)) env[prefixes[age] + name] = value;
  const { status, stderr } = spawnSync(process.execPath,
    ["--no-warnings", "scripts/review.mjs", base, head, "base.obj", "head.obj", output], { env, encoding: "utf8" });
  return { status, stderr, report: existsSync(output) ? JSON.parse(readFileSync(output, "utf8")) : null };
}

test("a unit under the earlier name gives the same sizes", () => {
  const size = (settings) => review(settings).report.changes[0].evidence.max_sample_mm;
  assert.equal(size({}), 4);
  assert.ok(Math.abs(size({ earlier: { UNIT: "in" } }) - 101.6) < 0.001);
});

test("each earlier setting counts, and a current one wins", () => {
  const all = { UNIT: "cm", BASE_UNIT: "in", HEAD_UNIT: "m", THRESHOLD: "0.2" };
  const wanted = review({ current: all });
  assert.equal(wanted.status, 0);
  assert.equal(wanted.report.threshold_mm, 0.2);
  assert.deepEqual(review({ earlier: all }), wanted);
  const wrong = Object.fromEntries(Object.keys(all).map((name) => [name, "wrong"]));
  assert.deepEqual(review({ current: all, earlier: wrong }), wanted);
  const empty = Object.fromEntries(Object.keys(all).map((name) => [name, ""]));
  assert.deepEqual(review({ current: empty, earlier: all }), wanted);
});

test("a wrong earlier setting stops the review", () => {
  for (const earlier of [{ UNIT: "feet" }, { THRESHOLD: "0" }]) {
    const { status, stderr, report } = review({ earlier });
    assert.equal(status, 2);
    assert.match(stderr, /Choose valid units and a surface threshold/);
    assert.equal(report, null);
  }
});
