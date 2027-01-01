import assert from "node:assert/strict";
import { browserFormats } from "../src/formats/registry.ts";
import { inBrowser, NO_3D, root } from "./browser.mjs";

export async function checkDocs() {
  await inBrowser(NO_3D, async (browser) => {
    // Direct entry uses the saved site theme before React mounts, including Pages.
    const first = await browser.newPage();
    await first.addInitScript(() => localStorage.setItem("compair:prefs:v1", JSON.stringify({ theme: "dark" })));
    await first.route("**/_next/static/chunks/**.js", route => route.abort());
    await first.goto(root + "docs/");
    assert.equal(await first.evaluate(() => document.documentElement.dataset.studioTheme), "dark");
    assert.equal(await first.locator(".docs").evaluate(el => getComputedStyle(el).colorScheme), "dark");
    await first.close();
    for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 900 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("console", msg => { if (msg.type() === "error" && /hydrat|did not match/i.test(msg.text())) errors.push(msg.text()); });
      await page.goto(root);
      await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Docs" }).click();
      await page.waitForURL(root + "docs/");
      await page.getByRole("heading", { level: 1, name: "Review engineering changes." }).waitFor();
      const main = page.locator("#docs-main");
      const nav = page.getByRole("navigation", { name: "On this page" });
      const prefix = new URL(root).pathname.replace(/\/$/, "");
      assert.equal(await page.getByRole("link", { name: "Compare files", exact: true }).getAttribute("href"), prefix + "/studio/?files=1");
      assert.equal(await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "GitHub" }).getAttribute("href"), "https://github.com/Leo-Zh9/compair");
      const suffixes = (await page.locator(".docs-formats code").allTextContents()).join(" ").split(" "), known = [".step", ".stp", ".iges", ".igs", ".brep", ".fcstd", ".stl", ".obj", ".ply", ".3mf", ".glb", ".gltf", ".dae", ".3dm", ".ifc", ".urdf", ".xacro", ".sdf", ".xml", ".dxf", ".dwg", ".svg", ".lbrn2", ".lbrn", ".gbr", ".ger", ".gtl", ".gbl", ".gts", ".gbs", ".gto", ".gbo", ".gtp", ".gbp", ".gko", ".gm1", ".g1", ".g2", ".g3", ".g4", ".drl", ".xln", ".kicad_pcb", ".brd", ".kicad_sch", ".sch", ".gds", ".gdsii", ".gds2"];
      assert.deepEqual(suffixes.filter(suffix => known.includes(suffix)), known);
      assert.deepEqual(suffixes.toSorted(), browserFormats.flatMap(format => format.extensions.map(extension => "." + extension)).toSorted());
      assert.deepEqual(await page.locator(".docs-formats dt", { has: page.locator(".docs-beta") }).evaluateAll(names => names.map(name => name.firstChild.textContent)), browserFormats.filter(format => format.beta).map(format => format.name));
      await page.keyboard.press("Tab");
      const skip = page.getByRole("link", { name: "Skip to documentation" });
      await skip.focus();
      assert.ok(await skip.evaluate(el => el.matches(":focus-visible")));
      await skip.press("Enter");
      assert.equal(await main.evaluate(el => document.activeElement === el), true);
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") await page.getByRole("button", { name: "Switch to dark theme" }).click();
        await page.locator(`.docs[data-studio-theme=${theme}]`).waitFor();
        assert.deepEqual(await page.evaluate(() => ({ html: document.documentElement.dataset.studioTheme, scheme: getComputedStyle(document.documentElement).colorScheme, docs: getComputedStyle(document.querySelector(".docs")).colorScheme })), { html: theme, scheme: theme, docs: theme });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${viewport.width} ${theme} overflow`);
        assert.ok(await page.locator(".docs-formats code").evaluateAll(rows => rows.every(el => el.scrollWidth <= el.clientWidth + 1)), `${viewport.width} ${theme} suffixes`);
        if (process.env.DOCS_SCREENSHOTS) await page.screenshot({ path: `${process.env.DOCS_SCREENSHOTS}/docs-top-${viewport.width}-${theme}.png` });
        const anchor = nav.getByRole("link", { name: "Supported formats" });
        await anchor.click();
        await page.waitForURL(root + "docs/#formats");
        const title = page.getByRole("heading", { name: "Supported formats", exact: true });
        assert.ok(await title.evaluate(el => el.getBoundingClientRect().top >= 48 && el.getBoundingClientRect().top < innerHeight), "anchored heading below mast");
        if (process.env.DOCS_SCREENSHOTS) await page.screenshot({ path: `${process.env.DOCS_SCREENSHOTS}/docs-${viewport.width}-${theme}.png` });
        await page.goto(root + "docs/");
        await page.locator(`.docs[data-studio-theme=${theme}]`).waitFor();
      }
      await page.getByRole("link", { name: "Compair home" }).click();
      await page.waitForURL(root);
      await page.locator('.home[data-studio-theme="dark"]').waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("Documentation: static navigation, all suffixes, keyboard, themes and narrow layouts");
  });
}
