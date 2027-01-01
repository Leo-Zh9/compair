import { checkDocs } from "./check-docs.mjs";
import { checkDialog } from "./check-dialog.mjs";
import { checkResponsive } from "./check-responsive.mjs";
import { checkCompactSplit } from "./check-compact-split.mjs";
import { checkReviewEntry } from "./check-review-entry.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { BoxGeometry, Euler, Matrix4, PerspectiveCamera, Vector3 } from "three";
import { SITE_NAME, SITE_TITLE, SOURCE_URL } from "../src/lib/site.ts";
import { browserFormats } from "../src/formats/registry.ts";

const fixture = (name) => fileURLToPath(new URL("../public/examples/" + name, import.meta.url));
// Studio's window for files and pull requests, and the state after it has compared.
// The samples that the menu lists, in its order. The first one opens when an address names none.
const SAMPLES = ["Satellite Circuit", "RC Race Car", "Blade Server", "Bionic Hand"];
const picker = (p) => p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
const ready = async (p) => {
  await p.locator(".studio-progress-hud").waitFor({ state: "hidden" });
  await p.locator(".studio-share-btn:enabled").waitFor();
};
// The menu under the name of what is open: its files, recent comparisons and samples.
const opened = (p) => p.locator(".studio-open-trigger");
const openMenu = (p) => p.getByRole("menu", { name: "Recent and samples" });
const changeFiles = async (p) => {
  await opened(p).click();
  await openMenu(p).getByRole("menuitem", { name: /^(Change files|Choose another file)/ }).click();
};
const chooseSample = async (p, name) => {
  await opened(p).click();
  await openMenu(p).getByRole("menuitemradio", { name, exact: true }).click();
};
const openPicker = async (p, tab = "Your files") => {
  await p.locator(".studio-topbar").waitFor();
  await p.locator(".studio-new-btn").waitFor();
  await p.waitForTimeout(300); // an address can open the window itself
  if (!await picker(p).isVisible()) await p.locator(".studio-new-btn").click();
  await picker(p).getByRole("tab", { name: tab }).click();
};
const chooseFiles = async (p, files) => {
  await openPicker(p);
  for (const [i, file] of files.entries()) await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
  await picker(p).getByRole("button", { name: /^Compare( \d versions)?$/ }).click();
};
const compareFiles = async (p, files) => {
  await chooseFiles(p, files);
  await picker(p).waitFor({ state: "hidden" });
  await ready(p);
};
const openPull = async (p, link) => {
  await openPicker(p, "Pull request");
  await picker(p).getByRole("textbox", { name: "GitHub pull request URL" }).fill(link);
  await picker(p).getByRole("button", { name: "Open pull request" }).click();
};
/** The label of a new file: one of them is "After", several are numbered. */
const newFile = (i, what) => new RegExp(`^${i === 1 ? "(After|Version 1)" : `Version ${i}`} ${what}`);
// A row of the list, or the row of a group that is closed
const found = (p) => p.locator(".studio-list-scroll").locator(".studio-list-row, .studio-group-main-btn").first();
const listed = (p) => p.getByRole("group", { name: "Detected changes" }).locator("[data-review-change]");
const collapse = async (p) => { // the inspector covers a phone after the window becomes small
  const drawer = p.getByRole("dialog", { name: "Inspector" });
  await p.waitForTimeout(300);
  if (await drawer.isVisible()) await drawer.getByRole("button", { name: "Collapse inspector", exact: true }).click();
};
const textFile = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
/** Shows only one group of changes. */
const onlyGroup = async (p, name) => {
  await p.getByRole("button", { name: "Filter changes by category" }).click();
  await p.getByRole("button", { name: `Only ${name}`, exact: true }).click();
  await p.keyboard.press("Escape");
  await p.getByRole("dialog", { name: "Change categories" }).waitFor({ state: "hidden" });
};
const linkOf = async (p) => {
  await p.locator(".studio-share-btn").click();
  const link = await p.getByLabel("Shareable link").inputValue();
  await p.getByRole("button", { name: "Close share dialog" }).click();
  return link;
};
// A plate, 200 x 100, with one hole that grows
const FORMATS = browserFormats.flatMap(({ extensions, beta }) => extensions.map((extension) => "." + extension + (beta ? " Beta" : "")));
const drawingPair = (...radii) => (radii.length ? radii : [10, 15]).map((radius, i) => textFile(`plate-${i + 1}.dxf`, ["0", "SECTION", "2", "ENTITIES",
  "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "200", "20", "0", "10", "200", "20", "100", "10", "0", "20", "100",
  "0", "CIRCLE", "5", "B", "8", "0", "10", "50", "20", "50", "40", radius, "0", "ENDSEC", "0", "EOF"].join("\n")));

// Every accepted suffix is discoverable on the homepage, without claiming native CAD support.
// The lowest contrast between a text color and a picture of what is behind the text. Runs in the page.
async function worstContrast({ ink, png }) {
  const image = new Image();
  image.src = "data:image/png;base64," + png;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d");
  canvas.drawImage(image, 0, 0);
  const { data } = canvas.getImageData(0, 0, image.width, image.height);
  const luminance = rgb => rgb.map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const text = luminance(ink.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(Number));
  let worst = 21;
  for (let i = 0; i < data.length; i += 16) {
    const behind = luminance([...data.subarray(i, i + 3)]);
    worst = Math.min(worst, (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05));
  }
  return worst;
}

// How many color values the text clearly changes, from a picture with it and one without it. Runs in the page.
async function inked(pngs) {
  const [shown, bare] = await Promise.all(pngs.map(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d");
    canvas.drawImage(image, 0, 0);
    return canvas.getImageData(0, 0, image.width, image.height).data;
  }));
  return shown.filter((value, i) => Math.abs(value - bare[i]) > 60).length;
}
async function homeFormats() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(18000);
    await p.goto(root);
    const proof = p.getByRole("list", { name: "Local comparison features" });
    assert.deepEqual(await proof.getByRole("listitem").allTextContents(), ["Free and open source", "No signup", "Files you open are not uploaded"]);
    assert.equal(await p.locator(".pitch-links .home-btn-primary").count(), 1);
    assert.match(await p.getByRole("link", { name: "Compare files", exact: true }).getAttribute("href"), /studio\/\?files=1$/);
    assert.equal(await p.locator(".assembly-title").textContent(), "Jubilee extruder");
    const credit = p.locator(".assembly figcaption small");
    assert.equal(await credit.textContent(), "Machine Agency · CC BY 4.0 · Adapted");
    assert.equal(await credit.getByRole("link", { name: "Machine Agency", exact: true }).count(), 1);
    assert.match(await credit.getByRole("link", { name: "CC BY 4.0", exact: true }).getAttribute("href"), /^https:/);
    const section = p.locator('section[aria-label="Supported formats"]');
    await section.waitFor();
    const expected = FORMATS;
    const suffixes = section.getByRole("list");
    assert.deepEqual(await suffixes.getByRole("listitem").allTextContents(), expected);
    assert.equal(await suffixes.textContent(), expected.join(""));
    assert.equal(await section.locator("ul[aria-hidden]").isVisible(), false, "no copy with reduced motion");
    const docs = p.getByRole("link", { name: "Formats", exact: true });
    assert.equal(new URL(await docs.getAttribute("href"), root).href, root + "docs/#formats");
    assert.equal(await p.getByRole("link", { name: /Two-file|Advanced compare/ }).count(), 0, "one entry point");
    assert.doesNotMatch(await p.locator(".home-main").textContent(), /Moved 19.6|Original position|Mount surface area|Forearm mass/);
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await p.getByRole("button", { name: "Switch to dark theme" }).click();
      await p.locator(`.home[data-studio-theme=${theme}]`).waitFor();
      for (const width of [320, 390, 1280]) {
        await p.setViewportSize({ width, height: 900 });
        assert.ok(await p.locator(".assembly").evaluate(el => {
          const frame = el.getBoundingClientRect();
          const elements = [...el.querySelectorAll(".assembly-title, .assembly-title span, .revision-toggle, .assembly-controls, .assembly figcaption, .assembly figcaption small")];
          return elements.every(item => {
            const rect = item.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.left >= frame.left - 1 && rect.right <= frame.right + 1;
          });
        }), `${theme} comparison frame fits at ${width}px`);
        assert.ok(await proof.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${theme} proof fits at ${width}px`);
        // The frame is glass over moving light, so the text is measured against the pixels behind it.
        const contrast = [];
        for (const selector of [".pitch-proof", ".assembly-title", ".format-suffixes", ".assembly figcaption small"]) {
          const text = p.locator(selector).first();
          const ink = await text.evaluate(el => getComputedStyle(el).color);
          const shown = (await text.screenshot()).toString("base64");
          const hidden = await p.addStyleTag({ content: `${selector}, ${selector} * { color: transparent !important; transition: none !important } ${selector} *::before { visibility: hidden }` });
          const png = (await text.screenshot()).toString("base64");
          await hidden.evaluate(el => el.remove());
          contrast.push(await p.evaluate(worstContrast, { ink, png }));
          assert.ok(await p.evaluate(inked, [shown, png]) > 300, `${theme} ${selector} is painted at ${width}px`);
        }
        assert.ok(contrast.every(ratio => ratio >= 4.5), `${theme} proof and sample credit text contrast: ${contrast}`);
        if (width === 320) assert.ok(await p.locator(".pitch-links .home-btn").evaluateAll(buttons => {
          const boxes = buttons.map(button => button.getBoundingClientRect());
          return boxes.length === 2 && boxes.every(box => box.height >= 40) && boxes[0].top === boxes[1].top;
        }), `${theme} 320px actions fit on one row without reducing height`);
        assert.ok(await section.evaluate((el, count) => {
          const frame = el.getBoundingClientRect();
          const strip = el.querySelector(".format-suffixes");
          const rows = [...strip.querySelectorAll("ul:not([aria-hidden]) li")].map(item => item.getBoundingClientRect());
          return frame.left >= 0 && frame.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1 &&
            rows.length === count && rows.every(row => row.width > 0 && row.top === rows[0].top) &&
            parseFloat(getComputedStyle(strip).fontSize) >= 14 && getComputedStyle(strip).overflowX === "auto";
        }, FORMATS.length), `${theme} all suffixes share a readable scrollable row at ${width}px`);
        if (width === 320) {
          const strip = section.locator(".format-suffixes");
          await strip.evaluate(el => { el.scrollLeft = 0; });
          await strip.focus();
          await p.keyboard.press("ArrowRight");
          await p.waitForFunction(() => document.querySelector(".format-suffixes").scrollLeft > 0);
          await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
          assert.ok(await strip.evaluate(el => el.querySelector("li:last-child").getBoundingClientRect().right <= el.getBoundingClientRect().right + 1));
        }
      }
    }
    for (const width of [320, 390, 521, 550, 700, 900]) {
      await p.setViewportSize({ width, height: 900 });
      assert.ok(await p.locator(".assembly").evaluate(el =>
        el.querySelector(".drawing").getBoundingClientRect().bottom <= el.querySelector(".revision-toggle").getBoundingClientRect().top),
      `the model ends above the revision toggle at ${width}px`);
    }
    await docs.click();
    await p.waitForURL(root + "docs/#formats");
    const formatsTitle = p.getByRole("heading", { name: "Supported formats", exact: true });
    await formatsTitle.waitFor();
    assert.ok(await formatsTitle.evaluate(el => el.getBoundingClientRect().top >= 48 &&
      el.getBoundingClientRect().top < innerHeight), "format details anchor is visible below the mast");
    console.log(`all ${FORMATS.length} format extensions visible in both themes, with local format details`);
  } finally {
    await browser.close();
  }
}
// A last frame can land after what should end all motion, so two readings must agree before the check. Two frames of
// the page pass before each one, so a loop that still runs shows, however slow the machine is.
async function staysStill(p, read, why) {
  const after = async () => {
    await p.waitForTimeout(250);
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    return read();
  };
  let last = await after();
  for (let i = 0; i < 40; i++) {
    const next = await after();
    if (next === last) break;
    last = next;
  }
  assert.equal(await after(), last, why);
}
// Observe the real renderer calls, including the shared projection and exact split.
async function observeAssembly(p) {
  await p.addInitScript(() => {
    const proto = WebGL2RenderingContext.prototype;
    const ids = new WeakMap();
    let nextId = 0, frame = 0;
    const draws = window.__assemblyDraws = [];
    window.__assemblyDrawCount = 0;
    // The last frame that a wipe split in two: what was drawn on each side of the line.
    window.__lastWipe = () => {
      const split = draws.findLast((draw) => draw.split);
      if (!split) return;
      const frame = draws.filter((draw) => draw.frame === split.frame);
      const [left, right] = [true, false].map((first) => frame.filter((draw) => (draw.split[0] === 0) === first));
      const drawn = (side) => side.map((draw) => `${draw.vao} ${draw.place}`).join();
      return {
        left: left[0],
        right: right[0],
        different: left.length > 0 && right.length > 0 && drawn(left) !== drawn(right),
        shared: frame.every((draw) => draw.zoom === split.zoom && draw.reveal === split.reveal && `${draw.rotation}` === `${split.rotation}`),
      };
    };
    const belongs = gl => gl.canvas.closest?.(".drawing") && gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === null;
    const clear = proto.clear;
    proto.clear = function(...args) {
      if (belongs(this)) frame++;
      return clear.apply(this, args);
    };
    const draw = proto.drawElements;
    proto.drawElements = function(...args) {
      const value = draw.apply(this, args);
      if (belongs(this)) {
        const program = this.getParameter(this.CURRENT_PROGRAM);
        const vao = this.getParameter(this.VERTEX_ARRAY_BINDING);
        if (!ids.has(vao)) ids.set(vao, ++nextId);
        window.__assemblyDrawCount++;
        draws.push({ frame, vao: ids.get(vao), width: this.canvas.width,
          rotation: [...this.getUniform(program, this.getUniformLocation(program, "rotation"))],
          zoom: this.getUniform(program, this.getUniformLocation(program, "zoom")),
          place: [...this.getUniform(program, this.getUniformLocation(program, "place"))],
          split: this.isEnabled(this.SCISSOR_TEST) ? [...this.getParameter(this.SCISSOR_BOX)] : null,
          reveal: parseFloat(this.canvas.parentElement.style.getPropertyValue("--wipe")) / 100 });
        if (draws.length > 1024) draws.shift();
      }
      return value;
    };
  });
}

async function homeWipe() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "no-preference" });
    await observeAssembly(p);
    await p.goto(root);
    const canvas = p.locator(".drawing[data-ready] canvas");
    await canvas.waitFor();
    const figure = p.getByRole("figure", { name: "Jubilee extruder" });
    const description = await figure.getAttribute("aria-describedby");
    assert.equal(await canvas.getAttribute("aria-describedby"), description);
    assert.match(await p.locator(`#${description}`).textContent(), /hotend fan changes position and orientation/);
    assert.ok(await p.locator(`#${description}`).evaluate(el => el.getBoundingClientRect().width === 1 && getComputedStyle(el).clipPath === "inset(50%)"));
    assert.equal(await figure.getByRole("img", { name: /Jubilee extruder with the fan/ }).count(), 0, "interactive canvas owns the description");
    const before = p.getByRole("button", { name: "Before", exact: true });
    const after = p.getByRole("button", { name: "After", exact: true });
    // The model stands still until it is moved, with the pointer over it too, and follows a drag.
    const yaw = () => p.evaluate(() => {
      const { rotation } = window.__assemblyDraws.at(-1);
      return Math.atan2(rotation[6], rotation[0]);
    });
    const since = async (from) => (await yaw() - from + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    const idle = (why) => staysStill(p, () => p.evaluate(() => window.__assemblyDrawCount), why);
    await p.mouse.move(0, 0);
    await idle("no renders at rest");
    assert.equal(await yaw(), 0, "the model does not turn by itself");
    await canvas.hover();
    await idle("no renders under a resting pointer");
    assert.equal(await yaw(), 0, "the model does not turn under the pointer");
    const stage = await canvas.boundingBox();
    const [middle, height] = [stage.x + stage.width / 2, stage.y + stage.height / 2];
    await p.mouse.move(middle, height);
    await p.mouse.down();
    await p.mouse.move(middle + 100, height, { steps: 5 });
    await p.mouse.up();
    await p.mouse.move(0, 0);
    await idle("a dragged model stays where it is left");
    const dragged = await since(0);
    assert.ok(Math.abs(dragged - .8) < .05, `the model follows a drag: ${dragged}`);
    // Both sides of a wipe are drawn from the two actual meshes under one camera.
    await before.click();
    await p.waitForFunction(() => {
      const wipe = window.__lastWipe();
      return wipe?.different && wipe.shared && wipe.left.zoom === 1;
    });
    await p.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "0%");
    await after.click();
    await p.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "100%");
    await canvas.focus();
    const from = await yaw();
    await p.keyboard.press("ArrowRight");
    await idle("the model rests after an arrow key");
    assert.ok(await since(from) > .15, "an arrow key turns the model");
    await p.keyboard.press("=");
    await p.waitForFunction(() => window.__assemblyDraws.at(-1)?.zoom > 1.04);
    await idle("the model rests after zooming");
    await before.focus();
    await p.keyboard.press("Enter");
    // Reverse in the middle of the wipe, in the same task that sees it there.
    await p.waitForFunction(() => {
      const drawing = document.querySelector(".drawing");
      const seam = drawing.querySelector(".revision-wipe");
      const fraction = parseFloat(drawing.style.getPropertyValue("--wipe")) / 100;
      const bounds = drawing.getBoundingClientRect(), line = seam.getBoundingClientRect(), frame = drawing.parentElement.getBoundingClientRect();
      const midway = line.top <= frame.top && line.bottom >= frame.bottom && fraction > .1 && fraction < .9 && getComputedStyle(seam).opacity === "1" && Math.abs(line.left + line.width / 2 - (bounds.left + bounds.width * fraction)) < 1.5;
      if (midway) [...document.querySelectorAll(".revision-toggle button")].find((button) => button.textContent === "After").click();
      return midway;
    });
    await p.waitForFunction(() => {
      const wipe = window.__lastWipe();
      if (!wipe?.different || !wipe.shared || wipe.left.zoom <= 1.04) return false;
      const { left, right } = wipe;
      return left.split[2] === right.split[0] && left.split[2] + right.split[2] === left.width &&
        Math.abs(left.split[2] - left.width * left.reveal) <= 1 && left.split[3] === right.split[3];
    });
    // The camera stays, and no scissor state is left behind.
    await p.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "100%");
    assert.equal(await after.getAttribute("aria-pressed"), "true");
    assert.ok(await p.evaluate(() => {
      const last = window.__assemblyDraws.at(-1);
      const gl = document.querySelector(".drawing canvas").getContext("webgl2");
      return last.reveal === 1 && last.split === null && last.zoom > 1.04 && !gl.isEnabled(gl.SCISSOR_TEST);
    }));
    await idle("no renders after a wipe");
    await p.emulateMedia({ reducedMotion: "reduce" });
    await before.click();
    await p.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "0%");
    assert.equal(await p.locator(".drawing[data-wiping]").count(), 0);
    assert.ok(await p.evaluate(() => window.__assemblyDraws.at(-1).split === null));
    await idle("no renders at rest with reduced motion");
    await p.close();

    const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "no-preference" });
    await touch.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        return type === "webgl" || type === "webgl2" ? null : get.call(this, type, ...args);
      };
    });
    await touch.goto(root);
    await touch.getByText("Static preview", { exact: true }).waitFor();
    const fallbackFigure = touch.getByRole("figure", { name: "Jubilee extruder" });
    assert.equal(await fallbackFigure.getAttribute("aria-describedby"), description);
    assert.equal(await fallbackFigure.getByRole("img", { name: /After: Jubilee extruder with the fan relocated and turned/ }).count(), 1);
    assert.equal(await fallbackFigure.getByRole("img", { name: /Before: Jubilee extruder/ }).count(), 0);
    await touch.getByRole("button", { name: "Before", exact: true }).tap();
    assert.equal(await fallbackFigure.getByRole("img", { name: /Before: Jubilee extruder with the fan in its original position/ }).count(), 1);
    assert.equal(await fallbackFigure.getByRole("img", { name: /After: Jubilee extruder/ }).count(), 0);
    await touch.waitForFunction(() => {
      const drawing = document.querySelector(".drawing[data-wiping]");
      if (!drawing) return false;
      const base = getComputedStyle(drawing.querySelector("img:first-child")).clipPath;
      const head = getComputedStyle(drawing.querySelector("img:nth-child(2)")).clipPath;
      const a = parseFloat(base.slice(base.lastIndexOf(" ") + 1));
      const b = parseFloat(head.split(" ")[1]);
      return a > 0 && a < 100 && Math.abs(a + b - 100) < .05;
    });
    await touch.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "0%");
    await touch.getByRole("button", { name: "After", exact: true }).tap();
    await touch.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "100%");
    assert.equal(await touch.getByRole("button", { name: "Reset view" }).count(), 0);
    assert.equal(await touch.getByRole("link", { name: "Open this review" }).count(), 1);
    await touch.close();
    console.log("home wipe: real complementary meshes, keyboard/reversal, reduced motion and static touch passed");
  } finally {
    await browser.close();
  }
}
// The row of suffixes moves by itself, is half as fast under a mouse pointer, follows a hand and never runs out.
async function homeFormatRow() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const offset = (p) => p.locator(".format-track").evaluate(el => -new DOMMatrix(getComputedStyle(el).transform).m41);
  const width = (p) => p.locator(".format-suffixes ul").first().evaluate(el => el.getBoundingClientRect().width);
  // How far the row has moved since, the short way round its loop.
  const since = async (p, from) => {
    const length = await width(p);
    return (await offset(p) - from + 1.5 * length) % length - length / 2;
  };
  // Pixels a second, by the clock of the animation.
  const speed = (p) => p.locator(".format-track").evaluate(el => new Promise(done => {
    const read = () => [-new DOMMatrix(getComputedStyle(el).transform).m41, document.timeline.currentTime];
    const length = el.firstElementChild.getBoundingClientRect().width;
    requestAnimationFrame(() => {
      const [from, start] = read();
      setTimeout(() => requestAnimationFrame(() => {
        const [to, end] = read();
        done((to - from + length) % length / (end - start) * 1000);
      }), 1000);
    });
  }));
  const moves = async (p, why) => {
    await p.waitForTimeout(300);
    const value = await speed(p);
    assert.ok(value > 34 && value < 46, `${why}: ${value} px/s`);
  };
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "no-preference" });
    p.setDefaultTimeout(18000);
    await p.goto(root);
    const row = p.locator(".format-suffixes");
    await p.locator(".format-suffixes[data-looping]").waitFor();
    await row.scrollIntoViewIfNeeded();
    assert.equal(await p.getByRole("region", { name: "Supported formats" }).getByRole("listitem").count(), FORMATS.length, "the copy is hidden from screen readers");
    await p.mouse.move(0, 0);
    await moves(p, "the row moves by itself");
    await row.hover();
    await p.waitForTimeout(300);
    const slow = await speed(p);
    assert.ok(slow > 17 && slow < 23, `the row is half as fast under the pointer: ${slow} px/s`);
    const box = await row.boundingBox();
    const [middle, height] = [box.x + box.width / 2, box.y + box.height / 2];
    await p.mouse.move(middle, height);
    await p.mouse.down();
    await staysStill(p, () => offset(p), "a held row stands still");
    const held = await offset(p);
    await p.mouse.move(middle - 200, height, { steps: 5 });
    assert.ok(Math.abs(await since(p, held) - 200) < 1, "the row follows a drag to the left");
    await p.mouse.move(middle + 100, height, { steps: 5 });
    assert.ok(Math.abs(await since(p, held) + 100) < 1, "the row follows a drag to the right");
    // Dragged to just before the end of the list, the copy follows at the same spacing and the row goes round.
    const length = await width(p);
    const rest = ((length - 30 - await offset(p)) % length + length) % length;
    await p.mouse.move(middle + 100 - (rest > length / 2 ? rest - length : rest), height, { steps: 5 });
    assert.ok(await row.evaluate(el => {
      const [list, copy] = el.querySelectorAll("ul");
      const items = [...el.querySelectorAll("li")].map(item => item.getBoundingClientRect());
      const gaps = items.slice(1).map((item, i) => item.left - items[i].right);
      const frame = el.getBoundingClientRect();
      return Math.max(...gaps) - Math.min(...gaps) < 1 && list.getBoundingClientRect().left <= frame.left &&
        copy.getBoundingClientRect().right >= frame.right;
    }), "no break where the list starts again");
    await p.mouse.up();
    await p.mouse.move(0, 0);
    await p.waitForFunction(() => -new DOMMatrix(getComputedStyle(document.querySelector(".format-track")).transform).m41 < 200);
    await moves(p, "the row carries on after release, round to the start");
    await row.hover();
    const wheeled = await offset(p);
    await p.mouse.wheel(150, 0);
    await p.waitForFunction(([from, length]) => {
      const now = -new DOMMatrix(getComputedStyle(document.querySelector(".format-track")).transform).m41;
      return (now - from + length) % length > 140;
    }, [wheeled, length]);
    await p.mouse.move(0, 0);
    // Keyboard focus holds it, in full view, and the arrows look through it.
    await p.locator(".assembly small a").last().focus();
    await p.keyboard.press("Tab");
    assert.ok(await row.evaluate(el => el.matches(":focus-visible")), "the row takes keyboard focus");
    await staysStill(p, () => offset(p), "the focused row holds still");
    assert.ok(await row.evaluate(el => {
      const b = el.getBoundingClientRect();
      return b.left >= 0 && b.right <= innerWidth && b.top >= 48 && b.bottom <= innerHeight;
    }), "the focused row is in full view");
    const kept = await offset(p);
    await p.keyboard.press("ArrowRight");
    assert.ok(Math.abs(await since(p, kept) - 40) < 1, "the right arrow moves the row on");
    await p.keyboard.press("ArrowLeft");
    assert.ok(Math.abs(await since(p, kept)) < 1, "the left arrow moves it back");
    await p.keyboard.press("Tab");
    assert.equal(await row.evaluate(el => el.contains(document.activeElement)), false, "one tab stop, none in the copy");
    await row.scrollIntoViewIfNeeded();
    await moves(p, "the row moves on when focus leaves");
    await p.setViewportSize({ width: 1280, height: 240 });
    await p.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    await staysStill(p, () => offset(p), "no movement off screen");
    await p.setViewportSize({ width: 320, height: 700 });
    await row.scrollIntoViewIfNeeded();
    assert.ok(await p.evaluate(() => document.querySelector(".home").scrollWidth <= innerWidth + 1), "no page overflow at 320px");
    await moves(p, "the row moves at 320px");
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.locator(".format-suffixes:not([data-looping])").waitFor();
    assert.equal(await row.locator("ul[aria-hidden]").isVisible(), false, "no copy with reduced motion");
    await staysStill(p, () => row.evaluate(el => `${el.scrollLeft} ${el.querySelector("li").getBoundingClientRect().left}`), "no movement with reduced motion");
    await p.close();

    const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "no-preference" });
    touch.setDefaultTimeout(18000);
    await touch.goto(root);
    const list = touch.locator(".format-suffixes");
    await touch.locator(".format-suffixes[data-looping]").waitFor();
    await list.scrollIntoViewIfNeeded();
    const session = await touch.context().newCDPSession(touch);
    const finger = async (type, x, y) => {
      await session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
      await touch.waitForTimeout(50);
    };
    const place = await list.boundingBox();
    const [right, level] = [place.x + place.width - 30, Math.round(place.y + place.height / 2)];
    await finger("touchStart", right, level);
    await staysStill(touch, () => offset(touch), "a row under a finger stands still");
    const before = await offset(touch);
    for (const x of [right - 70, right - 140, right - 200]) await finger("touchMove", x, level);
    const swiped = await since(touch, before);
    assert.ok(swiped > 150 && swiped < 210, `the row follows a finger: ${swiped}`);
    await finger("touchEnd");
    await moves(touch, "the row carries on after a touch");
    // A vertical swipe that starts on the row scrolls the page.
    const scrolled = await touch.evaluate(() => scrollY);
    await finger("touchStart", right, level);
    for (const y of [level + 60, level + 130, level + 200]) await finger("touchMove", right, y);
    await finger("touchEnd");
    await touch.waitForFunction((y) => scrollY < y - 50, scrolled);
    await list.scrollIntoViewIfNeeded();
    await moves(touch, "the row carries on after a vertical swipe");
    await touch.close();
    console.log("format row: endless loop, hover, drag, wheel, keyboard, off screen, reduced motion and touch passed");
  } finally {
    await browser.close();
  }
}

// An iPhone cannot choose a STEP file while the file field names endings.
async function touchFiles() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const touch of [true, false]) {
      const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: touch, hasTouch: touch });
      p.setDefaultTimeout(18000);
      await p.goto(root + "compare/?files=1");
      await picker(p).waitFor();
      const accepted = await picker(p).locator("input[type=file]").evaluateAll((all) => all.map((field) => field.accept));
      assert.equal(accepted.length, 2);
      for (const accept of accepted) assert.equal(accept.split(",").includes(".step"), !touch);
      if (touch) assert.deepEqual(accepted, ["", ""]);
      const compare = picker(p).getByRole("button", { name: "Compare", exact: true });
      const said = async (text, ...files) => {
        for (const [i, file] of files.entries()) await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
        await picker(p).getByRole("alert").filter({ hasText: text }).waitFor();
        assert.equal(await compare.isDisabled(), true);
      };
      await said("notes.txt is unsupported.", textFile("notes.txt", "a"), textFile("new.obj", "a"));
      await said("Select two 3D models, two robot descriptions, two drawings, two KiCad boards or two KiCad schematics.", textFile("old.obj", "a"), fixture("arm-v2.urdf"));
      await p.close();
    }
    console.log("a touch screen offers all files");
  } finally {
    await browser.close();
  }
}
// The names of three changed files are longer than a phone is wide. They scroll, and the menu stays on the page.
async function previewNames() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(18000);
    const [old, next] = ["a", "b"].map((c) => c.repeat(40));
    await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(fixture(route.request().url().includes(old) ? "arm-v1.urdf" : "arm-v2.urdf")),
    }));
    const link = new URLSearchParams({ repo: "owner/robot", pr: "1", run: "2", base: old, head: next, unit: "mm", t: "0.15", index: "0" });
    for (const name of ["left_shoulder.urdf", "right_shoulder.urdf", "gripper_with_camera_and_light.urdf"]) for (const side of ["old", "new"]) link.append(side, name);
    await p.goto(root + "compare/?preview=1#" + link);
    await ready(p);
    const file = p.locator(".studio-pr-scope-file"), select = picker(p).locator("#studio-pr-file");
    for (const [width, height] of [[320, 640], [390, 660], [660, 390], [1024, 768], [1440, 900]]) {
      await p.setViewportSize({ width, height });
      await collapse(p);
      const [name, trigger] = [await file.boundingBox(), await opened(p).boundingBox()];
      for (const box of [name, trigger]) assert.ok(box.x >= 0 && box.x + box.width <= width, `${width}: ends at ${box.x + box.width}`);
      await changeFiles(p);
      await select.waitFor();
      const box = await select.boundingBox();
      assert.ok(box.width > 40 && box.x >= 0 && box.x + box.width <= width, `the file menu is on the page at ${width}`);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "preview overflow " + width);
      await picker(p).getByRole("button", { name: "Close modal" }).click();
    }
    await p.setViewportSize({ width: 390, height: 660 });
    await collapse(p);
    await changeFiles(p);
    await select.selectOption("2");
    await file.filter({ hasText: "gripper_with_camera_and_light.urdf" }).waitFor();
    console.log("the names of the changed files fit on a phone");
  } finally {
    await browser.close();
  }
}

