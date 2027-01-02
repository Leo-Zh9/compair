import { Matrix4 } from "three";
import type { IfcAPI } from "web-ifc";
import type { Parsed, ParsedPart } from "../../approx/diff.ts";
import { damagedStep } from "../step/damagedStep.ts";
import { addPiece, type Unmeasured } from "../helpers.ts";
import { maxParts, maxTriangles } from "../limits.ts";
import { join, part } from "../parts.ts";
import { count } from "../remarks.ts";
import { Damaged, Unsupported } from "../unsupported.ts";
import type { Change, Remark, Scene } from "../../types.ts";

// IFC files are read with web-ifc, which builds the triangles from the definitions in the file, with openings cut out.
// Equal definitions always get equal triangles.

type Value = { type: number; value: string | number | boolean };
type Line = { expressID: number; type: number; [attribute: string]: unknown };
type Mesh = { positions: Float32Array; index: Uint32Array };
type Facts = Record<string, string | number>;

const damagedFile = () => new Damaged("This IFC file is damaged, and parts may be missing from it. Download or export it again.");
const SEGMENTS = 32; // points on a full circle, the first one twice
// The file is in meters for the library, which also turns its Z axis to -Y.
const upright = new Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1);
// What the library says when a style or an optional place is missing, which leaves the shape as it is.
const HARMLESS = /\[Get(?:Color|RefArgument|LineType)\(\)\]/;
// Representations without a surface.
const LINES = /^(?:Axis|Box|FootPrint|Annotation|Plan|Reference|CoG|Profile|Annotation2D|BoundingBox|(?:Geometric)?Curve(?:Set|2D|3D)?|GeometricSet|Point|PointCloud|Edge)$/;

const refs = (value: unknown) => [value].flat().flatMap((v) => ((v as Value | null)?.type === 5 ? [(v as Value).value as number] : []));
const text = (value: unknown) => String((value as Value | null)?.value ?? "");
const plain = (type: string) => type.replace(/^Ifc/, "").replace(/StandardCase$|ElementedCase$/, "").replace(/(?<=[a-z])(?=[A-Z])/g, " ");

function checked(bytes: Uint8Array) {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 20_000));
  if (/^PK/.test(head)) throw new Unsupported("Unzip the IFC file first. This one is compressed.");
  if (/^[^\w]*<\?xml|^[^\w]*<\w*:?ifc/i.test(head)) throw new Unsupported("Export the IFC file in the usual form. The XML form cannot be read.");
  const schema = /^\s*ISO-10303-21\s*;[^]*?\bFILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/i.exec(head)?.[1].trim().toUpperCase();
  if (!schema?.startsWith("IFC")) throw new Damaged("This is not an IFC file, or it is damaged. Download or export it again.");
  if (!/^IFC(?:2X3|4|4X[1-3]|4X3_(?:RC[1-4]|ADD[12]))$/.test(schema)) throw new Unsupported("Export the IFC file as IFC2x3, IFC4 or IFC4.3. This version cannot be read.");
  return damagedStep(bytes, "IFC");
}

