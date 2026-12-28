import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkThemeFoundation } from "./check-theme-foundation.mjs";

// CSS viewport sizes, not a claim of hardware/browser certification. Half-width
// desktop viewports exercise the reflow expected at 200% browser zoom.
const touchSizes = [[320, 568], [360, 640], [390, 844], [430, 932], [568, 320], [844, 390], [768, 1024], [834, 1194], [1024, 768]];
const desktopSizes = [[1280, 800], [1440, 900], [1920, 1080], [2560, 1080], [640, 400], [720, 450]];

export async function checkResponsive() {
  // The full review suite separately exercises the 3D renderer. Disable it here
  // so this layout matrix does not allocate a GPU-sized canvas for every resize.
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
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
        assert.deepEqual(chrome, { theme: [theme === "dark" ? "#080808" : "#FAF9F5"], scheme: [theme], applied: theme }, `${context}: browser chrome follows review theme`);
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
        for (const size of sizes) {
          await resize(size, theme, "Home");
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
      await btn("Collapse inspector").click();
      for (const theme of ["dark", "light"]) {
        if (theme === "light") await btn("Dark mode").click();
        await p.locator(`.studio-root[data-studio-theme=${theme}]`).waitFor();
        for (const size of sizes) {
          await resize(size, theme, "Studio");
          await fits(".studio-topbar-left button, .studio-topbar-right button, .studio-layout-btn, .studio-bottom-bar button");
          await contained(".studio-topbar-left");
          await contained(".studio-mode-group");
          assert.ok(await p.locator(".studio-files-trigger").evaluate(el => el.clientWidth >= 28), `${context}: file intake collapsed`);
          await btn("Keyboard shortcuts").click();
          await fits(".studio-shortcuts-popover");
          await p.locator(".studio-shortcut-row").last().scrollIntoViewIfNeeded();
          await fits(".studio-shortcut-row:last-child", false);
          await btn("Keyboard shortcuts").click();
          await btn("Share link").click();
          await fits(".studio-share-popover");
          await btn("Save JSON").scrollIntoViewIfNeeded();
          await btn("Close share dialog").click();
          await btn("Wipe").click();
          await fits(".studio-tray, .studio-ruler, .studio-vernier-input");
          await btn("Standard").click();
          await btn("Side by side").click();
          await fits(".studio-bottom-bar button");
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
          await p.locator(".studio-files-trigger").click();
          await p.getByRole("dialog", { name: "Files and versions" }).waitFor();
          await fits(".studio-files-modal");
          const sampleButtons = p.getByRole("region", { name: "Try a sample" }).getByRole("button");
          assert.equal(await sampleButtons.count(), 5);
          for (const sample of await sampleButtons.all()) {
            await sample.scrollIntoViewIfNeeded();
            assert.ok(await sample.evaluate(el => {
              const b = el.getBoundingClientRect(), modal = el.closest(".studio-files-modal").getBoundingClientRect();
              return b.height >= 40 && b.left >= modal.left && b.right <= modal.right && b.top >= modal.top && b.bottom <= modal.bottom + 1;
            }), context + ": sample fits intake");
          }
          assert.equal(await sampleButtons.first().getAttribute("aria-current"), "true");
          await btn("Close modal").click();
        }
      }
      await p.goto(root + "compare/?files=1");
      await p.locator(".file-dialog").waitFor();
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") {
          await p.locator(".file-dialog").getByRole("button", { name: "Close", exact: true }).click();
          await btn("Switch to dark theme").click();
          await p.getByRole("button", { name: /Compare files/ }).click();
          await p.locator(".file-dialog").waitFor();
        }
        await p.locator(`.review-shell[data-studio-theme=${theme}]`).waitFor();
        for (const size of sizes) {
          await resize(size, theme, "Advanced compare");
          await fits(".file-dialog");
          await contained(".file-dialog");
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