// A finished comparison counts once in a tab, after an action, by its kind alone. The real address is answered by the local build.
async function countedUse() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/"), site = "https://compair-cad.vercel.app/";
  const mesh = (name, height) => textFile(name, `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`);
  try {
    for (const answer of ["counted", "blocked", "failed", "silent"]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      await context.addInitScript(() => Object.defineProperty(navigator, "webdriver", { get: () => false }));
      const sent = [], headers = [], errors = [];
      await context.route("**/*", async (route) => {
        const request = route.request(), url = request.url();
        if (url.startsWith("https://raw.githubusercontent.com/acme/secret-robot/"))
          return route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: mesh("", url.includes("aaaa") ? 20 : 24).buffer });
        if (!url.startsWith(site)) return url.startsWith("http") ? (errors.push(url), route.abort()) : route.continue();
        const path = url.slice(site.length);
        if (path.startsWith("_vercel/")) return route.abort();
        if (!path.startsWith("api/")) return route.fulfill({ response: await route.fetch({ url: root + path }) });
        assert.equal(request.method() + " " + path, "POST api/used/");
        headers.push(await request.allHeaders());
        sent.push(request.postData());
        if (answer === "blocked") return route.abort("blockedbyclient");
        if (answer !== "silent") return route.fulfill({ status: answer === "failed" ? 500 : 204 });
      });
      const open = async () => {
        const p = await context.newPage();
        p.setDefaultTimeout(18000);
        p.on("pageerror", (e) => errors.push(e.message));
        return p;
      };
      const expected = [];
      const counts = async (p, ...kinds) => {
        expected.push(...kinds);
        for (let i = 0; i < 100 && sent.length < expected.length; i++) await p.waitForTimeout(50);
        if (!kinds.length) await p.waitForTimeout(200);
        assert.deepEqual(sent, expected);
      };
      const p = await open();
      await p.goto(site + "studio/?sample=voron-tap-r6-r8");
      await ready(p);
      await counts(p);
      await p.mouse.click(700, 450);
      await counts(p, "sample");
      if (answer === "counted") {
        await p.reload();
        await ready(p);
        await p.mouse.click(700, 450);
        await counts(p);
      }
      await compareFiles(p, [mesh("secret-old.obj", 20), mesh("secret-new.obj", 24)]);
      await listed(p).first().waitFor();
      await counts(p, "own-files");
      if (answer === "counted") {
        await compareFiles(p, [mesh("secret-1.obj", 20), mesh("secret-2.obj", 24)]);
        await counts(p);

        // Nobody chose the first sample of Studio, or the one behind the setup window. It counts once someone works with it.
        const other = await open();
        for (const address of ["studio/?sample=voron-tap-r6-r8&setup=1", "studio/"]) {
          await other.goto(site + address);
          await ready(other);
          await other.keyboard.press("Shift");
          await counts(other);
        }
        await opened(other).click();
        await counts(other);
        await other.keyboard.press("Escape");
        await other.mouse.click(700, 450);
        await counts(other, "sample");
        await opened(other).click();
        await openMenu(other).getByRole("menuitemradio", { name: "Bionic Hand", exact: true }).click();
        await other.waitForURL(site + "studio/?sample=openhand-prosthetic");
        await ready(other);
        await listed(other).first().click();
        await counts(other, "sample");

        await other.goto("about:blank");
        await other.goto(site + "studio/?preview=1#" + new URLSearchParams({
          repo: "acme/secret-robot", pr: "4821", run: "9911", base: "a".repeat(40), head: "b".repeat(40),
          old: "secret.obj", new: "secret.obj", unit: "mm", t: "0.15",
        }));
        await listed(other).first().waitFor();
        await ready(other);
        await counts(other);
        await other.keyboard.press("Shift");
        await counts(other, "pull-request");
        // Another link in the same tab only changes the fragment, and the page reloads itself.
        await other.evaluate(() => { location.hash = location.hash.replace("pr=4821", "pr=4822").replace("base=a", "base=c"); });
        await other.waitForLoadState("load");
        await listed(other).first().waitFor();
        await ready(other);
        await other.keyboard.press("Shift");
        await counts(other, "pull-request");
      }
      assert.ok(headers.every((all) => all.referer === site && !all.cookie && !/secret|sample/.test(JSON.stringify(all))), "a header names what was compared");
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log("a comparison counts once by its kind, after an action, and does not need the counter");
  } finally { await browser.close(); }
}
// The CAD kernel never ends on some damaged BREP files. This worker stays silent in the same way.
async function endlessBrep() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [type, progress, step, message] of [
      ["brep", "Reading the new revision…", "Reading the new file…", "The BREP files could not be read in time. One of them may be damaged. Export it again."],
      ["brep", "Comparing revisions…", "Comparing the files…", "Comparison timed out. Try a smaller model."],
      ["step", "Reading the new revision…", "Reading the new file…", "Comparison timed out. Try a smaller model."],
    ]) {
      const p = await browser.newPage();
      p.setDefaultTimeout(18000);
      await p.clock.install();
      await p.route("**/parse-worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: `self.onmessage=()=>self.postMessage({progress:${JSON.stringify(progress)}})` }));
      await p.goto(root + "studio/?files=1");
      await chooseFiles(p, [0, 1].map((i) => textFile(`part-${i}.${type}`, "a")));
      await p.locator(".studio-progress-hud").getByText(step, { exact: true }).waitFor();
      await p.clock.fastForward(115_000);
      await p.waitForTimeout(300);
      assert.equal(await picker(p).count(), 0, "it stops too early");
      await p.clock.fastForward(6000);
      await picker(p).getByRole("alert").getByText(message, { exact: true }).waitFor();
      await p.close();
    }
    console.log("a BREP file that is never read ends with a reason");
  } finally {
    await browser.close();
  }
}
// Locked-down computers and virtual machines have no 3D graphics. The review does not need them.
async function refusedWebGL() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const open = async (fault) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    p.setDefaultTimeout(18000);
    await p.addInitScript((fault) => {
      window.fault = fault;
      window.requests = 0;
      const { getContext } = HTMLCanvasElement.prototype;
      HTMLCanvasElement.prototype.getContext = function (kind, ...more) {
        window.requests += /webgl/.test(kind);
        if (/webgl/.test(kind) && window.fault === "refused") return null;
        if (/webgl/.test(kind) && window.fault === "throws") throw new DOMException("Not allowed", "SecurityError");
        return getContext.call(this, kind, ...more);
      };
      if (fault === "other") WebGL2RenderingContext.prototype.getExtension = () => { throw new Error("WebGLExtensions failed"); };
    }, fault);
    await p.goto(root + "studio/?files=1");
    await chooseFiles(p, drawingPair());
    return { p, sentence: p.locator(".studio-stage-fallback"), canvas: p.locator(".studio-drawing canvas"),
      mode: (name) => p.getByRole("button", { name, exact: true }).click() };
  };
  try {
    for (const fault of ["refused", "throws"]) {
      const { p, sentence, canvas, mode } = await open(fault);
      await sentence.filter({ hasText: "Drawing view unavailable" }).waitFor();
      await listed(p).first().waitFor();
      // Another mode tries again, and so does another drawing.
      const requests = await p.evaluate(() => window.requests);
      await mode("Side by side");
      await p.waitForFunction((n) => window.requests > n, requests);
      await sentence.waitFor();
      await canvas.waitFor({ state: "detached" });
      await p.evaluate(() => { window.fault = ""; });
      if (fault === "refused") await mode("Single view");
      else await compareFiles(p, drawingPair(12, 18));
      await canvas.first().waitFor();
      await sentence.waitFor({ state: "detached" });
      await p.waitForTimeout(500);
      assert.equal(await sentence.count(), 0);
      await p.close();
    }
    // A fault of our own is not the browser's, whatever its text.
    const { p } = await open("other");
    await p.getByText(/page couldn.t load/i).waitFor();
    assert.equal(await p.getByText("Drawing view unavailable").count(), 0);
    console.log("a refused drawing view is tried again, and other faults show");
  } finally {
    await browser.close();
  }
}
async function withoutWebGL() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"],
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    p.setDefaultTimeout(18000);
    const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const review = async (tabs) => {
      await ready(p);
      await p.getByText("The change list and report download still work.").waitFor();
      assert.equal(await p.locator(".studio-stage-fallback").count(), 1);
      await p.getByRole("tab", { name: /^Changes/ }).click();
      await listed(p).first().click();
      await btn("Flag").click();
      assert.equal(await btn("Flag").getAttribute("aria-pressed"), "true");
      assert.deepEqual((await p.getByRole("tab").allTextContents()).map((text) => text.replace(/\d+$/, "").trim()), ["Changes", ...tabs]);
      for (const name of tabs) {
        await p.getByRole("tab", { name }).click();
        assert.ok((await p.locator(".studio-panel").innerText()).length > 60, name);
      }
      await btn("Share link").click();
      for (const name of ["Save Markdown", "Save JSON"]) {
        const saved = p.waitForEvent("download");
        await btn(name).click();
        assert.match(readFileSync(await (await saved).path(), "utf8"), /investigate/);
      }
      await btn("Close share dialog").click();
    };
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await review(["All parts", "BOM", "Report"]);
    await p.goto(root + "studio/?sample=jubilee-groovemount");
    await review(["All parts", "BOM", "Report"]);
    assert.equal(await p.locator(".studio-result-origin").count(), 0, "the origin is a note of the list");
    await p.getByRole("tab", { name: /^Changes/ }).click();
    await p.locator(".studio-result-notes summary").click();
    assert.equal(await p.locator(".studio-result-origin").innerText(), "Prepared sample result from an exact STEP comparison.");
    for (const files of [["arm-v1.urdf", "arm-v2.urdf"].map(fixture), drawingPair()]) {
      await compareFiles(p, files);
      await review(["All parts", "Report"]);
    }
    // A pull request preview downloads both revisions from GitHub.
    const [old, next] = ["a", "b"].map((c) => c.repeat(40));
    await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(fixture(route.request().url().includes(old) ? "arm-v1.urdf" : "arm-v2.urdf")),
    }));
    await p.goto(root + "compare/?preview=1#" + new URLSearchParams({ repo: "owner/robot", pr: "1", run: "2", base: old, head: next,
      unit: "mm", t: "0.15", index: "0", old: "arm.urdf", new: "arm.urdf" }));
    await p.locator(".studio-pr-scope").waitFor();
    await review(["All parts", "Report"]);
    assert.deepEqual(errors, []);
    console.log("the review works without WebGL");
  } finally {
    await browser.close();
  }
}
// Earlier row numbers do not identify this report. Keep them in storage, and restore only new report-bound decisions.
async function earlierSaves() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    p.setDefaultTimeout(18000);
    const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
    const tip = (height) => textFile("tip.obj", `o tip\nv 0 0 0\nv 9 0 0\nv 0 9 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n`);
    const sha = (file) => createHash("sha256").update(file.buffer).digest("hex");
    const pair = [1, 2].map(tip), [base, head] = pair.map(sha);
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    const flagged = async () => {
      await listed(p).first().click();
      return await flag.getAttribute("aria-pressed") === "true";
    };
    const legacyNotice = () => p.getByText("Earlier review decisions remain saved on this device, but cannot be matched to this report. Review the changes again.", { exact: true });
    const stored = () => p.evaluate(() => Object.keys(localStorage).filter((key) => /^\w+:(sample|local|github|check):/.test(key)).sort());
    const sample = JSON.parse(readFileSync(new URL("../src/sample-index.json", import.meta.url), "utf8")).find(({ name }) => name === "voron-tap-r6-r8");
    const revision = [sample.base, sample.head].map(({ commit }) => commit.slice(0, 12)).join("-");
    const [old, next] = ["a", "b"].map((c) => c.repeat(40)), files = { old: "tip.obj", next: "tip.obj" };
    const github = "compair:github:" + JSON.stringify(["owner/tip", old, next, files, { base: "mm", head: "mm", tolerance: 0.15 }]);
    await p.goto(root + "docs/");
    await p.evaluate((keys) => {
      localStorage.clear();
      for (const [key, value] of keys) localStorage.setItem(key, value);
    }, [[`compair:sample:voron-tap-r6-r8:${revision}`, '{"0":"investigate"}'], [`compair:local:${base}:${head}:mm,mm,0.15:v2`, '{"0":"investigate"}'],
      [github, '{"0":"investigate"}'], [`compair:check:${head}`, '["tip.obj"]']]);
    const original = await stored();
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&change=0");
    await ready(p);
    await p.getByText("This earlier link uses change or part numbers that cannot be matched to this report. Select the changes and parts again.", { exact: true }).waitFor();
    assert.equal(await flagged(), false);
    await legacyNotice().waitFor();
    await p.goto(root + "studio/?files=1");
    await compareFiles(p, pair);
    assert.equal(await flagged(), false);
    await legacyNotice().waitFor();
    await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" },
      body: pair[route.request().url().includes(old) ? 0 : 1].buffer }));
    const preview = new URLSearchParams({ repo: "owner/tip", pr: "1", base: old, head: next, unit: "mm", t: "0.15", index: "0", old: files.old, new: files.next });
    await p.goto(root + "compare/?preview=1#" + preview);
    await ready(p);
    assert.equal(await flagged(), false);
    await legacyNotice().waitFor();
    assert.deepEqual(await stored(), original, "old rows remain untouched");
    // What was flagged in a file is said when it is the old one of the next pair.
    await p.goto(root + "studio/?files=1");
    await compareFiles(p, [tip(2), tip(3)]);
    await p.getByText("Earlier flags on the previous revision may be unreliable and are not shown. Review the changes again.").waitFor();
    assert.equal(await p.getByText("Flagged on the previous revision: tip.obj.").count(), 0);
    // A cleared decision stays cleared.
    await compareFiles(p, pair);
    assert.equal(await flagged(), false);
    await flag.click();
    await compareFiles(p, pair);
    assert.equal(await flagged(), true);
    await flag.click();
    await compareFiles(p, pair);
    assert.equal(await flagged(), false);
    await compareFiles(p, [tip(2), tip(3)]);
    assert.equal(await p.getByText("Flagged on the previous revision").count(), 0);
    console.log("old row numbers remain in storage without becoming decisions; new decisions restore safely");
  } finally {
    await browser.close();
  }
}
// A drawing is flat. It is seen from straight above, with lines of the same width at every zoom.
async function drawings() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const [old, next] = ["a", "b"].map((c) => c.repeat(40));
  try {
    for (const deviceScaleFactor of [1, 2]) {
      // Give the fitted plate room vertically after a downward drag and zoom.
      const p = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor, reducedMotion: "reduce" });
      p.setDefaultTimeout(18000);
      const btn = (name) => p.getByRole("button", { name, exact: true });
      const [thin, thick] = drawingPair();
      await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
        headers: { "access-control-allow-origin": "*" }, body: (route.request().url().includes(old) ? thin : thick).buffer }));
      const canvas = p.locator(".studio-drawing canvas");
      const link = async () => {
        await p.waitForTimeout(300);
        return linkOf(p);
      };
      const camera = async () => {
        const url = new URL(await link());
        const cam = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get("cam").split(",").map(Number);
        const [x, y, distance] = cam.slice(0, 3).map((v, i) => v - cam[i + 3]);
        assert.ok(Math.hypot(x, y) < 0.001 * distance, "from straight above");
        return { distance, target: cam.slice(3, 5) };
      };
      // Where the plate is on the page, and the least width of its lines, both in CSS pixels
      const drawn = async (view = canvas) => {
        await p.waitForTimeout(300);
        const place = await view.boundingBox();
        const hidden = await p.addStyleTag({ content: ".studio-bottom-dock, .studio-stage-dock, .studio-surface-bar, .studio-panel-resizer, .revision-label, .wipe-divider { visibility: hidden !important }" });
        const found = await p.evaluate(async ([png, scale]) => {
          const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
          const c = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
          c.drawImage(image, 0, 0);
          const { data, width, height } = c.getImageData(0, 0, image.width, image.height);
          // Dark lines on light paper: how much of the way from the paper to the unchanged ink.
          const ink = (x, y) => (240 - data[4 * (y * width + x) + 1]) / 90;
          let [left, top, right, bottom] = [width, height, 0, 0];
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (ink(x, y) > 0.45) {
            [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
          }
          let line = Infinity; // the lower side of the plate
          for (let x = left + 9; x < right - 9; x++) {
            let sum = 0;
            for (let y = bottom - 5; y < Math.min(height, bottom + 4); y++) sum += Math.max(0, ink(x, y));
            line = Math.min(line, sum);
          }
          return [left, top, right, bottom, line].map((v) => v / scale);
        }, [(await view.screenshot()).toString("base64"), deviceScaleFactor]);
        await hidden.evaluate((el) => el.remove());
        const [left, top, right, bottom, line] = found;
        return { left: place.x + left, top: place.y + top, right: place.x + right, bottom: place.y + bottom, line, place };
      };
      const near = (a, b, by = 2) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
      const url = root + "compare/?preview=1#" + new URLSearchParams({ repo: "owner/plate", pr: "1", run: "2", base: old, head: next,
        unit: "mm", t: "0.15", index: "0", old: "plate.dxf", new: "plate.dxf" });
      await p.goto(url);
      await ready(p);
      await p.getByRole("region", { name: "Drawing view" }).waitFor();
      await p.waitForTimeout(700);
      await btn("Wipe").click();
      await p.getByRole("application", { name: /Drawing, arrow keys move/ }).press("ArrowRight");
      await btn("Reset view").click();
      await p.waitForTimeout(500);
      const start = await drawn(), whole = await camera();
      assert.ok(start.line >= 1, "a line is " + start.line + " pixels wide");
      near(start.right - start.left, start.place.width / 1.06, 4);
      near((start.right - start.left) / (start.bottom - start.top), 2, 0.05);

      // A drag moves it and turns nothing. The wheel keeps what is under the pointer.
      await p.mouse.move(start.left + 60, start.bottom + 30);
      await p.mouse.down();
      await p.mouse.move(start.left + 130, start.bottom + 70, { steps: 5 });
      await p.mouse.up();
      await p.waitForTimeout(1500);
      const moved = await drawn();
      near(moved.left - start.left, 70, 3);
      near(moved.top - start.top, 40, 3);
      await camera();
      await p.mouse.move(moved.left, moved.top);
      for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -100);
      await p.mouse.move(0, 0); // the name of the line under the pointer is in the view
      await p.waitForTimeout(700);
      const zoomed = await drawn();
      near(zoomed.left, moved.left, 3);
      near(zoomed.top, moved.top, 3);
      assert.ok((await camera()).distance < 0.9 * whole.distance);
      assert.ok(zoomed.line >= 1, "a zoomed line is " + zoomed.line + " pixels wide");
      await btn("Reset view").click();
      near((await drawn()).left, start.left);

      // The arrow keys move the view.
      await p.getByRole("application", { name: /Drawing, arrow keys move/ }).press("ArrowRight");
      assert.ok((await camera()).target[0] > whole.target[0] + 5);
      await btn("Reset view").click();
      await p.waitForTimeout(300);

      // Clicking near a line selects it.
      const scale = (start.right - start.left) / 200;
      await p.mouse.click(start.left + 60 * scale + 4, start.top + 50 * scale);
      await listed(p).and(p.locator("[aria-pressed=true]")).waitFor();
      const selected = await link();
      assert.match(selected, /sel=c%3A0/);
      await p.keyboard.press("Escape");
      await btn("Reset view").click();

      for (const [mode, panes] of [["Standard", 1], ["Overlay", 1], ["Side by side", 2]]) {
        await btn(mode).click();
        await p.waitForFunction((n) => document.querySelectorAll(".studio-drawing canvas").length === n, panes);
        for (let i = 0; i < panes; i++) {
          const { left, right, line, place } = await drawn(canvas.nth(i));
          near(right - left, place.width / 1.06, 4);
          assert.ok(line >= 1, `${mode}: a line is ${line} pixels wide`);
        }
        // A link has a camera once the reader moved it.
        await p.getByRole("application", { name: /Drawing, arrow keys move/ }).last().press("ArrowRight");
        await camera();
        await btn("Reset view").click();
        await p.waitForTimeout(300);
      }

      // A link from before drawings were flat has a camera at the side.
      await p.goto("about:blank");
      await p.goto(url + "&view=wipe&pos=50&change=0&wipeCam=" + encodeURIComponent("300,-200,150,100,50,0,0"));
      await ready(p);
      await p.waitForTimeout(700);
      assert.equal(await btn("Wipe").getAttribute("aria-pressed"), "true");
      near((await camera()).distance, Math.hypot(200, 250, 150), 1);
      assert.ok((await drawn()).right > 0);
      // The earlier index cannot select a row; selecting it now still shows the actual values.
      assert.doesNotMatch(await link(), /sel=c%3A0/);
      await listed(p).first().click();
      const details = p.getByRole("region", { name: "Selected part details" });
      assert.match(await details.textContent(), /10\.00 → 15\.00/);
      assert.doesNotMatch(await details.textContent(), /bounds/i);
      await p.getByRole("tab", { name: /All parts/ }).click();
      const entities = p.getByRole("group", { name: "All parts in assembly" }).getByRole("button");
      assert.ok(await entities.count() > 1);
      for (const entity of await entities.all()) {
        await entity.click();
        assert.doesNotMatch(await details.textContent(), /bounds/i);
      }
      await p.goto("about:blank");
      await p.goto(url.replace("unit=mm", "unit=in") + "&change=0");
      await ready(p);
      await listed(p).first().click();
      await details.getByText(/254(\.0+)? → 381(\.0+)?/).waitFor();
      assert.match(p.url(), /unit=in&/);

      // A robot after a drawing has the 3D view again.
      const arms = ["arm-v1.urdf", "arm-v2.urdf"].map(fixture);
      await p.goto(root + "studio/?files=1");
      for (const [pair, flat] of [[drawingPair(), 1], [arms, 0], [drawingPair(), 1]]) {
        await compareFiles(p, pair);
        await p.getByRole("region", { name: "Drawing view" }).waitFor({ state: flat ? "visible" : "detached" });
        await p.locator("canvas").first().waitFor();
      }
      await p.close();
    }
    console.log("a drawing is seen from straight above");
  } finally {
    await browser.close();
  }
}
async function mainReview() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    const p = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      acceptDownloads: true,
      permissions: ["clipboard-write", "clipboard-read"],
    });
    const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (request) => {
      const { protocol, origin, hostname, pathname } = new URL(request.url());
      const known = origin === new URL(root).origin || ["api.github.com", "raw.githubusercontent.com", "media.githubusercontent.com"].includes(hostname);
      if (protocol.startsWith("http") && (!known || pathname.includes("insights"))) errors.push(request.url());
    });
    p.setDefaultTimeout(18000);
    const btn = (name) => p.getByRole("button", { name, exact: true });
    async function files(a, b) {
      for (const [i, name] of [a, b].entries()) await p.locator("input[type=file]").nth(i).setInputFiles(name);
    }
    const base = fixture("arm-v1.urdf"),
      head = fixture("arm-v2.urdf");
    await observeAssembly(p);
    await p.goto(root);
    await p.getByRole("heading", { level: 1 }).waitFor();
    assert.equal(await p.title(), SITE_TITLE);
    assert.equal(await p.locator(".studio").count(), 0);
    const model = p.locator(".drawing[data-ready] canvas");
    await model.waitFor();
    await model.focus();
    await p.keyboard.press("ArrowRight");
    await p.waitForFunction(() => window.__assemblyDraws.at(-1)?.rotation[6] > .07);
    await p.keyboard.press("=");
    await p.waitForFunction(() => window.__assemblyDraws.at(-1)?.zoom > 1.04);
    await p.keyboard.press("Escape");
    const atFront = () => p.waitForFunction(() => {
      const last = window.__assemblyDraws.at(-1);
      return last?.rotation[6] === 0 && last.zoom === 1;
    });
    await atFront();
    const resetView = btn("Reset view");
    await resetView.waitFor();
    assert.equal((await p.locator(".assembly-controls").textContent()).trim(), "", "no visible hint or button text");
    assert.equal(await model.getAttribute("data-tip"), null, "no tooltip over the revision toggle");
    assert.match(await model.getAttribute("aria-label"), /arrow keys to rotate/);
    await model.focus();
    await p.keyboard.press("ArrowLeft");
    await p.waitForFunction(() => window.__assemblyDraws.at(-1)?.rotation[6] < -.07);
    await resetView.focus();
    await p.keyboard.press("Enter");
    await atFront();
    assert.ok(await resetView.evaluate(el => {
      const button = el.getBoundingClientRect(), card = el.closest(".assembly").getBoundingClientRect();
      return button.width >= 32 && button.height >= 40 && card.right - button.right < 12 && button.top - card.top < 12;
    }), "Reset view keeps a comfortable hit area in the top right");
    const sampleReview = p.getByRole("link", { name: "Open this review" });
    assert.match(await sampleReview.getAttribute("href"), /\/studio\/\?sample=jubilee-groovemount$/, "opens the model that it shows");
    assert.equal(await p.locator(".revision-toggle").evaluate(el => getComputedStyle(el, "::before").transitionDuration), "0s");
    // No graphics context: both revision renders and their reviewer link remain usable.
    const staticPreview = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await staticPreview.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        return type === "webgl" || type === "webgl2" ? null : get.call(this, type, ...args);
      };
    });
    await staticPreview.goto(root);
    await staticPreview.getByText("Static preview", { exact: true }).waitFor();
    assert.equal(await staticPreview.getByRole("button", { name: "Reset view" }).count(), 0);
    await staticPreview.getByRole("button", { name: "Before", exact: true }).tap();
    await staticPreview.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "0%");
    await staticPreview.getByRole("button", { name: "After", exact: true }).tap();
    await staticPreview.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "100%");
    assert.equal(await staticPreview.getByRole("link", { name: "Open this review" }).count(), 1);
    await staticPreview.close();
    assert.equal(await p.locator("a[href^=\"mailto:\"]").count(), 0);
    assert.equal(await p.getByRole("link", { name: "GitHub issues", exact: true }).getAttribute("href"), "https://github.com/Leo-Zh9/compair/issues");
    await btn("Before").click();
    await p.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "0%");
    await btn("After").click();
    await p.waitForFunction(() => document.querySelector(".drawing").style.getPropertyValue("--wipe") === "100%");
    assert.ok(await p.locator(".drawing img").evaluateAll(images => images.every(img => img.naturalWidth > 0)));
    for (const width of [320, 390, 800, 1024, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "home overflow " + width);
    }
    const repo = "https://github.com/Leo-Zh9/compair";
    const hrefs = (links) => links.evaluateAll((all) => all.map((a) => a.href));
    await btn("GitHub setup").click();
    const downloaded = p.waitForEvent("download");
    await p.getByRole("link", { name: "Download file ↓" }).click();
    assert.equal((await downloaded).suggestedFilename(), "cad-review.yml");
    await p.getByText("View workflow", { exact: true }).click();
    assert.match(await p.locator("pre code").textContent(), /Leo-Zh9\/compair@[a-f0-9]{40}/);
    const documentedPin = readFileSync(new URL("../../README.md", import.meta.url), "utf8").match(/Leo-Zh9\/compair@[a-f0-9]{40}/)?.[0];
    assert.ok(documentedPin, "README has an immutable Action pin");
    assert.deepEqual(await hrefs(p.locator(".setup .workflow-links a")), [repo + "/blob/main/docs/github-review.md", repo]);
    const detail = p.getByLabel("PR comment", { exact: false });
    assert.equal(await detail.inputValue(), "standard");
    for (const mode of ["quiet", "brief", "full", "standard"]) {
      await detail.selectOption(mode);
      const yaml = await p.locator("pre code").textContent();
      assert.ok(yaml.includes("cancel-in-progress: true") && yaml.includes("timeout-minutes: 60\n"));
      assert.ok(yaml.includes(`uses: ${documentedPin}\n        with:\n          time-limit: 3300\n`));
      assert.doesNotMatch(yaml, /_TIME_LIMIT:/);
      assert.equal(yaml.includes("pull-requests: write"), mode !== "quiet");
      assert.equal(await p.getByText("Write access: one comment per pull request.").count(), mode === "quiet" ? 0 : 1);
      assert.ok(yaml.includes(mode === "quiet" ? 'comment: "false"' : "comment-detail: " + mode));
      assert.equal(
        decodeURIComponent((await p.getByRole("link", { name: "Download file ↓" }).getAttribute("href")).split(",").slice(1).join(",")),
        yaml + "\n",
      );
    }
    await btn("Close").click();
    await p.waitForFunction(() => !location.search);
    const setup = p.locator("dialog.setup");
    const inSetup = async (address, opened) => {
      await p.waitForFunction((url) => location.href === url, address);
      await setup.waitFor({ state: opened ? "visible" : "hidden" });
    };
    for (const [address, open] of [[root, root + "?setup=1"], [root + "#github", root + "?setup=1#github"]]) {
      await p.goto("about:blank");
      await p.goto(address);
      await btn("GitHub setup").click();
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(address, false);
      await p.goForward();
      await inSetup(open, true);
      await p.goBack();
      await inSetup(address, false);
      await btn("GitHub setup").click();
      await inSetup(open, true);
      await p.reload();
      await inSetup(open, true);
      await p.keyboard.press("Escape");
      await inSetup(address, false);
      await p.goto("about:blank");
      await p.goto(open);
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(address, false);
    }
    // Links to the setup window over a review open it over Studio, which stays when it closes.
    for (const [address, close] of [["compare/?setup=1", "Close"], ["compare/?sample=voron-tap-r6-r8&view=wipe&change=79&hide=3&setup=1", "Close"], ["studio/?setup=1", ""]]) {
      await p.goto("about:blank");
      await p.goto(root + address);
      await setup.waitFor();
      await ready(p);
      if (close) await btn(close).click();
      else await p.keyboard.press("Escape");
      await setup.waitFor({ state: "hidden" });
      await p.waitForFunction(() => location.pathname.endsWith("/studio/") && !location.search.includes("setup"));
      if (address.includes("change=79")) {
        await p.getByText("This earlier link uses change or part numbers that cannot be matched to this report. Select the changes and parts again.", { exact: true }).waitFor();
        assert.equal(await p.locator("[data-review-change='79'][aria-pressed=true]").count(), 0);
      }
    }
    await p.goto(root + "compare/?files=1&setup=1");
    await picker(p).waitFor();
    assert.equal(p.url(), root + "studio/?files=1");
    assert.equal(await setup.isVisible(), false);
    await p.goto(root);
    console.log("Homepage, workflow settings and downloads passed");
    await p.getByRole("link", { name: "Explore sample" }).click();
    await p.locator("canvas").first().waitFor();
    assert.ok(p.url().includes("studio/?sample=upsat-power-board"));
    await p.goto(root + "studio/?sample=jubilee-groovemount");
    await p.locator("canvas").first().waitFor();
    const changesTab = p.getByRole("tab", { name: /Changes/ });
    const partsTab = p.getByRole("tab", { name: /All parts/ });
    await changesTab.waitFor();
    await p.getByRole("button", { name: "Standard", exact: true }).click();
    await partsTab.focus();
    await p.keyboard.press("ArrowLeft");
    assert.equal(await changesTab.getAttribute("aria-selected"), "true");
    assert.equal(await p.getByRole("button", { name: "Standard", exact: true }).getAttribute("aria-pressed"), "true");
    const changeRows = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row, .studio-group-main-btn");
    assert.ok(await changeRows.count() > 1);
    await changeRows.first().focus();
    await p.keyboard.press("ArrowDown");
    // The arrow keys select the next and the previous row.
    const selectedRow = (n) => changeRows.nth(n).and(p.locator('[aria-pressed="true"]:focus')).waitFor();
    await selectedRow(1);
    await p.keyboard.press("ArrowUp");
    await selectedRow(0);
    await p.getByRole("button", { name: "Share" }).waitFor();
    const fan = p.locator(".studio-list-row, .studio-group-main-btn").filter({ hasText: /hotend fan/i }).first();
    await fan.waitFor();
    if (await fan.getAttribute("aria-selected") !== "true" && await fan.getAttribute("aria-pressed") !== "true") await fan.click();
    assert.match(await p.locator(".studio-inspector-metric").filter({ hasText: "Change" }).textContent(), /19\.6 mm · 180°/);
    const reviewProgress = p.getByRole("region", { name: "Review progress" });
    await reviewProgress.getByText(/^0 of \d+ approved/).waitFor();
    const approve = p.getByRole("button", { name: "Approve", exact: true });
    await approve.click();
    await reviewProgress.getByText(/^1 of \d+ approved/).waitFor();
    const nextUnresolved = reviewProgress.getByRole("button", { name: "Next unresolved change" });
    const previousUnresolved = reviewProgress.getByRole("button", { name: "Previous unresolved change" });
    const announced = reviewProgress.locator(".studio-review-selection");
    assert.match(await announced.textContent(), /Selected Hotend fan.*Approved/i);
    await p.getByRole("button", { name: "Wipe", exact: true }).click();
    const wipePosition = p.getByRole("slider", { name: "Before and after wipe position" });
    const wipePercentage = p.getByRole("textbox", { name: "Wipe percentage" });
    await wipePercentage.fill("37");
    await wipePercentage.press("Enter");
    await p.waitForFunction(() => document.querySelector(".studio-ruler")?.getAttribute("aria-valuenow") === "37");
    await nextUnresolved.press("Enter");
    await announced.filter({ hasText: /Selected .+\. (Unreviewed|Flagged)/ }).waitFor({ state: "attached" });
    assert.equal(await fan.getAttribute("aria-pressed"), "false");
    assert.equal(await p.getByRole("button", { name: "Wipe", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await wipePosition.getAttribute("aria-valuenow"), "37");
    assert.match(await announced.textContent(), /Selected .+\. (Unreviewed|Flagged)/);
    assert.doesNotMatch(await announced.textContent(), /Selected Hotend fan/i);
    assert.equal(await nextUnresolved.evaluate(el => document.activeElement === el), true);
    await reviewProgress.getByText(/^1 of \d+ approved/).waitFor();
    await p.getByRole("button", { name: "Standard", exact: true }).click();
    await fan.click();
    await approve.click();
    await reviewProgress.getByText(/^0 of \d+ approved/).waitFor();
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    await flag.click();
    await reviewProgress.getByText("1 flagged", { exact: false }).waitFor();
    assert.match(await announced.textContent(), /Selected Hotend fan.*Flagged/i);
    await nextUnresolved.click();
    await previousUnresolved.click();
    assert.equal(await fan.getAttribute("aria-pressed"), "true", "flagged changes are still unresolved");
    assert.match(await announced.textContent(), /Selected Hotend fan.*Flagged/i);
    await p.getByRole("button", { name: "Share link", exact: true }).click();
    const sharePanel = p.getByRole("dialog", { name: "Share link" });
    const readExport = async (name) => {
      const saved = p.waitForEvent("download");
      await sharePanel.getByRole("button", { name, exact: true }).click();
      const download = await saved;
      return readFile(await download.path(), "utf8");
    };
    const studioReport = JSON.parse(await readExport("Save JSON"));
    assert.match(studioReport.title, /Jubilee/);
    assert.ok(studioReport.notes.some(note => note.startsWith("Sample source: ")));
    assert.ok(studioReport.notes.some(note => note.startsWith("Base: ") && /@[ ]*[a-f0-9]+$/.test(note)));
    assert.ok(studioReport.report.changes.length > 0);
    assert.ok(Object.values(studioReport.review).includes("investigate"));
    assert.equal(Object.hasOwn(studioReport, "scene"), false);
    assert.match(await readExport("Save Markdown"), /investigate/);
    await sharePanel.getByRole("button", { name: "Close share dialog" }).click();
    await flag.click();
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "studio overflow");
    const originalViewport = p.viewportSize();
    await p.locator(".studio-panel").getByRole("button", { name: "Collapse inspector", exact: true }).click();
    await p.setViewportSize({ width: 320, height: 800 });
    const sourceControls = p.locator(".studio-open-trigger, .studio-new-btn, .studio-topbar-left .studio-pr-chip");
    assert.equal(await sourceControls.evaluateAll(elements => elements.every(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
    })), true, "source controls fit on a small phone");
    await p.getByRole("button", { name: /Open inspector panel/ }).click();
    await p.getByRole("dialog", { name: "Inspector" }).waitFor();
    await p.getByRole("button", { name: "Filter changes by category" }).click();
    const categories = p.getByRole("dialog", { name: "Change categories" });
    await categories.waitFor();
    const metadataOption = categories.getByRole("checkbox", { name: /Renamed, renumbered or recolored/ });
    await metadataOption.waitFor();
    assert.equal(await metadataOption.locator(".studio-cat-option-label").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth &&
        el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
    }), true, "the full category label fits on a small phone");
    await categories.getByRole("button", { name: "Only Renamed, renumbered or recolored" }).click();
    await p.keyboard.press("Escape");
    await categories.waitFor({ state: "hidden" });
    const categoryTrigger = p.getByRole("button", { name: "Filter changes by category" });
    assert.equal(await categoryTrigger.getAttribute("data-tip"), "Renamed, renumbered or recolored");
    assert.equal(await reviewProgress.getByRole("button").evaluateAll(buttons => buttons.every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.height >= 40;
    })), true, "unresolved navigation fits the mobile inspector");
    const filteredCount = (await categoryTrigger.locator(".studio-cat-trigger-count").textContent()).trim();
    await reviewProgress.getByText(filteredCount + " unresolved in view", { exact: true }).waitFor();
    await nextUnresolved.click();
    assert.equal(await categoryTrigger.getAttribute("data-tip"), "Renamed, renumbered or recolored");
    assert.equal(await p.locator(".studio-list-scroll [data-review-change][aria-pressed=true]").count(), 1);
    if (Number(filteredCount) === 1) {
      assert.equal(await nextUnresolved.getAttribute("aria-disabled"), "true");
      assert.equal(await nextUnresolved.evaluate(el => document.activeElement === el), true);
      const selection = await announced.textContent();
      await p.keyboard.press("Enter");
      assert.equal(await announced.textContent(), selection, "unavailable navigation keeps the selection");
    }
    await reviewProgress.getByText(/^0 of \d+ approved/).waitFor();
    await approve.click();
    await reviewProgress.getByText((Number(filteredCount) - 1) + " unresolved in view", { exact: true }).waitFor();
    await approve.click();
    await flag.click();
    await reviewProgress.getByText(filteredCount + " unresolved in view", { exact: true }).waitFor();
    await flag.click();
    await reviewProgress.getByText(/^0 of \d+ approved/).waitFor();
    await categoryTrigger.click();
    await categories.waitFor();
    const dropped = await p.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["v 0 0 0"], "test.obj", { type: "text/plain" }));
      return dt;
    });
    await p.locator(".studio-root").dispatchEvent("drop", { dataTransfer: dropped });
    const mobileFiles = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await mobileFiles.waitFor();
    assert.equal(await p.getByRole("dialog", { name: "Inspector" }).count(), 0);
    await categories.waitFor({ state: "hidden" });
    await mobileFiles.getByRole("tab", { name: "Your files" }).focus();
    assert.equal(await mobileFiles.evaluate(el => el.contains(document.activeElement)), true);
    await p.keyboard.press("Escape");
    await mobileFiles.waitFor({ state: "hidden" });
    assert.equal(await p.locator(".studio-new-btn").evaluate(el => document.activeElement === el), true);
    await p.getByRole("button", { name: "Side by side" }).click();
    const displayControls = p.getByRole("navigation", { name: "Side-by-side display controls" });
    await displayControls.getByRole("button", { name: "Sync views" }).waitFor();
    assert.equal(await displayControls.getByRole("button").evaluateAll(
      (buttons) => buttons.every((button) => {
        const box = button.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth;
      }),
    ), true, "split-view controls fit on a small phone");
    await p.keyboard.press("s");
    assert.equal(await displayControls.getByRole("button", { name: "Sync views" }).getAttribute("aria-pressed"), "false");
    await p.keyboard.press("s");
    await p.getByRole("button", { name: "Single view" }).click();
    await p.setViewportSize(originalViewport);
    await p.getByRole("link", { name: SITE_NAME + " home" }).click();
    const compareFilesLink = p.getByRole("link", { name: "Compare files" });
    assert.match(await compareFilesLink.getAttribute("href"), /studio\/\?files=1$/);
    await compareFilesLink.click();
    await p.waitForURL(/\/studio\//);
    const filesDialog = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await filesDialog.waitFor();
    await filesDialog.getByRole("tab", { name: "Your files" }).waitFor();
    assert.equal(p.url(), root + "studio/?files=1");
    await filesDialog.getByText("Files stay on this device.", { exact: true }).waitFor();
    await filesDialog.getByText("Comparison limits", { exact: true }).click();
    await filesDialog.getByText(/^STEP, IGES, .*MuJoCo XML.*DXF.*Up to/).waitFor();
    assert.equal(await p.getByRole("button", { name: "Share link", exact: true }).isDisabled(), true);
    await filesDialog.getByRole("button", { name: "Close modal" }).click();
    await p.getByText("Choose files to compare", { exact: true }).waitFor();
    const emptyStage = p.locator(".studio-stage-empty");
    await emptyStage.getByText("Files stay on this device.", { exact: true }).waitFor();
    assert.equal(await emptyStage.getByRole("region", { name: "Try a sample" }).getByRole("button").count(), 4);
    await p.getByRole("button", { name: "Choose files", exact: true }).click();
    await filesDialog.waitFor();
    assert.equal(p.url(), root + "studio/?files=1");
    // A link for local files holds the view and which files belong to it, but neither their contents nor their names.
    const localMesh = (height) => ({
      name: `local-${height}.obj`, mimeType: "text/plain",
      buffer: Buffer.from(`v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`),
    });
    await files(localMesh(20), localMesh(24));
    await filesDialog.getByRole("button", { name: "Compare", exact: true }).click();
    await filesDialog.waitFor({ state: "hidden" });
    const localShare = p.getByRole("button", { name: "Share link", exact: true });
    await p.waitForFunction(() => !document.querySelector(".studio-share-btn").disabled);
    await localShare.click();
    const localLink = await p.getByLabel("Shareable link").inputValue();
    assert.match(localLink, /\/studio\/\?files=1#pair=[0-9a-f]{64}-[0-9a-f]{64}&units=mm%2Cmm%2C0\.15%2Cauto&/);
    assert.doesNotMatch(localLink, /local-2/);
    await p.getByText("Holds this view, not your files. Send the files too.").waitFor();
    const localReport = JSON.parse(await readExport("Save JSON"));
    assert.equal(localReport.title, "local-20.obj → local-24.obj");
    assert.equal(localReport.source, "");
    assert.ok(localReport.notes.includes("Report covers the base and revision 1 of 1."));
    assert.ok(localReport.notes.includes("Old file units (unitless input): mm."));
    assert.equal(Object.hasOwn(localReport, "scene"), false);
    assert.match(await readExport("Save Markdown"), /local-20\.obj → local-24\.obj/);
    // Older links may contain names and selection; do not apply them to a later sample.
    const stale = new URLSearchParams({ files: "1", layout: "split", mode: "wipe", sel: "c:0", names: JSON.stringify({ v1: "Unrelated local label" }) });
    await p.goto(root + "studio/?" + stale);
    await filesDialog.waitFor();
    assert.equal(p.url(), root + "studio/?files=1");
    await filesDialog.getByRole("button", { name: "Close modal" }).click();
    await chooseSample(p, "Satellite Circuit");
    await p.getByRole("group", { name: "Detected changes" }).waitFor();
    await p.waitForURL(root + "studio/?sample=upsat-power-board");

    assert.equal(await p.getByText("Unrelated local label", { exact: true }).count(), 0);
    assert.equal(await p.getByRole("region", { name: "Selected part details" }).count(), 0);
    // A link of the earlier viewer opens in Studio, without guessing its numbered change.
    await p.goto(root + "?sample=jubilee-groovemount&view=wipe&change=0");
    await p.waitForURL((url) => url.pathname.endsWith("/studio/") && url.search === "?sample=jubilee-groovemount&view=wipe&change=0");
    await ready(p);
    assert.equal(await btn("Wipe").getAttribute("aria-pressed"), "true");
    assert.equal(await listed(p).and(p.locator("[aria-pressed=true]")).count(), 0);
    await p.getByText("This earlier link uses change or part numbers that cannot be matched to this report. Select the changes and parts again.", { exact: true }).waitFor();

    // A robot in Studio: its rows, values and report.
    const rows = listed(p), row = (name) => rows.filter({ hasText: name }).first(), details = p.getByRole("region", { name: "Selected part details" });
    const flagged = () => btn("Flag").getAttribute("aria-pressed");
    const saveReport = async () => {
      await btn("Share link").click();
      const json = JSON.parse(await readExport("Save JSON"));
      await btn("Close share dialog").click();
      return json;
    };
    await p.goto(root + "compare/?files=1");
    await compareFiles(p, [base, head]);
    await p.getByRole("tab", { name: "Report" }).click();
    await p.getByText(/Comparison covers supported robot properties only, not the contents of external meshes/).first().waitFor();
    await p.getByRole("tab", { name: /Changes/ }).click();
    await row("mass").click();
    assert.match(await details.innerText(), /0\.6\d* → 0\.82/);
    await p.keyboard.press("Escape");
    assert.equal(await details.count(), 0);
    await row("mass").click();
    await btn("Flag").click();
    const robot = await saveReport();
    assert.equal(robot.title, "arm-v1.urdf → arm-v2.urdf");
    assert.ok(Object.values(robot.review).includes("investigate"));
    console.log("a robot pair opens in Studio with its values and export");

    // A comparison that fails or is cancelled leaves the review as it is.
    const failed = (text) => picker(p).getByRole("alert").filter({ hasText: text }).waitFor();
    const intact = async () => {
      if (await picker(p).isVisible()) await picker(p).getByRole("button", { name: "Close modal" }).click();
      assert.equal(await flagged(), "true");
      assert.match(await opened(p).innerText(), /arm\s*v1 → v2/i);
    };
    await chooseFiles(p, ["old.obj", "new.obj"].map((name) => textFile(name, "# empty scene")));
    await failed(/./);
    await intact();
    await p.route("**/parse-worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: "self.onmessage=()=>{}" }));
    await chooseFiles(p, [base, head]);
    await p.locator(".studio-progress-cancel").click();
    await p.locator(".studio-progress-hud").waitFor({ state: "hidden" });
    await p.unroute("**/parse-worker.js");
    await intact();
    console.log("failed and cancelled comparisons preserve the current review");
    await compareFiles(p, [base, base]);
    await p.getByText("Both files are the same, byte for byte.").first().waitFor();
    const text = await readFile(base, "utf8");
    await compareFiles(p, ["same-1.urdf", "same-2.urdf"].map((name, i) => textFile(name, text + "\n".repeat(i))));
    assert.equal(await p.getByText("Both files are the same, byte for byte.").count(), 0);
    assert.equal(await rows.count(), 0);
    await p.getByText(/Comparison covers supported robot properties only/).first().waitFor();
    console.log("the same file twice is said");

    // STEP files, and what a list says of removed copies and one edit to a repeated part.
    const combined = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c13_combined/${side}.step`, import.meta.url));
    const hole = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url));
    const bearings = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c06_remove_bearing/${side}.step`, import.meta.url));
    const tab = async (name) => {
      await p.getByRole("tab", { name }).click();
      return (await p.locator(".studio-report-panel").innerText()).replace(/\s+/g, " ");
    };
    await compareFiles(p, ["base", "head"].map(combined));
    assert.deepEqual((await saveReport()).report.changes.length > 4, true);
    for (const name of ["Leg tube", "Linear rail"]) await row(name).waitFor();
    await p.locator(".studio-group-main-btn").filter({ hasText: "Nema17 motor" }).getByText("×2").waitFor();
    await compareFiles(p, ["base", "head"].map(bearings));
    assert.match(await tab("BOM"), /rail_bearing: removed/);
    await p.getByRole("tab", { name: /^Changes/ }).click();
    await p.locator(".studio-group-main-btn, .studio-list-row").filter({ hasText: /Rail bearing/ }).first().waitFor();
    console.log("quantities are in the inspector");

    // The Report tab says what the page does not say already, and only what concerns the open files.
    const pyramid = (h) => textFile(`pyramid-${h}.stl`, "solid\n" +
      [["0 0 0", "0 9 0", "9 0 0"], ["0 0 0", "9 0 0", "0 0 " + h], ["0 0 0", "0 0 " + h, "0 9 0"], ["9 0 0", "0 9 0", "0 0 " + h]]
        .map((f) => "facet normal 0 0 0\nouter loop\n" + f.map((v) => `vertex ${v}\n`).join("") + "endloop\nendfacet\n").join("") + "endsolid\n");
    const missed = "Mirrored parts, small reshapes and parts flipped in place can be missed.";
    const contains = (text, yes, no) => {
      for (const words of yes) assert.ok(text.includes(words), words + " is missing: " + text);
      for (const words of no) assert.ok(!text.includes(words), words + " is still there: " + text);
    };
    await compareFiles(p, [pyramid(5), pyramid(8)]);
    const small = await tab("Report");
    contains(small, [missed, "Surface threshold 0.15 mm", "old mm", "Surface samples can miss small changes"],
      ["pyramid", "records", " ms", "sub-assembly", "STEP, IGES", "3MF", "URDF compares", "SDF compares", "MuJoCo", "DXF", "Exact STEP"]);
    assert.ok(small.split(" ").length < 130, "the report has " + small.split(" ").length + " words");
    await btn("Share link").click();
    assert.match(await readExport("Save Markdown"), /pyramid-5\.stl → pyramid-8\.stl/);
    await btn("Close share dialog").click();
    await compareFiles(p, ["base", "head"].map(combined));
    contains(await tab("Report"), [missed, "a moved sub-assembly shows as each of its parts moving", "Surface samples", "Exact STEP comparison limits"],
      ["records", "STL, OBJ and BREP default", "3MF", "URDF compares", "DXF"]);
    await compareFiles(p, [base, head]);
    contains(await tab("Report"), ["at zero joint angles", "URDF compares declared properties"], [missed, "Surface samples", "STEP", "DXF"]);
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&tab=about");
    await ready(p);
    assert.equal(await p.getByRole("tab", { name: "Report" }).getAttribute("aria-selected"), "true");
    contains(await tab("Report"), ["Five matches need review", "exact STEP pipeline", "2 placements changed", "so they are not listed", "Exact STEP comparison limits", "licensed GPL-3.0"],
      ["Z probe carriage", "records", missed]);
    console.log("the Report tab does not repeat the page");

    // A reload opens the same files again. Without them it asks, with their units. The decisions come back.
    for (const [width, pair, unit] of [[1440, [base, head]], [390, [pyramid(5), pyramid(8)], "in"], [1440, drawingPair(), "in"]]) {
      await p.setViewportSize({ width, height: 844 });
      await p.goto(root + "studio/?files=1");
      await openPicker(p);
      const units = async () => {
        const settings = picker(p).locator(".studio-comparison-settings");
        if (!await settings.evaluate((el) => el.open)) await settings.locator("summary").click();
        return ["Before file units", "After file units"].map((name) => picker(p).getByLabel(name));
      };
      for (const [i, file] of pair.entries()) await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
      for (const side of unit ? await units() : []) await side.selectOption(unit);
      await compareFiles(p, []);
      const inspect = async () => {
        if (width < 700 && !await p.getByRole("dialog", { name: "Inspector" }).count()) await p.getByRole("button", { name: /Open inspector panel/ }).click();
        await rows.first().click();
      };
      await inspect();
      if (await flagged() !== "true") await btn("Flag").click();
      await p.reload();
      await p.locator(".studio-share-btn:enabled").waitFor();
      assert.equal(await picker(p).count(), 0);
      await inspect();
      assert.equal(await flagged(), "true");
      await p.evaluate(() => new Promise((done, failed) => {
        const gone = indexedDB.deleteDatabase("compair-recent-files");
        gone.onsuccess = done;
        gone.onerror = failed;
      }));
      await p.reload();
      await picker(p).waitFor();
      assert.equal(await p.locator("canvas").count(), 0);
      for (const [i, file] of pair.entries()) await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
      for (const side of unit ? await units() : []) assert.equal(await side.inputValue(), unit);
      await compareFiles(p, []);
      await inspect();
      assert.equal(await flagged(), "true");
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    console.log("a reload and another link never show the wrong model");

    // A public pull request, by its address.
    await p.goto(root + "compare/?files=1");
    const said = (text) => picker(p).locator(".studio-error-line").filter({ hasText: text }).waitFor();
    await p.route("https://api.github.com/**", () => {}); // never answers
    await openPull(p, "https://github.com/owner/robot/pull/6");
    await p.getByText("Finding the pull request…").first().waitFor();
    await picker(p).getByRole("button", { name: "Close modal" }).click();
    await p.locator(".studio-progress-cancel").click();
    await openPicker(p, "Pull request");
    assert.equal(await picker(p).locator(".studio-error-line").count(), 0, "a cancelled request leaves an error");
    await p.unroute("https://api.github.com/**");
    await openPull(p, "owner/robot#6");
    await said("Use a github.com pull request URL.");
    await p.route("https://api.github.com/**", (route) => route.fulfill({ status: 404, json: {} }));
    await openPull(p, "https://github.com/owner/robot/pull/6/files");
    await said(/private or does not exist/);
    const [target, fork, tip] = ["a", "c", "b"].map((x) => x.repeat(40)), cors = { "access-control-allow-origin": "*" };
    await p.route("https://api.github.com/repos/owner/robot/pulls/6", (route) =>
      route.fulfill({ json: { base: { sha: target }, head: { sha: tip } } }));
    await p.route(`https://api.github.com/repos/owner/robot/compare/${target}...${tip}?per_page=1`, (route) =>
      route.fulfill({ json: { merge_base_commit: { sha: fork }, files: [
        { status: "modified", filename: "cad/arm.urdf" }, { status: "modified", filename: "cad/table.step" }, { status: "added", filename: "cad/<b>new.step" },
      ] } }));
    for (const [sha, name, side] of [[fork, base, "base"], [tip, head, "head"]]) {
      const urdf = await readFile(name, "utf8"), step = await readFile(hole(side), "utf8");
      await p.route(`https://raw.githubusercontent.com/owner/robot/${sha}/cad/arm.urdf`, (route) => route.fulfill({ headers: cors, body: urdf }));
      await p.route(`https://raw.githubusercontent.com/owner/robot/${sha}/cad/table.step`, (route) => route.fulfill({ headers: cors, body: step }));
    }
    await openPull(p, "https://github.com/owner/robot/pull/6");
    await ready(p);
    const scope = p.getByRole("region", { name: "Pull request review scope" }), file = scope.locator(".studio-pr-scope-file");
    assert.match(await scope.getByRole("status").textContent(), /of 2 listed · 3 CAD files · 1 not listed/);
    assert.equal(await scope.getByText("cad/<b>new.step (added)").isVisible(), false);
    await scope.getByText("Reasons").click();
    await scope.getByText("cad/<b>new.step (added)").waitFor();
    await scope.getByText("Reasons").click();
    const show = async (index, name) => {
      await openPicker(p, "Pull request");
      await picker(p).locator("#studio-pr-file").selectOption(index);
      await file.filter({ hasText: name }).waitFor();
      await picker(p).waitFor({ state: "hidden" });
    };
    await show("0", "arm.urdf");
    await ready(p);
    await row("mass").waitFor();
    assert.ok(p.url().startsWith(root + "studio/?preview=1#repo=owner%2Frobot&pr=6&base=" + fork), p.url());
    assert.equal(await p.getByRole("link", { name: "PR #6" }).getAttribute("href"), "https://github.com/owner/robot/pull/6");
    const shared = await linkOf(p);
    for (const again of [() => p.reload(), () => p.goto("about:blank").then(() => p.goto(shared))]) {
      await again();
      await ready(p);
      await row("mass").waitFor();
      assert.match(await scope.getByRole("status").textContent(), /3 CAD files · 1 not listed/);
    }
    const first = p.url(), plates = p.locator(".studio-group-main-btn").filter({ hasText: "Carriage plate" });
    await show("1", "table.step");
    await ready(p);
    await plates.waitFor();
    // The link of a comment, also with a view of the earlier viewer. It read STEP less finely, so its change 1 can be another.
    const table = new URL(p.url()).hash;
    for (const [own, pressed, selected] of [["", "Single view", 0], ["&view=split", "Side by side", 0], ["&view=wipe&change=1", "Wipe", 0],
      ["&mode=wipe&sel=c%3A1", "Wipe", 1]]) {
      await p.goto("about:blank");
      await p.goto(root + "compare/?preview=1" + table + own);
      await ready(p);
      await plates.waitFor();
      assert.equal(await btn(pressed).getAttribute("aria-pressed"), "true", "the view of a preview " + own);
      assert.equal(await details.count(), selected);
    }
    console.log("a public pull request opens by its link");
    const body = await readFile(head, "utf8"), size = Buffer.byteLength(body);
    const stored = `https://raw.githubusercontent.com/owner/robot/${tip}/cad/arm.urdf`;
    const pointer = (route) => route.fulfill({
      headers: cors, body: `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize ${size}\n` });
    await p.route(stored, pointer);
    const media = `https://media.githubusercontent.com/media/owner/robot/${tip}/cad/arm.urdf`;
    await p.route(media, (route) => route.fulfill({ status: 404, headers: cors }));
    await p.goto("about:blank");
    await p.goto(first);
    await p.getByText("GitHub could not provide arm.urdf from Git LFS. Choose the files instead.").first().waitFor();
    await p.unroute(media);
    await p.route(media, (route) => route.fulfill({ headers: cors, body }));
    await p.reload();
    await ready(p);
    await row("mass").waitFor();
    await p.unroute(stored, pointer);
    await p.unroute(media);
    console.log("a preview reads files in Git LFS");
    await p.goto(root + "compare/?preview=1#repo=none");
    await p.getByRole("alert").getByRole("link", { name: "Choose files" }).click();
    await picker(p).waitFor();

    // Each visit is a page of its own, so nothing is loaded yet.
    const visit = async (url, prepare = () => {}) => {
      const page = await browser.newPage(), asked = [];
      page.setDefaultTimeout(18000);
      page.on("request", (r) => asked.push(r.url()));
      await prepare(page);
      await page.goto(url);
      await page.waitForTimeout(1000);
      return { page, kernels: () => asked.filter((url) => url.endsWith(".wasm")).length };
    };
    const local = await visit(root + "studio/?files=1");
    await compareFiles(local.page, [base, head]);
    assert.equal(local.kernels(), 0, "a robot needs no CAD kernel");
    await local.page.close();
    // A page with routes has no cache, like a private window. The comparison uses the kernel that is there.
    const once = await visit(first.replaceAll("arm.urdf", "table.step"), (page) => page.route("https://raw.githubusercontent.com/**", async (route) =>
      route.fulfill({ headers: cors, body: await readFile(hole(route.request().url().includes(fork) ? "base" : "head")) })));
    await ready(once.page);
    assert.equal(once.kernels(), 1, "the CAD kernel is downloaded twice");
    await once.page.close();
    // A browser that cannot hand it over compares anyway. One without WebAssembly says that it cannot, and the page stays.
    const parts = ["base", "head"].map(hole);
    const compareParts = async (script, files = parts, argument) => {
      const { page } = await visit(root + "studio/?files=1", (page) => page.addInitScript(script, argument));
      await chooseFiles(page, files);
      return page;
    };
    const own = await compareParts(() => {
      const { postMessage } = Worker.prototype;
      Worker.prototype.postMessage = function (data, ...more) {
        if (data.kernel) throw new DOMException("The module could not be cloned.", "DataCloneError");
        return postMessage.call(this, data, ...more);
      };
    });
    await found(own).waitFor();
    await own.close();
    const bare = await compareParts(() => {
      delete window.WebAssembly;
      window.Worker = class extends Worker {
        constructor(url) { super(URL.createObjectURL(new Blob([`delete self.WebAssembly; importScripts(${JSON.stringify(new URL(url, location.href).href)});`]))); }
      };
    });
    await picker(bare).getByRole("alert").waitFor();
    assert.equal(await picker(bare).getByRole("button", { name: "Compare", exact: true }).isEnabled(), true);
    await bare.close();
    // Two large single-part files have a reader each, where there is room for two. If the second one fails or is
    // silent, the first one reads both.
    const singleParts = ["base", "head"].map((side) => fileURLToPath(new URL(`../../fixtures/cad-threshold-uncertainty/${side}.step`, import.meta.url)));
    const largeSingle = await Promise.all(singleParts.map(async (part, i) => textFile(`part-${i}.step`,
      (await readFile(part, "utf8")).replace("DATA;", "DATA;\n" + "/* padding, because small files have one reader */\n".repeat(15000)))));
    const reading = (files, cores, ...sources) => compareParts(({ cores, sources }) => {
      Object.defineProperty(navigator, "hardwareConcurrency", { value: cores });
      Object.defineProperty(navigator, "deviceMemory", { value: 8 });
      window.readers = 0;
      window.stopped = new Set();
      window.Worker = class extends Worker {
        constructor(url) {
          const source = sources[window.readers++];
          super(source == null ? url : URL.createObjectURL(new Blob([source])));
        }
        terminate() { window.stopped.add(this); super.terminate(); }
      };
    }, files, { cores, sources });
    const readers = (page) => page.evaluate(() => [window.readers, window.stopped.size]);
    for (const [files, cores, count] of [[largeSingle, 8, 2], [largeSingle, 2, 1], [singleParts, 8, 1]]) {
      const page = await reading(files, cores), warnings = [];
      page.on("console", (message) => warnings.push(message.text()));
      await found(page).waitFor();
      assert.deepEqual([await readers(page), warnings.filter((text) => /second reader/.test(text))], [[count, count], []]);
      await page.close();
    }
    for (const second of ["throw new Error('no memory')", ""]) {
      const page = await reading(largeSingle, 8, undefined, second);
      await found(page).waitFor();
      assert.deepEqual(await readers(page), [2, 2]);
      await page.close();
    }
    const both = await reading(largeSingle, 8, "", "");
    await both.locator(".studio-progress-cancel").click();
    await both.locator(".studio-progress-hud").waitFor({ state: "hidden" });
    assert.deepEqual(await readers(both), [2, 2]);
    await both.close();
    // A splittable STEP assembly runs the part-level worker pool and terminates every spawned worker cleanly.
    const splitPage = await reading(parts, 8), splitWarnings = [];
    splitPage.on("console", (message) => splitWarnings.push(message.text()));
    await found(splitPage).waitFor();
    const [splitCount, splitStopped] = await readers(splitPage);
    assert.ok(splitCount > 2, `expected STEP split pool (>2 workers), got ${splitCount}`);
    assert.equal(splitStopped, splitCount, "every spawned split worker must terminate");
    assert.deepEqual(splitWarnings.filter((text) => /second reader/.test(text)), []);
    await splitPage.close();
    console.log("two large files are read at the same time, with one reader left if the other fails");
    assert.deepEqual(errors, []);
    console.log("no browser errors and no request to an unknown site");

    // The graphics context of a drawing goes away and comes back. The camera does not move.
    await p.goto(root + "studio/?files=1");
    await compareFiles(p, drawingPair());
    for (const layout of ["Single view", "Side by side"]) {
      await btn(layout).click();
      await p.waitForTimeout(1000);
      const canvas = p.locator(".studio-drawing canvas"), sentence = p.locator(".studio-stage-fallback"), before = [];
      for (let i = 0; i < await canvas.count(); i++) before.push(await canvas.nth(i).screenshot());
      const contexts = await p.evaluateHandle(() => [...document.querySelectorAll(".studio-drawing canvas")].map((el) => el.getContext("webgl2").getExtension("WEBGL_lose_context")));
      await contexts.evaluate((list) => list.forEach((one) => one.loseContext()));
      await sentence.waitFor();
      await contexts.evaluate((list) => list.forEach((one) => one.restoreContext()));
      await sentence.waitFor({ state: "detached" });
      for (const [i, image] of before.entries()) {
        let same = false;
        for (let tries = 0; !same && tries < 20; tries++) {
          await p.waitForTimeout(250);
          same = image.equals(await canvas.nth(i).screenshot());
        }
        assert.ok(same, layout + " is not drawn again");
      }
    }
    console.log("a lost drawing view says so and returns");

    // The real address, answered by the local build, with a stand-in for the script that Vercel serves.
    const site = "https://compair-cad.vercel.app/", rawFiles = "https://raw.githubusercontent.com/acme/secret-robot/";
    const script = `(() => {
      let edit, first = true;
      window.va = (type, value) => {
        if (type === "beforeSend") return (edit = value);
        const url = new URL(location.href);
        url.pathname = value.path;
        const event = edit({ type, url: url.href });
        const from = document.referrer, own = from.includes(location.host);
        if (event) fetch("/_vercel/insights/view", { method: "POST",
          body: JSON.stringify([event, value.route, ...(first && !own ? [from] : [])]) });
        first = false;
      };
      window.vaq.forEach((call) => window.va(...call));
    })()`;
    for (const blocked of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const sent = [], referrers = [];
      await context.route("**/*", async (route) => {
        const request = route.request(), url = request.url();
        if (url.startsWith(rawFiles)) return route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } });
        if (!url.startsWith(site)) return url.startsWith("http") ? (errors.push(url), route.abort()) : route.continue();
        const path = url.slice(site.length);
        if (path === "_vercel/insights/script.js")
          return blocked ? route.abort("blockedbyclient") : route.fulfill({ contentType: "text/javascript", body: script });
        if (path === "_vercel/insights/view") {
          sent.push(JSON.parse(request.postData()));
          referrers.push((await request.allHeaders()).referer);
          return route.fulfill({ body: "OK" });
        }
        if (path.startsWith("api/")) return errors.push("a browser run by a script is counted"), route.abort();
        return route.fulfill({ response: await route.fetch({ url: root + path }) });
      });
      const p = await context.newPage();
      p.setDefaultTimeout(18000);
      p.on("pageerror", (e) => errors.push(e.message));
      const btn = (name) => p.getByRole("button", { name, exact: true });
      const views = [], from = "https://github.com/acme/secret-robot/pull/4821";
      const expect = async (name, ...first) => {
        views.push([{ type: "pageview", url: site + name }, "/" + name, ...first]);
        if (blocked) return;
        for (let i = 0; i < 100 && sent.length < views.length; i++) await p.waitForTimeout(50);
        assert.deepEqual(sent, views);
      };
      const choose = async (...names) => {
        for (const [i, name] of names.entries()) await p.locator("input[type=file]").nth(i).setInputFiles(
          name.startsWith("/") ? name : { name, mimeType: "text/plain", buffer: Buffer.from("# secret") });
      };
      await p.goto(site + "?repo=acme/secret-robot", { referer: from });
      await expect("", "https://github.com/");
      await btn("GitHub setup").click();
      await expect("setup");
      await btn("Close").click();
      await p.waitForURL(site + "?repo=acme/secret-robot");
      await p.goto(site + "?setup=1");
      await btn("Close").click();
      await p.waitForURL(site);
      await expect("setup", "");
      const files = picker(p), changes = p.getByRole("group", { name: "Detected changes" });
      await p.goto(site + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79&hide=3", { referer: from });
      await ready(p);
      for (const name of [/All parts/, "Report", /Changes/]) await p.getByRole("tab", { name }).click();
      await expect("studio/sample/voron-tap-r6-r8", "https://github.com/");
      await chooseSample(p, "Satellite Circuit");
      await p.waitForURL(site + "studio/?sample=upsat-power-board");
      await expect("studio/sample/upsat-power-board");
      await p.goto(site + "compare/?files=1#source=https://github.com/acme/secret-robot/pull/4821", { referer: from });
      await expect("studio/files", "https://github.com/");
      await choose("secret-old.sldprt", "secret-new.sldprt");
      await p.getByText(/is unsupported/).waitFor();
      await chooseFiles(p, ["secret-old.obj", "secret-new.obj"].map((name) => textFile(name, "# secret")));
      await files.getByRole("alert").waitFor();
      await compareFiles(p, [base, head]);
      await listed(p).filter({ hasText: "mass" }).click();
      await expect("studio/own-files");
      const details = "#" + new URLSearchParams({
        repo: "acme/secret-robot", pr: "4821", run: "9911", base: "a".repeat(40), head: "b".repeat(40),
        old: "secret.stl", new: "secret.stl", unit: "mm", t: "0.15",
      });
      await p.goto("about:blank");
      await p.goto(site + "compare/?preview=1" + details, { referer: from });
      await p.getByText(/Could not (load|download)/).first().waitFor();
      await expect("studio/pull-request", "https://github.com/");
      await p.waitForTimeout(300);
      assert.equal(sent.length, blocked ? 0 : views.length);
      assert.ok(referrers.every((address) => address === site), "the address is in a header");
      assert.deepEqual(await context.cookies(), []);
      assert.deepEqual(await p.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].sort()), ["compair:prefs:v1", "compair:recent-reviews:v1", "compair:views:v1"]);
      assert.doesNotMatch(await p.evaluate(() => localStorage.getItem("compair:views:v1")), /secret|arm/);
      assert.deepEqual(errors, []);

      await p.goto("about:blank");
      await p.goto(site + "studio/?files=1#source=https://github.com/acme/secret-robot/pull/4821", { referer: from });
      await expect("studio/files", "https://github.com/");
      const mesh = (height) => ({ name: `secret-${height}.obj`, mimeType: "text/plain",
        buffer: Buffer.from(`v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
      for (const [i, height] of [20, 24].entries()) await files.locator("input[type=file]").nth(i).setInputFiles(mesh(height));
      await files.getByRole("button", { name: "Compare", exact: true }).click();
      await changes.waitFor();
      await expect("studio/own-files");
      await chooseSample(p, "Bionic Hand");
      await p.waitForURL(site + "studio/?sample=openhand-prosthetic");
      await expect("studio/sample/openhand-prosthetic");
      await p.goto(site + "studio/");
      await changes.waitFor();
      await expect("studio/sample/upsat-power-board", "");
      await compareFiles(p, [base, head]);
      await expect("studio/own-files");
      await p.goto(site + "studio/?sample=doomcube-frame");
      await ready(p);
      await expect("studio/sample/doomcube-frame", "");
      await p.goto(site + "studio/?preview=1" + details, { referer: from });
      await p.getByText(/Could not (load|download)/).first().waitFor();
      await expect("studio/pull-request", "https://github.com/");
      await p.goto(site + "studio/?sample=gantry-3way");
      await changes.waitFor();
      await expect("studio/sample/gantry-3way", "");
      await p.goto(site + "studio/?preview=1" + details.replaceAll("secret.stl", "secret.dxf"), { referer: from });
      await p.getByText(/Could not (load|download)/).first().waitFor();
      await expect("studio/pull-request", "https://github.com/");
      await p.goto(site + "docs/");
      await expect("docs", "");
      for (const [address, text] of [["studio/?sample=secret", "This sample does not exist."], ["404.html", "This page could not be found."]]) {
        await p.goto(site + address);
        await p.getByText(text).waitFor();
      }
      await p.waitForTimeout(300);
      assert.equal(sent.length, blocked ? 0 : views.length);
      assert.ok(referrers.every((address) => address === site), "the address is in a header");
      assert.deepEqual(await context.cookies(), []);
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log("page views hold only page names, and the site works without the script");
  } finally {
    await browser.close();
  }
}
// CI runs each group in its own job, as SHARD=1/2 and 2/2. Without SHARD, all of them run.
const groups = [
  // The main review takes longer than all the others together.
  [
    () => import("./check-discovery.mjs"),
    mainReview,
  ],
  [
    checkDocs,
    checkDialog,
    homeFormats,
    homeWipe,
    homeFormatRow,
    touchFiles,
    previewNames,
    countedUse,
    endlessBrep,
    refusedWebGL,
    withoutWebGL,
    drawings,
    memoryBudget,
    reviewAppearance,
    studioDepthPrecision,
    studioSharedFaces,
    () => import("./check-flicker.mjs"),
    studioHoverCoalescing,
    studioNativeIntake,
    studioSampleAbort,
    studioClippedPicking,
    studioInnerPicking,
    studioTwoColors,
    studioPartSize,
    studioSelectSeveral,
    studioChangeGroups,
    studioRowDrag,
    () => import("./check-guided-review.mjs"),
    studioVariantExport,
    studioLazyPrPairs,
    studioMixedPrPairs,
    robotPrPairs,
    studioWholeFitResize,
    studioDecisionPersistence,
    studioBatchMemoryReservation,
    studioOccurrenceIdentity,
    studioComparisonSettings,
    studioUnitRefit,
    studioLocalHistory,
    studioSampleMenu,
    studioRecent,
    studioPanelResize,
    studioTooltips,
    studioMenusFit,
    studioLeaves,
    earlierSaves,
    checkResponsive,
    checkCompactSplit,
    async () => (await import("./check-cut-files.mjs")).checkCutFiles(),
    () => import("./check-local-review-vault.mjs"),
    () => import("./check-portable-review.mjs"),
    checkReviewEntry,
  ],
];
(async () => {
  const [shard, total] = (process.env.SHARD || "").split("/").map(Number);
  assert.ok(!process.env.SHARD || (total === groups.length && groups[shard - 1]), "SHARD does not match the groups");
  for (const check of process.env.SHARD ? groups[shard - 1] : groups.flat()) await check();
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
// The CAD kernel takes 2 GB for a sphere with a radius of 10 m, in a file of 2 KB. Each comparison has a budget for its
// memory: it is refused before it starts, or the reader is stopped, and the page stays as it was.
async function memoryBudget() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const sphere = ["ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));", "ENDSEC;", "DATA;",
    "#1=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#2);", "#2=APPLICATION_CONTEXT('core data for automotive mechanical design processes');",
    "#3=SHAPE_DEFINITION_REPRESENTATION(#4,#10);", "#4=PRODUCT_DEFINITION_SHAPE('','',#5);", "#5=PRODUCT_DEFINITION('design','',#6,#9);", "#6=PRODUCT_DEFINITION_FORMATION('','',#7);",
    "#7=PRODUCT('ball','ball','',(#8));", "#8=PRODUCT_CONTEXT('',#2,'mechanical');", "#9=PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');",
    "#10=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11,#15),#27);", "#11=AXIS2_PLACEMENT_3D('',#12,#13,#14);", "#12=CARTESIAN_POINT('',(0.,0.,0.));", "#13=DIRECTION('',(0.,0.,1.));", "#14=DIRECTION('',(1.,0.,-0.));",
    "#15=MANIFOLD_SOLID_BREP('',#16);", "#16=CLOSED_SHELL('',(#17));", "#17=ADVANCED_FACE('',(#18),#22,.T.);", "#18=FACE_BOUND('',#19,.T.);", "#19=VERTEX_LOOP('',#20);", "#20=VERTEX_POINT('',#21);",
    "#21=CARTESIAN_POINT('',(6.123233995737E-13,-1.499759782662E-28,-1.E+04));", "#22=SPHERICAL_SURFACE('',#23,1.E+04);", "#23=AXIS2_PLACEMENT_3D('',#24,#25,#26);", "#24=CARTESIAN_POINT('',(0.,0.,0.));",
    "#25=DIRECTION('',(0.,0.,1.));", "#26=DIRECTION('',(1.,0.,0.));",
    "#27=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#31)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#28,#29,#30)) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'));",
    "#28=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));", "#29=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));", "#30=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());",
    "#31=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#28,'distance_accuracy_value','confusion accuracy');", "#32=PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#7));", "ENDSEC;", "END-ISO-10303-21;", ""].join("\n");
  const file = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const plates = ["base", "head"].map((side) => fileURLToPath(new URL(`../../fixtures/controlled/c16_hole_shift/${side}.step`, import.meta.url)));
  // Only the count of the faces matters before the start: 7,000 of them need about 1 GB. These belong to no solid, and
  // the sphere is small, so the file itself is read in a moment.
  const faces = sphere.replaceAll("1.E+04", "1.E+01").replace("#17=", Array.from({ length: 6999 }, (_, i) => `#${1000 + i}=ADVANCED_FACE('',(#18),#22,.T.);`).join("\n") + "\n#17=");
  // What the browser tells about the device is set here. The page counts its readers and the ones that it ended.
  const open = async (device, options = {}) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options });
    p.setDefaultTimeout(18000);
    p.crashed = false;
    p.on("crash", () => (p.crashed = true));
    await p.addInitScript(({ memory, cores = 2, vendor }) => {
      Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => memory });
      Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => cores });
      if (vendor) Object.defineProperty(Navigator.prototype, "vendor", { get: () => vendor });
      window.readers = 0;
      window.stopped = 0;
      window.Worker = class extends Worker {
        constructor(url) { super(url); window.readers++; }
        terminate() { window.stopped++; super.terminate(); }
      };
    }, device);
    await p.goto(root + "studio/?files=1");
    return p;
  };
  const compare = (p, old, now) => chooseFiles(p, [old, now]);
  const said = (p, text, timeout) => picker(p).getByRole("alert").filter({ hasText: text }).waitFor({ timeout });
  const readers = (p) => p.evaluate(() => [window.readers, window.stopped]);
  const stays = async (p, names) => {
    assert.equal(await picker(p).isVisible(), true);
    for (const name of names) assert.equal(await picker(p).locator(".studio-file-slot").getByText(name).count(), 1, name);
    assert.equal(await picker(p).getByRole("button", { name: "Compare", exact: true }).isEnabled(), true);
    assert.equal(p.crashed, false);
  };
  const stop = "Stopped: reading the old file took more than 195 MB of memory, far more than a file with 1 face should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again, or try the GitHub Action.";
  try {
    // While it reads: the sphere is stopped at its budget, and the next comparison works.
    const p = await open({ memory: 8 });
    await compare(p, file("old.step", sphere), file("new.step", sphere));
    await said(p, stop, 5000);
    await stays(p, ["old.step", "new.step"]);
    assert.deepEqual(await readers(p), [1, 1]);
    await compare(p, ...plates);
    await found(p).waitFor();
    assert.equal(p.crashed, false);
    await p.close();
    // Two readers: the one that passes its budget ends both.
    const padded = sphere.replace("DATA;", "DATA;\n" + "/* padding, because small files have one reader */\n".repeat(12000));
    const two = await open({ memory: 8, cores: 8 });
    await compare(two, file("old.step", padded), file("new.step", padded));
    await said(two, /^Stopped: reading the (old|new) file took more than 19\d MB of memory, far more than a file with 1 face should need\./, 5000);
    await stays(two, ["old.step", "new.step"]);
    assert.deepEqual(await readers(two), [2, 2]);
    await two.close();
    // Before the start: a device that reports little memory still compares small parts, and starts nothing for large ones.
    const little = await open({ memory: 0.25 });
    await compare(little, ...plates);
    await found(little).waitFor();
    await little.evaluate(() => (window.readers = window.stopped = 0));
    await compare(little, file("large-old.step", faces), file("large-new.step", faces));
    await said(little, "These files need about 1 GB of memory to compare, and a comparison on this device may use 450 MB. Nothing was started. Export the changed subassembly from both revisions, or try the GitHub Action.", 2000);
    await stays(little, ["large-old.step", "large-new.step"]);
    assert.deepEqual(await readers(little), [0, 0]);
    await little.close();
    // A phone or tablet gets less than a computer, also when its browser does not report memory. A narrow window is no phone.
    for (const [options, vendor, refused] of [
      [{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "", true],
      [{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "Apple Computer, Inc.", true],
      [{ viewport: { width: 390, height: 844 } }, "", false],
      [{}, "Apple Computer, Inc.", false],
    ]) {
      const q = await open({ vendor }, options);
      await compare(q, file("large-old.step", faces), file("large-new.step", faces));
      if (refused) await said(q, vendor ? /^These files need about [2-9](\.\d)? GB of memory to compare, and a comparison on this device may use 800 MB\. Nothing was started\. .*, or use a computer\.$/
        : /^These files need about 1 GB of memory to compare, and a comparison on this device may use 800 MB\. Nothing was started\. .*, or use a computer\.$/);
      else await ready(q);
      assert.equal((await readers(q))[0], refused ? 0 : 1);
      await q.close();
    }
    console.log("a comparison keeps to its memory budget, and the page says why it did not start or was stopped");
  } finally {
    await browser.close();
  }
}

// The Report tab follows the shared preference, and its text can be read on both papers.
async function reviewAppearance() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    const p = await context.newPage();
    p.setDefaultTimeout(18000);
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&tab=about");
    await ready(p);
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const luminance = (rgb) => rgb.map(c => {
      c /= 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    }).reduce((l, c, i) => l + c * [.2126, .7152, .0722][i], 0);
    const contrast = (fg, bg) => {
      const [lo, hi] = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
      return (hi + .05) / (lo + .05);
    };
    // Composite transparent/translucent ancestor backgrounds exactly as painted.
    const contrastAt = async (locator) => {
      const colors = await locator.evaluate(el => {
        const components = c => c.match(/[\d.]+/g).map(Number);
        const backgrounds = [];
        for (let node = el; node; node = node.parentElement) {
          backgrounds.unshift(components(getComputedStyle(node).backgroundColor));
        }
        let bg = [255, 255, 255];
        for (const [r, g, b, a = 1] of backgrounds) {
          bg = [r, g, b].map((n, i) => n * a + bg[i] * (1 - a));
        }
        return { fg: components(getComputedStyle(el).color).slice(0, 3), bg };
      });
      return contrast(colors.fg, colors.bg);
    };
    const report = p.locator(".studio-report-panel"), drawer = p.getByRole("dialog", { name: "Inspector" });
    const verify = async (theme) => {
      await p.locator(`.studio-root[data-studio-theme=${theme}]`).waitFor();
      assert.equal(await p.evaluate(() => document.documentElement.dataset.studioTheme), theme);
      assert.equal(await report.evaluate(el => getComputedStyle(el).colorScheme), theme);
      for (const text of [report.locator("p").first(), report.locator(".text-muted").last(), report.locator("h3").first(), report.locator(".link").first(), report.locator("summary").first()])
        assert.ok(await contrastAt(text) >= 4.5, `${theme} report text contrast: ${await text.textContent()}`);
      await p.getByRole("tab", { name: "BOM" }).click();
      for (const cell of await report.locator("th, td").all())
        assert.ok(await contrastAt(cell) >= 4.5, `${theme} quantities contrast: ${await cell.textContent()}`);
      await p.getByRole("tab", { name: "Report" }).click();
    };
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await btn("Dark mode").click();
      for (const width of [320, 390, 1280]) {
        await p.setViewportSize({ width, height: 900 });
        await p.waitForTimeout(300);
        if (!await p.locator(".studio-panel").isVisible()) await p.getByRole("button", { name: /Open inspector panel/ }).click();
        await verify(theme);
        // Four tabs and the close button fit.
        assert.deepEqual(await p.locator(".studio-panel-header").evaluate(el => {
          const frame = el.getBoundingClientRect();
          return [...el.querySelectorAll("button")].filter(button => {
            const box = button.getBoundingClientRect();
            return box.left < frame.left || box.right > frame.right + 1;
          }).map(button => button.textContent);
        }), [], `${theme} inspector tabs fit at ${width}`);
        if (width < 700) await drawer.getByRole("button", { name: "Collapse inspector", exact: true }).click();
      }
      await p.reload();
      await ready(p);
      await verify(theme);
      await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&tab=about&setup=1");
      const setup = p.getByRole("dialog", { name: "GitHub setup" });
      await setup.waitFor();
      for (const text of [setup.locator("p").first(), setup.locator(".btn-primary"), setup.locator(".btn-secondary"), setup.locator(".workflow-links a").first()])
        assert.ok(await contrastAt(text) >= 4.5, `${theme} setup contrast: ${await text.textContent()}`);
      await setup.getByRole("button", { name: "Close" }).click();
      await ready(p);
    }
    const other = await context.newPage();
    await other.goto(root + "studio/");
    await other.locator(".studio-root[data-studio-theme=dark]").waitFor();
    await btn("Dark mode").click();
    await other.locator(".studio-root[data-studio-theme=light]").waitFor();
    await verify("light");
    await context.close();
    console.log("the report, the quantities and the setup window can be read in both themes");
  } finally {
    await browser.close();
  }
}

