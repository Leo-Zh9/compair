import { standardBytes } from "./limits.ts";
import type { Input } from "./model.ts";
import { formatForExtension } from "./registry.ts";
import { ext, kind } from "./settings.ts";
import type { Remark } from "../types.ts";
import { Damaged, Unsupported } from "./unsupported.ts";
import { unzip } from "./unzip.ts";

// How a file begins that can only be of one type. The ending decides for all others.
const begins: [string, RegExp][] = [
  ["dwg", /^AC10\d\d\0/], ["glb", /^glTF[\x01\x02]\0{3}/], ["3dm", /^3D Geometry File Format /], ["ply", /^ply\r?\n\s*(?:comment[^\n]*\n\s*)*format /],
  ["ifc", /^(?:\xef\xbb\xbf)?\s*ISO-10303-21\s*;[^]*?\bFILE_SCHEMA\s*\(\s*\(\s*'\s*IFC/i], ["step", /^(?:\xef\xbb\xbf)?\s*ISO-10303-21\s*;[^]*?\bFILE_SCHEMA\s*\(/i],
  ["iges", /^.{72}S[ 0]{6}1[ \t]*\r?\n/], ["brep", /^\s*(?:DBRep_DrawableShape\s+)?CASCADE Topology V\d/],
  ["kicad_sch", /^(?:\xef\xbb\xbf)?\s*EESchema\s/],
  ["dxf", /^\s*(?:999[ \t]*\r?\n[^\n]*\n\s*)*0[ \t]*\r?\n[ \t]*SECTION[ \t]*\r?\n/],
  ["gltf", /^\s*\{\s*"(?:asset|scenes?|nodes|meshes|accessors|bufferViews|buffers|materials|extensionsUsed)"\s*:/],
];
// A comment ends at its first "-->" and at no later one, or each comment would double the time.
const page = /^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>\s*|<!--(?:(?!-->)[^])*-->\s*)*<(?:!doctype html|html)[\s>]/i;
const same = [["step", "stp"], ["iges", "igs"]];

// Such as OBJ for "Wavefront OBJ"
const called = (type: string) => (formatForExtension(type)?.name ?? type).replace(/^(?:Open CASCADE|Wavefront|Expanded|Gazebo|MuJoCo|ASCII|AutoCAD) | 2\.0$/g, "");

// Some programs save an IFC file in a zip, under the same ending.
function unpacked(bytes: Uint8Array) {
  let size = 0, files: Uint8Array[] = [];
  try {
    files = Object.values(unzip(bytes, (file) => /(?:^|\/)(?!\._)[^/]*\.ifc$/i.test(file.name) && (size += file.originalSize) <= standardBytes));
  } catch {
    throw new Damaged("This IFC file is damaged, and parts may be missing from it. Download or export it again.");
  }
  if (size > standardBytes) throw new Unsupported(`The IFC file unpacks to ${Math.ceil(size / 1024 / 1024)} MB. Choose one that stays under 100 MB.`);
  if (files.length !== 1) throw new Unsupported(`This IFC file is a zip with ${files.length || "no"} IFC files in it. Choose one IFC file.`);
  return files[0];
}

/** The file under the ending of what it holds, and with the one that it had. */
export function trueType<T extends Input>(file: T): T {
  const head = new TextDecoder("latin1").decode(file.bytes.subarray(0, 20_000)), named = ext(file.name);
  if (!named) return file;
  if (named === "ifc" && head.startsWith("PK\x03\x04")) return { ...file, bytes: unpacked(file.bytes) };
  if (page.test(head)) throw new Damaged(`This is a web page, not the ${called(named)} file. Download the file itself.`);
  const type = begins.find(([, begin]) => begin.test(head))?.[0];
  if (type === "kicad_sch" && named === "sch") return { ...file, name: `${file.name}.${type}` }; // so KiCad 5 and older call it, and Eagle too
  return !type || named === type || same.some((both) => both.includes(named) && both.includes(type)) ? file : { ...file, name: `${file.name}.${type}`, named };
}

/** What to say about files that hold another type than their names. */
export function renamed(files: Input[]): Remark[] {
  const said = files.map(({ name, named }) => {
    const type = ext(name) === "gltf" ? "glTF" : ext(name).toUpperCase();
    return named && `named .${named}, but holds ${type}. Opened as ${type}.`;
  });
  const texts = said[0] === said[1] ? [said[0] && "Both files are " + said[0].replace("holds", "hold")] : said.map((text, i) => text && `The ${i ? "new" : "old"} file is ${text}`);
  return texts.flatMap((text) => (text ? [{ kind: "check_files", text, differs: false }] : []));
}

/** Both files with their true types, which have to go together. */
export function trueTypes(old: Input, now: Input) {
  const files = [old, now].map(trueType), [wrong] = renamed(files);
  if (wrong && kind(files[0].name) !== kind(files[1].name)) throw new Unsupported(wrong.text.replace(/Opened as .*/, "Choose two files of the same kind."));
  return files;
}
