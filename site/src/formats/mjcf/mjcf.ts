import { Matrix4, Quaternion, Vector3 } from "three";
import { maxParts } from "../limits.ts";
import { numbers, fromGeometry } from "../parts.ts";
import { Unsupported } from "../unsupported.ts";
import { addPiece, type Unmeasured } from "../helpers.ts";
import type { Document } from "../records.ts";
import { canonical, child, drawJoint, marker, matchShapes, pair, required, robot, tidy, tree, type Item, type Shape, type Tag } from "../robot.ts";
import { angles, drawn, flat, numeric, templated } from "../sdf/sdf.ts";

// A body, a joint or a mesh. Most models leave some of them without a name, so `given` is the one that is written, and
// `where` tells what was counted in it, without a number that another order would change.
type Node = Item & { id: string; parent: string; given?: string; where: string };
type Values = Record<string, string>;

// The sizes of a shape as they are written: half of the length along each axis.
const sizes: Record<string, [name: string, count: number][]> = {
  sphere: [["radius", 1]],
  capsule: [["radius", 1], ["half-length", 1]],
  cylinder: [["radius", 1], ["half-length", 1]],
  ellipsoid: [["radii", 3]],
  box: [["half-size", 3]],
  plane: [["size", 3]],
};
// The numbers of a joint besides its limits, which are 0 when they are not written. The second list has angles or lengths.
const dynamics = ["damping", "frictionloss", "armature", "stiffness", "springyield", "margin"];
const rests = ["ref", "springref"];
const contact: Values = {
  condim: "3", friction: "1 0.005 0.0001", solref: "0.02 1", solimp: "0.9 0.95 0.001 0.5 2", solmix: "1", priority: "0", margin: "0", gap: "0",
};
// What a value is when only one of the files has it. Then it is not listed.
const unwritten: Values = {
  "pose xyz": "0 0 0", "pose rpy": "0 0 0", group: "0", contype: "1", conaffinity: "1", density: "1000", scale: "1 1 1", mocap: "false", gravcomp: "0",
  limited: "false", "limit lower": "0", "limit upper": "0", ...Object.fromEntries([...dynamics, ...rests].map((name) => [name, "0"])),
};

const turns = ["axisangle", "euler", "xyaxes", "zaxis"];
// Of these a file can write only the first numbers. The others stay as they are.
const partial = /^(size|friction|sol(ref|imp).*|damping|stiffness)$/;
// The elements that can have default values. All others in a class are the ones of actuators.
const classed = ["geom", "joint", "site", "mesh", "material", "texture", "camera", "light", "pair", "flex", "equality", "tendon"];
const nouns: Values = {
  option: "physics setting", size: "physics setting", visual: "display setting", statistic: "display setting", compiler: "compiler setting",
  contact: "contact pair", equality: "equality constraint", tendon: "tendon", actuator: "actuator", sensor: "sensor", keyframe: "keyframe",
  custom: "custom value", extension: "plugin", plugin: "plugin", material: "material", texture: "texture", camera: "camera", light: "light",
  hfield: "height field", skin: "skin", deformable: "flexible object", flexcomp: "flexible object", composite: "composite object",
  replicate: "replicated group", attach: "attached model", model: "attached model",
};
const other = "other robot element";

// The same number can be written in several ways. A name such as 01 is none.
const plain = (text: string) => text.trim().split(/\s+/).map((s) => (/^[-+]?(0|[1-9]\d*|\d*\.\d+|\d+\.)(e[-+]?\d+)?$/i.test(s) ? tidy(Number(s)) : s)).join(" ");
// An element that is only counted. What is in a body can stand in any order, except that its joints follow each other.
function settled(tag: Tag): Tag {
  const children = tag.children.map(settled), a = Object.fromEntries(Object.entries(tag.a).map(([k, v]) => [k, plain(v)]));
  if (!["replicate", "frame", "body"].includes(tag.name)) return { ...tag, a, children };
  const [joints, others] = [true, false].map((one) => children.filter((t) => (t.name === "joint") === one));
  return { ...tag, a, children: [...joints, ...others.sort((one, two) => (canonical(one) < canonical(two) ? -1 : 1))] };
}
const has = (tag: Tag, name: string): boolean => tag.children.some((t) => t.name === name || has(t, name));
function filled(value: string, otherwise: string) {
  const [first, all] = [value, otherwise].map((s) => s.trim().split(/\s+/).filter(Boolean));
  return [...first, ...all.slice(first.length)].join(" ");
}