// Actual Studio draw calls use camera-relative clipping at every zoom level.
async function studioDepthPrecision() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    await p.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype;
      const locations = new WeakMap(), projections = new WeakMap(), states = new WeakMap();
      const state = gl => {
        if (!states.has(gl)) states.set(gl, { viewport: [], program: null });
        return states.get(gl);
      };
      window.studioDepthViews = {};
      const location = proto.getUniformLocation;
      proto.getUniformLocation = function(program, name) {
        const loc = location.call(this, program, name);
        if (loc && name === "projectionMatrix") locations.set(loc, program);
        return loc;
      };
      const use = proto.useProgram;
      proto.useProgram = function(program) { state(this).program = program; return use.call(this, program); };
      const viewport = proto.viewport;
      proto.viewport = function(...args) { state(this).viewport = args; return viewport.apply(this, args); };
      const matrix = proto.uniformMatrix4fv;
      proto.uniformMatrix4fv = function(loc, transpose, value, ...rest) {
        const program = locations.get(loc);
        if (program) {
          const offset = rest[0] || 0;
          projections.set(program, [value[offset + 10], value[offset + 14]]);
        }
        return matrix.call(this, loc, transpose, value, ...rest);
      };
      const draw = proto.drawElements;
      proto.drawElements = function(...args) {
        const st = state(this);
        const proj = projections.get(st.program);
        if (proj && this.canvas.closest?.(".studio-stage")) {
          window.studioDepthViews[st.viewport[0]] = { near: proj[1] / (proj[0] - 1), far: proj[1] / (proj[0] + 1), bits: this.getParameter(this.DEPTH_BITS) };
        }
        return draw.apply(this, args);
      };
    });
    const btn = name => p.getByRole("button", { name, exact: true });
    await p.goto(root + "studio/?sample=gantry-review");
    const changes = p.getByRole("group", { name: "Detected changes" });
    await changes.waitFor();
    const report = await changes.innerText();
    await btn("Side by side").click();
    const panes = p.locator(".studio-pane-canvas");
    await panes.nth(1).waitFor();
    // The pane elements can appear before their cameras and controls have
    // drawn. Use the two actual scissored projections as the readiness gate.
    await p.waitForFunction(() => Object.keys(window.studioDepthViews).length === 2);
    const capture = async (index, steps, deltaY) => {
      // Clear and dispatch in a single browser task. A frame after a separate
      // clear command could repopulate the map with pre-gesture projections.
      await panes.nth(index).evaluate((el, { steps, deltaY }) => {
        window.studioDepthViews = {};
        for (let i = 0; i < steps; i++) el.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
      }, { steps, deltaY });
      await p.waitForFunction(() => Object.keys(window.studioDepthViews).length === 2);
      return p.evaluate(() => Object.values(window.studioDepthViews));
    };
    const fit = await capture(0, 1, 100);
    const far = await capture(0, 40, 100);
    assert.equal(far.length, 2);
    for (const [i, depth] of far.entries()) {
      assert.ok(depth.near > fit[i].near && depth.near > 1000 && depth.far < 10000 && depth.far / depth.near < 2, "far camera must not retain the original tiny near plane");
      // Conservative upper bound on the world-space displacement of 70 depth units, the most between two solid parts.
      const unit = depth.far * (depth.far - depth.near) / (depth.near * 2 ** depth.bits);
      assert.ok(unit * 70 < 0.05, "polygon offset must not hide a solid part several mm away");
    }
    assert.ok(Math.abs(far[0].near - far[1].near) < 0.05, "synced panes preserve the same depth interval");
    assert.equal(await changes.innerText(), report);
    await btn("Sync views").click();
    await p.waitForFunction(() => document.querySelector(".studio-sync-btn")?.getAttribute("aria-pressed") === "false"
      && document.querySelectorAll(".studio-pane-reset").length === 2);
    const independent = await capture(0, 32, -100);
    assert.ok(independent[0].near < far[0].near * 0.5, "left pane zoomed closer");
    assert.ok(Math.abs(independent[1].near - far[1].near) < 0.05, "right pane kept its own camera");
    await btn("Sync views").click();
    await p.waitForFunction(() => document.querySelector(".studio-sync-btn")?.getAttribute("aria-pressed") === "true"
      && document.querySelectorAll(".studio-pane-reset").length === 0);
    const close = await capture(0, 40, -100);
    assert.ok(close.every(d => d.near > 0 && d.far > d.near && d.far < far[0].far));
    assert.ok(Math.abs(close[0].near - close[1].near) < 0.05);
    await p.keyboard.press("r");
    await btn("Single view").click();
    await p.evaluate(() => { window.studioDepthViews = {}; });
    await btn("Wipe").click();
    await p.waitForFunction(() => Object.values(window.studioDepthViews).some(d => d.near > 10 && d.far < 10000));
    await btn("Overlay").click();
    assert.equal(await changes.innerText(), report);
    assert.equal(await p.getByText("WebGL could not be initialized or was lost", { exact: false }).count(), 0);
    console.log("Studio depth precision across synced, independent, close, wipe and overlay passed");
  } finally {
    await browser.close();
  }
}

