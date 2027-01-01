import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../src/formats/compare.ts";
import { standardBytes } from "../src/formats/limits.ts";
import { Unsupported } from "../src/formats/unsupported.ts";

const noCad = () => {
  throw new Error("Unexpected CAD reader");
};
const file = (name, text) => ({ name, bytes: typeof text === "string" ? new TextEncoder().encode(text) : text });
const run = (base, head) => compare(base, head, noCad);
const texts = ({ report }) => (report.remarks ?? []).map(({ text }) => text).join(" ");
const list = ({ report }) => report.changes.map(({ name, category, field, before, after }) => [name, category, field, before, after].filter((v) => v !== undefined).join(" | "));
async function same(base, head, what) {
  const result = await run(base, head);
  assert.deepEqual(list(result), [], what);
  return result;
}

const page = `width="100mm" height="80mm" viewBox="0 0 100 80"`;
const svg = (body, attributes = page, before = "") =>
  file("part.svg", `${before}<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ${attributes}>${body}</svg>`);
const red = (body) => `<g fill="none" stroke="red">${body}</g>`;
const cut = (body, type = "svg") => svg(red(body), page, type === "svg" ? "" : type);
const plate = `<rect id="plate" x="10" y="10" width="60" height="40" rx="5"/>`;
const hole = `<circle id="hole" cx="25" cy="30" r="4"/>`;
const slot = `<path id="slot" d="M40 20h15v6H40z"/>`;

const project = (shapes, settings = "", attributes = `MirrorX="False" MirrorY="False"`) =>
  file("part.lbrn2", `<?xml version="1.0" encoding="UTF-8"?><LightBurnProject AppVersion="1.7.08" FormatVersion="1" ${attributes}>${settings}${shapes}</LightBurnProject>`);
const shape = (type, attributes, x = 0, y = 0, inside = "") => `<Shape Type="${type}" CutIndex="0" ${attributes}><XForm>1 0 0 1 ${x} ${y}</XForm>${inside}</Shape>`;
const outline = (corners, x = 0, y = 0) => shape("Path", "", x, y,
  `<VertList>${corners.map(([p, q]) => `V${p} ${q}c0x1c1x1`).join("")}</VertList><PrimList>${corners.map((_, i) => `L${i} ${(i + 1) % corners.length}`).join("")}</PrimList>`);
const lbPlate = shape("Rect", `W="60" H="40" Cr="5"`, 40, 50), lbHole = shape("Ellipse", `Rx="4" Ry="4"`, 25, 50);
const lbSlot = outline([[40, 60], [55, 60], [55, 54], [40, 54]]);

const dxf = (...entities) => file("part.dxf", ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
  ...entities.flat(), "0", "ENDSEC", "0", "EOF"].join("\n"));
let handle = 0;
const entity = (type, ...pairs) => ["0", type, "5", (++handle).toString(16), "8", "CUT", ...pairs];
const line = (x, y, u, v) => entity("LINE", 10, x, 20, y, 11, u, 21, v);
const arc = (x, y, r, from, to) => entity("ARC", 10, x, 20, y, 40, r, 50, from, 51, to);
const circle = (x, y, r) => entity("CIRCLE", 10, x, 20, y, 40, r);
// The plate from (10, 30) to (70, 70) as single lines and arcs, as many programs export it
const looseDxf = [line(15, 30, 65, 30), line(70, 35, 70, 65), line(65, 70, 15, 70), line(10, 65, 10, 35),
  arc(15, 35, 5, 180, 270), arc(65, 35, 5, 270, 0), arc(65, 65, 5, 0, 90), arc(15, 65, 5, 90, 180)];
const bulge = Math.tan(Math.PI / 8);
const joinedDxf = entity("LWPOLYLINE", 90, 8, 70, 1, ...[[15, 30], [65, 30, 1], [70, 35], [70, 65, 1], [65, 70], [15, 70, 1], [10, 65], [10, 35, 1]]
  .flatMap(([x, y, bent]) => [10, x, 20, y, 42, bent ? bulge : 0]));