// The drafts of IFC4.3 have a type for each kind of ground. The final one has a single type and names the kind beside
// it, which is returned for each object. What the library does not know it would leave out without a word, so the names
// of all types are returned too.
function renamed(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes), types = new Set<string>(), ground = new Map<number, string>(), pieces: Uint8Array[] = [];
  if (!/FILE_SCHEMA\s*\(\s*\(\s*'\s*IFC4X/i.test(text.slice(0, 20_000))) return { bytes, types, ground };
  let from = 0;
  for (const { 0: all, 1: id, 2: written, index } of text.matchAll(/#(\d+)\s*=\s*(IFC\w+)/gi)) {
    const type = written.toUpperCase(), kind = /^IFC(SOLID|VOID|WATER)STRATUM$/.exec(type)?.[1];
    types.add(kind ? "IFCGEOTECHNICALSTRATUM" : type);
    if (!kind) continue;
    ground.set(+id, kind);
    pieces.push(bytes.subarray(from, index + all.length - written.length), new TextEncoder().encode("IFCGEOTECHNICALSTRATUM"));
    from = index + all.length;
  }
  return { bytes: pieces.length ? joined([...pieces, bytes.subarray(from)]) : bytes, types, ground };
}

function joined(pieces: Uint8Array[]) {
  const whole = new Uint8Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const piece of pieces) whole.set(piece, at), at += piece.length;
  return whole;
}

// Starts the library. What is returned reads the file.
export async function ifc(api: IfcAPI, locate: ((file: string) => string) | undefined, bytes: Uint8Array): Promise<() => Parsed> {
  const damaged = checked(bytes), known = renamed(bytes), said: string[] = [], { log } = console;
  // The library only writes to the console what it could not read. It takes the console when it starts.
  console.log = (...words) => void said.push(words.join(" "));
  const started = api.Init(locate, true);
  console.log = log;
  await started;
  return () => read(api, known, said, damaged);
}

function read(api: IfcAPI, { bytes, types, ground }: ReturnType<typeof renamed>, said: string[], damaged?: string): Parsed {
  const file = api.OpenModel(bytes, { CIRCLE_SEGMENTS: SEGMENTS, TAPE_SIZE: 2 ** 20 });
  if (file < 0) throw new Damaged("This IFC file cannot be read. Export it again.");
  const line = (id: number) => (api.GetLineType(file, id) ? api.GetLine(file, id) : { expressID: id, type: 0 }) as Line; // a property can be missing
  const all = (type: string) => [...api.GetLineIDsWithType(file, api.GetTypeCodeFromName(type), true)];
  if (all("IFCPROJECT").length !== 1) throw new Damaged("This IFC file has no project, so its unit is not known. Export it again.");

  // What is tied to an object: the objects that it is in, and its properties, type and materials.
  const owner = new Map<number, number>(), tied = new Map<number, number[]>(), kind = new Map<number, number>();
  const relate = (type: string, one: string, many: string, each: (one: number, other: number) => void) => {
    for (const id of all(type)) {
      const relation = line(id);
      for (const from of refs(relation[one])) for (const to of refs(relation[many])) each(from, to);
    }
  };
  const inside = (whole: number, piece: number) => void owner.set(piece, whole);
  relate("IFCRELCONTAINEDINSPATIALSTRUCTURE", "RelatingStructure", "RelatedElements", inside);
  relate("IFCRELNESTS", "RelatingObject", "RelatedObjects", inside);
  relate("IFCRELAGGREGATES", "RelatingObject", "RelatedObjects", inside);
  const tie = (one: number, object: number) => void (tied.get(object)?.push(one) ?? tied.set(object, [one]));
  relate("IFCRELDEFINESBYPROPERTIES", "RelatingPropertyDefinition", "RelatedObjects", tie);
  relate("IFCRELASSOCIATESMATERIAL", "RelatingMaterial", "RelatedObjects", tie);
  relate("IFCRELDEFINESBYTYPE", "RelatingType", "RelatedObjects", (type, object) => void kind.set(object, type));

  // The names and values in a set of properties or quantities. Sets are often shared.
  const sets = new Map<number, Facts>();
  const values = (id: number): Facts => {
    const known = sets.get(id);
    if (known) return known;
    const found: Facts = {}, own = line(id), name = text(own.Name);
    sets.set(id, found);
    if (!own.type) return found;
    const inner = refs(own.HasProperties ?? own.Quantities ?? own.HasQuantities);
    if (/^IfcMaterial/.test(api.GetNameFromTypeCode(own.type))) {
      const names = new Set<string>(), visit = (at: number) => {
        const here = line(at);
        if (here.type === api.GetTypeCodeFromName("IFCMATERIAL")) return void names.add(text(here.Name));
        for (const key of ["ForLayerSet", "MaterialLayers", "ForProfileSet", "MaterialProfiles", "MaterialConstituents", "Materials", "Material"]) refs(here[key]).forEach(visit);
      };
      visit(id);
      found.material = [...names].sort().join(", ");
    } else if (inner.length) {
      for (const [key, value] of Object.entries(gathered(inner))) found[name ? `${name}: ${key}` : key] = value;
    } else {
      const said = Object.entries(own).filter(([key]) => !/^(?:expressID|type|Name|Description|Specification|Unit|Formula|GlobalId|OwnerHistory|UsageName)$/.test(key))
        .flatMap(([, value]) => [value].flat() as (Value | null)[]).filter((v) => v && v.type !== 5 && v.value !== undefined && v.value !== null);
      if (said.length) found[name] = said.length === 1 && typeof said[0]!.value === "number" ? said[0]!.value : said.map(text).join(", ");
    }
    return found;
  };
  // Nothing says which of two values with one name counts, and another export can turn them round.
  const gathered = (ids: number[]) => {
    const found: Facts = {};
    for (const [key, value] of ids.flatMap((id) => Object.entries(values(id)))) found[key] = key in found && found[key] !== value ? [found[key], value].sort().join(", ") : value;
    return found;
  };
  const factsOf = (object: Line) => {
    const facts: Facts = {}, type = kind.get(object.expressID), by = type === undefined ? undefined : line(type);
    for (const key of ["Description", "ObjectType", "LongName", "Tag", "PredefinedType"]) if (text(object[key])) facts[key] = text(object[key]);
    const earth = ground.get(object.expressID);
    if (earth) facts.PredefinedType = earth;
    if (by && text(by.Name)) facts.type = text(by.Name);
    // What the object says itself goes before what its type says.
    Object.assign(facts, gathered([...refs(by?.HasPropertySets), ...(tied.get(type ?? -1) ?? [])]), gathered(tied.get(object.expressID) ?? []));
    return JSON.stringify(Object.entries(facts).sort(([a], [b]) => (a < b ? -1 : 1)));
  };

  const names = new Map<number, { name: string; type: string }>();
  const nameOf = (id: number) => {
    let known = names.get(id);
    if (!known) {
      const { type, Name, LongName } = line(id), word = api.GetNameFromTypeCode(type);
      names.set(id, (known = { name: text(Name) || text(LongName), type: word }));
    }
    return known;
  };
  const pathOf = (id: number) => {
    const path: string[] = [], seen = new Set([id]);
    for (let at = owner.get(id); at !== undefined && !seen.has(at); at = owner.get(at)) {
      seen.add(at);
      const { name, type } = nameOf(at);
      if (!/^Ifc(?:Project|Site)$/.test(type)) path.unshift(name || plain(type));
    }
    return path;
  };

  // Copies share a mesh. The library also gives the same number to equal walls with other openings.
  const meshes = new Map<number, Mesh[]>(), same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);
  const meshOf = (id: number) => {
    const geometry = api.GetGeometry(file, id), known = meshes.get(id) ?? [];
    const corners = api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize()); // each with its normal
    const positions = new Float32Array(corners.length / 2); let index = api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize()).slice();
    for (let i = 0; i < positions.length; i++) positions[i] = corners[2 * i - (i % 3)];
    geometry.delete();
    // A terrain marks the triangles that are a hole in it with a number below zero.
    const flags = api.GetNameFromTypeCode(api.GetLineType(file, id)) === "IfcTriangulatedIrregularNetwork" ? (line(id).Flags as Value[]) : [];
    if (3 * flags.length === index.length) index = index.filter((_, i) => +flags[Math.floor(i / 3)].value! >= 0);
    let mesh = known.find((other) => same(other.index, index) && same(other.positions, positions));
    if (!mesh) meshes.set(id, [...known, (mesh = { positions, index })]);
    return mesh;
  };
  const drawn = (id: number, name: string, path: string[]) => {
    const placed = api.GetFlatMesh(file, id).geometries, pieces: ParsedPart[] = [];
    for (let i = 0; i < placed.size(); i++) {
      const { geometryExpressID, flatTransformation, color: { x, y, z, w }, hasColor } = placed.get(i);
      const mesh = meshOf(geometryExpressID);
      if (!mesh.index.length) continue;
      const channel = (v: number) => Math.round(255 * v).toString(16).padStart(2, "0");
      const color = hasColor === false ? "" : "#" + [x, y, z].map(channel).join("") + (w < 1 ? ` ${Math.round(100 * w)}%` : "");
      const matrix = upright.clone().multiply(new Matrix4().fromArray(flatTransformation));
      pieces.push({ ...part(name, path, mesh.positions, mesh.index, matrix, 1000, mesh), painted: [{ color, indices: mesh.index.length }] });
    }
    (placed as unknown as { delete(): void }).delete();
    return pieces.length ? join(pieces) : undefined;
  };

  // What the file says about an object that is not drawn: its words, and its numbers.
  const history = api.GetTypeCodeFromName("IFCOWNERHISTORY");
  const definition = (id: number) => {
    const numbers: number[] = [], words: string[] = [], seen = new Set<number>();
    const visit = (at: number) => {
      if (seen.has(at)) return;
      seen.add(at);
      if (!api.GetLineType(file, at)) return;
      const { type, arguments: list } = api.GetRawLineData(file, at);
      if (type === history) return; // who exported it, and when
      words.push(String(type));
      const say = (value: unknown): void => {
        if (Array.isArray(value)) return value.forEach(say);
        const { type, value: v } = (value ?? {}) as Value;
        if (type === 5) visit(v as number);
        else if (type === 4 || type === 10) numbers.push(+v), words.push("n");
        else if (v !== undefined && v !== null) words.push(String(v));
      };
      say(list);
    };
    visit(id);
    return { words: words.join(), numbers };
  };

  const parts: ParsedPart[] = [], unmeasured: Unmeasured = new Map(), once = new Map<string, ParsedPart | undefined>();
  let triangles = 0, undrawn = 0;
  const unread = new Set<number>(); // the faces, curves and places that the library names
  for (const id of all("IFCPRODUCT")) {
    const object = line(id), type = api.GetNameFromTypeCode(object.type);
    if (/^IfcOpening/.test(type)) continue; // it is seen in its wall
    const { name } = nameOf(id), path = pathOf(id), shape = refs(object.Representation)[0];
    if (![shape, ...refs(object.ObjectPlacement)].every((ref) => ref === undefined || api.GetLineType(file, ref))) throw damagedFile();
    const leave = (noun: string) => {
      const { words, numbers } = shape === undefined ? { words: "", numbers: [] } : definition(shape);
      addPiece(unmeasured, noun, JSON.stringify([type, name, words]), numbers);
    };
    const left = { IfcSpace: "space", IfcGrid: "grid", IfcAnnotation: "annotation", IfcAlignment: "alignment", IfcDistributionPort: "port", IfcVirtualElement: "virtual element" }[type];
    if (left) { leave(left); continue; }
    said.length = 0;
    const made = shape === undefined ? undefined : drawn(id, name || plain(type), path);
    for (const words of said) if (words.includes("[error]") && !HARMLESS.test(words)) unread.add(Number(/\d+$/.exec(words.trim())?.[0]) || refs(object.ObjectPlacement)[0] || id);
    if (!made) {
      const surfaces = shape !== undefined && refs(line(shape).Representations).map(line).some((r) => !LINES.test(text(r.RepresentationType)) && !LINES.test(text(r.RepresentationIdentifier)));
      if (surfaces) undrawn++;
      if (surfaces || !/^Ifc(?:Site|Building|BuildingStorey)$/.test(type)) leave(surfaces ? "undrawn object" : "shapeless object");
      continue;
    }
    triangles += made.index.length / 3;
    if (parts.length >= maxParts) throw new Error("Choose an IFC file with at most 5,000 objects, such as one storey.");
    if (triangles > maxTriangles) throw new Error("Choose a model with at most four million triangles.");
    const key = text(object.GlobalId);
    Object.assign(made, { id: key, kind: type, facts: factsOf(object), ...(!name && { unnamed: true }) });
    if (once.has(key)) delete made.id, delete once.get(key)?.id; // some programs write one id several times
    once.set(key, made);
    parts.push(made);
  }
  const tally = (noun: string, ids: Iterable<number>) => {
    for (const id of ids) {
      const { words, numbers } = definition(id);
      addPiece(unmeasured, noun, words, numbers);
    }
  };
  for (const type of types) if (/unknown/.test(api.GetNameFromTypeCode(api.GetTypeCodeFromName(type)))) for (const id of all(type)) unread.add(id);
  tally("unreadable piece", unread);
  tally("map reference", all("IFCMAPCONVERSION"));
  const units = all("IFCUNITASSIGNMENT").flatMap((id) => refs(line(id).Units)).map((id) => JSON.stringify(definition(id))).sort().join();
  api.CloseModel(file);
  if (!parts.length) throw new Unsupported(undrawn ? "The shapes in this IFC file cannot be drawn. Export it again with faceted shapes." : "This IFC file has no object with a surface, so there is nothing to compare.");
  const warning = [damaged, (undrawn || unread.size) && "At least one IFC file has objects whose shape or place could not be read in full."].filter(Boolean).join(" ") || undefined;
  return { parts, unmeasured, warning, units };
}

