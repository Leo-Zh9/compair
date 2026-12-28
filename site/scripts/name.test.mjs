import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { OLD_SITE_URLS, SITE_NAME, SITE_URL } from "../src/lib/site.ts";

// Every name and address that the product has had. The Go module, the command and DATUM_ settings keep theirs.
const names = /\b(?:Dat[ua]m|Apart|Compear|Compair)\b|(?:\/\/|%2F)(?:datum-diff|compear)|Leo-Zh9\/(?:datum(?!\/services\/api)|compear)/g;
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
    ".github/actions/revision-report/result_file.py": ['REPORT_TOOL_V1 = "Datum CAD Review"'],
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
