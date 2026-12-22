import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { Matrix4 } from "three";
import type { ParsedPart } from "../approx/diff.ts";
import { numbers, part } from "./parts.ts";

type Ref = { id: string; m: Matrix4 };
type Object3MF = { name: string; p: number[]; index: number[]; refs: Ref[] };
const scales = new Map(
  Object.entries({ micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }),
);

function damaged(): never {
  throw new Error("Could not read 3MF geometry.");
}

function unzip(bytes: Uint8Array) {
  let found = 0, large = false;
  let files: Record<string, Uint8Array> = {};
  try {
    files = unzipSync(bytes, {
      filter(file) {
        if (!/^3d\/.*\.model$/i.test(file.name)) return false;
        large ||= file.originalSize > 100 * 1024 * 1024;
        return ++found === 1 && !large;
      },
    });
  } catch {
    damaged(); // the messages of the zip and XML readers do not name the file
  }
  if (found > 1 || large) throw new Error("Use one self-contained 3MF model under 100 MB uncompressed.");
  return Object.values(files)[0];
}

export function threeMF(bytes: Uint8Array) {
  const model = unzip(bytes);
  if (!model) throw new Error("Missing 3MF model.");
  const objects = new Map<string, Object3MF>(),
    build: Ref[] = [];
  let current: Object3MF | undefined,
    scale = 0;
  const parser = new SaxesParser();
  parser.on("error", damaged);
  parser.on("doctype", () => {
    throw new Error("Unsupported XML declaration.");
  });
  parser.on("opentag", ({ name, attributes: a }) => {
    switch (name.split(":").pop()) {
      case "model":
        scale = scales.get(a.unit ?? "millimeter") ?? 0;
        if (!scale || a.requiredextensions) throw new Error("Unsupported 3MF unit or required extension.");
        break;
      case "object":
        if (!a.id || objects.has(a.id) || current) throw new Error("Invalid 3MF object.");
        current = { name: a.name || "Object " + a.id, p: [], index: [], refs: [] };
        objects.set(a.id, current);
        break;
      case "vertex":
        current?.p.push(Number(a.x), Number(a.y), Number(a.z));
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
          throw new Error("External 3MF components are unsupported.");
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
  return { parts };
}