const LISTED = 100; // property values. Another export of a building can change one in every object.
const equal = (a?: string | number, b?: string | number) => a === b ||
  (typeof a === "number" && typeof b === "number" && !(Number.isInteger(a) && Number.isInteger(b)) && Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b)));

const shown = (v?: string | number) => (typeof v === "number" ? Number(v.toPrecision(9)) : v);

// The objects that are called another type of thing now, and the properties that changed.
export function changedFacts(a: Parsed, b: Parsed, { pairs, head }: Scene): { found: Omit<Change, "level">[]; left?: Remark } {
  const types: Omit<Change, "level">[] = [], values: Omit<Change, "level">[] = [], objects = new Set<number>();
  let unsure = false;
  for (const [i, j] of pairs) {
    const [old, now] = [a.parts[i], b.parts[j]], same = { name: head[j].name, occ: { base: [i], head: [j] } };
    if (old.kind && now.kind && plain(old.kind) !== plain(now.kind)) types.push({ category: "metadata_changed", field: "IFC type", before: old.kind, after: now.kind, ...same });
    if (!old.facts || !now.facts || old.facts === now.facts) continue;
    const [before, after] = [old, now].map(({ facts }) => new Map<string, string | number>(JSON.parse(facts!)));
    for (const field of new Set([...before.keys(), ...after.keys()])) {
      const [x, y] = [before.get(field), after.get(field)];
      if (equal(x, y)) continue;
      if (a.units !== b.units && typeof x === "number" && typeof y === "number") { unsure = true; continue; }
      values.push({ category: "property_changed", field, before: shown(x), after: shown(y), ...same });
      objects.add(j);
    }
  }
  const many = values.length > LISTED;
  const said = [
    many && `${count(values.length, "property value")} of ${count(objects.size, "object")} differ. More than ${LISTED} are not listed.`,
    unsure && "The files use other units, so the numbers in their properties were not compared.",
  ].filter(Boolean).join(" ");
  return { found: many ? types : [...types, ...values], left: said ? { kind: "not_compared", text: said, differs: true } : undefined };
}
