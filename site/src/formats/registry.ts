import { standardBytes } from "./limits.ts";
import * as list from "./list.ts";

// Browser import families; only files from the same family can be compared.
type Family = "model" | "robot" | "drawing" | "layout" | `${string}board` | `${string}schematic`;
type Group = "cad" | "mesh" | "structured";

// A type is described in format.ts of its own folder.
export type BrowserFormat = {
  name: string;
  extensions: readonly string[];
  family: Family;
  group: Group;
  place?: number; // in all lists of types. Without one it comes last, by its name
  about: string; // one line for the documentation: what is compared, and what to know first
  limits?: string; // what the visitor is told before a comparison
  limitsPlace?: number; // where that stands among the limits, if not at `place`
  beta?: true; // shown as Beta wherever the formats are listed
  unitless?: true; // the file does not say its unit, so the visitor does
  single?: true; // one mesh for the whole model
  triangles?: true; // the surfaces in the file are triangles already
  printed?: true; // made for printing. The same triangles in both files are no change
  zUp?: true; // written with Z up
  fullNames?: true; // short names keep the ending
  largest?: { bytes: number; error: string }; // instead of 100 MB
};

export const last = 1e6;
const place = (format: BrowserFormat) => format.place ?? last;
export const browserFormats: readonly BrowserFormat[] = Object.values(list).flatMap(({ formats }) => formats)
  .sort((a, b) => place(a) - place(b) || (a.name < b.name ? -1 : 1));

export const extensions = browserFormats.flatMap((format) => format.extensions);

export function formatForExtension(extension: string) {
  return browserFormats.find((format) => format.extensions.includes(extension));
}

export const formatOf = (file: string) => formatForExtension(/\.([^.]+)$/.exec(file)?.[1].toLowerCase() ?? "");

export const lacksUnit = (name: string) => !!formatForExtension(name.split(".").at(-1)!.toLowerCase())?.unitless;

export function formatLabel(format: BrowserFormat) {
  return format.name + (format.beta ? " Beta" : "") + " (" + format.extensions.map((extension) => "." + extension).join(", ") + ")";
}

export function sizeError(file: { name: string; size: number }) {
  const { bytes, error } = formatOf(file.name)?.largest ?? { bytes: standardBytes, error: "Choose files up to 100 MB each." };
  return file.size > bytes ? error : "";
}
