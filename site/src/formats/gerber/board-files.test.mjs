import test from "node:test";
import assert from "node:assert/strict";
import { BufferAttribute, BufferGeometry, Mesh, PerspectiveCamera, Raycaster, Vector2 } from "three";
import { compare } from "../compare.ts";
import { Unsupported } from "../unsupported.ts";
import { centerLine, pickLine, viewHeight } from "../../lib/lines.ts";

const noCad = () => {
  throw new Error("Unexpected CAD reader");
};
const file = (text, name) => ({ name, bytes: new TextEncoder().encode(text) });
const run = (base, head, name = "top.gbr", other = name) => compare(file(base, name), file(head, other), noCad);
const list = ({ report }) => report.changes.map(({ name, category, field, before, after }) => [name, category, field, before, after].filter((v) => v !== undefined).join(" | "));
const texts = ({ report }) => (report.remarks ?? []).map(({ text }) => text).join(" ");
async function rows(base, head, expected, name) {
  const result = await run(base, head, name);
  assert.deepEqual(list(result), expected);
  return result;
}

const head = "%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,0.5*%\n%ADD11R,1.6X0.8*%\n";
const mm = (v) => Math.round(v * 1e6);
const to = (x, y, d) => `X${mm(x)}Y${mm(y)}D0${d}*\n`;
const pads = [[5, 5], [10, 5], [15, 5], [20, 5], [20, 12], [5, 12]];
const flashes = (list) => "D11*\n" + list.map(([x, y]) => to(x, y, 3)).join("");
const track = (x, y, u, v) => "D10*\nG01*\n" + to(x, y, 2) + to(u, v, 1);
const area = (x) => "G36*\n" + to(30, 2, 2) + to(x, 2, 1) + to(x, 9, 1) + to(30, 9, 1) + to(30, 2, 1) + "G37*\n";
const layer = (body, start = head) => start + body + "M02*\n";
const board = flashes(pads) + track(5, 5, 20, 12) + area(40);

test("a moved pad, a new track and a wider aperture are listed, and nothing else", async () => {
  await rows(layer(board), layer(board), []);
  await rows(layer(board), layer(flashes(pads.with(2, [15.3, 5])) + track(5, 5, 20, 12) + area(40)), ["pad 3 | property_changed | center (mm) | 15, 5 | 15.3, 5"]);
  await rows(layer(board), layer(board + track(1, 1, 3, 1)), ["track 2 | added"]);
  await rows(layer(board), layer(flashes(pads.slice(1)) + track(5, 5, 20, 12) + area(40)), ["pad 1 | removed"]);
  await rows(layer(board), layer(board, head.replace("C,0.5", "C,0.6")), ["track 1 | property_changed | width (mm) | 0.5 | 0.6"]);
  const wider = list(await run(layer(board), layer(board, head.replace("1.6X0.8", "1.8X0.8"))));
  assert.equal(wider.length, pads.length);
  for (const row of wider) assert.match(row, /shape \| rectangle 1\.6 × 0\.8 mm \| rectangle 1\.8 × 0\.8 mm$/);
  const grown = list(await run(layer(board), layer(flashes(pads) + track(5, 5, 20, 12) + area(41))));
  assert.equal(grown.length, 1);
  assert.match(grown[0], /^area 1 \| property_changed/);
});

