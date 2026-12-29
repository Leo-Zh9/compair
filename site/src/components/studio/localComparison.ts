import { defaults, ext, units, validate, type Settings, type Unit } from "../../formats/settings.ts";
import { formatForExtension } from "../../formats/registry.ts";
import { pairError } from "../../lib/filePair.ts";

type Precision = NonNullable<Settings["precision"]>;
type RequestedSettings = Settings & { precision: Precision };

export type LocalSlot = { id: number; file: File | null; customName: string | null; unit: Unit };
export type LocalOptions = { tolerance: number; precision: Precision };
export const localDefaults: Readonly<LocalOptions> = Object.freeze({ tolerance: defaults.tolerance, precision: "auto" });

export const unitlessModel = (file: File | null) => !!file && /^(stl|obj|brep)$/.test(ext(file.name));
export const usesFallbackUnits = (file: File | null) => unitlessModel(file) || (!!file && ext(file.name) === "dxf");
export const needsCadPrecision = (file: File | null) => !!file && formatForExtension(ext(file.name))?.group === "cad";

export const isModel = (file: File | null) => !!file && formatForExtension(ext(file.name))?.family === "model";

// A link can choose the unit before its file is here.
export function replaceLocalFile(slot: LocalSlot, file: File | null): LocalSlot {
  return { ...slot, file, unit: slot.file ? defaults.head : slot.unit };
}

// Capture the filled slots once, in display order. The same settings object goes
// to the reader, the installed report, and the decision identity.
export function localComparison(base: File, baseUnit: Unit, slots: readonly LocalSlot[], options: LocalOptions) {
  const filled = slots.filter((slot): slot is LocalSlot & { file: File } => !!slot.file);
  if (!filled.length || filled.length > 4 || slots.length > 4)
    throw new Error("Choose one base and up to four revisions.");
  const model = isModel(base);
  return filled.map(slot => {
    const settings: RequestedSettings = {
      base: usesFallbackUnits(base) ? baseUnit : defaults.base,
      head: usesFallbackUnits(slot.file) ? slot.unit : defaults.head,
      tolerance: model ? options.tolerance : defaults.tolerance,
      precision: needsCadPrecision(base) || needsCadPrecision(slot.file) ? options.precision : "auto",
    };
    validate(settings);
    const error = pairError({ base, head: slot.file }, settings);
    if (error) throw new Error(error);
    if (!model && filled.length > 1)
      throw new Error("Compare URDF, expanded Xacro or DXF files one pair at a time.");
    return { id: slot.id, file: slot.file, customName: slot.customName, settings: Object.freeze(settings) };
  });
}

export type UnitFit = Readonly<{ side: "base" | "head"; unit: Unit }>;
export type InstalledLocalBatch = Readonly<{
  baseFile: File;
  baseUnit: Unit;
  options: Readonly<LocalOptions>;
  nameSlots: readonly Readonly<{ id: number; file: File; variantId: string; unit: Unit }>[];
}>;

// A fit is a suggestion for one installed pair. The base is shared by every
// revision; changing one head's unit does not change the other heads.
export function refitLocalBatch(batch: InstalledLocalBatch, variantId: string, hint: UnitFit) {
  const target = batch.nameSlots.find(slot => slot.variantId === variantId);
  if (!target || !Object.hasOwn(units, hint.unit)) return null;
  const file = hint.side === "base" ? batch.baseFile : hint.side === "head" ? target.file : null;
  const previous = hint.side === "base" ? batch.baseUnit : target.unit;
  if (!unitlessModel(file) || hint.unit === previous) return null;
  return {
    baseFile: batch.baseFile,
    baseUnit: hint.side === "base" ? hint.unit : batch.baseUnit,
    options: batch.options,
    slots: batch.nameSlots.map(slot => ({
      id: slot.id, file: slot.file, customName: null,
      unit: hint.side === "head" && slot === target ? hint.unit : slot.unit,
    })),
  };
}
