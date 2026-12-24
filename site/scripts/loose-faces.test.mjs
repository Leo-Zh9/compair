import test from "node:test";
import assert from "node:assert/strict";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { defaults } from "../src/formats/settings.ts";
import { model } from "../src/formats/model.ts";

let cad;
const kernel = () => (cad ??= occt());

// An IGES file as many programs write it, with a flat surface for each side of a box and no solids. A part is a
// list of boxes [corner, size]; `gap` keeps the sides of all boxes apart, and [corner, size, gap] those of one.
// The groups can have names, and can be left out.
function iges(parts, { gap: every = 0, groups = true, names = [] } = {}) {
  const entries = [], add = (type, form, params) => entries.push({ type, form, params }) * 2 - 1;
  const sides = ([at, size, gap = every]) => [0, 1, 2].flatMap((k) => [0, 1].map((far) => {
    const [i, j] = [(k + 1) % 3, (k + 2) % 3], point = (u, v) => {
      const p = [...at];
      p[k] += far ? size[k] + gap : -gap;
      p[i] += u * size[i];
      p[j] += v * size[j];
      return p;
    };
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].flatMap(([u, v]) => point(u, v));
    const surface = add(128, 0, [1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, ...corners, 0, 1, 0, 1].map((v) => (Number.isInteger(v) ? v + "." : v)).map((v, n) => (n < 9 ? parseInt(v) : v)));
    return add(144, 0, [surface, 0, 0, 0]);
  }));
  const members = parts.map((boxes, n) => {
    const own = boxes.flatMap(sides);
    if (!groups) return own;
    const name = names[n] && add(406, 15, [1, names[n].length + "H" + names[n]]);
    return add(402, 7, [own.length, ...own, 0, ...(name ? [1, name] : [])]);
  });
  if (groups) add(402, 7, [members.length, ...members]);
  const line = (text, letter, n) => text.padEnd(72) + letter + String(n).padStart(7) + "\n", number = (v) => String(v).padStart(8);
  const lines = [], directory = entries.map(({ type, form, params }, n) => {
    const from = lines.length + 1, text = [type, ...params].join(",") + ";";
    for (const piece of text.match(/.{1,60}(?:,|$|;)|.{1,64}/g)) lines.push(piece.padEnd(64) + number(2 * n + 1));
    const used = lines.length + 1 - from, top = type === 402 ? n === entries.length - 1 : !groups && type === 144;
    return line([type, from, 0, 0, 0, 0, 0, 0].map(number).join("") + (top ? "00000000" : type === 144 || type === 402 ? "00020000" : "00010000"), "D", 2 * n + 1) +
      line([type, 0, 0, used, form].map(number).join("") + " ".repeat(24) + number(0), "D", 2 * n + 2);
  });
  const global = ["1H,,1H;,4Hpart,8Hpart.igs,4Htest,4Htest,32,38,6,308,15,4Hpart,1.,2,2HMM,1,0.01,", "15H20260101.000000,1.E-6,1000.,4Htest,4Htest,11,0,15H20260101.000000;"].join("");
  const text = line("", "S", 1) + global.match(/.{1,72}/g).map((piece, n) => line(piece, "G", n + 1)).join("") + directory.join("") +
    lines.map((l, n) => line(l, "P", n + 1)).join("") + line(`S${"1".padStart(7)}G${"3".padStart(7)}D${String(2 * entries.length).padStart(7)}P${String(lines.length).padStart(7)}`, "T", 1);
  return { name: "a.igs", bytes: new TextEncoder().encode(text) };
}
const read = async (...args) => (await model(iges(...args), "mm", kernel)).parts.map((p) => [p.path.at(-1), p.index.length / 3]);
const run = async (old, now, settings) => {
  const { report } = await compare(old, now, kernel, { ...defaults, ...settings });
  return { found: report.changes.map((c) => c.category).sort(), remarks: (report.remarks ?? []).map((r) => r.text) };
};
const [plate, post, lid] = [[[[0, 0, 0], [40, 30, 5]]], [[[60, 0, 0], [5, 5, 20]]], [[[0, 0, 5], [40, 30, 2]]]];