test("SVG: equal drawings have no changes, however they are written", async () => {
  const all = cut(plate + hole + slot);
  await same(all, all, "the same file");
  const pairs = {
    "a path instead of a rectangle": [plate, `<path d="M15 10H65a5 5 0 0 1 5 5V45A5 5 0 0 1 65 50L15 50a5,5,0,0,1-5-5v-30a5 5 0 0 1 5-5"/>`],
    "a circle of two arcs": [hole, `<path d="M21 30a4 4 0 1 0 8 0a4 4 0 1 0-8 0z"/>`],
    "a circle of four arcs, with flags that touch": [hole, `<path d="M29 30a4 4 0 014 0" display="none"/><path d="M29 30A4 4 0 0125 34 4 4 0 0121 30 4 4 0 0125 26 4 4 0 0129 30z"/>`],
    "an ellipse with equal radii": [hole, `<ellipse cx="25" cy="30" rx="4" ry="4"/>`],
    "a polygon": [slot, `<polygon points="40,20 55,20 55,26 40,26"/>`],
    "another first corner and direction": [slot, `<path d="M55 26V20H40V26Z"/>`],
    "a straight curve": [slot, `<path d="M40 20C45 20 50 20 55 20Q55 23 55 26H40z"/>`],
    "a quadratic curve": [`<path d="M10 10Q20 0 30 10T50 10"/>`, `<path d="M10 10c6.666666667-6.666666667 13.333333333-6.666666667 20 0S43.333333333 16.666666667 50 10"/>`],
    "nested transforms": [hole, `<g transform="translate(20 10)"><g transform="scale(2) rotate(90)"><circle cx="10" cy="-2.5" r="2"/></g></g>`],
    "a stretched circle": [`<ellipse cx="20" cy="20" rx="10" ry="5"/>`, `<circle r="5" transform="matrix(2 0 0 1 20 20)"/>`],
    "a copy": [hole, `<defs><circle id="c" r="4"/></defs><use xlink:href="#c" x="25" y="30"/>`],
    "a symbol with its own frame": [slot, `<symbol id="s" viewBox="0 0 30 12"><path d="M0 0H30V12H0z"/></symbol><use href="#s" x="40" y="20" width="15" height="6"/>`],
    "colors written in another way": [hole, `<circle cx="25" cy="30" r="4" style="stroke:#F00;fill:none"/><style/>`],
  };
  for (const [what, [a, b]] of Object.entries(pairs)) await same(cut(a), cut(b), what);
  await same(all, svg(`<style>/* a */ .a,.b{fill:none;stroke:rgb(255, 0, 0)}</style>` + [plate, hole, slot].map((one) => one.replace("/>", ` class="a"/>`)).join("")), "a style sheet");
  const factors = { in: 25.4, cm: 10, pt: 25.4 / 72, px: 25.4 / 96, "": 25.4 / 96 };
  for (const [unit, mm] of Object.entries(factors)) {
    const scaled = svg(red(`<g transform="scale(${1 / mm})">${plate + hole + slot}</g>`), `width="${100 / mm}${unit}" height="${80 / mm}${unit}" viewBox="0 0 ${100 / mm} ${80 / mm}"`);
    await same(all, scaled, "in " + unit);
  }
});

test("SVG: a moved, resized, added, removed or recolored shape is one change", async () => {
  const old = plate + hole + slot;
  for (const [what, now, expected] of [
    ["moved", old.replace(`cx="25"`, `cx="28"`), ["circle hole | property_changed | center (mm) | 25, 50 | 28, 50"]],
    ["resized", old.replace(`r="4"`, `r="4.5"`), ["circle hole | property_changed | radius (mm) | 4 | 4.5"]],
    ["added", old + `<circle id="new" cx="60" cy="40" r="2"/>`, ["circle new | added"]],
    ["removed", plate + slot, ["circle hole | removed"]],
    ["recolored", plate + slot + hole.replace("/>", ` stroke="blue"/>`), ["circle hole | property_changed | layer | #ff0000 | #0000ff"]],
  ]) assert.deepEqual(list(await run(cut(old), cut(now))), expected, what);
  const layer = (name) => cut(`<g inkscape:groupmode="layer" inkscape:label="${name}">${hole}</g>`);
  assert.deepEqual(list(await run(layer("Cut"), layer("Mark"))), ["circle hole | property_changed | layer | Cut (#ff0000) | Mark (#ff0000)"]);
  // More room below the drawing moves nothing.
  await same(cut(old), svg(red(old), `width="100mm" height="120mm" viewBox="0 0 100 120"`));
});

