import assert from "node:assert/strict";
import { chromium } from "playwright";

/** Verify first-load metadata and real keyboard focus on each review surface. */
export async function checkThemeFoundation() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const expected = {
    light: { color: "#FAF9F5", ring: "rgb(120, 124, 133)" },
    dark: { color: "#080808", ring: "rgb(120, 124, 133)" },
  };
  const routes = [
    ["", ".home", ".home-bar", ".home-bar nav a"],
    ["studio/?sample=jubilee-groovemount", ".studio-root", ".studio-topbar", ".studio-brand"],
    ["compare/?sample=jubilee-groovemount", ".review-shell", ".studio-topbar", ".studio-brand"],
  ];
  const check = async (page, theme) => {
    assert.deepEqual(await page.evaluate(() => ({
      html: document.documentElement.dataset.studioTheme,
      tags: [...document.querySelectorAll('meta[name="theme-color"]')].map(meta => meta.content),
      scheme: [...document.querySelectorAll('meta[name="color-scheme"]')].map(meta => meta.content),
    })), { html: theme, tags: [expected[theme].color], scheme: [theme] });
  };
  try {
    // The inline initializer must work even before the framework hydrates.
    for (const theme of ["light", "dark"]) {
      const p = await browser.newPage();
      await p.addInitScript(theme => localStorage.setItem("compair:prefs:v1", JSON.stringify({ theme })), theme);
      await p.route("**/_next/static/chunks/**.js", route => route.abort());
      await p.goto(root);
      await check(p, theme);
      await p.close();
    }
    for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      const p = await browser.newPage({ viewport, reducedMotion: "reduce" });
      const errors = [];
      p.on("pageerror", e => errors.push(e.message));
      p.on("console", msg => { if (msg.type() === "error" && /hydrat|did not match/i.test(msg.text())) errors.push(msg.text()); });
      for (const theme of ["light", "dark"]) {
        await p.goto(root);
        if (theme === "dark") await p.getByRole("button", { name: "Switch to dark theme" }).click();
        for (const [path, shell, mast, focus] of routes) {
          await p.goto(root + path);
          await p.locator(`${shell}[data-studio-theme=${theme}]`).waitFor();
          await check(p, theme);
          if (shell === ".studio-root") {
            await p.locator(".studio-share-btn:enabled").waitFor();
            await p.locator(".studio-stage-fallback").waitFor();
          }
          if (shell === ".review-shell") await p.locator(".change").first().waitFor();
          await p.keyboard.press("Tab");
          const target = p.locator(focus).first();
          await target.focus();
          assert.ok(await target.evaluate(el => el.matches(":focus-visible")), path);
          assert.equal(await target.evaluate(el => getComputedStyle(el).outlineColor), expected[theme].ring);
          if (shell === ".studio-root") assert.equal(await target.evaluate(el => getComputedStyle(el).outlineOffset), "-2px");
          assert.equal(await p.locator(mast).evaluate(el => getComputedStyle(el).backgroundColor),
            theme === "light" ? "rgb(250, 249, 245)" : "rgb(8, 8, 8)");
          assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), path);
          if (process.env.THEME_SCREENSHOTS) {
            await p.screenshot({ path: `${process.env.THEME_SCREENSHOTS}/${shell.slice(1)}-${theme}-${viewport.width}.png` });
          }
          if (shell === ".studio-root") {
            await p.locator(".studio-brand").click();
            await p.locator(`.home[data-studio-theme=${theme}]`).waitFor();
            await check(p, theme);
          }
        }
      }
      // A window opened by mouse shows no ring, also on the control that it focuses. The keyboard brings it back.
      const rings = () => p.evaluate(() => [...document.querySelectorAll(":focus, [role=dialog], dialog[open]")]
        .map(el => getComputedStyle(el)).filter(s => s.outlineStyle !== "none").map(s => s.outlineColor).filter(c => c !== "rgba(0, 0, 0, 0)"));
      const compare = p.getByRole("link", { name: "Compare files" }).first();
      const setup = p.getByRole("button", { name: "GitHub setup" });
      for (const [open, focused] of [[() => compare.click(), "[role=tab]:focus"], [() => setup.click(), "dialog.setup .close:focus"]]) {
        await p.goto(root);
        await open();
        await p.locator(focused).waitFor();
        assert.deepEqual(await rings(), [], focused);
        await p.keyboard.press("Tab");
        assert.deepEqual(await rings(), [expected.dark.ring], focused);
      }
      await p.goto(root);
      await compare.focus();
      await p.keyboard.press("Tab");
      await compare.focus();
      await p.keyboard.press("Enter");
      await p.locator("[role=tab]:focus").waitFor();
      assert.deepEqual(await rings(), [expected.dark.ring], "a window opened with the keyboard");
      assert.deepEqual(errors, []);
      await p.close();
    }
    console.log("review theme: first paint, browser metadata, shared keyboard focus and reduced-motion layouts");
  } finally {
    await browser.close();
  }
}