test("the loose surfaces of an IGES file are sorted into the parts of its groups", async () => {
  // The lid lies on the plate, so their corners meet.
  assert.deepEqual(await read([plate, post, lid], { names: ["plate", "", "top lid"] }), [["plate", 12], ["unnamed", 12], ["top lid", 12]]);
  assert.deepEqual(await run(iges([plate, post, lid]), iges([plate, lid])), { found: ["quantity_changed", "removed"], remarks: [] });
  const moved = [[[62, 0, 0], [5, 5, 20]]];
  assert.deepEqual(await run(iges([plate, post, lid]), iges([plate, moved, lid])), { found: ["position_modified"], remarks: [] });
  // The name of a group can be in only one of the files, or in neither.
  assert.deepEqual((await run(iges([plate, post]), iges([post, plate]))).found, []);
});

test("without groups, surfaces that meet at their corners are one part", async () => {
  for (const file of [[[...plate, ...post]], [plate, post]]) // in one group, and on their own
    assert.deepEqual(await read(file, { groups: file.length === 1 }), [["unnamed", 12], ["unnamed", 12]]);
  // Rounding in the file is no gap.
  assert.deepEqual(await read([[...plate, ...post]], { gap: 0.0002 }), [["unnamed", 12], ["unnamed", 12]]);
});

test("surfaces that do not meet stay together, and the result says so", async () => {
  const [open, sound] = [iges([[...plate, ...post]], { gap: 0.05 }), iges([[...plate, ...post]])];
  assert.deepEqual((await model(open, "mm", kernel)).parts.length, 1);
  assert.deepEqual(await run(open, open), { found: [], remarks: ["Both files hold loose surfaces that do not meet, so all parts read as one."] });
  // The same model with and without gaps does not fall into parts on one side only.
  const loose = "The old file holds loose surfaces that do not meet, so all parts read as one.";
  assert.deepEqual(await run(open, sound), { found: ["geometry_modified"], remarks: [loose] });
  assert.deepEqual(await run(open, sound, { tolerance: 0.2 }), { found: [], remarks: [
    "The surfaces differ by up to 0.05 mm (50 µm), too little to be listed as a change at the threshold of 0.2 mm. A surface threshold of 0.001 mm shows where.",
    loose] });
  const alone = iges([plate], { gap: 0.05, groups: false });
  assert.deepEqual(await run(alone, alone), { found: [], remarks: ["Both files hold loose surfaces that do not meet, so some surfaces read as parts of their own."] });
});

test("the same surfaces in other parts are no change", async () => {
  const none = { found: [], remarks: [] };
  const one = [[...plate, ...post, ...lid]], own = [plate, post, lid];
  assert.deepEqual(await run(iges(own), iges(one)), none);
  assert.deepEqual(await run(iges([[...plate, ...post], lid]), iges(own, { groups: false })), none);
  // Rounding can be a gap in only one of the files. Two sides of the plate and the lid lie on each other.
  assert.deepEqual(await run(iges(own, { groups: false, gap: 0.0003 }), iges(own, { groups: false, gap: 0.0008 })), none);
  // One box in the row falls into its six sides.
  const row = (gap) => iges([Array.from({ length: 12 }, (_, i) => [[30 * i, 0, 0], [9, 9, 9], i ? 0 : gap])]);
  assert.equal((await model(row(0.05), "mm", kernel)).parts.length, 17);
  assert.deepEqual(await run(row(0.0003), row(0.0008)), none);
  // An edit beside that is one change. The edited part did not go, it is in a larger group now.
  const far = [[[90, 0, 0], [5, 5, 5]]], taller = [[[60, 0, 0], [5, 5, 22]]], moved = [[[63, 0, 0], [5, 5, 20]]];
  for (const now of [taller, moved])
    assert.deepEqual((await run(iges([...own, far]), iges([[...plate, ...lid, ...now], far]))).found, ["geometry_modified"]);
  assert.deepEqual((await run(iges(own), iges([[...plate, ...lid, ...moved]]))).found, ["position_modified"]);
  assert.deepEqual((await run(iges(own), iges([...one, far]))).found, ["added", "quantity_changed"]);
});
