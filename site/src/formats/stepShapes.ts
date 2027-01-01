import { textOf } from "./stepText.ts";

const ELSEWHERE = /=\s*PROPERTY_DEFINITION\s*\(\s*'external definition'/i;

// The parts of an assembly can be STEP files of their own, which the browser cannot open.
export const partsElsewhere = (bytes: Uint8Array) => ELSEWHERE.test(textOf(bytes));

// Why a sound STEP file shows no part. Nothing is said about shapes that the kernel cannot read.
export function noShapes(bytes: Uint8Array) {
  const text = textOf(bytes);
  if (!/^\s*ISO-10303-21\s*;/i.test(text) || /(?:FACE|TESSELLATED|_SOLID)\w*\s*\(/i.test(text)) return;
  if (ELSEWHERE.test(text)) return "The parts of this STEP file are in other files. Export the assembly as one STEP file.";
  if (/(?:GEOMETRIC_CURVE_SET|WIREFRAME_MODEL)\s*\(/i.test(text)) return "This STEP file holds only lines or points. Export the solid or surface body.";
  return "This STEP file has no shape. Export the part again.";
}

// Whether the file holds closed solids and no surface that can have an edge of its own.
const LOOSE = /\b(?:OPEN_SHELL|SHELL_BASED_SURFACE_MODEL|FACE_BASED_SURFACE_MODEL|GEOMETRIC_SET|GEOMETRIC_CURVE_SET|TESSELLATED_\w+)\s*\(/i;
export const onlySolids = (bytes: Uint8Array) => /\bCLOSED_SHELL\s*\(/i.test(textOf(bytes)) && !LOOSE.test(textOf(bytes));
