import { Matrix4, Vector3 } from "three";
import type { Brep, File3dm, File3dmObject, GeometryBase, Leader, LinearDimension, Mesh, Point, RhinoModule, SubD, Transform } from "rhino3dm";
import type { Parsed } from "../../approx/diff.ts";
import { addPiece, type Unmeasured } from "../helpers.ts";
import { maxParts, maxTriangles } from "../limits.ts";
import { part } from "../parts.ts";
import { Damaged, Unsupported } from "../unsupported.ts";

// Rhino files are read with openNURBS. It has no mesher: for surfaces it returns the meshes that Rhino saved with them.
// Other mesh settings change those and not the object, so objects with equal surface data get the same mesh in both files.

type Triangles = { positions: number[] | Float32Array; index: number[] | Uint32Array };
type Item = {
  id: string; // of the block instances that it is in, then its own
  name: string;
  path: string[];
  shown: boolean;
  color: string;
  matrix: Matrix4;
  shape: Shape;
  at: number[]; // four corners of a cube from the lowest one of its box, in mm, which tell its place, turn and size
};
type Shape = { key: string; noun?: string; mesh?: () => Triangles | undefined; box: number[][]; exact?: true }; // `exact` is more than triangles
type Above = Pick<Item, "id" | "path" | "shown" | "color" | "matrix"> & { name?: string; blocks: string[] };
type Read = { items: Item[]; scale: number; warnings: string[]; materials: string };

const unmeshed = "unmeshed object";
const noMeshes = "The surfaces in this Rhino file have no saved mesh, so they cannot be compared. In Rhino, shade the view and save the file without Save Small, or export it as STEP.";
const noSurface = "This Rhino file shows no surface, solid or mesh. Curves, points and annotations are only counted, so there is nothing to compare.";
const tooLarge = "Choose a Rhino file with at most 50,000 objects, counting those in blocks.";
const damaged = () => new Damaged("This is not a Rhino file, or it is incomplete or damaged. Save it again in Rhino.");

// openNURBS skips objects that it cannot read and does not say so. The file lists its objects and its length.
function counted(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text = new TextDecoder().decode(bytes.subarray(0, 32));
  if (!text.startsWith("3D Geometry File Format ")) throw damaged();
  const wide = +text.slice(24) >= 50, head = wide ? 12 : 8;
  const size = (at: number) => view.getUint32(at, true) >>> 31 ? 0 : wide ? Number(view.getBigInt64(at + 4, true)) : view.getInt32(at + 4, true);
  // The parts of a record, and those of the class in it.
  const inside = (from: number, end: number) => {
    for (let at = from; at + head <= end; at += head + size(at)) { // a checksum of 4 bytes can follow the last one
      if (size(at) < 0 || at + head + size(at) > end) throw damaged();
      if (view.getUint32(at, true) === 0x27ffa) inside(at + head, at + head + size(at));
    }
  };
  let objects = 0;
  try {
    for (let at = 32; ;) {
      const code = view.getUint32(at, true), end = at + head + size(at);
      if (end <= at || end > bytes.length) throw damaged();
      if (code === 0x7fff) return objects;
      if (code >>> 16 === 0x1000) // a table
        for (let i = at + head; i < end; i += head + size(i)) {
          if (size(i) < 0 || i + head + size(i) > end) throw damaged(); // openNURBS can take a minute over this
          const record = view.getUint32(i, true);
          if ([0x20008070, 0x20008060].includes(record)) objects++; // objects and lights
          if ([0x20008070, 0x20008060, 0x20008050, 0x20008040, 0x20008076].includes(record)) inside(i + head, i + head + size(i)); // and layers, materials and blocks
        }
      at = end;
    }
  } catch {
    throw damaged();
  }
}

const row = (v: { X: number; Y: number; Z: number }) => [v.X, v.Y, v.Z];
const matrixOf = (t: Transform) => new Matrix4().set(
  t.M00, t.M01, t.M02, t.M03, t.M10, t.M11, t.M12, t.M13, t.M20, t.M21, t.M22, t.M23, t.M30, t.M31, t.M32, t.M33);