test("SVG: sizes are those of the file, and an assumed one is said", async () => {
  const size = async (attributes, before) => {
    const result = await run(svg(red(hole), attributes, before), svg(red(hole.replace(`r="4"`, `r="8"`)), attributes, before));
    return [+result.report.changes[0].before, /units per inch/.test(texts(result)) && Number(/at (\d+) units/.exec(texts(result))[1])];
  };
  const illustrator = "<!-- Generator: Adobe Illustrator 27.0, SVG Export Plug-In -->";
  for (const [attributes, before, expected] of [
    [page, "", [4, false]],
    [`width="200mm" viewBox="0 0 100 80"`, "", [8, false]],
    [`width="200mm" height="80mm" viewBox="0 0 100 80"`, "", [4, false]],
    [`width="3.9370079in" height="3.1496063in" viewBox="0 0 100 80"`, "", [4, false]],
    [`viewBox="0 0 96 96"`, "", [1.058333, 96]],
    [`width="100%" height="100%" viewBox="0 0 96 96"`, "", [1.058333, 96]],
    [`viewBox="0 0 96 96"`, illustrator, [1.411111, 72]],
    [page, illustrator, [4, false]],
  ]) {
    const [radius, assumed] = await size(attributes, before);
    assert.ok(Math.abs(radius - expected[0]) < 1e-5, `${attributes}: ${radius}`);
    assert.equal(assumed, expected[1], attributes);
  }
});

test("SVG: what is not compared is counted", async () => {
  const other = `<text x="5" y="5">A</text><image href="a.png" width="5" height="5"/><script>x()</script><circle r="3" visibility="hidden"/><rect width="3" height="3" stroke="none"/>` +
    `<g clip-path="url(#c)" mask="url(#m)"><path d="M0 0H9" filter="url(#f)" marker-end="url(#a)"/></g><path d="M4 4"/>`;
  const result = await same(cut(hole + other), cut(hole + other));
  assert.equal(texts(result), "Left out: 1 empty shape, 1 image, 1 text. The same in both files. Not compared: 1 clip, 1 filter, 2 hidden objects, 1 line marker, 1 mask, 1 script.");
  assert.match(texts(await run(cut(hole + other), cut(hole + other.replace(">A<", ">B<")))), /1 text differs/);
  assert.match(texts(await run(cut(hole + `<style>g > circle{stroke:blue}</style>`), cut(hole))), /Not compared in the old file: 1 style rule\. In the new one: nothing/);
});

test("LightBurn: equal projects have no changes, and the older format reads the same", async () => {
  const all = project(lbPlate + lbHole + lbSlot);
  await same(all, all);
  const corner = (x, y) => `<V vx="${x}" vy="${y}" c0x="1" c0y="0" c1x="1" c1y="0"/>`;
  const old = [[40, 60], [55, 60], [55, 54], [40, 54]].map(([x, y]) => corner(x, y)).join("") + [2, 0, 3, 1].map((i) => `<P T="L" p0="${i}" p1="${(i + 1) % 4}"/>`).join("");
  const path = (corners, order) => shape("Path", "", 0, 0, `<VertList>${corners}</VertList><PrimList>${order}</PrimList>`);
  const curve = (order) => path("V0 0c0x0c0y5c1x1V10 0c0x1c1x10c1y5S", order);
  for (const [what, a, b] of [
    ["lbrn", lbSlot, shape("Path", "", 0, 0, old)],
    ["a closed line", lbSlot, shape("Path", "", 0, 0, `<VertList>V40 60V55 60V55 54V40 54</VertList><PrimList>LineClosed</PrimList>`)],
    ["a group", lbHole, `<Shape Type="Group"><XForm>0 1 -1 0 25 50</XForm><Children>${shape("Ellipse", `Rx="4" Ry="4"`)}</Children></Shape>`],
    ["a shared outline", outline([[0, 0], [9, 0], [0, 9]]) + outline([[0, 0], [9, 0], [0, 9]], 30),
      outline([[0, 0], [9, 0], [0, 9]]).replace(`CutIndex="0"`, `CutIndex="0" VertID="3" PrimID="7"`) + shape("Path", `VertID="3" PrimID="7"`, 30)],
    ["the outline of a text", outline([[0, 0], [9, 0], [0, 9]]) + shape("Text", `Str="A"`), shape("Text", `Str="A"`, 0, 0,
      outline([[0, 0], [9, 0], [0, 9]]).replace("<Shape", "<BackupPath").replace("</Shape", "</BackupPath").replace(`CutIndex="0"`, `VertID="1" PrimID="1"`)) + shape("Path", `VertID="1" PrimID="1"`)],
    ["the order of its lines", curve("B0 1L1 0"), curve("L1 0B0 1")],
    ["a handle without its zero", path("V-5 0c0x-2.2385763c0y0c1x1V0 5c0x1c1x0c1y2.2385763", "B0 1L1 0"), path("V-5 0c0x-2.2385763c1x1V0 5c0x1c1y2.2385763", "B0 1L1 0")],
  ]) await same(project(a), { ...project(b), name: what === "lbrn" ? "part.lbrn" : "part.lbrn2" }, what);
});

