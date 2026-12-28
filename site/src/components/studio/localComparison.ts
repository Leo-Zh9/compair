import { defaults, ext, kind, validate, type Settings, type Unit } from "../../formats/settings.ts";
import { formatForExtension } from "../../formats/registry.ts";
import { pairError } from "../../lib/filePair.ts";

type Precision = NonNullable<Settings["precision"]>;
type RequestedSettings = Settings & { precision: Precision };

export type LocalSlot = { id: number; file: File | null; customName: string | null; unit: Unit };
export type LocalOptions = { tolerance: number; precision: Precision };
export const localDefaults: Readonly<LocalOptions> = Object.freeze({ tolerance: defaults.tolerance, precision: "auto" });

export const unitlessModel = (file: File | null) => !!file && /^(stl|obj|brep)$/.test(ext(file.name));
export const needsCadPrecision = (file: File | null) => !!file && formatForExtension(ext(file.name))?.group === "cad";

export function replaceLocalFile(slot: LocalSlot, file: File | null): LocalSlot {
  return { ...slot, file, unit: defaults.head };
}

// Capture the filled slots once, in display order. The same settings object goes
// to the reader, the installed report, and the decision identity.
export function localComparison(base: File, baseUnit: Unit, slots: readonly LocalSlot[], options: LocalOptions) {
  const filled = slots.filter((slot): slot is LocalSlot & { file: File } => !!slot.file);
  if (!filled.length || filled.length > 4 || slots.length > 4)
    throw new Error("Choose one base and up to four revisions.");
  return filled.map(slot => {
    const settings: RequestedSettings = {
      base: unitlessModel(base) ? baseUnit : defaults.base,
      head: unitlessModel(slot.file) ? slot.unit : defaults.head,
      tolerance: options.tolerance,
      precision: needsCadPrecision(base) || needsCadPrecision(slot.file) ? options.precision : "auto",
    };
    validate(settings);
    const error = pairError({ base, head: slot.file }, settings);
    if (error) throw new Error(error);
    if (kind(base.name) !== "model" || kind(slot.file.name) !== "model")
      throw new Error("Use Advanced compare for URDF, expanded Xacro or DXF files.");
    return { id: slot.id, file: slot.file, customName: slot.customName, settings: Object.freeze(settings) };
  });
}