// Two parts can share a face, with other triangles on it. Each face then has one colour from every angle: that of the
// more important change, or in Overlay that of the version in front. The pointer names the part with that colour. A part right behind a wall stays hidden.
async function studioSharedFaces() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const place = new Matrix4().makeRotationFromEuler(new Euler(0.37, -0.61, 1.13)).setPosition(13.37, -8.21, 31.7);
    const chunks = [], meshes = [];
    let size = 0;
    const put = (array) => {
      const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength), at = size;
      chunks.push(bytes, Buffer.alloc(-bytes.length & 3));
      size += bytes.length + (-bytes.length & 3);
      return at;
    };
    // A plate of 30 x 30 x 6 with `cells` squares along each side. Its marks are on the half with x > 0.
    const plate = (cells, top = 0, side = 30, marked = false) => {
      const { attributes: { position }, index } = new BoxGeometry(side, side, 6, cells, cells, 1).translate(0, 0, top);
      const right = (i) => position.getX(index.array[i]) > 1e-3;
      const faces = Uint8Array.from({ length: index.count / 3 }, (_, i) => Number(right(3 * i) || right(3 * i + 1) || right(3 * i + 2)));
      meshes.push({ v: position.count, i: index.count, po: put(position.array), io: put(Uint32Array.from(index.array)), u16: false,
        ...(marked && { marks: { fo: put(faces), co: 0, c: 0 } }) });
      return meshes.length - 1;
    };
    const part = (name, x, g, s) => ({ id: name, def: name, name, path: name, g, s,
      m: place.clone().multiply(new Matrix4().makeTranslation(x, 0, 0)).transpose().elements.slice(0, 12) });
    const base = [part("old", -36, plate(1), "removed")];
    const head = [
      part("new", -36, plate(7), "added"),
      part("reshaped", 0, plate(10, 0, 30, true), "geometry_modified"),
      part("unsure", 0, plate(1), "unresolved_identity"),
      part("wall", 36, plate(1)),
      part("hidden", 36, plate(7, -0.12, 26), "added"),
    ];
    const changes = [...base.map((o, i) => ({ o, occ: { base: [i], head: [] } })), ...head.map((o, i) => ({ o, occ: { base: [], head: [i] } }))]
      .filter(({ o }) => o.s).map(({ o, occ }) => ({ category: o.s, level: "definition", name: o.name, occ }));
    const report = { mode: "exact", registration: null, reframed_placements: 0, symmetric_spins: 0, bom: [], geometry_bom: null, impacted_assemblies: [], changes,
      counts: Object.fromEntries(changes.map((c) => [c.category, changes.filter((d) => d.category === c.category).length])) };

    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    const sample = "**/samples/gantry-review/";
    await p.route(sample + "scene.json", (route) => route.fulfill({ json: { units: "mm", pairs: [], registration: null, meshes, base, head } }));
    await p.route(sample + "report.json", (route) => route.fulfill({ json: report }));
    await p.route(sample + "geometry.bin", (route) => route.fulfill({ body: Buffer.concat(chunks) }));

    // Each spot on the upper faces: which plate, and the colour there in Standard and in Overlay.
    const spots = [];
    for (const [plateX, x0, x1, standard, overlay] of [[-36, -13, 13, "red", "green"], [0, -13, -2, "purple", "purple"], [0, 2, 13, "orange", "orange"], [36, -13, 13, "grey", "grey"]])
      for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++)
        spots.push({ at: new Vector3(plateX + x0 + (x1 - x0) * i / 12, -13 + 26 * j / 12, 3).applyMatrix4(place), standard, overlay });
    const target = new Vector3().applyMatrix4(place);
    // The last camera is so close that one depth unit is hundreds of times larger, and the wall is the farthest plate.
    for (const [height, turn, distance] of [[89, 0.3, 170], [55, 1.2, 170], [35, 2.6, 170], [20, 4.4, 170], [12, 5.7, 170], [20, 3.1, 64]]) {
      const up = height * Math.PI / 180;
      const eye = new Vector3(Math.cos(up) * Math.cos(turn), Math.cos(up) * Math.sin(turn), Math.sin(up)).multiplyScalar(distance).applyMatrix4(place);
      for (const mode of height === 55 || height === 20 ? ["standard", "overlay"] : ["standard"]) {
        await p.goto(`${root}studio/?sample=gantry-review&mode=${mode}&cam=${[...eye, ...target].join(",")}`);
        await p.getByRole("group", { name: "Detected changes" }).waitFor();
        await p.addStyleTag({ content: ".studio-bottom-dock, .studio-stage-dock, .studio-surface-bar { visibility: hidden !important }" });
        const canvas = p.locator(".studio-stage canvas");
        await canvas.waitFor();
        const read = async () => {
          const clip = await canvas.boundingBox();
          const camera = new PerspectiveCamera(35, clip.width / clip.height, 1, 1000);
          camera.up.set(0, 0, 1);
          camera.position.copy(eye);
          camera.lookAt(target);
          camera.updateMatrixWorld();
          const at = spots.map((spot) => spot.at.clone().project(camera)).map(({ x, y }) => [(x + 1) / 2 * clip.width, (1 - y) / 2 * clip.height]);
          places = at.map(([x, y]) => [clip.x + x, clip.y + y]);
          return p.evaluate(async ([png, at]) => {
            const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
            const c = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
            c.drawImage(image, 0, 0);
            const { data } = c.getImageData(0, 0, image.width, image.height);
            return at.map(([x, y]) => {
              if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
              const [r, g, b] = data.subarray(4 * (Math.floor(y) * image.width + Math.floor(x))), most = Math.max(r, g, b), range = most - Math.min(r, g, b);
              if (range < most * 0.25) return "grey";
              if (g === most) return "green";
              if (b === most) return "purple";
              return g - b < range * 0.25 ? "red" : "orange";
            });
          }, [(await p.screenshot({ clip })).toString("base64"), at]);
        };
        let wrong, places, seen;
        for (let tries = 0; tries < 20 && wrong?.length !== 0; tries++) { // the first frames can be empty, or have another size
          await p.waitForTimeout(250);
          seen = await read();
          assert.ok(seen.filter(Boolean).length >= spots.length / 2, "most of the plates are in view");
          wrong = spots.flatMap((spot, i) => (!seen[i] || seen[i] === spot[mode] ? [] : [`${spot[mode]} is ${seen[i]}`]));
        }
        assert.deepEqual([...new Set(wrong)], [], `${mode} from ${height} degrees: ${wrong.length} of ${spots.length} spots`);
        for (let i = 6; i < spots.length; i += 23) if (seen[i]) {
          const name = { red: "Old", green: "New", purple: "Unsure", orange: "Reshaped", grey: "Wall" }[seen[i]];
          await p.mouse.move(...places[i]);
          await p.locator(".studio-hover-tip-name").filter({ hasText: new RegExp(`^${name}$`) }).waitFor();
        }
      }
    }
    console.log("parts that share a face have one colour and one name there from every angle, and a wall hides what is behind it");
  } finally {
    await browser.close();
  }
}

// Exports follow the selected revision rather than the full multi-view layout.
async function studioVariantExport() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(18000);
    await p.goto(root + "studio/?sample=gantry-3way");
    const revisions = p.getByRole("group", { name: "Compare revision" });
    await revisions.waitFor();
    const buttons = revisions.locator(".studio-panel-rev-btn");
    assert.equal(await buttons.count(), 2);
    const share = p.getByRole("button", { name: "Share link", exact: true });
    const panel = p.getByRole("dialog", { name: "Share link" });
    const download = async (format = "json") => {
      await share.click();
      const saved = p.waitForEvent("download");
      await panel.getByRole("button", { name: format === "json" ? "Save JSON" : "Save Markdown", exact: true }).click();
      const raw = await readFile(await (await saved).path(), "utf8");
      await panel.getByRole("button", { name: "Close share dialog" }).click();
      return format === "json" ? JSON.parse(raw) : raw;
    };
    await p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first().click();
    await p.getByRole("button", { name: "Flag", exact: true }).click();
    const original = await download();
    const origin = p.locator(".studio-result-origin");
    await p.locator(".studio-result-notes summary").click();
    assert.match(await origin.innerText(), /^Generated demo assembly\. .*exact STEP/);
    assert.equal(await p.locator(".studio-pr-scope").count(), 0);
    assert.ok(Object.values(original.review).includes("investigate"));
    await buttons.nth(1).click();
    assert.equal(await buttons.nth(1).getAttribute("aria-pressed"), "true");
    const derived = await download();
    assert.ok(await origin.isVisible(), "a derived revision says so above the changes");
    assert.match(await origin.innerText(), /derived in your browser.*No file was compared/);
    assert.notEqual(original.title, derived.title);
    assert.ok(original.report.changes.length > 1);
    assert.equal(derived.report.changes.length, 1);
    assert.equal(derived.report.changes[0].category, "position_modified");
    assert.ok(derived.notes.some(note => /Derived demonstration/.test(note)));
    assert.equal(Object.hasOwn(derived, "scene"), false);
    assert.deepEqual(derived.review, {});
    await buttons.nth(0).click();
    assert.deepEqual((await download()).review, original.review);

    // A shared GitHub preview reports only the pinned pair, not the whole PR.
    const [base, head] = ["a", "b"].map(c => c.repeat(40));
    const mesh = height => `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`;
    for (const [sha, side, name, height] of [[base, "base", "old.obj", 20], [head, "head", "new.obj", 24]]) {
      await p.route(`https://raw.githubusercontent.com/owner/repo/${sha}/cad/${name}`, route =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: mesh(height) }));
      const step = await readFile(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url));
      await p.route(`https://raw.githubusercontent.com/owner/repo/${sha}/cad/plate.step`, route =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: step }));
    }
    const preview = new URLSearchParams({ repo: "owner/repo", pr: "12", base, head, unit: "cm", t: "0.4", index: "1", total: "3" });
    preview.append("old", "cad/plate.step");
    preview.append("new", "cad/plate.step");
    preview.append("old", "cad/old.obj");
    preview.append("new", "cad/new.obj");
    await p.goto(root + "studio/?preview=1#" + preview);
    await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    const scope = p.getByRole("region", { name: "Pull request review scope" });
    const scopeLink = scope.getByRole("link", { name: "All changed files on GitHub" });
    const checkScope = async (file, count) => {
      await scope.waitFor();
      assert.equal(await scope.locator(".studio-pr-scope-file").textContent(), file);
      assert.equal(await scope.getByRole("status").textContent(), count);
      assert.equal(await scopeLink.getAttribute("href"), "https://github.com/owner/repo/pull/12/files");
      assert.ok(await scope.evaluate(el => {
        const box = el.getBoundingClientRect(), status = el.querySelector("[role=status]"), link = el.querySelector("a");
        const text = status.getBoundingClientRect(), target = link.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth + 1 && text.bottom <= box.bottom + 1 && text.right <= box.right + 1 && target.height >= 24 && target.right <= box.right + 1;
      }));
      await scopeLink.focus();
      assert.ok(await scopeLink.evaluate(el => document.activeElement === el));
    };
    const closeMobileInspector = async () => {
      await p.waitForFunction(() => !document.querySelector(".studio-panel") || document.querySelector('.studio-panel[aria-modal="true"]'));
      const drawer = p.getByRole("dialog", { name: "Inspector" });
      if (await drawer.count()) {
        await drawer.getByRole("button", { name: "Collapse inspector", exact: true }).click();
        await drawer.waitFor({ state: "detached" });
        await p.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Open inspector panel"));
      }
    };
    await checkScope("new.obj", "Pair 2 of 2 listed · 3 CAD files · 1 not listed");
    // The label remains available without the dismissible inspector on a phone.
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 844 });
      await closeMobileInspector();
      await checkScope("new.obj", "Pair 2 of 2 listed · 3 CAD files · 1 not listed");
    }
    await p.getByRole("button", { name: "Dark mode", exact: true }).click();
    await checkScope("new.obj", "Pair 2 of 2 listed · 3 CAD files · 1 not listed");
    await p.getByRole("button", { name: "Dark mode", exact: true }).click();
    await p.setViewportSize({ width: 1440, height: 900 });
    const publicReport = await download();
    assert.equal(publicReport.title, "cad/old.obj → cad/new.obj");
    assert.equal(publicReport.source, "https://github.com/owner/repo/pull/12");
    assert.ok(publicReport.notes.includes("Base commit: " + base));
    assert.ok(publicReport.notes.includes("Head commit: " + head));
    assert.ok(publicReport.notes.includes("Report covers file pair 2 of 2 shown in this preview."));
    assert.ok(publicReport.notes.some(note => note.includes("Showing 2 of 3 CAD files.") && note.includes("read in cm")));
    assert.ok(publicReport.notes.some(note => note.includes("triangle can extend beyond the edit")));
    const publicMarkdown = await download("md");
    assert.match(publicMarkdown, /Showing 2 of 3 CAD files/);
    preview.set("run", "123");
    preview.set("index", "0");
    preview.set("total", "300+");
    await p.goto("about:blank");
    // Links of earlier Action comments open here too.
    await p.goto(root + "compare/?preview=1#" + preview);
    await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    await checkScope("plate.step", "Pair 1 of 2 listed · at least 300 CAD files · at least 298 not listed");
    await p.setViewportSize({ width: 320, height: 844 });
    await closeMobileInspector();
    await checkScope("plate.step", "Pair 1 of 2 listed · at least 300 CAD files · at least 298 not listed");
    await p.setViewportSize({ width: 1440, height: 900 });
    const actionReport = await download();
    assert.equal(actionReport.title, "cad/plate.step → cad/plate.step");
    assert.ok(actionReport.notes.includes("See the GitHub report for exact STEP checks."));
    assert.ok(actionReport.notes.includes("https://github.com/owner/repo/actions/runs/123"));
  } finally {
    await browser.close();
  }
}

