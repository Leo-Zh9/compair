import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

export const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export async function launch(port, profile, extra = []) {
  const args = [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--window-size=1600,1000",
    "--force-device-scale-factor=1",
    "--enable-precise-memory-info",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    ...extra,
    "about:blank",
  ];
  const proc = spawn(CHROME, args, { stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      return { proc, version: v, args };
    } catch {
      await sleep(100);
    }
  }
  throw new Error("chrome did not start");
}

export class CDP {
  static async connect(url) {
    const c = new CDP();
    c.ws = new WebSocket(url);
    c.id = 0;
    c.pending = new Map();
    c.listeners = [];
    await new Promise((res, rej) => {
      c.ws.onopen = res;
      c.ws.onerror = rej;
    });
    c.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && c.pending.has(m.id)) {
        const { res, rej } = c.pending.get(m.id);
        c.pending.delete(m.id);
        if (m.error) rej(new Error(`${m.error.message} ${m.error.data ?? ""}`));
        else res(m.result);
      } else if (m.method) for (const l of c.listeners) l(m);
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(sessionId, expression, awaitPromise = false) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, sessionId);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result.value;
  }
  close() {
    this.ws.close();
  }
}

export async function openPage(cdp, { width = 1600, height = 1000 } = {}) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId, width, height });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  return {
    sessionId,
    targetId,
    browserContextId,
    close: async () => {
      await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
      await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
    },
  };
}
