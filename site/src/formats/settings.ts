import { PRECISION_TIERS, type PrecisionMode, type PrecisionTier } from "../approx/flatten.ts";

import { formatForExtension } from "./registry.ts";
export { extensions } from "./registry.ts";

export const units = { mm: 1, cm: 10, m: 1000, in: 25.4 };
export type Unit = keyof typeof units;
export const unitNames: Record<Unit, string> = { mm: "millimeters", cm: "centimeters", m: "meters", in: "inches" };

export const PRECISION_MODES: readonly PrecisionMode[] = Object.freeze(["auto", ...PRECISION_TIERS]);
export const PASS2_FALLBACK_MARKER = "Pass-2 high-precision refinement could not finish";

export type ScaleBracketName = "micro" | "standard" | "large" | "site";
export type ScaleBracket = {
  name: ScaleBracketName;
  label: string;
  minMm: number;
  maxMm: number;
  defaultThresholdMm: number;
};

// ISO 2768-1 inspired scale brackets: four simplified bands (<20, 20-500, 500-5000, >5000 mm)
// approximating ISO 2768-1's piecewise absolute tolerance progression.
export const SCALE_BRACKETS: readonly Readonly<ScaleBracket>[] = Object.freeze([
  Object.freeze({ name: "micro", label: "Micro (< 20 mm)", minMm: 0, maxMm: 20, defaultThresholdMm: 0.02 }),
  Object.freeze({ name: "standard", label: "Standard (20–500 mm)", minMm: 20, maxMm: 500, defaultThresholdMm: 0.15 }),
  Object.freeze({ name: "large", label: "Large (500–5,000 mm)", minMm: 500, maxMm: 5000, defaultThresholdMm: 0.50 }),
  Object.freeze({ name: "site", label: "Site (> 5,000 mm)", minMm: 5000, maxMm: Infinity, defaultThresholdMm: 2.0 }),
]);

export function scaleBracket(extentMm: number): ScaleBracket {
  if (extentMm === Infinity) return SCALE_BRACKETS[3];
  const extent = Number.isFinite(extentMm) && extentMm >= 0 ? extentMm : 0;
  if (extent < 20) return SCALE_BRACKETS[0];
  if (extent <= 500) return SCALE_BRACKETS[1];
  if (extent <= 5000) return SCALE_BRACKETS[2];
  return SCALE_BRACKETS[3];
}

export type ErrorBounds = {
  /** Parsed coordinate storage roundoff upper bound (half-ULP of stored coordinates), NOT native CAD authoring/export tolerance such as STEP UNCERTAINTY_MEASURE_WITH_UNIT. */
  sourcePrecisionMm: number;
  numericalErrorMm: number;
  significanceThresholdMm: number;
  scaleBracket: ScaleBracketName;
  tessellationDeflectionMm?: number;
  precisionTier?: PrecisionTier;
};

export type Settings = { base: Unit; head: Unit; tolerance: number; precision?: PrecisionMode };
export const finest = 0.001; // mm, the smallest threshold
export const defaults: Settings = { base: "mm", head: "mm", tolerance: 0.15 };
export function ext(name: string) {
  return name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "";
}
export function kind(name: string) {
  const format = formatForExtension(ext(name));
  if (!format) throw new Error("Unsupported file. Export a STEP or mesh file first.");
  return format.family;
}
export function validate(options: Settings) {
  if (
    ![options.base, options.head].every((u) => Object.hasOwn(units, u)) ||
    !Number.isFinite(options.tolerance) ||
    options.tolerance < finest ||
    options.tolerance > 100
  )
    throw new Error(`Choose valid units and a surface threshold between ${finest} and 100 mm.`);
  if (options.precision !== undefined && !PRECISION_MODES.includes(options.precision))
    throw new Error("Choose a valid precision mode (auto, ultra, high, standard, or coarse).");
}
// SDF and the others name and place the same robot by other rules, so every pose would seem to differ.
export const onlySdf = (base: string, head: string) =>
  kind(base) === "robot" && (ext(base) === "sdf") !== (ext(head) === "sdf") ? "An SDF file can only be compared with another SDF file." : "";