// Repeated identical OBJ names are not a single physical part.
async function studioOccurrenceIdentity() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
    p.setDefaultTimeout(30000);
    // Count actual triangles rendered in each scissored Studio pane, not CSS
    // flags alone. Each input occurrence is one triangle.
    await p.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype;
      const clear = proto.clear, arrays = proto.drawArrays, elements = proto.drawElements;
      const own = gl => gl.canvas.closest?.(".studio-stage");
      window.pinTriangles = {};
      proto.clear = function(...args) {
        if (own(this)) window.pinTriangles = {};
        return clear.apply(this,args);
      };
      function count(gl, mode, n) {
        if (own(gl) && mode === gl.TRIANGLES) {
          const x = gl.getParameter(gl.VIEWPORT)[0];
          window.pinTriangles[x] = (window.pinTriangles[x] || 0) + n / 3;
        }
      }
      proto.drawArrays = function(mode, first, n) { count(this, mode, n); return arrays.call(this,mode,first,n); };
      proto.drawElements = function(mode,n,type,offset) { count(this, mode, n); return elements.call(this,mode,n,type,offset); };
    });
    const pins = (move, name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(Array.from({ length: 12 }, (_, i) => {
      const x = 4 * i + (i === 7 ? move : 0);
      return `o pin\nv ${x} 0 0\nv ${x+1} 0 0\nv ${x} 1 0\nf -3 -2 -1\n`;
    }).join("")) });
    await p.goto(root + "studio/?files=1");
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await files.waitFor();
    await files.locator("input[type=file]").nth(0).setInputFiles(pins(0,"before.obj"));
    await files.locator("input[type=file]").nth(1).setInputFiles(pins(2,"after.obj"));
    await files.getByRole("button", { name: "Compare", exact: true }).click();
    const changes = p.getByRole("group", { name: "Detected changes" });
    const row = changes.locator(".studio-list-row");
    await row.waitFor();
    assert.equal(await row.count(),1);
    assert.match(await row.textContent(), /Moved.*2 mm/);
    const btn = name => p.getByRole("button", {name, exact:true});
    await btn("Side by side").click();
    const actual = async (each) => {
      await p.waitForFunction(n => {
        const counts = Object.values(window.pinTriangles);
        return counts.length === 2 && counts.every(v => v === n);
      },each);
    };
    await actual(12);
    await row.click();
    await btn("Flag").click();
    assert.equal(await btn("Flag").getAttribute("aria-pressed"),"true");
    await btn("Hide selected").click();
    await p.keyboard.press("r");
    await actual(11);
    await p.locator(".studio-hidden-strip").getByText("1 hidden").waitFor();
    assert.equal(await row.locator("xpath=..").getAttribute("data-hidden"),"true");
    await p.getByRole("tab",{name:/All parts/}).click();
    const parts=p.getByRole("group",{name:"All parts in assembly"});
    assert.equal(await parts.locator(".studio-list-row").count(),12);
    assert.equal(await parts.locator("[data-hidden=true]").count(),1);
    await parts.getByRole("button",{name:"Unhide Pin",exact:true}).click();
    await actual(12);
    assert.equal(await parts.locator("[data-hidden=true]").count(),0);
    await p.getByRole("tab",{name:/Changes/}).click();
    await row.click();
    assert.equal(await btn("Flag").getAttribute("aria-pressed"),"true");
    await btn("Isolate").click();
    await actual(1);
    await btn("Isolate").click();
    await p.keyboard.press("r");
    await actual(12);
    const share = btn("Share link");
    await share.click();
    const download = p.waitForEvent("download");
    await btn("Save JSON").click();
    const exported=JSON.parse(await readFile(await(await download).path(),"utf8"));
    assert.deepEqual(exported.report.counts,{position_modified:1});
    assert.deepEqual(exported.report.changes[0].occ,{base:[7],head:[7]});
    assert.deepEqual(Object.values(exported.review),["investigate"]);
    console.log("Studio repeated-name occurrence identity, rendered hide/isolate and decision scope passed");
  } finally { await browser.close(); }
}

// Decisions belong to the exact report and pair, not a file name, slot, or URL.
async function studioDecisionPersistence() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    await p.addInitScript(() => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = async function() {
        if (this instanceof File && this.name === "delayed.obj" && window.holdLocalRead) {
          await new Promise(resolve => { window.releaseLocalRead = resolve; });
        }
        return read.call(this);
      };
    });
    // With this, the page loads no sample before it is chosen.
    await p.addInitScript(() => Object.defineProperty(Navigator.prototype, "connection", { get: () => ({ saveData: true }) }));
    const storeKey = "compair:studio-decisions:v2";
    const priorKey = "compair:studio-decisions:v1";
    const mesh = (height, name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(
      `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
    const ready = async () => {
      await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
      await p.getByRole("group", { name: "Detected changes" }).waitFor();
    };
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    const chooseRow = async () => {
      const first = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first();
      if (await first.getAttribute("aria-pressed") !== "true") await first.click();
      await flag.waitFor();
    };
    const runLocal = async (heights) => {
      await p.goto("about:blank");
      await p.goto(root + "studio/?files=1");
      const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
      await files.waitFor();
      for (let i = 1; i < heights.length; i++) await files.getByRole("button", { name: "Add version", exact: true }).click();
      const inputs = files.locator("input[type=file]");
      assert.equal(await inputs.count(), heights.length + 1);
      await inputs.nth(0).setInputFiles(mesh(20, "base.obj"));
      for (let i = 0; i < heights.length; i++) await inputs.nth(i + 1).setInputFiles(mesh(heights[i], "revision.obj"));
      await files.getByRole("button", { name: heights.length > 1 ? `Compare ${heights.length + 1} versions` : "Compare", exact: true }).click();
      await ready();
      await chooseRow();
    };
    const pressed = () => flag.getAttribute("aria-pressed");
    await runLocal([24]);
    await flag.click();
    assert.equal(await pressed(), "true");
    const stored = await p.evaluate(key => localStorage.getItem(key), storeKey);
    assert.ok(stored);
    assert.doesNotMatch(stored, /base\.obj|revision\.obj|geometry_modified/);
    assert.equal(JSON.parse(stored).entries.length, 1);
    // Simulate the prior implementation copying an old decision into a valid report scope,
    // then deleting the old numbered record. A valid-looking v1 entry is not proof of a review.
    const poisoned = JSON.stringify({ version: 1, entries: JSON.parse(stored).entries.map(entry =>
      ({ key: entry.key, decisions: { 0: "accepted" } })) });
    await p.evaluate(({ storeKey, priorKey, poisoned }) => {
      localStorage.setItem(priorKey, poisoned);
      localStorage.removeItem(storeKey);
    }, { storeKey, priorKey, poisoned });
    await runLocal([24]);
    assert.equal(await pressed(), "false");
    assert.equal(await p.getByRole("button", { name: "Approve", exact: true }).getAttribute("aria-pressed"), "false");
    await p.getByText("Earlier saved review decisions may have been assigned to the wrong changes. They remain on this device but are not restored. Review the changes again.").waitFor();
    assert.equal(await p.evaluate(key => localStorage.getItem(key), priorKey), poisoned);
    await flag.click();
    assert.equal(await pressed(), "true");
    await runLocal([24]);
    assert.equal(await pressed(), "true");
    assert.equal(await p.evaluate(key => localStorage.getItem(key), priorKey), poisoned);

    {
    // Starting a local batch is transactional: failed/cancelled new drafts
    // leave the installed decision, selected row, category and hidden part intact.
    const installedUrl = p.url();
    const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    const category = p.getByRole("button", { name: "Filter changes by category" });
    const currentRow = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row[aria-pressed=true]");
    await p.getByRole("button", { name: "Hide selected", exact: true }).click();
    if (!await currentRow.count()) await chooseRow();
    const context = { row: await currentRow.getAttribute("data-review-change"), hidden: await p.locator(".studio-hidden-strip").textContent(), filter: await category.getAttribute("data-tip") };
    const assertContext = async () => {
      assert.equal(p.url(), installedUrl);
      assert.equal(await pressed(), "true");
      assert.equal(await currentRow.getAttribute("data-review-change"), context.row);
      assert.equal(await p.locator(".studio-hidden-strip").textContent(), context.hidden);
      assert.equal(await category.getAttribute("data-tip"), context.filter);
    };
    await changeFiles(p);
    await picker.getByLabel("Before name").fill("Draft local label");
    await picker.locator('input[type=file]').nth(1).setInputFiles(mesh(28, "delayed.obj"));
    await p.evaluate(() => { window.holdLocalRead = true; });
    await picker.getByRole("button", { name: "Compare", exact: true }).click();
    await p.waitForFunction(() => typeof window.releaseLocalRead === "function");
    await assertContext();
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await p.evaluate(() => { window.holdLocalRead = false; window.releaseLocalRead(); });
    await assertContext();
    await changeFiles(p);
    assert.equal(await picker.getByLabel("Before name").inputValue(), "Draft local label");
    await picker.locator('input[type=file]').nth(1).setInputFiles({ name: "broken.obj", mimeType: "text/plain", buffer: Buffer.from("invalid model") });
    await picker.getByRole("button", { name: "Compare", exact: true }).click();
    await picker.locator(".studio-error-line").waitFor();
    assert.equal(await picker.getByLabel("Before name").inputValue(), "Draft local label");
    await picker.getByRole("button", { name: "Close modal" }).click();
    await assertContext();
    await p.getByRole("button", { name: "Show all", exact: true }).click();
    }
    await runLocal([24]);
    // The menu under the name leads to the files that are open and to the samples.
    const intake = opened(p);
    const intakeDialog = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    const samples = openMenu(p).getByRole("group", { name: "Samples" }).getByRole("menuitemradio");
    const installedUrl = p.url();
    await intake.focus();
    await intake.press("Enter");
    assert.deepEqual(await samples.allTextContents(), SAMPLES);
    await openMenu(p).getByRole("menuitem", { name: /^Change files/ }).click();
    await intakeDialog.waitFor();
    assert.equal(await intakeDialog.getByRole("tab", { name: "Your files" }).evaluate(el => document.activeElement === el), true);
    assert.equal(await intakeDialog.locator('input[type="file"]').count(), 2);
    await intakeDialog.getByLabel("Before name").fill("Draft base");
    await intakeDialog.getByRole("tab", { name: "Your files" }).press("ArrowRight");
    assert.equal(await intakeDialog.getByRole("tab", { name: "Pull request" }).getAttribute("aria-selected"), "true");
    await intakeDialog.getByRole("tab", { name: "Pull request" }).press("ArrowLeft");
    assert.equal(await intakeDialog.getByLabel("Before name").inputValue(), "Draft base");
    await p.keyboard.press("Escape");
    await intakeDialog.waitFor({ state: "hidden" });
    assert.equal(await p.locator(".studio-new-btn").evaluate(el => document.activeElement === el), true);
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    assert.equal(p.url(), installedUrl);

    // Explicit sample cancellation/failure leaves selection, filter, hidden
    // parts, decision, installed URL and unsaved picker drafts intact.
    const category = p.getByRole("button", { name: "Filter changes by category" });
    const hidden = p.locator(".studio-hidden-strip");
    const selectedRow = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row[aria-pressed=true]");
    await p.getByRole("button", { name: "Hide selected", exact: true }).click();
    await chooseRow();
    const originalContext = { filter: await category.getAttribute("data-tip"),
      hidden: await hidden.textContent(), row: await selectedRow.getAttribute("data-review-change") };
    const unchanged = async () => {
      assert.equal(p.url(), installedUrl);
      assert.equal(await category.getAttribute("data-tip"), originalContext.filter);
      assert.equal(await hidden.textContent(), originalContext.hidden);
      assert.equal(await selectedRow.getAttribute("data-review-change"), originalContext.row);
      assert.equal(await flag.getAttribute("aria-pressed"), "true");
    };
    const failedSample = "**/samples/openhand-prosthetic/report.json";
    let release, started;
    const gate = new Promise(resolve => { release = resolve; });
    const requested = new Promise(resolve => { started = resolve; });
    await p.route(failedSample, async () => { started(); await gate; });
    await intake.click();
    await samples.filter({ hasText: "Bionic Hand" }).press("Enter");
    await requested;
    await intakeDialog.waitFor({ state: "hidden" });
    assert.equal(await intake.evaluate(el => document.activeElement === el), true);
    await unchanged();
    const sampleResponse = p.waitForEvent("requestfailed", request => request.url().endsWith("/samples/openhand-prosthetic/report.json"));
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await unchanged();
    release();
    assert.match((await sampleResponse).failure()?.errorText ?? "", /ABORTED/);
    await p.unroute(failedSample);
    await p.route(failedSample, route => route.fulfill({ status: 500, body: "" }));
    await intake.click();
    await samples.filter({ hasText: "Bionic Hand" }).click();
    await p.getByText("Could not load sample. Previous review is unchanged.").waitFor();
    await unchanged();
    await p.unroute(failedSample);
    await changeFiles(p);
    assert.equal(await intakeDialog.getByLabel("Before name").inputValue(), "Draft base");
    assert.ok(await intakeDialog.getByText("base.obj", { exact: true }).isVisible());
    assert.ok(await intakeDialog.getByText("revision.obj", { exact: true }).isVisible());
    await intakeDialog.getByRole("button", { name: "Close modal" }).click();
    await p.getByRole("button", { name: "Show all", exact: true }).click();

    // A pending sample must not relabel the reviewed local result. Supersede it
    // with a supported-extension but unreadable pair, then let the sample finish.
    const originalUrl = p.url();
    const assembly = opened(p);
    const originalAssembly = await assembly.innerText();
    const share = p.getByRole("button", { name: "Share link", exact: true });
    const sharePanel = p.getByRole("dialog", { name: "Share link" });
    const downloadReport = async () => {
      await share.click();
      const saved = p.waitForEvent("download");
      await sharePanel.getByRole("button", { name: "Save JSON", exact: true }).click();
      const report = JSON.parse(await readFile(await (await saved).path(), "utf8"));
      assert.equal(report.title, "base.obj → revision.obj");
      assert.deepEqual(Object.values(report.review), ["investigate"]);
      await sharePanel.getByRole("button", { name: "Close share dialog" }).click();
      return report;
    };
    const originalExport = await downloadReport();
    const assertOriginalExport = async () => {
      assert.deepEqual(await downloadReport(), originalExport);
      assert.equal(await assembly.innerText(), originalAssembly);
    };

    // A pending sample must not relabel the reviewed local result. Superseding
    // it with an unreadable local pair must abort its real request.
    let releaseSample, sampleRequested;
    const sampleGate = new Promise(resolve => { releaseSample = resolve; });
    const sampleStarted = new Promise(resolve => { sampleRequested = resolve; });
    const delayedSample = "**/samples/compute-blade/report.json";
    await p.route(delayedSample, async () => {
      sampleRequested();
      await sampleGate;
      // The aborted intercepted request is never completed by this handler.
    });
    await chooseSample(p, "Blade Server");
    await sampleStarted;
    assert.equal(p.url(), originalUrl);
    assert.doesNotMatch(await assembly.innerText(), /Blade Server/);
    assert.equal(await assembly.innerText(), originalAssembly);
    const sampleCancelled = p.waitForEvent("requestfailed", request => request.url().endsWith("/samples/compute-blade/report.json"));
    await p.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([""], "broken-base.obj"));
      transfer.items.add(new File([""], "broken-head.obj"));
      document.querySelector(".studio-workspace").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await files.locator(".studio-error-line").waitFor();
    assert.match((await sampleCancelled).failure()?.errorText ?? "", /ERR_ABORTED/);
    releaseSample();
    await p.unroute(delayedSample);
    await files.getByRole("button", { name: "Close modal" }).click();
    await chooseRow();
    assert.equal(await pressed(), "true");
    assert.equal(p.url(), originalUrl);
    await assertOriginalExport();

    // A cancelled PR resolution also leaves the last installed source intact.
    let releasePr, prRequested;
    const prGate = new Promise(resolve => { releasePr = resolve; });
    const prStarted = new Promise(resolve => { prRequested = resolve; });
    const delayedPr = "https://api.github.com/repos/owner/decision-test/pulls/5";
    await p.route(delayedPr, async () => {
      prRequested();
      await prGate;
      // The request has been verified cancelled below. Do not respond to an
      // intercepted route after the browser has already handled its abort.
    });
    await p.locator(".studio-new-btn").click();
    await files.getByRole("tab", { name: "Pull request" }).click();
    await files.getByRole("textbox", { name: "GitHub pull request URL" }).fill("https://github.com/owner/decision-test/pull/5");
    await files.getByRole("button", { name: "Open pull request" }).click();
    await prStarted;
    await files.getByRole("button", { name: "Close modal" }).click();
    const prCancelled = p.waitForEvent("requestfailed", request => request.url() === delayedPr);
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.match((await prCancelled).failure()?.errorText ?? "", /ERR_ABORTED/);
    releasePr();
    await p.unroute(delayedPr);
    await assertOriginalExport();
    assert.equal(p.url(), originalUrl);

    await runLocal([24]);
    assert.equal(await pressed(), "true");
    await runLocal([28]);
    assert.equal(await pressed(), "false");
    await runLocal([24, 28, 24]);
    assert.equal(await pressed(), "true");
    const revisions = p.getByRole("group", { name: "Compare revision" }).locator(".studio-panel-rev-btn");
    await revisions.nth(1).click();
    await chooseRow();
    assert.equal(await pressed(), "false");
    await revisions.nth(2).click();
    await chooseRow();
    assert.equal(await pressed(), "true");
    await flag.click();
    await revisions.nth(0).click();
    await chooseRow();
    assert.equal(await pressed(), "false", "duplicate identical pairs share explicit decisions");

    // A pinned public pair with different requested settings is a different decision scope.
    const [base, head] = ["a", "b"].map(c => c.repeat(40));
    for (const [sha, height] of [[base, 20], [head, 24]]) {
      for (const name of ["part.obj", "other.obj"]) {
        await p.route(`https://raw.githubusercontent.com/owner/decision-test/${sha}/cad/${name}`, route =>
          route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: mesh(height, name).buffer }));
      }
    }
    const preview = new URLSearchParams({ repo: "owner/decision-test", pr: "1", base, head, unit: "mm", t: "0.15", index: "0" });
    for (const name of ["part.obj", "other.obj"]) {
      preview.append("old", "cad/" + name);
      preview.append("new", "cad/" + name);
    }
    const runPreview = async () => {
      await p.goto("about:blank");
      await p.goto(root + "studio/?preview=1#" + preview);
      await ready();
      await chooseRow();
    };
    await runPreview();
    await flag.click();
    await runPreview();
    assert.equal(await pressed(), "true");
    preview.set("t", "0.25");
    await runPreview();
    assert.equal(await pressed(), "false");
    preview.set("t", "0.15");
    preview.set("index", "1");
    await runPreview();
    assert.equal(await pressed(), "false");

    // Saved data cannot turn an unresolved match into an accepted decision.
    const chooseUncertain = async () => {
      await p.goto(root + "studio/?sample=voron-tap-r6-r8");
      await ready();
      await onlyGroup(p, "Match inconclusive");
      await p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row, .studio-group-main-btn").first().click();
      await flag.waitFor();
      assert.ok(await p.getByRole("button", { name: "Approve", exact: true }).isDisabled());
    };
    await chooseUncertain();
    await flag.click();
    assert.equal(await pressed(), "true");
    await p.evaluate(key => {
      const data = JSON.parse(localStorage.getItem(key));
      const entry = data.entries[0];
      const row = Object.keys(entry.decisions)[0];
      entry.decisions[row] = "accepted";
      localStorage.setItem(key, JSON.stringify(data));
    }, storeKey);
    await p.goto("about:blank");
    await chooseUncertain();
    assert.equal(await pressed(), "false");
    assert.equal(await p.getByRole("button", { name: "Approve", exact: true }).getAttribute("aria-pressed"), "false");
  } finally {
    await browser.close();
  }
}

