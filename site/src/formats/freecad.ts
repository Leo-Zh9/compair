import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { Matrix4, Quaternion, Vector3 } from "three";
import { Damaged, Unsupported } from "./unsupported.ts";

// A FreeCAD file is a zip with a list of objects and a shape for most of them. The shapes of the steps that made a part
// are in it too, so the file is read as FreeCAD shows it: an object that is hidden there is left out.
type Values = Record<string, string>;
type Entry = { name: string; type: string; properties: Map<string, { tag: string; values: Values }[]> };
export type Shown = { name: string; path: string[]; file: string; matrix: Matrix4 };

const limit = 400 * 1024 * 1024;
const damaged = () => new Damaged("This FreeCAD file is damaged. Save or download it again.");
// Sketches, planes and copies of edges that only help to build a part
const helper = /^(?:Sketcher::|App::(?:Origin|Plane|Line|Point)|Part::(?:Part2DObject|\w+(?:Plane|Line|Point)$|LocalCoordinateSystem)|PartDesign::(?:Plane|Line|Point|CoordinateSystem|ShapeBinder|SubShapeBinder))/;
const container = /^App::(?:Part|LinkGroup|DocumentObjectGroup)/, folder = /^App::DocumentObjectGroup/; // a folder has no place and hides nothing

function read(text: string, root: string, item: string) {
  const entries = new Map<string, Entry>(), types = new Map<string, string>(), stack: string[] = [];
  let entry: Entry | undefined, property: { tag: string; values: Values }[] | undefined;
  const parser = new SaxesParser();
  const refuse = () => { throw damaged(); };
  parser.on("error", refuse);
  parser.on("doctype", refuse);
  parser.on("opentag", ({ name: tag, attributes }) => {
    const values = attributes as Values, parent = stack.at(-1);
    stack.push(tag);
    if (tag === "Object" && parent === "Objects") types.set(values.name, values.type);
    else if (tag === item && parent === root) entries.set(values.name, (entry = { name: values.name, type: types.get(values.name) ?? "", properties: new Map() }));
    else if (tag === "Property" && entry) entry.properties.set(values.name, (property = []));
    else property?.push({ tag, values });
  });
  parser.on("closetag", ({ name: tag }) => {
    stack.pop();
    if (tag === "Property") property = undefined;
    else if (tag === item && stack.at(-1) === root) entry = undefined;
  });
  parser.write(text).close();
  return entries;
}

const value = (entry: Entry | undefined, name: string, key = "value") => entry?.properties.get(name)?.[0]?.values[key];
const listed = (entry: Entry, name: string) => (entry.properties.get(name) ?? []).filter(({ tag }) => tag === "Link").map(({ values }) => values.value);
function placement(entry: Entry) {
  const at = entry.properties.get("Placement")?.[0]?.values, n = (key: string) => Number(at![key]);
  if (!at) return new Matrix4();
  const matrix = new Matrix4().compose(new Vector3(n("Px"), n("Py"), n("Pz")), new Quaternion(n("Q0"), n("Q1"), n("Q2"), n("Q3")).normalize(), new Vector3(1, 1, 1));
  if (!matrix.elements.every(Number.isFinite)) throw damaged();
  return matrix;
}

// The objects that a file shows. An object that only one of two files shows, and the other one hides, was not removed.
export function freecadShown(bytes: Uint8Array) {
  const { objects, visible } = open(bytes);
  return new Set([...objects.keys()].filter(visible));
}

function open(bytes: Uint8Array) {
  let size = 0, files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: ({ name, originalSize }) => /^(?:Gui)?Document\.xml$|\.brp$/i.test(name) && (size += originalSize) <= limit });
  } catch {
    throw damaged();
  }
  if (size > limit) throw new Error("This FreeCAD file unpacks to more than 400 MB. Export the changed parts from both revisions as STEP.");
  if (!files["Document.xml"]) throw new Damaged("This is not a FreeCAD file, or it is damaged. Save or download it again.");
  const text = (name: string) => new TextDecoder().decode(files[name]);
  const objects = read(text("Document.xml"), "ObjectData", "Object");
  const views = files["GuiDocument.xml"] ? read(text("GuiDocument.xml"), "ViewProviderData", "ViewProvider") : new Map<string, Entry>();
  return { files, objects, visible: (name: string) => value(views.get(name), "Visibility") === "true" };
}