// The shortest turn from the Z axis, as MuJoCo makes it.
function upright(direction: Vector3) {
  const { x, y, z } = direction.clone().normalize(), flat = Math.hypot(x, y);
  return new Quaternion().setFromAxisAngle(flat < 1e-10 ? new Vector3(1, 0, 0) : new Vector3(-y / flat, x / flat, 0), Math.atan2(flat, z));
}

function place(item: Pick<Shape, "fields" | "places">, name: string, matrix: Matrix4, model = new Matrix4()) {
  const own = flat(matrix);
  item.fields.set(name + " xyz (m)", own.slice(0, 3).map(tidy).join(" "));
  item.fields.set(name + " rpy (rad)", angles(matrix).map(tidy).join(" "));
  // A quaternion with six decimals can turn by 0.000002, four times as much as the same angles.
  (item.places ??= new Map()).set(name, { frame: "", own: own.map((n, i) => (i < 3 ? n : n / 4)), model: flat(model) });
}

export function mjcf(text: string): Document {
  const root = /^(?:\s|<\?[^]*?\?>|<!--[^]*?-->|<!DOCTYPE[^>]*>)*<([^\s/>]+)/.exec(text)?.[1];
  if (root === "robot") return robot(text);
  if (root === "mujocoinclude") throw new Unsupported("Choose the whole model. This file is a part that other MuJoCo models include.");
  if (root !== "mujoco") throw new Unsupported("Only MuJoCo and URDF models can be compared as XML files.");
  const file = child(tree(text), "mujoco")!;
  if (has(file, "include")) throw new Unsupported("Expand the includes with the compile tool of MuJoCo before comparing.");
  if (templated(file)) throw new Unsupported("Expand the template to plain MJCF before comparing.");

  const items: Document["items"] = new Map(),
    unmeasured: Unmeasured = new Map(),
    unnamed = new Map<string, number>(); // how many a body has
  let references = false,
    count = 0;
  const sections = (name: string) => file.children.filter((t) => t.name === name);
  const take = (a: Values, name: string) => {
    const value = a[name]?.trim();
    delete a[name];
    return value || undefined;
  };
  const left = (noun: string, of: string, value: unknown) => addPiece(unmeasured, noun, of + " " + JSON.stringify(value));
  function add(level: string, body?: Node, given?: string) {
    const within = level + " in " + body?.where, nth = given === undefined ? (unnamed.get(body!.id + level) ?? 0) + 1 : 0;
    if (nth) unnamed.set(body!.id + level, nth);
    const name = given ?? `${level} ${nth} in ${body!.name}`, id = level + ":" + (given ?? "\0" + items.size);
    if (items.has(id) || items.size >= maxParts) throw new Error("Duplicate name or oversized robot.");
    const item: Node = { id, parent: body?.id ?? "", given, where: given ?? within, name, level, fields: new Map(), parts: [] };
    items.set(id, item);
    return item;
  }

  const compiler: Values = Object.assign({}, ...sections("compiler").map((t) => t.a));
  if (take(compiler, "coordinate") === "global") throw new Unsupported("Save the model with local coordinates in MuJoCo 2.3.3 before comparing.");
  const radian = take(compiler, "angle") === "radian",
    sequence = take(compiler, "eulerseq") ?? "xyz",
    autolimits = take(compiler, "autolimits") !== "false";
  const radians = (n: number) => (radian ? n : (n * Math.PI) / 180);

  // A class has the values of the classes around it, unless it writes its own.
  const classes = new Map<string, Tag[]>([["main", []]]),
    unused = new Map<Tag, string>();
  function inherit(tag: Tag, outer?: Tag[]) {
    const name = outer ? required(tag.a.class) : "main",
      own = tag.children.filter((t) => t.name !== "default");
    if (outer && classes.has(name)) throw new Error("Duplicate name or oversized robot.");
    const all = [...(outer ?? classes.get(name)!), ...own];
    classes.set(name, all);
    for (const t of own) {
      unused.set(t, name);
      for (const c of t.children) left(nouns[c.name] ?? other, "default " + name, canonical(settled(c)));
    }
    for (const t of tag.children) if (t.name === "default") inherit(t, all);
  }
  for (const t of sections("default")) inherit(t);
  function resolve(tag: Tag, within = "main", kind = tag.name) {
    const name = tag.a.class ?? within, layers = classes.get(name);
    if (!layers) throw new Unsupported("The model uses a default class that is not in the file.");
    const a: Values = {};
    for (const t of [...layers.filter((t) => (classed.includes(t.name) ? t.name : "actuator") === kind), tag]) {
      unused.delete(t);
      if (turns.some((n) => n in t.a)) for (const n of turns) delete a[n];
      for (const [k, v] of Object.entries(t.a)) a[k] = partial.test(k) && a[k] ? filled(v, a[k]) : v;
    }
    delete a.class;
    return a;
  }

  // What is only counted, with the values of its class.
  const told = (tag: Tag, within?: string, kind = tag.name) => (classed.includes(kind) || kind === "actuator"
    ? [tag.name, Object.entries(resolve(tag, within, kind)).map(([k, v]) => [k, plain(v)]).sort(), tag.children.map((t) => canonical(settled(t)))]
    : [within, canonical(settled(tag))]);

  function turned(a: Values) {
    const quat = numbers(take(a, "quat") ?? "1 0 0 0", 4), way = turns.find((n) => n in a), q = new Quaternion();
    if (!way) return q.set(quat[1], quat[2], quat[3], quat[0]).normalize();
    const v = numbers(take(a, way), { axisangle: 4, euler: 3, xyaxes: 6, zaxis: 3 }[way]!);
    if (way === "axisangle") return q.setFromAxisAngle(new Vector3(...v).normalize(), radians(v[3]));
    if (way === "zaxis") return upright(new Vector3(...v));
    if (way === "xyaxes") {
      const x = new Vector3(...v).normalize(), y = new Vector3(...v.slice(3));
      y.addScaledVector(x, -x.dot(y)).normalize();
      return q.setFromRotationMatrix(new Matrix4().makeBasis(x, y, x.clone().cross(y)));
    }
    // Small letters turn about the axes that were turned before, capital ones about the fixed ones.
    v.forEach((angle, i) => {
      const axis = "xyz".indexOf(sequence[i]?.toLowerCase());
      if (axis < 0 || sequence.length !== 3) throw new Error("Invalid order of angles.");
      const step = new Quaternion().setFromAxisAngle(new Vector3().setComponent(axis, 1), radians(angle));
      if (sequence[i] === "xyz"[axis]) q.multiply(step);
      else q.premultiply(step);
    });
    return q;
  }
  const posed = (a: Values) => {
    const [x, y, z] = numbers(take(a, "pos") ?? "0 0 0", 3);
    return new Matrix4().makeRotationFromQuaternion(turned(a)).setPosition(x, y, z);
  };

  type Piece = { type: string; sizes: number[]; at: Matrix4; hidden: boolean };
  function shape(tag: Tag, body: Node, frame: Matrix4, within?: string): Piece | undefined {
    if (++count > maxParts) throw new Error("Choose a robot with at most 5,000 shapes.");
    const site = tag.name === "site", a = resolve(tag, within), name = take(a, "name"), type = take(a, "type") ?? "sphere";
    const item: Shape = { kind: tag.name, name, fields: new Map() }, { fields } = item, of = body.where + " " + tag.name + " " + name;
    if (name) fields.set("name", name);
    body.shapes!.push(item);
    const ends = take(a, "fromto"), group = take(a, "group") ?? "0";
    let size = (take(a, "size") ?? (site ? "0.005 0.005 0.005" : "")).split(/\s+/).filter(Boolean), at: Matrix4;
    if (ends) {
      if (!["capsule", "cylinder", "box", "ellipsoid"].includes(type)) throw new Error("Only a long shape can go from one point to another.");
      const [x, y, z, ...to] = numbers(ends, 6), one = new Vector3(x, y, z), two = new Vector3(...to), half = String(one.distanceTo(two) / 2);
      at = new Matrix4().makeRotationFromQuaternion(upright(one.clone().sub(two))).setPosition(one.clone().add(two).divideScalar(2));
      size = type === "box" || type === "ellipsoid" ? [size[0], size[0], half] : [size[0], half];
    } else at = posed(a);
    at.premultiply(frame);
    place(item, "pose", at);

    const mesh = take(a, "mesh"), field = take(a, "hfield");
    let piece: Piece | undefined;
    if (type === "mesh" || type === "sdf") {
      references = true;
      fields.set(`geometry ${type} name`, required(mesh));
    } else if (type === "hfield") fields.set("geometry hfield name", required(field));
    else if (mesh) {
      references = true; // MuJoCo takes the size from the file
      fields.set("geometry mesh name", mesh).set("geometry fitted type", type);
    } else {
      if (!sizes[type]) throw new Error("Unknown type of shape.");
      let from = 0;
      for (const [what, n] of sizes[type]) fields.set(`geometry ${type} ${what} (m)`, numeric(size.slice(from, (from += n)).join(" "), n));
      const half = size.slice(0, from).map(Number);
      // A plane has no end, and a site is only a mark.
      if (type in drawn && !site) piece = { type, at, hidden: Number(group) > 2,
        sizes: type === "box" ? half.map((n) => 2 * n) : type === "ellipsoid" || type === "sphere" ? half : [half[0], 2 * half[1]] };
    }

    fields.set("group", numeric(group, 1));
    if (!site) {
      const [contype, conaffinity] = ["contype", "conaffinity"].map((k) => numeric(take(a, k) ?? "1", 1));
      fields.set("contype", contype).set("conaffinity", conaffinity);
      // One that collides with nothing is only to be seen, and the viewer of MuJoCo hides the groups from 3.
      item.label = contype === "0" && conaffinity === "0" ? "visual" : Number(group) > 2 ? "collision" : "geom";
      const mass = take(a, "mass"), density = take(a, "density") ?? "1000";
      if (mass) fields.set("mass (kg)", numeric(mass, 1));
      else fields.set("density (kg/m³)", numeric(density, 1));
      const settings = Object.entries(contact).flatMap(([k, usual]) => {
        const value = plain(filled(take(a, k) ?? "", usual));
        return value === usual ? [] : [[k, value]];
      });
      if (settings.length) left("contact setting", of, settings);
    }
    const look = ["material", "rgba"].flatMap((k) => (k in a ? [[k, plain(take(a, k) ?? "")]] : []));
    if (look.length) left("color", of, look);
    rest(a, other, of);
    for (const t of tag.children) left(nouns[t.name] ?? other, of, canonical(settled(t)));
    return piece;
  }
  function rest(a: Values, noun: string, of: string) {
    for (const k of Object.keys(a)) left(noun, of, [k, plain(a[k])]);
  }

  function joint(tag: Tag, body: Node, frame: Matrix4, before: Matrix4, world: Matrix4, within?: string) {
    const a = tag.name === "joint" ? resolve(tag, within) : { ...tag.a, type: "free" }, type = take(a, "type") ?? "hinge";
    const item = add("joint", body, take(a, "name")), { fields } = item;
    const unit = type === "slide" ? "m" : "rad", angle = (n: number) => (type === "slide" ? n : radians(n));
    fields.set("type", type);
    const at = new Matrix4().setPosition(new Vector3(...numbers(take(a, "pos") ?? "0 0 0", 3)).applyMatrix4(frame));
    const axis = new Vector3(...numbers(take(a, "axis") ?? "0 0 1", 3)).normalize().transformDirection(frame);
    if (type !== "free") place(item, "pose", at, world.clone().multiply(at));
    if (type === "hinge" || type === "slide") {
      fields.set("axis xyz", axis.toArray().map(tidy).join(" "));
      item.places!.set("axis", { frame: "", own: axis.toArray(), model: axis.clone().transformDirection(world).toArray() });
    }
    const range = numbers(take(a, "range") ?? "0 0", 2).map(angle), limited = take(a, "limited") ?? "auto";
    fields.set("limited", String(limited === "true" || (limited === "auto" && autolimits && range[0] < range[1])));
    ["lower", "upper"].forEach((end, i) => fields.set(`limit ${end} (${unit})`, String(tidy(range[i]))));
    for (const k of rests) fields.set(`${k} (${unit})`, String(tidy(angle(numbers(take(a, k) ?? "0", 1)[0]))));
    for (const k of dynamics) fields.set(k, plain(take(a, k) ?? "0"));
    for (const k of ["springdamper", "actuatorfrcrange"]) {
      const two = numeric(take(a, k) ?? "0 0", 2);
      if (two !== "0 0") fields.set(k, two); // both 0 turns it off
    }
    for (const k of Object.keys(a)) if (k.startsWith("sol")) left("solver setting", item.where, [k, plain(take(a, k) ?? "")]);
    rest(a, other, item.where);
    drawJoint(item, before, world.clone().multiply(at));
  }

  function inside(tag: Tag, body: Node, frame: Matrix4, before: Matrix4, world: Matrix4, pieces: Piece[], within?: string) {
    for (const t of tag.children) {
      if (t.name === "geom" || t.name === "site") {
        const piece = shape(t, body, frame, within);
        if (piece) pieces.push(piece);
      } else if (t.name === "joint" || t.name === "freejoint") joint(t, body, frame, before, world, within);
      else if (t.name === "body") {
        const a = { ...t.a }, item = add("body", body, take(a, "name")), at = posed(a).premultiply(frame);
        item.shapes = [];
        place(item, "pose", at, world.clone().multiply(at));
        for (const k of ["mocap", "gravcomp"]) item.fields.set(k, plain(take(a, k) ?? unwritten[k]));
        open(t, item, world, world.clone().multiply(at), take(a, "childclass") ?? within);
        rest(a, other, item.where);
      } else if (t.name === "frame") {
        const a = { ...t.a };
        if (a.scale || a.massscale) throw new Unsupported("Save the model without scaled frames before comparing.");
        inside(t, body, frame.clone().multiply(posed(a)), before, world, pieces, take(a, "childclass") ?? within);
      } else if (t.name === "inertial") {
        const a = { ...t.a };
        body.fields.set("mass (kg)", numeric(take(a, "mass"), 1));
        for (const [k, n, label] of [["diaginertia", 3, "diagonal"], ["fullinertia", 6, "full"]] as const) {
          const value = take(a, k);
          if (value) body.fields.set(`inertial ${label} inertia (kg·m²)`, numeric(value, n));
        }
        place(body, "inertial pose", posed(a).premultiply(frame));
        rest(a, other, body.where);
      } else left(nouns[t.name] ?? other, body.where, [told(t, within), flat(frame).map(tidy)]);
    }
  }
  function open(tag: Tag, body: Node, before: Matrix4, world: Matrix4, within?: string) {
    const pieces: Piece[] = [], seen = () => pieces.filter((p) => !p.hidden);
    inside(tag, body, new Matrix4(), before, world, pieces, within);
    for (const { type, sizes, at } of seen().length ? seen() : pieces)
      body.parts.push(fromGeometry(drawn[type](...sizes), body.name, world.clone().multiply(at), 1000));
    if (!body.parts.length && (body.parent || body.shapes!.length)) body.parts.push(marker(body.name, world));
  }

  const model = add("model", undefined, ""), titled = take(file.a, "model");
  model.name = titled ?? "model";
  if (titled) model.fields.set("name", titled);
  rest(file.a, other, "");
  const folder = (take(compiler, "meshdir") ?? compiler.assetdir?.trim())?.replace(/^(\.\/+)+|\/+$/g, "");
  if (folder) model.fields.set("mesh folder", folder);
  rest(compiler, nouns.compiler, "");

  const ground: Tag = { name: "worldbody", a: {}, children: sections("worldbody").flatMap((t) => t.children) };
  const world = add("body", undefined, "world");
  world.shapes = [];
  open(ground, world, new Matrix4(), new Matrix4());
  if (!ground.children.length) throw new Unsupported("There is no model in this MuJoCo file.");

  for (const t of sections("asset").flatMap((s) => s.children)) {
    if (t.name !== "mesh") {
      left(nouns[t.name] ?? other, "", told(t));
      continue;
    }
    const a = resolve(t), path = take(a, "file"), name = take(a, "name") ?? required(path).replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "");
    const { fields } = add("mesh", undefined, name);
    if (path) fields.set("filename", path);
    fields.set("scale", numeric(take(a, "scale") ?? "1 1 1", 3));
    for (const [k, n] of [["refpos", 3], ["refquat", 4]] as const) if (a[k]) fields.set(k, numeric(take(a, k), n));
    if (a.vertex) left("mesh surface", name, ["vertex", "normal", "face", "texcoord", "facetexcoord"].map((k) => plain(take(a, k) ?? "")));
    rest(a, other, name);
    for (const c of t.children) left(nouns[c.name] ?? other, name, canonical(settled(c)));
  }
  for (const section of file.children) {
    const { name } = section;
    if (["compiler", "default", "worldbody", "asset"].includes(name)) {
      if (name === "compiler") for (const t of section.children) left(nouns.compiler, "", canonical(settled(t)));
    } else if (["option", "size", "visual", "statistic"].includes(name)) left(nouns[name], name, canonical(settled(section)));
    else for (const t of section.children) left(nouns[name] ?? other, name, told(t, undefined, ["equality", "tendon", "actuator"].includes(name) ? name : t.name));
  }
  for (const [t, name] of unused) left("other default", name, canonical(settled(t)));

  const notes = [
    "MuJoCo model in its initial pose. Review covers poses, bodies, joints, axes, limits, mass, inertia, shapes and sites. Actuators, sensors, tendons, contact, colors, cameras, lights and physics settings are not compared.",
  ];
  if (references) notes.unshift("Schematic view. External mesh paths and scales are compared. Referenced files stay unopened.");
  return { items, notes, unmeasured };
}

