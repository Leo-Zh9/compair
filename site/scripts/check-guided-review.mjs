import assert from "node:assert/strict";
import { chromium } from "playwright";

const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
const mesh = (name, height) => ({ name, mimeType: "text/plain", buffer: Buffer.from(
  `v 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n`) });
const openPair = async p => {
  await p.goto(root + "studio/?files=1");
  const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
  await picker.locator("input[type=file]").nth(0).setInputFiles(mesh("base.obj", 20));
  await picker.locator("input[type=file]").nth(1).setInputFiles(mesh("head.obj", 24));
  await picker.getByRole("button", { name: "Compare", exact: true }).click();
  await p.getByRole("group", { name: "Detected changes" }).waitFor();
  assert.match(await p.getByRole("group", { name: "Detected changes" }).innerText(), /Reshaped/);
};
const checkProgress = async p => {
  assert.match(await p.getByRole("region", { name: "Review progress" }).innerText(), /0 of 1 approved\s*1 unresolved/);
};
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  p.setDefaultTimeout(30000);
  await p.addInitScript(() => {
    const proof = window.guidedProof = { view: null, draws: 0 };
    const proto = WebGL2RenderingContext.prototype, names = new WeakMap();
    const locate = proto.getUniformLocation, uniform = proto.uniformMatrix4fv;
    const studio = gl => gl.canvas.closest?.(".studio-stage");
    proto.getUniformLocation = function(program, name) {
      const location = locate.call(this, program, name);
      // Not the floor, which is not where the parts are
      if (location && !locate.call(this, program, "shadow")) names.set(location, name);
      return location;
    };
    // All meshes in this fixture have the same model transform.
    proto.uniformMatrix4fv = function(location, transpose, value, ...rest) {
      if (studio(this) && names.get(location) === "modelViewMatrix")
        proof.view = Array.from(value).slice(rest[0] || 0, (rest[0] || 0) + 16);
      return uniform.call(this, location, transpose, value, ...rest);
    };
    for (const method of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
      const draw = proto[method];
      proto[method] = function(...args) {
        if (studio(this)) proof.draws++;
        return draw.apply(this, args);
      };
    }
  });
  await openPair(p);
  const box = p.getByRole("checkbox", { name: "Frame on Prev / Next" });
  const next = p.getByRole("button", { name: "Next unresolved change" });
  await p.waitForFunction(() => !document.querySelector(".studio-guided-review input").disabled &&
    window.guidedProof.view?.length === 16 && window.guidedProof.draws > 0);
  assert.equal(await box.isChecked(), false);
  const view = () => p.evaluate(() => window.guidedProof.view);
  const samePose = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4);
  const initial = await view();
  const initialDraws = await p.evaluate(() => window.guidedProof.draws);
  await next.click();
  await p.locator(".studio-review-selection").filter({ hasText: "Selected Head.obj" }).waitFor({ state: "attached" });
  await p.waitForFunction(draws => window.guidedProof.draws > draws, initialDraws);
  assert.ok(samePose(initial, await view()), "free navigation preserves the camera");
  await checkProgress(p);
  await p.getByRole("button", { name: "Clear selection", exact: true }).click();
  await box.check();
  await next.click();
  await p.waitForFunction(before => window.guidedProof.view.some((v, i) => Math.abs(v - before[i]) > 0.1), initial);
  assert.match(await p.locator(".studio-review-selection").textContent(), /Unreviewed/);
  await checkProgress(p);
  // Start a fresh guided motion from a manually zoomed pose, then hide the target.
  await p.emulateMedia({ reducedMotion: "no-preference" });
  await p.getByRole("button", { name: "Clear selection", exact: true }).click();
  await p.locator(".studio-stage canvas").evaluate(canvas => {
    for (let i = 0; i < 12; i++) canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
  });
  await p.waitForTimeout(400);
  await next.click();
  await p.getByRole("button", { name: "Hide selected" }).click();
  await next.click();
  await p.getByText("Unhide the affected parts to frame this change.", { exact: true }).waitFor();
  await checkProgress(p);
  await p.getByRole("button", { name: "Unhide selected" }).click();
  const spot = p.getByRole("button", { name: "Show changed spot 1", exact: true }), far = await view();
  await spot.click();
  await p.waitForFunction(before => window.guidedProof.view.some((v, i) => Math.abs(v - before[i]) > 0.1), far);
  assert.equal(await spot.getAttribute("aria-pressed"), "true");
  await spot.click();
  assert.equal(await spot.getAttribute("aria-pressed"), "false");
  await checkProgress(p);
  await p.close();

  const noGL = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await noGL.addInitScript(() => {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
      return kind === "webgl" || kind === "webgl2" ? null : context.call(this, kind, ...args);
    };
  });
  await openPair(noGL);
  await noGL.getByText("3D viewport unavailable", { exact: true }).waitFor();
  assert.equal(await noGL.getByRole("checkbox", { name: "Frame on Prev / Next" }).isDisabled(), true);
  await noGL.getByRole("button", { name: "Next unresolved change" }).click();
  assert.match(await noGL.locator(".studio-review-selection").textContent(), /Unreviewed/);
  await checkProgress(noGL);
  console.log("guided review: free camera, explicit frame, hidden evidence, changed spot and no-WebGL report path verified");
} finally {
  await browser.close();
}
