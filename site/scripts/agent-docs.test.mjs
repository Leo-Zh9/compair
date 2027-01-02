import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Agents follow AGENTS.md and the skill word for word, so what they state has to match the source.
const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const agents = read("AGENTS.md");
const skill = read("skills/compair/SKILL.md");
const readme = read("README.md");
const action = read("action.yml");
const cli = read("services/api/cmd/compair/main.go");
const node = read("site/scripts/review.mjs");

const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1] ?? match[0]);
const set = (values) => [...new Set(values)].sort();
const section = (heading) => agents.split(`\n${heading}\n`)[1].split(/\n##/)[0];
// The cells of the table below a heading, without its head.
const table = (heading) => section(heading).split("\n").filter((line) => line.startsWith("|")).slice(2)
  .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
const workflow = (text) => /```yaml\n(name: Compair review\n[\s\S]*?)\n```/.exec(text)[1];

test("the agent workflow is the one of the README and the site", () => {
  assert.equal(workflow(agents), workflow(readme));
  const site = /return `(name: \$\{SITE_NAME\} review[\s\S]*?)`;/.exec(read("site/src/components/Integration.tsx"))[1]
    .replace("${SITE_NAME}", "Compair").replaceAll("\\$", "$").replace(/\$\{detail === "quiet" \? "" : "\\n(.*?)"\}/, "\n$1").split("\n      - name:")[0]
    .split("\n").filter((line) => !line.includes("${detail")).join("\n");
  assert.equal(workflow(agents), site);
});

test("every mention of the Action commit is the current one", () => {
  const pin = /Leo-Zh9\/compair@([0-9a-f]{40})/.exec(workflow(readme))[1];
  // Also the short form beside what that commit does, so a new pin means reading those lines again.
  assert.ok(agents.includes(`pins \`${pin.slice(0, 7)}\``));
  for (const text of [agents, skill])
    for (const found of all(text, /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g)) assert.ok(pin.startsWith(found), found);
});

test("inputs, outputs and what a run leaves are those of the Action", () => {
  const [inputs, outputs] = action.split("\noutputs:\n");
  const defaults = new Map([...inputs.matchAll(/^  ([a-z-]+):\n(?:    .*\n)*?    default: "?(.*?)"?$/gm)].map((m) => [m[1], m[2]]));
  const rows = table("### Inputs");
  assert.deepEqual(set(rows.map((row) => row[0].replaceAll("`", ""))), set(defaults.keys()));
  for (const [name, value] of rows)
    if (value.startsWith("`")) assert.equal(value.replaceAll("`", ""), defaults.get(name.replaceAll("`", "")), name);
  for (const name of all(workflow(agents).split("Leo-Zh9/compair@")[1], /^ {10}([a-z-]+):/gm)) assert.ok(defaults.has(name), name);
  for (const name of all(/^Outputs: (.*)$/m.exec(agents)[1], /`([a-z-]+)`/g)) assert.match(outputs, new RegExp(`^  ${name}:`, "m"));

  const job = /\njobs:\n  ([a-z-]+):/.exec(workflow(agents))[1];
  const artifact = /name: (compair\S*)\$\{\{ github\.job \}\}-\$\{\{ strategy\.job-index \}\}/.exec(action)[1];
  assert.ok(agents.includes(`-n ${artifact}${job}-0`));
  assert.ok(action.includes("/compair-report.json") && agents.includes("`compair-report.json`"));
  const comment = read(".github/actions/revision-report/render_comment.py");
  // The pinned commit marks its comment with the earlier name, and the current script still finds that comment.
  const marker = "<!-- compair-revision-report -->";
  assert.ok(agents.includes(marker) && read(".github/actions/revision-report/comment.sh").includes(marker));
  for (const words of ["here can be reviewed", "Nothing will be reviewed yet"])
    assert.ok(agents.includes(words) && comment.includes(words), words);
  const results = read(".github/actions/revision-report/results.py");
  for (const state of table("### Action report").flatMap((row) => all(row[0], /`(\w+)`/g)))
    assert.match(results, new RegExp(`"${state}"`, "i"));
});

test("commands, flags, categories, variables and exit codes are those of the command line tools", () => {
  const commands = all(cli.split("switch command {")[1].split("default:")[0], /"([a-z-]+)"/g);
  const flags = all(cli.split("func diffCmd")[1].split("func compareFiles")[0], /fs\.\w+\("([a-z-]+)"/g);
  for (const text of [agents, skill]) {
    for (const [, command, rest] of text.matchAll(/(?:^\s*|`)compair ([a-z-]+)([^`\n|>]*)/gm)) {
      assert.ok(commands.includes(command), command);
      for (const flag of all(rest, /\s-([a-z-]+)/g)) assert.ok(flags.includes(flag), flag);
    }
    for (const flag of all(text, /`-([a-z-]+)[ `]/g)) assert.ok(flags.includes(flag), flag);
    const sources = cli + node + read("services/api/internal/geomexec/geomexec.go");
    for (const name of all(text, /\b(?:COMPAIR_[A-Z_]+|FAIL_ON)\b/g)) assert.ok(sources.includes(`"${name}"`) || sources.includes(`env.${name}`), name);
  }

  const known = all(/CATEGORIES = \{([^}]*)\}/.exec(read(".github/actions/revision-report/result_file.py"))[1], /"(\w+)"/g);
  assert.deepEqual(set(all(/^Categories for .*?: (.*?)\. /m.exec(agents)[1], /`(\w+)`/g)), set(known));
  for (const list of all(agents + skill, /-fail-on ([a-z_,]+_[a-z_,]+)/g))
    for (const category of list.split(",")) assert.ok(known.includes(category), category);

  const exits = (calls) => set(["0", ...calls.flatMap((call) => all(call, /\b\d+\b/g))]);
  const compair = exits(all(cli, /os\.Exit\((\d+)\)/g));
  const review = exits(all(node, /exitCode = ([^;]+);/g));
  const rows = table("### Exit codes");
  const stated = (column) => set(rows.filter((row) => row[column] !== "—").map((row) => row[0]));
  assert.deepEqual(stated(1), compair);
  assert.deepEqual(stated(2), review);
  assert.deepEqual(set(all(/Exit codes: (.*?)\./.exec(skill)[1], /\b\d+\b/g)), compair);
});