export const isMjcf = ({ items }: Document) => items.has("model:");

// The bodies, joints and meshes that stand for each other: those with the same name, and then, among those without one
// or with a new one in the same body, equal ones and those of the same kind.
export function matchMjcf(a: Document, b: Document) {
  if (isMjcf(a) !== isMjcf(b)) throw new Unsupported("A MuJoCo model can only be compared with another MuJoCo model.");
  const [old, now] = [a, b].map(({ items }) => items as Map<string, Node>);
  const mates = new Map<string, string>(); // the id in the new file, and in the old one
  for (const [id, { given }] of now) if (given !== undefined && old.has(id)) mates.set(id, id);

  const [were, are] = [old, now].map((items) => {
    const groups = new Map<string, Node[]>();
    for (const item of items.values()) {
      const key = item.level + " " + item.parent;
      if (!groups.get(key)?.push(item)) groups.set(key, [item]);
    }
    return (level: string, parent: string) => groups.get(level + " " + parent) ?? [];
  });
  const own = ({ fields, shapes = [] }: Node) => JSON.stringify([[...fields].sort(), shapes.map(({ kind, fields }) => kind + JSON.stringify([...fields].sort())).sort()]);
  const whole = (kids: typeof were) => {
    const known = new Map<Node, string>();
    return function text(item: Node): string {
      if (!known.has(item)) known.set(item, JSON.stringify([own(item), ...["joint", "body"].flatMap((level) => kids(level, item.id).map((k) => [level, k.given, text(k)]))]));
      return known.get(item)!;
    };
  };
  const [before, after] = [whole(were), whole(are)];
  const kindOf = ({ level, given, fields, shapes = [] }: Node) =>
    level === "joint" ? JSON.stringify(["type", "pose xyz (m)", "axis xyz"].map((k) => fields.get(k)))
      : given === undefined ? JSON.stringify(shapes.map((s) => [s.kind, ...[...s.fields].filter(([k]) => k.startsWith("geometry "))])) : "";
  const taken = new Set(mates.values());
  function match(level: string, was: string, is: string) {
    const left = were(level, was).filter((item) => !taken.has(item.id)), right = are(level, is).filter((item) => !mates.has(item.id));
    const found = pair(left, right, [(item) => (old.get(item.id) === item ? before : after)(item), own, kindOf, ({ given }) => (given === undefined ? "any" : "")]);
    for (const item of right) if (found.has(item)) mates.set(item.id, left[found.get(item)!].id);
  }
  match("mesh", "", "");
  // A shape still has the same mesh when that has a new name.
  const renamed = new Map([...mates].flatMap(([id, was]) => (id !== was && id.startsWith("mesh:") ? [[old.get(was)!.given, now.get(id)!.given!]] : [])));
  for (const { shapes = [] } of old.values())
    for (const { fields } of shapes) for (const [k, v] of fields) if (/^geometry (mesh|sdf) name$/.test(k) && renamed.has(v)) fields.set(k, renamed.get(v)!);
  for (const { id, level } of now.values()) {
    if (level !== "body" || !mates.has(id)) continue;
    for (const inner of ["body", "joint"]) match(inner, mates.get(id)!, id);
  }

  const items: Document["items"] = new Map();
  for (const [id, item] of now) {
    const was = old.get(mates.get(id) ?? "");
    items.set(was?.id ?? (old.has(id) ? "new " + id : id), item);
    if (!was) continue;
    if (was.given !== item.given) for (const one of [was, item]) if (one.given) one.fields.set("name", one.given);
    if (item.parent && mates.get(item.parent) !== was.parent) {
      const field = item.level === "joint" ? "body" : "parent body";
      was.fields.set(field, old.get(was.parent)!.name);
      item.fields.set(field, now.get(item.parent)!.name);
      for (const k of ["pose", "axis"]) if (item.places?.has(k)) item.places.get(k)!.frame = "new"; // the same place in the model is no move
    }
    // The joints of one body move it one after the other.
    const order = were("joint", was.id).map((j) => j.id), next = are("joint", id).map((j) => mates.get(j.id) ?? "");
    if (order.join() !== next.join() && [...order].sort().join() === [...next].sort().join()) {
      was.fields.set("joint order", were("joint", was.id).map((j) => j.name).join(", "));
      item.fields.set("joint order", are("joint", id).map((j) => j.name).join(", "));
    }
  }
  const result = matchShapes(a, { ...b, items }, {});
  for (const [id, { fields }] of items) {
    const past = a.items.get(id)?.fields;
    if (past) for (const [one, two] of [[fields, past], [past, fields]])
      for (const [key, value] of one) if (!two.has(key) && unwritten[key.replace(/^(visual|collision|geom|site)( \d+)? /, "").replace(/ \(.*\)$/, "")] === value) one.delete(key);
  }
  return result;
}
