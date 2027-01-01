import { compareBoards } from "./boardChanges.ts";
import { placeStep } from "./kicad/kicad.ts";
import type { Schematic } from "./kicad/schematic.ts";
import { records } from "./records.ts";
import { remark } from "./remarks.ts";
import { compareSchematics } from "./schematicChanges.ts";

// What is listed and drawn for two boards or two schematics, whichever program wrote them.
export function boards(...both: Parameters<typeof compareBoards>) {
  const { documents, remarks, moved } = compareBoards(...both), result = records(...documents);
  result.report.threshold_mm = placeStep;
  if (moved) result.report.registration = {
    translation_mm: [...moved.by, 0], rotation_deg: 0, agreeing_occurrences: moved.found, next_largest_group: 0, of_occurrences: moved.of, drawing: true,
  };
  for (const found of remarks) remark(result.report, found);
  result.scene.flat = true;
  return result;
}

export function schematics(a: Schematic, b: Schematic) {
  const { documents, remarks } = compareSchematics(a, b), result = records(...documents);
  result.report.threshold_mm = placeStep;
  for (const found of remarks) remark(result.report, found);
  result.scene.flat = true;
  return result;
}