test("LightBurn: one shape is one change, and cut settings are only said to differ", async () => {
  const old = lbPlate + lbHole + lbSlot, base = project(old);
  for (const [what, now, expected] of [
    ["moved", old.replace("25 50", "28 50"), ["ellipse #2 | property_changed | center (mm) | 25, 50 | 28, 50"]],
    ["resized", old.replace(`Rx="4" Ry="4"`, `Rx="5" Ry="5"`), ["ellipse #2 | property_changed | radius (mm) | 4 | 5"]],
    ["added", old + shape("Ellipse", `Rx="2" Ry="2"`, 60, 40), ["ellipse #4 | added"]],
    ["removed", lbPlate + lbSlot, ["ellipse #2 | removed"]],
    ["layer", old.replace(`CutIndex="0" Rx`, `CutIndex="2" Rx`), ["ellipse #2 | property_changed | layer | C00 | C02"]],
  ]) assert.deepEqual(list(await run(base, project(now))), expected, what);
  const setting = (speed) => `<CutSetting type="Cut"><index Value="0"/><name Value="Outline"/><speed Value="${speed}"/></CutSetting>`;
  const said = async (a, b) => texts(await same(project(old, setting(a)), project(old, setting(b))));
  assert.equal(await said(10, 10), "Cut settings such as speed and power were not compared.");
  assert.match(await said(10, 20), /They are not written the same in both files/);
  const text = (words) => project(lbHole + shape("Text", `Str="${words}" H="10"`) + shape("Polygon", `N="6" Rx="5" Ry="5"`));
  assert.match(texts(await same(text("A"), text("B"))), /^Left out: 1 polygon, 1 text\. 1 text differs\./);
});

test("a cut file compares with the DXF of the same drawing", async () => {
  const drawing = cut(plate + hole), laser = project(lbPlate + lbHole);
  for (const [what, other] of [["single lines", dxf(...looseDxf, circle(25, 50, 4))], ["one outline", dxf(joinedDxf, circle(25, 50, 4))]])
    for (const one of [drawing, laser]) for (const pair of [[one, other], [other, one]])
      assert.match(texts(await same(...pair, what)), /Layers and colors were not compared/);
  await same(drawing, laser);
  // Only the line and the arcs that changed are listed, whatever way each file joins them.
  const moved = dxf(...looseDxf, circle(27, 50, 4));
  assert.deepEqual(list(await run(drawing, moved)).map((row) => row.split(" | ").slice(1).join(" | ")), ["property_changed | center (mm) | 25, 50 | 27, 50"]);
});

