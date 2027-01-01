import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { pin, plate } from "../../../scripts/shared-cases.mjs";
import { compare } from "../compare.ts";
import { cases } from "./cases.mjs";

test("an IGES file in inches has the same size as one in millimeters", async () => {
  const [iges] = cases.iges, kernel = await occt();
  const inches = (part) => ({ ...part, at: part.at.map((x) => x / 25.4), size: part.size.map((x) => x / 25.4) });
  const text = iges([plate, pin].map(inches)), changed = text.replace("1.,2,2HMM", "1.,1,2HIN");
  assert.notEqual(changed, text);
  const list = async (...pair) => (await compare(...pair.map((data) => ({ name: "part.iges", bytes: strToU8(data) })), async () => kernel)).report.changes;
  assert.deepEqual(await list(iges([plate, pin]), changed), []);
  assert.ok((await list(iges([plate, pin]), text)).length, "the unit is read from the file");
});