// Local settings apply to the next immutable batch, never the installed report.
async function studioComparisonSettings() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    const settings = files.locator(".studio-comparison-settings");
    const inputs = files.locator("input[type=file]");
    const threshold = files.getByLabel("Surface threshold (mm)");
    const baseUnit = files.getByLabel("Before file units");
    const headUnit = i => files.getByLabel(newFile(i, "file units"));
    const compare = files.getByRole("button", { name: /^Compare(?: \d+ versions)?$/ });
    const openFiles = async () => {
      await changeFiles(p);
      await files.waitFor();
    };
    const expandSettings = async () => {
      if (!await settings.evaluate(el => el.open)) await settings.locator("summary").click();
    };
    const run = async () => {
      await compare.click();
      await files.waitFor({ state: "hidden" });
      await p.locator(".studio-progress-hud").waitFor({ state: "hidden" });
      await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    };
    const download = async () => {
      await p.getByRole("button", { name: "Share link", exact: true }).click();
      const panel = p.getByRole("dialog", { name: "Share link" });
      const saved = p.waitForEvent("download");
      await panel.getByRole("button", { name: "Save JSON", exact: true }).click();
      const result = JSON.parse(await readFile(await (await saved).path(), "utf8"));
      await panel.getByRole("button", { name: "Close share dialog" }).click();
      return result;
    };
    const plate = (unit, name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("o plate\n" +
      [0, 1, 2, 3, 4, 5, 6, 7].map(i => `v ${(i & 1) * 80 / unit} ${(i & 2) * 30 / unit} ${(i & 4) / unit}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 4 8 7", "1 5 7 3", "2 4 8 6"].map(f => `f ${f}\n`).join("")) });
    const mesh = (height, name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(
      `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
    await p.goto(root + "studio/?files=1");
    await files.waitFor();
    await inputs.nth(0).setInputFiles(plate(1, "old.obj"));
    await inputs.nth(1).setInputFiles(plate(1000, "meters.obj"));
    const limits = files.locator(".studio-comparison-limits");
    await limits.locator("summary").click();
    assert.match(await limits.innerText(), /Surface samples can miss small changes/);
    assert.match(await limits.locator(".prose-list").innerText(), /URDF[^]*DXF/);
    await limits.locator("summary").click();
    assert.equal(await settings.evaluate(el => el.open), false);
    await expandSettings();
    assert.equal(await baseUnit.inputValue(), "mm");
    assert.equal(await headUnit(1).inputValue(), "mm");
    assert.equal(await threshold.inputValue(), "0.15");
    assert.equal(await files.getByLabel("CAD precision").count(), 0);
    await threshold.fill("0");
    assert.ok(await compare.isDisabled());
    await files.getByRole("alert").filter({ hasText: /threshold/ }).waitFor();
    await threshold.fill("0.15");
    await headUnit(1).selectOption("m");
    await run();
    const correct = await download();
    assert.equal(await p.locator(".studio-result-origin").count(), 0);
    assert.equal(correct.report.changes.length, 0, "matching plate read in the right units");
    assert.ok(correct.notes.includes("Old file units (unitless input): mm."));
    assert.ok(correct.notes.includes("New file units (unitless input): m."));
    assert.deepEqual(correct.review, {});
    assert.equal(p.url(), root + "studio/?files=1#units=mm%2Cm%2C0.15%2Cauto");

    // Closing the picker after draft name edits must not rename the installed
    // review, even if validation rejects the pending batch.
    const assertOriginalNames = async () => {
      const report = await download();
      assert.equal(report.title, correct.title);
      assert.ok(report.notes.includes("Revision: After"));
      assert.match(await opened(p).textContent(), /old.*meters/i);
    };
    await openFiles();
    await files.getByLabel("Before name").fill("Draft base");
    await files.getByLabel(newFile(1, "name")).fill("Draft revision");
    await files.getByRole("button", { name: "Close modal" }).click();
    await assertOriginalNames();
    await openFiles();
    await expandSettings();
    await threshold.fill("0");
    assert.ok(await compare.isDisabled());
    await files.getByRole("alert").filter({ hasText: /threshold/ }).waitFor();
    await files.getByRole("button", { name: "Close modal" }).click();
    await assertOriginalNames();
    // A readable-size but invalid OBJ fails in the actual reader.
    await openFiles();
    await expandSettings();
    await threshold.fill("0.15");
    await inputs.nth(1).setInputFiles({ name: "invalid.obj", mimeType: "text/plain", buffer: Buffer.from("not a model") });
    await compare.click();
    await files.getByRole("alert").waitFor();
    await files.getByRole("button", { name: "Close modal" }).click();
    await assertOriginalNames();

    // Draft changes do not alter the current report. Configure a batch with
    // a blank middle slot and two differently scaled filled heads.
    await openFiles();
    await expandSettings();
    await inputs.nth(1).setInputFiles(plate(1000, "meters.obj"));
    await headUnit(1).selectOption("m");
    await threshold.fill("0.25");
    await files.getByRole("button", { name: "Add version", exact: true }).click();
    await files.getByRole("button", { name: "Add version", exact: true }).click();
    await inputs.nth(3).setInputFiles(plate(10, "centimeters.obj"));
    await headUnit(3).selectOption("cm");
    await threshold.fill("0.25");
    await files.getByRole("button", { name: "Close modal" }).click();
    assert.ok((await download()).notes.includes("Surface threshold requested: 0.15 mm. Reported: 0.15 mm."));
    await openFiles();
    await expandSettings();
    await run();
    const revisions = p.getByRole("group", { name: "Compare revision" }).locator(".studio-panel-rev-btn");
    const first = await download();
    assert.equal(first.title, "old.obj → meters.obj");
    assert.ok(first.notes.includes("Revision: Draft revision"));
    assert.match(await opened(p).textContent(), /Draft base.*2 versions/);
    assert.ok(first.notes.includes("New file units (unitless input): m."));
    assert.ok(first.notes.includes("Surface threshold requested: 0.25 mm. Reported: 0.25 mm."));
    const revisionPanel = p.getByRole("group", { name: "Compare revision" });
    await revisionPanel.getByRole("button", { name: "Rename Draft revision", exact: true }).click();
    const rename = revisionPanel.getByRole("textbox", { name: "Rename Draft revision", exact: true });
    await rename.fill("Reviewed revision");
    await rename.press("Enter");
    assert.ok((await download()).notes.includes("Revision: Reviewed revision"), "explicit pane rename still applies immediately");
    // A committed draft is consumed. Opening and comparing an untouched picker
    // must not undo a later explicit rename.
    await openFiles();
    assert.equal(await files.getByLabel(newFile(1, "name")).inputValue(), "Reviewed revision");
    await run();
    assert.ok((await download()).notes.includes("Revision: Reviewed revision"), "untouched recompare preserves pane rename");
    await openFiles();
    await files.getByLabel(newFile(1, "name")).fill("");
    await files.getByRole("button", { name: "Close modal" }).click();
    assert.ok((await download()).notes.includes("Revision: Reviewed revision"), "clearing a draft does not rename current review");
    await openFiles();
    await run();
    assert.ok((await download()).notes.includes("Revision: Version 1"), "explicit blank applies on successful comparison");
    await revisions.nth(1).click();
    const third = await download();
    assert.equal(third.title, "old.obj → centimeters.obj");
    assert.ok(third.notes.includes("New file units (unitless input): cm."));
    assert.equal(third.report.changes.length, 0);
    await revisionPanel.getByRole("button", { name: "Rename Version 2", exact: true }).click();
    const renameOther = revisionPanel.getByRole("textbox", { name: "Rename Version 2", exact: true });
    await renameOther.fill("Other revision");
    await renameOther.press("Enter");
    await openFiles();
    await expandSettings();
    await files.getByRole("button", { name: "Remove Version 1" }).click();
    assert.equal(await headUnit(2).inputValue(), "cm");
    assert.equal(await files.getByLabel(newFile(2, "name")).inputValue(), "Other revision");
    await run();
    const movedSlot = await download();
    assert.equal(movedSlot.title, "old.obj → centimeters.obj");
    assert.ok(movedSlot.notes.includes("Revision: Other revision"), "untouched rename follows the exact slot, not its former revision index");
    await openFiles();
    await expandSettings();
    await inputs.nth(2).setInputFiles(plate(1, "replacement.obj"));
    assert.equal(await headUnit(2).inputValue(), "mm", "only the replaced file's unit resets");
    assert.equal(await files.getByLabel(newFile(2, "name")).inputValue(), "");
    await run();
    const replaced = await download();
    assert.equal(replaced.title, "old.obj → replacement.obj");
    assert.ok(replaced.notes.includes("Revision: After"), "a replacement file does not inherit the old slot's untouched alias");
    await openFiles();
    await expandSettings();

    for (const [width, height] of [[320, 568], [568, 320]]) {
      await p.setViewportSize({ width, height });
      await threshold.scrollIntoViewIfNeeded();
      assert.ok(await settings.evaluate(el => {
        const modal = el.closest(".studio-files-modal");
        return modal.scrollWidth <= modal.clientWidth + 1 &&
          [...el.querySelectorAll("input, select")].every(control => {
            const b = control.getBoundingClientRect();
            return b.left >= 0 && b.right <= innerWidth + 1 && b.height >= 40;
          });
      }), `settings fit at ${width}×${height}`);
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto("about:blank");
    await p.goto(root + "studio/?files=1");
    await files.waitFor();
    await inputs.nth(0).setInputFiles(mesh(20, "base.obj"));
    await inputs.nth(1).setInputFiles(mesh(24, "head.obj"));
    await run();
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    const choose = async () => {
      await p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first().click();
      await flag.waitFor();
    };
    await choose();
    await flag.click();
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    await openFiles();
    await expandSettings();
    await threshold.fill("0.25");
    await run();
    await choose();
    assert.equal(await flag.getAttribute("aria-pressed"), "false");
    assert.deepEqual((await download()).review, {});
    await openFiles();
    await expandSettings();
    await files.getByRole("button", { name: "Reset comparison settings" }).click();
    await run();
    await choose();
    assert.equal(await flag.getAttribute("aria-pressed"), "true");

    // Native CAD declares its own units; the optional precision selector uses
    // exactly the same existing reader contract.
    await p.goto("about:blank");
    await p.goto(root + "studio/?files=1");
    await files.waitFor();
    await inputs.nth(0).setInputFiles(fileURLToPath(new URL("../../fixtures/controlled/c05_add_hole/base.step", import.meta.url)));
    await inputs.nth(1).setInputFiles(fileURLToPath(new URL("../../fixtures/controlled/c05_add_hole/head.step", import.meta.url)));
    await expandSettings();
    assert.equal(await baseUnit.count(), 0);
    assert.equal(await headUnit(1).count(), 0);
    const precision = files.getByLabel("CAD precision");
    assert.equal(await precision.inputValue(), "auto");
    await precision.selectOption("high");
    await run();
    const cad = await download();
    assert.ok(cad.notes.some(note => note.startsWith("Requested CAD precision: high.")));
    assert.ok(cad.notes.every(note => !note.includes("unitless input")));
    assert.equal(cad.report.threshold_mm, 0.15);
  } finally {
    await browser.close();
  }
}

// Suggested units rerun the installed local batch, not unsaved picker files.
async function studioUnitRefit() {
  // The full viewer suite exercises WebGL separately; this test covers the
  // actual comparison worker, installed report and controls without GPU rendering.
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    await p.addInitScript(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function() {
        if (this.name === "base-meters.obj" && window.holdRefitRead) {
          window.holdRefitRead = false;
          await new Promise(resolve => { window.releaseRefitRead = resolve; });
        }
        return read.call(this);
      };
    });
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    const inputs = files.locator("input[type=file]");
    const panel = p.getByRole("group", { name: "Compare revision" });
    const revisions = panel.locator(".studio-panel-rev-btn");
    const hint = p.getByRole("group", { name: "Suggested units" });
    const progress = p.locator(".studio-progress-hud");
    const action = hint.getByRole("button");
    const openFiles = async () => {
      await changeFiles(p);
      await files.waitFor();
    };
    const plate = (unit, name, height = 4) => ({ name, mimeType: "text/plain", buffer: Buffer.from("o plate\n" +
      [0, 1, 2, 3, 4, 5, 6, 7].map(i => `v ${(i & 1) * 80 / unit} ${(i & 2) * 30 / unit} ${((i & 4) ? height : 0) / unit}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 4 8 7", "1 5 7 3", "2 4 8 6"].map(f => `f ${f}\n`).join("")) });
    const batch = async (base, first, second) => {
      await p.goto("about:blank");
      await p.goto(root + "studio/?files=1");
      await files.waitFor();
      await files.getByRole("button", { name: "Add version", exact: true }).click();
      await inputs.nth(0).setInputFiles(base);
      await inputs.nth(1).setInputFiles(first);
      await inputs.nth(2).setInputFiles(second);
      await files.getByRole("button", { name: "Compare 3 versions", exact: true }).click();
      await files.waitFor({ state: "hidden" });
      await panel.waitFor();
      await progress.waitFor({ state: "hidden" });
    };
    const download = async () => {
      await p.getByRole("button", { name: "Share link", exact: true }).click();
      const dialog = p.getByRole("dialog", { name: "Share link" });
      const saved = p.waitForEvent("download");
      await dialog.getByRole("button", { name: "Save JSON", exact: true }).click();
      const result = JSON.parse(await readFile(await (await saved).path(), "utf8"));
      await dialog.getByRole("button", { name: "Close share dialog" }).click();
      return result;
    };
    const waitRefit = async (moveFocus = false) => {
      await action.focus();
      // The tiny OBJ may finish before a separate HUD locator observes it.
      // Pause one real file read so focus moves during, not after, the refit.
      if (moveFocus) await p.evaluate(() => { window.holdRefitRead = true; });
      await action.press("Enter");
      if (moveFocus) {
        await p.waitForFunction(() => typeof window.releaseRefitRead === "function");
        await progress.waitFor();
        await opened(p).focus();
        assert.equal(await opened(p).evaluate(el => document.activeElement === el), true);
        await p.evaluate(() => { window.releaseRefitRead(); delete window.releaseRefitRead; });
      }
      await progress.waitFor({ state: "hidden" });
      await hint.waitFor({ state: "hidden" });
      await p.getByRole("status").filter({ hasText: "Comparison updated with suggested units." }).waitFor();
    };
    const worker = "**/parse-worker.js";
    const holdReader = async () => {
      await p.route(worker, route => route.fulfill({ contentType: "text/javascript", body: 'self.onmessage=()=>self.postMessage({progress:"Holding refit for cancellation"})'  }));
    };

    await batch(plate(1, "base.obj"), plate(1000, "meters.obj"), plate(1, "edited.obj", 5));
    await hint.waitFor();
    assert.match(await hint.textContent(), /Check the units/);
    assert.equal(await action.textContent(), "Compare with meters.obj in meters");
    const before = await download();
    assert.ok(before.notes.includes("New file units (unitless input): mm."));
    await revisions.nth(1).click();
    await panel.getByRole("button", { name: "Rename Version 2", exact: true }).click();
    const name = panel.getByRole("textbox", { name: "Rename Version 2", exact: true });
    await name.fill("Kept revision");
    await name.press("Enter");
    await p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first().click();
    await p.getByRole("button", { name: "Flag", exact: true }).click();
    const unaffected = await download();
    assert.ok(Object.values(unaffected.review).includes("investigate"));
    await revisions.nth(0).click();

    // Unsaved picker entries and settings are not the installed report.
    await openFiles();
    await inputs.nth(2).setInputFiles(plate(1, "uninstalled.obj", 8));
    await files.getByLabel(newFile(2, "name")).fill("Unsaved name");
    await files.locator(".studio-comparison-settings summary").click();
    await files.getByLabel("Surface threshold (mm)").fill("0.25");
    await files.getByRole("button", { name: "Close modal" }).click();

    // Preserve a real selection and hidden part on the installed
    // comparison while the replacement is pending or does not install.
    const category = p.getByRole("button", { name: "Filter changes by category" });
    const row = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first();
    await row.click();
    await p.getByRole("button", { name: "Hide selected", exact: true }).click();
    await row.click();
    const details = p.getByRole("region", { name: "Selected part details" });
    await details.waitFor();
    const originalContext = {
      filter: await category.getAttribute("data-tip"),
      row: await row.getAttribute("data-review-change"),
      hidden: await p.locator(".studio-hidden-strip").textContent(),
      selected: await details.locator(".studio-inspector-title").textContent(),
    };
    const assertContext = async () => {
      assert.equal(await category.getAttribute("data-tip"), originalContext.filter);
      assert.equal(await row.getAttribute("data-review-change"), originalContext.row);
      assert.equal(await row.getAttribute("aria-pressed"), "true");
      assert.equal(await p.locator(".studio-hidden-strip").textContent(), originalContext.hidden);
      assert.equal(await details.locator(".studio-inspector-title").textContent(), originalContext.selected);
    };
    await assertContext();

    // A cancelled or failed refit must leave the same report, context and suggestion.
    await holdReader();
    await action.focus();
    await action.press("Enter");
    await p.locator(".studio-progress-hud").getByText("Working…").first().waitFor();
    assert.equal(await action.getAttribute("aria-disabled"), "true");
    assert.equal(await action.evaluate(el => document.activeElement === el), true);
    await assertContext();
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await p.unroute(worker);
    await hint.waitFor();
    await assertContext();
    assert.deepEqual((await download()).report, before.report);
    assert.equal((await download()).title, before.title);
    await p.route(worker, route => route.fulfill({
      contentType: "text/javascript", body: 'self.onmessage=()=>self.postMessage({error:"Reader refused this refit."})',
    }));
    await action.focus();
    await action.press("Enter");
    await p.getByText(/Could not compare with suggested units.*Reader refused this refit/).waitFor();
    await p.unroute(worker);
    await hint.waitFor();
    assert.equal(await action.evaluate(el => document.activeElement === el), true, "failure does not discard keyboard focus");
    await assertContext();
    assert.deepEqual((await download()).report, before.report);

    // A different request can supersede a running refit but fail without
    // installing anything. The old selection and filter must still be intact.
    await holdReader();
    await action.click();
    await p.locator(".studio-progress-hud").getByText("Working…").first().waitFor();
    const missingPr = "https://api.github.com/repos/owner/unit-test/pulls/5";
    await p.route(missingPr, route => route.fulfill({ status: 404, json: {} }));
    await openFiles();
    await files.getByRole("tab", { name: "Pull request" }).click();
    const prUrl = files.getByRole("textbox", { name: "GitHub pull request URL" });
    await prUrl.fill("https://github.com/owner/unit-test/pull/5");
    await prUrl.press("Enter");
    await files.locator(".studio-error-line").waitFor();
    await p.unroute(worker);
    await p.unroute(missingPr);
    await files.getByRole("button", { name: "Close modal" }).click();
    await assertContext();
    assert.deepEqual((await download()).report, before.report);

    await waitRefit();
    assert.equal(await revisions.nth(0).evaluate(el => document.activeElement === el), true, "successful keyboard refit focuses the installed revision");
    assert.equal(await p.locator(".studio-hidden-strip").count(), 0);
    assert.equal(await details.count(), 0);
    const fixed = await download();
    assert.equal(fixed.title, "base.obj → meters.obj");
    assert.equal(fixed.report.changes.length, 0);
    assert.ok(fixed.notes.includes("New file units (unitless input): m."));
    assert.ok(fixed.notes.includes("Surface threshold requested: 0.15 mm. Reported: 0.15 mm."));
    await revisions.nth(1).click();
    const after = await download();
    assert.equal(after.title, unaffected.title);
    assert.deepEqual(after.review, unaffected.review);
    assert.deepEqual(after.report, unaffected.report);
    assert.ok(after.notes.includes("Revision: Kept revision"));
    assert.ok(after.notes.includes("New file units (unitless input): mm."));
    await openFiles();
    assert.ok(await files.getByText("uninstalled.obj", { exact: true }).isVisible());
    assert.equal(await files.getByLabel(newFile(2, "name")).inputValue(), "Unsaved name");
    await files.locator(".studio-comparison-settings summary").click();
    assert.equal(await files.getByLabel(newFile(1, "file units")).inputValue(), "m");
    assert.equal(await files.getByLabel("Surface threshold (mm)").inputValue(), "0.25");
    await files.getByRole("button", { name: "Close modal" }).click();

    // A base hint changes every pair consistently. Superseding a pending
    // refit with a sample cannot install that stale local report afterward.
    const base = plate(1000, "base-meters.obj");
    const first = plate(1, "first.obj");
    const second = plate(1, "second.obj", 5);
    await batch(base, first, second);
    await hint.waitFor();
    assert.equal(await action.textContent(), "Compare with base-meters.obj in meters");
    await holdReader();
    await action.click();
    await p.locator(".studio-progress-hud").getByText("Working…").first().waitFor();
    await chooseSample(p, "Satellite Circuit");
    await p.unroute(worker);
    await p.waitForURL(root + "studio/?sample=upsat-power-board");
    await hint.waitFor({ state: "hidden" });
    assert.match((await download()).title, /UPSat|Satellite/i);

    await batch(base, first, second);
    await revisions.nth(1).click();
    await hint.waitFor();
    await p.setViewportSize({ width: 568, height: 320 });
    await action.scrollIntoViewIfNeeded();
    assert.ok(await action.evaluate(el => {
      const box = el.getBoundingClientRect(), pane = el.closest(".studio-panel").getBoundingClientRect();
      return box.left >= pane.left && box.right <= innerWidth + 1 && box.top >= pane.top && box.bottom <= pane.bottom + 1 && box.height >= 40;
    }), "short drawer keeps the explicit fit action reachable");
    await p.setViewportSize({ width: 1440, height: 900 });
    await waitRefit(true);
    assert.equal(await opened(p).evaluate(el => document.activeElement === el), true,
      "successful refit does not steal focus after the user moves it");
    const secondFixed = await download();
    assert.equal(secondFixed.title, "base-meters.obj → second.obj", "refit keeps the selected revision");
    assert.ok(secondFixed.notes.includes("Old file units (unitless input): m."));
    await revisions.nth(0).click();
    const firstFixed = await download();
    assert.equal(firstFixed.report.changes.length, 0);
    assert.ok(firstFixed.notes.includes("Old file units (unitless input): m."));
    await openFiles();
    await files.locator(".studio-comparison-settings summary").click();
    assert.equal(await files.getByLabel("Before file units").inputValue(), "m");
    await files.getByRole("button", { name: "Close modal" }).click();

    // The public preview contract stays pinned; it never offers a local refit.
    const [b, h] = ["a", "b"].map(c => c.repeat(40));
    for (const [sha, entry] of [[b, plate(1, "old.obj")], [h, plate(1000, "new.obj")]]) {
      await p.route(`https://raw.githubusercontent.com/owner/unit-test/${sha}/cad/${entry.name}`, route =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: entry.buffer }));
    }
    const preview = new URLSearchParams({ repo: "owner/unit-test", pr: "1", base: b, head: h, unit: "mm", t: "0.15", old: "cad/old.obj", new: "cad/new.obj" });
    await p.goto("about:blank");
    await p.goto(root + "studio/?preview=1#" + preview);
    await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    await hint.waitFor({ state: "hidden" });
    assert.ok((await download()).notes.includes("New file units (unitless input): mm."));
  } finally {
    await browser.close();
  }
}
// Hover work follows the newest pointer position, but selecting is immediate.
async function studioHoverCoalescing() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    await p.addInitScript(() => {
      const rect = HTMLElement.prototype.getBoundingClientRect;
      window.studioCanvasBoundsReads = 0;
      HTMLElement.prototype.getBoundingClientRect = function() {
        if (this instanceof HTMLCanvasElement && this.closest(".studio-stage")) window.studioCanvasBoundsReads++;
        return rect.call(this);
      };
    });
    const btn = name => p.getByRole("button", { name, exact: true });
    await p.goto(root + "studio/?sample=gantry-review");
    const changes = p.getByRole("group", { name: "Detected changes" });
    await changes.waitFor();
    const canvas = p.locator(".studio-stage canvas");
    await canvas.waitFor();
    const tip = p.locator(".studio-hover-tip");
    // A visible canvas can still have the default 300 × 150 size.
    // Measure the picking grid only after the renderer fills the stage.
    await p.waitForFunction(() => {
      const el = document.querySelector(".studio-stage canvas");
      return el && el.clientWidth > 300 && el.clientWidth === el.parentElement.clientWidth
        && el.clientHeight === el.parentElement.clientHeight;
    });
    const point = await canvas.evaluate(async el => {
      const r = el.getBoundingClientRect();
      for (const y of [.26,.32,.38,.44,.5,.56,.62]) for (const x of [.35,.42,.49,.56,.63,.70]) {
        const clientX = r.left + x * r.width, clientY = r.top + y * r.height;
        el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX, clientY, buttons: 0 }));
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const status = document.querySelector(".studio-hover-tip-status")?.textContent || "";
        if (/Moved|Added|Reshaped|Removed/.test(status)) return { x: clientX, y: clientY };
      }
      return null;
    });
    assert.ok(point, "a changed part is available for genuine 3D selection");
    await tip.waitFor();
    const expected = await tip.locator(".studio-hover-tip-name").textContent();
    const reads = await canvas.evaluate(async (el, point) => {
      window.studioCanvasBoundsReads = 0;
      for (let i = 0; i < 30; i++) el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 0, clientX: point.x + (i % 2), clientY: point.y }));
      const synchronous = window.studioCanvasBoundsReads;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return { synchronous, total: window.studioCanvasBoundsReads };
    }, point);
    assert.equal(reads.synchronous, 0, "no synchronous hover raycast for each pointermove");
    assert.ok(reads.total <= 4, `one coalesced hover lookup, got ${reads.total} bounds reads`);
    assert.equal(await tip.locator(".studio-hover-tip-name").textContent(), expected);
    await canvas.evaluate(async (el, point) => {
      el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 0, clientX: point.x, clientY: point.y }));
      el.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    }, point);
    await tip.waitFor({ state: "hidden" });
    await p.mouse.click(point.x, point.y);
    const selected = changes.locator(".studio-list-row[aria-pressed=true], .studio-group-main-btn[aria-pressed=true]");
    await selected.waitFor();
    assert.match(await selected.textContent(), new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    await btn("Hide selected").click();
    await p.locator(".studio-hidden-strip").waitFor();
    await btn("Show all").click();
    const first = changes.locator(".studio-list-row, .studio-group-main-btn").first();
    await first.focus();
    await p.keyboard.press("Enter");
    assert.equal(await first.getAttribute("aria-pressed"), "true");
    await btn("Wipe").click();
    await p.getByRole("textbox", { name: "Wipe percentage" }).fill("0");
    await p.getByRole("textbox", { name: "Wipe percentage" }).press("Enter");
    await p.mouse.move(point.x, point.y);
    await p.mouse.move(5, 5);
    await tip.waitFor({ state: "hidden" });
    await p.getByRole("button", { name: "Collapse inspector", exact: true }).click();
    await p.setViewportSize({ width: 390, height: 844 });
    await btn("Side by side").click();
    const pane = p.locator(".studio-pane-canvas").first();
    await pane.waitFor();
    const box = await pane.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.move(5, 5);
    await tip.waitFor({ state: "hidden" });
    assert.equal(await p.getByText("WebGL could not be initialized or was lost", { exact: false }).count(), 0);
    console.log("Studio hover coalescing, selection, hide, keyboard, wipe and narrow layout passed");
  } finally {
    await browser.close();
  }
}



// Use the actual browser file picker: keyboard on desktop and a touch tap on
// a coarse-pointer viewport. The selected local draft survives an empty event.
async function studioNativeIntake() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const touch of [false,true]) {
      const p = await browser.newPage({ viewport: {width:touch?390:1280,height:844}, isMobile:touch, hasTouch:touch });
      await p.goto(root+"studio/?files=1");
      const files = p.getByRole("dialog",{name:/^(New comparison|Change files)$/});
      const base = files.getByLabel("Before file",{exact:true});
      const head = files.getByLabel("After file",{exact:true});
      await base.waitFor({state:"attached"});
      assert.equal(await base.evaluate(el=>el.accept.split(",").includes(".step")),!touch);
      assert.equal(await head.evaluate(el=>el.accept.split(",").includes(".step")),!touch);
      if (touch) {
        assert.equal(await base.getAttribute("accept"),null);
        assert.equal(await head.getAttribute("accept"),null);
      }
      const obj = name => ({name,mimeType:"text/plain",buffer:Buffer.from("o pin\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")});
      const choose = async (input, version, filename) => {
        const chooser = p.waitForEvent("filechooser");
        if (touch) await input.locator("xpath=..").tap();
        else {
          await files.getByLabel(version,{exact:true}).focus();
          await p.keyboard.press("Tab");
          assert.ok(await input.evaluate(el=>el===document.activeElement));
          assert.equal(await input.locator("xpath=..").evaluate(el=>getComputedStyle(el).outlineWidth),"2px");
          await p.keyboard.press("Enter");
        }
        await (await chooser).setFiles(obj(filename));
        await input.locator("xpath=..").getByText(filename,{exact:true}).waitFor();
      };
      await choose(base,"Before name","base.obj");
      await choose(head,"After name","head.obj");
      // A file change with no selection must not delete the existing draft.
      await base.dispatchEvent("change");
      await head.dispatchEvent("change");
      await base.locator("xpath=..").getByText("base.obj",{exact:true}).waitFor();
      await head.locator("xpath=..").getByText("head.obj",{exact:true}).waitFor();
      assert.equal(await files.getByRole("button",{name:"Compare",exact:true}).isEnabled(),true);
      await p.close();
    }
    console.log("Studio file slots open the actual native picker from keyboard and touch");
  } finally { await browser.close(); }
}

// Hold the three public assets before any data can load. Observe every real
// fetch signal and browser request failure for cancel, replacement and route exit.
async function studioSampleAbort() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args:["--no-sandbox","--enable-unsafe-swiftshader","--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const action of ["cancel","replace","leave"]) {
      const p = await browser.newPage({viewport:{width:1280,height:900},reducedMotion:"reduce"});
      await p.addInitScript(() => {
        window.sampleFetches = [];
        const fetch = window.fetch;
        window.fetch = function(url, init) {
          if (typeof url==="string" && url.includes("/samples/openhand-prosthetic/")) {
            const signal=init?.signal;
            const item={url,aborted:signal?.aborted??false,hasSignal:!!signal};
            signal?.addEventListener("abort",()=>{item.aborted=true;},{once:true});
            window.sampleFetches.push(item);
          }
          return fetch.call(this,url,init);
        };
      });
      // Keep intercepted asset bodies pending until the browser cancels them.
      await p.route("**/samples/openhand-prosthetic/**",()=>{});
      await p.goto(root+"studio/?files=1");
      await p.getByRole("dialog",{name:/^(New comparison|Change files)$/}).waitFor();
      await p.keyboard.press("Escape");
      await chooseSample(p,"Bionic Hand");
      await p.waitForFunction(()=>window.sampleFetches.length===3 && window.sampleFetches.every(e=>e.hasSignal&&!e.aborted));
      const files=["scene.json","report.json","geometry.bin"];
      const failed=files.map(file=>p.waitForEvent("requestfailed",{predicate:r=>r.url().endsWith("/openhand-prosthetic/"+file)}));
      if(action==="cancel") await p.getByRole("button",{name:"Cancel",exact:true}).click();
      if(action==="replace") await chooseSample(p,"Satellite Circuit");
      if(action==="leave") await p.getByRole("link",{name:SITE_NAME+" home",exact:true}).click();
      await p.waitForFunction(()=>window.sampleFetches.length===3 && window.sampleFetches.every(e=>e.aborted));
      for(const request of await Promise.all(failed)) assert.match(request.failure()?.errorText??"",/ABORTED/);
      if(action==="replace") {
        await p.getByRole("group",{name:"Detected changes"}).waitFor();
        assert.match(await opened(p).innerText(), /Satellite Circuit/);
      }
      if(action==="leave") await p.waitForURL(root);
      await p.close();
    }
    console.log("Cancel, replacement and route exit abort all three actual sample requests");
  } finally { await browser.close(); }
}

async function studioLocalHistory() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    await p.goto(root + "studio/?files=1");
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await files.waitFor();
    const mesh = h => ({ name: "revision" + h + ".obj", mimeType: "text/plain",
      buffer: Buffer.from(`v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${h}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
    for (const i of [0, 1]) await files.locator("input[type=file]").nth(i).setInputFiles(mesh(20 + i * 4));
    await files.getByRole("button", { name: "Compare", exact: true }).click();
    const list = p.getByRole("group", { name: "Detected changes" });
    await list.locator(".studio-list-row").first().click();
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    await flag.click();
    const original = await list.innerText();
    // The open menu already starts to load the samples.
    let releaseReport;
    const held = new Promise(resolve => { releaseReport = resolve; });
    const requestStarted = p.waitForRequest(url => url.url().endsWith("/samples/upsat-power-board/report.json"));
    await p.route("**/samples/upsat-power-board/report.json", async route => {
      await held;
      await route.continue();
    });
    await opened(p).click();
    const samples = openMenu(p).getByRole("group", { name: "Samples" }).getByRole("menuitemradio");
    await samples.first().press("ArrowDown");
    assert.ok(await samples.nth(1).evaluate(el => el === document.activeElement));
    await samples.first().click();
    await requestStarted;
    // Old review is still installed, and permitted layout/selection edits
    // must be restored from the successful sample-install boundary.
    assert.equal(p.url(), root + "studio/?files=1#units=mm%2Cmm%2C0.15%2Cauto");
    const wipe = p.getByRole("button", { name: "Wipe", exact: true });
    const row = list.locator(".studio-list-row").first();
    assert.equal(await wipe.getAttribute("aria-pressed"), "false");
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    await wipe.click();
    await row.click();
    assert.equal(await wipe.getAttribute("aria-pressed"), "true");
    assert.equal(await row.getAttribute("aria-pressed"), "false");
    releaseReport();
    await p.waitForURL(root + "studio/?sample=upsat-power-board");
    await opened(p).getByText("Satellite Circuit", { exact: true }).waitFor();
    await p.goBack();
    await row.waitFor();
    assert.equal(await wipe.getAttribute("aria-pressed"), "true");
    assert.equal(await row.getAttribute("aria-pressed"), "false");
    assert.equal(await list.innerText(), original);
    await row.click();
    await flag.waitFor();
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    await flag.click();
    assert.equal(await flag.getAttribute("aria-pressed"), "false");
    await p.getByRole("button", { name: "Standard", exact: true }).click();
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    assert.equal(await wipe.getAttribute("aria-pressed"), "false");
    const edited = await list.innerText();
    await p.goForward();
    await opened(p).getByText("Satellite Circuit", { exact: true }).waitFor();
    await p.goBack();
    await flag.waitFor();
    assert.equal(await flag.getAttribute("aria-pressed"), "false");
    assert.equal(await list.innerText(), edited);
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    assert.equal(await wipe.getAttribute("aria-pressed"), "false");

    // The sample stands another way up. That must not turn the visitor's own model.
    const stands = () => p.evaluate(() => JSON.parse(localStorage.getItem("compair:views:v1") ?? "[]").find(([key]) => !key.includes("sample"))?.[1].orientation);
    await p.keyboard.press("y");
    await p.waitForTimeout(1200);
    const turned = await stands();
    assert.ok(turned);
    await p.goForward();
    await opened(p).getByText("Satellite Circuit", { exact: true }).waitFor();
    await p.waitForTimeout(1200);
    await p.goBack();
    await flag.waitFor();
    await p.waitForTimeout(1200);
    assert.equal(await stands(), turned);
    console.log("Local review restores selection/layout edits during sample loading and later Back/Forward selection/layout/decision edits");
  } finally { await browser.close(); }
}

// While a sample is open, the top bar has a menu of the samples.
// The edge of the inspector follows a mouse, a finger and the keyboard, leaves room beside it and keeps its place.
// Dragged under its smallest width, the inspector hides, and a tab brings it back at that width.
async function studioMenusFit() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 844, height: 390 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(18000);
    await p.goto(root + "studio/?sample=voron-tap-r6-r8");
    const inside = async (menu, name) => {
      const box = await menu.boundingBox(), { width, height } = p.viewportSize();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${name} is inside the window`);
    };
    for (const [button, menu] of [[/^Open:/, openMenu(p)], ["Share link", p.getByRole("dialog", { name: "Share link" })],
      ["Keyboard shortcuts", p.getByRole("dialog", { name: "Keyboard shortcuts" })]]) {
      await p.getByRole("button", { name: button }).click();
      await menu.waitFor();
      await inside(menu, String(button));
      await p.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
    }
    await p.getByRole("button", { name: /^Open inspector/ }).click();
    const filter = p.getByRole("button", { name: "Filter changes by category" }), categories = p.getByRole("dialog", { name: "Change categories" });
    await filter.click();
    await inside(categories, "the change filter");
    const last = categories.getByRole("checkbox").last();
    await last.click();
    assert.equal(await last.getAttribute("aria-checked"), "false", "the last category can be chosen");
    console.log("menus stay inside a low window, down to their last choice");
  } finally { await browser.close(); }
}

async function studioTooltips() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    // Low enough that some controls have room for a tip on one side only.
    const p = await browser.newPage({ viewport: { width: 1000, height: 480 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(18000);
    await p.goto(root + "studio/?sample=voron-tap-r6-r8");
    const tip = p.locator("#tip"), wipe = p.getByRole("button", { name: "Wipe", exact: true });
    const theme = p.getByRole("button", { name: "Dark mode", exact: true });
    const rest = async () => { await p.mouse.move(300, 240); await tip.waitFor({ state: "hidden" }); };
    await wipe.waitFor();
    await p.locator("[data-review-change]").first().waitFor();
    for (const [control, text, key] of [[theme, "Dark mode", "T"], [wipe, "Wipe", "2"], [p.locator(".studio-panel-resizer"), "Drag to resize or hide, double-click to reset", ""]]) {
      await rest();
      await control.hover();
      await tip.waitFor();
      assert.deepEqual(await tip.locator("> *").allTextContents(), [text, key]);
      assert.equal(await tip.evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      }), true, `${text}: the tip is inside the window`);
    }
    await rest();
    await wipe.hover();
    await tip.waitFor();
    await wipe.click();
    await tip.waitFor({ state: "hidden" });
    // A name is repeated only when it is cut off.
    const names = p.locator("[data-review-change] .studio-row-name");
    const cut = await names.evaluateAll(all => [true, false].map(cut => all.findIndex(el => (el.scrollWidth > el.clientWidth + 1) === cut)));
    for (const [i, shown] of [[cut[0], true], [cut[1], false]]) {
      await names.nth(i).scrollIntoViewIfNeeded();
      await rest();
      await names.nth(i).hover();
      await p.waitForTimeout(700);
      assert.equal(await tip.isVisible(), shown, `${await names.nth(i).textContent()}: ${shown ? "cut off" : "in full"}`);
    }
    await rest();
    await p.getByRole("button", { name: "Share link" }).focus();
    await p.keyboard.press("Tab");
    await tip.getByText("Dark mode", { exact: true }).waitFor();
    await p.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
    await p.getByRole("button", { name: "Collapse inspector", exact: true }).click();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.getByRole("button", { name: "Side by side", exact: true }).click();
    await p.getByRole("button", { name: "Sync views", exact: true }).waitFor();
    assert.deepEqual(await p.locator("button:visible").evaluateAll(all => all.filter(el => !el.ariaLabel && !el.innerText.trim()).map(el => el.className)), [],
      "a button with only an icon has a name of its own");
    assert.equal(await p.locator("[title]:visible").count(), 0, "no tooltip of the browser");
    console.log("tooltips stay inside the window and show the shortcut");
  } finally {
    await browser.close();
  }
}

async function studioPanelResize() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [width, height, touch, widest] of [[1280, 800, false, 860], [820, 1180, true, 772], [390, 844, true, 360]]) {
      const p = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
      p.setDefaultTimeout(18000);
      const input = await p.context().newCDPSession(p);
      const panel = p.getByLabel("Inspector", { exact: true });
      const size = () => panel.evaluate(el => el.offsetWidth);
      const open = async () => {
        await p.locator(".studio-open-detail").waitFor({ state: "attached" }); // it has no room on a tablet
        const button = p.getByRole("button", { name: /^Open inspector panel/ });
        await button.or(panel).first().waitFor();
        if (!await panel.count()) await (touch ? button.tap() : button.click());
        await panel.waitFor();
      };
      const drag = async by => {
        const grip = await p.locator(".studio-panel-resizer").boundingBox();
        const x = grip.x + grip.width - 4, y = grip.y + grip.height / 2;
        const send = (type, at) => touch
          ? input.send("Input.dispatchTouchEvent", { type: { down: "touchStart", move: "touchMove", up: "touchEnd" }[type], touchPoints: type === "up" ? [] : [{ x: at, y }] })
          : type === "move" ? p.mouse.move(at, y) : p.mouse[type]();
        if (!touch) await p.mouse.move(x, y);
        await send("down", x);
        await send("move", x + by / 2);
        await send("move", x + by);
        await send("up", x + by);
        // It glides to where it was let go.
        await p.waitForFunction(() => !document.querySelector("[data-panel-settling]"));
        return await panel.count() ? size() : 0;
      };
      await p.goto(root + "studio/?sample=jubilee-groovemount");
      await open();
      assert.equal(await drag(-width), widest, `the widest inspector at ${width}px`);
      assert.equal(await drag(widest - 360 + 20), 360, `the narrowest inspector at ${width}px`);
      const kept = await drag(-30);
      assert.equal(kept, Math.min(390, widest));
      await p.waitForFunction(w => JSON.parse(localStorage.getItem("compair:prefs:v1")).panelWidth === w, kept);
      await p.reload();
      await open();
      assert.equal(await size(), kept, "the width is kept");
      const tab = p.getByRole("button", { name: "Show inspector" });
      assert.equal(await drag(kept - 360 + 100), 0, `the inspector hides at ${width}px`);
      if (touch) await p.waitForTimeout(300); // the browser drops a tap that comes right after a fling
      await (touch ? tab.tap() : tab.click());
      assert.equal(await size(), 360, "the tab brings the inspector back at its smallest width");
      await p.waitForFunction(() => !document.querySelector("[data-panel-settling]"));
      assert.equal(await drag(100), 0);
      assert.equal(await drag(-60), 360, "the tab can be dragged back too");
      if (!touch) {
        const edge = p.getByRole("separator", { name: "Resize inspector" });
        await edge.press("ArrowLeft");
        assert.equal(await size(), 376);
        await edge.dblclick();
        assert.equal(await size(), 360, "a double click resets the width");
        await edge.press("ArrowRight");
        await panel.waitFor({ state: "detached" });
        await tab.press("Enter");
        assert.equal(await size(), 360, "the keyboard hides it and brings it back");
      }
      await p.close();
    }
    console.log("the edge of the inspector follows a mouse, a finger and the keyboard, and keeps its place");
  } finally {
    await browser.close();
  }
}

// What closes plays its entrance backwards, and leaves nothing behind. With reduced motion it goes at once.
async function studioLeaves() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion });
      p.setDefaultTimeout(18000);
      await p.goto(root + "studio/?sample=jubilee-groovemount");
      await p.getByLabel("Inspector", { exact: true }).waitFor();
      await p.evaluate(() => {
        window.left = [];
        new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(n => {
          if (n.dataset?.leaving !== undefined) window.left.push(n.className.split(" ")[0]);
        }))).observe(document.body, { subtree: true, childList: true });
      });
      const settled = () => p.waitForFunction(() => document.getAnimations().every(a => a.effect.getComputedTiming().endTime === Infinity || a.playState === "finished"));
      for (const name of [/^Share/, "Keyboard shortcuts", /^Open:/, "New comparison"]) {
        const trigger = p.getByRole("button", { name }).first();
        await trigger.click();
        await settled();
        await p.keyboard.press("Escape");
        await p.waitForFunction(() => !document.querySelector("[data-leaving]"));
        assert.equal(await p.locator(".studio-popover-surface").count(), 0, `${name} is gone`);
      }
      assert.deepEqual(await p.evaluate(() => window.left), reducedMotion === "reduce" ? [] :
        ["studio-share-popover", "studio-shortcuts-popover", "studio-cat-popover", "studio-modal-backdrop"]);
      await p.close();
    }
    console.log("menus and windows close the way they opened, and at once with reduced motion");
  } finally {
    await browser.close();
  }
}