test("the order, the numbers of apertures, the unit and a moved board are no changes", async () => {
  await rows(layer(board), layer(area(40) + track(20, 12, 5, 5) + flashes(pads.toReversed())), []);
  await rows(layer(board), layer(board.replaceAll("D11*", "D31*"), head.replace("D11R", "D31R")), []);
  const inch = layer(board.replace(/([XY])(\d+)/g, (_, axis, v) => axis + Math.round(v / 2540)), "%FSLAX24Y24*%\n%MOIN*%\n%ADD10C,0.0197*%\n%ADD11R,0.063X0.0315*%\n");
  assert.match(texts(await rows(layer(board), inch, [])), /only by the rounding of the files/);
  // A stroke of 0.000101 mm is one of 0.000076 mm in inches, which is a dot.
  const tiny = board + track(1.000011, 1, 1.000112, 1), fine = [layer(tiny), layer(tiny.replace(/([XY])(\d+)/g, (_, axis, v) => axis + Math.round(v / 25.4)),
    "%FSLAX26Y26*%\n%MOIN*%\n%ADD10C,0.01968504*%\n%ADD11R,0.06299213X0.03149606*%\n")];
  for (const pair of [fine, fine.toReversed()]) assert.equal(texts(await rows(...pair, [])), "");
  await rows(layer(board), fine[1], ["pad 7 | added"]);
  // Rounded to 0.00254 mm, a stroke of 0.0026 mm is one of 0.00508 mm, and one of 0.0024 mm is a dot.
  const coarse = (text) => layer(text.replace(/([XY])(\d+)/g, (_, axis, v) => axis + Math.round(v / 2540)), "%FSLAX24Y24*%\n%MOIN*%\n%ADD10C,0.0197*%\n%ADD11R,0.063X0.0315*%\n");
  const short = board + track(2.5387, 1, 2.5413, 1), dot = board + track(2.5388, 1, 2.5412, 1);
  for (const [text, by] of [[short, "0.0013"], [dot, "0.0024"]])
    for (const pair of [[layer(text), coarse(text)], [coarse(text), layer(text)]])
      assert.ok(texts(await rows(...pair, [])).includes(`only by the rounding of the files, by ${by} mm or less`));
  const more = board + flashes([[8, 20], [12, 20], [17, 21], [3, 24]]);
  const moved = await rows(layer(more), layer(more.replace(/X(\d+)Y(\d+)/g, (_, x, y) => `X${+x + mm(12)}Y${+y + mm(7)}`)), []);
  assert.ok(moved.report.registration);
  const grid = (x, y) => layer(flashes(Array.from({ length: 600 }, (_, i) => [x + 2.5 * (i % 25), y + 2 * Math.floor(i / 25)])));
  assert.ok((await rows(grid(5, 5), grid(16, 8), [])).report.registration, "hundreds of equal pads");
});

test("a pad keeps the pin that the file names", async () => {
  const named = (x, u) => layer([x, u, 20].map((v, i) => `%TO.P,U1,${i + 1}*%\n` + flashes([[v, 5]])).join("") + "%TD*%\n" + flashes(pads.slice(4)));
  // By place alone, each would be the other one.
  await rows(named(8, 10), named(9.6, 8.4), ["pad U1.1 | property_changed | center (mm) | 8, 5 | 9.6, 5", "pad U1.2 | property_changed | center (mm) | 10, 5 | 8.4, 5"]);
});

test("macros, repeats, blocks and turned apertures draw what the plain commands draw", async () => {
  const plain = layer(flashes([[5, 5], [8, 5], [5, 9], [8, 9]]));
  await rows(plain, layer("%SRX2Y2I3J4*%\n" + flashes([[5, 5]]) + "%SR*%\n"), []);
  await rows(plain, layer("%ABD20*%\n" + flashes([[0, 0], [3, 0]]) + "%AB*%\nD20*\n" + to(5, 5, 3) + to(5, 9, 3)), []);
  await rows(plain, layer("%LR90*%\n" + flashes([[5, 5], [8, 5], [5, 9], [8, 9]]), head.replace("1.6X0.8", "0.8X1.6")), []);
  const macro = "%AMBOX*\n0 a comment*\n$3=$1x2*\n21,1,$3,$2,0,0,0*%\n";
  await rows(plain, layer(flashes([[5, 5], [8, 5], [5, 9], [8, 9]]), head.replace("%ADD11R,1.6X0.8*%", macro + "%ADD11BOX,0.8X0.8*%")), []);
});

test("an arc is read in both quadrant modes, and what is erased is not what is drawn", async () => {
  const arc = (mode, i) => "D10*\n" + mode + "*\nG03*\n" + to(10, 0, 2) + `X0Y${mm(10)}I${mm(i)}J0D01*\n`;
  await rows(layer(arc("G75", -10)), layer(arc("G74", 10)), []);
  const erased = await run(layer(board), layer(board.replace("D10*", "%LPC*%\nD10*")));
  assert.ok(erased.report.changes.some(({ name }) => /^track/.test(name)));
  const [dark, clear] = [area(40), "%LPC*%\n" + flashes([[35, 5]]) + "%LPD*%\n"];
  assert.match(texts(await run(layer(dark + clear), layer(clear + dark))), /draw and erase in another order/);
});

