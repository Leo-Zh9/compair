import { ConeGeometry, Matrix4, Quaternion, SphereGeometry, Vector3 } from "three";
import { maxParts } from "../limits.ts";
import { numbers, fromGeometry } from "../parts.ts";
import { Unsupported } from "../unsupported.ts";
import { addPiece, type Unmeasured } from "../helpers.ts";
import type { Document } from "../records.ts";
import {
  canonical, child, drawJoint, marker, matchJoints, matchShapes, placement, required, solids, tidy, tree,
  type Defaults, type Item, type Placed, type Shape, type Tag,
} from "../robot.ts";

// What the SDFormat specification says about a value that is not written.
const limits = { lower: "-inf", upper: "inf", effort: "inf", velocity: "inf", stiffness: "1e8", dissipation: "1" };
const dynamics = { damping: "0", friction: "0", spring_reference: "0", spring_stiffness: "0" };
const mimic = { multiplier: "1", offset: "0", reference: "0" };
const inertia = { ixx: "1", ixy: "0", ixz: "0", iyy: "1", iyz: "0", izz: "1" };
const defaults: Defaults = {
  pose: { xyz: "0 0 0", rpy: "0 0 0" },
  axis: { xyz: "0 0 1" },
  axis2: { xyz: "0 0 1" },
  mesh: { scale: "1 1 1" },
  limit: { ...limits, stiffness: "100000000" },
  dynamics, mimic, inertia,
};
// The numbers of a shape. One without a default has to be written.
const shapes: Record<string, [name: string, count: number, otherwise?: string][]> = {
  box: [["size", 3]],
  sphere: [["radius", 1]],
  cylinder: [["radius", 1], ["length", 1]],
  capsule: [["radius", 1], ["length", 1]],
  cone: [["radius", 1], ["length", 1]],
  ellipsoid: [["radii", 3]],
  plane: [["normal", 3, "0 0 1"], ["size", 2, "1 1"]],
};
export const drawn: typeof solids = {
  ...solids,
  cone: (r, length) => new ConeGeometry(r, length, 24).rotateX(Math.PI / 2),
  ellipsoid: (x, y, z) => new SphereGeometry(1, 20, 14).scale(x, y, z),
};

