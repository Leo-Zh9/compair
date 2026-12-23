import { mm } from "../formats/remarks.ts";
import type { Remark, Report } from "../types.ts";

const ONLY = {
  below_threshold: "differences below the threshold",
  left_out: "differences in what was left out",
  open_mesh: "meshes that are no longer closed",
  large_surface: "surfaces too large to check closely",
  check_files: "files that may not belong together",
};
const differing = ({ remarks = [] }: Pick<Report, "remarks">) => remarks.filter((r) => r.differs);
const sentences = (remarks: Remark[]) => remarks.map((r) => r.text);

// The names behind a sentence that counts parts. The sentence itself never has words from a file.
const LISTED = 12;
export function partsOf({ remarks = [] }: Pick<Report, "remarks">, sentence: string, show: (name: string) => string) {
  const parts = remarks.find((r) => r.text === sentence)?.parts;
  if (!parts) return "";
  const said = parts.slice(0, LISTED).map((p) => (p.count > 1 ? `${p.count} × ` : "") + show(p.name) + (p.mm ? ` ${p.count > 1 ? "up to " : ""}${mm(p.mm)}` : ""));
  const more = parts.slice(LISTED).reduce((sum, { count }) => sum + count, 0);
  return "Parts: " + said.join(", ") + (more ? ` and ${more} more` : "");
}

// Smaller edits can be there, so the threshold belongs to every sentence that says nothing was found.
export const noChanges = ({ threshold_mm }: Pick<Report, "threshold_mm">, what = "changes") =>
  `No ${what} found` + (threshold_mm ? ` above ${threshold_mm} mm` : "");

// What to say when a report lists no changes. A remark that differs stands in place of "no changes".
export function withoutChanges(report: Pick<Report, "remarks" | "threshold_mm">, none = noChanges(report) + ".") {
  const found = differing(report);
  return (found.length ? sentences(found) : [none, ...sentences(report.remarks ?? [])]).join(" ");
}

export const onlyRemarks = (report: Pick<Report, "remarks">) =>
  [...new Set(differing(report).map((r) => ONLY[r.kind]))].join(" and ");
