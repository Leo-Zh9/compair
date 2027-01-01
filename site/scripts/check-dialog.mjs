import assert from "node:assert/strict";
import { chromium } from "playwright";

// Clicks a control in a dialog and reads the dialog at the start, middle and end of its glide,
// by holding the animation: nothing here depends on how fast the browser draws.
const change = (dialog, name) => dialog.evaluate(async (el, name) => {
  const control = [...el.querySelectorAll("[role=tab], summary, button")].find((c) => c.textContent === name);
  const head = el.querySelector("[role=tablist], h2");
  const read = () => {
    const body = el.querySelector(".studio-files-body");
    return { height: el.offsetHeight, top: el.getBoundingClientRect().top, head: head.getBoundingClientRect().top,
      scroller: body && getComputedStyle(body).overflowY, scrolled: body?.scrollTop };
  };
  const running = () => el.getAnimations().filter((a) => a.effect.getKeyframes()[0]?.height);
  const before = read();
  control.click();
  await new Promise((done) => setTimeout(done));
  const [glide, ...others] = running();
  if (!glide) return { before, after: read() };
  glide.pause();
  glide.currentTime = 0;
  const start = read();
  glide.currentTime = 90;
  const middle = read();
  glide.finish();
  return { before, start, middle, after: read(), others: others.length };
}, name);

const between = (x, a, b) => x > Math.min(a, b) && x < Math.max(a, b);

function glided({ before, start, middle, after, others }, what) {
  assert.ok(start, `${what} glides`);
  assert.equal(others, 0, `${what} runs one glide`);
  assert.ok(Math.abs(after.height - before.height) > 20, `${what} changes the height`);
  assert.equal(start.height, before.height, `${what} starts from the height on screen`);
  assert.ok(between(middle.height, before.height, after.height), `${what} passes through the heights between`);
  for (const at of [start, middle, after]) {
    assert.equal(at.top, before.top, `${what} keeps the top edge`);
    assert.equal(at.head, before.head, `${what} keeps the head and tabs in place`);
  }
}

const settle = (dialog) => dialog.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => a.finish()));

export async function checkDialog() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const recent = Array.from({ length: 12 }, (_, i) => ({ kind: "local", key: `${i}`, title: `bracket-${i}.step`, files: [`bracket-${i}-b.step`], viewedAt: 1e12 + i }));
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: "no-preference" });
      page.setDefaultTimeout(30000);
      await page.addInitScript((recent) => localStorage.setItem("compair:recent-reviews:v1", recent), JSON.stringify(recent));
      await page.goto(root + "studio/?files=1");
      const dialog = page.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
      await dialog.getByRole("tab", { name: "Your files" }).waitFor();
      await settle(dialog);
      for (const name of ["Pull request", "Your files", "Pull request", "Your files"]) {
        const seen = await change(dialog, name);
        glided(seen, `${viewport.width}px ${name}`);
        assert.equal(seen.middle.scroller, "hidden", "no scrollbar flashes during a glide");
        assert.equal(seen.after.scroller, "auto", "long content scrolls after it");
      }
      glided(await change(dialog, "Comparison limits"), "opening the limits");

      // A second switch before the first ends goes on from the height on screen.
      const quick = await dialog.evaluate(async (el) => {
        const tab = async (name) => {
          [...el.querySelectorAll("[role=tab]")].find((c) => c.textContent === name).click();
          await new Promise((done) => setTimeout(done));
          const glide = el.getAnimations().find((a) => a.effect.getKeyframes()[0]?.height);
          glide.playbackRate = 0; // holds it while it still counts as running
          return glide;
        };
        (await tab("Pull request")).currentTime = 90;
        const reached = el.offsetHeight;
        const second = await tab("Your files");
        second.currentTime = 0;
        const from = el.offsetHeight;
        second.playbackRate = 1;
        second.finish();
        return { reached, from, after: el.offsetHeight, glides: el.getAnimations().filter((a) => a.playState !== "finished" && a.effect.getKeyframes()[0]?.height).length };
      });
      assert.equal(quick.from, quick.reached, "no jump on a quick second switch");
      assert.ok(quick.after > quick.from && quick.glides === 0);

      // A short window: the dialog stays inside it, one part scrolls, and a new tab starts at the top.
      await page.setViewportSize({ width: viewport.width, height: 520 });
      const short = await dialog.evaluate((el) => {
        const body = el.querySelector(".studio-files-body");
        body.scrollTop = 1e4;
        return { bottom: el.getBoundingClientRect().bottom, scrolled: body.scrollTop,
          scrollers: [el, ...el.querySelectorAll("*")].filter((x) => x.scrollHeight > x.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(x).overflowY)).length };
      });
      assert.ok(short.bottom <= 520 && short.scrolled > 0 && short.scrollers === 1, JSON.stringify(short));
      await settle(dialog);
      const next = await change(dialog, "Pull request");
      assert.equal(next.after.scrolled, 0);
      assert.equal((await change(dialog, "Your files")).after.scrolled, 0);
      assert.equal(next.after.head, next.before.head, "the tabs stay when the old tab was scrolled");

      await page.emulateMedia({ reducedMotion: "reduce" });
      const still = await change(dialog, "Pull request");
      assert.ok(!still.start && still.after.height < still.before.height && still.after.top === still.before.top, "reduced motion switches at once");
      await page.close();
    }

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "no-preference" });
    page.setDefaultTimeout(30000);
    for (const [path, name, control] of [["?setup", "GitHub setup", "View workflow"], ["compare/?files=1", "New comparison", "Comparison limits"]]) {
      await page.goto(root + path);
      const dialog = page.getByRole("dialog", { name });
      await dialog.locator("summary").filter({ hasText: control }).waitFor();
      await settle(dialog);
      glided(await change(dialog, control), `${name} opening`);
      glided(await change(dialog, control), `${name} closing`);
    }
    console.log("dialogs glide between heights with their head and controls in place");
  } finally {
    await browser.close();
  }
}
