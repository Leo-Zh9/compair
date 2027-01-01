import { sizeError } from "../formats/registry.ts";
import { defaults, ext, extensions, kind, onlySdf, validate, type Settings } from "../formats/settings.ts";
import type { Side } from "../types.ts";

export type Files = Partial<Record<Side, File>>;

export function pairError({ base, head }: Files, settings: Settings) {
  for (const f of [base, head]) {
    if (!f) continue;
    if (/\.(zip|7z|rar|tar|t?gz)$/i.test(f.name)) return `Unpack ${f.name} first and choose a file from it.`;
    if (/\.(oas|oasis)$/i.test(f.name)) return `Save ${f.name} as GDSII first. OASIS is not supported.`;
    if (!extensions.includes(ext(f.name))) return f.name + " is unsupported. Export a STEP file or mesh first.";
    if (!f.size) return f.name + " is empty.";
    const error = sizeError(f);
    if (error) return error;
  }
  if (!base || !head) return "";
  const family = kind(base.name);
  if (family !== kind(head.name)) return "Select two 3D models, two robot descriptions, two drawings, two GDSII layouts, or two boards or two schematics from the same program.";
  if (onlySdf(base.name, head.name)) return onlySdf(base.name, head.name);
  try {
    validate(family === "model" ? settings : { ...settings, tolerance: defaults.tolerance });
  } catch {
    return "Set a surface threshold between 0.001 and 100 mm.";
  }
  return "";
}

// What to say about files that were dropped or chosen together.
export function placed(files: File[]) {
  if (files.length > 2) return "Choose just two files: the old and the new revision.";
  if (files.length < 2) return "";
  const known = files[0].lastModified !== files[1].lastModified;
  return (known ? "The file with the older date is the old revision." : "Both files have the same date.") + " Swap them if the order is wrong.";
}

export function addFiles(current: Files, files: File[], side?: Side): Files {
  if (files.length === 2) {
    const [base, head] = [...files].sort((a, b) => a.lastModified - b.lastModified);
    return { base, head };
  }
  if (files.length > 2 || (!side && !files.length)) return current;
  return { ...current, [side ?? (current.base ? "head" : "base")]: files[0] };
}