// The shapes to compare and their places. `also` holds what the other file shows.
export function freecad(bytes: Uint8Array, also = new Set<string>()) {
  const { files, objects, visible } = open(bytes);
  const members = (entry: Entry) => [...listed(entry, "Group"), ...listed(entry, "ElementList")];
  const inBody = new Set<string>(), inside = new Set<string>(), used = new Set<string>();
  for (const entry of objects.values()) {
    if (entry.type === "PartDesign::Body") for (const name of [...listed(entry, "Group"), ...listed(entry, "Model")]) inBody.add(name);
    else if (container.test(entry.type)) for (const name of members(entry)) inside.add(name);
    else if (entry.type !== "App::Link") for (const property of entry.properties.values()) for (const { tag, values } of property)
      if (/^(?:Link|LinkSub|XLink)$/.test(tag)) used.add(values.value ?? values.obj ?? values.name);
  }
  // A file that a script saved does not say what is shown. Then the objects that no other one is made from are the parts.
  const anyShown = [...objects.values()].some(({ name, type }) => !helper.test(type) && !container.test(type) && visible(name));
  const shown = ({ name, type }: Entry) => folder.test(type) || (anyShown ? visible(name) || (also.has(name) && !used.has(name)) : container.test(type) || !used.has(name));

  const parts: Shown[] = [], left = new Set<string>();
  const walk = (entry: Entry, path: string[], outer: Matrix4, from: Entry[] = []) => {
    if (from.includes(entry) || from.length > 100) throw damaged();
    const label = value(entry, "Label")?.trim() || entry.name, deeper = [...from, entry];
    if (container.test(entry.type)) {
      const matrix = folder.test(entry.type) ? outer : outer.clone().multiply(placement(entry));
      for (const name of members(entry)) {
        const member = objects.get(name);
        if (member && !inBody.has(name) && shown(member)) walk(member, [...path, label], matrix, deeper);
      }
    } else if (entry.type === "App::Link") {
      const target = objects.get(value(entry, "LinkedObject", "name") ?? "");
      if (value(entry, "LinkedObject", "file")) left.add("Parts that are in other FreeCAD files were not compared.");
      else if (Number(value(entry, "ElementCount") ?? 0) > 0 || (value(entry, "Scale") && Number(value(entry, "Scale")) !== 1)) left.add("Arrays and scaled copies made with links were not compared.");
      else if (target) {
        // A link replaces the place of its object, unless it says that it adds to it.
        const matrix = outer.clone().multiply(placement(entry));
        if (value(entry, "LinkTransform") !== "true") matrix.multiply(placement(target).invert());
        const before = parts.length;
        walk(target, path, matrix, deeper);
        if (!container.test(target.type) && parts.length === before + 1) Object.assign(parts[before], { name: label });
      }
    } else if (/^Mesh::/.test(entry.type)) left.add("Meshes in a FreeCAD file were not compared.");
    else if (!helper.test(entry.type)) {
      const file = value(entry, "Shape", "file");
      if (!file) return;
      if (!/\.brp$/i.test(file)) throw new Unsupported("Export the FreeCAD model as STEP. Its shapes are saved in a form that cannot be read.");
      if (!files[file]) throw damaged();
      if (files[file].length) parts.push({ name: label, path, file, matrix: outer });
    }
  };
  for (const entry of objects.values()) if (!inBody.has(entry.name) && !inside.has(entry.name) && shown(entry)) walk(entry, [], new Matrix4());
  return { parts, files, warning: [...left].join(" ") || undefined };
}
