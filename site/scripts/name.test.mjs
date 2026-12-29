import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { OLD_SITE_URLS, SITE_NAME, SITE_URL } from "../src/lib/site.ts";

// Every name and address that the product has had.
const names = /\b(?:Dat[ua]m|Apart|Compear|Compair)\b|(?:\/\/|%2F)(?:datum-diff|compear)|Leo-Zh9\/(?:datum|compear)/g;
const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
function files(path) {
  if (!statSync(new URL(path, root)).isDirectory()) return [path];
  return readdirSync(new URL(path + "/", root)).filter((name) => name !== "node_modules").flatMap((name) => files(path + "/" + name));
}

test("the site and the comment have the same name and address", () => {
  const comment = read(".github/actions/revision-report/render_comment.py");
  assert.equal(/^NAME = "(\w+)"/m.exec(comment)?.[1], SITE_NAME);
  assert.equal(/^SITE = "(\S+)"/m.exec(comment)?.[1], SITE_URL);
});

test("no page or guide has an earlier name", () => {
  const guides = ["README.md", "docs", "examples", "site/README.md", "site/review", "site/public/samples", "site/scripts/demo"]
    .flatMap(files).filter((path) => /\.(md|txt)$/.test(path));
  assert.ok(guides.length > 20);
  for (const path of guides)
    for (const [found] of read(path).matchAll(names)) assert.equal(found, SITE_NAME, path);
});

test("code takes the name from one place for each language", () => {
  const constants = {
    "site/src/lib/site.ts": [`SITE_NAME = "${SITE_NAME}";`, `OLD_SITE_URLS = ${JSON.stringify(OLD_SITE_URLS).replace(",", ", ")};`],
    ".github/actions/revision-report/render_comment.py": [`NAME = "${SITE_NAME}"`],
    // Programs that read the JSON report may look for this one.
    ".github/actions/revision-report/result_file.py": ['REPORT_TOOL_V1 = "Compair CAD Review"', 'EARLIER_REPORT_TOOL = "Datum CAD Review"'],
  };
  const code = ["site/src", "site/scripts/review.mjs", "site/scripts/samples.json", "site/scripts/build_index.py", ".github/actions/revision-report",
    "services/api/cmd", "services/api/internal"].flatMap(files).filter((path) => /\.(tsx?|mjs|json|css|svg|py|sh|go)$/.test(path));
  assert.ok(code.length > 60);
  for (const path of code) {
    let text = read(path);
    for (const constant of constants[path] ?? []) {
      assert.ok(text.includes(constant), path);
      text = text.replace(constant, "");
    }
    assert.deepEqual(text.match(names), null, path);
  }
});

test("the pictures with the logo are up to date", () => {
  const logo = JSON.parse(read("site/src/components/logo.json"));
  const hero = existsSync(new URL("site/media/hero.svg", root)) ? "hero" : "mark";
  const hash = createHash("sha256").update(read("site/media/mark.svg") + read(`site/media/${hero}.svg`) + SITE_NAME).digest("hex");
  assert.equal(logo.hash, hash.slice(0, 12), "run node scripts/build-logo.mjs in site/");
  assert.ok(read("site/src/app/icon.svg").includes(logo.markup));
});

// The only places where Datum may stay, and what each may say there. results/ holds recorded measurements.
const kept = {
  // Older links and comments use this address.
  "site/src/lib/site.ts": ["datum-diff.vercel.app"],
  "site/README.md": ["datum-diff.vercel.app"],
  "site/scripts/analytics.test.mjs": ["datum-diff.vercel.app"],
  // Comments and reports that are already there.
  ".github/actions/revision-report/comment.sh": ["<!-- datum-revision-report -->", "datum-run", "(compair|datum)"],
  ".github/actions/revision-report/result_file.py": ['"Datum CAD Review"'],
  ".github/actions/revision-report/test_comment.py": ['"datum"', "datum: comments", "DATUM_TIME_LIMIT"],
  // Settings that people already made, also for workflows that pin an earlier commit.
  "action.yml": ["env.DATUM_TIME_LIMIT"],
  ".github/actions/revision-report/report.sh": ["DATUM_TIME_LIMIT"],
  ".github/actions/revision-report/test_plan.py": ["DATUM_TIME_LIMIT"],
  ".github/workflows/cad-report.yml": ["DATUM_APP_CLIENT_ID", "DATUM_APP_PRIVATE_KEY"],
  "docs/github-review.md": ["DATUM_TIME_LIMIT", "datum-cad-review-", "datum-report.json"],
  // What people saved in their browser.
  "site/src/lib/review.ts": ['"datum:"'],
  "site/scripts/visibility.test.mjs": ["datum:sample:"],
  "site/src/components/app/ReviewColors.tsx": ["datam:review-colors:v1"],
  "site/scripts/check-review.mjs": ['"datum:"'],
  "apps/web/lib/hooks.ts": ['"datum."'],
  // The engineering term, in the names of STEP entities.
  "site/src/formats/damagedStep.ts": ["|DATUM|"],
  "workers/geometry/compair_geom/damaged.py": ["|DATUM|"],
};

// Compatibility names are public machine interfaces, not a product spelling.
// Match only the exact token in explicitly listed files, never a prefix of an
// otherwise unknown old identifier.
const unitAliases = ["DATUM_UNIT", "DATUM_BASE_UNIT", "DATUM_HEAD_UNIT", "DATUM_THRESHOLD"];
const supportedAliases = {
  "site/scripts/review.mjs": unitAliases,
  "site/scripts/review-env.test.mjs": unitAliases,
  "docs/formats.md": unitAliases,
};
function stripSupportedAliases(path, text) {
  for (const alias of supportedAliases[path] ?? []) {
    text = text.replace(new RegExp(`(?<![A-Za-z0-9_-])${alias}(?![A-Za-z0-9_-])`, "g"), "");
  }
  return text;
}

test("only the exact supported aliases in their own files are allowed", () => {
  const legacy = /dat[ua]m(?![a-z])/i;
  assert.doesNotMatch(stripSupportedAliases("site/scripts/review.mjs", "process.env.DATUM_UNIT"), legacy);
  for (const invalid of ["DATUM_UNIT_EXTRA", "X_DATUM_UNIT", "DATUM_UNKNOWN", "Datum"]) {
    assert.match(stripSupportedAliases("site/scripts/review.mjs", invalid), legacy);
  }
  assert.match(stripSupportedAliases("site/src/other.ts", "DATUM_UNIT"), legacy);
});

test("no tracked file says Datum", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(tracked.length > 300);
  const found = tracked.filter((path) => {
    if (path.startsWith("results/") || path === "site/scripts/name.test.mjs") return false;
    const text = stripSupportedAliases(path, (kept[path] ?? []).reduce((rest, allowed) => rest.replaceAll(allowed, ""), read(path)));
    return /dat[ua]m(?![a-z])/i.test(path + "\n" + text);
  });
  assert.deepEqual(found, []);
});
