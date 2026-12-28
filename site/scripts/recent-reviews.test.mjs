import assert from "node:assert/strict";
import test from "node:test";
import { clearRecentReviews, keepOmitted, withOmitted } from "../src/lib/recentReviews.ts";

test("clearing recent comparisons also forgets the names of unpaired files", (t) => {
  const stored = new Map();
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  };
  t.after(() => delete globalThis.localStorage);
  const preview = { repo: "owner/repo", pr: 1, base: "a", head: "b", total: 2 };
  const omitted = [{ path: "cad/new.stl", reason: "added" }];
  assert.equal(keepOmitted({ ...preview, omitted }), true);
  assert.deepEqual(withOmitted(preview).omitted, omitted);
  const [[key, listing]] = stored;
  for (const broken of [{}, null, [null], [{ path: 1, reason: "added" }]]) {
    stored.set(key, JSON.stringify([JSON.parse(listing)[0], broken]));
    assert.equal(withOmitted(preview).omitted, undefined);
  }
  clearRecentReviews();
  assert.equal(withOmitted(preview).omitted, undefined);
  assert.ok(![...stored.values()].join().includes("new.stl"));
});
