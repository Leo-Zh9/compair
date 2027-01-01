import { markdown } from "./markdown.ts";
import { previewNote, type Preview } from "./githubPreview.ts";
import { kind, type Settings } from "../formats/settings.ts";
import type { Decisions } from "./review.ts";
import type { ChangeRow } from "./rows.ts";
import { SITE_NAME } from "./site.ts";
import type { Report, Scene } from "../types.ts";

export type ReviewExportFormat = "md" | "json";
type ReviewData = { report: Report; scene: Scene; title: string; notes: string[] };

// Keep whole-report limitations even when the exported list contains a known change.
export function reportNotes(report: Report) {
  return [...(report.notes ?? []), ...(report.remarks ?? []).map(remark => remark.text)];
}

// State requested settings only where they apply, separately from measured report bounds.
export function pairSettingsNotes(report: Report, settings: Settings, old: string, next: string) {
  const notes: string[] = [];
  const unitless = (name: string) => /\.(stl|obj|brep)$/i.test(name);
  if (unitless(old)) notes.push(`Old file units (unitless input): ${settings.base}.`);
  if (unitless(next)) notes.push(`New file units (unitless input): ${settings.head}.`);
  const threshold = report.error_bounds?.significanceThresholdMm ?? report.threshold_mm;
  if (threshold !== undefined) {
    notes.push(`Surface threshold requested: ${settings.tolerance} mm. Reported: ${threshold} mm.`);
  }
  if ([old, next].some(name => /\.(ste?p|ige?s|brep|fcstd)$/i.test(name))) {
    const tier = report.error_bounds?.precisionTier;
    notes.push(`Requested CAD precision: ${settings.precision ?? "standard"}.${tier ? ` Reported tier: ${tier}.` : ""}`);
  }
  return notes;
}

export function previewReviewNotes(preview: Preview, report: Report, settings: Settings) {
  const pair = preview.files[preview.index];
  return [
    `${preview.repo} · PR #${preview.pr}`,
    `Base commit: ${preview.base}`, `Head commit: ${preview.head}`,
    `Report covers file pair ${preview.index + 1} of ${preview.files.length} shown in this preview.`,
    previewNote(preview),
    ...pairSettingsNotes(report, settings, pair.old, pair.next),
    ...(kind(pair.next) === "model" ? ["Highlighted faces contain samples that differ. On coarse meshes, a highlighted triangle can extend beyond the edit."] : []),
    ...(preview.run && /\.ste?p$/i.test(pair.next) ? ["See the GitHub report for exact STEP checks.",
      `https://github.com/${preview.repo}/actions/runs/${preview.run}`] : []),
  ].filter(Boolean);
}

export function reviewExport(
  format: ReviewExportFormat, data: ReviewData, rows: ChangeRow[], decisions: Decisions,
  source: string, stamp: string,
) {
  // A program that reads the JSON gets no null: the list is empty and any other field is left out.
  const report = { ...data.report, geometry_bom: data.report.geometry_bom ?? [] };
  const content = format === "json"
    ? JSON.stringify({ title: data.title, notes: data.notes, report, review: decisions, source }, (_, value) => value ?? undefined, 2)
    : markdown(data, rows, decisions, source, stamp);
  return {
    content,
    filename: SITE_NAME.toLowerCase() + "-review." + format,
    mime: format === "json" ? "application/json" : "text/markdown",
  };
}

export function downloadReview(file: ReturnType<typeof reviewExport>) {
  const blob = new Blob([file.content], { type: file.mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.filename;
  anchor.click();
  // Allow the browser to initiate the download before releasing the blob.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
