import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { SITE_NAME, SITE_TITLE, SITE_URL, SOURCE_URL } from "../src/lib/site.ts";
import { inBrowser, root, SOFTWARE_3D } from "./browser.mjs";

const compare = new URL("compare/", SITE_URL).href;
const studio = new URL("studio/", SITE_URL).href;
const docs = new URL("docs/", SITE_URL).href;

async function get(path, contentType) {
  const response = await fetch(new URL(path, root), { signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200, path);
  assert.match(response.headers.get("content-type") || "", contentType, path);
  return response.text();
}

const pages = [
  ["", SITE_URL],
  ["compare/", compare],
  ["compare/?files=1", compare],
  ["compare/?sample=jubilee-groovemount", compare],
  ["studio/", studio],
  ["studio/?files=1", studio],
  ["studio/?review=pair&files=1", studio],
  ["studio/?preview=1", studio],
  ["compare/?preview=1", compare],
  ["docs/", docs],
  ["docs/?ignored=secret", docs],
];

/** What search engines and people without a browser script read. */
export async function checkPageData() {
  let homeTitle;
  let homeDescription;
  let compareTitle;
  let compareDescription;
  let studioTitle;
  let studioDescription;
  let docsTitle;
  let docsDescription;
  for (const [path, canonical] of pages) {
    const { document } = parseHTML(await get(path, /text\/html/));
    const meta = (name, attribute = "name") => {
      const elements = document.querySelectorAll(`meta[${attribute}="${name}"]`);
      assert.equal(elements.length, 1, path + " " + name);
      return elements[0].getAttribute("content");
    };
    const title = document.querySelector("title").textContent;
    const description = meta("description");
    assert.ok(title && description, path);
    const link = document.querySelectorAll('link[rel="canonical"]');
    assert.equal(link.length, 1, path);
    assert.equal(link[0].getAttribute("href"), canonical, path);
    assert.equal(meta("og:url", "property"), canonical, path);
    assert.equal(meta("og:title", "property"), title, path);
    assert.equal(meta("og:description", "property"), description, path);
    assert.equal(meta("twitter:title"), title, path);
    assert.equal(meta("twitter:description"), description, path);
    assert.equal(meta("og:site_name", "property"), SITE_NAME, path);
    assert.ok(meta("og:image", "property").startsWith(SITE_URL + "media/preview.png"), path);
    if (!path) {
      homeTitle = title;
      homeDescription = description;
      assert.equal(title, SITE_TITLE);
      const data = JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent);
      assert.equal(data["@type"], "WebApplication");
      assert.equal(data.name, SITE_NAME);
      assert.equal(data.url, SITE_URL);
      assert.equal(data.isAccessibleForFree, true);
      assert.equal(data.license, SOURCE_URL + "/blob/main/LICENSE");
      assert.equal(data.description, description);
      assert.match(document.body.textContent, /Compare 3D models, drawings and boards in your browser/);
      assert.match(document.body.textContent, /Free and open source/);
      const reviewLinks = [...document.querySelectorAll("a[href*='studio/'], a[href*='compare/']")].map(a => a.getAttribute("href"));
      assert.ok(reviewLinks.some(href => /studio\/\?files=1$/.test(href)), "homepage must link to the file picker");
      assert.deepEqual(reviewLinks.filter(href => /compare\/|review=pair/.test(href)), [], "one entry point");
      const nav = document.querySelector('nav[aria-label="Main navigation"]');
      const navLink = label => [...nav.querySelectorAll("a")].find(a => a.textContent.trim() === label)?.getAttribute("href");
      assert.match(navLink("Docs"), /\/docs\/$/);
      assert.equal(navLink("GitHub"), SOURCE_URL);
      assert.equal(document.querySelectorAll('a[href^="mailto:"]').length, 0);
      const contact = document.querySelector(".home-footer-contact");
      assert.equal(contact?.textContent, "GitHub issues");
      assert.equal(contact?.getAttribute("href"), SOURCE_URL + "/issues");
      const prLink = [...document.querySelectorAll("a")].find(a => a.textContent.includes("Open pull request review"));
      assert.ok(prLink);
      assert.match(prLink.getAttribute("href"), /studio\/\?preview=1#/);
      const preview = new URL(prLink.getAttribute("href"), SITE_URL);
      const params = new URLSearchParams(preview.hash.slice(1));
      assert.equal(params.get("repo"), "Leo-Zh9/compair");
      assert.equal(params.get("pr"), "440");
      assert.equal(params.get("base"), "ff5c97835ca5065003c9f15d8c0296332ec655c3");
      assert.equal(params.get("head"), "c8c7b0602dc45cbf3cf447212aa10b51e183e4a9");
      assert.equal(params.has("run"), false, "this is a browser preview, not an Action run");
      assert.equal(params.get("index"), "0");
      assert.deepEqual(params.getAll("old"), ["examples/instrument-enclosure/enclosure.step"]);
      assert.deepEqual(params.getAll("new"), params.getAll("old"));
      assert.equal(params.get("unit"), "mm");
      assert.equal(params.get("t"), "0.15");
    } else {
      assert.notEqual(title, homeTitle, path);
      assert.notEqual(description, homeDescription, path);
      if (path === "compare/") {
        compareTitle = title;
        compareDescription = description;
      } else if (path === "studio/") {
        assert.notEqual(title, compareTitle, path);
        assert.notEqual(description, compareDescription, path);
        studioTitle = title;
        studioDescription = description;
      } else if (path === "docs/") {
        assert.notEqual(title, compareTitle, path);
        assert.notEqual(title, studioTitle, path);
        assert.notEqual(description, compareDescription, path);
        assert.notEqual(description, studioDescription, path);
        docsTitle = title;
        docsDescription = description;
        assert.equal(document.querySelectorAll("h1").length, 1);
        for (const id of ["local-review", "formats", "accuracy", "github-review", "sharing", "counted", "integration"]) {
          assert.ok(document.getElementById(id)?.querySelector("h2"), id);
          assert.ok(document.querySelector(`a[href="${"#" + id}"]`), id);
        }
        assert.match(document.body.textContent, /does not prove that nothing else changed\..*can miss small edits\. Partial coverage means that something was not compared, inconclusive coverage that a result is not certain\./);
        assert.equal(document.querySelector('nav[aria-label="Main navigation"] a[aria-current="page"]')?.textContent, "Docs");
      } else if (path.startsWith("docs/")) {
        assert.equal(title, docsTitle);
        assert.equal(description, docsDescription);
      } else {
        const studioPage = path.startsWith("studio/");
        assert.equal(title, studioPage ? studioTitle : compareTitle, path);
        assert.equal(description, studioPage ? studioDescription : compareDescription, path);
        // The HTML says what the workbench is before any script runs.
        assert.equal(document.querySelectorAll("h1").length, 1, path);
        const intro = document.querySelector("h1").parentElement;
        for (const text of ["up to four revisions", "robot descriptions, drawings (DXF, SVG, LightBurn, DWG, Gerber), boards or schematics from KiCad or Eagle, or GDSII layouts", "Eagle board (.brd)", "Eagle schematic (.sch)", "GDSII (.gds, .gdsii, .gds2)", "STEP (.step, .stp)", "ASCII DXF (.dxf)", "SVG (.svg)", "LightBurn Beta (.lbrn2, .lbrn)", "AutoCAD DWG Beta (.dwg)", "Rhino Beta (.3dm)", "IFC Beta (.ifc)", "Beta types are still being tested.", "KiCad board (.kicad_pcb)", "KiCad schematic (.kicad_sch)", "not uploaded"]) {
          assert.ok(intro.textContent.includes(text), path + " " + text);
        }
        assert.ok(intro.querySelector('a[href$="/docs/"]'), path);
        assert.equal(document.querySelectorAll("button, input, select, #result, a[href='#result']").length, 0, path + " no inactive review controls or sample");
        assert.equal(document.querySelectorAll("a[href]").length, 3, path + " home and guidance only");
      }
    }
  }
  const robots = await get("robots.txt", /text\/plain/);
  assert.match(robots, /^User-Agent: \*$/mi);
  assert.match(robots, /^Allow: \/$/mi);
  assert.ok(robots.includes("Sitemap: " + SITE_URL + "sitemap.xml"));

  const sitemap = await get("sitemap.xml", /(?:text|application)\/xml/);
  assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]), [SITE_URL, compare, studio, docs]);

  const guide = await get("llms.txt", /text\/plain/);
  assert.ok(guide.startsWith("# " + SITE_NAME + "\n"));
  assert.ok(!guide.includes(`(${compare})`), "one entry point");
  for (const url of [SITE_URL, studio, docs, SOURCE_URL + "/blob/main/docs/formats.md", SOURCE_URL + "/blob/main/docs/github-review.md", SOURCE_URL + "/blob/main/docs/browser-evaluation.md"]) {
    assert.ok(guide.includes(`(${url})`), url);
  }
  assert.match(guide, /can miss small edits/);
  assert.match(guide, /file contents stay on the device/);
  assert.match(guide, /not an upload API/);
  assert.match(guide, /Exact geometry checks are available for STEP pairs/);
  console.log("Public HTML metadata, query canonicals, robots, sitemap and llms.txt are consistent");
}

