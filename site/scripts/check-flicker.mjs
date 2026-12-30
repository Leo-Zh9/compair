// Where two parts share a surface, both colors can show through each other and jump about as the camera turns. Each sample
// is drawn twice, 0.03 degrees apart. An outline then moves by less than a pixel, so only flicker changes the color of an area.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { STUDIO_SAMPLES } from "../src/components/studio/studioSamples.ts";

const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
const height = 14, turn = 113; // in degrees: every sample shows some of its changes from here
const middle = (values, at = 0.5) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * at)];

// The middle and the size of the changed parts, without the few that lie far away.
function changedParts(sample) {
  const folder = new URL(`../public/samples/${sample}/`, import.meta.url);
  const { meshes, base, head } = JSON.parse(readFileSync(new URL("scene.json", folder), "utf8"));
  const file = readFileSync(new URL("geometry.bin", folder));
  const parts = [...base, ...head].filter(({ s, g }) => s && g >= 0).map(({ g, m }) => {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < meshes[g].v * 3; i++) {
      const value = file.readFloatLE(meshes[g].po + i * 4);
      low[i % 3] = Math.min(low[i % 3], value);
      high[i % 3] = Math.max(high[i % 3], value);
    }
    const [x, y, z] = low.map((value, i) => (value + high[i]) / 2);
    return { at: [0, 4, 8].map((r) => m[r] * x + m[r + 1] * y + m[r + 2] * z + m[r + 3]), radius: Math.hypot(...low.map((value, i) => high[i] - value)) / 2 };
  });
  const center = [0, 1, 2].map((axis) => middle(parts.map(({ at }) => at[axis])));
  return { center, radius: middle(parts.map(({ at, radius }) => Math.hypot(...at.map((value, i) => value - center[i])) + radius), 0.75) };
}

// Runs in the page: how many 9 x 9 squares have 24 or more pixels of another color. A line that moves changes 9.
async function changedAreas(pictures) {
  const [one, two] = await Promise.all(pictures.map(async (png) => {
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
    const context = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height);
  }));
  const color = ({ data }, i) => {
    const [r, g, b] = data.subarray(i, i + 3), most = Math.max(r, g, b), range = most - Math.min(r, g, b);
    if (range < most * 0.25) return "gray";
    return g === most ? "green" : b === most ? "blue" : g - b < range * 0.25 ? "red" : "orange";
  };
  const { width, height } = one, sums = new Int32Array((width + 1) * (height + 1));
  let colored = 0, changed = 0;
  for (let y = 0; y < height; y++) for (let x = 0, row = 0; x < width; x++) {
    const i = 4 * (y * width + x), seen = color(one, i);
    if (seen !== "gray") colored++;
    if (seen !== color(two, i)) row++;
    sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
  }
  const sum = (y, x) => sums[y * (width + 1) + x];
  for (let y = 9; y <= height; y++) for (let x = 9; x <= width; x++)
    if (sum(y, x) - sum(y - 9, x) - sum(y, x - 9) + sum(y - 9, x - 9) >= 24) changed++;
  return { colored, changed };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
try {
  const waiting = STUDIO_SAMPLES.filter(({ id }) => id !== "gantry-3way") // the files of gantry-review
    .flatMap(({ id }) => ["standard", "overlay"].map((mode) => ({ id, mode })));
  const flicker = [];
  const work = async () => {
    const p = await browser.newPage({ viewport: { width: 1000, height: 700 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(60000);
    for (let next; (next = waiting.shift());) {
      const { id, mode } = next, { center, radius } = changedParts(id), pictures = [];
      for (const nudge of [0, 0.03]) {
        const up = height * Math.PI / 180, around = (turn + nudge) * Math.PI / 180;
        const eye = [Math.cos(up) * Math.cos(around), Math.cos(up) * Math.sin(around), Math.sin(up)].map((value, i) => center[i] + value * radius * 2.9);
        await p.goto(`${root}studio/?sample=${id}&mode=${mode}&cam=${[...eye, ...center].map((value) => value.toFixed(5))}`);
        await p.getByRole("group", { name: "Detected changes" }).waitFor();
        await p.addStyleTag({ content: ".studio-bottom-dock, .studio-stage-dock, .studio-surface-bar { visibility: hidden !important }" });
        // The canvas gets its size late, and its first frames can be empty. Wait for two pictures of the model that are the same.
        const stage = p.locator(".studio-stage"), canvas = stage.locator("canvas");
        let before = "", now = "";
        for (let tries = 0; ; tries++) {
          assert.ok(tries < 80, `${id} is drawn`);
          await p.waitForTimeout(200);
          const clip = await canvas.boundingBox();
          if (clip?.height !== (await stage.boundingBox()).height) continue;
          [before, now] = [now, (await p.screenshot({ clip })).toString("base64")];
          if (now === before && (await p.evaluate(changedAreas, [now, now])).colored > 500) break;
          if (now === before) before = now = "";
        }
        pictures.push(now);
      }
      const { changed } = await p.evaluate(changedAreas, pictures);
      if (changed) flicker.push(`${id}, ${mode}: ${changed}`);
    }
  };
  await Promise.all([work(), work(), work()]);
  assert.deepEqual(flicker, []);
  console.log("no surface of a sample changes color when the camera turns a little");
} finally {
  await browser.close();
}
