// A DWG (AutoCAD) is turned into a DXF by a library, dwgdxf, and then read as one. What the library leaves out or
// works out in another way than AutoCAD is refused here, because nothing else would say so.
import { checkText } from "../damaged.ts";
import { refuseBinary } from "../drawing.ts";
import type { Input, Reader } from "../model.ts";
import { ext } from "../settings.ts";
import { drawingText } from "../text.ts";
import { Damaged, unreadable, Unsupported } from "../unsupported.ts";

type Converted = { dxf: Uint8Array; skippedRecords: number; diagnostics: { code: string }[] };
export type Convert = (bytes: Uint8Array) => Converted | Promise<Converted>;

// The file begins with its version: AutoCAD 2000, 2004, 2007, 2010, 2013 and 2018. Later releases write the last one.
const versions = ["AC1015", "AC1018", "AC1021", "AC1024", "AC1027", "AC1032"];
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

// A DWG can hold a spline as the points on it, or as a ring. The library then works out the control points of a DXF.
// They are those of AutoCAD, except in these cases.
function inexact(tags: (code: number) => string[]) {
  const flags = Number(tags(70)[0]);
  if (tags(11).length) {
    const ends = [12, 13].map((code) => Math.hypot(...[code, code + 10, code + 20].map((k) => Number(tags(k)[0] ?? 0))));
    return !tags(10).length || Number(tags(44)[0]) > 1e-6 || ends.some((long) => long && Math.abs(long - 1) > 1e-6) || (!!(flags & 1) && !(ends[0] && ends[1]));
  }
  if (!(flags & 2)) return false;
  const knots = tags(40).map(Number), steps = knots.slice(1).map((knot, i) => knot - knots[i]).filter((step) => step > 0);
  return Math.max(...steps) - Math.min(...steps) > 1e-6 * Math.max(...steps);
}

async function dwgText(bytes: Uint8Array, load: Reader["dwg"]) {
  const version = dwgVersion(bytes);
  if (!version.startsWith("AC")) throw new Damaged("This is not a DWG file, or it is damaged. Download or export it again.");
  if (!versions.includes(version)) throw new Unsupported("Only DWG files in the formats of AutoCAD 2000 to 2018 are read. Save this one in the 2018 format.");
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
  for (const tags of records(text, "SPLINE")) if (inexact(tags)) throw new Unsupported("A spline of this DWG cannot be read exactly. Save the drawing as DXF in AutoCAD and compare that.");
  return text;
}

// What the reader of drawings says, in the words of this format.
export function inDwg(message: string) {
  message = message.replace(/, line \d+(?=\))| \(line \d+\)/, ""); // of the DXF made here
  if (message.includes("3DSOLID")) return "This DWG holds 3D solids, which are not compared. Export them as STEP.";
  if (message.startsWith("Incomplete or empty DXF")) return "This DWG has no shapes in model space.";
  return message.includes("DWG") ? message : message.replaceAll("DXF", "DWG"); // one from here can advise a DXF
}

// The text of a drawing, as DXF.
export async function sourceText({ name, bytes }: Input, reader: Reader) {
  if (ext(name) === "dwg") return dwgText(bytes, reader.dwg);
  refuseBinary(bytes);
  return checkText(drawingText(bytes), "DXF");
}
