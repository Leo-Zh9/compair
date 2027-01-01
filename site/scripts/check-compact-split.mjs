import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";

export async function checkCompactSplit() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", hasTouch: true, acceptDownloads: true });
    p.setDefaultTimeout(30000);
    // Observe the actual WebGL model-view matrix used for each draw. The test
    // files have one stationary mesh each, so this directly measures camera pose.
    await p.addInitScript(() => {
      const locations = new WeakMap(), matrices = new WeakMap(), programs = new WeakMap();
      window.splitViewMatrices = {};
      for (const Type of [WebGLRenderingContext, WebGL2RenderingContext]) {
        const proto = Type.prototype;
        const getLocation = proto.getUniformLocation;
        const setMatrix = proto.uniformMatrix4fv;
        const useProgram = proto.useProgram;
        proto.getUniformLocation = function(program, name) {
          const location = getLocation.call(this, program, name);
          if (location && name === "modelViewMatrix") locations.set(location, program);
          return location;
        };
        proto.useProgram = function(program) {
          programs.set(this, program);
          return useProgram.call(this, program);
        };
        proto.uniformMatrix4fv = function(location, transpose, data, ...rest) {
          const program = locations.get(location);
          if (program) matrices.set(program, Array.from(data).slice(0, 16));
          return setMatrix.call(this, location, transpose, data, ...rest);
        };
        // Three caches unchanged uniforms; record the matrix even when it is
        // reused from the previous draw rather than uploaded again.
        for (const method of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
          const draw = proto[method];
          if (!draw) continue;
          proto[method] = function(...args) {
            const values = matrices.get(programs.get(this));
            if (values) {
              const rect = [...this.getParameter(this.VIEWPORT)];
              const key = rect.join(",");
              const last = window.splitViewMatrices[key];
              const changed = !last || values.some((x, i) => Math.abs(x - last.values[i]) > 0.0001);
              window.splitViewMatrices[key] = { rect, values, changedAt: changed ? performance.now() : last.changedAt };
            }
            return draw.apply(this, args);
          };
        }
      }
    });
    const btn = name => p.getByRole("button", { name, exact: true });
    await p.goto(root + "studio/?files=1");
    const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    await picker.waitFor();
    for (let i = 0; i < 3; i++) await btn("Add version").click();
    for (let i = 0; i < 5; i++) {
      const height = 20 + i * 2;
      await picker.locator("input[type=file]").nth(i).setInputFiles({
        name: `version-${i}.obj`, mimeType: "text/plain",
        buffer: Buffer.from(`o part\nv 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`),
      });
    }
    await btn("Compare 5 versions").click();
    await picker.waitFor({ state: "hidden" });
    await btn("Side by side").click();
    const panes = p.locator(".studio-split-pane");
    await panes.nth(4).waitFor();
    assert.equal(await panes.count(), 5);
    assert.equal(await p.locator(".studio-stage-fallback").count(), 0, "WebGL active");
    const header = index => panes.nth(index).locator(".studio-pane-header");
    const visible = () => p.locator(".studio-split-pane:visible");
    const grid = p.locator(".studio-split-grid");
    const selector = p.getByRole("combobox", { name: "Visible revision" });
    const openInspector = () => p.getByRole("button", { name: /Open inspector panel/ }).click();
    const closeInspector = () => btn("Collapse inspector").click();
    await header(3).click();
    assert.equal(await header(3).getAttribute("aria-pressed"), "true");
    const row = p.locator(".studio-list-row").first();
    await row.click();
    await btn("Flag").click();
    await closeInspector();
    console.log("five revisions loaded and flagged");

    // Independent pane cameras remain mounted across resize and selected revision changes.
    await btn("Sync views").click();
    const canvas = index => panes.nth(index).locator(".studio-pane-canvas");
    const viewMatrix = async (index, settled = false) => {
      const box = await canvas(index).boundingBox();
      const main = await p.locator(".studio-stage-inner canvas").boundingBox();
      const pixelRatio = await p.locator(".studio-stage-inner canvas").evaluate(el => el.width / el.clientWidth);
      const rect = [(box.x - main.x) * pixelRatio, (main.y + main.height - box.y - box.height) * pixelRatio, box.width * pixelRatio, box.height * pixelRatio];
      const observed = await p.waitForFunction(({ rect, settled }) => Object.values(window.splitViewMatrices).find(entry =>
        entry.rect.every((value, i) => Math.abs(value - rect[i]) <= 2) &&
        (!settled || performance.now() - entry.changedAt > 1000)), { rect, settled });
      const { values } = await observed.jsonValue();
      assert.equal(values.length, 16);
      return values;
    };
    const samePose = (actual, expected, message) => {
      const distance = Math.max(...actual.map((x, i) => Math.abs(x - expected[i])));
      assert.ok(distance < 0.05, `${message}: max view-matrix delta ${distance}; expected ${expected}; observed ${actual}`);
    };
    const turn = async index => {
      const b = await canvas(index).boundingBox();
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 18, y + 25, { steps: 5 });
      await p.mouse.up();
      await p.mouse.move(3, 3);
      // OrbitControls damping runs on demand until motion settles.
      await viewMatrix(index, true);
    };
    const initial = await viewMatrix(2);
    await turn(2);
    await turn(3);
    const cameras = [await viewMatrix(2, true), await viewMatrix(3, true)];
    assert.ok(cameras[0].some((x, i) => Math.abs(x - initial[i]) > 0.1), "real rendered camera changed with orbit");
    console.log("independent cameras rotated");

    const verify = async (width, height, arrangement, count) => {
      await p.setViewportSize({ width, height });
      await p.locator(`.studio-split-grid[data-arrangement=${arrangement}]`).waitFor();
      assert.equal(await panes.count(), 5, "all revision nodes kept mounted");
      assert.equal(await visible().count(), count, `${width}x${height}: rendered pane count`);
      assert.equal(await header(3).getAttribute("aria-pressed"), "true", "orientation does not change revision");
      assert.ok(await grid.evaluate(el => {
        const bar = document.querySelector(".studio-bottom-bar").getBoundingClientRect();
        return el.getBoundingClientRect().bottom <= bar.top;
      }), "comparison area does not sit under controls");
      if (count === 2) {
        assert.ok(await selector.evaluate(el => {
          const b = el.getBoundingClientRect();
          return b.height >= 32 && b.width > 30 && b.left >= 0 && b.right <= innerWidth + 1;
        }), "visible revision selector fits");
        assert.equal(await selector.inputValue(), "v3");
        assert.equal(await selector.locator("option").count(), 4);
        assert.match(await p.locator(".studio-split-revisions [role=status]").innerText(), /2 of 5 views · Revision 3 of 4/);
        assert.ok(await visible().locator(".studio-pane-canvas").evaluateAll(elements => elements.every(el => {
          const b = el.getBoundingClientRect();
          return b.width >= 150 && b.height >= 135 && b.left >= 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1;
        })), `${width}x${height}: two usable unclipped panes`);
      }
      console.log(`${width}x${height}: ${count} visible panes`);
    };
    await verify(667, 375, "paired-columns", 2);
    await verify(844, 390, "paired-columns", 2);
    await verify(834, 1194, "paired-columns", 2);
    await verify(320, 568, "paired-rows", 2);
    await verify(430, 320, "paired-columns", 2);
    await p.evaluate(() => { window.splitViewMatrices = {}; });
    await verify(1440, 900, "all", 5);
    await p.waitForTimeout(1500);
    samePose(await viewMatrix(2, true), cameras[0], "hidden independent camera preserved on rotation");
    samePose(await viewMatrix(3, true), cameras[1], "active independent camera preserved on rotation");
    await verify(2560, 1080, "all", 5);
    await verify(667, 375, "paired-columns", 2);

    // Explicit selection is the existing revision switch, not a change to stored reviews.
    await openInspector();
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    assert.equal(await btn("Flag").getAttribute("aria-pressed"), "true");
    await closeInspector();
    await selector.selectOption("v2");
    assert.equal(await header(2).getAttribute("aria-pressed"), "true");
    await selector.focus();
    await p.keyboard.press("ArrowDown");
    assert.equal(await selector.inputValue(), "v3");
    assert.equal(await header(3).getAttribute("aria-pressed"), "true");
    await p.getByRole("button", { name: /Open inspector panel/ }).tap();
    await row.click();
    assert.equal(await btn("Flag").getAttribute("aria-pressed"), "true", "revision decision was retained");
    await closeInspector();
    await btn("Share link").click();
    const saved = p.waitForEvent("download");
    await btn("Save JSON").click();
    const report = JSON.parse(await readFile(await (await saved).path(), "utf8"));
    assert.equal(report.title, "version-0.obj → version-3.obj");
    assert.ok(Object.values(report.review).includes("investigate"));
    await btn("Close share dialog").click();
    await p.locator(".studio-open-trigger").click();
    await p.getByRole("menuitem", { name: /^(Change files|Choose another file)/ }).click();
    await picker.waitFor();
    assert.equal(await picker.locator(".studio-file-slot[data-filled=true]").count(), 5);
    await btn("Close modal").click();
    console.log("compact comparisons retain five file revisions, cameras and decisions across displays");
  } finally {
    await browser.close();
  }
}
