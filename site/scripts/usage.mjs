// Prints how often Compair is used, for the owner. From site/, linked with the Vercel CLI and with gh signed in:
//   vercel env run -e production -- node scripts/usage.mjs
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const kinds = { "own-files": "own files", sample: "samples", "pull-request": "pull requests", action: "Action", "command-line": "command line" };

/** The table from the hash as Redis sends it: field, value, field, value. */
export function table(hash) {
  const days = new Map();
  for (let i = 0; i < hash.length; i += 2) {
    const [, day, kind] = /^(\d{4}-\d\d-\d\d) (\S+)$/.exec(hash[i]) ?? [];
    if (!Object.hasOwn(kinds, kind)) continue;
    days.set(day, { ...days.get(day), [kind]: Number(hash[i + 1]) });
  }
  if (!days.size) return "No comparisons counted yet.";
  const names = Object.keys(kinds), sum = (counts) => counts.reduce((a, b) => a + b, 0);
  const rows = [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, counts]) => [day, ...names.map((kind) => counts[kind] ?? 0)]);
  rows.push(["total", ...names.map((_, i) => sum(rows.map((row) => row[i + 1])))]);
  const head = ["day (UTC)", ...Object.values(kinds), "total"];
  return [head, ...rows.map((row) => [...row, sum(row.slice(1))])]
    .map((row) => row.map((cell, i) => (i ? String(cell).padStart(head[i].length + 2) : cell.padEnd(10))).join("")).join("\n");
}

/** The public repositories of others among the files that GitHub found, each once. */
export function repositories(items) {
  const others = items.map((item) => item.repository).filter((repo) => !repo.private && repo.owner.login !== "Leo-Zh9");
  return [...new Set(others.map((repo) => repo.full_name))].sort();
}

async function comparisons() {
  const { KV_REST_API_URL: url, KV_REST_API_READ_ONLY_TOKEN: token } = process.env;
  if (!url || !token) return "KV_REST_API_URL or KV_REST_API_READ_ONLY_TOKEN is not set, so the comparisons and runs are not shown.";
  // The error of fetch can hold the address, so it is not passed on.
  const answer = await fetch(url, {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, body: '["HGETALL","usage"]', signal: AbortSignal.timeout(10_000),
  }).catch(() => { throw new Error("no answer"); });
  if (!answer.ok) throw new Error(`status ${answer.status}`);
  return "Comparisons and runs\n" + table((await answer.json()).result);
}

async function action() {
  const { stdout } = await promisify(execFile)("gh", ["api", "-X", "GET", "search/code", "--paginate", "--slurp",
    "-f", 'q="Leo-Zh9/compair" path:.github/workflows', "-f", "per_page=100"], { maxBuffer: 2 ** 27 });
  const pages = JSON.parse(stdout), found = repositories(pages.flatMap((page) => page.items));
  const cut = pages.some((page) => page.incomplete_results || page.total_count > 1000);
  return [`Public repositories with the Action in a workflow: ${found.length}${cut ? " or more, GitHub did not return all results" : ""}`,
    ...found.map((name) => "  " + name)].join("\n");
}

if (import.meta.main) {
  for (const [name, part] of [["The counter of the site", comparisons], ["The GitHub search", action]]) {
    try {
      console.log((await part()) + "\n");
    } catch (error) {
      console.error(`${name} failed: ${(error.stderr || error.message).trim()}\n`);
      process.exitCode = 1;
    }
  }
  console.log("GitHub search sees only default branches of public repositories. Runs with DO_NOT_TRACK=1 and of versions from before the counter are missing.");
}