function joined(meshes: Mesh[]): Triangles | undefined {
  const positions: number[] = [], index: number[] = [];
  for (const mesh of meshes) {
    const first = positions.length / 3, buffers = mesh.toThreejsBuffers(false);
    if (mesh.vertices.useDoublePrecisionVertices) for (const p of mesh.vertices.toPoint3dArray()) positions.push(p.X, p.Y, p.Z);
    else for (const v of buffers.position) positions.push(v);
    for (const i of buffers.index) index.push(first + i);
  }
  return index.length ? { positions, index } : undefined;
}

// The file holds only the control net of a SubD. Its corners are put on the smooth surface after each face was split.
function smooth(r: RhinoModule, subd: SubD): Triangles | undefined {
  const times = [3, 2].find((n) => subd.faces.count * 4 ** n <= 50_000) ?? 1;
  for (let i = 0; i < times; i++) subd.subdivide(1);
  const on = new Map<string, number[]>();
  for (const vertex of subd.vertices) on.set(row(vertex.controlNetPoint).map(Math.fround).join(), row(vertex.surfacePoint()));
  const net = joined([r.Mesh.createFromSubDControlNet(subd)]);
  for (let i = 0; net && i < net.positions.length; i += 3) {
    const at = on.get(Array.from(net.positions.slice(i, i + 3), Math.fround).join());
    if (!at) return undefined;
    at.forEach((v, k) => { net.positions[i + k] = v; });
  }
  return net;
}

// What an object is, whichever mesh was saved with it.
function shapeOf(r: RhinoModule, geometry: GeometryBase): Shape {
  const { objectType: type } = geometry, { ObjectType: T, MeshType } = r;
  const faces = type === T.Brep ? [...(geometry as Brep).faces] : [];
  // The box of a whole Brep can come from its mesh.
  const boxes = (faces.length ? faces : [geometry]).map((g) => g.getBoundingBox(false));
  const box = [Math.min, Math.max].map((most, i) => ["X", "Y", "Z"].map((k) => most(...boxes.map((b) => b[i ? "Max" : "Min"][k as "X"]))));
  const shape = (mesh: Shape["mesh"]): Shape => ({ key: [geometry.dataCRC(0), geometry.isValid, ...box.flat()].join(), box, mesh, exact: true }); // the sum can be the same for a solid that is broken inside
  switch (type) {
    case T.Mesh: return { ...shape(() => joined([geometry as Mesh])), exact: undefined };
    case T.SubD: return shape(() => smooth(r, geometry as SubD));
    case T.Extrusion: case T.Brep: {
      const sources = (type === T.Brep ? faces : [geometry]) as unknown as { getMesh(type: typeof MeshType.Any): Mesh | null }[];
      return shape(() => {
        const meshes = sources.map((source) => source.getMesh(MeshType.Any));
        return meshes.every((mesh) => mesh?.faces.count) ? joined(meshes as Mesh[]) : undefined;
      });
    }
    case T.Surface: return shape(undefined);
    case T.Curve: case T.PointSet: return { ...shape(undefined), noun: type === T.Curve ? "curve" : "point cloud" };
  }
  if (type === T.Annotation) { // as written it holds ids that are new each time it is read
    const { plainText, textHeight, plane, numericValue, points3D, get3dPoints } = geometry as LinearDimension & Leader;
    return { key: JSON.stringify([plainText, textHeight, plane, numericValue, points3D, get3dPoints?.call(geometry)]), box, noun: "annotation" };
  }
  // Written out, these can hold the version of the program that saved them.
  if (type === T.Point) return { key: JSON.stringify((geometry as Point).location), box, noun: "point" };
  const nouns = new Map([
    [T.TextDot, "text dot"], [T.Hatch, "hatched area"], [T.Light, "light"],
    [T.ClipPlane, "clipping plane"], [T.InstanceReference, "empty block"],
  ]);
  return { key: (geometry.encode() as { data: string }).data, box, noun: nouns.get(type) ?? "other object" };
}