// Exercise the static fallback in a browser without JavaScript and then verify that hydration
// restores the real reader, including the dialogs that need mounted refs.
export const checkWithoutScript = () => inBrowser(SOFTWARE_3D, async (browser) => {
  const pin = new URLSearchParams({
    repo: "owner/repo", pr: "12", base: "a".repeat(40), head: "b".repeat(40),
    old: "cad/part.step", new: "cad/part.step", index: "0", unit: "mm", t: "0.15",
  });
  const noScript = await browser.newPage({
    javaScriptEnabled: false, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  for (const path of ["studio/", "studio/?files=1", "studio/?review=pair&files=1",
    "studio/?preview=1#" + pin, "compare/", "compare/?files=1", "compare/?preview=1#" + pin]) {
    await noScript.goto(root + path);
    await noScript.getByRole("heading", { level: 1, name: "CAD revision workbench" }).waitFor();
    assert.equal(await noScript.locator("button, input, select, #result, a[href='#result']").count(), 0, path);
    const layout = await noScript.evaluate(() => {
      const box = document.querySelector("h1").getBoundingClientRect();
      return { headingFits: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        widthFits: document.documentElement.scrollWidth <= innerWidth };
    });
    assert.deepEqual(layout, { headingFits: true, widthFits: true }, path);
    const tabs = [];
    for (let i = 0; i < 3; i++) {
      await noScript.keyboard.press("Tab");
      tabs.push(await noScript.evaluate(() => document.activeElement.getAttribute("href")));
    }
    assert.deepEqual(tabs, ["/", "/docs/", "/docs/#accuracy"], path);
    assert.equal(await noScript.getByRole("status").count(), 0, path + " no endless loading");
  }
  await noScript.close();
  const live = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const errors = [];
  live.on("pageerror", error => errors.push(error.message));
  await live.addInitScript(() => localStorage.setItem("compair:prefs:v1", JSON.stringify({ theme: "dark" })));
  await live.goto(root + "compare/?files=1");
  const picker = live.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
  await picker.waitFor();
  assert.equal(live.url(), root + "studio/?files=1", "the earlier address leads to Studio");
  assert.equal(await live.locator("h1").count(), 0);
  assert.equal(await live.locator(".studio-root").getAttribute("data-studio-theme"), "dark");
  assert.equal(await picker.locator("input[type=file]").count(), 2);
  await live.goto(root + "compare/?setup=1");
  await live.getByRole("dialog", { name: "GitHub setup" }).waitFor();
  assert.equal(await live.locator("h1").count(), 0);
  await live.getByRole("dialog", { name: "GitHub setup" }).getByRole("button", { name: "Close" }).click();
  assert.equal(await live.getByRole("dialog", { name: "GitHub setup" }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("Static fallback has only working links; the earlier address opens Studio with its controls");
});
