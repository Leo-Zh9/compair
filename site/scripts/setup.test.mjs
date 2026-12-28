import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveReviewEntry } from "../src/lib/reviewEntry.ts";
import { githubLink } from "../src/lib/review.ts";

const read = (path) => readFileSync(path, "utf8");
const template = read("src/components/Integration.tsx").match(/return `([^]*?)`;/)[1];
const makeWorkflow = new Function("detail", "return `" + template + "`");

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

test("the job summary opens the local pair review and passes only the pull request", () => {
  const workflow = makeWorkflow("standard");
  assert.match(workflow, /\n          PR: \$\{\{ github\.event\.pull_request\.html_url \}\}\n/);
  const link = workflow.match(/echo "\[Compare local files\]\((\S+)\)"/)?.[1] ?? assert.fail("no link");
  // The runner fills in nothing but the pull request, so no file name can enter the address.
  assert.deepEqual(link.match(/\$\{?\w*/g), ["$PR"]);
  const pull = "https://github.com/owner/repo/pull/7";
  const url = new URL(link.replace("$PR", pull));
  assert.equal(url.pathname, "/studio/");
  assert.equal(url.search, "?review=pair&files=1");
  assert.equal(githubLink(new URLSearchParams(url.hash.slice(1)).get("source")), pull);
  assert.equal(githubLink("https://example.com/owner/repo/pull/7"), "");
  assert.equal(resolveReviewEntry(url.search, url.hash, () => false).mode, "pair");
});

test("the setup window says for every comment style that private repositories use Actions minutes", () => {
  const cost = "In a private repository, runs use your Actions minutes.";
  const note = read("src/components/Integration.tsx").match(/<p className="workflow-note">([^]*?)<\/p>/)[1];
  assert.ok(note.replace(/\{detail === "quiet"[^]*?\}\{" "\}/, "").includes(cost));
  for (const path of ["../README.md", "../docs/github-review.md"]) assert.ok(read(path).includes(cost), path);
});

test("every input in the documented workflows exists in action.yml", () => {
  const inputs = read("../action.yml").match(/\ninputs:\n([^]*?)\noutputs:/)[1].match(/^  [\w-]+(?=:$)/gm).map((key) => key.trim());
  const snippets = ["quiet", "brief", "standard", "full"].map(makeWorkflow);
  for (const path of ["../README.md", "../docs/github-review.md"])
    snippets.push(...[...read(path).matchAll(/```yaml\n([^]*?)```/g)].map((match) => match[1]));
  const used = new Set();
  for (const snippet of snippets) {
    assert.doesNotMatch(snippet, /with: *\S/, "write inputs one per line, so that they are checked");
    for (const block of snippet.matchAll(/^( *)with:\n((?:\1 .*(?:\n|$))+)/gm)) {
      // A block without a step is a piece of the Compair step.
      const action = snippet.slice(0, block.index).match(/uses: (\S+)/g)?.at(-1);
      if (action && !action.includes("Leo-Zh9/compair@")) continue;
      const indent = block[2].match(/^ */)[0];
      for (const [, key] of block[2].matchAll(new RegExp(`^${indent}([\\w-]+):`, "gm"))) used.add(key);
    }
  }
  assert.ok(used.has("time-limit") && used.has("paths"), "snippets were read");
  assert.deepEqual([...used].filter((key) => !inputs.includes(key)), []);
});
