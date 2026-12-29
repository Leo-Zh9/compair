// The entry of the Worker, and the only file that imports from the platform.
import { DurableObject } from "cloudflare:workers";
import { decide, wake } from "./gate.mjs";
import { serve } from "./service.mjs";
import { kvStore } from "./store.mjs";

// The gate is one Durable Object with SQLite storage. It handles one call at a time, so its counts
// are exact however many requests arrive together.
export class Gate extends DurableObject {
  async ask(rule, args) {
    const answer = this.decide(rule, args);
    await this.plan();
    return answer;
  }

  // Nobody has to call: the gate wakes for pieces whose end never came and for the records of a day.
  async alarm() {
    for (const { id, i } of this.decide("tick").look) {
      let piece;
      try {
        piece = await kvStore(this.env.SHARES).get(`s/${id}/${i}`);
      } catch {
        continue; // looked for again in 5 minutes
      }
      await piece?.body.cancel();
      this.decide("looked", { id, i, stored: piece !== null });
    }
    await this.plan();
  }

  decide(rule, args) {
    return decide(this.ctx.storage.kv, this.env.UPLOADS === "on", rule, args, Date.now());
  }

  async plan() {
    const at = wake(this.ctx.storage.kv), set = await this.ctx.storage.getAlarm();
    if (at !== null && (set === null || at < set)) await this.ctx.storage.setAlarm(at);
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
