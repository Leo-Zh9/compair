// A DWG (AutoCAD) is turned into a DXF by a library, dwgdxf, and then read as one. What the library leaves out or
// works out in another way than AutoCAD is refused here, because nothing else would say so.
import { checkText } from "../damaged.ts";
import { asText, isBinary } from "../dxf/binary.ts";
import type { Input, Reader } from "../model.ts";
import { ext } from "../settings.ts";
import { drawingText } from "../text.ts";
import { Damaged, unreadable, Unsupported } from "../unsupported.ts";
import { corrected } from "./splines.ts";

type Converted = { dxf: Uint8Array; skippedRecords: number; diagnostics: { code: string }[] };
export type Convert = (bytes: Uint8Array) => Converted | Promise<Converted>;

// The file begins with its version: AutoCAD R13, R14, 2000, 2004, 2007, 2010, 2013 and 2018. Later releases write the last one.
const versions = ["AC1012", "AC1014", "AC1015", "AC1018", "AC1021", "AC1024", "AC1027", "AC1032"];
export const dwgVersion = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, 6));

const locked = "This DWG has a password. Save it without one.";

// Each record of a type, with the values under each of its codes. The library writes a code in three letters.
function* records(text: string, type: string) {
  for (const part of text.split("\r\n  0\r\n" + type + "\r\n").slice(1)) {
    const end = part.indexOf("\r\n  0\r\n"), lines = part.slice(0, end < 0 ? undefined : end).split("\r\n");
    const values = new Map<number, string[]>();
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const list = values.get(+lines[i]);
      if (list) list.push(lines[i + 1]);
      else values.set(+lines[i], [lines[i + 1]]);
    }
    yield (code: number) => values.get(code) ?? [];
  }
}

// The text with the control points that AutoCAD would write.
function withSplines(text: string) {
  const mark = "\r\n  0\r\nSPLINE\r\n", parts = text.split(mark);
  let i = 0, block = "", placed: Set<string> | undefined;
  // Shapes on a paper layout are not compared, unless its block is placed in the drawing.
  const onSheet = (tags: (code: number) => string[]) => {
    if (!block.startsWith("*PAPER_SPACE")) return !block && Number(tags(67)[0]) === 1;
    placed ??= new Set([...records(text, "INSERT")].map((insert) => insert(2)[0]?.toUpperCase()));
    return !placed.has(block);
  };
  for (const tags of records(text, "SPLINE")) {
    const points = corrected(tags), opened = parts[i].split("\r\n  0\r\nBLOCK\r\n");
    if (opened.length > 1) block = /(?:^|\n)  2\r\n(.*)\r\n/.exec(opened.at(-1)!)?.[1].toUpperCase() ?? "";
    if (opened.at(-1)!.includes("\r\n  0\r\nENDBLK\r\n")) block = "";
    i++;
    if (points === "unknown" && !onSheet(tags)) throw new Unsupported("A spline of this DWG cannot be read exactly. Save the drawing as DXF in AutoCAD and compare that.");
    if (!points || points === "unknown") continue;
    const lines = parts[i].split("\r\n"), at = [0, 0, 0];
    for (let k = 0; k + 1 < lines.length && +lines[k]; k += 2) {
      const axis = [10, 20, 30].indexOf(+lines[k]);
      if (axis >= 0) lines[k + 1] = String(points[at[axis]++][axis]);
    }
    parts[i] = lines.join("\r\n");
  }
  return parts.join(mark);
}

async function dwgText(bytes: Uint8Array, load: Reader["dwg"]) {
  const version = dwgVersion(bytes);
  if (!version.startsWith("AC")) throw new Damaged("This is not a DWG file, or it is damaged. Download or export it again.");
  if (!versions.includes(version)) throw new Unsupported("Only DWG files in the formats of AutoCAD R13 to 2018 are read. Save this one in the 2018 format.");
  if (version > "AC1015" && bytes[24] & 1) throw new Unsupported(locked);
  const convert = await load!().catch((cause) => {
    throw new Error("The DWG reader could not be loaded. Try again.", { cause });
  });
  const { dxf, skippedRecords, diagnostics } = await Promise.resolve(bytes).then(convert).catch((cause) => {
    throw /password/i.test(String(cause)) ? new Unsupported(locked) : new Damaged(unreadable("dwg"), { cause });
  });
  // This one is about data beside the drawing, such as the rule of an array, that is kept as it is.
  if (skippedRecords || diagnostics.some(({ code }) => code !== "auxiliary-object-preserved"))
    throw new Unsupported("Parts of this DWG cannot be read. Repair it with AUDIT in AutoCAD and save it again, or export it as DXF.");
  const text = drawingText(dxf);
  // The library leaves out walls and the like without a word when the file has no picture of them.
  for (const tags of records(text, "CLASS"))
    if (+tags(281)[0] && /^(A?AEC|ABST_)/.test(tags(1)[0])) throw new Unsupported("This DWG can hold objects of AutoCAD Architecture or Civil 3D, which are not read. Run EXPORTTOAUTOCAD there and compare the files that it writes.");
  return withSplines(text);
}

// The line in a message is one of the text made here.
export const withoutLine = (message: string) => message.replace(/, line \d+(?=\))| \(line \d+\)/, "");

// What the reader of drawings says, in the words of this format.
export function inDwg(message: string) {
  message = withoutLine(message);
  if (message.includes("3DSOLID")) return "This DWG holds 3D solids, which are not compared. Export them as STEP.";
  if (message.startsWith("Incomplete or empty DXF")) return "This DWG has no shapes in model space.";
  return message.includes("DWG") ? message : message.replaceAll("DXF", "DWG"); // one from here can advise a DXF
}

// The text of a drawing, as DXF.
export async function sourceText({ name, bytes }: Input, reader: Reader) {
  if (ext(name) === "dwg") return dwgText(bytes, reader.dwg);
  return checkText(isBinary(bytes) ? asText(bytes) : drawingText(bytes), "DXF");
}
