import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "../compare.ts";
import { asText, isBinary } from "./binary.ts";

const encode = (text) => new TextEncoder().encode(text);
const plate = (x = 40) => [0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1018", 9, "$DWGCODEPAGE", 3, "ANSI_1252", 9, "$INSUNITS", 70, 4, 9, "$HANDSEED", 5, "FF", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
  0, "LINE", 5, "1", 8, "Stäbe", 62, 1, 10, 0.1, 20, -1e-7, 11, x, 21, 1 / 3, 0, "CIRCLE", 5, "2", 8, "0", 420, 255, 10, 5, 20, 5, 40, 2.5,
  0, "MTEXT", 5, "3", 8, "0", 10, 1, 20, 1, 40, 2, 1, "two\nlines \\S+0.1^-0.1;", 310, "00FFA0", 1000, "note", 1040, 2.5, 1070, 7, 1071, -70000, 0, "ENDSEC", 0, "EOF"];
const text = (tags) => Buffer.from(tags.map((value) => (typeof value === "string" ? value.replaceAll("^", "^ ").replaceAll("\n", "^J") : value)).join("\n") + "\n", "latin1");
// As a CAD program packs it. In release 12 a code takes one byte, or three from 255 on.
function packed(tags, wide = true) {
  const parts = [encode("AutoCAD Binary DXF\r\n\x1a\0")], number = (size, write) => { const view = new DataView(new ArrayBuffer(size)); write(view); return Buffer.from(view.buffer); };
  for (let i = 0; i < tags.length; i += 2) {
    const [code, value] = [tags[i], tags[i + 1]], short = number(2, (view) => view.setUint16(0, code, true));
    parts.push(wide ? short : code < 255 ? Buffer.of(code) : Buffer.concat([Buffer.of(255), short]));
    if (code === 310) parts.push(Buffer.of(value.length / 2), Buffer.from(value, "hex"));
    else if (typeof value === "string") parts.push(Buffer.from(value + "\0", "latin1"));
    else if ([420, 1071].includes(code)) parts.push(number(4, (view) => view.setInt32(0, value, true)));
    else if ([62, 70, 1070].includes(code)) parts.push(number(2, (view) => view.setInt16(0, value, true)));
    else parts.push(number(8, (view) => view.setFloat64(0, value, true)));
  }
  return new Uint8Array(Buffer.concat(parts));
}
const noCad = async () => assert.fail("no CAD kernel needed here");
const run = (a, b) => compare({ name: "a.dxf", bytes: new Uint8Array(a) }, { name: "b.dxf", bytes: new Uint8Array(b) }, noCad);

test("a binary DXF is the same drawing as its text, in both ways to pack it", async () => {
  for (const wide of [true, false]) {
    const bytes = packed(plate(), wide);
    assert.ok(isBinary(bytes) && !isBinary(text(plate())));
    assert.equal(asText(bytes), text(plate()).toString("latin1"));
    const noted = [999, "made by hand", ...plate()];
    assert.equal(asText(packed(noted, wide)), text(noted).toString("latin1"));
    const same = await run(text(plate()), bytes);
    assert.deepEqual([same.report.changes, same.scene.head.length, same.report.remarks?.filter(({ differs }) => differs) ?? []], [[], 2, []]);
    assert.deepEqual((await run(bytes, text(plate(41)))).report.changes.map(({ name, before, after }) => [name, before, after]), (await run(text(plate()), text(plate(41)))).report.changes.map(({ name, before, after }) => [name, before, after]));
  }
});

test("a number that a program writes as 2.0 is the same as 2", async () => {
  const added = (number) => plate().flatMap((value, i, all) => (all[i - 1] === 1040 && i % 2 ? [value, 460, 1, 1010, 3] : [value])).map((value, i, all) => ([1040, 460, 1010].includes(all[i - 1]) && i % 2 ? number(value) : value));
  const differ = async (a, b) => (await run(a, b)).report.remarks?.filter(({ differs }) => differs).length ?? 0;
  assert.equal(await differ(text(added((n) => n.toFixed(1))), packed(added((n) => n))), 0);
  assert.equal(await differ(text(added((n) => n.toFixed(1))), packed(added((n) => n + 0.001))), 1);
});

test("a ^ that is half a letter stays so", () => {
  const tags = [0, "SECTION", 2, "HEADER", 9, "$DWGCODEPAGE", 3, "ANSI_932", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 1, "\x83\x5e^", 0, "EOF"];
  assert.match(asText(packed(tags)), /\nタ\^ \n/);
});

test("a binary DXF that is cut off or damaged is refused, and quickly", async () => {
  for (const wide of [true, false]) {
    const bytes = packed(plate(), wide);
    for (let length = 18; length < bytes.length; length++) await assert.rejects(run(bytes.slice(0, length), bytes), /^Error: Incomplete binary DXF/, `${length}`);
    const zeros = new Uint8Array(50e6);
    zeros.set(bytes.subarray(0, 60));
    await assert.rejects(run(zeros, bytes), /^Error: Incomplete binary DXF/);
  }
  const unknown = packed([0, "SECTION", 2, "ENTITIES", 85, "?", 0, "ENDSEC", 0, "EOF"]);
  await assert.rejects(run(unknown, unknown), /cannot be read\. Save the drawing as a text \(ASCII\) DXF\.$/);
  // A line of the text that was made here would say nothing.
  const broken = packed([0, "SECTION", 2, "ENTITIES", 0, "LINE", 5, "1", 8, "0", 10, 0, 20, 0, 11, 1, 0, "ENDSEC", 0, "EOF"]);
  await assert.rejects(run(broken, broken), (error) => /LINE/.test(error.message) && !/line \d/.test(error.message));
});

test("a binary DXF has to fit in 100 MB as text, like any other", () => {
  const [start, end] = [packed(plate(), false).subarray(0, -5), Buffer.from("\0EOF\0")], counts = Buffer.alloc(33e6);
  counts.fill(Buffer.of(70, 0, 128)); // three bytes that become ten: 70 and -32768
  assert.throws(() => asText(new Uint8Array(Buffer.concat([start, counts, end]))), /too large\. Written as text, it takes more than 100 MB/);
  assert.ok(asText(new Uint8Array(Buffer.concat([start, counts.subarray(0, 3e6), end]))).endsWith("-32768\n0\nEOF\n"));
});
