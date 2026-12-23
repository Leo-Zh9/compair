import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { Matrix4 } from "three";
import type { ParsedPart } from "../approx/diff.ts";
import { numbers, part } from "./parts.ts";
import { Unsupported } from "./unsupported.ts";

type Ref = { id: string; m: Matrix4 };
type Object3MF = { name: string; p: number[]; index: number[]; refs: Ref[] };
const scales = new Map(
  Object.entries({ micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }),
);

function damaged(): never {
  throw new Error("Could not read 3MF geometry.");
}

const limit = 100 * 1024 * 1024;
const isModel = /^3d\/.*\.model$/i;
function unzip(bytes: Uint8Array) {
  let size = 0;
  let files: Record<string, Uint8Array> = {};
  try {
    files = unzipSync(bytes, {
      filter(file) {
        if (!isModel.test(file.name)) return false;
        size += file.originalSize;
        return size <= limit;
      },
    });
  } catch {
    damaged(); // the messages of the zip and XML readers do not name the file
  }
  if (size > limit) throw new Error("Use a 3MF model under 100 MB uncompressed.");
  return Object.values(files);
}

// Everything in the file but its triangles, pictures and dates, as text. Two files hold the same prints
// only when this is equal too. Null when it is not known.
//
// Slicer settings, painted triangles and extensions refer to triangles and vertices by their number, and
// can cut a body away or add to it. A file with any of these keeps its triangles in the text as well.
const pictures = /^(?:metadata|thumbnails?|auxiliaries)\/.*\.(?:png|jpe?g|webp)$/i;
const packaging = /^\[content_types\]\.xml$|(?:^|\/)_rels\//i;
const dates = /<metadata name="(?:Creation|Modification)Date"[^<>]*>[^<]*<\/metadata>\s*/g;
const plain = /<vertex(?:\s+[xyz]="[^"<>]*"){3}\s*\/>\s*|<triangle(?:\s+v[123]="[^"<>]*"){3}\s*\/>\s*/g;
const core = new Set(["model", "metadata", "metadatagroup", "resources", "basematerials", "base", "object", "mesh",
  "vertices", "triangles", "components", "component", "build", "item"]);

function besides(bytes: Uint8Array) {
  const latin1 = new TextDecoder("latin1"); // one character for each byte
  let size = 0,
    files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => !pictures.test(file.name) && (size += file.originalSize) <= 2 * limit,
    });
  } catch {
    return null;
  }
  if (size > 2 * limit) return null;
  let numbered = false;
  const whole: string[] = [],
    rest: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    let text = latin1.decode(data),
      left = text;
    if (isModel.test(name)) {
      text = text.replace(dates, "");
      left = text.replace(plain, "");
      for (const [, tag] of left.matchAll(/<\/?([\w:.-]+)/g)) if (!core.has(tag)) numbered = true;
    } else if (!packaging.test(name)) numbered = true;
    whole.push(name, String(text.length), text);
    rest.push(name, String(left.length), left);
  }
  return (numbered ? whole : rest).join("\n");
}

function read(model: Uint8Array) {
  const objects = new Map<string, Object3MF>(),
    build: Ref[] = [];
  let current: Object3MF | undefined,
    scale = 0,
    refused = "";
  const parser = new SaxesParser();
  parser.on("error", damaged);
  parser.on("doctype", () => {
    throw new Error("Unsupported XML declaration.");
  });
  parser.on("opentag", ({ name, attributes: a }) => {
    switch (name.split(":").pop()) {
      case "model":
        scale = scales.get(a.unit ?? "millimeter") ?? 0;
        if (!scale) throw new Error("Unsupported 3MF unit.");
        if (a.requiredextensions) refused = "The 3MF model needs an extension. Export a plain 3MF model.";
        break;
      case "object":
        if (!a.id || objects.has(a.id) || current) throw new Error("Invalid 3MF object.");
        current = { name: a.name || "Object " + a.id, p: [], index: [], refs: [] };
        objects.set(a.id, current);
        break;
      case "vertex":
        for (const n of [a.x, a.y, a.z].map(Number)) {
          if (current && !Number.isFinite(n)) throw new Error("Invalid 3MF vertex.");
          current?.p.push(n);
        }
        break;
      case "triangle":
        for (const k of ["v1", "v2", "v3"]) {
          const id = Number(a[k]);
          if (!Number.isInteger(id) || id < 0 || id >= (current?.p.length ?? 0) / 3)
            throw new Error("Invalid 3MF triangle.");
          current!.index.push(id);
        }
        break;
      case "component":
      case "item": {
        if (Object.keys(a).some((k) => k.endsWith(":path")))
          refused = "External 3MF components are unsupported.";
        const m = new Matrix4();
        if (a.transform) {
          const t = numbers(a.transform, 12);
          m.set(t[0], t[3], t[6], t[9], t[1], t[4], t[7], t[10], t[2], t[5], t[8], t[11], 0, 0, 0, 1);
        }
        (current?.refs ?? build).push({ id: a.objectid, m });
        break;
      }
    }
  });
  parser.on("closetag", (tag) => {
    if (tag.name.split(":").pop() === "object") current = undefined;
  });
  parser.write(new TextDecoder().decode(model)).close();
  return { objects, build, scale, refused };
}

export function threeMF(bytes: Uint8Array) {
  const models = unzip(bytes).map(read);
  if (!models.length) throw new Error("Missing 3MF model.");
  // Every model was read to its end first, so that a damaged file is reported as damaged.
  if (models.length > 1) throw new Unsupported("Use one self-contained 3MF model.");
  const { objects, build, scale, refused } = models[0];
  if (refused) throw new Unsupported(refused);
  const parts: ParsedPart[] = [];
  let size = 0,
    visits = 0;
  function visit(ref: Ref, world: Matrix4, path: string[]) {
    const o = objects.get(ref.id);
    if (!o || !scale || !(o.index.length || o.refs.length) || path.length > 64 || ++visits > 5000)
      throw new Error("Invalid or deeply nested 3MF assembly.");
    const transform = world.clone().multiply(ref.m);
    if (o.index.length) {
      size += o.p.length + o.index.length;
      if (size > 24000000) throw new Error("3MF assembly is too large.");
      parts.push(part(o.name, path, o.p, o.index, transform, scale));
    }
    for (const child of o.refs) visit(child, transform, [...path, o.name]);
  }
  for (const item of build) visit(item, new Matrix4(), []);
  return { parts, besides: besides(bytes) };
}
