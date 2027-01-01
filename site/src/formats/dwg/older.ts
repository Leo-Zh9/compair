// The formats of AutoCAD R13 and R14 have no place for the unit of the drawing, and that of R13 none for a hatch.
import type { Drawing } from "../entities.ts";
import { unitNames, type Settings } from "../settings.ts";
import type { Change } from "../../types.ts";
import { dwgVersion } from "./dwg.ts";

const releases: Record<string, string> = { AC1012: "R13", AC1014: "R14" };
const release = (bytes: Uint8Array) => releases[dwgVersion(bytes)];
const files = ["old", "new"] as const;

// Where only one file is that old, it is read in the unit that the other one states, unless the visitor chose one.
export function lentUnit(drawings: [Drawing, Drawing], bytes: [Uint8Array, Uint8Array], { base, head }: Settings) {
  const [was, is] = bytes.map(release), side = was ? 0 : 1, { stated, scale } = drawings[1 - side];
  if (!was === !is || !stated) return;
  const chosen = [base, head][side], text = `The ${files[side]} file is in the format of AutoCAD ${was ?? is}, which holds no unit. It was read in `;
  return chosen !== "mm" ? { side, text: `${text}${unitNames[chosen]}, as chosen. The ${files[1 - side]} file is in ${stated}.` }
    : { side, text: `${text}${stated}, the unit of the ${files[1 - side]} file.`, mm: scale };
}

// AutoCAD writes a hatch as a block of lines there, which is then listed.
export const filledBlocks = (bytes: [Uint8Array, Uint8Array], changes: Change[]) =>
  bytes.filter((one) => release(one) === "R13").length === 1 && changes.some(({ name }) => /\*X\d/.test(name))
    ? "The format of AutoCAD R13 holds a hatch as a block named *X. Such a block can stand for a filled area of the other file." : undefined;