function load(r: RhinoModule, bytes: Uint8Array): Read {
  const objects = counted(bytes), file = r.File3dm.fromByteArray(bytes) as File3dm | null;
  if (file?.objects.count !== objects) throw damaged();
  const { UnitSystem: U } = r, unit = file.settings.modelUnitSystem, none = unit === U.None;
  const scale = none ? 1 : r.RhinoMath.unitScale(unit, U.Millimeters);
  if (unit === U.CustomUnits || !(scale > 0)) throw new Unsupported("Set a standard unit in Rhino and save the file again. Its custom unit cannot be read.");
  const warnings = none ? ["At least one Rhino file does not name its unit. It was read in millimeters."] : [];

  const layers = new Map([...file.layers].map((layer) => [layer.id, layer])), byIndex = new Map([...layers.values()].map((layer) => [layer.index, layer]));
  const visible = new Map<number, boolean>();
  const layerShown = (index: number) => {
    let shown = visible.get(index);
    if (shown === undefined) {
      shown = true;
      let layer = byIndex.get(index);
      for (let i = 0; layer && shown && i < layers.size; i++) {
        shown = layer.isVisible && layer.modelIsVisible;
        layer = layers.get(layer.parentLayerId);
      }
      visible.set(index, shown);
    }
    return shown;
  };
  const all = new Map([...file.objects].map((object) => [object.attributes.objectId, object]));
  const blocks = new Map([...file.instanceDefinitions].map((block) => [block.id, block]));
  const shapes = new Map<string, Shape>(), items: Item[] = [];

  const visit = (own: string, { attributes, geometry }: File3dmObject, above: Above) => {
    const { matrix } = above, layer = byIndex.get(attributes.layerIndex)?.fullPath.split("::") ?? [];
    const { r: red, g, b } = attributes.drawColor(file);
    const name = attributes.name || above.name;
    const here = {
      id: above.id + own,
      path: above.blocks.length ? above.path : layer,
      shown: above.shown && attributes.mode !== r.ObjectMode.Hidden && layerShown(attributes.layerIndex),
      color: above.blocks.length && attributes.colorSource === r.ObjectColorSource.ColorFromParent ? above.color
        : "#" + [red, g, b].map((v) => v.toString(16).padStart(2, "0")).join(""),
      matrix,
    };
    const sheet = attributes.space !== r.ActiveSpace.ModelSpace;
    const reference = "parentIdefId" in geometry ? geometry as GeometryBase & { parentIdefId: string; xform: Transform } : undefined;
    const block = reference && blocks.get(reference.parentIdefId), ids = block?.getObjectIds() ?? [];
    if (reference && ids.length && !sheet) {
      if (above.blocks.includes(reference.parentIdefId)) throw damaged();
      const title = attributes.name || block!.name;
      const inside = {
        ...here, id: here.id + "/", name: title, path: [...here.path, title],
        matrix: matrix.clone().multiply(matrixOf(reference.xform)), blocks: [...above.blocks, reference.parentIdefId],
      };
      for (const id of ids) {
        const object = all.get(id);
        if (!object) throw damaged();
        visit(id, object, inside);
      }
      return;
    }
    if (items.length >= 50_000) throw new Error(tooLarge);
    let shape = shapes.get(own);
    if (!shape) shapes.set(own, (shape = shapeOf(r, geometry)));
    if (sheet) shape = { ...shape, noun: "layout object" };
    else if (reference && block && [r.InstanceDefinitionUpdateType.Linked, r.InstanceDefinitionUpdateType.LinkedAndEmbedded].includes(block.updateType)) {
      shape = { ...shape, noun: "linked block" };
      warnings.push("At least one Rhino file has blocks that are linked to other files. What is in those was not compared.");
    }
    const [low, high] = shape.box[0].every((v, i) => v <= shape.box[1][i]) ? shape.box : [[0, 0, 0], [0, 0, 0]], size = Math.hypot(...high.map((v, i) => v - low[i])) || 1;
    const to = reference ? matrix.clone().multiply(matrixOf(reference.xform)) : matrix;
    const at = [[0, 0, 0], [size, 0, 0], [0, size, 0], [0, 0, size]]
      .flatMap((by) => new Vector3(...low.map((v, i) => v + by[i])).applyMatrix4(to).multiplyScalar(scale).toArray());
    items.push({ ...here, name: name ?? "", shape, at });
  };
  for (const [id, object] of all)
    if (!object.attributes.isInstanceDefinitionObject)
      visit(id, object, { id: "", path: [], shown: true, color: "", matrix: new Matrix4(), blocks: [] });
  const materials = JSON.stringify([...file.materials].map((material) => material.encode()));
  return { items, scale, warnings, materials };
}