test("damaged, renamed, empty and hostile cut files are refused with fixed words", async () => {
  const good = { svg: cut(plate), lbrn2: project(lbPlate) };
  const secret = "SECRET";
  const deep = (n) => "<g>".repeat(n) + "</g>".repeat(n);
  const laugh = `<defs><g id="a0">${hole}</g>${Array.from({ length: 12 }, (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(10)}</g>`).join("")}</defs><use href="#a12"/>`;
  const entities = `<!DOCTYPE svg [<!ENTITY a "${secret}"><!ENTITY b "&a;&a;">]>`;
  const body = new TextDecoder().decode(good.svg.bytes), lb = new TextDecoder().decode(good.lbrn2.bytes);
  for (const [what, bad, message, unsupported] of [
    ["cut off", file("a.svg", body.slice(0, -10)), /cannot be read/],
    ["cut off project", file("a.lbrn2", lb.slice(0, -10)), /cannot be read/],
    ["empty", file("a.svg", ""), /non-empty/],
    ["an empty drawing", svg(""), /no shapes/, true],
    ["only text", svg(`<text>${secret}</text>`), /only texts/, true],
    ["a renamed DXF", file("a.svg", dxf(circle(1, 1, 1)).bytes), /cannot be read/],
    ["a renamed project", file("a.svg", lb), /not an SVG/],
    ["a renamed SVG", file("a.lbrn", body), /not a LightBurn project/],
    ["too large", { name: "a.svg", bytes: { length: standardBytes + 1, subarray: () => new Uint8Array() } }, /100 MB/],
    ["entities", svg(red(hole), page, entities), /XML entities/, true],
    ["an unknown entity", cut(hole + "&a;"), /cannot be read/],
    ["copies of copies", cut(laugh), /too complex/],
    ["a copy of itself", cut(`<g id="a"><use href="#a"/></g>`), /inside itself/],
    ["too many shapes", cut(`<path d="M0 0h9"/>`.repeat(15001)), /at most 15,000 shapes/],
    ["too deep", cut(hole + deep(200)), /nested/],
    ["a shape from elsewhere", cut(hole + `<use href="https://example.com/${secret}.svg#a"/>`), /another file/, true],
    ["a missing shape", cut(hole + `<use href="#${secret}"/>`), /missing/],
    ["a bad path", cut(`<path d="M0 0L${secret}"/>`), /path cannot be read/],
    ["a path that starts nowhere", cut(`<path d="L5 5"/>`), /path cannot be read/],
    ["a bad transform", cut(`<g transform="${secret}(1)">${hole}</g>`), /transform cannot be read/],
    ["a huge number", cut(`<circle r="1e400"/>`), /length cannot be read/],
    ["a length of the font", cut(`<circle r="2em"/>`), /depend on a font/, true],
    ["a place in CSS", cut(hole.replace("/>", ` style="transform:scale(2)"/>`)), /with CSS/, true],
    ["a shape that a sheet can hide", cut(`<style>@media print{circle{display:none}}</style>` + hole), /with CSS/, true],
    ["an unknown element", cut(hole + `<mesh/>`), /not supported/, true],
    ["a bad vertex", project(lbSlot.replace("V40", "V" + secret)), /cannot be read/],
    ["a missing vertex", project(lbSlot.replace("L0 1", "L0 9")), /cannot be read/],
    ["a list that is nowhere", project(shape("Path", `VertID="5" PrimID="5"`)), /cannot be read/],
    ["a curve without a handle", project(shape("Path", "", 0, 0, `<VertList>V0 0c0x5V9 0</VertList><PrimList>B0 1</PrimList>`)), /a curve, which cannot be read exactly/, true],
    ["a handle that can mean none", project(shape("Path", "", 0, 0, `<VertList>V0 0c0x1V9 0c1x5</VertList><PrimList>B0 1</PrimList>`)), /a curve, which cannot be read exactly/, true],
    ["a negative corner", project(shape("Rect", `W="9" H="9" Cr="-2"`)), /corner radius/, true],
    ["an unknown shape", project(shape(secret, "")), /unknown type/, true],
  ]) {
    const other = /lbrn/.test(bad.name) ? good.lbrn2 : good.svg;
    for (const pair of [[bad, other], [other, bad]]) await assert.rejects(run(...pair), (error) => {
      assert.match(error.message, message, what);
      assert.ok(!error.message.includes(secret), what);
      assert.equal(error instanceof Unsupported, !!unsupported, what);
      return true;
    });
  }
  // A document type without a definition of its own is usual, and nothing is loaded for it.
  await same(good.svg, svg(red(plate), page, `<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">`));
});
