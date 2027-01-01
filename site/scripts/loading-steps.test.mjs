import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadingStep, LONGEST } from "../src/components/studio/loadingSteps.ts";

const reported = [
  "Initializing viewport…", "Loading assembly…", "Resolving GitHub PR…", "Loading PR…", "Preparing reader…", "Reading files…",
  "Planning STEP split…", "Reading old revision (999/999 parts)…", "Reading new revision (999/999 parts)…",
  "Reading the old revision…", "Reading the new revision…", "Reading the new revision… A file of this size can take some minutes.",
  "Stitching assembly geometry…", "Comparing revisions…", "Looking closely at the changed parts…",
  "Refining old revision (20/20 parts)…", "Refining new revision (20/20 parts)…",
];

test("every step has its own words, short enough for the one size of the loading bar", () => {
  for (const message of [...reported, "Anything else that a reader may report, however long it is"]) {
    const [full, phone] = loadingStep(message);
    assert.equal(full === "Working…", !reported.includes(message), message);
    assert.ok(full.length <= LONGEST.full && phone.length <= LONGEST.phone, `${full} ${phone}`);
  }
});

test("the loading bar knows every message that the page and the reader send", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const sent = ["../src/components/studio/StudioApp.tsx", "../src/data.ts", "../src/formats/step/stepPool.ts", "../src/formats/compare.ts", "./parse-worker.ts"].flatMap((file) =>
    [...read(file).matchAll(/(?:setProgress|handleProgress|progress|onStage\?\.)\(?:? ?["`]([A-Z][^"`]*…)/g)].map(([, text]) => text.replace("${side}", "old")));
  assert.ok(sent.length >= 9, `${sent}`);
  for (const text of sent) if (!text.startsWith("${")) assert.notEqual(loadingStep(text)[0], "Working…", text);
});