// The cells of a 1 mm grid that reach within `by` of where an object is.
const SAME = 0.02; // mm
const cells = ({ at }: Item, by: number) => at.slice(0, 3).reduce<string[]>((all, v) =>
  all.flatMap((cell) => [...new Set([Math.round(v - by), Math.round(v + by)])].map((n) => cell + n + ",")), [""]);

// One file, or both at once. `guard` holds the reader to its memory.
export function rhino<T extends { bytes: Uint8Array }>(files: T[], r: RhinoModule, guard: (file: T, read: () => Read) => Read): Parsed[] {
  const read = files.map((file) => guard(file, () => load(r, file.bytes)));
  const twins = new Map<Item, Item>();
  const [mine, theirs = []] = read.map(({ items }) => items), ids = new Map(theirs.map((item) => [item.id, item]));
  const pair = (find: (item: Item) => Item | undefined) => {
    for (const item of mine) {
      const found = twins.has(item) ? undefined : find(item);
      if (found) twins.set(item, found).set(found, item);
    }
  };
  pair(({ id }) => ids.get(id));
  const related = files.length > 1 && twins.size > 0;
  // A script makes new ids: then it is an object of the same size at the same place. One that is hidden in one file only has to be on the same layer.
  const grid = new Map<string, Item[]>();
  for (const item of theirs) for (const cell of cells(item, 0)) if (!grid.get(cell)?.push(item)) grid.set(cell, [item]);
  for (const alike of [true, false])
    pair((item) => cells(item, SAME).flatMap((cell) => grid.get(cell) ?? []).find((o) => !twins.has(o) && o.shape.noun === item.shape.noun
      && (alike ? o.shown === item.shown : o.path.join() === item.path.join()) && o.at.every((v, k) => Math.abs(v - item.at[k]) <= SAME)));

  // The first mesh that either file has for these surfaces.
  const sources = new Map<string, Set<Shape>>(), meshes = new Map<string | Shape, Triangles | undefined>();
  for (const { shape } of read.flatMap(({ items }) => items)) sources.set(shape.key, (sources.get(shape.key) ?? new Set()).add(shape));
  const meshOf = ({ shape: own }: Item) => {
    const key = own.exact ? own.key : own;
    if (!meshes.has(key)) {
      let found: Triangles | undefined;
      for (const shape of own.exact ? sources.get(own.key)! : [own]) if ((found = shape.mesh?.())) break;
      meshes.set(key, found);
    }
    return meshes.get(key);
  };

  return read.map(({ items, scale, warnings, materials }) => {
    const unmeasured: Unmeasured = new Map(), parts: Parsed["parts"] = [];
    let triangles = 0, left = 0, hidden = 0;
    for (const item of items) {
      const twin = twins.get(item), { name, path, shape } = item;
      if (twin && twin.shown !== item.shown) hidden++;
      if (!item.shown && !twin?.shown) addPiece(unmeasured, "hidden object", shape.key, item.at);
      else if (shape.noun) addPiece(unmeasured, shape.noun, shape.key, item.at);
      else if (!meshOf(item) || (twin && !meshOf(twin))) {
        // Only the same object in the other file says whether this one changed.
        if (!twin && !related) throw new Unsupported(noMeshes);
        addPiece(unmeasured, unmeshed, shape.key, item.at);
        left++;
      } else {
        const mesh = meshOf(item)!;
        triangles += mesh.index.length / 3;
        if (parts.length >= maxParts || triangles > maxTriangles) throw new Error(parts.length >= maxParts ? "Choose an assembly with at most 5,000 parts." : "Choose a model with at most four million triangles.");
        const made = part(name || "Object", path, mesh.positions, mesh.index, item.matrix, scale, mesh);
        parts.push({ ...made, ...(!name && { unnamed: true }), id: item.id, ...(shape.exact && { data: shape.key }), painted: [{ color: item.color, indices: made.index.length }] });
      }
    }
    if (!parts.length) throw new Unsupported(left ? noMeshes : noSurface);
    if (left) warnings.push("At least one Rhino file has objects without a saved mesh, which cannot be drawn. In Rhino, shade the view and save the file without Save Small to see them here.");
    return { parts, unmeasured, hidden, warning: [...new Set(warnings)].join(" ") || undefined, unread: { what: "Materials and textures", text: materials } };
  });
}
