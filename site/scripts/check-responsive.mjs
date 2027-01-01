import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkThemeFoundation } from "./check-theme-foundation.mjs";

// CSS viewport sizes, not a claim of hardware/browser certification. Half-width
// desktop viewports exercise the reflow expected at 200% browser zoom.
const touchSizes = [[320, 568], [360, 640], [390, 844], [430, 932], [568, 320], [844, 390], [768, 1024], [834, 1194], [1024, 768]];
// The format line ends the first screen of the homepage on tablets and desktops.
const homeSizes = [[820, 1180], [1180, 820], [1280, 720], [1366, 768], [1536, 864], [2560, 1440], [700, 500], [700, 720]];
const desktopSizes = [[1280, 800], [1440, 900], [1920, 1080], [2560, 1080], [640, 400], [720, 450]];

// A mobile inspector becomes a normal panel rather than closing on desktop.
export async function checkDrawerFocus(browser, root) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  p.setDefaultTimeout(30000);
  try {
    const plate = (unit, name, height = 4) => ({ name, mimeType: "text/plain", buffer: Buffer.from("o plate\n" +
      [0, 1, 2, 3, 4, 5, 6, 7].map(i => `v ${(i & 1) * 80 / unit} ${(i & 2) * 30 / unit} ${((i & 4) ? height : 0) / unit}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 4 8 7", "1 5 7 3", "2 4 8 6"].map(f => `f ${f}\n`).join("")) });
    await p.goto(root + "studio/?files=1");
    const files = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
    const inputs = files.locator("input[type=file]");
    await files.getByRole("button", { name: "Add version", exact: true }).click();
    await inputs.nth(0).setInputFiles(plate(1000, "base-meters.obj"));
    await inputs.nth(1).setInputFiles(plate(1, "first.obj"));
    await inputs.nth(2).setInputFiles(plate(1, "second.obj", 5));
    await files.getByRole("button", { name: "Compare 3 versions", exact: true }).click();
    await files.waitFor({ state: "hidden" });
    const revisions = p.getByRole("group", { name: "Compare revision" }).locator(".studio-panel-rev-btn");
    await revisions.nth(1).click();
    const action = p.getByRole("group", { name: "Suggested units" }).getByRole("button");
    await action.waitFor();
    const panel = p.locator(".studio-panel");
    const trigger = p.getByRole("button", { name: /inspector panel/i });
    await p.setViewportSize({ width: 568, height: 320 });
    await p.getByRole("dialog", { name: "Inspector", exact: true }).waitFor();
    await action.scrollIntoViewIfNeeded();
    await action.focus();
    assert.equal(await action.evaluate(el => document.activeElement === el), true);
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForFunction(() => document.querySelector(".studio-panel")?.getAttribute("aria-modal") === null);
    // Let the drawer cleanup finish, not just the breakpoint layout.
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await action.evaluate(el => document.activeElement === el), true,
      "visible unit action retains keyboard focus as drawer becomes a desktop panel");
    // Genuine dismissal still restores focus. The drawer also keeps keyboard
    // focus inside while it is modal.
    await p.setViewportSize({ width: 568, height: 320 });
    await p.getByRole("dialog", { name: "Inspector", exact: true }).waitFor();
    await action.focus();
    await p.locator(".studio-open-trigger").focus();
    assert.equal(await panel.evaluate(el => el.contains(document.activeElement)), true);
    await action.focus();
    await p.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate(el => document.activeElement === el), true,
      "Escape restores focus to the inspector trigger");
    await trigger.click();
    await p.getByRole("dialog", { name: "Inspector", exact: true }).waitFor();
    await p.getByRole("button", { name: "Collapse inspector", exact: true }).click();
    await panel.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate(el => document.activeElement === el), true,
      "close still restores focus to the inspector trigger");
    console.log("inspector focus survives desktop resize and returns on dismissal");
  } finally {
    await p.close();
  }
}

export async function checkResponsive() {
  // The full review suite separately exercises the 3D renderer. Disable it here
  // so this layout matrix does not allocate a GPU-sized canvas for every resize.
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    await checkDrawerFocus(browser, root);
    for (const [sizes, touch] of [[touchSizes, true], [desktopSizes, false]]) {
      const p = await browser.newPage({ viewport: { width: sizes[0][0], height: sizes[0][1] }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
      p.setDefaultTimeout(18000);
      let context = "";
      const errors = [];
      p.on("pageerror", e => errors.push(e.message));
      const resize = async ([width, height], theme, route) => {
        context = `${route} ${theme} ${width}x${height} ${touch ? "touch" : "pointer"}`;
        await p.setViewportSize({ width, height });
        assert.equal(await p.evaluate(() => innerWidth), width, `${context}: viewport meta`);
        const chrome = await p.evaluate(() => ({
          theme: [...document.querySelectorAll('meta[name="theme-color"]')].map(meta => meta.content),
          scheme: [...document.querySelectorAll('meta[name="color-scheme"]')].map(meta => meta.content),
          applied: getComputedStyle(document.documentElement).colorScheme,
        }));
        assert.deepEqual(chrome, { theme: [theme === "dark" ? "#050505" : "#FAF9F5"], scheme: [theme], applied: theme }, `${context}: browser chrome follows review theme`);
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${context}: page overflow`);
      };
      const fits = async (selector, vertical = true) => {
        const bad = await p.locator(selector).evaluateAll((nodes, vertical) => nodes.flatMap(el => {
          const b = el.getBoundingClientRect();
          if (!b.width || !b.height) return [el.getAttribute("aria-label") || el.className || el.tagName];
          const clipped = b.left < -1 || b.right > innerWidth + 1 || (vertical && (b.top < -1 || b.bottom > innerHeight + 1));
          return clipped ? [`${el.getAttribute("aria-label") || el.className || el.tagName}: ${[b.left, b.top, b.right, b.bottom].map(Math.round)}`] : [];
        }), vertical);
        assert.deepEqual(bad, [], `${context}: ${selector}`);
      };
      const contained = async selector => {
        assert.ok(await p.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${context}: ${selector} clips content`);
      };
      await p.goto(root);
      await p.getByRole("heading", { level: 1 }).waitFor();
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") {
          const toggle = p.getByRole("button", { name: "Switch to dark theme" });
          if (touch) await toggle.tap();
          else await toggle.click();
        }
        await p.locator(`.home[data-studio-theme=${theme}]`).waitFor();
        for (const size of [...sizes, ...homeSizes]) {
          await resize(size, theme, "Home");
          if (size[0] >= 700 && size[1] >= 500) {
            const off = await p.locator(".formats-band").evaluate(el => el.getBoundingClientRect().bottom - innerHeight);
            assert.ok(Math.abs(off) <= 2, `${context}: format line is ${off}px off the bottom edge`);
          }
          await fits(".home-bar a, .home-theme-btn");
          await fits(".home-main, .assembly-stage, .formats-band, .pr-actions, .home-footer a", false);
          await contained(".pr-actions");
          assert.ok(await p.locator(".format-suffixes").evaluate(el => el.scrollWidth <= el.clientWidth || getComputedStyle(el).overflowX === "auto"), `${context}: format strip must remain scrollable`);
        }
      }
      // Use a real sample so the comparison controls, report download, and
      // inspector exist, not just the empty upload shell.
      await p.setViewportSize({ width: 1280, height: 800 });
      await p.goto(root + "studio/?sample=jubilee-groovemount");
      await p.getByRole("region", { name: "Review progress" }).waitFor();
      const btn = name => p.getByRole("button", { name, exact: true });
      const bar = ".studio-bottom-bar button:visible"; // phones have no Pan and no lights
      await btn("Collapse inspector").click();
      for (const theme of ["dark", "light"]) {
        if (theme === "light") await btn("Dark mode").click();
        await p.locator(`.studio-root[data-studio-theme=${theme}]`).waitFor();
        for (const size of sizes) {
          await resize(size, theme, "Studio");
          await fits(".studio-topbar-left button, .studio-topbar-right button:visible, .studio-layout-btn, " + bar);
          await contained(".studio-topbar-left");
          await contained(".studio-mode-group");
          assert.ok(await p.locator(".studio-new-btn").evaluate(el => el.clientWidth >= 28), `${context}: file intake collapsed`);
          if (size[0] < 640) assert.equal(await btn("Keyboard shortcuts").count(), 0, `${context}: a phone has no keyboard shortcuts`);
          else {
            await btn("Keyboard shortcuts").click();
            await fits(".studio-shortcuts-popover");
            await p.locator(".studio-shortcut-row").last().scrollIntoViewIfNeeded();
            await fits(".studio-shortcut-row:last-child", false);
            await btn("Keyboard shortcuts").click();
          }
          if (touch || size[0] <= 900) {
            const small = await p.locator(".studio-topbar :is(a, button):visible, " + bar).evaluateAll(nodes => nodes.flatMap(el => {
              const b = el.getBoundingClientRect();
              return Math.min(b.width, b.height) < 43.5 ? [`${el.getAttribute("aria-label") || el.textContent}: ${b.width}x${b.height}`] : [];
            }));
            assert.deepEqual(small, [], `${context}: controls for a finger`);
          }
          await btn("Share link").click();
          await fits(".studio-share-popover");
          await btn("Save JSON").scrollIntoViewIfNeeded();
          await btn("Close share dialog").click();
          await btn("Wipe").click();
          await fits(".studio-tray, .studio-ruler, .studio-vernier-input");
          await btn("Standard").click();
          await btn("Side by side").click();
          await fits(bar);
          await btn("Single view").click();
          await p.getByRole("button", { name: /Open inspector panel/ }).click();
          await fits(".studio-panel");
          await p.getByRole("region", { name: "Review progress" }).scrollIntoViewIfNeeded();
          const last = p.getByRole("group", { name: "Detected changes" }).locator(".studio-list-row, .studio-group-main-btn").last();
          await last.scrollIntoViewIfNeeded();
          assert.ok(await last.evaluate(el => {
            const b = el.getBoundingClientRect(), list = el.closest(".studio-list-scroll").getBoundingClientRect();
            const panel = el.closest(".studio-panel").getBoundingClientRect();
            return b.top >= Math.max(panel.top, list.top) - 1 && b.bottom <= Math.min(panel.bottom, list.bottom) + 1;
          }), `${context}: last change is clipped`);
          if (size[1] <= 390) {
            const row = p.locator(".studio-list-row, .studio-group-main-btn").filter({ hasText: /Hotend fan/i }).first();
            await row.click();
            const details = p.getByRole("region", { name: "Selected part details" });
            await details.waitFor();
            const flag = details.getByRole("button", { name: "Flag", exact: true });
            await flag.click();
            assert.equal(await flag.getAttribute("aria-pressed"), "true", `${context}: flag selected change`);
            await flag.click();
            const approve = details.getByRole("button", { name: "Approve", exact: true });
            await approve.click();
            assert.equal(await approve.getAttribute("aria-pressed"), "true", `${context}: approve selected change`);
            await approve.click();
            const next = btn("Next unresolved change");
            await next.focus();
            await p.keyboard.press("Enter");
            assert.equal(await next.evaluate(el => document.activeElement === el), true, `${context}: navigation focus`);
            await last.scrollIntoViewIfNeeded();
            assert.ok(await last.evaluate(el => {
              const b = el.getBoundingClientRect(), list = el.closest(".studio-list-scroll").getBoundingClientRect();
              const panel = el.closest(".studio-panel").getBoundingClientRect();
            return b.top >= Math.max(panel.top, list.top) - 1 && b.bottom <= Math.min(panel.bottom, list.bottom) + 1;
            }), `${context}: selected details clip the change list`);
            await details.getByRole("button", { name: "Clear selection" }).click();
            await details.waitFor({ state: "hidden" });
          }
          await btn("Collapse inspector").click();
          await p.locator(".studio-new-btn").click();
          await p.getByRole("dialog", { name: /^(New comparison|Change files)$/ }).waitFor();
          await fits(".studio-files-modal");
          await btn("Close modal").click();
          await p.locator(".studio-open-trigger").click();
          const menu = p.getByRole("menu", { name: "Recent and samples" });
          await fits(".studio-open-menu .studio-popover-surface");
          const sampleButtons = menu.getByRole("group", { name: "Samples" }).getByRole("menuitemradio");
          assert.equal(await sampleButtons.count(), 4);
          for (const sample of await sampleButtons.all()) {
            await sample.scrollIntoViewIfNeeded();
            assert.ok(await sample.evaluate(el => {
              const b = el.getBoundingClientRect(), modal = el.closest(".studio-popover-surface").getBoundingClientRect();
              return b.height >= (innerWidth <= 900 || matchMedia("(pointer: coarse)").matches ? 44 : 32) && b.left >= modal.left && b.right <= modal.right && b.top >= modal.top && b.bottom <= modal.bottom + 1;
            }), context + ": sample fits the menu");
          }
          assert.equal(await menu.locator("[aria-checked=true]").count(), 0, "the open sample is not in the menu");
          await p.keyboard.press("Escape");
        }
      }
      await p.goto(root + "compare/?files=1");
      const window = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
      await window.waitFor();
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") {
          await btn("Close modal").click();
          await btn("Dark mode").click();
          await p.locator(".studio-new-btn").click();
          await window.waitFor();
        }
        await p.locator(`.studio-root[data-studio-theme=${theme}]`).waitFor();
        for (const size of sizes) {
          await resize(size, theme, "own files");
          await fits(".studio-files-modal");
          await contained(".studio-files-modal");
        }
      }
      assert.deepEqual(errors, []);
      await p.close();
    }
    console.log("responsive layout: 9 touch and 6 desktop viewports, both workbench themes");
  } finally {
    await browser.close();
  }
  await checkThemeFoundation();
}
