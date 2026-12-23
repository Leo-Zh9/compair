import { LABEL, PRIORITY, type Report } from "../types.ts";
import { delta, facts, modelShift, SAMPLED, type Decisions } from "./review.ts";
import { noChanges, onlyRemarks, partsOf } from "./remarks.ts";
import type { ChangeRow } from "./rows.ts";
import { SITE_NAME } from "./site.ts";

// Names come from the compared files. In a code span they stay on one line, and Markdown,
// HTML and @mentions in them are plain text. A fence is longer than any run of backticks inside.
// Joiners stay: words and emoji are written with them.
export function code(text: string) {
  const line = text.replace(/(?:(?![\u200c\u200d])[\p{C}\p{Z}])+/gu, " ").trim();
  if (!/[^\u200c\u200d]/.test(line)) return "`Unnamed part`"; // an empty span would open the next one
  if (!line.includes("`")) return "`" + line + "`";
  const fence = "`".repeat(1 + line.match(/`+/g)!.reduce((n, run) => Math.max(n, run.length), 0));
  return fence + " " + line + " " + fence;
}

// Other text can quote a file too. It only needs a code span when Markdown could act on it.
const plain = (text: string) => (/^[\p{L}\p{N} .,:;()+'"%°²³·→—=-]*$/u.test(text) ? text : code(text));

function names(report: Report, sentence: string) {
  const parts = partsOf(report, sentence);
  if (!parts) return "";
  const listed = parts.listed.map(({ name, count, size }) => [count + code(name), size].filter(Boolean).join(" "));
  return ` Parts: ${listed.join(", ")}${parts.more ? ` and ${parts.more} more` : ""}.`;
}

// The exported review: one line per change, with everything the list says about it.
export function markdown(
  { report, title, notes }: { report: Report; title: string; notes: string[] },
  rows: ChangeRow[],
  decisions: Decisions,
  source: string,
  stamp: string,
) {
  const counts = PRIORITY.filter((c) => report.counts[c]).map((c) => `- ${report.counts[c]} ${LABEL[c]}`);
  const only = onlyRemarks(report);
  const changes = rows.map((r) =>
    "- " + [
      `**${delta(r)}**`,
      code(r.property ? r.part : r.name),
      facts(r).filter((f) => f.text !== SAMPLED).map((f) => plain(f.text)).join("; "),
      decisions[r.i],
    ].filter(Boolean).join(" · "));
  const shift = modelShift(report);
  if (shift) changes.unshift(shift + "\n");
  return `# ${plain(title || "CAD comparison")}

${notes.length ? notes.map((n) => `> ${plain(n)}${names(report, n)}`).join("\n") + "\n\n" : ""}**Mode:** ${report.mode}  
**Generated:** ${stamp}

## Counts
${counts.join("\n") || (only ? `_Only ${only}_` : `_${noChanges(report, shift ? "other changes" : "changes")}_`)}

${source}

## Changes
${changes.join("\n") || "_None_"}${rows.some((r) => r.peak !== undefined) ? `\n\n${SAMPLED}.` : ""}

---
Reviewed with ${SITE_NAME}.
`;
}