async function studioSampleMenu() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [width, height, touch] of [[1280, 800, false], [820, 1180, true], [390, 844, true], [320, 568, true]]) {
      const p = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
      p.setDefaultTimeout(18000);
      const press = locator => touch ? locator.tap() : locator.click();
      const trigger = opened(p), menu = openMenu(p), samples = menu.getByRole("group", { name: "Samples" }).getByRole("menuitemradio");
      const shows = async (id, label) => {
        await trigger.getByText(label, { exact: true }).waitFor();
        await p.waitForURL(root + "studio/?sample=" + id);
      };
      const choose = async label => {
        await press(trigger);
        await press(samples.filter({ hasText: label }));
        assert.equal(await menu.count(), 0);
      };
      await p.goto(root + "studio/");
      await shows("upsat-power-board", "Satellite Circuit");
      await press(trigger);
      assert.deepEqual(await samples.allTextContents(), SAMPLES);
      assert.equal(await menu.locator("[aria-checked=true]").textContent(), "Satellite Circuit");
      assert.ok(await menu.evaluate(el => {
        const box = el.getBoundingClientRect(), last = el.lastElementChild.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && last.height >= 40 &&
          el.contains(document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2));
      }), `the menu is clipped or covered at ${width}px`);
      if (touch) await p.keyboard.press("Escape");
      await press(p.locator(".studio-new-btn"));
      await p.getByRole("dialog", { name: /^(New comparison|Change files)$/ }).waitFor();
      assert.equal(await menu.count(), 0, "the menu stays open under the window");
      await p.keyboard.press("Escape");

      const entries = await p.evaluate(() => history.length);
      await choose("Bionic Hand");
      await shows("openhand-prosthetic", "Bionic Hand");
      await choose("RC Race Car");
      await shows("easyrc-car", "RC Race Car");
      assert.equal(await p.evaluate(() => history.length), entries, "switching samples adds no history entry");
      if (touch) {
        await p.close();
        continue;
      }

      await trigger.focus();
      for (const key of ["Enter", "End", "ArrowUp", "ArrowUp", "Enter"]) await p.keyboard.press(key);
      await shows("compute-blade", "Blade Server");
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
      await p.keyboard.press("Enter");
      await menu.waitFor();
      await p.keyboard.press("Escape");
      assert.equal(await menu.count(), 0);
      assert.ok(await trigger.evaluate(el => el === document.activeElement));

      // The current sample, chosen again, keeps its view and loads nothing.
      const again = [], note = request => { if (request.url().includes("/samples/")) again.push(request.url()); };
      await listed(p).first().click();
      p.on("request", note);
      await choose("Blade Server");
      await p.waitForTimeout(500);
      p.off("request", note);
      assert.deepEqual(again, []);
      assert.equal(await listed(p).and(p.locator("[aria-pressed=true]")).count(), 1);

      // The current sample, chosen while another one loads, stays.
      let release;
      const held = new Promise(resolve => { release = resolve; });
      const slow = "**/samples/openhand-prosthetic/report.json";
      await p.route(slow, async route => { await held; await route.continue(); });
      const asked = p.waitForRequest(slow);
      await p.goto(root + "studio/?sample=compute-blade"); // samples that were loaded early open at once
      await listed(p).first().waitFor();
      await choose("Bionic Hand");
      await asked;
      await choose("Blade Server");
      release();
      await p.waitForTimeout(2000);
      await shows("compute-blade", "Blade Server");
      await p.unroute(slow);

      // The inspector stays closed here, so its count takes room in the top bar too.
      await p.getByRole("button", { name: "Collapse inspector", exact: true }).click();
      for (const label of SAMPLES) {
        await p.setViewportSize({ width: 700, height });
        await choose(label);
        await trigger.getByText(label, { exact: true }).waitFor();
        await p.locator(".studio-badge-count").waitFor();
        for (const wide of [700, 820, 1024, 1100, 1180, 1280, 1440]) {
          await p.setViewportSize({ width: wide, height });
          assert.deepEqual(await trigger.locator(".studio-open-name").evaluate(el => {
            const left = el.closest(".studio-topbar-left"), center = document.querySelector(".studio-topbar-center");
            return {
              cut: el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > left.getBoundingClientRect().right,
              clipped: left.scrollWidth > left.clientWidth,
              overlaps: left.getBoundingClientRect().right > center.getBoundingClientRect().left,
              scrolls: document.documentElement.scrollWidth > innerWidth,
            };
          }), { cut: false, clipped: false, overlaps: false, scrolls: false }, `${label} at ${wide}px`);
        }
      }

      // An earlier link opens a sample that the menu names but does not list.
      await p.goto(root + "studio/?sample=gantry-review");
      await trigger.getByText("Gantry Assembly", { exact: true }).waitFor();
      await trigger.click();
      assert.equal(await samples.count(), 4);
      assert.equal(await menu.locator("[aria-checked=true]").count(), 0);
      await p.close();
    }
    console.log("the menu of samples names the sample at every width and switches by mouse, touch and keyboard");
  } finally { await browser.close(); }
}

// Recent comparisons are folded away while one is open. Each can be opened again or removed.
async function studioRecent() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [width, height, touch] of [[1280, 800, false], [320, 568, true]]) {
      const p = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
      p.setDefaultTimeout(18000);
      const mesh = (name, h) => textFile(name, `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${h}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`);
      const press = locator => touch ? locator.tap() : locator.click();
      const fold = openMenu(p).getByRole("menuitem", { name: /^Recent/ }), rows = openMenu(p).getByRole("group", { name: "Recent" }).getByRole("menuitemradio");
      const kept = () => p.evaluate(() => JSON.parse(localStorage.getItem("compair:recent-reviews:v1")).map(r => r.title));
      await p.goto(root + "studio/?files=1");
      await picker(p).getByRole("button", { name: "Close modal" }).click();
      await press(opened(p));
      await openMenu(p).getByText("Your comparisons will show here.").waitFor();
      await p.keyboard.press("Escape");
      for (const name of ["one", "two", "three"]) await compareFiles(p, [mesh(name + ".obj", 20), mesh(name + "-new.obj", 24)]);

      await press(opened(p));
      assert.equal(await fold.getAttribute("aria-expanded"), "false");
      assert.equal(await rows.count(), 0, "folded while a comparison is open");
      await press(fold);
      assert.deepEqual(await rows.locator(".studio-open-item-name").allTextContents(), ["three.obj", "two.obj", "one.obj"]);
      assert.equal(await rows.nth(0).getAttribute("aria-checked"), "true");
      const box = await openMenu(p).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, `the open list leaves the page at ${width}px`);
      await press(openMenu(p).getByRole("menuitem", { name: "Remove three.obj from recent" }));
      assert.deepEqual(await kept(), ["two.obj", "one.obj"]);
      assert.equal(await openMenu(p).locator("[aria-checked=true]").count(), 0, "no other comparison is shown as the open one");
      assert.match(await opened(p).innerText(), /three/i, "the comparison itself stays open");
      assert.ok(await rows.nth(0).evaluate(el => el === document.activeElement));
      await p.keyboard.press("Delete");
      assert.deepEqual(await kept(), ["one.obj"]);
      await press(fold);
      assert.equal(await rows.count(), 0);
      await press(fold);
      const shows = name => opened(p).locator(".studio-open-name").filter({ hasText: new RegExp(`^${name}$`, "i") }).waitFor();
      const closed = async () => {
        await p.locator(".studio-share-btn:enabled").waitFor();
        assert.equal(await picker(p).count(), 0, "no files are chosen again");
      };
      await press(rows.first());
      await shows("one");
      await closed();
      await p.waitForFunction(() => new Promise(done => {
        const open = indexedDB.open("compair-recent-files", 1);
        open.onsuccess = () => {
          const all = open.result.transaction("files").objectStore("files").getAll();
          all.onsuccess = () => { open.result.close(); done(all.result.length === 1 && !!all.result[0].finished); };
        };
      }), undefined, { polling: 200 });

      // The result is kept too: nothing is read or compared again.
      await p.route("**/parse-worker.js", route => route.abort());
      await p.reload();
      await shows("one");
      await closed();
      await p.goto(root + "studio/?sample=voron-tap-r6-r8");
      await ready(p);
      await press(opened(p));
      await press(fold);
      await press(rows.first());
      await shows("one");
      await closed();

      // Another page does not open it by itself, and one that is removed is gone.
      await p.goto(root + "studio/");
      await p.goto(root + "studio/?files=1");
      await picker(p).getByRole("button", { name: "Close modal" }).click();
      await press(opened(p));
      assert.equal(await fold.getAttribute("aria-expanded"), "true", "open where nothing is compared");
      await press(openMenu(p).getByRole("menuitem", { name: "Remove one.obj from recent" }));
      assert.deepEqual(await kept(), []);
      await openMenu(p).getByText("Your comparisons will show here.").waitFor();

      // Files do not outlast their entry, also when it left the list in another way.
      const stored = count => p.waitForFunction(count => new Promise(done => {
        const open = indexedDB.open("compair-recent-files", 1);
        open.onsuccess = () => {
          const all = open.result.transaction("files").objectStore("files").count();
          all.onsuccess = () => { open.result.close(); done(all.result === count); };
        };
      }), count, { polling: 200 });
      await stored(0);
      await p.keyboard.press("Escape");
      await p.unroute("**/parse-worker.js");
      await compareFiles(p, [mesh("four.obj", 20), mesh("four-new.obj", 24)]);
      await stored(1);
      await p.evaluate(() => localStorage.removeItem("compair:recent-reviews:v1"));
      await p.goto(root + "studio/?sample=voron-tap-r6-r8");
      await stored(0);
      await p.close();
    }
    console.log("recent comparisons fold, open again and can be removed one by one");
  } finally { await browser.close(); }
}

// A directly resolved public PR lists all known pairs, but links retain only
// the selected pair and the original commits when the list is large.
async function studioLazyPrPairs() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    const [base, head] = ["a", "b"].map(c => c.repeat(40));
    const repo = "owner/four-pairs", api = [], raw = [], names = ["one", "two", "three", "four"].map(name => `cad/${name}.obj`);
    await p.route("https://api.github.com/repos/**", route => {
      const url = route.request().url(); api.push(url);
      const body = url.includes("/pulls/7") ? { base: { sha: base }, head: { sha: head } }
        : { merge_base_commit: { sha: base }, files: names.map(filename => ({ filename, status: "modified" })) };
      return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: body });
    });
    const model = height => `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`;
    await p.route(`https://raw.githubusercontent.com/${repo}/**`, route => {
      const url = route.request().url(); raw.push(url);
      return route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: model(url.includes(base) ? 20 : 24) });
    });
    const pairUrls = name => [base, head].map(sha => `https://raw.githubusercontent.com/${repo}/${sha}/${name}`).sort();
    const waitPair = async name => {
      await p.waitForURL(url => new URLSearchParams(url.hash.slice(1)).get("new") === name);
      await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    };
    await p.goto(root + "studio/?files=1");
    const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await picker.getByRole("tab", { name: "Pull request" }).click();
    await picker.getByRole("textbox", { name: "GitHub pull request URL" }).fill(`https://github.com/${repo}/pull/7`);
    await picker.getByRole("button", { name: "Open pull request" }).click();
    await waitPair(names[0]);
    const scope = p.getByRole("region", { name: "Pull request review scope" });
    const checkScope = async (file, count) => {
      await scope.locator(".studio-pr-scope-file").filter({ hasText: file.split("/").at(-1) }).waitFor();
      assert.equal(await scope.getByRole("status").textContent(), count);
    };
    await checkScope(names[0], "Pair 1 of 4 listed");
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice().sort(), pairUrls(names[0]));
    await changeFiles(p);
    const select = picker.locator("#studio-pr-file");
    assert.deepEqual(await select.locator("option").allTextContents(), names);
    await picker.getByText("A shared link includes only the selected pair at these commits.").waitFor();
    await select.selectOption("3");
    await waitPair(names[3]);
    await checkScope(names[3], "Pair 4 of 4 listed");
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice(2).sort(), pairUrls(names[3]));
    const group = p.getByRole("group", { name: "Detected changes" });
    await group.locator(".studio-list-row").first().click();
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    await flag.click();
    const share = p.getByRole("button", { name: "Share link", exact: true });
    const panel = p.getByRole("dialog", { name: "Share link" });
    const save = async () => {
      const downloaded = p.waitForEvent("download");
      await panel.getByRole("button", { name: "Save JSON", exact: true }).click();
      return JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
    };
    await share.click();
    await panel.getByText("This link includes only the current file pair, pinned to these two commits.").waitFor();
    const link = await panel.getByRole("textbox", { name: "Shareable link" }).inputValue();
    const pin = new URLSearchParams(new URL(link).hash.slice(1));
    assert.deepEqual(pin.getAll("old"), [names[3]]);
    assert.deepEqual(pin.getAll("new"), [names[3]]);
    assert.equal(pin.get("index"), "0");
    assert.equal(pin.get("total"), "4");
    assert.equal(pin.get("base"), base);
    assert.equal(pin.get("head"), head);
    const before = await save();
    assert.equal(before.title, `${names[3]} → ${names[3]}`);
    assert.ok(before.notes.includes("Report covers file pair 4 of 4 shown in this preview."));
    assert.deepEqual(Object.values(before.review), ["investigate"]);
    await p.goto("about:blank");
    await p.goto(link);
    await waitPair(names[3]);
    await checkScope(names[3], "Pair 1 of 1 listed · 4 CAD files · 3 not listed");
    assert.equal(api.length, 2); // no resolution of the current PR head on reload
    assert.deepEqual(raw.slice(4).sort(), pairUrls(names[3]));
    await flag.waitFor();
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    await changeFiles(p);
    assert.equal(await select.locator("option").count(), 1);
    assert.equal(await select.locator("option").first().textContent(), names[3]);
    await picker.getByText(/Showing 1 of 4 CAD files/).waitFor();
    await picker.getByRole("button", { name: "Close modal" }).click();
    await share.click();
    const after = await save();
    assert.equal(after.title, before.title);
    assert.deepEqual(after.report, before.report);
    assert.deepEqual(after.review, before.review);
    assert.ok(after.notes.includes("Report covers file pair 1 of 1 shown in this preview."));
    assert.ok(after.notes.some(note => note.includes("Showing 1 of 4 CAD files.")));
    console.log("direct public PR fourth pair, exact pinned reload and review decision passed");
  } finally { await browser.close(); }
}


// A robot, a drawing and models in one pull request open in the same page,
// and the browser history holds a one-pair link.
async function studioMixedPrPairs() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    const [base, head] = ["a", "b"].map(c => c.repeat(40));
    const repo = "owner/mixed", api = [], raw = [];
    const names = ["robot.urdf", "drawing.dxf", "a.obj", "b.obj", "c.obj"];
    const pairUrls = name => [base, head].map(sha => `https://raw.githubusercontent.com/${repo}/${sha}/${name}`).sort();
    await p.context().route("https://api.github.com/repos/**", route => {
      const url = route.request().url(); api.push(url);
      const body = url.includes("/pulls/1") ? { base: { sha: base }, head: { sha: head } }
        : { merge_base_commit: { sha: base }, files: names.map(filename => ({ filename, status: "modified" })) };
      return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: body });
    });
    const model = height => `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`;
    const plates = drawingPair();
    await p.context().route(`https://raw.githubusercontent.com/${repo}/**`, route => {
      const url = route.request().url(); raw.push(url);
      const old = url.includes(base);
      return route.fulfill({ headers: { "access-control-allow-origin": "*" },
        body: url.endsWith("robot.urdf") ? readFileSync(fixture(old ? "arm-v1.urdf" : "arm-v2.urdf"))
          : url.endsWith("drawing.dxf") ? plates[old ? 0 : 1].buffer : model(old ? 20 : 24) });
    });
    await p.goto(root + "studio/?files=1");
    await openPull(p, `https://github.com/${repo}/pull/1`);
    await ready(p);
    const scope = p.getByRole("region", { name: "Pull request review scope" }), file = scope.locator(".studio-pr-scope-file");
    assert.equal(await scope.getByRole("status").textContent(), "Pair 3 of 5 listed");
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice().sort(), pairUrls(names[2]));
    const select = picker(p).locator("#studio-pr-file");
    const pick = async index => {
      const before = raw.length;
      await changeFiles(p);
      assert.deepEqual(await select.locator("option").allTextContents(), names);
      await select.selectOption(String(index));
      await file.filter({ hasText: names[index] }).waitFor();
      await ready(p);
      await listed(p).first().waitFor();
      await picker(p).waitFor({ state: "hidden" });
      assert.equal(await scope.getByRole("status").textContent(), `Pair ${index + 1} of 5 listed`);
      assert.deepEqual(raw.slice(before).sort(), pairUrls(names[index]), "only the chosen pair is fetched");
      const pin = new URLSearchParams(new URL(p.url()).hash.slice(1));
      assert.deepEqual([pin.getAll("old"), pin.getAll("new")], [[names[index]], [names[index]]]);
      assert.deepEqual([pin.get("index"), pin.get("total"), pin.get("base"), pin.get("head")], ["0", "5", base, head]);
      assert.equal(new URL(p.url()).searchParams.get("review"), null);
    };
    await changeFiles(p);
    assert.equal(await select.inputValue(), "2");
    await picker(p).getByText("A shared link includes only the selected pair at these commits.").waitFor();
    await picker(p).getByRole("button", { name: "Close modal" }).click();
    const drawing = p.getByRole("region", { name: "Drawing view" });
    await pick(0);
    await listed(p).filter({ hasText: "mass" }).waitFor();
    assert.equal(await drawing.count(), 0);
    await pick(1);
    await drawing.waitFor();
    await pick(2);
    assert.equal(await drawing.count(), 0);
    assert.equal(p.context().pages().length, 1, "no other tab opens");
    await pick(0);
    const requests = raw.length;
    await p.reload({ waitUntil: "domcontentloaded" });
    await ready(p);
    assert.equal(await scope.getByRole("status").textContent(), "Pair 1 of 1 listed · 5 CAD files · 4 not listed");
    assert.equal(await file.textContent(), names[0]);
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice(requests).sort(), pairUrls(names[0]));
    await changeFiles(p);
    assert.deepEqual(await select.locator("option").allTextContents(), [names[0]]);
    await picker(p).getByText("Only this pinned pair is listed. Reopen the PR to see the others.", { exact: true }).waitFor();
    assert.match(await select.getAttribute("aria-describedby"), /studio-pr-route-note/);
    console.log("a mixed pull request opens robots, drawings and models in one page, with exact pins");
  } finally { await browser.close(); }
}

// Every pair of a list without a model can be picked, and only the picked one is fetched.
async function robotPrPairs() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    p.setDefaultTimeout(30000);
    const base = "a".repeat(40), headOf = pr => String(pr).repeat(40);
    const repo = "owner/robots", raw = [], names = ["one", "two", "three", "four"].map(name => `${name}.urdf`);
    const many = Array.from({ length: 200 }, (_, i) => `arm-${i}.urdf`);
    const edit = filename => ({ filename, status: "modified" }), added = filename => ({ filename, status: "added" });
    const unpaired = "new/\u202efive.urdf";
    const pulls = {
      1: [...names.map(edit), added(unpaired)],
      2: [edit("a.urdf"), added("new/b.urdf")],
      3: ["one.obj", "two.obj"].map(edit),
      4: many.map(edit),
      5: ["m.obj", ...names.slice(1)].map(edit),
      6: [...["one.obj", "two.obj"].map(edit), added("new/extra.stl")],
    };
    const pairUrls = (name, pr = 1) => [base, headOf(pr)].map(sha => `https://raw.githubusercontent.com/${repo}/${sha}/${name}`).sort();
    const headers = { "access-control-allow-origin": "*" };
    await p.context().route("https://api.github.com/repos/**", route => {
      const url = route.request().url(), pr = /\/pulls\/(\d)/.exec(url)?.[1];
      return route.fulfill({ headers, json: pr ? { base: { sha: base }, head: { sha: headOf(pr) } }
        : { merge_base_commit: { sha: base }, files: pulls[/\.\.\.(\d)/.exec(url)[1]] } });
    });
    await p.context().route(`https://raw.githubusercontent.com/${repo}/**`, route => {
      const url = route.request().url(), old = url.includes(base); raw.push(url);
      return route.fulfill({ headers, body: url.endsWith(".obj")
        ? `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${old ? 20 : 24}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`
        : readFileSync(fixture(old ? "arm-v1.urdf" : "arm-v2.urdf")) });
    });
    const link = pr => `https://github.com/${repo}/pull/${pr}`;
    const scope = page => page.getByRole("region", { name: "Pull request review scope" });
    const reasons = async (page, path) => {
      await scope(page).getByText("Reasons").click();
      assert.equal(await scope(page).locator("li bdi").textContent(), path);
      assert.equal(await scope(page).locator("li").textContent(), `${path} (added)`);
    };
    const select = picker(p).locator("#studio-pr-file"), file = scope(p).locator(".studio-pr-scope-file");
    const open = async pr => {
      await p.goto(root + "studio/?files=1");
      await openPull(p, link(pr));
      await ready(p);
      await listed(p).first().waitFor();
    };
    const pick = async index => {
      if (!await picker(p).isVisible()) await changeFiles(p);
      const name = await select.locator("option").nth(index).textContent();
      await select.selectOption(String(index));
      await file.filter({ hasText: name }).waitFor();
      await ready(p);
      await picker(p).waitFor({ state: "hidden" });
    };

    await open(1);
    await changeFiles(p);
    assert.deepEqual(await select.locator("option").allTextContents(), names);
    assert.deepEqual(raw.slice().sort(), pairUrls(names[0]));
    await pick(3);
    assert.deepEqual(raw.slice(2).sort(), pairUrls(names[3]));
    assert.equal(await scope(p).getByRole("status").textContent(), "Pair 4 of 4 listed · 5 CAD files · 1 not listed");
    assert.deepEqual(new URLSearchParams(new URL(p.url()).hash.slice(1)).getAll("new"), [names[3]]);
    await reasons(p, unpaired);

    await open(2);
    assert.equal(await scope(p).getByRole("status").textContent(), "Pair 1 of 1 listed · 2 CAD files · 1 not listed");
    await reasons(p, "new/b.urdf");

    // A long list on a computer and on a phone
    await open(4);
    for (const [width, height, index] of [[1440, 900, 150], [390, 844, 199]]) {
      await p.setViewportSize({ width, height });
      await collapse(p);
      await pick(index);
      assert.equal(await file.textContent(), many[index]);
      await changeFiles(p);
      const box = await select.boundingBox();
      assert.ok(box.width > 40 && box.x >= 0 && box.x + box.width <= width, `the file menu is on the page at ${width}px`);
      await picker(p).getByRole("button", { name: "Close modal" }).click();
    }

    // Models come first where there are any. A review keeps its reasons over a reload and from the recent list.
    await p.setViewportSize({ width: 1440, height: 900 });
    await open(5);
    assert.equal(await scope(p).getByRole("status").textContent(), "Pair 1 of 4 listed");
    await open(6);
    await reasons(p, "new/extra.stl");
    await p.reload({ waitUntil: "domcontentloaded" });
    await reasons(p, "new/extra.stl");
    await p.goto(root + "studio/?files=1");
    await picker(p).getByRole("button", { name: "Close modal" }).click();
    await opened(p).click();
    await openMenu(p).getByRole("menuitemradio", { name: `${repo} #6` }).click();
    await reasons(p, "new/extra.stl");
    console.log("every pair of a long pull request list can be reached, and its reasons follow it");
  } finally { await browser.close(); }
}

// Resize an untouched whole-assembly view, not a reviewer's chosen camera.
async function studioWholeFitResize() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const init = async (viewport, reducedMotion = "reduce") => {
      const page = await browser.newPage({ viewport, reducedMotion });
      page.setDefaultTimeout(30000);
      await page.addInitScript(() => {
        const proof = window.studioCameraProof = { view: null, draws: 0 };
        const proto = WebGL2RenderingContext.prototype, names = new WeakMap();
        const locate = proto.getUniformLocation, uniform = proto.uniformMatrix4fv;
        const elements = proto.drawElements, arrays = proto.drawArrays;
        const studio = gl => gl.canvas.closest?.(".studio-stage");
        proto.getUniformLocation = function(program, name) {
          const location = locate.call(this, program, name);
          if (location) names.set(location, name);
          return location;
        };
        proto.uniformMatrix4fv = function(location, transpose, value, ...rest) {
          if (studio(this) && names.get(location) === "modelViewMatrix") proof.view = Array.from(value).slice(rest[0] || 0, (rest[0] || 0) + 16);
          return uniform.call(this, location, transpose, value, ...rest);
        };
        proto.drawElements = function(...args) { if (studio(this)) proof.draws++; return elements.apply(this, args); };
        proto.drawArrays = function(...args) { if (studio(this)) proof.draws++; return arrays.apply(this, args); };
      });
      // A single origin-anchored part has the same model transform on every
      // surface/edge draw, so its shader model-view matrix identifies the camera.
      const mesh = (name, height) => ({ name, mimeType: "text/plain", buffer: Buffer.from(`v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
      await page.goto(root + "studio/?files=1");
      const picker = page.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
      await picker.locator("input[type=file]").nth(0).setInputFiles(mesh("base.obj", 20));
      await picker.locator("input[type=file]").nth(1).setInputFiles(mesh("head.obj", 24));
      await picker.getByRole("button", { name: "Compare", exact: true }).click();
      await page.waitForFunction(() => window.studioCameraProof.view?.length === 16 && window.studioCameraProof.draws > 0);
      await page.waitForTimeout(300);
      return page;
    };
    const p = await init({ width: 1440, height: 900 });
    const pose = page => page.evaluate(() => window.studioCameraProof.view.slice());
    const draws = () => p.evaluate(() => window.studioCameraProof.draws);
    // A view that comes to rest still glides on by less than this.
    const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) <= 0.0005 * Math.max(1, Math.abs(value), Math.abs(b[i])));
    const settle = async before => {
      await p.waitForFunction(n => window.studioCameraProof.draws > n, before);
      // No frame is requested by an idle viewport. Wait until damping stops.
      let previous = await pose(p), lastDraws = await draws(), idle = 0;
      for (let i = 0; i < 60; i++) {
        await p.waitForTimeout(180);
        const next = await pose(p), count = await draws();
        idle = count === lastDraws && near(previous, next) ? idle + 1 : 0;
        if (idle >= 4) return next;
        previous = next;
        lastDraws = count;
      }
      return previous;
    };
    const resize = async (width, height) => {
      const before = await draws();
      await p.setViewportSize({ width, height });
      if (width <= 900) {
        await p.waitForFunction(() => !document.querySelector(".studio-panel") || document.querySelector('.studio-panel[aria-modal="true"]'));
        const drawer = p.getByRole("dialog", { name: "Inspector" });
        if (await drawer.count()) await drawer.getByRole("button", { name: "Collapse inspector", exact: true }).click();
      }
      return settle(before);
    };
    const stage = p.locator(".studio-stage");
    const drag = async (dx, dy) => {
      const box = await stage.boundingBox(), before = await draws();
      await p.mouse.move(box.x + box.width * .5, box.y + box.height * .5);
      await p.mouse.down();
      await p.mouse.move(box.x + box.width * .5 + dx, box.y + box.height * .5 + dy, { steps: 8 });
      await p.mouse.up();
      return settle(before);
    };
    const reset = async () => {
      const before = await draws();
      await p.keyboard.press("r");
      return settle(before);
    };
    const desktop = await pose(p), box = await stage.boundingBox();
    // A click in empty space is not an orbit, zoom or pan.
    await p.mouse.click(box.x + 10, box.y + 10);
    assert.ok(near(await pose(p), desktop));
    const phone = await resize(390, 844);
    assert.ok(!near(phone, desktop), "the untouched pose refits the portrait aspect");
    const fresh = await init({ width: 390, height: 844 });
    assert.ok(near(phone, await pose(fresh)), "resized and freshly fitted phone views agree");
    await fresh.close();
    assert.ok(near(await resize(1440, 900), desktop), "the untouched fit reverses to desktop");

    const turned = await drag(85, 45);
    assert.ok(!near(turned, desktop));
    const orbitResized = await resize(390, 844);
    assert.ok(near(orbitResized, turned), `manual orbit is preserved: ${JSON.stringify({ turned, orbitResized })}`);
    await resize(1440, 900);
    await p.getByRole("button", { name: "Pan", exact: true }).click();
    const panned = await drag(60, 30);
    assert.ok(!near(panned, turned));
    assert.ok(near(await resize(390, 844), panned), "manual pan is preserved");
    const phoneBox = await stage.boundingBox(), beforeWheel = await draws();
    await p.mouse.move(phoneBox.x + phoneBox.width / 2, phoneBox.y + phoneBox.height / 2);
    await p.mouse.wheel(0, -600);
    const zoomed = await settle(beforeWheel);
    assert.ok(!near(zoomed, panned));
    assert.ok(near(await resize(1440, 900), zoomed), "manual zoom is preserved");
    await reset();
    const open = p.getByRole("button", { name: /^Open inspector panel/ });
    if (await open.count()) await open.click();
    const beforeFocus = await draws();
    await p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first().click();
    const focused = await settle(beforeFocus);
    assert.ok(!near(focused, desktop));
    assert.ok(near(await resize(390, 844), focused), "selected-part framing is preserved");
    const resetPhone = await reset();
    assert.ok(near(resetPhone, phone), "explicit Reset restores whole-fit ownership");
    const resetDesktop = await resize(1440, 900);
    assert.ok(near(resetDesktop, desktop), `Reset fit reverses to desktop: ${JSON.stringify({ desktop, resetDesktop, resetPhone })}`);
    const beforeTheme = await draws();
    await p.getByRole("button", { name: "Dark mode", exact: true }).click();
    assert.ok(near(await settle(beforeTheme), desktop), "same-size theme change does not move the camera");
    // Default-motion Reset may still be animating when a device rotates.
    // Its destination must become the new whole fit, not the old aspect.
    const animated = await init({ width: 1440, height: 900 }, "no-preference");
    const start = await pose(animated), animBox = await animated.locator(".studio-stage").boundingBox();
    await animated.mouse.move(animBox.x + animBox.width / 2, animBox.y + animBox.height / 2);
    await animated.mouse.wheel(0, -600);
    await animated.waitForFunction(old => window.studioCameraProof.view.some((value, i) => Math.abs(value - old[i]) > 0.01), start);
    await animated.keyboard.press("r");
    await animated.setViewportSize({ width: 390, height: 844 });
    await animated.waitForFunction(() => !document.querySelector(".studio-panel") || document.querySelector('.studio-panel[aria-modal="true"]'));
    const animDrawer = animated.getByRole("dialog", { name: "Inspector" });
    if (await animDrawer.count()) await animDrawer.getByRole("button", { name: "Collapse inspector", exact: true }).click();
    await animated.waitForFunction(expected => window.studioCameraProof.view.every((value, i) =>
      Math.abs(value - expected[i]) <= 0.0002 * Math.max(1, Math.abs(value), Math.abs(expected[i]))), phone);
    await animated.close();
    console.log("Studio whole-fit resize, reverse, click, orbit, pan, zoom, focus and animated Reset passed");
  } finally { await browser.close(); }
}

// A multi-CAD comparison reserves the current scene before a reader starts.
async function studioBatchMemoryReservation() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "deviceMemory", { value: 0.5 });
      let workers = 0;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker { constructor(...args) { super(...args); workers++; } };
      window.readerWorkers = () => workers;
      window.preflightReads = [];
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = async function () {
        if (this.name?.startsWith("preflight-")) window.preflightReads.push(this.name);
        if (this.name === "delayed.step") await new Promise(resolve => { window.releaseBatchRead = resolve; });
        return read.call(this);
      };
    });
    await p.goto(root + "studio/?sample=jubilee-groovemount");
    const group = p.getByRole("group", { name: "Detected changes" });
    const row = group.locator(".studio-list-row").first();
    await row.click();
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    await flag.click();
    const selected = group.locator(".studio-list-row[aria-pressed=true]");
    const context = { url: p.url(), row: await selected.getAttribute("data-review-change"), workers: await p.evaluate(() => window.readerWorkers()) };
    const trigger = p.locator(".studio-new-btn");
    const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    const selectFiles = async (name) => {
      const input = picker.locator("input[type=file]");
      if (await input.count() === 2) await picker.getByRole("button", { name: "Add version", exact: true }).click();
      // The synthetic source is intended only for preflight: 1400 counted STEP
      // faces fit the old 450 MiB single-pair estimate, but not with Jubilee resident.
      const contents = Array.from({ length: 1400 }, (_, i) => `#${i + 1}=ADVANCED_FACE();\n`).join("");
      for (const [index, fileName] of [[0, name], [1, "head.step"], [2, "another.step"]]) {
        await input.nth(index).setInputFiles({ name: fileName, mimeType: "text/plain", buffer: Buffer.from(contents) });
      }
      await picker.getByRole("button", { name: "Compare 3 versions", exact: true }).click();
    };
    const unchanged = async () => {
      assert.equal(p.url(), context.url);
      assert.equal(await flag.getAttribute("aria-pressed"), "true");
      assert.equal(await selected.getAttribute("data-review-change"), context.row);
      assert.equal(await p.evaluate(() => window.readerWorkers()), context.workers);
    };
    await trigger.click();
    await selectFiles("delayed.step");
    await p.waitForFunction(() => typeof window.releaseBatchRead === "function");
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await p.evaluate(() => { window.releaseBatchRead(); });
    await unchanged();
    await trigger.click();
    await selectFiles("base.step");
    await picker.getByText(/batch and the current review may exceed this device's estimated 450 MB comparison memory budget/).waitFor();
    await picker.getByRole("button", { name: "Close modal" }).click();
    await unchanged();
    // 12 MiB each cannot fit the existing 450 MB policy even with no CAD faces:
    // page 300 + input allowance (6 × 24 MiB) + minimum reader 30.
    // Construct these preflight-only files in the browser, without reading them.
    // Also refuse a later impossible pair before reading an earlier one.
    for (const sizes of [[12, 12, 1], [1, 1, 24]]) {
      await trigger.click();
      const input = picker.locator("input[type=file]");
      for (let i = 0; i < sizes.length; i++) {
        await input.nth(i).evaluate((el, { i, mb }) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([new Uint8Array(mb * 1024 * 1024)], "preflight-" + i + ".step"));
          el.files = transfer.files;
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }, { i, mb: sizes[i] });
      }
      await picker.getByRole("button", { name: "Compare 3 versions", exact: true }).click();
      await picker.getByText(/batch and the current review may exceed this device's estimated 450 MB comparison memory budget/).waitFor();
      assert.deepEqual(await p.evaluate(() => window.preflightReads), []);
      await picker.getByRole("button", { name: "Close modal" }).click();
      await unchanged();
    }
    const share = p.getByRole("button", { name: "Share link", exact: true });
    await share.click();
    const saved = p.waitForEvent("download");
    await p.getByRole("dialog", { name: "Share link" }).getByRole("button", { name: "Save JSON", exact: true }).click();
    const report = JSON.parse(await readFile(await (await saved).path(), "utf8"));
    assert.match(report.title, /Jubilee/i);
    assert.deepEqual(Object.values(report.review), ["investigate"]);
    console.log("CAD batch reservation refuses before worker start and retains the current review on refusal/cancel");
  } finally {
    await browser.close();
  }
}

// Two added objects overlap in the default camera. The nearer object is
// clipped at the middle of the wipe; picking must reach the visible rear.
async function studioClippedPicking() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    // A visible canvas or a changed slider value does not establish that
    // the demand-rendered scene has actually drawn its new state.
    await p.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype;
      const clear = proto.clear, arrays = proto.drawArrays, elements = proto.drawElements;
      const studio = gl => gl.canvas.closest?.(".studio-stage");
      window.pickFrame = { sequence: 0, cubes: 0 };
      proto.clear = function(...args) {
        if (studio(this)) window.pickFrame = { sequence: window.pickFrame.sequence + 1, cubes: 0 };
        return clear.apply(this,args);
      };
      const count = (gl, mode, n) => {
        if (studio(gl) && mode === gl.TRIANGLES && n === 36) window.pickFrame.cubes++;
      };
      proto.drawArrays = function(mode, first, n) {
        count(this, mode, n);
        return arrays.call(this,mode,first,n);
      };
      proto.drawElements = function(mode,n,type,offset) {
        count(this, mode, n);
        return elements.call(this,mode,n,type,offset);
      };
    });
    const cube = (name, [x,y,z], r, long = r) => {
      const vs = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const faces = [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[4,1,5,8]];
      return `o ${name}\n` + vs.map(([a,b,c]) => `v ${x+a*long} ${y+b*r} ${z+c*r}\n`).join("") +
        faces.map(f => "f " + f.map(i => i-9).join(" ") + "\n").join("");
    };
    // The first view looks onto the longer side, with the front cube right before the rear one.
    const anchor = cube("anchor", [0,0,-7],1,18);
    const front = cube("front", [-8,-14.5,8.5],3);
    const rear = cube("rear", [8,14.5,-8.5],3);
    const obj = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
    await p.goto(root + "studio/?files=1");
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await files.locator("input[type=file]").nth(0).setInputFiles(obj("before.obj",anchor));
    await files.locator("input[type=file]").nth(1).setInputFiles(obj("after.obj", anchor+front+rear));
    await files.getByRole("button", { name: "Compare", exact: true }).click();
    const changes = p.getByRole("group", { name: "Detected changes" });
    const frontRow = changes.getByRole("button",{name:"Front Added",exact:true});
    const rearRow = changes.getByRole("button",{name:"Rear Added",exact:true});
    await frontRow.waitFor();
    await rearRow.waitFor();
    const btn = name => p.getByRole("button", {name,exact:true});
    await btn("Wipe").click();
    const slider = p.getByRole("slider", {name:"Before and after wipe position"});
    const canvas = p.locator(".studio-stage canvas");
    await canvas.waitFor();
    const rendered = async (cubes, previous = -1) => {
      await p.waitForFunction(({cubes,previous}) => window.pickFrame.sequence > previous &&
        window.pickFrame.cubes === cubes, {cubes,previous});
    };
    // The cube draw calls contain 36 triangle indices each. Count them
    // separately from the reticle. A wipe draws four cubes, pure head three.
    await rendered(4);
    const midFrame = await p.evaluate(() => window.pickFrame.sequence);
    await slider.press("End");
    await p.waitForFunction(() => document.querySelector('[aria-label="Before and after wipe position"]').getAttribute("aria-valuenow")==="100");
    await rendered(3, midFrame);
    const [x, y] = await pointAt(p, /^Front$/), a = {x,y}, b = a;
    await p.mouse.move(a.x-2,a.y);
    await p.mouse.move(a.x,a.y);
    await p.locator(".studio-hover-tip-name").filter({hasText:/^Front$/}).waitFor();
    await p.mouse.click(a.x,a.y);
    await p.waitForFunction(() => [...document.querySelectorAll(".studio-list-row[aria-pressed=true]")].some(el=>el.textContent.includes("Front")));
    await p.keyboard.press("Escape");
    await p.keyboard.press("r");
    const frontFrame = await p.evaluate(() => window.pickFrame.sequence);
    await slider.press("Home");
    for (let i=0;i<10;i++) await slider.press("Shift+ArrowRight");
    await p.waitForFunction(() => document.querySelector('[aria-label="Before and after wipe position"]').getAttribute("aria-valuenow")==="50");
    await rendered(4, frontFrame);
    await p.mouse.move(b.x-2,b.y);
    await p.mouse.move(b.x,b.y);
    await p.locator(".studio-hover-tip-name").filter({hasText:/^Rear$/}).waitFor();
    await p.mouse.click(b.x,b.y);
    await p.waitForFunction(() => [...document.querySelectorAll(".studio-list-row[aria-pressed=true]")].some(el=>el.textContent.includes("Rear")));
    assert.equal(await frontRow.getAttribute("aria-pressed"),"false");
    assert.equal(await rearRow.getAttribute("aria-pressed"),"true");
    console.log("Studio wipe picks the visible rear object, not the clipped front object");
  } finally { await browser.close(); }
}

