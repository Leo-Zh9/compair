import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The workflow stands in the README and in the setup window. Both have to install the same version.
test("the README and the setup window have the same workflow", () => {
  const block = (text, pattern) => text.match(pattern)?.[1] ?? assert.fail("no workflow");
  const readme = block(readFileSync("../README.md", "utf8"), /```yaml\n([^]*?)\n```/);
  const source = block(readFileSync("src/components/Integration.tsx", "utf8"), /return `([^]*?)`;/);
  assert.match(readme, /\n      - uses: Leo-Zh9\/compair@[0-9a-f]{40}\n        with:\n          time-limit: 3300$/);
  assert.doesNotMatch(readme, /DATUM_TIME_LIMIT:/);
  assert.match(readme, /types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(readme, /cancel-in-progress: true\npermissions:\n  contents: read\n  pull-requests: write/);
  assert.match(readme, /timeout-minutes: 60/);
  // What the window adds depends on the chosen comment style.
  const shown = source.replace(/\$\{detail === "quiet" \? "" : "(.*?)"\}/, (_, text) => text.replace("\\n", "\n")).replaceAll("\\${", "${");
  assert.equal(shown.slice(0, readme.length), readme);
  assert.ok(shown.slice(readme.length).startsWith("\n          ${detail === \"quiet\" ? 'comment: \"false\"' : \"comment-detail: \" + detail}"));
});
