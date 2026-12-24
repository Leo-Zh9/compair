// Holds what the page said against what really changed, as far as a script can.
const uncertain = ["unresolved_identity", "geometry_inconclusive"];
// The pixels in the color of a change that a person can notice.
export const visible = 12;
// Null stands for a change that has no place in the model.
const hidden = (colored) => colored !== null && !(colored >= visible);

export const sourceUrl = ({ repo, ...pair }, side) =>
  `https://raw.githubusercontent.com/${repo}/${pair[side][0]}/${pair[side][1].split("/").map(encodeURIComponent).join("/")}`;

// Every public file beside itself. The page has to open it and find no change, or say why it cannot.
export const twice = (sources) => sources.flatMap(({ repo, license, commit, reader = false, files }) => files.map((path) => ({
  id: "", group: "Public files", same: true, reader, repo, license, changed: false, old: [commit, path], new: [commit, path],
  facts: `The same file twice: ${repo}, ${path}`,
}))).map((pair, i) => ({ ...pair, id: "P" + String(i + 1).padStart(3, "0") }));

export function takePart(list, part) {
  const [number, of] = part.split("/").map(Number);
  if (!(number >= 1 && number <= of)) throw new Error(`There is no part ${part}.`);
  return list.filter((_, i) => i % of === number - 1);
}

// What contradicts the facts in one pair. No fault does not mean right: whether the page names the right
// part and the right size, a person has to read. Without counts a changed pair is not judged at all.
export function judge(pair, seen) {
  if (seen?.answer !== "compared") {
    const late = seen?.answer === "refused" && /timed out/i.test(seen.said);
    // Whoever reads a refusal of a sound file has to see whether it is right.
    return { compared: false, late, refused: seen?.answer === "refused" && !late && !pair.broken && !pair.same, counts: [] };
  }
  const { changes, rows, clicks, colored } = seen;
  const count = (...categories) => changes.filter((c) => categories.includes(c.category)).length;
  const known = changes.filter((c) => !uncertain.includes(c.category));
  // The facts of made pairs name the part, if its file does.
  const right = pair.parts ? known.filter(({ name }) => pair.parts.some((part) => plain(name).includes(plain(part)))) : known;
  const moved = /\bmodel (moved|turned)/i.test(seen.said);
  const warned = (moved && !pair.reshaped || seen.remarks.some((r) => r.differs)) && !/No changes (found|detected)/.test(seen.said);
  // A person reads the list, not the report behind it.
  const listed = rows > 0 && changes.length > 0;
  const shape = right.filter((c) => ["geometry_modified", "property_changed", "added", "removed"].includes(c.category));
  const found = (pair.reshaped ? shape : right).length > 0;
  const vague = pair.changed && listed && count(...uncertain) > 0 && !found;
  const shown = listed && found;
  // Beside new names the sentence still speaks for the shape. Beside a wrong shape it does not help.
  const names = known.every((c) => ["metadata_changed", "quantity_changed", "hierarchy_changed"].includes(c.category));
  const missed = pair.changed && !vague && !shown && !(warned && (!listed || names));
  return {
    compared: true,
    missed,
    uncertain: vague,
    // Above the list or in its place. The list itself does not have it.
    sentence: Boolean(pair.changed && !missed && !vague && !shown),
    alarm: pair.changed ? pair.reshaped === false && count("geometry_modified") > 0 : known.length > 0 || moved || (rows > 0 && !changes.length),
    wrongPart: known.length > right.length,
    // The file is damaged, and the page shows what is left of it as if that were the whole.
    quiet: Boolean(pair.damaged) && !damage.test([seen.said, ...seen.remarks.map((r) => r.text)].join(" ")),
    unsure: Boolean(pair.same) && count(...uncertain) > 0,
    // After at most one click.
    unseen: listed && (clicks > 1 || hidden(colored)),
    lost: seen.lost === true,
    broken: seen.faults.length > 0,
    counts: pair.changed && pair.counts && shown && !vague ? differences(pair.counts, count) : [],
    open: Boolean(pair.changed && !pair.counts && !pair.broken),
  };
}

const damage = /damaged|incomplete|cut off|missing|could not be (read|drawn)/i;
const plain = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, "");

// A category that the facts do not name must not be there. Null means that its number is not known, and
// names, quantities and assemblies may follow from another change.
function differences(facts, count) {
  const every = ["added", "removed", "geometry_modified", "position_modified", "property_changed", ...uncertain];
  return [...new Set([...every, ...Object.keys(facts)])].flatMap((category) => {
    const right = category in facts ? facts[category] : 0;
    const found = count(category);
    if (right === null || [right].flat().includes(found)) return [];
    return [`${found} ${category.replaceAll("_", " ")}, not ${[right].flat().join(" or ")}`];
  });
}

