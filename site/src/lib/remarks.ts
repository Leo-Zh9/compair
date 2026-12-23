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

// What to say when a report lists no changes. A remark that differs stands in place of "no changes".
export function withoutChanges(report: Pick<Report, "remarks">, none = "No changes found.") {
  const found = differing(report);
  return (found.length ? sentences(found) : [none, ...sentences(report.remarks ?? [])]).join(" ");
}

export const onlyRemarks = (report: Pick<Report, "remarks">) =>
  [...new Set(differing(report).map((r) => ONLY[r.kind]))].join(" and ");