const drill = (holes, { unit = "METRIC", tools = "T1C0.8\nT2C1.2\n" } = {}) => `M48\n${unit}\n${tools}%\nG90\nG05\n${holes}T0\nM30\n`;
const holes = "T1\nX5.0Y5.0\nX10.0Y5.0\nX15.0Y5.0\nT2\nX5.0Y12.0\nX20.0Y12.0G85X24.0Y12.0\n";

test("a moved hole, a new hole and another drill size are listed, and nothing else", async () => {
  const check = (head, expected, options) => rows(drill(holes), drill(head, options), expected, "board.drl");
  await check(holes, []);
  await check(holes.replace("X10.0Y5.0", "X10.4Y5.0"), ["hole 2 | property_changed | center (mm) | 10, 5 | 10.4, 5"]);
  await check(holes.replace("T2\n", "X30.0Y5.0\nT2\n"), ["hole 4 | added"]);
  await check(holes, ["hole 4 | property_changed | diameter (mm) | 1.2 | 1.3", "slot 1 | property_changed | width (mm) | 1.2 | 1.3"], { tools: "T1C0.8\nT2C1.3\n" });
  await check(holes.replace("X20.0Y12.0G85X24.0Y12.0", "G00X20.0Y12.0\nM15\nG01X24.0Y12.0\nM16\nG05"), []);
});

test("holes that are plated now and were not are one row for each size", async () => {
  const said = (...of) => `T1C0.8\nT2C1.2\n`.replace(/^T/gm, () => `${of.shift()}\nT`), kicad = (word) => `; #@! TA.AperFunction,${word},ComponentDrill`;
  const places = "T1\nX5.0Y5.0\nX10.0Y5.0\nX15.0Y5.0\nT2\nX5.0Y12.0\n", board = (tools, body = places) => drill(body, { tools });
  const [both, none] = [board(said(kicad("Plated,PTH"), kicad("Plated,PTH"))), board(said(kicad("NonPlated,NPTH"), kicad("NonPlated,NPTH")))];
  const small = "3 holes of 0.8 mm | property_changed | plating | plated | not plated", large = "hole 4 | property_changed | plating | plated | not plated";
  const all = await rows(both, none, [small, large], "board.drl");
  assert.equal(all.report.changes[0].occ.head.length, 3);
  await rows(both, board(said(kicad("Plated,PTH"), kicad("NonPlated,NPTH"))), [large], "board.drl");
  // EasyEDA says it once for the tools after it, KiCad also for the whole file.
  await rows(both, board(";TYPE=NON_PLATED\n" + said("", "").replace(/^\n/gm, "")), [small, large], "board.drl");
  const whole = (word) => drill(places, { unit: `; #@! TF.FileFunction,${word}\nMETRIC` });
  await rows(whole("Plated,1,2,PTH"), whole("NonPlated,1,2,NPTH"), [small, large], "board.drl");
  // Another size or place keeps its own row, and a file that does not say it is no change.
  await rows(both, none.replace("X15.0", "X15.3").replace("C1.2", "C1.3"), [small, "hole 3 | property_changed | center (mm) | 15, 5 | 15.3, 5", large, "hole 4 | property_changed | diameter (mm) | 1.2 | 1.3"], "board.drl");
  // It is still the same hole when another one comes before it, and when the tool says its size once more.
  const more = board(said(kicad("Plated,PTH"), kicad("NonPlated,NPTH")).replace("C1.2", "C1.3"), places.replace("T1\n", "T1C0.8\n").replace("T2", "X30.0Y5.0\nT2"));
  await rows(both, more, ["hole 5 | property_changed | plating | plated | not plated", "hole 5 | property_changed | diameter (mm) | 1.2 | 1.3", "hole 4 | added"], "board.drl");
  for (const silent of [board("T1C0.8\nT2C1.2\n"), whole("MixedPlating,1,2")]) {
    await rows(both, silent, [], "board.drl");
    await rows(silent, none, [], "board.drl");
  }
});

