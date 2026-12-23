import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { because, sameLines } from "../src/lib/bom.ts";
import { LABEL } from "../src/types.ts";

const line = (name, base_qty, head_qty) => ({ name, kind: "part", base_qty, head_qty, delta: head_qty - base_qty });

test("two bills of materials are one table only when names and numbers agree", () => {
  const bolt = line("bolt", 4, 3), chain = line("chain", 0, 1);
  assert.ok(sameLines([], []));
  assert.ok(sameLines([bolt, chain], [chain, bolt]));
  for (const other of [[], [bolt], [bolt, chain, chain], [bolt, line("chain", 0, 2)], [bolt, line("Chain", 0, 1)], [line("bolt", 3, 4), chain]])
    assert.ok(!sameLines([bolt, chain], other) && !sameLines(other, [bolt, chain]));
  assert.ok(!sameLines([line("a,1", 2, 3)], [line("a", 12, 3)]));
});

test("the reasons for an assembly are in the words of the page", () => {
  assert.equal(because("nema17_motor: geometry_modified"), "nema17_motor: reshaped");
  assert.equal(because("frame: left: instance moved in"), "frame: left: a part came from another assembly");
  assert.equal(because("instance added: added"), "instance added: added"); // a part can have any name
  for (const unknown of ["gantry: something new", "gantry: constructor", "gantry", ""]) assert.equal(because(unknown), unknown);
  // No reason in the samples is left as the program writes it.
  for (const { name } of JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url)))) {
    const report = JSON.parse(readFileSync(new URL(`../public/samples/${name}/report.json`, import.meta.url)));
    for (const text of report.impacted_assemblies.flatMap((a) => a.because)) {
      const reason = text.split(": ").at(-1);
      assert.ok(Object.values(LABEL).includes(reason) || because(text) !== text, text);
    }
  }
});