const cell = (text) => String(text).replace(/[\s<>`]+/g, " ").replace(/[\\|[\]!]/g, "\\$&").trim();
const seconds = (ms) => (ms / 1000).toFixed(1) + " s";

// What the script finds in one run: a line for the summary with a test and the pairs that it is about.
function summary(rows) {
  const compared = rows.filter((r) => r.compared);
  const share = (test, of) => `${of.filter(test).length} of ${of.length}`;
  const times = compared.map((r) => r.seen.ms).sort((a, b) => a - b);
  return {
    "Changed, but shown as unchanged": share((r) => r.missed, compared.filter((r) => r.pair.changed)),
    "Changed, and the page cannot tell": share((r) => r.uncertain, compared.filter((r) => r.pair.changed)),
    "Changed, and only a sentence says so": share((r) => r.sentence, compared.filter((r) => r.pair.changed)),
    "The same shape, but shown as changed": share((r) => r.alarm, compared.filter((r) => !r.pair.changed || r.pair.reshaped === false)),
    "Changed, and a part is listed that did not change": share((r) => r.wrongPart, compared.filter((r) => r.pair.parts)),
    "Other counts than the facts": share((r) => r.counts.length, compared.filter((r) => r.pair.changed && r.pair.counts)),
    "Changed, but not judged: the facts have no counts": share((r) => r.open, compared.filter((r) => r.pair.changed)),
    "Not in color when it opens": share((r) => hidden(r.seen.opening ?? r.seen.colored), compared.filter((r) => r.seen.rows && (r.seen.opening !== undefined || !r.seen.clicks))),
    "Not in color after one click": share((r) => r.unseen, compared.filter((r) => r.seen.rows)),
    "Click lost": share((r) => r.lost, compared.filter((r) => r.seen.lost !== undefined)),
    "Script errors in the page": share((r) => r.broken, compared),
    "Damaged, but opened without a word about it": share((r) => r.quiet, rows.filter((r) => r.pair.damaged)),
    "The same file twice, and the page is not sure": share((r) => r.unsure, rows.filter((r) => r.pair.same)),
    "Refused with a reason": share((r) => r.answer === "refused" && !r.late, rows),
    "Ran out of time": share((r) => r.late, rows),
    "No answer": share((r) => r.answer === "none", rows),
    "Not run, or the files could not be loaded": share((r) => r.answer === "no files", rows),
    "Requests to other addresses": share((r) => r.seen?.requests.length, rows),
    "Time to the result, median": times.length ? seconds(times[times.length >> 1]) : "",
    "Time to the result, longest": times.length ? seconds(times.at(-1)) : "",
  };
}

const found = ({ answer, counts, ...r }) => [
  r.missed && (r.pair.small ? "missed, at the threshold" : "missed"), r.uncertain && "uncertain", r.sentence && "only a sentence", r.alarm && "false alarm", r.wrongPart && "other part",
  r.quiet && "opened, damage not said", r.unsure && "not sure about the same file", r.late && "ran out of time", r.refused && "refused", ...counts, r.unseen && "not in color",
  r.lost && "click lost", r.broken && "script error", r.open && "not judged",
  { none: "no answer", "no files": "not run" }[answer],
].filter(Boolean).join(", ") || "nothing";

// A refusal of a broken file, or of any public one, is an answer. Its reasons are counted here, and a person reads them.
function refusals(pairs, rows, line, rule) {
  const reasons = Map.groupBy(rows.filter((r) => r.answer === "refused" && !r.late && !r.refused), (r) => r.seen.said.replace(/\s+/g, " "));
  const library = pairs.filter((pair) => pair.reader).length;
  return [
    ...(library ? ["", `${library} of these ${pairs.length} files come from the libraries that the site reads with. They are easier than others.`] : []),
    ...(reasons.size ? ["", line("Refused because", "Files", "Such as"), rule(3)] : []),
    ...[...reasons].sort(([, a], [, b]) => b.length - a.length)
      .map(([said, list]) => line(said, list.length, list.slice(0, 3).map((r) => r.pair.id).join(", "))),
  ];
}

// One column for each run, the oldest first. The words of the page are those of the last one.
// A group of made pairs is long, and lists only those with a finding.
export function table(pairs, runs, group) {
  if (!pairs.length || runs.some(({ results }) => !results.size)) throw new Error("A run without results has no table.");
  const columns = runs.map(({ results }) => pairs.map((pair) => {
    const seen = results.get(pair.id);
    return { pair, seen, answer: seen?.answer ?? "no files", ...judge(pair, seen) };
  }));
  const line = (...cells) => `| ${cells.map(cell).join(" | ")} |`;
  const rule = (n) => "|" + " --- |".repeat(n);
  const sums = columns.map(summary);
  const titles = runs.map(({ where, results }) =>
    `${where}, ${[...new Set([...results.values()].map((seen) => seen.width))].join(" and ")} px wide`);
  return [
    "## " + (group ?? "Known pairs"), "",
    line("Found by the script", ...titles), rule(1 + runs.length),
    ...Object.keys(sums[0]).map((name) => line(name, ...sums.map((sum) => sum[name]))),
    ...refusals(pairs, columns.at(-1), line, rule),
    "", group ? "Pairs without a finding are not listed." : "Whether the page names the right part and size, a person has to read.", "",
    line("Pair", ...titles, "The page says", "What really changed"), rule(3 + runs.length),
    ...pairs.flatMap((pair, i) => {
      if (group && columns.every((rows) => found(rows[i]) === "nothing")) return [];
      const { seen } = columns.at(-1)[i];
      const said = seen?.said ?? seen?.faults.join(" ") ?? "";
      return line(pair.id, ...columns.map((rows) => found(rows[i])), said.replace(/\s+/g, " ").slice(0, 160), pair.facts);
    }),
  ].join("\n") + "\n";
}
