import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { SITE_NAME, SITE_URL } from "../src/lib/site.ts";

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

test("the programs and services use the address of the site", () => {
  const places = {
    "site/api/used.ts": `SITES = ["${SITE_URL.slice(0, -1)}"`,
    "services/api/cmd/compair/count.go": `"${SITE_URL}api/used/"`,
    "share/wrangler.toml": `ORIGINS = "${SITE_URL.slice(0, -1)}"`,
  };
  for (const [path, text] of Object.entries(places)) assert.ok(read(path).includes(text), path);
});

test("no tracked file has an earlier address", () => {
  const earlier = /\b(?:datum-(?:diff|bay)|compear|misprint-cad|compair-cad)\.vercel\.app/;
  // The measurements in results/ name the address that they were made at, and the counter also takes the last one.
  const moved = (path) => !path.startsWith("results/") && !["site/scripts/name.test.mjs", "site/scripts/used-api.test.mjs", "site/api/used.ts"].includes(path);
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  assert.deepEqual(tracked.filter((path) => moved(path) && earlier.test(read(path))), []);
});

test("no page or guide has an earlier name", () => {
  const guides = ["README.md", "docs", "examples", "site/README.md", "site/public/samples"]
    .flatMap(files).filter((path) => /\.(md|txt)$/.test(path));
  assert.ok(guides.length > 20);
  for (const path of guides)
    for (const [found] of read(path).matchAll(names)) assert.equal(found, SITE_NAME, path);
});

test("code takes the name from one place for each language", () => {
  const constants = {
    "site/src/lib/site.ts": [`SITE_NAME = "${SITE_NAME}";`],
    ".github/actions/revision-report/render_comment.py": [`NAME = "${SITE_NAME}"`],
    // Programs that read the JSON report may look for this one.
    ".github/actions/revision-report/result_file.py": ['REPORT_TOOL_V1 = "Compair CAD Review"'],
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

// The only places where an earlier name may stay, and what each may say there.
const kept = {
  // The settings of the repository, until they have the present name.
  ".github/workflows/cad-report.yml": ["DATUM_APP_CLIENT_ID", "DATUM_APP_PRIVATE_KEY"],
  // The engineering term, in the names of STEP entities.
  "site/src/formats/step/damagedStep.ts": ["|DATUM|"],
  "workers/geometry/compair_geom/damaged.py": ["|DATUM|"],
};

test("no tracked file has an earlier name", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(tracked.length > 300);
  const found = tracked.filter((path) => {
    if (path === "site/scripts/name.test.mjs") return false;
    const text = (kept[path] ?? []).reduce((rest, allowed) => rest.replaceAll(allowed, ""), read(path));
    return /dat[ua]m(?![a-z])|compear|misprint/i.test(path + "\n" + text);
  });
  assert.deepEqual(found, []);
});