test("the numbers of a drill file are read with and without zeros", async () => {
  const points = drill("T1\nX5.0Y12.5\nX10.0Y5.0\n");
  await rows(points, drill("T1\nX005Y0125\nX01Y005\n", { unit: "METRIC,LZ" }), [], "board.drl");
  await rows(points, drill("T1\nX5000Y12500\nX10000Y5000\n", { unit: "METRIC,TZ" }), [], "board.drl");
  await assert.rejects(run(points, drill("T1\nX5Y125\nX10Y5\n"), "board.drl"), Unsupported);
  await assert.rejects(run(points, drill("T1\nX5.0Y12.5\n", { unit: "FMAT,2", tools: "" }), "board.drl"));
});

test("an arc that turned is listed, also when the files round differently", async () => {
  const quarters = [to(12, 20, 2) + "X10000000Y22000000I-2000000J0D01*\n", to(10, 22, 2) + "X8000000Y20000000I0J-2000000D01*\n"];
  const arc = (k) => layer(board + "D10*\nG75*\nG03*\n" + quarters[k]);
  const coarse = (text) => text.replace(/([XYIJ])(-?\d{5,})/g, (_, axis, v) => axis + Math.round(v / 1e4)).replace("X46Y46", "X42Y42");
  await rows(arc(0), coarse(arc(0)), []);
  assert.equal(list(await run(arc(0), coarse(arc(1)))).length, 1);
});

test("numbers without their zeros do not hide an edit", async () => {
  await rows(layer(board), layer(board, head.replace("C,0.5", "C,0.5500")), ["track 1 | property_changed | width (mm) | 0.5 | 0.55"]);
  await rows(drill(holes), drill(holes, { tools: "T1C0.800\nT2C1.250\n" }), ["hole 4 | property_changed | diameter (mm) | 1.2 | 1.25", "slot 1 | property_changed | width (mm) | 1.2 | 1.25"], "board.drl");
  await rows(drill(holes), drill(holes.replace("X10.0Y5.0", "X10.040Y5.000")), ["hole 2 | property_changed | center (mm) | 10, 5 | 10.04, 5"], "board.drl");
});

test("files that cannot be read exactly are refused, and other layers are told", async () => {
  const good = layer(board);
  for (const [bad, reason] of [
    [good.replace("M02*\n", ""), /damaged or cut off/],
    [good.replace("FSLA", "FSLI"), /count from the point before/],
    [good.replace("%MOMM*%", "%MOMM*%\n%IPNEG*%"), /not supported/],
    [good.replace("%ADD10C,0.5*%", "%AMM*6,0,0,5,1,1,3,1,5,0*%\n%ADD10M*%"), /not supported/],
    [good.replace("D10*", "D99*"), /damaged/],
    ["G04 old*\nD10*\nX1Y1D03*\nM02*\n", /RS-274X/],
  ]) await assert.rejects(run(good, bad), reason);
  await assert.rejects(run(good, drill(holes), "a.gbr", "a.drl"), /drill file with another drill file/);
  assert.match(texts(await run(good, good, "a.gtl", "a.gbl")), /different layers/);
  assert.doesNotMatch(texts(await run(good, good)), /different layers/);
});

test("a pad is filled: it grows outward by half a line, and a click anywhere inside finds it", () => {
  viewHeight.value = 500;
  for (const corners of [[[0, 0], [20, 0], [20, 10], [0, 10]], [[0, 0], [20, 0], [0, 20]]]) {
    const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(corners.flatMap(([x, y]) => [x, y, 0])), 3));
    if (corners.length > 3) geometry.setIndex([0, 1, 2, 0, 2, 3]); // the viewer keeps no index for a single triangle
    geometry.computeBoundingSphere();
    centerLine(geometry);
    const { array } = geometry.getAttribute("center");
    corners.forEach((_, i) => {
      const [x, y, out, up] = array.subarray(4 * i);
      assert.ok(out * (x - 6) + up * (y - 4) > 0, `corner ${i}`);
    });
    const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
    camera.position.set(6, 4, 100);
    camera.updateMatrixWorld();
    const hit = (x, y) => {
      const ray = new Raycaster(), found = [];
      ray.setFromCamera(new Vector2(), camera);
      ray.ray.direction.set(x - 6, y - 4, -100).normalize();
      pickLine.call(new Mesh(geometry), ray, found);
      return found.length;
    };
    assert.deepEqual([hit(6, 4), hit(1, 1), hit(-30, 4), hit(45, 45)], [1, 1, 0, 0]);
  }
});