test("versions, checks and protected files are those of the repository", () => {
  const go = /^go (\S+)$/m.exec(read("services/api/go.mod"))[1];
  assert.ok(agents.includes(`Go ${go} `));
  assert.ok(agents.includes(`Python ${/requires-python = ">=([\d.]+)/.exec(read("workers/geometry/pyproject.toml"))[1]} `));
  const passed = /STEP smoke check passed[^"]*/.exec(read("docs/integrations/verify-step-cli.sh"))[0];
  assert.ok(agents.includes(passed));

  const ci = read(".github/workflows/checks.yml");
  for (const line of /```sh\n([\s\S]*?)```/.exec(section("### Checks"))[1].trim().split("\n"))
    for (const command of line.split(" && ")) {
      if (command.startsWith("cd ")) assert.ok(existsSync(new URL(command.slice(3), root)), command);
      else assert.ok(ci.includes(command), command);
    }
  for (const path of table("## Changing this repository").flatMap((row) => all(row[0], /`([^`]+)`/g)))
    assert.ok(existsSync(new URL(path, root)), path);

  const guard = section("### Protected files");
  const paths = all(guard.split("\n").find((line) => line.startsWith("`")), /`([^`]+)`/g);
  execFileSync("python3", ["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); from guard import PROTECTED\n"
    + "for path in sys.argv[2:]: assert PROTECTED.search(path), path", fileURLToPath(new URL(".github/pr-guard", root)), ...paths]);
  assert.ok(guard.includes(`more than ${/^MAX_ADDED = (\d+)/m.exec(read(".github/pr-guard/guard.py"))[1]} added lines`));
});

test("links in the agent files and the pages that lead to them resolve", () => {
  const slugs = (path) => all(read(path), /^#+ (.+)$/gm).map((title) => title.toLowerCase().replace(/[^\w\- ]/g, "").replaceAll(" ", "-"));
  for (const path of ["AGENTS.md", "skills/compair/SKILL.md", "README.md", "docs/README.md", "site/public/llms.txt"]) {
    const text = read(path);
    const local = all(text, /\]\((?!https?:|mailto:)([^)\s]+)\)/g).map((link) => [link, new URL(link, new URL(path, root))]);
    const hosted = [...text.matchAll(/(?:raw\.githubusercontent\.com\/Leo-Zh9\/compair\/main\/|github\.com\/Leo-Zh9\/compair\/(?:blob|tree)\/main\/)([\w./#-]*[\w/])/g)]
      .map((m) => [m[0], new URL(m[1], root)]);
    for (const [link, url] of [...local, ...hosted]) {
      const file = new URL(url.pathname, url);
      assert.ok(existsSync(file), `${path}: ${link}`);
      if (url.hash && file.pathname.endsWith(".md"))
        assert.ok(slugs(file.href.slice(root.href.length)).includes(url.hash.slice(1)), `${path}: ${link}`);
    }
  }
});
