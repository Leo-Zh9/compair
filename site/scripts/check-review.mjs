import { checkDocs } from "./check-docs.mjs";
import { checkDialog } from "./check-dialog.mjs";
import { checkResponsive } from "./check-responsive.mjs";
import { checkCompactSplit } from "./check-compact-split.mjs";
import { checkReviewEntry } from "./check-review-entry.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { SITE_NAME, SITE_TITLE, SOURCE_URL } from "../src/lib/site.ts";

const fixture = (name) => fileURLToPath(new URL("../public/examples/" + name, import.meta.url));
// Every accepted suffix is discoverable on the homepage, without claiming native CAD support.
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
    const expected = [".step", ".stp", ".iges", ".igs", ".brep", ".stl", ".obj", ".3mf", ".glb", ".gltf", ".dae", ".urdf", ".xacro", ".dxf"];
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
        const contrast = await p.evaluate(() => {
          const rgb = value => value.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(Number);
          const luminance = value => rgb(value).map(c => c / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
          return [[".pitch-proof", ".home"], [".assembly-title", ".assembly"], [".format-suffixes", ".home"], [".assembly figcaption small", ".assembly"]].map(([ink, surface]) => {
            const a = luminance(getComputedStyle(document.querySelector(ink)).color);
            const b = luminance(getComputedStyle(document.querySelector(surface)).backgroundColor);
            return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
          });
        });
        assert.ok(contrast.every(ratio => ratio >= 4.5), `${theme} proof and sample credit text contrast: ${contrast}`);
        if (width === 320) assert.ok(await p.locator(".pitch-links .home-btn").evaluateAll(buttons => {
          const boxes = buttons.map(button => button.getBoundingClientRect());
          return boxes.length === 2 && boxes.every(box => box.height >= 40) && boxes[0].top === boxes[1].top;
        }), `${theme} 320px actions fit on one row without reducing height`);
        assert.ok(await section.evaluate(el => {
          const frame = el.getBoundingClientRect();
          const strip = el.querySelector(".format-suffixes");
          const rows = [...strip.querySelectorAll("ul:not([aria-hidden]) li")].map(item => item.getBoundingClientRect());
          return frame.left >= 0 && frame.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1 &&
            rows.length === 14 && rows.every(row => row.width > 0 && row.top === rows[0].top) &&
            parseFloat(getComputedStyle(strip).fontSize) >= 14 && getComputedStyle(strip).overflowX === "auto";
        }), `${theme} all suffixes share a readable scrollable row at ${width}px`);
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
    console.log("all 14 format extensions visible in both themes, with local format details");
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
    assert.equal(await p.getByRole("region", { name: "Supported formats" }).getByRole("listitem").count(), 14, "the copy is hidden from screen readers");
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
      await p.locator(".file-dialog").waitFor();
      const accepted = await p.locator("input[type=file]").evaluateAll((all) => all.map((field) => field.accept));
      assert.equal(accepted.length, 2);
      for (const accept of accepted) assert.equal(accept.split(",").includes(".step"), !touch);
      if (touch) assert.deepEqual(accepted, ["", ""]);
      await p.locator("input[type=file]").first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("a") });
      await p.getByText("notes.txt is unsupported.").waitFor();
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
    for (const name of ["left_shoulder.urdf", "right_shoulder.urdf", "gripper_with_camera.urdf"]) for (const side of ["old", "new"]) link.append(side, name);
    await p.goto(root + "compare/?preview=1#" + link);
    await p.locator(".pr-preview .change").first().waitFor();
    for (const [width, height] of [[320, 640], [390, 660], [660, 390], [1024, 768], [1440, 900]]) {
      await p.setViewportSize({ width, height });
      const right = (part) => p.locator(part).evaluate((el) => el.getBoundingClientRect().right);
      const [names, menu, stage] = [await right(".preview-files"), await right(".mode-select"), await right(".stage")];
      assert.ok(names < menu && menu <= stage + 0.5 && stage <= width, `${width}: names end at ${names}, menu at ${menu}, stage at ${stage}`);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "preview overflow " + width);
    }
    await p.setViewportSize({ width: 390, height: 660 });
    await p.locator(".preview-files button").last().click();
    await p.locator(".report-title h2").filter({ hasText: "gripper_with_camera.urdf" }).waitFor();
    console.log("the names of the changed files fit on a phone");
  } finally {
    await browser.close();
  }
}
// The CAD kernel never ends on some damaged BREP files. This worker stays silent in the same way.
async function endlessBrep() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [type, progress, message] of [
      ["brep", "Reading the new revision…", "The BREP files could not be read in time. One of them may be damaged. Export it again."],
      ["brep", "Comparing revisions…", "Comparison timed out. Try a smaller model."],
      ["step", "Reading the new revision…", "Comparison timed out. Try a smaller model."],
    ]) {
      const p = await browser.newPage();
      p.setDefaultTimeout(18000);
      await p.clock.install();
      await p.route("**/parse-worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: `self.onmessage=()=>self.postMessage({progress:${JSON.stringify(progress)}})` }));
      await p.goto(root + "compare/?files=1");
      for (const i of [0, 1]) await p.locator("input[type=file]").nth(i).setInputFiles({ name: `part-${i}.${type}`, mimeType: "text/plain", buffer: Buffer.from("a") });
      await p.getByRole("button", { name: "Compare in this browser" }).click();
      await p.getByText(progress).waitFor();
      await p.clock.fastForward(115_000);
      await p.waitForTimeout(300);
      assert.equal(await p.getByText("Could not compare.").count(), 0, "it stops too early");
      await p.clock.fastForward(6000);
      await p.getByText("Could not compare. " + message).waitFor();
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
    await p.goto(root + "compare/?sample=jubilee-groovemount");
    return { p, sentence: p.locator(".viewport [role=status]"), canvas: p.locator(".viewport canvas") };
  };
  try {
    for (const fault of ["refused", "throws"]) {
      const { p, sentence, canvas } = await open(fault);
      await sentence.filter({ hasText: "3D view is not available" }).waitFor();
      await p.locator(".change").first().waitFor();
      // Another mode tries again, and so does another sample.
      const requests = await p.evaluate(() => window.requests);
      await p.getByLabel("Comparison mode").selectOption("overlay");
      await p.waitForFunction((n) => window.requests > n, requests);
      await sentence.waitFor();
      await canvas.waitFor({ state: "detached" });
      await p.evaluate(() => { window.fault = ""; });
      if (fault === "refused") await p.getByLabel("Comparison mode").selectOption("wipe");
      else await p.getByRole("button", { name: "Stealthburner", exact: true }).click();
      await canvas.waitFor();
      await sentence.waitFor({ state: "detached" });
      await p.waitForTimeout(500);
      assert.equal(await sentence.count(), 0);
      await p.close();
    }
    // A fault of our own is not the browser's, whatever its text.
    const { p } = await open("other");
    await p.getByText(/page couldn.t load/i).waitFor();
    assert.equal(await p.getByText("3D view is not available").count(), 0);
    console.log("a refused 3D view is tried again, and other faults show");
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
      const selected = p.locator(".change[aria-pressed=true]");
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(500); // a sample can open with its change selected
      if (!await selected.count()) await p.locator(".change").first().click();
      await selected.waitFor();
      const sentence = p.locator(".viewport [role=status]");
      assert.equal((await sentence.innerText()).trim(), "3D view is not available in this browser. The change list still works.");
      await p.locator(".review-state select").selectOption("investigate");
      await btn("Filter").click();
      await p.getByLabel("Review status").selectOption("investigate");
      assert.equal(await p.locator(".change").count(), 1);
      await btn("Hide filters").click();
      assert.equal(await p.locator(".change").count(), 1);
      await btn("Filter (active)").click();
      assert.equal(await p.getByLabel("Review status").inputValue(), "investigate");
      await btn("Reset filters").click();
      await btn("Hide filters").click();
      for (const name of tabs) {
        await p.getByRole("tab", { name, exact: true }).click();
        assert.ok((await p.locator("[role=tabpanel]").innerText()).trim());
      }
      for (const name of ["Save Markdown ↓", "Save JSON ↓"]) {
        const saved = p.waitForEvent("download");
        await btn(name).click();
        assert.match(readFileSync(await (await saved).path(), "utf8"), /investigate/);
      }
    };
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await review(["Parts", "BOM", "Report"]);
    await btn("Jubilee").click();
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await review(["Parts", "BOM", "Report"]);
    await p.getByRole("button", { name: /Compare files/ }).click();
    for (const [i, name] of ["arm-v1.urdf", "arm-v2.urdf"].entries()) await p.locator("input[type=file]").nth(i).setInputFiles(fixture(name));
    await btn("Compare in this browser").click();
    await p.locator(".file-dialog").waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await review(["Parts", "Report"]);
    // The place of the view holds one sentence, also when every part is hidden.
    await p.getByRole("button", { name: /Compare files/ }).click();
    for (const [i, height] of [1, 2].entries()) await p.locator("input[type=file]").nth(i).setInputFiles({
      name: `tip-${i}.obj`, mimeType: "text/plain", buffer: Buffer.from(`o tip\nv 0 0 0\nv 9 0 0\nv 0 9 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\no foot\nv 50 0 0\nv 59 0 0\nv 50 9 0\nv 50 0 3\nf 5 7 6\nf 5 6 8\nf 6 7 8\nf 7 5 8\n`) });
    await btn("Compare in this browser").click();
    await p.locator(".file-dialog").waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    // Own files open selected. Without a view there is nothing to go closer to, so a click clears.
    await p.locator(".change[aria-pressed=true]").click();
    assert.equal(await p.locator(".change[aria-pressed=true]").count(), 0);
    await p.locator(".change").first().click();
    await btn("Hide").click();
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    await btn("Hide matches").click();
    await p.getByText("Hidden (2)").waitFor({ state: "attached" });
    await btn("Show all").waitFor();
    assert.equal(await p.getByText("All parts hidden").count(), 0);
    assert.equal(await p.locator(".viewport [role=status]").count(), 1);
    // A pull request preview downloads both revisions from GitHub.
    const [old, next] = ["a", "b"].map((c) => c.repeat(40));
    await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(fixture(route.request().url().includes(old) ? "arm-v1.urdf" : "arm-v2.urdf")),
    }));
    await p.goto(root + "compare/?preview=1#" + new URLSearchParams({ repo: "owner/robot", pr: "1", run: "2", base: old, head: next,
      unit: "mm", t: "0.15", index: "0", old: "arm.urdf", new: "arm.urdf" }));
    await p.locator(".pr-preview").waitFor();
    await review(["Parts", "Report"]);
    // Studio has no view either, and says what still works.
    await p.goto(root + "studio/?sample=jubilee-groovemount");
    await p.getByText("The change list and report download still work.").waitFor();
    assert.equal(await p.locator(".studio-result-origin").innerText(), "Prepared sample result from an exact STEP comparison.");
    await p.locator(".studio-list-row").first().click();
    await btn("Flag").click();
    await btn("Share link").click();
    for (const name of ["Save Markdown", "Save JSON"]) {
      const saved = p.waitForEvent("download");
      await btn(name).click();
      assert.match(readFileSync(await (await saved).path(), "utf8"), /investigate/);
    }
    assert.deepEqual(errors, []);
    console.log("the review works without WebGL");
  } finally {
    await browser.close();
  }
}
// Decisions and flags that were saved under the earlier name are still there, and a cleared one stays cleared.
async function earlierSaves() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    p.setDefaultTimeout(18000);
    const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
    const verdict = p.locator(".review-state select");
    const select = async () => {
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(500);
      if (!await p.locator(".change[aria-pressed=true]").count()) await p.locator(".change").first().click();
    };
    const sample = async () => {
      await p.goto(root + "compare/?sample=voron-tap-r6-r8");
      await select();
    };
    const compare = async (...heights) => {
      await p.goto(root + "compare/");
      await p.getByRole("button", { name: /Compare files/ }).click();
      for (const [i, height] of heights.entries()) await p.locator("input[type=file]").nth(i).setInputFiles({ name: "tip.obj", mimeType: "text/plain",
        buffer: Buffer.from(`o tip\nv 0 0 0\nv 9 0 0\nv 0 9 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n`) });
      await p.getByRole("button", { name: "Compare in this browser", exact: true }).click();
      await p.locator(".file-dialog").waitFor({ state: "hidden" });
      await p.getByRole("tab", { name: "Changes", exact: true }).click();
      await select();
    };
    await sample();
    await verdict.selectOption("investigate");
    await compare(1, 2);
    await verdict.selectOption("investigate");
    const moved = await p.evaluate(() => Object.keys(localStorage).filter((key) => /^compair:(sample|local|check):/.test(key)).map((key) => {
      localStorage.setItem(key.replace("compair:", "datum:"), localStorage.getItem(key));
      localStorage.removeItem(key);
      return key.split(":")[1];
    }).sort());
    assert.deepEqual(moved, ["check", "local", "sample"]);
    await compare(2, 3);
    await p.getByText("1 flagged on the prior revision").waitFor();
    await compare(1, 2);
    assert.equal(await verdict.inputValue(), "investigate");
    await verdict.selectOption("");
    await compare(1, 2);
    assert.equal(await verdict.inputValue(), "");
    await sample();
    assert.equal(await verdict.inputValue(), "investigate");
    console.log("reviews saved under the earlier name are still there");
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
  // A plate, 200 x 100, with one hole that grows
  const plate = (radius) => ["0", "SECTION", "2", "ENTITIES",
    "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "200", "20", "0", "10", "200", "20", "100", "10", "0", "20", "100",
    "0", "CIRCLE", "5", "B", "8", "0", "10", "50", "20", "50", "40", radius, "0", "ENDSEC", "0", "EOF"].join("\n");
  const [old, next] = ["a", "b"].map((c) => c.repeat(40));
  try {
    for (const deviceScaleFactor of [1, 2]) {
      // Give the fitted plate room vertically after a downward drag and zoom.
      // The width check still exercises the full-width review viewport.
      const p = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor, reducedMotion: "reduce",
        permissions: ["clipboard-write", "clipboard-read"] });
      p.setDefaultTimeout(18000);
      const btn = (name) => p.getByRole("button", { name, exact: true });
      await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
        headers: { "access-control-allow-origin": "*" }, body: plate(route.request().url().includes(old) ? 10 : 15) }));
      const canvas = p.locator(".viewport canvas");
      const link = async () => {
        await p.waitForTimeout(300);
        await p.locator(".copy-view").click();
        return p.evaluate(() => navigator.clipboard.readText());
      };
      const camera = async (id = "wipe", flat = true) => {
        const url = new URL(await link());
        const cam = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get(id + "Cam").split(",").map(Number);
        const [x, y, distance] = cam.slice(0, 3).map((v, i) => v - cam[i + 3]);
        assert.equal(Math.hypot(x, y) < 0.001 * distance, flat, "from straight above");
        return { distance, target: cam.slice(3, 5) };
      };
      // Where the plate is on the page, and the least width of its lines, both in CSS pixels
      const drawn = async (view = canvas) => {
        await p.waitForTimeout(300);
        const place = await view.boundingBox();
        const found = await p.evaluate(async ([png, scale]) => {
          const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
          const c = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
          c.drawImage(image, 0, 0);
          const { data, width, height } = c.getImageData(0, 0, image.width, image.height);
          const ink = (x, y) => data[4 * (y * width + x) + 1] / 160; // the green of the lines
          let [left, top, right, bottom] = [width, height, 0, 0];
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (ink(x, y) > 0.3) {
            [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
          }
          let line = Infinity; // the lower side of the plate
          for (let x = left + 9; x < right - 9; x++) {
            let sum = 0;
            for (let y = bottom - 5; y < Math.min(height, bottom + 4); y++) sum += ink(x, y);
            line = Math.min(line, sum);
          }
          return [left, top, right, bottom, line].map((v) => v / scale);
        }, [(await view.screenshot()).toString("base64"), deviceScaleFactor]);
        const [left, top, right, bottom, line] = found;
        return { left: place.x + left, top: place.y + top, right: place.x + right, bottom: place.y + bottom, line, place };
      };
      const near = (a, b, by = 2) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
      const url = root + "compare/?preview=1#" + new URLSearchParams({ repo: "owner/plate", pr: "1", run: "2", base: old, head: next,
        unit: "mm", t: "0.15", index: "0", old: "plate.dxf", new: "plate.dxf" });
      await p.goto(url);
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(700);
      if (await btn("Clear selection").count()) await btn("Clear selection").click();
      await p.getByLabel("Comparison mode").selectOption("wipe");
      await btn("Fit").click();
      const start = await drawn(), whole = await camera();
      assert.ok(start.line >= 1, "a line is " + start.line + " pixels wide");
      near(start.right - start.left, start.place.width / 1.06, 4);
      near((start.right - start.left) / (start.bottom - start.top), 2, 0.05);

      // A drag moves it and turns nothing. The wheel keeps what is under the pointer.
      await p.mouse.move(start.left + 60, start.bottom + 30);
      await p.mouse.down();
      await p.mouse.move(start.left + 130, start.bottom + 70, { steps: 5 });
      await p.mouse.up();
      await p.waitForTimeout(700);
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
      const zoomedCamera = await camera();
      assert.ok(zoomedCamera.distance < 0.9 * whole.distance);
      const expectedBottom = moved.top + (moved.bottom - moved.top) * whole.distance / zoomedCamera.distance;
      assert.ok(expectedBottom < zoomed.place.y + zoomed.place.height - 5, "the lower side stays visible for measuring line width");
      near(zoomed.bottom, expectedBottom, 5);
      assert.ok(zoomed.line >= 1, "a zoomed line is " + zoomed.line + " pixels wide");
      await btn("Fit").click();
      near((await drawn()).left, start.left);

      // The arrow keys move the view.
      await p.getByRole("application", { name: /Drawing, arrow keys move/ }).press("ArrowRight");
      assert.ok((await camera()).target[0] > whole.target[0] + 5);
      await btn("Fit").click();

      // Clicking near a line selects it, and what is around it stays in view.
      const scale = (start.right - start.left) / 200;
      await p.mouse.click(start.left + 65 * scale + 4, start.top + 50 * scale);
      await p.locator(".change[aria-pressed=true]").waitFor();
      await p.waitForTimeout(700);
      const { distance } = await camera();
      assert.ok(distance < 0.9 * whole.distance && distance > 0.3 * whole.distance);
      const selected = await link();
      if (await btn("Clear selection").count()) await btn("Clear selection").click();
      await btn("Fit").click();

      for (const [mode, panes] of [["overlay", ["overlay"]], ["split", ["base", "head"]], ["wipe", ["wipe"]]]) {
        await p.getByLabel("Comparison mode").selectOption(mode);
        await p.waitForFunction((n) => document.querySelectorAll(".viewport canvas").length === n, panes.length);
        for (const [i, id] of panes.entries()) {
          const { left, right, line, place } = await drawn(canvas.nth(i));
          near(right - left, place.width / 1.06, 4);
          assert.ok(line >= 1, `${mode}: a line is ${line} pixels wide`);
          await camera(id);
        }
      }

      // A link from before drawings were flat has a camera at the side.
      await p.goto("about:blank");
      await p.goto(selected.replace(/wipeCam=[^&]*/, "wipeCam=" + encodeURIComponent("300,-200,150,100,50,0,0")));
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(700);
      near((await camera()).distance, Math.hypot(200, 250, 150), 1);
      assert.ok((await drawn()).right > 0);

      // A model after a drawing is seen from the side again.
      const plates = [10, 15].map((r) => ({ name: `plate-${r}.dxf`, mimeType: "text/plain", buffer: Buffer.from(plate(r)) }));
      const arms = ["arm-v1.urdf", "arm-v2.urdf"].map(fixture);
      await p.goto(root + "compare/?files=1");
      for (const [pair, name] of [[plates, /Drawing, arrow keys move/], [arms, /3D model, arrow keys turn/], [plates, /Drawing/]]) {
        await p.locator(".file-dialog").waitFor();
        for (const [i, file] of pair.entries()) await p.locator("input[type=file]").nth(i).setInputFiles(file);
        await btn("Compare in this browser").click();
        await p.getByRole("application", { name }).waitFor();
        await camera("wipe", pair === plates);
        await p.getByRole("button", { name: /Compare files/ }).click();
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
    const compare = () => btn("Compare in this browser");
    const picker = () => p.locator(".file-dialog");
    const open = async () => {
      await p.getByRole("button", { name: /Compare files/ }).click();
      await picker().waitFor();
    };
    const change = () => p.locator(".change[aria-pressed=true]");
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
    assert.equal(await model.getAttribute("title"), null, "no tooltip over the revision toggle");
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
    assert.equal(await sampleReview.getAttribute("href"), await p.getByRole("link", {name: "Explore sample"}).getAttribute("href"));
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
    const voron = root + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79&hide=3";
    for (const [address, open] of [[root, root + "?setup=1"], [root + "#github", root + "?setup=1#github"], [voron, voron + "&setup=1"]]) {
      await p.goto("about:blank");
      await p.goto(address);
      if (address === voron) await p.locator(".change[aria-pressed=true]").waitFor();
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
      if (address === voron) await p.locator(".change[aria-pressed=true]").waitFor();
      await p.goto("about:blank");
      await p.goto(open);
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(address, false);
    }
    // Another sample was chosen in between. Forward and Back show the one that the address names.
    await p.goto(voron);
    await btn("GitHub setup").click();
    await inSetup(voron + "&setup=1", true);
    await btn("Close").click();
    await inSetup(voron, false);
    await btn("Stealthburner").click();
    const other = root + "compare/?sample=stealthburner-cw2";
    const shows = (name) => p.locator(".models button[aria-pressed=true]").filter({ hasText: name }).waitFor();
    await p.goForward();
    await inSetup(voron + "&setup=1", true);
    await shows("Voron Tap");
    await p.goBack();
    await inSetup(other, false);
    await shows("Stealthburner");
    await p.goto(root + "compare/?setup=1");
    await inSetup(root + "compare/?sample=jubilee-groovemount&setup=1", true);
    await btn("Close").click();
    await inSetup(root + "compare/?sample=jubilee-groovemount", false);
    await p.goto(root + "compare/?files=1&setup=1");
    await picker().waitFor();
    await inSetup(root + "compare/?files=1", false);
    await p.goto(root);
    console.log("Homepage, workflow settings and downloads passed");
    await p.getByRole("link", { name: "Explore sample" }).click();
    await p.locator("canvas").first().waitFor();
    assert.ok(p.url().includes("studio/?sample=jubilee-groovemount"));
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
    assert.equal(await changeRows.nth(1).evaluate(el => document.activeElement === el), true);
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
    const sourceControls = p.locator(".studio-topbar-left .studio-files-trigger, .studio-topbar-left .studio-pr-chip");
    assert.equal(await sourceControls.evaluateAll(elements => elements.every(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
    })), true, "source controls fit on a small phone");
    await p.getByRole("button", { name: /Open inspector panel/ }).click();
    await p.getByRole("dialog", { name: "Inspector" }).waitFor();
    await p.getByRole("button", { name: "Filter changes by category" }).click();
    const categories = p.getByRole("listbox", { name: "Change categories" });
    await categories.waitFor();
    const metadataOption = categories.getByRole("option", { name: /Renamed, renumbered or recolored/ });
    await metadataOption.waitFor();
    assert.equal(await metadataOption.locator(".studio-cat-option-label").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth &&
        el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
    }), true, "the full category label fits on a small phone");
    await metadataOption.click();
    const categoryTrigger = p.getByRole("button", { name: "Filter changes by category" });
    assert.equal(await categoryTrigger.getAttribute("title"), "Renamed, renumbered or recolored");
    assert.equal(await reviewProgress.getByRole("button").evaluateAll(buttons => buttons.every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.height >= 40;
    })), true, "unresolved navigation fits the mobile inspector");
    const filteredCount = (await categoryTrigger.locator(".studio-cat-trigger-count").textContent()).trim();
    await reviewProgress.getByText(filteredCount + " unresolved in view", { exact: true }).waitFor();
    await nextUnresolved.click();
    assert.equal(await categoryTrigger.getAttribute("title"), "Renamed, renumbered or recolored");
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
    const mobileFiles = p.getByRole("dialog", { name: "Files and versions" });
    await mobileFiles.waitFor();
    assert.equal(await p.getByRole("dialog", { name: "Inspector" }).count(), 0);
    await categories.waitFor({ state: "hidden" });
    await mobileFiles.getByRole("tab", { name: "Local files" }).focus();
    assert.equal(await mobileFiles.evaluate(el => el.contains(document.activeElement)), true);
    await p.keyboard.press("Escape");
    await mobileFiles.waitFor({ state: "hidden" });
    assert.equal(await p.locator(".studio-files-trigger").evaluate(el => document.activeElement === el), true);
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
    const filesDialog = p.getByRole("dialog", { name: "Files and versions" });
    await filesDialog.waitFor();
    await filesDialog.getByRole("tab", { name: "Local files" }).waitFor();
    assert.equal(p.url(), root + "studio/?files=1");
    await filesDialog.getByText("Files stay on this device.", { exact: true }).waitFor();
    await filesDialog.getByText("Comparison limits", { exact: true }).click();
    await filesDialog.getByText(/URDF, expanded Xacro and basic DXF\./).waitFor();
    assert.equal(await p.getByRole("button", { name: "Share link", exact: true }).isDisabled(), true);
    await filesDialog.getByRole("button", { name: "Close modal" }).click();
    await p.getByText("Choose files to compare", { exact: true }).waitFor();
    const emptyStage = p.locator(".studio-stage-empty");
    await emptyStage.getByText("Files stay on this device.", { exact: true }).waitFor();
    assert.equal(await emptyStage.getByRole("region", { name: "Try a sample" }).getByRole("button").count(), 4);
    await p.getByRole("button", { name: "Choose files", exact: true }).click();
    await filesDialog.waitFor();
    assert.equal(p.url(), root + "studio/?files=1");
    // Local links reopen the picker rather than sharing unverified geometry or view state.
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
    assert.equal(await p.getByLabel("Shareable link").inputValue(), root + "studio/?files=1");
    await p.getByText("Opens the file picker. Files and review state are not included.").waitFor();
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
    await p.locator(".studio-files-trigger").click();
    await p.getByRole("region", { name: "Try a sample" }).getByRole("button", { name: "Jubilee Extruder" }).click();
    await p.getByRole("group", { name: "Detected changes" }).waitFor();
    assert.equal(p.url(), root + "studio/?sample=jubilee-groovemount");
    assert.equal(await p.getByText("Unrelated local label", { exact: true }).count(), 0);
    assert.equal(await p.getByRole("region", { name: "Selected part details" }).count(), 0);
    await p.goto(root + "?sample=jubilee-groovemount&view=wipe&change=0");
    await p.waitForURL(root + "compare/?sample=jubilee-groovemount&view=wipe&change=0");
    await p.goto(root + "compare/?files=1");
    await picker().waitFor();
    await files({ name: "old.obj", mimeType: "text/plain", buffer: Buffer.from("abc") }, head);
    assert.equal(await compare().isDisabled(), true);
    await p.getByText(/Select two 3D/).waitFor();
    await btn("Remove old revision").click();
    assert.equal(await p.locator(".file-name").count(), 1);
    await files(base, head);
    await btn("Swap revisions").click();
    assert.equal(await p.locator(".file-name").first().textContent(), "arm-v2.urdf");
    await btn("Swap revisions").click();
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.locator(".report-title").getByText(/Comparison covers supported robot properties only, not the contents of external meshes/).waitFor();
    assert.doesNotMatch(await p.locator(".report-title").textContent(), /Approximate · on this device/);
    await p.locator(".change").filter({ hasText: "mass" }).click();
    for (const action of ["Fade others", "Hide", "Isolate"]) assert.ok(await btn(action).isVisible());
    const mass = p.locator(".change").filter({ hasText: "mass" });
    assert.match(await change().textContent(), /Before 0.60After 0.82/);
    await mass.click();
    assert.equal(await change().count(), 0);
    await mass.click();
    await p.keyboard.press("Escape");
    assert.equal(await change().count(), 0);
    for (const action of ["Fade others", "Hide", "Isolate"]) assert.ok(!await btn(action).isVisible());
    assert.ok(await btn("Fit").isVisible());
    await mass.click();
    await btn("Clear selection").click();
    assert.equal(await change().count(), 0);
    await mass.click();
    // Firefox can leave this a fraction of a pixel narrower than its word.
    assert.equal(await p.locator(".evidence summary").first().evaluate((summary) => {
      const { height, width } = summary.getBoundingClientRect();
      summary.style.width = width - 1 + "px";
      const word = document.createRange();
      word.selectNodeContents(summary);
      const lines = new Set([...word.getClientRects()].map((line) => line.top)).size;
      summary.style.width = "";
      return height && lines;
    }), 1, "Details breaks inside the word");
    await p.locator(".review-state select").selectOption("investigate");
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    const exported = p.waitForEvent("download");
    await btn("Save JSON ↓").click();
    const d = await exported,
      stream = await d.createReadStream();
    let raw = "";
    for await (const chunk of stream) raw += chunk.toString();
    const json = JSON.parse(raw);
    assert.ok(Object.values(json.review).includes("investigate"));
    console.log("pair validation, swap and review export passed");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    const previousTitle = await p.locator(".report-title h2").textContent();
    await open();
    await files(
      ...["old.obj", "new.obj"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("# empty scene") })),
    );
    await compare().click();
    await p.getByText(/Could not compare/).waitFor();
    assert.equal(await p.locator("canvas").count(), 1);
    assert.equal(await p.locator(".report-title h2").textContent(), previousTitle);
    const threshold = await p.getByLabel("Surface threshold (mm)").boundingBox();
    await p.mouse.move(threshold.x + threshold.width / 2, threshold.y + threshold.height / 2);
    await p.mouse.down();
    await p.mouse.move(5, 5, { steps: 5 });
    await p.mouse.up();
    await p.waitForTimeout(200);
    assert.ok(await picker().isVisible(), "selecting text in a field closes the window");
    await btn("Close").click();
    assert.equal(await p.locator(".review-state select").inputValue(), "investigate");
    console.log("failed imports preserve the current review");
    await open();
    await files(base, head);
    await p.route("**/parse-worker.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: "self.onmessage=()=>{}" }),
    );
    await compare().click();
    const beside = () => p.mouse.click(5, 5);
    for (const cancel of [() => btn("Cancel comparison").click(), () => p.keyboard.press("Escape")]) {
      await btn("Cancel comparison").waitFor();
      await beside();
      await p.waitForTimeout(200);
      assert.ok(await btn("Comparing…").isVisible(), "a click beside the window cancels");
      await cancel();
      await picker().waitFor({ state: "hidden" });
      assert.equal(await p.locator(".report-title h2").textContent(), previousTitle);
      await open();
      assert.equal(await compare().isEnabled(), true);
      await compare().click();
    }
    await btn("Cancel comparison").click();
    await p.unroute("**/parse-worker.js");
    await open();
    await beside();
    await picker().waitFor({ state: "hidden" });
    console.log("cancelled comparisons preserve the current review");
    await open();
    await files(base, base);
    await compare().click();
    await p.getByText("Both files are the same, byte for byte.").first().waitFor();
    console.log("the same file twice is said");
    // The same plate in another unit: the hint offers the unit that fits, and one click compares with it.
    const inUnit = (unit) => ({ name: `plate-${unit}.obj`, mimeType: "text/plain", buffer: Buffer.from("o plate\n" +
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${(i & 1) * 80 / unit} ${(i & 2) * 30 / unit} ${(i & 4) / unit}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 7 8 4", "1 5 7 3", "2 4 8 6"].map((f) => `f ${f}\n`).join("")) });
    await open();
    await files(inUnit(1), inUnit(1000));
    await compare().click();
    await btn("Compare with the new file in meters").click();
    await btn("Compare with the new file in meters").waitFor({ state: "detached" });
    await picker().waitFor({ state: "hidden" });
    assert.equal(await p.locator(".change").count(), 0, "the same plate still differs");
    assert.equal(await p.evaluate(() => document.activeElement.id), "result", "the keyboard focus is lost");
    await open();
    assert.equal(await p.getByLabel("New units").inputValue(), "m");
    assert.equal(await p.getByLabel("Old units").inputValue(), "mm");
    await p.getByLabel("New units").selectOption("mm");
    await btn("Close").click();
    console.log("a hint about units offers the unit that fits");
    // A sample opens separately from a local review, leaving the selected files and URL intact.
    const localUrl = p.url(), localTitle = await p.locator(".report-title h2").innerText();
    const [example] = await Promise.all([
      p.waitForEvent("popup"),
      p.getByRole("link", { name: "Voron Tap (opens in a new tab)" }).click(),
    ]);
    await example.getByText("66 design changes · 5 to verify").waitFor();
    assert.equal(p.url(), localUrl);
    assert.equal(await p.locator(".report-title h2").innerText(), localTitle);
    await open();
    assert.equal(await p.getByLabel("New units").inputValue(), "mm");
    await btn("Close").click();
    await example.close();
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await p.getByText("66 design changes · 5 to verify").waitFor();
    await btn("Filter").click();
    await p.getByLabel("Change type").selectOption("geometry_modified");
    await p.locator(".change").filter({ hasText: "OPB970" }).click();
    const related = p.locator(".related-change button");
    const swatch = () => p.locator(".model-caption i").evaluate(el => el.style.backgroundColor);
    const shapeColor = await swatch();
    await btn("Change colors").click();
    const reshaped = p.getByLabel("Reshaped", { exact: true });
    await reshaped.fill("#151515");
    assert.ok(await btn("Apply").isDisabled());
    await reshaped.fill("#83caff");
    await btn("Apply").click();
    assert.equal(await swatch(), "rgb(131, 202, 255)");
    assert.equal(await change().locator("i").evaluate(el => el.style.backgroundColor), await swatch());
    await btn("Change colors").click();
    await btn("Restore defaults").click();
    await btn("Apply").click();
    assert.equal(await swatch(), shapeColor);
    await p.locator(".review-state select").selectOption("investigate");
    await related.click();
    assert.match(await change().textContent(), /Moved|Turned/);
    assert.notEqual(await swatch(), shapeColor);
    assert.equal(await p.locator(".review-state select").inputValue(), "");
    await related.click();
    assert.equal(await swatch(), shapeColor);
    assert.equal(await p.locator(".review-state select").inputValue(), "investigate");
    await change().click();
    assert.equal(await change().count(), 0);
    console.log("multiple changes keep separate colors and review decisions");
    await p.getByLabel("Change type").selectOption("unresolved_identity");
    assert.equal(await p.locator(".change").count(), 5);
    await p.locator(".change").first().click();
    assert.equal(await p.locator(".review-state option[value=accepted]").evaluate((opt) => opt.disabled), true);
    await btn("Reset filters").click();
    await btn("Jubilee").click();
    await change().filter({ hasText: "Hotend fan" }).waitFor();
    await p.locator(".revisions input").fill("50");
    await p.waitForTimeout(180);
    const divider = p.locator(".wipe-divider");
    await divider.waitFor();
    const point = await divider.boundingBox();
    await p.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
    await p.mouse.down();
    await p.mouse.move(point.x + point.width / 2 + 100, point.y + point.height / 2, { steps: 5 });
    await p.mouse.up();
    const value = Number(await p.locator(".revisions input").inputValue());
    assert.ok(value < 45 && value > 5);
    await p.getByLabel("Comparison mode").selectOption("split");
    await p.waitForFunction(() => document.querySelectorAll("canvas").length === 2);
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.waitForFunction(() => document.querySelectorAll("canvas").length === 1);
    console.log("divider and comparison modes passed");
    const camera = async (id = "overlay") => {
      let found;
      // A new canvas is on the page a moment before its view is ready.
      for (let i = 0; i < 50 && !found; i++) {
        if (i) await p.waitForTimeout(100);
        await p.locator(".copy-view").click();
        const url = new URL(await p.evaluate(() => navigator.clipboard.readText()));
        found = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get(id + "Cam");
      }
      const cam = found.split(",").map(Number);
      const [x, y, z] = cam.slice(0, 3).map((v, i) => v - cam[i + 3]);
      return { x, y, z, distance: Math.hypot(x, y, z), side: Math.atan2(y, x), target: cam.slice(3, 6) };
    };
    const cameraDistance = async (deltaY) => {
      if (deltaY) await p.locator("canvas").evaluate((canvas, deltaY) => {
        for (let i = 0; i < 40; i++) {
          canvas.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
        }
      }, deltaY);
      return (await camera()).distance;
    };
    await camera();
    await btn("Fit").click();
    const fitDistance = await cameraDistance(0);
    const near = await cameraDistance(-100);
    const far = await cameraDistance(100);
    assert.ok(near >= fitDistance * .399 && near < fitDistance * .65);
    assert.ok(Math.abs(far / fitDistance - 1.8) < .001);
    await btn("Fit").click();
    assert.ok(Math.abs(await cameraDistance(0) - fitDistance) < .001);
    console.log("camera stays within the fit range");
    // The model has the keys of the one on the home page, in every view mode.
    const viewer = p.getByRole("application", { name: /3D model, arrow keys turn, plus and minus zoom/ });
    const close = (a, b) => Math.abs(a - b) < 0.001 * Math.max(1, Math.abs(b));
    const mode = p.getByLabel("Comparison mode");
    for (const [name, panes] of [["overlay", ["overlay"]], ["wipe", ["wipe"]], ["split", ["base", "head"]]]) {
      await mode.selectOption(name);
      await p.waitForFunction((n) => document.querySelectorAll(".viewport canvas").length === n, panes.length);
      await btn("Fit").click();
      await p.waitForTimeout(200);
      for (const [i, pane] of panes.entries()) {
        const model = viewer.nth(i);
        const start = await camera(pane);
        await model.press("ArrowRight");
        const turned = await camera(pane);
        assert.ok(close(turned.distance, start.distance) && close(turned.z, start.z));
        assert.ok(Math.abs(Math.sin(turned.side - start.side + Math.PI / 12)) < 0.001, name + " does not turn");
        if (panes.length > 1) assert.deepEqual(await camera(panes[1 - i]), turned);
        await model.press("ArrowLeft");
        await model.press("ArrowUp");
        assert.ok((await camera(pane)).z < start.z);
        await model.press("ArrowDown");
        await model.press("+");
        assert.ok(close((await camera(pane)).distance, start.distance * 0.9));
        await model.press("-");
        const back = await camera(pane);
        for (const axis of ["x", "y", "z"]) assert.ok(Math.abs(back[axis] - start[axis]) < 0.001 * start.distance);
        await model.press("ArrowRight");
        await model.press("Home");
        assert.ok(close((await camera(pane)).side, start.side));
      }
    }
    await mode.selectOption("wipe");
    if (await change().count()) await p.keyboard.press("Escape");
    await p.locator(".change").first().click();
    await p.waitForTimeout(300);
    const chosen = await camera("wipe");
    await mode.focus();
    await p.keyboard.press("Tab");
    assert.equal(await viewer.evaluate((el) => el === document.activeElement), true);
    assert.equal(await viewer.evaluate((el) => getComputedStyle(el).outlineStyle), "solid");
    await p.keyboard.press("Tab");
    assert.equal(await viewer.evaluate((el) => el === document.activeElement), false);
    const sweep = p.locator(".revisions input");
    const position = Number(await sweep.inputValue());
    await sweep.press(position > 50 ? "ArrowLeft" : "ArrowRight");
    assert.notEqual(Number(await sweep.inputValue()), position);
    assert.deepEqual(await camera("wipe"), chosen);
    await viewer.press("Escape");
    assert.equal(await change().count(), 0);
    // Taking hold of the model right after a selection, before the camera has set off, keeps it where it is.
    await p.waitForTimeout(300);
    const held = await camera("wipe");
    await p.evaluate(async () => {
      document.querySelector(".change").click();
      await null; // React has shown the selection
      document.querySelector(".viewport canvas").dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }));
    });
    await p.waitForTimeout(300);
    assert.equal(await change().count(), 1);
    assert.deepEqual((await camera("wipe")).target, held.target);
    await p.keyboard.press("Escape");
    await mode.selectOption("overlay");
    console.log("the model turns and zooms with the keyboard");
    const combined = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c13_combined/${side}.step`, import.meta.url));
    await open();
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.getByText("5 design changes", { exact: true }).waitFor();
    const isFirst = async () => assert.equal(await p.locator(".change").first().getAttribute("aria-pressed"), "true");
    await change().waitFor();
    await isFirst();
    // The part with the change is framed first. One click on it goes closer to the change.
    const closer = async (press) => {
      await p.waitForTimeout(500);
      const opened = await camera("wipe");
      await press();
      await p.waitForTimeout(500);
      assert.equal(await change().count(), 1, "the first click clears the selection");
      const near = await camera("wipe");
      assert.ok(near.distance < opened.distance * 0.95, "the first click does not go closer");
      await btn("Fit").click();
      assert.ok(opened.distance < (await camera("wipe")).distance / 2, "the part with the first change is not framed");
      return near;
    };
    const { distance: closest } = await closer(() => change().click());
    assert.equal(await btn("Fade others").getAttribute("aria-pressed"), "true");
    await p.keyboard.press("Escape");
    assert.equal(await change().count(), 0);
    await p.locator(".copy-view").click();
    const unselected = await p.evaluate(() => navigator.clipboard.readText());
    await p.goto(unselected);
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.locator(".change").first().waitFor();
    assert.equal(await change().count(), 0, "a link keeps its own view");
    const slider = p.locator(".revisions input");
    const pick = (name) => p.locator(".change").filter({ hasText: name }).first().click();
    const at = (value) => p.waitForFunction((v) => document.querySelector(".revisions input").value === v, value);
    await pick("Leg tube");
    await at("0");
    await pick("Linear rail");
    await at("100");
    await p.waitForTimeout(1000);
    const followed = await camera("wipe");
    await slider.fill("0");
    await p.waitForTimeout(500);
    assert.deepEqual(await camera("wipe"), followed, "the slider moves the camera away from a moved part");
    await slider.fill("60");
    await pick("Leg tube");
    await at("0");
    await btn("Clear selection").click();
    await at("60");
    await pick("Leg tube");
    await at("0");
    await btn("Fit").click();
    await p.waitForTimeout(500);
    const view = await p.locator("canvas").boundingBox();
    await p.mouse.click(view.x + view.width / 2, view.y + view.height / 2);
    await p.locator(".model-caption").filter({ hasText: /plate/i }).waitFor();
    await at("60");
    await pick("Leg tube");
    await at("0");
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    await p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: /linear.rail/i }).first().click();
    await at("60");
    await p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: /Old.*leg.tube/is }).first().click();
    await at("0");
    await p.locator(".copy-view").click();
    const link = await p.evaluate(() => navigator.clipboard.readText());
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await pick("Leg tube");
    await slider.fill("60");
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await at("0");
    // A click or a key that comes before the view is not lost: while its code loads, or while it has no size yet.
    let pressed, release;
    const hold = () => { pressed = new Promise((done) => { release = done; }); };
    hold();
    const anyScript = /_next\/static\/.*\.js/;
    await p.route(anyScript, async (route) => {
      const response = await route.fetch();
      if ((await response.text()).includes("arrow keys turn")) await pressed;
      await route.fulfill({ response });
    });
    const resting = async () => {
      for (let before, now = await camera("wipe"); ; before = now, now = await camera("wipe")) {
        if (before?.distance === now.distance) return now;
        await p.waitForTimeout(500);
      }
    };
    const pressEarly = async (press) => {
      await press();
      assert.equal(await p.locator(".viewport canvas[data-engine]").count(), 0, "the view is there already");
      release();
      await p.locator(".viewport canvas[data-engine]").waitFor();
      const near = await resting();
      assert.equal(await change().count(), 1, "the click clears the selection");
      await btn("Fit").click();
      assert.ok(near.distance < (await resting()).distance * 0.95, "the selected change is not framed");
      return near;
    };
    const slow = () => {
      const { ResizeObserver } = window;
      window.ResizeObserver = class extends ResizeObserver {
        constructor(run) { super((...all) => setTimeout(() => run(...all), 1000)); }
      };
    };
    await p.goto(root + "compare/?sample=jubilee-groovemount&view=wipe&pos=100&change=0");
    await pressEarly(() => p.locator(".change").filter({ hasText: "Hotend fan" }).press("Enter"));
    await p.evaluate(slow);
    await btn("Stealthburner").click();
    await pressEarly(() => p.locator(".change[aria-pressed=false]").first().click());
    const compareSlowly = async () => {
      await p.goto(root + "compare/?files=1");
      await p.evaluate(slow);
      await files(combined("base"), combined("head"));
      await compare().click();
      await change().waitFor();
    };
    await compareSlowly();
    assert.ok(Math.abs((await pressEarly(() => change().click())).distance / closest - 1) < 0.01, "the click does not go closer");
    // Of several, the last one wins.
    for (const presses of [[change(), btn("Isolate")], [change(), btn("Fit")], [btn("Fit")]]) {
      hold();
      await compareSlowly();
      for (const one of presses) await one.click();
      assert.equal(await p.locator(".viewport canvas[data-engine]").count(), 0, "the view is there already");
      release();
      await p.locator(".viewport canvas[data-engine]").waitFor();
      const { distance } = await resting();
      await btn("Fit").click();
      assert.ok(Math.abs(distance / (await resting()).distance - 1) < 0.001, "Isolate or Fit is lost");
    }
    await p.unroute(anyScript);
    console.log("a click before the view is there is not lost");
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&pos=0&change=77");
    const overlap = p.locator(".related-change").filter({ hasText: "Overlaps" }).getByRole("button");
    await overlap.click();
    await at("100");
    await overlap.click();
    await at("0");
    await p.goto(link);
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await at("0");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await pick("Linear rail");
    await at("100");
    console.log("the slider returns to the reader's position after a part of one revision");
    // Only these parts are shown, as the copied link says. None: the whole model.
    const alone = async () => {
      await p.locator(".copy-view").click();
      const view = new URLSearchParams(new URL(await p.evaluate(() => navigator.clipboard.readText())).hash.slice(1));
      return view.has("hide") ? "hide" : view.get("only");
    };
    const caption = (text) => p.locator(".model-caption").filter({ hasText: text }).waitFor();
    if (!(await change().filter({ hasText: "Nema17 motor" }).count())) await pick("Nema17 motor");
    await btn("Isolate").click();
    const motor = await alone();
    assert.match(motor, /^\d+$/);
    await p.locator(".placements").getByRole("button", { name: "2", exact: true }).click();
    const second = await alone();
    assert.match(second, /^\d+$/);
    assert.notEqual(second, motor, "the other placement is not shown");
    await p.locator(".placements").getByRole("button", { name: "1", exact: true }).click();
    assert.equal(await alone(), motor);
    await p.waitForTimeout(500);
    const before = await camera("wipe");
    await pick("Linear rail");
    await caption(/^moved: Linear rail$/);
    const rail = await alone();
    assert.match(rail, /^\d+$/);
    assert.notEqual(rail, motor);
    await p.waitForTimeout(500);
    assert.notDeepEqual(await camera("wipe"), before, "the next part is not framed");
    await btn("Clear selection").click();
    assert.equal(await alone(), rail);
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    await p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: /motor/i }).first().click();
    const twin = await alone();
    assert.match(twin, /^\d+$/);
    assert.notEqual(twin, rail);
    await p.evaluate(() => navigator.clipboard.readText()).then((url) => p.goto(url));
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    assert.equal(await alone(), twin);
    await pick("Linear rail");
    assert.equal(await alone(), rail, "a copied link does not go on to the next part");
    await btn("Show all").click();
    assert.equal(await alone(), null);
    await btn("Isolate").click();
    await pick("Nema17 motor");
    assert.equal(await alone(), motor);
    await btn("Hide").click();
    await pick("Linear rail");
    await pick("Nema17 motor");
    await caption(/^Hidden · /);
    assert.equal(await alone(), rail);
    await btn("Show").click();
    assert.equal((await alone()).split(",").length, 2);
    await btn("Show all").click();
    await btn("Isolate").click();
    await pick("Linear rail");
    await btn("Undo").click();
    assert.equal(await alone(), null);
    console.log("after Isolate the next part is shown alone");
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(root + "compare/?files=1");
    await files(combined("base"), combined("head"));
    await compare().click();
    await change().waitFor();
    await isFirst();
    const [next, list] = [await p.locator(".change").nth(1).boundingBox(), await p.locator(".changes").boundingBox()];
    assert.ok(next.y + next.height <= list.y + list.height, "the first change hides the list");
    await closer(() => p.locator(".viewport canvas").click());
    const text = await readFile(base, "utf8");
    await open();
    await files(...["same-1.urdf", "same-2.urdf"].map((name) => ({ name, mimeType: "text/xml", buffer: Buffer.from(text) })));
    await compare().click();
    const robotScope = /Comparison covers supported robot properties only, not the contents of external meshes\./;
    await p.locator(".report-title").getByText(robotScope).waitFor();
    const emptyRobotReview = p.locator("#panel-changes").getByText(/No changes detected in compared data\./);
    await emptyRobotReview.waitFor();
    assert.match(await emptyRobotReview.textContent(), robotScope);
    assert.equal(await btn("Clear selection").count(), 0);
    await p.setViewportSize(desktop);
    // Every line of a drawing is a part, so the whole sheet is framed. One click goes to the line, the next one clears.
    const line = (...at) => "0\nLINE\n8\n0\n" + at.map((v, i) => `${["10", "20", "11", "21"][i]}\n${v}\n`).join("");
    const sheet = (r) => ({ name: `sheet-${r}.dxf`, mimeType: "text/plain", buffer: Buffer.from("0\nSECTION\n2\nENTITIES\n" +
      line(0, 0, 200, 0) + line(200, 0, 200, 120) + line(200, 120, 0, 120) + line(0, 120, 0, 0) +
      `0\nCIRCLE\n8\n0\n10\n60\n20\n60\n40\n${r}\n0\nENDSEC\n0\nEOF\n`) });
    const openWhole = async (old, next, clicks) => {
      await open();
      await files(old, next);
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await change().waitFor();
      await p.waitForTimeout(500);
      const start = await camera("wipe");
      for (let left = clicks; left; left--) {
        await change().click();
        await p.waitForTimeout(500);
        assert.equal(await change().count(), left > 1 ? 1 : 0, "a click that does nothing");
        if (left > 1) assert.ok((await camera("wipe")).distance < start.distance * 0.95, "the click does not go closer");
      }
      return start.distance / (await camera("wipe")).distance; // cleared, so this is the whole model
    };
    assert.ok(Math.abs(await openWhole(sheet(5), sheet(6), 2) - 1) < 0.01, "the drawing is not framed as a whole");
    // A hole of 1 mm on this sheet of 200 mm: one click goes near enough to see it.
    await open();
    await files(sheet(0.5), sheet(0.6));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(500);
    const wholeSheet = await camera("wipe");
    await change().click();
    await p.waitForTimeout(500);
    assert.ok((await camera("wipe")).distance < wholeSheet.distance / 5, "a small hole stays small");
    assert.ok(await openWhole(base, head, 1) <= 1.001, "farther away than the whole model");
    console.log("own files open on their first change");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    assert.equal(await p.locator(".section-heading").count(), 0);
    // A small block is added behind a rib of the same part, seen from the front.
    const block = (n, [x, y, z], [a, b, c]) =>
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${x + (i & 1 ? a : 0)} ${y + (i & 2 ? b : 0)} ${z + (i & 4 ? c : 0)}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 7 8 4", "1 5 7 3", "2 4 8 6"]
        .map((f) => "f " + f.split(" ").map((i) => +i + 8 * n).join(" ") + "\n").join("");
    // How much of the view is marked, the middle of what is red, and the color at one point.
    const look = async (point = [0, 0]) => {
      const image = (await p.locator(".viewport canvas").screenshot()).toString("base64");
      return p.evaluate(async ([image, [x, y]]) => {
        const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + image)).blob());
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        context.drawImage(bitmap, 0, 0);
        const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
        let count = 0;
        const red = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] <= data[i + 2] * 1.4 || data[i] <= 60) continue;
          count++;
          if (data[i + 1] > data[i + 2] * 1.2) continue;
          red[0] += (i / 4) % bitmap.width;
          red[1] += Math.floor(i / 4 / bitmap.width);
          red[2]++;
        }
        return {
          marked: count / (data.length / 4),
          red: red[2] ? [red[0] / red[2], red[1] / red[2]].map(Math.round) : null,
          color: [...context.getImageData(x, y, 1, 1).data.slice(0, 3)],
        };
      }, [image, point]);
    };
    // Selects the first change between two revisions and says how much of the view is marked.
    const select = async (before, after) => {
      await open();
      await files(...[before, after].map((text, i) =>
        ({ name: `rib-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await btn("Clear selection").click(); // own files open selected
      await p.getByLabel("Comparison mode").selectOption("overlay");
      await p.locator(".change").first().click();
      await p.waitForTimeout(300);
      return (await look()).marked;
    };
    const stl = (obj) => { // the same triangles as a mesh without parts
      const at = [...obj.matchAll(/^v (.+)$/gm)].map((m) => m[1]);
      const triangle = (f) => "facet normal 0 0 0\nouter loop\n" + f.map((i) => `vertex ${at[i - 1]}\n`).join("") + "endloop\nendfacet\n";
      return "solid x\n" + [...obj.matchAll(/^f (\S+) (\S+) (\S+) (\S+)$/gm)]
        .map(([, a, b, c, d]) => triangle([a, b, c]) + triangle([a, c, d])).join("") + "endsolid x\n";
    };
    const plate = "o plate\n" + block(0, [0, 0, 0], [80, 80, 4]), rib = block(1, [0, 30, 4], [80, 4, 24]);
    const added = block(2, [38, 38, 4], [4, 4, 4]);
    const along = ({ x, y, z, distance }) => [x, y, z].map((v) => v / distance);
    const apart = (a, b) => Math.hypot(...along(a).map((v, i) => v - along(b)[i]));
    const share = await select(plate + rib, plate + rib + added);
    assert.ok(share > 0.01, "the selected change is hidden: " + share);
    const turned = await camera();
    await cameraDistance(100);
    const farthest = await cameraDistance(100);
    await btn("Fit").click();
    const whole = await camera();
    assert.ok(farthest >= whole.distance, "zooming out stops before the whole part");
    assert.ok(apart(turned, whole) > 0.1);
    // A file with one part opens on the whole model, from a side that shows a change that is not small.
    await open();
    const larger = block(2, [34, 38, 4], [12, 12, 12]);
    await files(...[plate + rib, plate + rib + larger].map((text, i) =>
      ({ name: `one-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(500);
    const start = await camera("wipe");
    assert.ok((await look()).marked > 0, "the first change is hidden");
    assert.ok(Math.abs(start.distance / whole.distance - 1) < 0.01, "the whole model is not framed");
    assert.ok(apart(start, whole) > 0.1);
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.waitForTimeout(300);
    const kept = await camera();
    assert.ok(apart(kept, start) < 0.01 && Math.abs(kept.distance / start.distance - 1) < 0.01, "another mode moves the camera");
    await change().click();
    await p.waitForTimeout(300);
    assert.ok((await camera()).distance < start.distance / 3, "a click does not go to the change");
    await change().click();
    assert.equal(await change().count(), 0);
    // A file in another unit is a dot beside the old one, so the slider frames the revision that it shows.
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await open();
    await files(...[1, 0.01].map((unit, i) => ({ name: `unit-v${i + 1}.obj`, mimeType: "text/plain",
      buffer: Buffer.from("o plate\n" + block(0, [0, 0, 0], [80 * unit, 80 * unit, 4 * unit])) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    let tiny;
    for (const [side, size] of [["100", 1], ["0", 100], ["100", 1]]) {
      await p.locator(".revisions input").fill(side);
      await p.waitForTimeout(1000);
      const { distance } = await camera("wipe");
      tiny ??= distance;
      assert.ok(Math.abs(distance / tiny / size - 1) < 0.02, "the slider does not frame the revision at " + side);
      if (side === "0") assert.ok((await look()).marked > 0.05, "the old revision is not in view");
    }
    // Two small blocks at the ends of a long plate would be a few pixels on the whole of it. It opens near enough to
    // one of them to notice it, with some of the plate around, and the click goes closer. Also on a slow computer, where the search takes longer than the page may wait. There the clock runs a thousand times faster.
    const long = "o plate\n" + block(0, [0, 0, 0], [400, 60, 4]) + block(1, [0, 56, 4], [400, 4, 40]) + block(2, [0, 0, 4], [400, 4, 40]);
    const ends = block(3, [6, 40, 4], [2, 2, 2]) + block(4, [390, 40, 4], [2, 2, 2]);
    // Two thin strips nearer to each other would be too small to notice in one picture, so each has its own.
    const strips = block(3, [180, 40, 4], [6, 0.3, 0.3]) + block(4, [220, 40, 4], [6, 0.3, 0.3]);
    // Of a long thin strip, the click shows a piece.
    const strip = block(3, [150, 40, 4], [100, 0.2, 0.2]);
    for (const [added, speed, large] of [[strips, 1, 0.002], [strip, 1, 0.005], [ends, 1, 0.01], [ends, 1000, 0.01]]) {
      await p.getByLabel("Comparison mode").selectOption("wipe");
      await p.evaluate((speed) => {
        window.now ??= performance.now.bind(performance);
        performance.now = () => window.now() * speed;
      }, speed);
      await open();
      await files(...[long, long + added].map((text, i) =>
        ({ name: `long-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await p.waitForTimeout(1500);
      const opened = (await camera("wipe")).distance;
      const small = (await look()).marked;
      assert.ok(small > 0.0005 && small < 0.01, `too small or too large a change on opening, ${small} at ${speed}`);
      await change().click();
      await p.waitForTimeout(1500);
      const near = (await camera("wipe")).distance;
      assert.ok(near < opened * 0.95, "the click does not go closer " + speed);
      assert.ok((await look()).marked > large, "the changed place is not in view " + speed);
      await btn("Fit").click();
      assert.ok(near < (await camera("wipe")).distance / 20, "the click does not go to one place " + speed);
      const goes = p.locator(".change[aria-pressed=true] + .evidence .placements");
      if (added === strip) {
        assert.equal(await goes.count(), 0, "one place has no list of places");
        continue;
      }
      // The same control as for copies goes from one place to the next.
      assert.match(await goes.innerText(), /^Place\s+1\s+2$/);
      const at = [];
      for (const n of ["1", "2"]) {
        await goes.getByRole("button", { name: n, exact: true }).click();
        await p.waitForTimeout(1500);
        assert.equal(await goes.locator("[aria-pressed=true]").innerText(), n);
        assert.ok((await look()).marked > large, `place ${n} is not in view ${speed}`);
        const { target, distance } = await camera("wipe");
        at.push(target[0]);
        assert.ok(distance < near * 3, `place ${n} is far away`);
      }
      assert.ok(Math.abs(at[0] - at[1]) > 20, "both places are the same");
      assert.equal(await change().count(), 1, "going to a place clears the selection");
    }
    // A slot of 0.1 mm moved by 0.5 mm. Only a thin line of it is seen from outside, so the click shows a piece of it.
    const slot = (x) => "o plate\n" + block(0, [0, 0, 0], [60, 60, 2]) + block(1, [0, 0, 2], [x, 60, 1]) + block(2, [x + 0.1, 0, 2], [59.9 - x, 60, 1]);
    await open();
    await files(...[30, 30.5].map((x, i) => ({ name: `slot-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(slot(x)) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    await change().click();
    await p.waitForTimeout(1500);
    const inSlot = (await look()).marked;
    assert.ok(inSlot > 0.003 && inSlot < 0.1, "the slot is not in color, or seen from inside the plate: " + inSlot);
    // From above, from below and from a side.
    const pane = await p.locator(".viewport canvas").boundingBox();
    for (const [dx, dy] of [[0, 200], [0, -260], [330, -200]]) {
      await change().click();
      await btn("Fit").click();
      const [x, y] = [pane.x + (pane.width - dx) / 2, pane.y + (pane.height - dy) / 2];
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + dx, y + dy, { steps: 5 });
      await p.mouse.up();
      await p.locator(".change").first().click();
      await p.waitForTimeout(1500);
      const { marked } = await look();
      assert.ok(marked > 0.001 && marked < 0.1, `the slot is not in color after a turn by ${dx}, ${dy}: ${marked}`);
    }
    // The outline grew, and a small block inside it is new. It has a number too.
    await open();
    await files(...[plate, "o plate\n" + block(0, [-1, -1, 0], [82, 82, 4]) + block(1, [55, 60, 4], [4, 4, 4])].map((text, i) =>
      ({ name: `outline-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    const listed = p.locator(".change[aria-pressed=true] + .evidence .placements");
    assert.match(await listed.innerText(), /^Place\s+1\s+2$/);
    await listed.getByRole("button", { name: "2", exact: true }).click();
    await p.waitForTimeout(1500);
    assert.ok((await camera("wipe")).target.every((v, i) => Math.abs(v - [57, 62, 6][i]) < 1.5), "place 2 is not the small block");
    // Two large blocks at the corners fill the view already, so the first click goes to one of them, and the next one clears.
    await open();
    await files(...[plate, plate + block(1, [0, 0, 4], [20, 20, 20]) + block(2, [60, 60, 4], [20, 20, 20])].map((text, i) =>
      ({ name: `corners-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    const corners = (await camera("wipe")).distance;
    await change().click();
    await p.waitForTimeout(1500);
    assert.equal(await p.locator(".placements [aria-pressed=true]").innerText(), "1");
    assert.ok((await camera("wipe")).distance < 0.7 * corners, "the first click does not go to a place");
    await change().click();
    assert.equal(await change().count(), 0);
    // Hide while the search goes on: the camera does not turn to the hidden part.
    await open();
    await files(...[[plate + rib, 2], [plate + rib + added, 3]].map(([text, n], i) => ({ name: `two-v${i + 1}.obj`, mimeType: "text/plain",
      buffer: Buffer.from(text + "o post\n" + block(n, [0, 100, 0], [20, 20, 20])) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await btn("Clear selection").click();
    const straight = await camera("wipe");
    await p.locator(".change").first().evaluate(async (row) => {
      row.click();
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
      [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Hide").click();
    });
    await p.waitForTimeout(1500);
    assert.ok(apart(await camera("wipe"), straight) < 0.001, "the camera turns to a hidden part");
    await btn("Show all").click();
    await p.evaluate(() => { performance.now = window.now; });
    // A block that is gone from the same mesh is marked in the old file only, so that revision is shown. A new one in the new file.
    for (const [old, next, side] of [[plate + rib + added, plate + rib, "0"], [plate + rib, plate + rib + added, "100"]]) {
      await p.getByLabel("Comparison mode").selectOption("wipe");
      await open();
      await files(...[old, next].map((text, i) => ({ name: `gone-v${i + 1}.stl`, mimeType: "text/plain", buffer: Buffer.from(stl(text)) })));
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await at(side);
      await p.waitForTimeout(500);
      await change().click();
      await p.waitForTimeout(500);
      assert.ok((await look()).marked > 0.01, "the change is not in color " + side);
      await btn("Clear selection").click();
      await at("100");
    }
    // The whole part moved: both revisions lie on each other, so Fit frames one part and the slider keeps it in place.
    const elsewhere = plate.replace(/^v (\S+)/gm, (_, x) => "v " + (+x + 900));
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await open();
    await files(...[plate, elsewhere].map((text, i) => ({ name: `moved-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await btn("Fit").click();
    await p.waitForTimeout(500);
    assert.ok((await camera("wipe")).distance < 1.5 * whole.distance, "Fit frames the place where the part was as well");
    const shown = [];
    for (const side of ["100", "0"]) {
      await p.locator(".revisions input").fill(side);
      await p.waitForTimeout(300);
      shown.push((await p.locator(".viewport canvas").screenshot()).toString("base64"));
    }
    const jumps = await p.evaluate(async (images) => {
      const [a, b] = await Promise.all(images.map(async (image) => {
        const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + image)).blob());
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      }));
      return a.filter((v, i) => Math.abs(v - b[i]) > 60).length / a.length;
    }, shown);
    assert.ok(jumps < 0.002, "the part jumps between Before and After: " + jumps);
    await p.locator(".evidence").getByText("The view lays both files on each other.", { exact: true }).waitFor();
    // The same for a model of several parts, where no row stands for the move.
    const threeParts = (x) => [[80, 80, 4], [20, 20, 20], [10, 30, 5]].map((size, n) => `o part${n}\n` + block(n, [x, 100 * n, 0], size)).join("");
    await open();
    await files(...[0, 900].map((x, i) => ({ name: `model-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(threeParts(x)) })));
    await compare().click();
    await p.getByText(/^Whole model moved 900 mm\..* The view lays both files on each other\.$/).waitFor();
    await picker().waitFor({ state: "hidden" });
    // The same rib as a part of its own is faded, so it is no reason to turn.
    await select(plate + "o rib\n" + rib, plate + added.replaceAll(/f .*/g, (f) => f.replaceAll(/\d+/g, (n) => n - 8)) +
      "o rib\n" + block(2, [0, 30, 4], [80, 4, 24]));
    assert.ok(apart(await camera(), whole) < 0.001, "turned for a faded part");
    // The block moved from behind the rib to the front. Overlay only sketches the old one, so it is no reason either.
    await select(plate + rib + added, plate + rib + block(2, [38, 20, 4], [4, 4, 4]));
    assert.ok(apart(await camera(), whole) < 0.001, "turned for the faint old shape");
    // Nothing shows a block inside a closed box, so the whole part does.
    const box = block(1, [35, 35, 4], [10, 10, 10]);
    await select(plate + box, plate + box + block(2, [36, 36, 5], [8, 8, 8]));
    assert.ok((await camera()).distance > whole.distance, "too close to a change that cannot be seen");
    // An added part deep inside an assembly keeps its color behind twenty faint parts.
    const shells = Array.from({ length: 20 }, (_, i) => `o shell${i}\n` + block(i, [i, i, i], [80 - 2 * i, 80 - 2 * i, 80 - 2 * i])).join("");
    await select(shells, shells + "o core\n" + block(20, [30, 30, 30], [20, 20, 20]));
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await p.waitForTimeout(500);
    const middle = await p.locator(".viewport canvas").boundingBox();
    const { color: core } = await look([middle.width / 2, middle.height / 2].map(Math.round));
    assert.ok(core[1] > 1.5 * core[0], "the color of an added part is lost: " + core);
    // In Overlay a removed part is red, and as faint as the old revision while another part is selected.
    const leg = "o leg\n" + block(1, [160, 0, 0], [40, 40, 40]);
    await select(plate + leg, plate);
    await btn("Clear selection").click();
    await p.waitForTimeout(300);
    const { red } = await look();
    assert.ok(red, "a removed part is not red");
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    const part = (name) => p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: name }).first();
    await part("plate").click();
    await btn("Fit").click();
    await p.waitForTimeout(300);
    const { color } = await look(red);
    assert.ok(Math.max(...color) < 60 && Math.max(...color) > 0, "a removed part is not faint: " + color);
    await p.locator(".viewport canvas").click({ position: { x: red[0], y: red[1] } });
    await p.waitForTimeout(300);
    assert.equal(await part("leg").getAttribute("aria-pressed"), "true", "a removed part cannot be clicked");
    await btn("Fit").click();
    await p.waitForTimeout(300);
    const again = (await look(red)).color;
    assert.ok(again[0] > 90 && again[0] > again[1] * 1.3, "a selected removed part is not red: " + again);
    console.log("a removed part is faint in Overlay while another part is selected");
    await p.goto(root + "compare/?sample=jubilee-groovemount");
    await change().filter({ hasText: "Hotend fan" }).waitFor();
    console.log("a selected change is not hidden behind its own part");
    // One box per part: some grow, some move and some are left out of the new revision.
    const boxes = (next, grow) => {
      const lines = [];
      for (let i = 0, v = 0; i < 60; i++) {
        if (next && i >= 45) continue;
        const [x, y, z] = [i * 40, next && i >= 30 ? i : 0, 0], size = [10 + i / 10, 12, next && grow && i < 30 ? (i === 20 ? 12 : 9) : 6];
        lines.push("o part_" + i);
        for (let k = 0; k < 8; k++)
          lines.push(`v ${x + size[0] * (k & 1)} ${y + size[1] * ((k >> 1) & 1)} ${z + size[2] * (k >> 2)}`);
        for (const face of [[1, 3, 4, 2], [5, 6, 8, 7], [1, 2, 6, 5], [3, 7, 8, 4], [1, 5, 7, 3], [2, 4, 8, 6]])
          lines.push("f " + face.map((n) => n + v).join(" "));
        v += 8;
      }
      return Buffer.from(lines.join("\n"));
    };
    const headings = p.locator(".section-heading");
    const inList = (locator) => locator.evaluateAll((all) => all.every((el) => {
      const row = el.getBoundingClientRect(), list = el.closest(".changes").getBoundingClientRect();
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    }));
    for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
      await p.setViewportSize({ width, height });
      for (const grow of [true, false]) {
        await open();
        await files(...[false, true].map((next) => ({ name: next + ".obj", mimeType: "text/plain", buffer: boxes(next, grow) })));
        await compare().click();
        await picker().waitFor({ state: "hidden" });
        await headings.first().waitFor();
        assert.deepEqual((await headings.allTextContents()).map((text) => text.replace(/\d+/, " $&")),
          [...(grow ? ["Shape & properties 30"] : []), "Placement 15", "Parts & quantities 15"]);
        // It opens on the part that changed most. Without a reshaped part it shows the whole model and every group.
        assert.equal(await change().count(), grow ? 1 : 0);
        if (grow) assert.match(await change().innerText(), /part.20\b/i);
        assert.ok(await inList(grow ? change() : headings), "out of view " + width);
      }
    }
    const visitParts = async () => {
      await p.getByRole("tab", { name: "Parts", exact: true }).click();
      await p.getByRole("tab", { name: "Changes", exact: true }).click();
      await headings.first().waitFor();
    };
    // No group fits open on this phone. One tap on the first one opens it and shows its largest change.
    assert.equal(await p.locator(".change").count(), 0);
    await headings.first().getByRole("button").click();
    assert.equal(await p.locator(".change").count(), 15);
    assert.match(await change().innerText(), /part.44\b/i);
    assert.ok(await inList(change()), "the change is out of view");
    // With a group open, a heading opens its group and nothing else.
    await btn("Clear selection").click();
    await headings.nth(1).getByRole("button").click();
    assert.equal(await change().count(), 0);
    await headings.nth(1).getByRole("button").click();
    await visitParts();
    assert.equal(await p.locator(".change").count(), 15);
    await p.goto(root + "compare/?sample=stealthburner-cw2");
    await change().waitFor();
    await btn("Clear selection").click();
    const opened = await p.locator(".change").count();
    assert.ok(opened > 0);
    await visitParts();
    assert.equal(await p.locator(".change").count(), opened);
    const hole = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url));
    await open();
    await files(hole("base"), hole("head"));
    await compare().click();
    await p.getByText("1 design change", { exact: true }).waitFor();
    await btn("Clear selection").click();
    await p.locator(".change").filter({ hasText: /2 reshaped/ }).click();
    await p.locator(".placements").getByRole("button", { name: "2", exact: true }).click();
    await change().filter({ hasText: "Reshaped" }).waitFor();
    assert.equal(await p.locator(".placements [aria-pressed=true]").textContent(), "2");
    console.log("one edit to a repeated part is one row");
    const bearings = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c06_remove_bearing/${side}.step`, import.meta.url));
    await open();
    await files(bearings("base"), bearings("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    const only = p.locator(".change"), copy = p.locator(".placements button");
    const decide = async (i, decision) => {
      await only.click();
      if (i) await copy.nth(i).click();
      await p.locator(".review-state select").selectOption(decision);
      await btn("Clear selection").click();
      return only.textContent();
    };
    await btn("Clear selection").click();
    assert.equal(await only.textContent(), "Rail bearing2 removed");
    await only.click();
    assert.deepEqual(await copy.allTextContents(), ["1", "2", "Quantity 8 → 6"]);
    await btn("Isolate").click();
    await copy.last().click();
    await at("0"); // the removed part stays in view
    await btn("Show all").click();
    await btn("Clear selection").click();
    assert.equal(await decide(1, "investigate"), "Rail bearing · Investigate2 removed");
    assert.equal(await decide(0, "accepted"), "Rail bearing · Investigate2 removed");
    assert.equal(await decide(1, ""), "Rail bearing · 1 of 2 accepted2 removed");
    assert.equal(await decide(1, "accepted"), "Rail bearing · Accepted2 removed");
    await p.getByText("1 design change · 1 reviewed", { exact: true }).waitFor();
    assert.deepEqual(await p.locator(".review-state option").allTextContents(), []);
    await only.click();
    assert.deepEqual((await p.locator(".review-state option").allTextContents()).map((text) => text.trim()), ["Not reviewed", "Accepted", "Investigate"]);
    await btn("Clear selection").click();
    // Counted by shape or by name, these bearings are the same line.
    await p.getByRole("tab", { name: "BOM", exact: true }).click();
    const tab = p.getByRole("tabpanel");
    assert.deepEqual(await tab.getByRole("heading").allTextContents(), ["Quantities", "Assemblies with a change"]);
    assert.equal(await tab.getByRole("table").count(), 1);
    assert.match(await tab.innerText(), /rail_bearing: removed/);
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await change().filter({ hasText: "Belt cover" }).waitFor();
    await p.locator(".review-state select").selectOption("accepted");
    await btn("Clear selection").click();
    await p.locator(".change").filter({ hasText: "Belt cover · AcceptedAdded" }).waitFor();
    await btn("Filter").click();
    await p.getByLabel("Review status").selectOption("pending");
    assert.equal(await p.locator(".change").filter({ hasText: "Accepted" }).count(), 0);
    await btn("Reset filters").click();
    console.log("removed copies, their quantity and every decision can be seen");
    // A link that names a change without a camera shows that change, in every mode. One with a camera keeps it.
    const isNear = async (link, id) => {
      await p.goto("about:blank");
      await p.goto(link);
      await change().waitFor();
      await p.waitForTimeout(1500);
      const { distance } = await camera(id);
      assert.equal(await change().count(), 1);
      await btn("Fit").click();
      return distance < (await camera(id)).distance * 0.95;
    };
    const jubilee = JSON.parse(await readFile(new URL("../public/samples/jubilee-groovemount/report.json", import.meta.url), "utf8"));
    const wedge = jubilee.changes.findIndex((c) => c.name.endsWith("wedge_plate")); // small, so that the view has to go closer
    for (const [mode, id] of [["wipe", "wipe"], ["overlay", "overlay"], ["split", "head"]])
      assert.ok(await isNear(root + `compare/?sample=jubilee-groovemount&view=${mode}&change=${wedge}`, id), "a link does not show its change: " + mode);
    await p.locator(".copy-view").click();
    const fitted = await p.evaluate(() => navigator.clipboard.readText());
    assert.match(fitted, new RegExp(`headCam=.*change=${wedge}(&|$)`));
    assert.equal(await isNear(fitted, "head"), false, "a link does not keep its camera");
    assert.ok(await isNear(root + "compare/?sample=gantry-review&view=wipe&change=8", "wipe"), "a link does not show its removed part");
    await at("0"); // where it is
    // A sample opens on the whole model, with all of its reshaped part in color. One click goes closer to what changed there.
    await p.goto(root + "compare/?sample=stealthburner-cw2");
    await change().waitFor();
    await p.waitForTimeout(1500);
    const { distance: sampleOpens } = await camera("wipe");
    assert.ok((await look()).marked > 0.005, "a sample opens without color");
    await change().click();
    await p.waitForTimeout(1000);
    assert.equal(await change().count(), 1, "the first click clears the selection of a sample");
    assert.ok((await camera("wipe")).distance < sampleOpens / 2, "the click does not go closer to the change of a sample");
    await btn("Fit").click();
    assert.ok(Math.abs((await camera("wipe")).distance / sampleOpens - 1) < 0.01, "a sample does not open on the whole model");
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79");
    await change().waitFor();
    assert.ok(await inList(change()));
    await p.locator("canvas").first().waitFor();
    console.log("long lists show every group and still open the one that a link points to");
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [834, 1112],
      [844, 390],
      [1280, 720],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(200);
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        "page overflow " + width,
      );
      for (const label of ["Changes", "Parts", "Report"]) {
        await p.getByRole("tab", { name: label, exact: true }).click();
        assert.ok((await p.locator("[role=tabpanel]").boundingBox()).height > 60);
      }
      await open();
      const box = await picker().boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width);
      await btn("Close").click();
    }
    console.log("five viewport sizes passed");
    await p.goto(root + "compare/?files=1");
    const address = p.getByLabel(/public pull request/);
    const said = p.locator(".file-status");
    await p.route("https://api.github.com/**", () => {}); // never answers
    await address.fill("https://github.com/owner/robot/pull/6");
    await address.press("Enter");
    await p.getByText("Reading pull request…").waitFor();
    await btn("Cancel comparison").click();
    await change().waitFor();
    await open();
    assert.equal(await said.textContent(), "", "a cancelled request leaves an error");
    await p.unroute("https://api.github.com/**");
    await address.fill("owner/robot#6");
    await btn("Open pull request").click();
    await p.getByText("Use a github.com pull request URL.").waitFor();
    await address.fill("");
    assert.equal(await said.textContent(), "");
    await p.route("https://api.github.com/**", (route) => route.fulfill({ status: 404, json: {} }));
    await address.fill("https://github.com/owner/robot/pull/6/files");
    await btn("Open pull request").click();
    await p.getByText(/private or does not exist/).waitFor();
    await p.locator("input[type=file]").first().setInputFiles(base);
    await btn("Add the new revision").waitFor();
    assert.equal(await address.count(), 0);
    await btn("Remove old revision").click();
    const [target, fork, tip] = ["a", "c", "b"].map((x) => x.repeat(40));
    await p.route("https://api.github.com/repos/owner/robot/pulls/6", (route) =>
      route.fulfill({ json: { base: { sha: target }, head: { sha: tip } } }));
    await p.route(`https://api.github.com/repos/owner/robot/compare/${target}...${tip}?per_page=1`, (route) =>
      route.fulfill({ json: { merge_base_commit: { sha: fork }, files: [
        { status: "modified", filename: "cad/arm.urdf" }, { status: "modified", filename: "cad/table.step" }, { status: "added", filename: "cad/<b>new.step" },
      ] } }));
    for (const [sha, name] of [[fork, base], [tip, head]]) {
      const text = await readFile(name, "utf8");
      await p.route(`https://raw.githubusercontent.com/owner/robot/${sha}/cad/arm.urdf`, (route) =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: text }));
    }
    for (const [sha, side] of [[fork, "base"], [tip, "head"]]) {
      const step = await readFile(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url), "utf8");
      await p.route(`https://raw.githubusercontent.com/owner/robot/${sha}/cad/table.step`, (route) =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: step }));
    }
    await address.press("Enter");
    await p.getByText("Showing 2 of 3 CAD files. Not shown: <b>new.step (added).").waitFor();
    const reasons = p.getByRole("region", { name: "Pull request review scope" });
    assert.equal(await reasons.getByText("cad/<b>new.step (added)").isVisible(), false);
    await reasons.getByText("Reasons").click();
    await reasons.getByText("cad/<b>new.step (added)").waitFor();
    await reasons.getByText("Reasons").click();
    await p.locator(".change").filter({ hasText: "mass" }).waitFor();
    assert.ok(p.url().includes("compare/?preview=1#repo=owner%2Frobot&pr=6&base=" + fork));
    assert.equal(await p.getByRole("link", { name: "PR #6" }).getAttribute("href"), "https://github.com/owner/robot/pull/6");
    await p.locator(".copy-view").click();
    const shared = await p.evaluate(() => navigator.clipboard.readText());
    for (const again of [() => p.reload(), () => p.goto("about:blank").then(() => p.goto(shared))]) {
      await again();
      await p.locator(".change").filter({ hasText: "mass" }).waitFor();
      await p.getByText("Showing 2 of 3 CAD files.", { exact: true }).waitFor();
    }
    await btn("table.step").click();
    await p.locator(".change").filter({ hasText: "plate" }).first().waitFor();
    const table = p.url();
    // The link of the comment opens on the first change. A link with a view or a change of its own keeps them.
    const opens = async (own, view) => {
      await p.goto("about:blank");
      await p.goto(table + own);
      await p.locator(".viewport canvas[data-engine]").first().waitFor();
      await p.waitForTimeout(1000);
      assert.equal(await mode.inputValue(), view, "the view of a preview " + own);
      const selected = await p.locator(".change").evaluateAll((rows) => rows.flatMap((row, i) => row.ariaPressed === "true" ? [i] : []));
      const { distance } = await camera(view === "split" ? "head" : view);
      await btn("Fit").click();
      return { selected, near: distance / (await camera(view === "split" ? "head" : view)).distance };
    };
    const comment = await opens("", "wipe");
    assert.deepEqual(comment.selected, [0]);
    assert.ok(comment.near < 1.001, "farther away than the whole model");
    assert.deepEqual((await opens("&view=split", "split")).selected, []);
    const last = await opens("&change=1", "wipe");
    assert.equal(last.selected.length, 1);
    assert.ok(last.near < 0.95, "a preview does not show the change of its link");
    for (const [run, count] of [["", 0], ["&run=5", 1]]) {
      await p.goto("about:blank");
      await p.goto(table + run);
      await p.locator(".change").filter({ hasText: "plate" }).first().waitFor();
      await p.getByRole("tab", { name: "Report", exact: true }).click();
      await p.getByText("owner/robot · cad/table.step").waitFor();
      assert.equal(await p.getByText("See the GitHub report for exact STEP checks.").count(), count);
      assert.equal(await p.getByRole("link", { name: "Full GitHub report" }).count(), count);
      assert.equal(await btn("Get this on every pull request").count(), 1 - count);
    }
    console.log("a public pull request opens by its link");
    const viewport = p.viewportSize();
    for (const width of [1280, 390]) {
      await p.setViewportSize({ width, height: 844 });
      await p.goto("about:blank");
      await p.goto(table);
      await change().filter({ hasText: "plate" }).waitFor();
      await mode.selectOption("split");
      await p.locator("canvas").first().press("ArrowRight");
      await p.locator("canvas").first().press("=");
      await p.waitForTimeout(500);
      // The copied link holds the file, the selection and both cameras.
      const state = async () => {
        await p.evaluate(() => navigator.clipboard.writeText(""));
        await p.locator(".copy-view").click();
        await p.waitForFunction(async () => await navigator.clipboard.readText());
        return p.evaluate(() => navigator.clipboard.readText());
      };
      const before = await state();
      assert.match(before, /index=1.*baseCam=.*headCam=.*change=/);
      const more = btn("Get this on every pull request"), open = table.replace("preview=1", "preview=1&setup=1");
      await more.press("Enter");
      await inSetup(open, true);
      await btn("Copy workflow").waitFor();
      await p.keyboard.press("Escape");
      await inSetup(table, false);
      assert.equal(await state(), before);
      await more.click();
      await inSetup(open, true);
      await p.reload();
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(table, false);
      await p.locator(".change").filter({ hasText: "plate" }).first().waitFor();
    }
    await p.setViewportSize(viewport);
    console.log("a preview leads to the setup and comes back unchanged");
    const body = await readFile(head, "utf8"), size = Buffer.byteLength(body);
    const cors = { "access-control-allow-origin": "*" };
    const stored = `https://raw.githubusercontent.com/owner/robot/${tip}/cad/arm.urdf`;
    const pointer = (route) => route.fulfill({
      headers: cors, body: `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize ${size}\n` });
    await p.route(stored, pointer);
    const media = `https://media.githubusercontent.com/media/owner/robot/${tip}/cad/arm.urdf`;
    await p.route(media, (route) => route.fulfill({ status: 404, headers: cors }));
    await btn("arm.urdf").click();
    await p.getByText("GitHub could not provide arm.urdf from Git LFS. Choose the files instead.").waitFor();
    assert.equal(await btn("Get this on every pull request").count(), 0, "\"this\" is an error here");
    await btn("Choose files").click();
    await picker().waitFor();
    await btn("Close").click();
    await p.unroute(media);
    await p.route(media, (route) => route.fulfill({ headers: cors, body }));
    await btn("Retry preview").click();
    await p.locator(".change").filter({ hasText: "mass" }).waitFor();
    assert.equal(await btn("Get this on every pull request").count(), 1);
    await p.unroute(stored, pointer);
    await p.unroute(media);
    console.log("a preview reads files in Git LFS");
    await p.goto(root + "compare/?preview=1#repo=none");
    await p.getByRole("status").getByRole("button", { name: "Compare files" }).click();
    await picker().waitFor();
    await p.goto(table.replace("index=1", "index=0"));
    await p.locator(".change").filter({ hasText: "mass" }).waitFor();
    const first = p.url();
    // The code comes before it is needed: the reader with the file window, the CAD kernel with a file that needs it,
    // and the 3D view after them. A preview gets the 3D view last, because the list of changes does not need it.
    const visit = async (url, prepare = () => {}) => {
      const page = await browser.newPage(), asked = [];
      page.setDefaultTimeout(18000);
      page.on("request", (r) => asked.push(r.url()));
      await prepare(page);
      await page.goto(url);
      await page.waitForTimeout(1000);
      const scripts = () => new Set(asked.filter((url) => /\/_next\/.*\.js$/.test(url)));
      return { page, scripts, reader: () => asked.some((url) => url.endsWith("/parse-worker.js")), kernels: () => asked.filter((url) => url.endsWith(".wasm")).length };
    };
    const compareIn = async (page) => {
      for (const [i, file] of [base, head].entries()) await page.locator("input[type=file]").nth(i).setInputFiles(file);
      await page.getByRole("button", { name: "Compare in this browser" }).click();
      await page.locator(".viewport canvas").waitFor();
    };
    const local = await visit(root + "compare/?files=1"), early = local.scripts();
    assert.deepEqual([local.reader(), local.kernels()], [true, 0]);
    await compareIn(local.page);
    assert.deepEqual([...local.scripts()], [...early], "the 3D code comes after the comparison");
    assert.equal(local.kernels(), 0);
    await local.page.getByRole("button", { name: /Compare files/ }).click();
    await local.page.locator("input[type=file]").first().setInputFiles({ name: "part.step", mimeType: "text/plain", buffer: Buffer.from("ISO-10303-21;") });
    await local.page.waitForTimeout(500);
    assert.equal(local.kernels(), 1, "the CAD kernel waits for the comparison");
    await local.page.close();
    const hang = () => {}, githubFiles = "https://raw.githubusercontent.com/**";
    const waiting = await visit(first, (page) => page.route(githubFiles, hang)), code = [...early].filter((url) => !waiting.scripts().has(url));
    assert.ok(code.length > 0, "the 3D code competes with the files of a preview");
    assert.deepEqual([waiting.reader(), waiting.kernels()], [true, 0]);
    await waiting.page.close();
    const step = await visit(first.replaceAll("arm.urdf", "table.step"), (page) => page.route(githubFiles, hang));
    assert.equal(step.kernels(), 1, "the CAD kernel waits for the files of a preview");
    await step.page.close();
    // A page with routes has no cache, like a private window. The comparison uses the kernel that is there.
    const once = await visit(first.replaceAll("arm.urdf", "table.step"), (page) => page.route(githubFiles, async (route) => route.fulfill({ headers: cors,
      body: await readFile(new URL(`../../fixtures/controlled/c05_add_hole/${route.request().url().includes(fork) ? "base" : "head"}.step`, import.meta.url)) })));
    await once.page.locator(".change").first().waitFor();
    assert.equal(once.kernels(), 1, "the CAD kernel is downloaded twice");
    await once.page.close();
    // A browser that cannot hand it over compares anyway. One without WebAssembly says that it cannot, and the page stays.
    const parts = ["base", "head"].map((side) => fileURLToPath(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url)));
    const compareParts = async (script, files = parts, argument) => {
      const { page } = await visit(root + "compare/?files=1", (page) => page.addInitScript(script, argument));
      for (const [i, part] of files.entries()) await page.locator("input[type=file]").nth(i).setInputFiles(part);
      await page.getByRole("button", { name: "Compare in this browser" }).click();
      return page;
    };
    const own = await compareParts(() => {
      const { postMessage } = Worker.prototype;
      Worker.prototype.postMessage = function (data, ...more) {
        if (data.kernel) throw new DOMException("The module could not be cloned.", "DataCloneError");
        return postMessage.call(this, data, ...more);
      };
    });
    await own.locator(".change").first().waitFor();
    await own.close();
    const bare = await compareParts(() => {
      delete window.WebAssembly;
      window.Worker = class extends Worker {
        constructor(url) { super(URL.createObjectURL(new Blob([`delete self.WebAssembly; importScripts(${JSON.stringify(new URL(url, location.href).href)});`]))); }
      };
    });
    await bare.locator(".file-status").filter({ hasText: "Could not compare." }).waitFor();
    assert.equal(await bare.getByRole("button", { name: "Compare in this browser" }).isEnabled(), true);
    await bare.close();
    // Two large single-part files have a reader each, where there is room for two. If the second one fails or is
    // silent, the first one reads both.
    const singleParts = ["base", "head"].map((side) => fileURLToPath(new URL(`../../fixtures/cad-threshold-uncertainty/${side}.step`, import.meta.url)));
    const largeSingle = await Promise.all(singleParts.map(async (part, i) => ({ name: `part-${i}.step`, mimeType: "text/plain",
      buffer: Buffer.from((await readFile(part, "utf8")).replace("DATA;", "DATA;\n" + "/* padding, because small files have one reader */\n".repeat(15000))) })));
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
      await page.locator(".change").first().waitFor();
      assert.deepEqual([await readers(page), warnings.filter((text) => /second reader/.test(text))], [[count, count], []]);
      await page.close();
    }
    for (const second of ["throw new Error('no memory')", ""]) {
      const page = await reading(largeSingle, 8, undefined, second);
      await page.locator(".change").first().waitFor();
      assert.deepEqual(await readers(page), [2, 2]);
      await page.close();
    }
    const both = await reading(largeSingle, 8, "", "");
    await both.getByRole("button", { name: "Cancel comparison" }).click();
    await both.locator(".file-dialog").waitFor({ state: "hidden" });
    assert.deepEqual(await readers(both), [2, 2]);
    await both.close();
    // A splittable STEP assembly runs the part-level worker pool and terminates every spawned worker cleanly.
    const splitPage = await reading(parts, 8), splitWarnings = [];
    splitPage.on("console", (message) => splitWarnings.push(message.text()));
    await splitPage.locator(".change").first().waitFor();
    const [splitCount, splitStopped] = await readers(splitPage);
    assert.ok(splitCount > 2, `expected STEP split pool (>2 workers), got ${splitCount}`);
    assert.equal(splitStopped, splitCount, "every spawned split worker must terminate");
    assert.deepEqual(splitWarnings.filter((text) => /second reader/.test(text)), []);
    await splitPage.close();
    console.log("two large files are read at the same time, with one reader left if the other fails");
    // What could not be loaded early is loaded when it is needed.
    const lost = await visit(root + "compare/?files=1", (page) => page.route((url) => code.includes(url.href) || url.href.includes("/vendor/"), (route) => route.abort()));
    await lost.page.unrouteAll();
    await compareIn(lost.page);
    await lost.page.close();
    const sample = await visit(root + "compare/");
    assert.equal(sample.reader(), false);
    await sample.page.close();
    console.log("the code for own files and previews is loaded early");
    await p.getByRole("link", { name: "Skip to review" }).press("Enter");
    await p.waitForFunction(() => document.activeElement?.id === "result");
    await p.waitForFunction((url) => location.href === url, first);
    await p.goto(first.replace("pr=6", "pr=7"));
    await p.getByRole("link", { name: "PR #7" }).waitFor();
    await p.goBack();
    await p.getByRole("link", { name: "PR #6" }).waitFor();
    // Two sizes of a pyramid. The saved decisions belong to the files and their units.
    const pyramid = (h) => ({ name: `pyramid-${h}.stl`, mimeType: "text/plain", buffer: Buffer.from("solid\n" +
      [["0 0 0", "0 9 0", "9 0 0"], ["0 0 0", "9 0 0", "0 0 " + h], ["0 0 0", "0 0 " + h, "0 9 0"], ["9 0 0", "0 9 0", "0 0 " + h]]
        .map((f) => "facet normal 0 0 0\nouter loop\n" + f.map((v) => `vertex ${v}\n`).join("") + "endloop\nendfacet\n").join("") +
      "endsolid\n") });
    // The Report tab says what the page does not say already, and only what concerns the open files.
    const panel = p.locator("#panel-about");
    const reported = async () => {
      await picker().waitFor({ state: "hidden" });
      await p.getByRole("tab", { name: "Report", exact: true }).click();
      return (await panel.innerText()).replace(/\s+/g, " ");
    };
    const missed = "Mirrored parts, small reshapes and parts flipped in place can be missed.";
    const contains = (text, yes, no) => {
      for (const words of yes) assert.ok(text.includes(words), words + " is missing: " + text);
      for (const words of no) assert.ok(!text.includes(words), words + " is still there: " + text);
    };
    await p.setViewportSize({ width: 1280, height: 800 });
    await p.goto(root + "compare/?files=1");
    await files(pyramid(5), pyramid(8));
    await compare().click();
    const small = await reported();
    contains(small, [missed, "Surface threshold 0.15 mm", "old mm", "STL, OBJ and BREP default", "Surface samples can miss small changes"],
      ["pyramid", "records", "Compared on this device", " ms", "sub-assembly", "STEP, IGES", "3MF", "URDF compares", "DXF", "Exact STEP"]);
    assert.ok(small.split(" ").length < 130, "the report has " + small.split(" ").length + " words");
    const saved = p.waitForEvent("download");
    await btn("Save Markdown ↓").click();
    const markdown = await readFile(await (await saved).path(), "utf8");
    assert.match(markdown, /pyramid-5\.stl → pyramid-8\.stl[^]*Read both files in [\d.]+ s and compared them in \d+ ms, in this browser\./);
    await open();
    await files(combined("base"), combined("head"));
    await compare().click();
    contains(await reported(), [missed, "a moved sub-assembly shows as each of its parts moving", "STEP, IGES", "Surface samples", "Exact STEP comparison limits"],
      ["records", "STL, OBJ and BREP default", "3MF", "URDF compares", "DXF"]);
    await open();
    await files(base, head);
    await compare().click();
    contains(await reported(), ["at zero joint angles", "URDF compares declared properties"], [missed, "Surface samples", "STEP", "DXF"]);
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await change().waitFor();
    contains(await reported(), ["Five matches need review", "exact STEP pipeline", "1 placement changed", "so it is not listed", "Exact STEP comparison limits", "licensed GPL-3.0"],
      ["Z probe carriage", "records", missed]);
    console.log("the Report tab does not repeat the page");
    for (const [width, old, next, unit] of [[1440, base, head], [390, pyramid(5), pyramid(8), "in"]]) {
      await p.setViewportSize({ width, height: 844 });
      await p.goto(root + "compare/");
      await change().waitFor();
      await open();
      await files(old, next);
      for (const side of unit ? ["Old units", "New units"] : []) await p.getByLabel(side).selectOption(unit);
      await compare().click();
      const row = unit ? p.locator(".change") : mass;
      const verdict = p.locator(".review-state select");
      const show = async () => {
        await picker().waitFor({ state: "hidden" });
        await row.waitFor();
        if (await row.getAttribute("aria-pressed") === "false") await row.click();
      };
      await show();
      await verdict.selectOption("investigate");
      await p.reload();
      await p.getByText("Choose the same revisions and settings to restore saved decisions.").waitFor();
      assert.equal(await p.locator("canvas").count(), 0);
      assert.equal(await p.locator(".report-title h2").textContent(), "Local files");
      await files(old, next);
      for (const side of unit ? ["Old units", "New units"] : []) assert.equal(await p.getByLabel(side).inputValue(), unit);
      await compare().click();
      await show();
      assert.equal(await verdict.inputValue(), "investigate");
    }
    console.log("a reload and another link never show the wrong model");
    // Two files of one part. There is nothing to list, to count or to hide around it.
    for (const [width, height] of [[1280, 800], [390, 844]]) {
      await p.setViewportSize({ width, height });
      await p.goto(root + "compare/?files=1");
      const pair = [pyramid(5), { ...pyramid(8), name: "my_mount-v2.stl" }];
      await files(...pair);
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      const row = p.locator(".change");
      await row.filter({ hasText: "my_mount-v2.stl" }).waitFor();
      if (await row.getAttribute("aria-pressed") === "false") await row.click();
      await p.locator(".model-caption").filter({ hasText: "reshaped: my_mount-v2.stl" }).waitFor();
      const tabs = () => p.getByRole("tab").allTextContents();
      const absent = async (names) => { for (const name of names) assert.equal(await btn(name).count(), 0, name); };
      assert.deepEqual(await tabs(), ["Changes", "Report"]);
      await absent(["Fade others", "Hide", "Isolate"]);
      for (const name of ["Fit", "Clear selection", "Filter"]) assert.ok(await btn(name).isVisible());
      // A link that was copied from the Parts tab with this part hidden.
      await p.locator(".copy-view").click();
      const copied = await p.evaluate(() => navigator.clipboard.readText());
      for (const [tab, hide] of [["parts", "hide=0"], ["bom", "only="]]) {
        await p.goto("about:blank");
        await p.goto(copied.replace("tab=changes", "tab=" + tab + "&" + hide));
        await files(...pair);
        await compare().click();
        await picker().waitFor({ state: "hidden" });
        await row.waitFor();
        assert.equal(await p.getByRole("tab", { selected: true }).textContent(), "Changes");
        assert.equal(await p.getByText("All parts hidden").count(), 0);
        await absent(["Show all", "Undo"]);
      }
    }
    // The next comparison names a flagged part as the list did.
    await p.locator(".review-state select").selectOption("investigate");
    await open();
    await files({ ...pyramid(8), name: "my_mount-v2.stl" }, pyramid(11));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    await p.getByText("Flagged on the previous revision · my_mount-v2.stl.").waitFor();
    console.log("one part has no lists or tools for many");
    assert.deepEqual(errors, []);
    console.log("no browser errors and no request to an unknown site");

    // The graphics context goes away and comes back. The camera does not move.
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(root + "compare/?sample=jubilee-groovemount&view=wipe&pos=100");
    await p.locator(".change").first().waitFor();
    const canvas = p.locator(".viewport canvas"), sentence = p.locator(".viewport [role=status]");
    await p.waitForTimeout(1000);
    assert.equal(await sentence.count(), 0);
    const context = (action) => canvas.first().evaluate((el, action) => {
      window.lostContext ??= el.getContext("webgl2").getExtension("WEBGL_lose_context");
      window.lostContext[action]();
    }, action);
    await context("loseContext");
    await sentence.filter({ hasText: "The 3D view has stopped." }).waitFor();
    await p.locator(".change").first().click();
    assert.equal(await change().count(), 1);
    await btn("Clear selection").click();
    // Overlay keeps this canvas, and side by side has others.
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.waitForTimeout(200);
    assert.equal(await sentence.count(), 1);
    await p.getByLabel("Comparison mode").selectOption("split");
    await sentence.waitFor({ state: "detached" });
    // Another sample has a canvas of its own.
    await p.goto(root + "compare/?sample=jubilee-groovemount&view=wipe&pos=100&again");
    await p.locator(".change").first().waitFor();
    await p.waitForTimeout(1000);
    await context("loseContext");
    await sentence.waitFor();
    await btn("Stealthburner").click();
    await sentence.filter({ hasText: "stopped" }).waitFor({ state: "detached" });
    await p.waitForTimeout(1000);
    assert.equal(await sentence.count(), 0);
    // It is drawn again when the browser gives it back, also when one of two comes first.
    for (const mode of ["wipe", "split"]) {
      await p.goto(root + `compare/?sample=jubilee-groovemount&view=${mode}&pos=100&${mode}`);
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(1000);
      const views = await canvas.count(), before = [];
      for (let i = 0; i < views; i++) before.push(await canvas.nth(i).screenshot());
      const all = (action) => canvas.evaluateAll((list, action) => {
        window.contexts ??= list.map((el) => el.getContext("webgl2").getExtension("WEBGL_lose_context"));
        for (const one of window.contexts) one[action]();
      }, action);
      await all("loseContext");
      await sentence.waitFor();
      await all("restoreContext");
      await sentence.waitFor({ state: "detached" });
      await p.waitForTimeout(500);
      for (let i = 0; i < views; i++) assert.ok(before[i].equals(await canvas.nth(i).screenshot()), mode + " is not drawn again");
    }
    console.log("a lost 3D view says so and returns");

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
      await p.goto(site + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79&hide=3", { referer: from });
      await p.locator(".change[aria-pressed=true]").waitFor();
      for (const name of ["Parts", "Report", "Changes"]) await p.getByRole("tab", { name, exact: true }).click();
      await expect("compare/sample/voron-tap-r6-r8", "https://github.com/");
      await btn("Jubilee").click();
      await p.locator(".change[aria-pressed=true]").filter({ hasText: "Hotend fan" }).waitFor();
      await expect("compare/sample/jubilee-groovemount");
      await p.goto(site + "compare/?files=1#source=https://github.com/acme/secret-robot/pull/4821", { referer: from });
      await expect("compare/files", "https://github.com/");
      await choose("secret.sldprt");
      await p.getByText(/is unsupported/).waitFor();
      await choose("secret-old.obj", "secret-new.obj");
      await btn("Compare in this browser").click();
      await p.getByText(/Could not compare/).waitFor();
      await choose(base, head);
      await btn("Compare in this browser").click();
      await p.locator(".change").filter({ hasText: "mass" }).click();
      await expect("compare/own-files");
      const details = "#" + new URLSearchParams({
        repo: "acme/secret-robot", pr: "4821", run: "9911", base: "a".repeat(40), head: "b".repeat(40),
        old: "secret.stl", new: "secret.stl", unit: "mm", t: "0.15",
      });
      await p.goto(site + "compare/?preview=1&setup=1" + details, { referer: from });
      await btn("Close").click();
      await btn("Retry preview").waitFor();
      await expect("setup", "https://github.com/");
      await p.goto("about:blank");
      await p.goto(site + "compare/?preview=1" + details, { referer: from });
      await btn("Retry preview").click();
      await btn("Retry preview").waitFor();
      await expect("compare/pull-request", "https://github.com/");
      await p.waitForTimeout(300);
      assert.equal(sent.length, blocked ? 0 : views.length);
      assert.ok(referrers.every((address) => address === site), "the address is in a header");
      assert.deepEqual(await context.cookies(), []);
      assert.deepEqual(await p.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]), ["compair:recent-reviews:v1"]);
      assert.deepEqual(errors, []);

      // The workbench has names of its own, also for what it opens in the two-file reader.
      const files = p.getByRole("dialog", { name: "Files and versions" });
      const sample = async (name) => {
        await p.locator(".studio-files-trigger").click();
        await files.getByRole("region", { name: "Try a sample" }).getByRole("button", { name, exact: true }).click();
      };
      const reader = p.locator(".review-shell[data-canonical-review]");
      const changes = p.getByRole("group", { name: "Detected changes" });
      await p.goto("about:blank");
      await p.goto(site + "studio/?files=1#source=https://github.com/acme/secret-robot/pull/4821", { referer: from });
      await expect("studio/files", "https://github.com/");
      const mesh = (height) => ({ name: `secret-${height}.obj`, mimeType: "text/plain",
        buffer: Buffer.from(`v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
      for (const [i, height] of [20, 24].entries()) await files.locator("input[type=file]").nth(i).setInputFiles(mesh(height));
      await files.getByRole("button", { name: "Compare", exact: true }).click();
      await changes.waitFor();
      await expect("studio/own-files");
      await sample("Voron Tap");
      await p.waitForURL(site + "studio/?sample=voron-tap-r6-r8");
      await expect("studio/sample/voron-tap-r6-r8");
      await p.goto(site + "studio/");
      await changes.waitFor();
      await expect("studio/sample/jubilee-groovemount", "");
      await p.locator(".studio-files-trigger").click();
      for (const [i, file] of [base, head].entries()) await files.locator("input[type=file]").nth(i).setInputFiles(file);
      await files.getByRole("button", { name: "Compare", exact: true }).click();
      await reader.locator(".change").first().waitFor();
      await expect("studio/own-files");
      await p.goto(site + "studio/?sample=doomcube-frame");
      await reader.locator(".change").first().waitFor();
      await expect("studio/sample/doomcube-frame", "");
      await btn("GitHub setup").click();
      await expect("setup");
      await btn("Close").click();
      await p.waitForURL((url) => !url.searchParams.has("setup"));
      await p.goto(site + "studio/?preview=1" + details, { referer: from });
      await p.getByText(/Could not (load|download)/).first().waitFor();
      await expect("studio/pull-request", "https://github.com/");
      await p.goto(site + "studio/?sample=gantry-3way");
      await changes.waitFor();
      await expect("studio/sample/gantry-3way", "");
      await p.goto(site + "studio/?preview=1" + details.replaceAll("secret.stl", "secret.dxf"), { referer: from });
      await btn("Retry preview").waitFor();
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
    endlessBrep,
    refusedWebGL,
    withoutWebGL,
    drawings,
    memoryBudget,
    reviewAppearance,
    studioDepthPrecision,
    studioHoverCoalescing,
    studioNativeIntake,
    studioSampleAbort,
    studioClippedPicking,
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
    earlierSaves,
    checkResponsive,
    checkCompactSplit,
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
    await p.goto(root + "compare/?files=1");
    return p;
  };
  const compare = async (p, old, now) => {
    for (const [i, part] of [old, now].entries()) await p.locator("input[type=file]").nth(i).setInputFiles(part);
    await p.getByRole("button", { name: "Compare in this browser" }).click();
  };
  const said = (p, text, timeout) => p.locator(".file-status").filter({ hasText: text }).waitFor({ timeout });
  const readers = (p) => p.evaluate(() => [window.readers, window.stopped]);
  const stays = async (p, names) => {
    assert.equal(await p.locator(".file-dialog").isVisible(), true);
    for (const name of names) assert.equal(await p.locator(".slots").getByText(name).count(), 1, name);
    assert.equal(await p.getByRole("button", { name: "Compare in this browser" }).isEnabled(), true);
    assert.equal(p.crashed, false);
  };
  const stop = "Could not compare. Stopped: reading the old file took more than 195 MB of memory, far more than a file with 1 face should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again, or try the GitHub Action.";
  try {
    // While it reads: the sphere is stopped at its budget, and the next comparison works.
    const p = await open({ memory: 8 });
    await compare(p, file("old.step", sphere), file("new.step", sphere));
    await said(p, stop, 5000);
    await stays(p, ["old.step", "new.step"]);
    assert.deepEqual(await readers(p), [1, 1]);
    await compare(p, ...plates);
    await p.locator(".change").first().waitFor();
    assert.equal(p.crashed, false);
    await p.close();
    // Two readers: the one that passes its budget ends both.
    const padded = sphere.replace("DATA;", "DATA;\n" + "/* padding, because small files have one reader */\n".repeat(12000));
    const two = await open({ memory: 8, cores: 8 });
    await compare(two, file("old.step", padded), file("new.step", padded));
    await said(two, /^Could not compare\. Stopped: reading the (old|new) file took more than 19\d MB of memory, far more than a file with 1 face should need\./, 5000);
    await stays(two, ["old.step", "new.step"]);
    assert.deepEqual(await readers(two), [2, 2]);
    await two.close();
    // Before the start: a device that reports little memory still compares small parts, and starts nothing for large ones.
    const little = await open({ memory: 0.25 });
    await compare(little, ...plates);
    await little.locator(".change").first().waitFor();
    await little.getByRole("button", { name: /Compare files/ }).click();
    await little.evaluate(() => (window.readers = window.stopped = 0));
    await compare(little, file("large-old.step", faces), file("large-new.step", faces));
    await said(little, "Could not compare. These files need about 1 GB of memory to compare, and a comparison on this device may use 450 MB. Nothing was started. Export the changed subassembly from both revisions, or try the GitHub Action.", 2000);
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
      if (refused) await said(q, vendor ? /^Could not compare\. These files need about [2-9](\.\d)? GB of memory to compare, and a comparison on this device may use 800 MB\. Nothing was started\. .*, or use a computer\.$/
        : /^Could not compare\. These files need about 1 GB of memory to compare, and a comparison on this device may use 800 MB\. Nothing was started\. .*, or use a computer\.$/);
      else await q.locator(".file-dialog").waitFor({ state: "hidden" });
      assert.equal((await readers(q))[0], refused ? 0 : 1);
      await q.close();
    }
    console.log("a comparison keeps to its memory budget, and the page says why it did not start or was stopped");
  } finally {
    await browser.close();
  }
}

// The advanced inspector follows the shared preference without recoloring the model viewport.
async function reviewAppearance() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    const p = await context.newPage();
    p.setDefaultTimeout(18000);
    const url = root + "compare/?sample=jubilee-groovemount";
    await p.goto(url);
    await p.locator(".review-shell[data-studio-theme=light]").waitFor();
    await p.locator(".change").first().waitFor();
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const luminance = (rgb) => rgb.map(c => {
      c /= 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    }).reduce((l, c, i) => l + c * [.2126, .7152, .0722][i], 0);
    const contrast = (fg, bg) => {
      const [lo, hi] = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
      return (hi + .05) / (lo + .05);
    };
    const rgb = (color) => color.match(/[\d.]+/g).map(Number).slice(0, 3);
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
    const verify = async (theme) => {
      await p.locator(`.review-shell[data-studio-theme=${theme}]`).waitFor();
      const colors = await p.locator(".review-shell").evaluate(el => {
        const color = (selector, property) => getComputedStyle(el.querySelector(selector))[property];
        return {
          html: document.documentElement.dataset.studioTheme,
          scheme: getComputedStyle(el).colorScheme,
          report: color("#result", "backgroundColor"),
          viewport: color(".viewport", "backgroundColor"),
          title: color(".report-title h2", "color"),
          muted: color(".report-title p", "color"),
        };
      });
      assert.equal(colors.html, theme);
      assert.equal(colors.scheme, theme);
      assert.equal(colors.viewport, "rgb(0, 0, 0)");
      assert.equal(colors.report, theme === "dark" ? "rgb(12, 12, 12)" : "rgb(250, 249, 245)");
      for (const fg of [colors.title, colors.muted]) {
        assert.ok(contrast(rgb(fg), rgb(colors.report)) >= 4.5, `${theme} report text contrast`);
      }
      assert.ok(await p.locator(".studio-topbar").evaluate(el => [...el.querySelectorAll(":scope > div > button")].every(button => {
        const rect = button.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth + 1;
      })), `${theme} top bar controls fit`);
    };
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await btn("Dark mode").click();
      for (const width of [320, 390, 1280]) {
        await p.setViewportSize({ width, height: 900 });
        await verify(theme);
      }
      const sample = p.locator(".models button[aria-pressed=true]");
      await sample.hover();
      assert.ok(await contrastAt(sample) >= 4.5, `${theme} selected sample hover contrast`);
      const mode = p.locator(".mode-select svg");
      await mode.waitFor();
      assert.ok(await contrastAt(mode) >= 3, `${theme} mode icon contrast`);
      const change = p.locator(".change").filter({ hasText: "Hotend fan" });
      if (await change.getAttribute("aria-pressed") !== "true") await change.click();
      const state = p.locator(".review-state select");
      await state.waitFor();
      assert.ok(await contrastAt(state) >= 4.5, `${theme} closed review state contrast`);
      const details = p.locator(".evidence summary");
      await details.hover();
      assert.ok(await contrastAt(details) >= 4.5, `${theme} evidence hover contrast`);
      await btn("Change colors").click();
      await p.locator(".palette-dialog[open]").waitFor();
      const apply = btn("Apply");
      await apply.hover();
      assert.ok(await contrastAt(apply) >= 4.5, `${theme} primary Apply hover contrast`);
      await p.keyboard.press("Escape");
      await p.locator(".palette-dialog").waitFor({ state: "hidden" });
      await p.reload();
      await verify(theme);
    }
    const other = await context.newPage();
    await other.goto(root + "studio/");
    await other.locator(".studio-root[data-studio-theme=dark]").waitFor();
    await btn("Dark mode").click();
    await other.locator(".studio-root[data-studio-theme=light]").waitFor();
    await verify("light");
    await context.close();
    console.log("advanced report appearance persists and shares the workbench preference");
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
      // Conservative upper bound on the world-space displacement of 32 depth units.
      const unit = depth.far * (depth.far - depth.near) / (depth.near * 2 ** depth.bits);
      assert.ok(unit * 32 < 0.05, "polygon offset must not hide a solid part several mm away");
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
    await btn("Reset view").click();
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
    assert.match(await origin.innerText(), /^Generated demo assembly\. .*exact STEP/);
    assert.equal(await p.locator(".studio-pr-scope").count(), 0);
    assert.ok(Object.values(original.review).includes("investigate"));
    await buttons.nth(1).click();
    assert.equal(await buttons.nth(1).getAttribute("aria-pressed"), "true");
    const derived = await download();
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
    // Old Action links still open their original report, then the existing workbench link.
    await p.goto(root + "compare/?preview=1#" + preview);
    await p.getByRole("link", { name: "Open workbench", exact: true }).click();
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
    const files = p.getByRole("dialog", { name: "Files and versions" });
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
    await p.locator(".studio-bottom-bar").getByRole("button",{name:"Reset view",exact:true}).click();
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
    await p.locator(".studio-bottom-bar").getByRole("button",{name:"Reset view",exact:true}).click();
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
    const storeKey = "compair:studio-decisions:v1";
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
      const files = p.getByRole("dialog", { name: "Files and versions" });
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

    {
    // Starting a local batch is transactional: failed/cancelled new drafts
    // leave the installed decision, selected row, category and hidden part intact.
    const installedUrl = p.url();
    const picker = p.getByRole("dialog", { name: "Files and versions" });
    const trigger = p.getByRole("button", { name: /^Files and versions/ });
    const category = p.getByRole("button", { name: "Filter changes by category" });
    const currentRow = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row[aria-pressed=true]");
    await category.click();
    await p.getByRole("option", { name: /Reshaped/ }).click();
    await p.getByRole("button", { name: "Hide selected", exact: true }).click();
    if (!await currentRow.count()) await chooseRow();
    const context = { row: await currentRow.getAttribute("data-review-change"), hidden: await p.locator(".studio-hidden-strip").textContent(), filter: await category.getAttribute("title") };
    const assertContext = async () => {
      assert.equal(p.url(), installedUrl);
      assert.equal(await pressed(), "true");
      assert.equal(await currentRow.getAttribute("data-review-change"), context.row);
      assert.equal(await p.locator(".studio-hidden-strip").textContent(), context.hidden);
      assert.equal(await category.getAttribute("title"), context.filter);
    };
    await trigger.click();
    await picker.getByLabel("Base version name").fill("Draft local label");
    await picker.locator('input[type=file]').nth(1).setInputFiles(mesh(28, "delayed.obj"));
    await p.evaluate(() => { window.holdLocalRead = true; });
    await picker.getByRole("button", { name: "Compare", exact: true }).click();
    await p.waitForFunction(() => typeof window.releaseLocalRead === "function");
    await assertContext();
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await p.evaluate(() => { window.holdLocalRead = false; window.releaseLocalRead(); });
    await assertContext();
    await trigger.click();
    assert.equal(await picker.getByLabel("Base version name").inputValue(), "Draft local label");
    await picker.locator('input[type=file]').nth(1).setInputFiles({ name: "broken.obj", mimeType: "text/plain", buffer: Buffer.from("invalid model") });
    await picker.getByRole("button", { name: "Compare", exact: true }).click();
    await picker.locator(".studio-error-line").waitFor();
    assert.equal(await picker.getByLabel("Base version name").inputValue(), "Draft local label");
    await picker.getByRole("button", { name: "Close modal" }).click();
    await assertContext();
    await p.getByRole("button", { name: "Show all", exact: true }).click();
    await p.getByRole("button", { name: "Clear category filter", exact: true }).click();
    }
    await runLocal([24]);
    // Both local files and prepared samples are accessible in the same dialog.
    const intake = p.locator(".studio-files-trigger");
    const intakeDialog = p.getByRole("dialog", { name: "Files and versions" });
    const samples = intakeDialog.getByRole("region", { name: "Try a sample" });
    const sampleNames = ["Jubilee Extruder", "Gantry · 3 Versions", "Stealthburner CW2", "Voron Tap"];
    const installedUrl = p.url();
    let sampleRequests = 0;
    const onSampleRequest = request => { if (request.url().includes("/samples/")) sampleRequests++; };
    p.on("request", onSampleRequest);
    assert.equal(await p.locator(".studio-topbar-left .studio-files-trigger").count(), 1);
    assert.equal(await p.locator(".studio-sample-trigger").count(), 0);
    await intake.focus();
    await intake.press("Enter");
    await intakeDialog.waitFor();
    assert.equal(await intakeDialog.getByRole("tab", { name: "Local files" }).evaluate(el => document.activeElement === el), true);
    assert.deepEqual(await samples.getByRole("button").allTextContents(), sampleNames);
    assert.equal(await intakeDialog.locator('input[type="file"]').count(), 2);
    await intakeDialog.getByLabel("Base version name").fill("Draft base");
    await intakeDialog.getByRole("tab", { name: "Local files" }).press("ArrowRight");
    assert.equal(await intakeDialog.getByRole("tab", { name: "Pull request" }).getAttribute("aria-selected"), "true");
    await intakeDialog.getByRole("tab", { name: "Pull request" }).press("ArrowLeft");
    await samples.waitFor();
    assert.equal(await intakeDialog.getByLabel("Base version name").inputValue(), "Draft base");
    await p.keyboard.press("Escape");
    await intakeDialog.waitFor({ state: "hidden" });
    assert.equal(await intake.evaluate(el => document.activeElement === el), true);
    assert.equal(sampleRequests, 0, "opening intake does not load any sample");
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    assert.equal(p.url(), installedUrl);

    // Explicit sample cancellation/failure leaves selection, filter, hidden
    // parts, decision, installed URL and unsaved picker drafts intact.
    const category = p.getByRole("button", { name: "Filter changes by category" });
    const hidden = p.locator(".studio-hidden-strip");
    const selectedRow = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row[aria-pressed=true]");
    await p.getByRole("button", { name: "Hide selected", exact: true }).click();
    await chooseRow();
    const originalContext = { filter: await category.getAttribute("title"),
      hidden: await hidden.textContent(), row: await selectedRow.getAttribute("data-review-change") };
    const unchanged = async () => {
      assert.equal(p.url(), installedUrl);
      assert.equal(await category.getAttribute("title"), originalContext.filter);
      assert.equal(await hidden.textContent(), originalContext.hidden);
      assert.equal(await selectedRow.getAttribute("data-review-change"), originalContext.row);
      assert.equal(await flag.getAttribute("aria-pressed"), "true");
    };
    const failedSample = "**/samples/voron-tap-r6-r8/report.json";
    let release, started;
    const gate = new Promise(resolve => { release = resolve; });
    const requested = new Promise(resolve => { started = resolve; });
    await p.route(failedSample, async () => { started(); await gate; });
    await intake.click();
    await samples.getByRole("button", { name: "Voron Tap" }).focus();
    await samples.getByRole("button", { name: "Voron Tap" }).press("Enter");
    await requested;
    await intakeDialog.waitFor({ state: "hidden" });
    assert.equal(await intake.evaluate(el => document.activeElement === el), true);
    await unchanged();
    const sampleResponse = p.waitForEvent("requestfailed", request => request.url().endsWith("/samples/voron-tap-r6-r8/report.json"));
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    await unchanged();
    release();
    assert.match((await sampleResponse).failure()?.errorText ?? "", /ABORTED/);
    await p.unroute(failedSample);
    await p.route(failedSample, route => route.fulfill({ status: 500, body: "" }));
    await intake.click();
    await samples.getByRole("button", { name: "Voron Tap" }).click();
    await p.getByText("Could not load sample. Previous review is unchanged.").waitFor();
    await unchanged();
    await p.unroute(failedSample);
    await intake.click();
    assert.equal(await intakeDialog.getByLabel("Base version name").inputValue(), "Draft base");
    assert.ok(await intakeDialog.getByText("base.obj", { exact: true }).isVisible());
    assert.ok(await intakeDialog.getByText("revision.obj", { exact: true }).isVisible());
    await intakeDialog.getByRole("button", { name: "Close modal" }).click();
    await p.getByRole("button", { name: "Show all", exact: true }).click();
    p.off("request", onSampleRequest);

    // A pending sample must not relabel the reviewed local result. Supersede it
    // with a supported-extension but unreadable pair, then let the sample finish.
    const originalUrl = p.url();
    const assembly = p.locator(".studio-files-trigger");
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
    const delayedSample = "**/samples/stealthburner-cw2/report.json";
    await p.route(delayedSample, async () => {
      sampleRequested();
      await sampleGate;
      // The aborted intercepted request is never completed by this handler.
    });
    await assembly.click();
    await p.getByRole("region", { name: "Try a sample" }).getByRole("button", { name: "Stealthburner CW2" }).click();
    await sampleStarted;
    assert.equal(p.url(), originalUrl);
    assert.doesNotMatch(await assembly.innerText(), /Stealthburner/);
    assert.equal(await assembly.innerText(), originalAssembly);
    const sampleCancelled = p.waitForEvent("requestfailed", request => request.url().endsWith("/samples/stealthburner-cw2/report.json"));
    await p.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([""], "broken-base.obj"));
      transfer.items.add(new File([""], "broken-head.obj"));
      document.querySelector(".studio-workspace").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    const files = p.getByRole("dialog", { name: "Files and versions" });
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
    await p.getByRole("button", { name: /^Files and versions/ }).click();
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
      await p.getByRole("button", { name: /Filter by Match inconclusive/ }).click();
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
    const files = p.getByRole("dialog", { name: "Files and versions" });
    const settings = files.locator(".studio-comparison-settings");
    const inputs = files.locator("input[type=file]");
    const threshold = files.getByLabel("Surface threshold (mm)");
    const baseUnit = files.getByLabel("Base file units");
    const headUnit = i => files.getByLabel(`v${i} file units`);
    const compare = files.getByRole("button", { name: /^Compare(?: \d+ versions)?$/ });
    const openFiles = async () => {
      await p.locator(".studio-files-trigger").click();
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
    assert.doesNotMatch(await limits.locator(".prose-list").innerText(), /URDF|DXF/);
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
    assert.equal(p.url(), root + "studio/?files=1");

    // Closing the picker after draft name edits must not rename the installed
    // review, even if validation rejects the pending batch.
    const assertOriginalNames = async () => {
      const report = await download();
      assert.equal(report.title, correct.title);
      assert.ok(report.notes.includes("Revision: v1"));
      assert.match(await p.locator(".studio-files-trigger").textContent(), /Original.*v1/);
    };
    await openFiles();
    await files.getByLabel("Base version name").fill("Draft base");
    await files.getByLabel("v1 version name").fill("Draft revision");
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
    assert.match(await p.locator(".studio-files-trigger").textContent(), /Draft base.*Draft revision/);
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
    assert.equal(await files.getByLabel("v1 version name").inputValue(), "Reviewed revision");
    await run();
    assert.ok((await download()).notes.includes("Revision: Reviewed revision"), "untouched recompare preserves pane rename");
    await openFiles();
    await files.getByLabel("v1 version name").fill("");
    await files.getByRole("button", { name: "Close modal" }).click();
    assert.ok((await download()).notes.includes("Revision: Reviewed revision"), "clearing a draft does not rename current review");
    await openFiles();
    await run();
    assert.ok((await download()).notes.includes("Revision: v1"), "explicit blank applies on successful comparison");
    await revisions.nth(1).click();
    const third = await download();
    assert.equal(third.title, "old.obj → centimeters.obj");
    assert.ok(third.notes.includes("New file units (unitless input): cm."));
    assert.equal(third.report.changes.length, 0);
    await revisionPanel.getByRole("button", { name: "Rename v2", exact: true }).click();
    const renameOther = revisionPanel.getByRole("textbox", { name: "Rename v2", exact: true });
    await renameOther.fill("Other revision");
    await renameOther.press("Enter");
    await openFiles();
    await expandSettings();
    await files.getByRole("button", { name: "Remove v1" }).click();
    assert.equal(await headUnit(2).inputValue(), "cm");
    assert.equal(await files.getByLabel("v2 version name").inputValue(), "Other revision");
    await run();
    const movedSlot = await download();
    assert.equal(movedSlot.title, "old.obj → centimeters.obj");
    assert.ok(movedSlot.notes.includes("Revision: Other revision"), "untouched rename follows the exact slot, not its former revision index");
    await openFiles();
    await expandSettings();
    await inputs.nth(2).setInputFiles(plate(1, "replacement.obj"));
    assert.equal(await headUnit(2).inputValue(), "mm", "only the replaced file's unit resets");
    assert.equal(await files.getByLabel("v2 version name").inputValue(), "");
    await run();
    const replaced = await download();
    assert.equal(replaced.title, "old.obj → replacement.obj");
    assert.ok(replaced.notes.includes("Revision: v1"), "a replacement file does not inherit the old slot's untouched alias");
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
    const files = p.getByRole("dialog", { name: "Files and versions" });
    const inputs = files.locator("input[type=file]");
    const panel = p.getByRole("group", { name: "Compare revision" });
    const revisions = panel.locator(".studio-panel-rev-btn");
    const hint = p.getByRole("group", { name: "Suggested units" });
    const progress = p.locator(".studio-progress-hud");
    const action = hint.getByRole("button");
    const openFiles = async () => {
      await p.locator(".studio-files-trigger").click();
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
        await p.locator(".studio-files-trigger").focus();
        assert.equal(await p.locator(".studio-files-trigger").evaluate(el => document.activeElement === el), true);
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
    await panel.getByRole("button", { name: "Rename v2", exact: true }).click();
    const name = panel.getByRole("textbox", { name: "Rename v2", exact: true });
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
    await files.getByLabel("v2 version name").fill("Unsaved name");
    await files.locator(".studio-comparison-settings summary").click();
    await files.getByLabel("Surface threshold (mm)").fill("0.25");
    await files.getByRole("button", { name: "Close modal" }).click();

    // Preserve a real selection, filter and hidden part on the installed
    // comparison while the replacement is pending or does not install.
    const category = p.getByRole("button", { name: "Filter changes by category" });
    await p.getByRole("button", { name: /^Filter by / }).first().click();
    const row = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row").first();
    await row.click();
    await p.getByRole("button", { name: "Hide selected", exact: true }).click();
    await row.click();
    const details = p.getByRole("region", { name: "Selected part details" });
    await details.waitFor();
    const originalContext = {
      filter: await category.getAttribute("title"),
      row: await row.getAttribute("data-review-change"),
      hidden: await p.locator(".studio-hidden-strip").textContent(),
      selected: await details.locator(".studio-inspector-title").textContent(),
    };
    const assertContext = async () => {
      assert.equal(await category.getAttribute("title"), originalContext.filter);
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
    await p.getByText(/Holding refit for cancellation/).waitFor();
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
    await p.getByText(/Holding refit for cancellation/).waitFor();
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
    assert.equal(await files.getByLabel("v2 version name").inputValue(), "Unsaved name");
    await files.locator(".studio-comparison-settings summary").click();
    assert.equal(await files.getByLabel("v1 file units").inputValue(), "m");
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
    await p.getByText(/Holding refit for cancellation/).waitFor();
    await p.locator(".studio-files-trigger").click();
    await p.getByRole("region", { name: "Try a sample" }).getByRole("button", { name: "Jubilee Extruder" }).click();
    await p.unroute(worker);
    await p.waitForURL(root + "studio/?sample=jubilee-groovemount");
    await hint.waitFor({ state: "hidden" });
    assert.match((await download()).title, /Jubilee/);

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
    assert.equal(await p.locator(".studio-files-trigger").evaluate(el => document.activeElement === el), true,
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
    assert.equal(await files.getByLabel("Base file units").inputValue(), "m");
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
      for (const y of [.38,.44,.5,.56,.62]) for (const x of [.35,.42,.49,.56,.63,.70]) {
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
      const files = p.getByRole("dialog",{name:"Files and versions"});
      const base = files.getByLabel("Base file",{exact:true});
      const head = files.getByLabel("v1 file",{exact:true});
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
      await choose(base,"Base version name","base.obj");
      await choose(head,"v1 version name","head.obj");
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
          if (typeof url==="string" && url.includes("/samples/voron-tap-r6-r8/")) {
            const signal=init?.signal;
            const item={url,aborted:signal?.aborted??false,hasSignal:!!signal};
            signal?.addEventListener("abort",()=>{item.aborted=true;},{once:true});
            window.sampleFetches.push(item);
          }
          return fetch.call(this,url,init);
        };
      });
      // Keep intercepted asset bodies pending until the browser cancels them.
      await p.route("**/samples/voron-tap-r6-r8/**",()=>{});
      await p.goto(root+"studio/?files=1");
      await p.getByRole("dialog",{name:"Files and versions"}).waitFor();
      await p.keyboard.press("Escape");
      await p.locator(".studio-files-trigger").click();
      await p.getByRole("region",{name:"Try a sample"}).getByRole("button",{name:"Voron Tap",exact:true}).click();
      await p.waitForFunction(()=>window.sampleFetches.length===3 && window.sampleFetches.every(e=>e.hasSignal&&!e.aborted));
      const files=["scene.json","report.json","geometry.bin"];
      const failed=files.map(file=>p.waitForEvent("requestfailed",{predicate:r=>r.url().endsWith("/voron-tap-r6-r8/"+file)}));
      if(action==="cancel") await p.getByRole("button",{name:"Cancel",exact:true}).click();
      if(action==="replace"){
        await p.locator(".studio-files-trigger").click();
        await p.getByRole("region",{name:"Try a sample"}).getByRole("button",{name:"Jubilee Extruder",exact:true}).click();
      }
      if(action==="leave") await p.getByRole("link",{name:SITE_NAME+" home",exact:true}).click();
      await p.waitForFunction(()=>window.sampleFetches.length===3 && window.sampleFetches.every(e=>e.aborted));
      for(const request of await Promise.all(failed)) assert.match(request.failure()?.errorText??"",/ABORTED/);
      if(action==="replace") {
        await p.getByRole("group",{name:"Detected changes"}).waitFor();
        assert.match(await p.locator(".studio-sample-trigger").innerText(), /Jubilee Extruder/);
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
    const files = p.getByRole("dialog", { name: "Files and versions" });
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
    await p.locator(".studio-files-trigger").click();
    const samples = files.getByRole("region", { name: "Try a sample" }).getByRole("button");
    await samples.first().press("ArrowDown");
    assert.ok(await samples.nth(1).evaluate(el => el === document.activeElement));
    let releaseReport;
    const held = new Promise(resolve => { releaseReport = resolve; });
    const requestStarted = p.waitForRequest(url => url.url().endsWith("/samples/jubilee-groovemount/report.json"));
    await p.route("**/samples/jubilee-groovemount/report.json", async route => {
      await held;
      await route.continue();
    });
    await samples.first().click();
    await requestStarted;
    // Old review is still installed, and permitted layout/selection edits
    // must be restored from the successful sample-install boundary.
    assert.equal(p.url(), root + "studio/?files=1");
    const wipe = p.getByRole("button", { name: "Wipe", exact: true });
    const row = list.locator(".studio-list-row").first();
    assert.equal(await wipe.getAttribute("aria-pressed"), "false");
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    await wipe.click();
    await row.click();
    assert.equal(await wipe.getAttribute("aria-pressed"), "true");
    assert.equal(await row.getAttribute("aria-pressed"), "false");
    releaseReport();
    await p.waitForURL(root + "studio/?sample=jubilee-groovemount");
    await list.getByText("19.6 mm · 180°").waitFor();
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
    await list.getByText("19.6 mm · 180°").waitFor();
    await p.goBack();
    await flag.waitFor();
    assert.equal(await flag.getAttribute("aria-pressed"), "false");
    assert.equal(await list.innerText(), edited);
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    assert.equal(await wipe.getAttribute("aria-pressed"), "false");
    console.log("Local review restores selection/layout edits during sample loading and later Back/Forward selection/layout/decision edits");
  } finally { await browser.close(); }
}

// While a sample is open, the top bar has a menu of the samples.
async function studioSampleMenu() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [width, height, touch] of [[1280, 800, false], [820, 1180, true], [390, 844, true], [320, 568, true]]) {
      const p = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
      p.setDefaultTimeout(18000);
      const press = locator => touch ? locator.tap() : locator.click();
      const trigger = p.locator(".studio-sample-trigger");
      const menu = p.getByRole("listbox", { name: "Samples" });
      const opened = async (id, label) => {
        await trigger.getByText(label, { exact: true }).waitFor();
        await p.waitForURL(root + "studio/?sample=" + id);
      };
      const choose = async label => {
        await press(trigger);
        await press(menu.getByRole("option", { name: label, exact: true }));
        assert.equal(await menu.count(), 0);
      };
      await p.goto(root + "studio/");
      await opened("jubilee-groovemount", "Jubilee Extruder");
      await press(trigger);
      assert.deepEqual(await menu.getByRole("option").allTextContents(),
        ["Jubilee Extruder", "Gantry · 3 Versions", "Stealthburner CW2", "Voron Tap"]);
      assert.equal(await menu.locator("[aria-selected=true]").textContent(), "Jubilee Extruder");
      assert.ok(await menu.evaluate(el => {
        const box = el.getBoundingClientRect(), last = el.lastElementChild.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && last.height >= 40 &&
          el.contains(document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2));
      }), `the menu is clipped or covered at ${width}px`);
      await press(p.locator(".studio-files-trigger"));
      await p.getByRole("dialog", { name: "Files and versions" }).waitFor();
      assert.equal(await menu.count(), 0, "the menu stays open under the files window");
      await p.keyboard.press("Escape");

      const entries = await p.evaluate(() => history.length);
      await choose("Voron Tap");
      await opened("voron-tap-r6-r8", "Voron Tap");
      await choose("Gantry · 3 Versions");
      await opened("gantry-3way", "Gantry · 3 Versions");
      assert.equal(await p.evaluate(() => history.length), entries, "switching samples adds no history entry");
      if (touch) {
        await p.close();
        continue;
      }

      await trigger.focus();
      for (const key of ["Enter", "Home", "ArrowDown", "ArrowDown", "Enter"]) await p.keyboard.press(key);
      await opened("stealthburner-cw2", "Stealthburner CW2");
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
      await p.keyboard.press("Enter");
      await menu.waitFor();
      await p.keyboard.press("Escape");
      assert.equal(await menu.count(), 0);
      assert.ok(await trigger.evaluate(el => el === document.activeElement));

      // The current sample, chosen while another one loads, stays.
      let release;
      const held = new Promise(resolve => { release = resolve; });
      const slow = "**/samples/voron-tap-r6-r8/report.json";
      await p.route(slow, async route => { await held; await route.continue(); });
      const asked = p.waitForRequest(slow);
      await choose("Voron Tap");
      await asked;
      await choose("Stealthburner CW2");
      release();
      await p.waitForTimeout(2000);
      await opened("stealthburner-cw2", "Stealthburner CW2");
      await p.unroute(slow);

      // The inspector stays closed here, so its count takes room in the top bar too.
      await p.getByRole("button", { name: "Collapse inspector", exact: true }).click();
      for (const label of ["Jubilee Extruder", "Gantry · 3 Versions", "Stealthburner CW2", "Voron Tap"]) {
        await p.setViewportSize({ width: 700, height });
        await choose(label);
        await trigger.getByText(label, { exact: true }).waitFor();
        await p.locator(".studio-badge-count").waitFor();
        for (const wide of [700, 820, 1024, 1100, 1180, 1280, 1440]) {
          await p.setViewportSize({ width: wide, height });
          assert.deepEqual(await trigger.locator(".studio-files-trigger-name").evaluate(el => {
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
      assert.equal(await menu.getByRole("option").count(), 4);
      assert.equal(await menu.locator("[aria-selected=true]").count(), 0);
      await p.close();
    }
    console.log("the menu of samples names the sample at every width and switches by mouse, touch and keyboard");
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
    const picker = p.getByRole("dialog", { name: "Files and versions" });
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
    const trigger = p.getByRole("button", { name: "Pull request files" });
    await trigger.click();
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
    await trigger.click();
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


// Switching from a large mixed listing into the separate report viewer
// preserves the selected pins, but the browser history holds a one-pair link.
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
    await p.context().route(`https://raw.githubusercontent.com/${repo}/**`, route => {
      const url = route.request().url(); raw.push(url);
      const old = url.includes(base);
      return route.fulfill({ headers: { "access-control-allow-origin": "*" },
        body: url.endsWith("robot.urdf") ? readFileSync(fixture(old ? "arm-v1.urdf" : "arm-v2.urdf")) : model(old ? 20 : 24) });
    });
    await p.goto(root + "studio/?files=1");
    const picker = p.getByRole("dialog", { name: "Files and versions" });
    await picker.getByRole("tab", { name: "Pull request" }).click();
    await picker.getByRole("textbox", { name: "GitHub pull request URL" }).fill(`https://github.com/${repo}/pull/1`);
    await picker.getByRole("button", { name: "Open pull request" }).click();
    await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    const scope = p.getByRole("region", { name: "Pull request review scope" });
    assert.equal(await scope.getByRole("status").textContent(), "Pair 3 of 5 listed");
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice().sort(), pairUrls(names[2]));
    const trigger = p.getByRole("button", { name: "Pull request files" });
    await trigger.click();
    const select = picker.locator("#studio-pr-file");
    assert.deepEqual(await select.locator("option").allTextContents(), ["robot.urdf (report viewer)", "drawing.dxf (report viewer)", ...names.slice(2)]);
    assert.equal(await select.inputValue(), "2");
    await picker.getByText("Robot and drawing pairs open in a new tab.", { exact: true }).waitFor();
    assert.match(await select.getAttribute("aria-describedby"), /studio-pr-route-note/);
    await select.selectOption("0");
    await picker.getByText("robot.urdf uses the two-file reviewer. Your current comparison stays open.", { exact: true }).waitFor();
    const separate = picker.getByRole("link", { name: /Open review in Studio/ });
    await separate.waitFor();
    const href = new URL(await separate.getAttribute("href"), root);
    assert.ok(href.pathname.endsWith("/studio/"));
    assert.equal(href.searchParams.get("review"), "pair");
    assert.equal(await separate.getAttribute("target"), "_blank");
    assert.equal(await scope.getByRole("status").textContent(), "Pair 3 of 5 listed");
    assert.equal(await select.inputValue(), "2");
    assert.deepEqual(raw.slice().sort(), pairUrls(names[2]));
    const [reader] = await Promise.all([
      p.context().waitForEvent("page"),
      separate.press("Enter"),
    ]);
    await reader.waitForURL(url => url.pathname.endsWith("/studio/") && url.searchParams.get("review") === "pair");
    const pin = new URLSearchParams(new URL(reader.url()).hash.slice(1));
    assert.deepEqual(pin.getAll("old"), [names[0]]);
    assert.deepEqual(pin.getAll("new"), [names[0]]);
    assert.equal(pin.get("index"), "0");
    assert.equal(pin.get("total"), "5");
    assert.equal(pin.get("base"), base);
    assert.equal(pin.get("head"), head);
    await reader.getByText("Showing 1 of 5 CAD files.", { exact: true }).waitFor();
    await reader.locator(".pr-preview .change").first().waitFor();
    assert.equal(await reader.locator(".report-title h2").textContent(), names[0]);
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice(2).sort(), pairUrls(names[0]));
    const modelRequests = raw.length;
    await reader.close();
    assert.equal(await scope.getByRole("status").textContent(), "Pair 3 of 5 listed");
    assert.deepEqual(await select.locator("option").allTextContents(), ["robot.urdf (report viewer)", "drawing.dxf (report viewer)", ...names.slice(2)]);
    assert.equal(await select.inputValue(), "2");
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    assert.equal(await scope.getByRole("status").textContent(), "Pair 1 of 1 listed · 5 CAD files · 4 not listed");
    assert.equal(api.length, 2);
    assert.deepEqual(raw.slice(modelRequests).sort(), pairUrls(names[2]));
    await trigger.click();
    assert.deepEqual(await select.locator("option").allTextContents(), [names[2]]);
    await picker.getByText("Only this pinned pair is listed. Reopen the PR to see the others.", { exact: true }).waitFor();
    assert.match(await select.getAttribute("aria-describedby"), /studio-pr-route-note/);
    console.log("mixed PR robot route retains exact pins, honest coverage and reload listing guidance");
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
    const files = p.getByRole("navigation", { name: "Changed files" }).getByRole("button");
    const scope = page => page.getByRole("region", { name: "Pull request review scope" });
    const reasons = async (page, path) => {
      await scope(page).getByText("Reasons").click();
      assert.equal(await scope(page).locator("li bdi").textContent(), path);
      assert.equal(await scope(page).locator("li").textContent(), `${path} (added)`);
    };
    const target = name => p.getByRole("link", { name }).getAttribute("target");
    const openReader = async pr => {
      await p.goto(root + "compare/?files=1");
      await p.getByLabel(/public pull request/).fill(link(pr));
      await p.getByLabel(/public pull request/).press("Enter");
      await p.locator(".change").first().waitFor();
    };
    const picker = p.getByRole("dialog", { name: "Files and versions" });
    const select = picker.locator("#studio-pr-file");
    const paste = async pr => {
      await picker.getByRole("tab", { name: "Pull request" }).click();
      await picker.getByRole("textbox", { name: "GitHub pull request URL" }).fill(link(pr));
      await picker.getByRole("button", { name: "Open pull request" }).click();
    };

    await openReader(1);
    assert.deepEqual(await files.allTextContents(), names);
    assert.deepEqual(raw.slice().sort(), pairUrls(names[0]));
    await files.nth(3).click();
    await p.locator(`#result h2[title="${names[3]}"]`).waitFor();
    await p.locator(".change").first().waitFor();
    assert.deepEqual(raw.slice(2).sort(), pairUrls(names[3]));
    assert.equal(await scope(p).getByRole("status").textContent(), "Pair 4 of 4 listed · 5 CAD files · 1 not listed");
    assert.deepEqual(new URLSearchParams(new URL(p.url()).hash.slice(1)).getAll("new"), [names[3]]);
    assert.equal(await target("Open review in Studio"), "_blank");

    await p.goto(root + "studio/?files=1");
    await paste(1);
    await select.selectOption("3");
    await picker.getByText("This pull request uses the two-file reviewer.", { exact: true }).waitFor();
    const separate = picker.getByRole("link", { name: /Open review in Studio/ });
    const href = new URL(await separate.getAttribute("href"), root);
    assert.deepEqual(new URLSearchParams(href.hash.slice(1)).getAll("new"), [names[3]]);
    assert.equal(await select.locator("option").count(), 4);
    assert.equal(raw.length, 4, "listing a pair does not fetch it");
    const [tab] = await Promise.all([p.context().waitForEvent("page"), separate.click()]);
    await tab.locator(".change").first().waitFor();
    await reasons(tab, unpaired);
    await tab.close();

    await p.goto(root + "studio/?files=1");
    await paste(2);
    await p.locator(".change").first().waitFor();
    assert.equal(await scope(p).getByRole("status").textContent(), "Pair 1 of 1 listed · 2 CAD files · 1 not listed");
    await reasons(p, "new/b.urdf");

    // A list that was looked at over an open review does not replace its files.
    await p.goto(root + "studio/?files=1");
    await paste(3);
    await p.waitForFunction(() => document.querySelector(".studio-share-btn:enabled"));
    const trigger = p.getByRole("button", { name: "Pull request files" });
    await trigger.click();
    await paste(1);
    await separate.waitFor();
    assert.equal(await select.locator("option").count(), 4);
    await picker.getByRole("button", { name: "Close modal" }).click();
    await trigger.click();
    assert.deepEqual(await select.locator("option").allTextContents(), ["one.obj", "two.obj"]);
    assert.equal(await separate.count(), 0);
    assert.equal(await picker.getByRole("textbox", { name: "GitHub pull request URL" }).inputValue(), link(3));

    await openReader(4);
    const inSight = () => p.locator(".preview-files").evaluate(row => {
      const open = row.querySelector('[aria-pressed="true"]').getBoundingClientRect(), frame = row.getBoundingClientRect();
      return open.left >= frame.left - 1 && open.right <= frame.right + 1;
    });
    const jump = p.getByRole("combobox", { name: "Jump to file" });
    for (const [width, height, pick] of [[1440, 900, 150], [390, 844, 199]]) {
      await p.setViewportSize({ width, height });
      await jump.selectOption(String(pick));
      await p.locator(`#result h2[title="${many[pick]}"]`).waitFor();
      assert.ok(await inSight(), `${many[pick]} is in sight at ${width}px`);
      const box = await jump.boundingBox();
      assert.ok(box.width > 40 && box.x >= 0 && box.x + box.width <= width, `the file menu is on the page at ${width}px`);
    }

    await openReader(5);
    assert.equal(await target("Open workbench"), "_blank");
    // A model review keeps its reasons over a reload and from the recent list.
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(root + "studio/?files=1");
    await paste(6);
    await reasons(p, "new/extra.stl");
    await p.reload({ waitUntil: "domcontentloaded" });
    await reasons(p, "new/extra.stl");
    await p.goto(root + "studio/?files=1");
    await picker.getByRole("tab", { name: /^Recent/ }).click();
    await p.locator(".studio-recent-review").filter({ hasText: `${repo} #6` }).click();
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
      const picker = page.getByRole("dialog", { name: "Files and versions" });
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
    const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) <= 0.0002 * Math.max(1, Math.abs(value), Math.abs(b[i])));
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
      await p.getByRole("button", { name: "Reset view", exact: true }).click();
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
    await animated.getByRole("button", { name: "Reset view", exact: true }).click();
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
    const trigger = p.getByRole("button", { name: /^Files and versions/ });
    const picker = p.getByRole("dialog", { name: "Files and versions" });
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
    const cube = (name, [x,y,z], r) => {
      const vs = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const faces = [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[4,1,5,8]];
      return `o ${name}\n` + vs.map(([a,b,c]) => `v ${x+a*r} ${y+b*r} ${z+c*r}\n`).join("") +
        faces.map(f => "f " + f.map(i => i-9).join(" ") + "\n").join("");
    };
    const anchor = cube("anchor", [0,0,-7],1);
    const front = cube("front", [-14.5,-10,8.5],3);
    const rear = cube("rear", [14.5,10,-8.5],3);
    const obj = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
    await p.goto(root + "studio/?files=1");
    const files = p.getByRole("dialog", { name: "Files and versions" });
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
    const center = async () => {
      const b = await canvas.boundingBox();
      return {x:b.x+b.width/2,y:b.y+b.height/2};
    };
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
    const a = await center();
    await p.mouse.move(a.x-2,a.y);
    await p.mouse.move(a.x,a.y);
    await p.locator(".studio-hover-tip-name").filter({hasText:/^Front$/}).waitFor();
    await p.mouse.click(a.x,a.y);
    await p.waitForFunction(() => [...document.querySelectorAll(".studio-list-row[aria-pressed=true]")].some(el=>el.textContent.includes("Front")));
    await p.keyboard.press("Escape");
    await btn("Reset view").click();
    const frontFrame = await p.evaluate(() => window.pickFrame.sequence);
    await slider.press("Home");
    for (let i=0;i<10;i++) await slider.press("Shift+ArrowRight");
    await p.waitForFunction(() => document.querySelector('[aria-label="Before and after wipe position"]').getAttribute("aria-valuenow")==="50");
    await rendered(4, frontFrame);
    const b = await center();
    assert.deepEqual(b,a);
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
