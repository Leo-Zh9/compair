// node scripts/format-docs.mjs : writes the lists of file types outside the site from the folders in src/formats.
// docs.mjs in a folder holds its rows in README.md (readme) and docs/formats.md (guide), and its words in llms.txt.
// The Action takes the extensions. `named` keeps them out of its default paths, for types that are most often something else.
// Where a list has another order than the site, docs.mjs says so with a place of its own.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const at = (path) => new URL("../" + path, import.meta.url), last = 1e6;
const folders = await Promise.all(readdirSync(at("src/formats"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(async ({ name }) => {
  const docs = at(`src/formats/${name}/docs.mjs`);
  return { name, formats: (await import(at(`src/formats/${name}/format.ts`))).formats, ...(existsSync(docs) && (await import(docs)).docs) };
}));

const sorted = (place) => [...folders].sort((a, b) =>
  (place(a) ?? a.formats[0].place ?? last) - (place(b) ?? b.formats[0].place ?? last) || (a.formats[0].name < b.formats[0].name ? -1 : 1));
const rows = (key) => sorted(() => undefined).flatMap((folder) => folder[key] ?? []);

// The one place in the file that fits is replaced.
function put(path, pattern, text) {
  const old = readFileSync(at(path), "utf8"), found = old.match(new RegExp(pattern, "gm"));
  if (found?.length !== 1) throw new Error(`${path}: expected one place for ${pattern}, found ${found?.length ?? 0}.`);
  return [path, old.replace(new RegExp(pattern, "m"), (_, before, after) => before + text + after)];
}
const table = (header) => `(^\\| ${header.join(" \\| ")} \\|\\n\\|[-| ]+\\|\\n)(?:\\|.*\\n)+()`;
const words = sorted(({ llmsPlace }) => llmsPlace).flatMap(({ llms }) => llms ?? []);
const reviewed = sorted(({ action }) => action?.place).map(({ formats, action }) => ({ named: action?.named, list: action?.extensions ?? formats.flatMap(({ extensions }) => extensions) }));

export const lists = [
  put("../README.md", table(["Files", "What is compared", "On pull requests"]), rows("readme").join("\n") + "\n"),
  put("../docs/formats.md", table(["Files", "What is compared", "Left out or refused"]), rows("guide").join("\n") + "\n"),
  put("public/llms.txt", "(^- \\[Format guide\\]\\([^)]*\\): ).*(; supported entities)", words.slice(0, -1).join(", ") + " and " + words.at(-1)),
  put("../action.yml", "(^  paths:\\n    description: .*\\n    default: \").*(\")",
    reviewed.filter(({ named }) => !named).flatMap(({ list }) => list).map((extension) => ":(icase)*." + extension).join(" ")),
  put("../.github/actions/revision-report/report.sh", "(^FORMATS=\").*(\")", reviewed.flatMap(({ list }) => list).join(" ")),
];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  for (const [path, text] of lists) writeFileSync(at(path), text);