// A screw in the middle of a housing. While they are faded it is seen through the housing, and a click must reach it.
async function studioInnerPicking() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", hasTouch: true });
    p.setDefaultTimeout(30000);
    const cube = (name, [x, y, z], r) => {
      const vs = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const faces = [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[4,1,5,8]];
      return `o ${name}\n` + vs.map(([a, b, c]) => `v ${x + a * r} ${y + b * r} ${z + c * r}\n`).join("") +
        faces.map((f) => "f " + f.map((i) => i - 9).join(" ") + "\n").join("");
    };
    const inside = cube("housing", [0, 0, 0], 6) + cube("screw", [0, 0, 0], 1);
    await p.goto(root + "studio/");
    await compareFiles(p, [textFile("before.obj", inside),
      textFile("after.obj", inside + cube("left", [10, -14.5, 0], 2) + cube("right", [-10, 14.5, 0], 2))]);
    const btn = (name) => p.getByRole("button", { name, exact: true });
    let screw;
    const center = async () => screw;
    const names = async (name, [x, y], why) => {
      // The scene is drawn some time after the button is pressed, so point again until the label follows.
      for (let i = 0; i < 40; i++) {
        await p.mouse.move(x - 1, y);
        await p.mouse.move(x, y);
        await p.waitForTimeout(100);
        if (await p.locator(".studio-hover-tip-name").filter({ hasText: name }).count()) return;
      }
      assert.fail(why);
    };
    const selected = (name) => p.locator(".studio-inspector-title").filter({ hasText: name }).waitFor();
    await btn("Fade unchanged").click();
    await p.waitForTimeout(500);
    screw = await pointAt(p, /^Screw$/);
    await btn("Fade unchanged").click();
    await names(/^Housing$/, await center(), "a solid housing hides the screw");
    await btn("Fade unchanged").click();
    await names(/^Screw$/, await center(), "the screw inside a faded housing");
    const [x, y] = await center();
    await names(/^Housing$/, [x + 60, y], "the housing beside the screw");
    await p.mouse.click(x, y);
    await selected("Screw");
    await p.keyboard.press("Escape");
    await p.keyboard.press("r");
    for (const view of ["Wipe", "Overlay"]) {
      await btn(view).click();
      await names(/^Screw$/, await center(), view);
    }
    await btn("Standard").click();
    await p.touchscreen.tap(...await center());
    await selected("Screw");
    await p.keyboard.press("Escape");
    await btn("Side by side").click();
    await p.locator(".studio-pane-canvas").last().waitFor();
    await pointAt(p, /^Screw$/, ".studio-pane-canvas");
    console.log("Studio picks the screw inside a faded housing, and the housing when it is solid");
  } finally { await browser.close(); }
}

// The middle of where the pointer names a part, near the middle of the view. The model stands above the toolbar.
async function pointAt(p, name, sel = ".studio-stage canvas") {
  const b = await p.locator(sel).last().boundingBox(), hits = [];
  for (let y = -120; y <= 40; y += 8) for (let x = -48; x <= 48; x += 8) {
    const at = [b.x + b.width / 2 + x, b.y + b.height / 2 + y];
    await p.mouse.move(...at);
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    if (await p.locator(".studio-hover-tip-name").filter({ hasText: name }).count()) hits.push(at);
  }
  assert.ok(hits.length, `${name} is in the middle of the view`);
  return [0, 1].map((k) => (Math.min(...hits.map((h) => h[k])) + Math.max(...hits.map((h) => h[k]))) / 2);
}

// Up to 40 points of a picture that lie well inside an area of one color. White paper is not gray.
const areasOf = (p, png, color) => p.evaluate(async ([url, color]) => {
  const image = await createImageBitmap(await (await fetch(url)).blob()), { width, height } = image, found = [];
  const context = new OffscreenCanvas(width, height).getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  const seen = (x, y) => {
    const [r, g, b] = data.subarray(4 * (y * width + x));
    return r > b + 40 ? "orange" : b > r + 40 ? "blue" : g < 215 ? "gray" : "";
  };
  for (let y = 4; y < height - 4; y += 4) for (let x = 4; x < width - 4; x += 4)
    if ([[0, 0], [-4, -4], [4, -4], [-4, 4], [4, 4]].every(([a, b]) => seen(x + a, y + b) === color)) found.push([x, y]);
  return found.filter((_, i) => i % Math.ceil(found.length / 40) === 0);
}, ["data:image/png;base64," + png.toString("base64"), color]);

// The size of the one selected part is in the inspector and at the edges of the part, and goes with the selection.
async function studioPartSize() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    await p.goto(root + "studio/?sample=openhand-prosthetic");
    await ready(p);
    const chip = p.locator(".studio-list-scroll").getByText("LQFP 64", { exact: false }).first();
    const size = p.getByRole("group", { name: "Size in mm" }), lines = p.locator(".studio-size-lines"), labels = lines.locator("g[data-seen] text");
    assert.equal(await lines.getAttribute("data-on"), null);
    await chip.click();
    // The board stands at an angle in the file. The chip is measured along its own edges.
    assert.equal((await size.innerText()).replace(/\s+/g, " "), "L 12 W 12 H 1.5 mm");
    await p.locator(".studio-size-lines[data-on] g[data-seen]").first().waitFor({ state: "attached" });
    await p.waitForTimeout(800);
    const shown = await labels.evaluateAll(all => all.map(label => [label.textContent, label.getBoundingClientRect().toJSON()]));
    assert.ok(shown.length >= 2 && shown.every(([text]) => ["L 12 mm", "W 12 mm", "H 1.5 mm"].includes(text)), JSON.stringify(shown));
    const stage = await p.locator(".studio-stage").boundingBox();
    shown.forEach(([text, a], i) => {
      assert.ok(a.left >= stage.x && a.right <= stage.x + stage.width && a.top >= stage.y && a.bottom <= stage.y + stage.height, text + " is outside the view");
      shown.slice(i + 1).forEach(([other, b]) => assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${text} covers ${other}`));
    });
    await chip.click();
    await size.waitFor({ state: "detached" });
    assert.equal(await lines.getAttribute("data-on"), null, "the lines go with the selection");
    console.log("the selected part shows its own size in the inspector and on the model");
  } finally { await browser.close(); }
}

// A part that was reshaped and moved is orange where its surface changed and blue elsewhere, and each color leads to its own change.
async function studioTwoColors() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    const { changes } = JSON.parse(await readFile(new URL("../public/samples/gantry-review/report.json", import.meta.url), "utf8"));
    const [reshaped, moved] = ["geometry_modified", "position_modified"].map((category) => changes.findIndex((c) => c.category === category));
    // Two plates have the same new hole, and one of them also moved.
    for (const [color, status, row] of [["orange", "Reshaped · Moved", reshaped], ["blue", "Moved · Reshaped elsewhere", moved], ["gray", "Unchanged here · Reshaped elsewhere", reshaped]]) {
      await p.goto(`${root}studio/?sample=gantry-review&sel=c:${reshaped}&isolate=1`);
      await p.locator(".studio-inspector-title").waitFor();
      await p.waitForTimeout(800);
      const stage = await p.locator(".studio-stage canvas").boundingBox(), tip = p.locator(".studio-hover-tip-status");
      let found = false;
      for (const [x, y] of await areasOf(p, await p.screenshot({ clip: stage }), color)) {
        await p.mouse.move(stage.x + x, stage.y + y);
        await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        found = await tip.count() && (await tip.textContent()) === status;
        if (!found) continue;
        await p.mouse.click(stage.x + x, stage.y + y);
        break;
      }
      assert.ok(found, `no ${color} surface says "${status}"`);
      await p.waitForTimeout(300);
      // A click on the selected change clears the selection.
      assert.deepEqual(new URL(await linkOf(p)).searchParams.getAll("sel"), row === reshaped ? [] : [`c:${row}`], color);
    }
    console.log("Studio colors a reshaped and moved part by surface, and each color selects its own change");
  } finally { await browser.close(); }
}

// Shift-click adds to the selection in the lists and in the model. Hide, Isolate, Approve and links then apply to all of it.
async function studioSelectSeveral() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    const cube = (name, [x, y, z], r) => {
      const vs = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const faces = [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[4,1,5,8]];
      return `o ${name}\n` + vs.map(([a, b, c]) => `v ${x + a * r} ${y + b * r} ${z + c * r}\n`).join("") +
        faces.map((f) => "f " + f.map((i) => i - 9).join(" ") + "\n").join("");
    };
    const housing = cube("housing", [0, 0, 0], 6);
    await p.goto(root + "studio/");
    await compareFiles(p, [textFile("before.obj", housing),
      textFile("after.obj", housing + cube("left", [10, -14.5, 0], 2) + cube("right", [-10, 14.5, 0], 3))]);
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const row = (name) => p.locator(".studio-list-row").filter({ hasText: name }).filter({ hasText: "Added" });
    const title = (text) => p.locator(".studio-inspector-title").filter({ hasText: text }).waitFor();
    const shift = { modifiers: ["Shift"] };
    const pressed = async (...names) => assert.deepEqual((await p.locator('.studio-list-row[aria-pressed="true"] .studio-row-name').allInnerTexts()).sort(), names);

    // The camera looks at the middle of what is selected, from as near as shows it all.
    const camera = async () => {
      const url = new URL(await linkOf(p));
      const cam = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get("cam").split(",").map(Number);
      return { target: cam.slice(3), distance: Math.hypot(...cam.slice(0, 3).map((n, k) => n - cam[k + 3])) };
    };
    const looksAt = async (x, y) => {
      const { target, distance } = await camera();
      assert.ok(Math.hypot(target[0] - x, target[1] - y, target[2]) < 0.2, `the camera looks at ${target}, not at ${x}, ${y}`);
      return distance;
    };
    await row("Left").click();
    const near = await looksAt(10, -14.5);
    await row("Right").click(shift);
    await title(/^2 selected$/);
    await pressed("Left", "Right");
    assert.ok(await looksAt(-0.5, 0.5) > near * 1.2, "both fit");
    await row("Right").click(shift);
    assert.ok(Math.abs(await looksAt(10, -14.5) - near) < near * 0.05, "one part is near again");
    await row("Left").click();
    assert.ok((await camera()).distance > near * 1.2, "the whole model is back when nothing is selected");
    await row("Left").click();
    await row("Right").click(shift);
    assert.equal(await p.evaluate(() => getSelection().toString()), "", "Shift-click marks no text");
    await btn("Approve").click();
    assert.equal(await p.locator('.studio-decision-mark[data-state="accepted"]').count(), 2);
    await btn("Approve").click();
    assert.equal(await p.locator(".studio-decision-mark").count(), 0, "approving again takes both back");

    await p.keyboard.press("r");
    await p.waitForTimeout(500);
    const stage = await p.locator(".studio-stage canvas").boundingBox();
    const middle = { position: { x: stage.width / 2, y: stage.height / 2 }, force: true, ...shift };
    await p.locator(".studio-stage canvas").click(middle);
    await title(/^3 selected$/);
    await p.locator(".studio-stage canvas").click({ ...middle, position: { x: 30, y: stage.height / 2 } });
    await title(/^3 selected$/); // beside the model
    await p.locator(".studio-stage canvas").click(middle);
    await title(/^2 selected$/);
    await row("Left").click(shift);
    await title(/^Right$/);
    await row("Left").click(shift);

    await p.keyboard.press("h");
    for (const name of ["left", "right"]) await p.getByRole("button", { name: `Unhide ${name}` }).first().waitFor();
    assert.equal(await p.locator(".studio-inspector").count(), 0);
    await p.keyboard.press("Escape");

    await p.goto(root + "studio/?sample=gantry-review&sel=c:0&sel=c:1&isolate=1");
    await title(/^2 selected$/);
    await btn("Isolate").and(p.locator('[aria-pressed="true"]')).waitFor();
    // Each line of a drawing keeps its own color.
    const drawn = (name, shape, x) => textFile(name, ["0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "100", "21", "0",
      "0", shape, "8", "0", "10", x, "20", "30", "40", "10", ...(shape === "ARC" ? ["50", "0", "51", "180"] : []), "0", "ENDSEC", "0", "EOF"].join("\n"));
    await p.goto(root + "studio/");
    await compareFiles(p, [drawn("old.dxf", "CIRCLE", "20"), drawn("new.dxf", "ARC", "70")]);
    const lines = p.locator(".studio-list-row");
    await lines.filter({ hasText: "Removed" }).click();
    await lines.filter({ hasText: "Added" }).click(shift);
    await title(/^2 selected$/);
    await p.waitForTimeout(800);
    const png = await p.locator(".studio-stage").screenshot();
    const counts = await p.evaluate(async (src) => {
      const image = await createImageBitmap(await (await fetch(src)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let red = 0, green = 0;
      for (let k = 0; k < data.length; k += 4) {
        if (data[k] > data[k + 1] + 60) red++;
        if (data[k + 1] > data[k] + 40) green++;
      }
      return { red, green };
    }, "data:image/png;base64," + png.toString("base64"));
    assert.ok(counts.red > 100 && counts.green > 100, JSON.stringify(counts));
    console.log("Studio selects several parts with Shift-click, and hides, isolates, approves and links them together");
  } finally { await browser.close(); }
}

async function studioChangeGroups() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    const box = (name, x, size = 5) => {
      const vs = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const faces = [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[4,1,5,8]];
      return `o ${name}\n` + vs.map(([a, b, c]) => `v ${x + a * size} ${b * size} ${c * size}\n`).join("") +
        faces.map((f) => "f " + f.map((i) => i - 9).join(" ") + "\n").join("");
    };
    const before = textFile("before.obj", box("housing", 0) + box("bracket", 20));
    const after = textFile("after.obj", box("housing", 0) + box("cover", -20, 3) + box("clip", -40, 2));
    const trigger = p.getByRole("button", { name: "Filter changes by category" });
    const group = (name) => p.getByRole("checkbox", { name: new RegExp(`^${name}`) });
    const rows = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row");
    const title = p.locator(".studio-inspector-title");
    // Whether the canvas has the red of a removed part, which has as much blue as green. Orange has more green.
    const red = async (shown, step) => {
      for (let i = 0; ; i++) {
        const png = await p.locator(".studio-stage").screenshot();
        const pixels = await p.evaluate(async (data) => {
          const image = await createImageBitmap(await (await fetch(data)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
          context.drawImage(image, 0, 0);
          const { data: rgba } = context.getImageData(0, 0, image.width, image.height);
          let count = 0;
          for (let k = 0; k < rgba.length; k += 4) if (rgba[k] > 90 && rgba[k] > 2.5 * rgba[k + 1] && rgba[k] > 2.5 * rgba[k + 2] && rgba[k + 1] < rgba[k + 2] + 20) count++;
          return count;
        }, "data:image/png;base64," + png.toString("base64"));
        if (shown ? pixels > 500 : pixels === 0) return;
        assert.ok(i < 20, `${step}: ${pixels} red pixels`);
        await p.waitForTimeout(150);
      }
    };

    await p.goto(root + "studio/");
    await compareFiles(p, [before, after]);
    await red(true, "before");
    assert.equal(await rows.count(), 6, "each part has a row for itself and one for its quantity");
    await rows.filter({ hasText: "Removed" }).click();
    await trigger.click();
    await group("Removed").click();
    assert.equal(await group("All changes").getAttribute("aria-checked"), "mixed");
    assert.equal(await group("Added").getAttribute("aria-checked"), "true", "the menu stays open for the next group");
    assert.equal(await title.count(), 0, "what left the view does not stay selected");
    await p.keyboard.press("Escape");
    assert.equal(await rows.count(), 5);
    await p.locator(".studio-review-progress").getByText("0 of 6").waitFor();
    for (const mode of ["Overlay", "Standard"]) {
      await p.getByRole("button", { name: mode, exact: true }).click();
      await red(false, mode);
    }
    await p.keyboard.press("l");
    await red(false, "side by side");
    await p.keyboard.press("l");
    assert.match(await linkOf(p), /[#&]without=removed(&|$)/);
    // A comparison that fails leaves the groups as they were.
    const label = await trigger.getAttribute("data-tip");
    await chooseFiles(p, [before, textFile("broken.obj", "invalid model")]);
    await picker(p).locator(".studio-error-line").waitFor();
    await picker(p).getByRole("button", { name: "Close modal" }).click();
    assert.notEqual(label, "All changes");
    assert.equal(await trigger.getAttribute("data-tip"), label);
    assert.equal(await rows.count(), 5);

    // The boxes of the rows select several, and leave out what is ticked already.
    for (const name of ["Cover", "Clip"]) await p.getByRole("checkbox", { name: `Select ${name}`, exact: true }).first().click();
    await title.filter({ hasText: /^2 selected$/ }).waitFor();
    await p.getByRole("checkbox", { name: "Select Clip", exact: true }).first().click();
    await title.filter({ hasText: /^Cover$/ }).waitFor();
    await p.keyboard.press("Escape");

    // A part of a hidden group shows while it is selected.
    await p.getByRole("tab", { name: /^All parts/ }).click();
    const part = p.locator(".studio-list-row-wrap").filter({ hasText: "Bracket" });
    await part.filter({ hasText: "Hidden" }).waitFor();
    await part.getByRole("checkbox").click();
    await red(true, "selected");
    assert.equal(await part.getByRole("checkbox").getAttribute("aria-checked"), "true");
    await p.keyboard.press("Escape");
    await red(false, "cleared");
    await p.getByRole("tab", { name: /^Changes/ }).click();

    await p.getByRole("button", { name: /Collapse inspector/ }).first().click();
    await p.getByRole("button", { name: "Removed hidden · Show" }).click();
    await red(true, "all shown");
    await p.getByRole("button", { name: /^Open inspector/ }).click();
    assert.doesNotMatch(await linkOf(p), /without=/);
    await onlyGroup(p, "Added");
    assert.equal(await trigger.getAttribute("data-tip"), "Added");
    await red(false, "only added");
    await compareFiles(p, [before, after]);
    assert.equal(await trigger.getAttribute("data-tip"), "All changes", "each comparison starts with everything shown");

    // One part can be in several groups, such as a removed screw whose quantity changed too. Its color decides.
    await p.goto(root + "studio/?sample=voron-tap-r6-r8&without=removed,nonsense");
    await trigger.and(p.locator('[data-tip="7 of 8 groups"]')).waitFor();
    await red(false, "a link");
    const fits = () => p.evaluate(() => {
      const [stage, bar, last] = [".studio-viewport-area", ".studio-bottom-bar", ".studio-bottom-bar > :last-child"].map((s) => document.querySelector(s).getBoundingClientRect());
      return bar.left >= stage.left && bar.right <= stage.right && last.right <= bar.right;
    });
    for (const width of [1100, 901, 700]) {
      await p.setViewportSize({ width, height: 800 });
      assert.ok(await fits(), `the bar fits at ${width}px`);
    }

    // On a phone two fingers pan, and the bar has no button for it.
    const phone = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    phone.setDefaultTimeout(30000);
    await phone.goto(root + "studio/?sample=gantry-review");
    await phone.locator(".studio-stage canvas").waitFor();
    assert.equal(await phone.getByRole("button", { name: "Pan", exact: true }).count(), 0);
    const touch = await phone.context().newCDPSession(phone);
    const drag = async (...fingers) => {
      const send = (type, x) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : fingers.map((at, id) => ({ x: at + x, y: 380, id })) });
      await send("touchStart", 0);
      for (let x = 10; x <= 60; x += 10) await send("touchMove", x);
      await send("touchEnd");
      await phone.waitForTimeout(600);
      return new URL(await linkOf(phone)).searchParams.get("cam").split(",").slice(3).map(Number);
    };
    const turned = await drag(150), panned = await drag(130, 210);
    assert.ok(Math.hypot(...turned.map((n, i) => n - panned[i])) > 1, `two fingers pan: ${turned} to ${panned}`);
    console.log("Studio shows the chosen groups in the list and in every view, keeps them in a link, and selects parts with their boxes");
  } finally { await browser.close(); }
}

async function studioRowDrag() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    const list = p.locator(".studio-list-scroll"), rows = list.locator("[data-rows]");
    const on = () => rows.evaluateAll((all) => all.flatMap((row, i) => row.querySelector(".studio-row-tick").ariaChecked === "true" ? [i] : []));
    const middle = async (row, tick) => {
      const box = await row.boundingBox();
      return [box.x + (tick ? 12 : 120), box.y + box.height / 2];
    };
    const drag = async (from, to, { tick = false, up = true } = {}) => {
      await p.mouse.move(...await middle(rows.nth(from), tick));
      await p.mouse.down();
      for (const row of [to].flat()) await p.mouse.move(...await middle(rows.nth(row), tick), { steps: 5 });
      if (up) await p.mouse.up();
    };
    await p.goto(root + "studio/?sample=voron-tap-r6-r8");
    await rows.first().waitFor();
    await drag(1, 4);
    assert.deepEqual(await on(), [1, 2, 3, 4], "down");
    await p.locator(".studio-inspector-title").filter({ hasText: /^4 selected$/ }).waitFor();
    await drag(7, 6);
    assert.deepEqual(await on(), [1, 2, 3, 4, 6, 7], "up, added to the rest");
    await drag(2, 3, { tick: true });
    assert.deepEqual(await on(), [1, 4, 6, 7], "from a box that is on, it takes out");
    await drag(2, [5, 3]);
    assert.deepEqual(await on(), [1, 2, 3, 4, 6, 7], "back over a row leaves it as it was");
    await drag(5, [6, 5]);
    assert.ok((await on()).includes(5), "the end of a drag on its first row is not a click");
    await rows.nth(0).locator(".studio-list-row, .studio-group-main-btn").click();
    assert.deepEqual(await on(), [0], "a click selects one");
    await p.keyboard.press("Enter");
    assert.deepEqual(await on(), [], "the keyboard still works after a drag");

    // The list scrolls at its end, and the details wait until the drag is over.
    await drag(2, 5, { up: false });
    assert.equal(await p.locator(".studio-inspector").count(), 0);
    const box = await list.boundingBox();
    await p.mouse.move(box.x + 120, box.y + box.height + 20, { steps: 3 });
    await p.waitForFunction(() => document.querySelector(".studio-list-scroll").scrollTop > 200);
    await p.mouse.up();
    await p.locator(".studio-inspector").waitFor();
    const run = await on();
    assert.ok(run.length > 10 && run[0] === 2 && run.at(-1) - run[0] === run.length - 1, `one run of rows: ${run}`);
    await p.waitForFunction((i) => { // the last row stays in the list
      const row = document.querySelectorAll(".studio-list-scroll [data-rows]")[i], a = row.getBoundingClientRect();
      const b = row.closest(".studio-list-scroll").getBoundingClientRect();
      return a.top >= b.top && a.bottom <= b.bottom + 1;
    }, run.at(-1), { timeout: 5000 });
    await p.keyboard.press("Escape");
    await p.getByRole("tab", { name: /^All parts/ }).click();
    await rows.first().waitFor();
    await drag(0, 2);
    assert.deepEqual(await on(), [0, 1, 2], "all parts");

    // A finger selects along the boxes and scrolls the names.
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    phone.setDefaultTimeout(30000);
    await phone.goto(root + "studio/?sample=voron-tap-r6-r8");
    await phone.locator(".studio-topbar").waitFor();
    if (!await phone.locator(".studio-cat-trigger").isVisible()) await phone.getByRole("button", { name: /^Open inspector/ }).tap();
    const ticks = phone.locator(".studio-list-scroll .studio-row-tick");
    await ticks.first().waitFor();
    await phone.waitForTimeout(500);
    const touch = await phone.context().newCDPSession(phone);
    const swipe = async (x, from, to) => {
      const send = (type, y) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
      await send("touchStart", from);
      for (let i = 1; i <= 8; i++) await send("touchMove", from + (to - from) * i / 8);
      await send("touchEnd");
    };
    const [first, last] = [await ticks.nth(1).boundingBox(), await ticks.nth(3).boundingBox()];
    await swipe(first.x + 10, first.y + 20, last.y + 20);
    await phone.locator(".studio-inspector-title").filter({ hasText: /^3 selected$/ }).waitFor();
    await swipe(first.x + 150, last.y, first.y - 60);
    await phone.waitForFunction(() => document.querySelector(".studio-list-scroll").scrollTop > 40);
    assert.equal(await phone.locator(".studio-inspector-title").textContent(), "3 selected");
    await phone.close();

    // A part that was reshaped and moved shows until both groups are hidden, in the colors of the groups left.
    const colors = async () => {
      const png = await p.locator(".studio-stage").screenshot();
      return p.evaluate(async (src) => {
        const image = await createImageBitmap(await (await fetch(src)).blob());
        const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        let orange = 0, blue = 0;
        for (let k = 0; k < data.length; k += 4) {
          if (data[k] > 1.5 * data[k + 1] && data[k + 1] > 1.5 * data[k + 2]) orange++;
          if (data[k + 2] > 1.4 * data[k + 1] && data[k + 1] > data[k]) blue++;
        }
        return { orange, blue };
      }, "data:image/png;base64," + png.toString("base64"));
    };
    const shown = async (without) => {
      await p.goto(root + `studio/?sample=gantry-review${without ? `&without=${without}` : ""}`);
      await rows.first().waitFor();
      await p.waitForTimeout(1500);
      return colors();
    };
    const all = await shown(""), unmoved = await shown("position_modified"), unshaped = await shown("geometry_modified");
    const none = await shown("position_modified,geometry_modified");
    assert.ok(all.orange > 50 && all.blue > 50);
    assert.ok(unmoved.orange > 50 && unmoved.blue < all.blue / 20, "without Moved the reshaped surface stays");
    assert.ok(unshaped.blue > 50 && unshaped.orange < all.orange / 20, "without Reshaped the move stays");
    assert.ok(none.blue < all.blue / 20 && none.orange < all.orange / 20);
    console.log("a drag selects rows with a mouse or a finger, and a part with two colors goes only with both");
  } finally { await browser.close(); }
}
