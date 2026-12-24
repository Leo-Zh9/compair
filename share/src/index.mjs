// The entry of the Worker, and the only file that imports from the platform.
import { DurableObject } from "cloudflare:workers";
import { decide } from "./gate.mjs";
import { serve } from "./service.mjs";
import { kvStore } from "./store.mjs";

// The gate is one Durable Object with SQLite storage. It handles one call at a time, so its counts
// are exact however many requests arrive together.
export class Gate extends DurableObject {
  ask(rule, args) {
    return decide(this.ctx.storage.kv, this.env.UPLOADS === "on", rule, args, Date.now());
  }
}

export default {
  fetch(request, env, ctx) {
    return serve(request, {
      vars: env,
      store: kvStore(env.SHARES),
      // One object for everybody. Reading a piece never gets here.
      gate: (rule, args) => env.GATE.get(env.GATE.idFromName("gate")).ask(rule, args),
      now: () => Date.now(),
      // Work that must end although the sender has gone away.
      wait: (work) => ctx.waitUntil(work),
      every(ms, ring) {
        const timer = setInterval(ring, ms);
        return () => clearInterval(timer);
      },
    });
  },
};