// XML wants its declaration before every comment. Gazebo 11 and older read it after one too, and there are files with it there.
const late = (start: string) => start.replace(/(<!--[^]*?-->)|<\?xml\s[^>]*\?>/g, (all, comment, at) => comment ?? (at ? "" : all));
const unplaced = () => new Unsupported("The file has a pose that cannot be worked out. Correct the file or export it again.");
const standsInside = "A part depends on an included file. Expand this file with gz sdf -p before comparing.";
const closed = () => new Unsupported(standsInside);
// A place, or nothing when only an included file could tell it.
function told<T>(place: () => T) {
  try {
    return place();
  } catch (error) {
    if (error instanceof Unsupported && error.message === standsInside) return undefined;
    throw error;
  }
}
const template = () => new Unsupported("Expand the template to plain SDF before comparing.");
// What a plugin holds is its own matter, and only compared as text.
export const templated = ({ name, a, text = "", children }: Tag): boolean => name !== "plugin" &&
  (name.startsWith("xacro:") || [...Object.values(a), text].some((s) => /\$[{(]|\{\{|@[[({]/.test(s)) || children.some(templated));
const meters = (name: string) => (["size", "radius", "length", "radii"].includes(name) ? " (m)" : "");
export const numeric = (text: string | undefined, count: number) => numbers(text, count).map(tidy).join(" ");
// No limit is written as inf, as a huge number and, for effort and velocity, as a negative one.
function limit(name: string, text: string) {
  const infinite = /^([+-]?)inf(?:inity)?$/i.exec(text);
  const value = infinite ? Number(infinite[1] + "Infinity") : numbers(text, 1)[0];
  if (value < 0 && ["effort", "velocity"].includes(name)) return "inf";
  return Math.abs(value) >= 1e16 ? (value < 0 ? "-inf" : "inf") : String(tidy(value));
}
// Roll, pitch and yaw. The ones of three.js are off by up to 0.0005 rad where the pitch is a right angle.
export function angles({ elements: [xx, xy, xz, , yx, yy, yz, , , , zz] }: Matrix4) {
  const flat = Math.hypot(xx, xy);
  return [flat > 1e-9 ? Math.atan2(yz, zz) : Math.atan2(yx, yy) * Math.sign(-xz), Math.atan2(-xz, flat), flat > 1e-9 ? Math.atan2(xy, xx) : 0];
}
export const flat = (m: Matrix4) => [...new Vector3().setFromMatrixPosition(m).toArray(), ...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => m.elements[i])];
function yes(text = "") {
  if (!/^(true|false|1|0|)$/i.test(text)) throw new Error("Missing or invalid true or false.");
  return /^(true|1)$/i.test(text);
}
// A value that is only worked out when it is needed. One that needs itself is a circle.
function lazy<T>(make: () => T) {
  let value: T | undefined, busy = false;
  return () => {
    if (busy) throw unplaced();
    if (value === undefined) {
      busy = true;
      try {
        value = make();
      } finally {
        busy = false;
      }
    }
    return value;
  };
}

// The names that poses can refer to, in a world or in a model. A place is given in the frame of its scope.
type Node = { at: () => Matrix4; scope?: Scope; included?: true };
type Naming = (t: Tag, node: Node) => string; // tells the scope, and returns the name
type Scope = { own: string; path: string; names: Map<string, Node>; world: () => Matrix4; links: string[] }; // links: the ids of those in it, also in models inside it
function find(scope: Scope, name: string): Matrix4 {
  const node = scope.names.get(name);
  if (node) return node.at();
  if (name === scope.own) return new Matrix4();
  if (name === "world") return scope.world().clone().invert();
  for (let i = name.indexOf("::"); i > 0; i = name.indexOf("::", i + 2)) {
    const model = scope.names.get(name.slice(0, i));
    if (model?.scope) return model.at().clone().multiply(find(model.scope, name.slice(i + 2)));
  }
  // Who stands in an include without a name, or in a merged one, cannot be told.
  throw [...scope.names].some(([own, node]) => node.included && (own.startsWith("include ") || name === own || name.startsWith(own + "::"))) ? closed() : unplaced();
}

export function sdf(text: string): Document {
  // Such a template is no XML, so the reader would call it damaged.
  if (/<%|\{%/.test(text.replace(/<!--[^]*?-->/g, ""))) throw template();
  if (!/^\s*</.test(text)) throw new Unsupported("Only SDF files of Gazebo can be compared.");
  const top = tree(text.replace(/^(?:\s+|<!--[^]*?-->|<\?xml\s[^>]*\?>)*/, late)),
    file = child(top, "sdf");
  const version = Number(/^1\.(\d+)$/.exec(file?.a.version?.trim() ?? "")?.[1]);
  if (!file && !child(top, "gazebo")) throw new Unsupported("Only SDF files of Gazebo can be compared.");
  if (!file || !(version >= 3 && version <= 12)) throw new Unsupported("Only SDFormat versions 1.3 to 1.12 can be compared.");
  if (templated(file)) throw template();

  const items: Document["items"] = new Map(),
    unmeasured: Unmeasured = new Map();
  let references = false,
    included = false, unplacedInclude = false, loose = false,
    count = 0;
  // What is read is taken out of its element. So what is still there at the end was not compared.
  const read = new Map<Tag, string>([[file, "sdf"]]);
  const take = (tag: Tag, name: string, where = read.get(tag) + "/" + name) => {
    const i = tag.children.findIndex((t) => t.name === name);
    if (i < 0) return undefined;
    const [found] = tag.children.splice(i, 1);
    read.set(found, where);
    return found;
  };
  const all = (tag: Tag, name: string) => {
    const found = tag.children.filter((t) => t.name === name);
    tag.children = tag.children.filter((t) => t.name !== name);
    for (const t of found) read.set(t, read.get(tag) + "/" + name + " " + t.a.name);
    return found;
  };
  const attribute = (tag: Tag, name: string) => {
    const value = tag.a[name]?.trim();
    delete tag.a[name];
    return value || undefined;
  };
  const words = (tag: Tag | undefined) => {
    const value = tag?.text?.trim();
    if (tag) delete tag.text;
    return value || undefined;
  };
  const value = (tag: Tag, name: string) => words(take(tag, name));
  const add = (id: string, item: Omit<Item, "parts">) => {
    if (items.has(id) || items.size >= maxParts) throw new Error("Duplicate name or oversized robot.");
    items.set(id, { ...item, parts: [] });
    return items.get(id) as Item;
  };

  function pose(tag: Tag) {
    const found = take(tag, "pose");
    const frame = found && (attribute(found, "relative_to") ?? (version < 7 ? attribute(found, "frame") : undefined));
    const format = (found && attribute(found, "rotation_format")) ?? "euler_rpy",
      degrees = yes(found && attribute(found, "degrees")),
      quaternion = format === "quat_xyzw";
    const written = words(found)?.split(/\s+/).map(Number) ?? (quaternion ? [0, 0, 0, 0, 0, 0, 1] : [0, 0, 0, 0, 0, 0]);
    const xyz = written.slice(0, 3);
    let turn = written.slice(3);
    if ((!quaternion && format !== "euler_rpy") || (quaternion && (degrees || !turn.some(Boolean))) ||
      written.length !== (quaternion ? 7 : 6) || !written.every(Number.isFinite)) throw unplaced();
    if (degrees) turn = turn.map((n) => (n * Math.PI) / 180);
    if (!quaternion) return { xyz, turn, frame, matrix: placement(xyz, turn) };
    const matrix = new Matrix4().makeRotationFromQuaternion(new Quaternion(...turn).normalize()).setPosition(...(xyz as [number, number, number]));
    return { xyz, turn: angles(matrix), frame, matrix };
  }
  function write(item: Pick<Shape, "fields" | "places">, name: string, { xyz, turn, frame, matrix }: ReturnType<typeof pose>, place: Pick<Placed, "frame" | "implied">, model?: Matrix4) {
    item.fields.set(name + " xyz (m)", xyz.map(tidy).join(" "));
    item.fields.set(name + " rpy (rad)", turn.map(tidy).join(" "));
    if (frame) item.fields.set(name + " relative_to", frame);
    (item.places ??= new Map()).set(name, { ...place, own: flat(matrix), model: model && flat(model) });
  }
  // The values of an element, each in an element of its own.
  function list(fields: Item["fields"], tag: Tag | undefined, label: string, names: Record<string, string>, unit = (name: string) => "", text = (name: string, value: string) => numeric(value, 1)) {
    if (tag) for (const [name, otherwise] of Object.entries(names)) fields.set(label + " " + name + unit(name), text(name, value(tag, name) ?? otherwise));
  }

  const later: (() => void)[] = []; // once every name is known
  function enter(tag: Tag, scope: Scope) {
    const name: Naming = (t, node) => {
      const own = required(attribute(t, "name"));
      // Up to version 1.6 a joint can have the name of a link. There a pose means the link.
      if (scope.names.has(own) && version >= 7) throw new Error("Duplicate name or oversized robot.");
      if (!scope.names.has(own)) scope.names.set(own, node);
      return own;
    };
    for (const t of all(tag, "link")) link(t, scope, name);
    for (const t of all(tag, "model")) model(t, scope, name);
    for (const t of all(tag, "frame")) {
      const p = pose(t), attached = attribute(t, "attached_to"), home = p.frame ?? attached ?? scope.own;
      const at = lazy(() => find(scope, home).clone().multiply(p.matrix));
      const path = scope.path + name(t, { at });
      const item = add("frame:" + path, { name: path, level: "frame", fields: new Map() });
      if (attached) item.fields.set("attached_to", attached);
      later.push(() => {
        write(item, "pose", p, { frame: home }, at());
        item.parts.push(marker(path, scope.world().clone().multiply(at()), 0.008));
      });
    }
    for (const t of all(tag, "include")) include(t, scope);
    for (const t of all(tag, "joint")) joint(t, scope, name);
  }

  // The model in the other file is not read. So it is one item, with what this file says about it. Its name and its pose
  // can stand in that file only. Then they are not known, and nothing here can stand on it.
  function include(t: Tag, scope: Scope) {
    const text = canonical(t), posed = !!child(t, "pose"), p = pose(t), home = p.frame ?? scope.own;
    const uri = required(value(t, "uri")), written = value(t, "name"), merged = yes(attribute(t, "merge"));
    if (take(t, "placement_frame")) throw closed();
    const at = lazy(() => {
      if (!posed) throw closed();
      return find(scope, home).clone().multiply(p.matrix);
    });
    if (written && !merged && scope.names.has(written)) throw new Error("Duplicate name or oversized robot.");
    // What is merged has no name of its own.
    scope.names.set(written && !merged ? written : "include " + scope.names.size, { at, included: true });
    included = true;
    if (!posed) unplacedInclude = true;
    const folder = (/\/models\/([^/]+)/.exec(uri) ?? /^\w+:\/\/([^/]+)/.exec(uri))?.[1] ?? uri, name = scope.path + (written ?? folder);
    let id = written ? "model:" + name : "include:" + name + text;
    while (!written && items.has(id)) id += "+";
    const from = (here: unknown) => (here ? "this file" : "the included file");
    const item = add(id, { name, level: "model", fields: new Map([["include uri", uri], ["name from", from(written)], ["pose from", from(posed)]]) });
    read.set(t, "include " + name);
    if (merged) item.fields.set("include merge", "true");
    later.push(() => {
      if (posed) write(item, "pose", p, { frame: home }, at());
      item.parts.push(marker(name, posed ? scope.world().clone().multiply(at()) : scope.world()));
    });
  }

  function model(t: Tag, scope: Scope, name: Naming, root = false) {
    const p = pose(t), home = p.frame ?? scope.own, placed = attribute(t, "placement_frame"), canonicalLink = attribute(t, "canonical_link");
    const inner: Scope = { own: "__model__", path: "", names: new Map(), world: lazy(() => scope.world().clone().multiply(at())), links: [] };
    // With a placement frame the pose is that of a frame inside the model.
    const at = lazy(() => {
      const place = find(scope, home).clone().multiply(p.matrix);
      return placed ? place.multiply(find(inner, placed).clone().invert()) : place;
    });
    const own = name(t, { at, scope: inner }), path = root ? "" : scope.path + own;
    inner.path = root ? "" : path + "::";
    const item = add("model:" + path, { name: path || own, level: "model", fields: new Map() });
    if (root) item.fields.set("name", own).set("SDF version", "1." + version);
    if (placed) item.fields.set("placement_frame", placed);
    if (canonicalLink) item.fields.set("canonical_link", canonicalLink);
    later.push(() => {
      write(item, "pose", p, { frame: home + "|" + (placed ?? "") }, at());
      item.parts.push(marker(item.name, inner.world()));
    });
    enter(t, inner);
    item.holds = inner.links;
    for (const id of inner.links) scope.links.push(id);
  }

  function link(t: Tag, scope: Scope, name: Naming) {
    const p = pose(t), home = p.frame ?? scope.own;
    const at = lazy(() => find(scope, home).clone().multiply(p.matrix));
    const own = name(t, { at }), path = scope.path + own;
    const item = add("link:" + path, { name: path, level: "link", fields: new Map(), shapes: [] }), { fields } = item;
    scope.links.push("link:" + path);
    later.push(() => write(item, "pose", p, { frame: home }, at()));
    const inertial = take(t, "inertial");
    if (inertial) {
      const center = pose(inertial), auto = yes(attribute(inertial, "auto"));
      if (center.frame) throw unplaced(); // the specification only allows the link
      const mass = value(inertial, "mass") ?? (auto ? undefined : "1"), density = value(inertial, "density");
      if (auto) fields.set("inertial auto", "true");
      if (mass) fields.set("mass (kg)", numeric(mass, 1));
      if (density) fields.set("inertial density (kg/m³)", numeric(density, 1));
      list(fields, take(inertial, "inertia"), "inertial inertia", inertia, () => " (kg·m²)");
      later.push(() => write(item, "inertial pose", center, { frame: own }, at().clone().multiply(center.matrix)));
    }
    const pieces: Record<string, [() => Matrix4, string, number[]][]> = { visual: [], collision: [] };
    for (const kind of ["visual", "collision"])
      for (const s of all(t, kind)) {
        if (++count > maxParts) throw new Error("Choose a robot with at most 5,000 shapes.");
        const shape: Shape = { kind, name: attribute(s, "name"), fields: new Map() }, place = pose(s);
        if (shape.name) shape.fields.set("name", shape.name);
        item.shapes!.push(shape);
        const within = lazy(() => (place.frame ? find(scope, place.frame) : at()).clone().multiply(place.matrix));
        later.push(() => write(shape, "pose", place, { frame: place.frame ?? own }, within()));
        const geometry = take(s, "geometry"), type = geometry?.children[0]?.name;
        if (!geometry) throw new Error("Missing link geometry.");
        const solid = type && (type === "mesh" || Object.hasOwn(shapes, type)) && take(geometry, type);
        if (solid && type === "mesh") {
          references = true;
          shape.fields.set("geometry mesh uri", required(value(solid, "uri")));
          shape.fields.set("geometry mesh scale", numeric(value(solid, "scale") ?? "1 1 1", 3));
          const sub = take(solid, "submesh"), only = sub && value(sub, "name");
          if (only) shape.fields.set("geometry mesh submesh", only);
          if (sub && yes(value(sub, "center"))) shape.fields.set("geometry mesh submesh center", "true");
        } else if (solid) {
          const sizes = shapes[type].flatMap(([name, n, otherwise]) => {
            const size = value(solid, name) ?? otherwise;
            shape.fields.set("geometry " + type + " " + name + meters(name), numeric(size, n));
            return numbers(size, n);
          });
          // A plane has no end.
          if (type in drawn) pieces[kind].push([within, type, sizes]);
        } else shape.fields.set("geometry shape", type ?? "empty");
      }
    later.push(() => {
      const world = scope.world().clone();
      for (const [within, type, sizes] of pieces[pieces.visual.length ? "visual" : "collision"])
        item.parts.push(fromGeometry(drawn[type](...sizes), path, world.clone().multiply(within()), 1000));
      if (!item.parts.length) item.parts.push(marker(path, world.multiply(at())));
    });
  }

  function joint(t: Tag, scope: Scope, name: Naming) {
    const p = pose(t), type = required(attribute(t, "type")), parent = required(value(t, "parent")), target = required(value(t, "child"));
    const at = lazy(() => find(scope, p.frame ?? target).clone().multiply(p.matrix));
    const own = name(t, { at }), path = scope.path + own, fields: Item["fields"] = new Map([["type", type]]);
    const item = add("joint:" + path, { name: path, level: "joint", fields });
    const full = (link: string) => (link === "world" && !scope.names.has(link) ? link : scope.path + link);
    fields.set("parent link", full(parent)).set("child link", full(target));
    later.push(() => {
      const [start, end] = [() => find(scope, parent), at].map(told);
      write(item, "pose", p, { frame: p.frame ?? target, implied: !p.frame }, end);
      if (start && end) drawJoint(item, scope.world().clone().multiply(start), scope.world().clone().multiply(end));
      else loose = true;
    });
    const unit = type === "prismatic" ? "m" : type === "screw" ? "" : "rad";
    const units = (name: string) => !unit ? "" : ["lower", "upper"].includes(name) ? ` (${unit})`
      : name === "velocity" ? ` (${unit}/s)` : name === "effort" ? (unit === "m" ? " (N)" : " (N·m)") : "";
    for (const key of ["axis", "axis2"]) {
      const axis = take(t, key), prefix = key === "axis" ? "" : "axis2 ";
      if (!axis) continue;
      const direction = take(axis, "xyz"), written = direction && attribute(direction, "expressed_in");
      // Up to version 1.4 the axis is in the frame of the model. Versions 1.5 and 1.6 have a switch for that.
      const old = version < 5 || (version < 7 && yes(value(axis, "use_parent_model_frame")));
      const frame = old ? scope.own : written, xyz = words(direction) ?? "0 0 1";
      fields.set(key + " xyz", numeric(xyz, 3));
      if (frame) fields.set(key + " expressed_in", frame);
      later.push(() => {
        const direction = new Vector3(...numbers(xyz, 3)), turned = told(() => (frame ? find(scope, frame) : at()));
        (item.places ??= new Map()).set(key, { frame: frame ?? own, implied: !frame, own: direction.toArray(),
          model: turned && direction.clone().applyMatrix4(turned.clone().setPosition(0, 0, 0)).toArray() });
      });
      list(fields, take(axis, "limit"), prefix + "limit", limits, units, limit);
      list(fields, take(axis, "dynamics"), prefix + "dynamics", dynamics);
      const follows = take(axis, "mimic");
      if (!follows) continue;
      fields.set(prefix + "mimic joint", scope.path + required(attribute(follows, "joint")));
      fields.set(prefix + "mimic axis", attribute(follows, "axis") ?? "axis");
      list(fields, follows, prefix + "mimic", mimic);
    }
    for (const key of ["gearbox_ratio", "thread_pitch", "screw_thread_pitch"]) {
      const number = value(t, key);
      if (number) fields.set(key, numeric(number, 1));
    }
    const body = value(t, "gearbox_reference_body");
    if (body) fields.set("gearbox_reference_body", body);
  }

  const roots = file.children.filter((t) => t.name === "world" || t.name === "model");
  if (roots.length !== 1) throw new Unsupported(roots.length ? "Choose an SDF file with one world or one model." : "There is no model in this SDF file.");
  const space: Scope = { own: "world", path: "", names: new Map(), world: lazy(() => new Matrix4()), links: [] };
  attribute(file, "version");
  const world = take(file, "world", "world");
  if (world) {
    const fields = new Map([["name", required(attribute(world, "name"))], ["SDF version", "1." + version]]);
    add("world:", { name: fields.get("name")!, level: "world", fields });
    enter(world, space);
  } else model(take(file, "model", "model")!, space, (t, node) => {
    const own = required(attribute(t, "name"));
    space.names.set(own, node);
    return own;
  }, true);
  for (const work of later) work();

  for (const [tag, where] of read) {
    const of = where + " ", other = "other robot element";
    for (const t of tag.children) {
      const noun = ["sensor", "plugin", "light", "material", "actor"].includes(t.name) ? t.name
        : t.name === "physics" ? "physics setting" : t.name === "surface" ? "contact setting" : tag === world ? "world setting" : other;
      addPiece(unmeasured, noun, of + canonical(t));
    }
    for (const pair of Object.entries(tag.a)) addPiece(unmeasured, other, of + JSON.stringify(pair));
    if (tag.text?.trim()) addPiece(unmeasured, other, of + JSON.stringify(tag.text.trim()));
  }
  const notes = [
    "SDF at zero joint angles. Review covers poses, links, joints, axes, limits, mass, inertia and shapes. Materials, sensors, plugins, lights, physics and world settings are not compared.",
  ];
  if (references) notes.unshift("Schematic view. External mesh paths and scales are compared. Their files stay unopened.");
  if (loose) notes.unshift("Joints to parts that are not in this file are compared, but not drawn.");
  if (unplacedInclude) notes.unshift("An include without a pose in this file is drawn at the origin.");
  return { items, notes, unmeasured, unopened: included ? "Included files were not opened, so changes inside them are not shown." : undefined };
}

// An include without a name is the old one with the same content, or else with the same address. One that got a name too.
function matchIncludes(a: Document, b: Document) {
  const unnamed = (id: string) => id.startsWith("include:");
  const place = ({ name, fields }: Item) => name.slice(0, name.lastIndexOf("::") + 1) + fields.get("include uri");
  const rest = (one: Document, other: Document) => [...one.items].filter(([id, { fields }]) => fields.has("include uri") && !other.items.has(id));
  const old = rest(a, b), ids = new Map<string, string>();
  for (const both of [true, false])
    for (const [id, item] of rest(b, a)) {
      const i = ids.has(id) ? -1 : old.findIndex(([was, before]) => place(before) === place(item) && (both ? unnamed(was) && unnamed(id) : unnamed(was) || unnamed(id)));
      if (i >= 0) ids.set(id, old.splice(i, 1)[0][0]);
    }
  return { ...b, items: new Map([...b.items].map(([id, item]) => [ids.get(id) ?? id, item])) };
}

export function matchSdf(a: Document, b: Document) {
  if (a.items.size === 1 && b.items.size === 1 && a.items.has("world:") && b.items.has("world:")) throw new Unsupported("There is no model in these SDF files.");
  if (a.items.has("world:") !== b.items.has("world:")) throw new Unsupported("Compare a world with a world, or a model with a model.");
  return matchShapes(a, matchJoints(a, matchIncludes(a, b)), defaults);
}
