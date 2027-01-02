import { BoxGeometry, type BufferGeometry, CapsuleGeometry, CylinderGeometry, Euler, Matrix4, Quaternion, SphereGeometry, Vector3 } from "three";
import { SaxesParser } from "saxes";
import { maxParts } from "./limits.ts";
import { numbers, fromGeometry } from "./parts.ts";
import { Unsupported } from "./unsupported.ts";
import { addPiece, type Unmeasured } from "./helpers.ts";
import type { Document, RecordItem } from "./records.ts";

export type Tag = { name: string; a: Record<string, string>; children: Tag[]; text?: string };
export const child = (tag: Tag, name: string) => tag.children.find((t) => t.name === name);
export const required = (value: string | undefined) => {
  if (!value?.trim()) throw new Error("Missing robot field. Correct the file or export it again.");
  return value;
};
export function tree(text: string) {
  const root: Tag = { name: "", a: {}, children: [] },
    stack = [root];
  const parser = new SaxesParser();
  let n = 0;
  parser.on("doctype", () => {
    throw new Unsupported("This is not a robot description, or it has a DOCTYPE. Export it again without one.");
  });
  parser.on("opentag", ({ name, attributes: a }) => {
    if (stack.length > 64 || ++n > 100000) throw new Error("Robot description is too large.");
    const node: Tag = { name, a, children: [] };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  const written = (text: string) => {
    const top = stack.at(-1)!;
    top.text = (top.text ?? "") + text;
  };
  parser.on("text", written);
  parser.on("cdata", written);
  // ROS, Gazebo and MuJoCo take a comment with two dashes in it, which XML forbids.
  parser.write(text.replace(/<!--([^]*?)-->/g, (_, said) => `<!--${said.replaceAll("-", " ")}-->`)).close();
  return root;
}
const macros = ({ name, a, children }: Tag): boolean =>
  name.includes(":") || Object.values(a).some((s) => /\$[{(]/.test(s)) || children.some(macros);
function parse(text: string) {
  const root = tree(text);
  if (macros(root)) throw new Unsupported("Expand Xacro locally to URDF before comparing. Macros and includes are disabled.");
  const robot = child(root, "robot");
  if (!robot) throw new Error("Expected a URDF robot.");
  return robot;
}

function pose(tag: Tag) {
  const origin = child(tag, "origin")?.a;
  const [x, y, z] = numbers(origin?.xyz ?? "0 0 0", 3);
  const [roll, pitch, yaw] = numbers(origin?.rpy ?? "0 0 0", 3);
  return placement([x, y, z], [roll, pitch, yaw]);
}
export const placement = ([x, y, z]: number[], [roll, pitch, yaw]: number[]) =>
  new Matrix4().makeRotationFromEuler(new Euler(roll, pitch, yaw, "ZYX")).setPosition(x, y, z);

// What the URDF specification says about a value that is not written.
export type Defaults = Record<string, Record<string, string>>;
const defaults: Defaults = {
  origin: { xyz: "0 0 0", rpy: "0 0 0" },
  mesh: { scale: "1 1 1" },
  axis: { xyz: "1 0 0" },
  limit: { lower: "0", upper: "0" },
  dynamics: { damping: "0", friction: "0" },
  mimic: { multiplier: "1", offset: "0" },
  safety_controller: { soft_lower_limit: "0", soft_upper_limit: "0", k_position: "0" },
};
// The elements that a tag has even when they are not written.
function implied({ name, a }: Tag) {
  if (["inertial", "visual", "collision"].includes(name)) return ["origin"];
  if (name !== "joint") return [];
  return ["origin", "dynamics", ...(["fixed", "floating"].includes(a.type) ? [] : ["axis"])];
}

// A number without the rounding errors of the program that computed it: 6.123e-17 is 0.
export const tidy = (n: number) => (Math.abs(n) < 1e-15 ? 0 : +n.toPrecision(12));
// Lengths and angles are often written with six decimals. Those within half of the last one are equal, in m and
// rad, also where the difference itself is rounded. Masses, inertia, ratios and the like can be far smaller than that,
// so they only allow rounding errors.
const measure = /(?:xyz|rpy|size|radius|radii|normal|length|lower|upper|limit|rising|falling|offset|ref)(?: \(.*\))?$/;
const words = /(?:link|joint|filename|name|type|uri|submesh|_to|_in|_frame|_body)$/;
// The new value of a field, with the old number where the two only differ by that.
function settled(field: string, old: string, value: string) {
  const [before, after] = [old, value].map((v) => v.split(" "));
  if (words.test(field) || before.length !== after.length) return value;
  return after.map((now, i) => {
    const [a, b] = [Number(before[i]), Number(now)];
    return Math.abs(a - b) <= (measure.test(field) ? 5.000001e-7 : 1e-9 * Math.max(Math.abs(a), Math.abs(b))) ? before[i] : now;
  }).join(" ");
}

function properties(tag: Tag, out: Map<string, string>, prefix = "") {
  const count = new Map<string, number>(),
    last = new Map<string, string>();
  const missing = implied(tag).filter((name) => !child(tag, name)).map((name) => ({ name, a: {}, children: [] }));
  for (const t of [...tag.children, ...missing]) {
    if (
      ![
        "inertial",
        "inertia",
        "mass",
        "origin",
        "geometry",
        "mesh",
        "sphere",
        "cylinder",
        "capsule",
        "box",
        "axis",
        "limit",
        "parent",
        "child",
        "dynamics",
        "mimic",
        "safety_controller",
        "calibration",
      ].includes(t.name)
    )
      continue;
    const own = new Map<string, string>();
    const unlimited = t.name === "limit" && !["revolute", "prismatic"].includes(tag.a.type);
    for (const [k, v] of Object.entries({ ...(unlimited ? {} : defaults[t.name]), ...t.a })) {
      // The other half of the symmetric matrix, which no program reads
      if (k === "name" || (t.name === "inertia" && /^i(yx|zx|zy)$/.test(k))) continue;
      const jointUnit = tag.a.type === "prismatic" ? "m" : "rad";
      const unit =
        t.name === "limit" && ["lower", "upper"].includes(k)
          ? " (" + jointUnit + ")"
          : t.name === "limit" && k === "velocity"
            ? " (" + jointUnit + "/s)"
            : t.name === "limit" && k === "effort"
              ? tag.a.type === "prismatic"
                ? " (N)"
                : " (N·m)"
              : ["size", "radius", "length"].includes(k)
                ? " (m)"
                : t.name === "mass"
                  ? " (kg)"
                  : t.name === "inertia"
                    ? " (kg·m²)"
                    : k === "rpy"
                      ? " (rad)"
                      : k === "xyz" && t.name === "origin"
                        ? " (m)"
                        : "";
      const value = ["filename", "link", "joint"].includes(k)
        ? v
        : numbers(v, ["rpy", "xyz", "size", "scale"].includes(k) ? 3 : 1).map(tidy).join(" ");
      own.set((t.name === "mass" ? "" : " " + k) + unit, value);
    }
    // Of several elements of a kind some programs take the first and some the last. One that repeats the element
    // before it changes nothing for either.
    const meaning = JSON.stringify([...own].sort());
    if (!t.children.length && last.get(t.name) === meaning) continue;
    last.set(t.name, meaning);
    const index = (count.get(t.name) ?? 0) + 1;
    count.set(t.name, index);
    const label = prefix + t.name + (index > 1 ? " " + index : "");
    for (const [k, v] of own) out.set((t.name === "mass" ? "mass" : label) + k, v);
    properties(t, out, label + " ");
  }
}

// The same number can be written in several ways. A name such as 01 is none.
export const plain = (text: string) => text.trim().split(/\s+/).map((s) => (/^[-+]?(0|[1-9]\d*|\d*\.\d+|\d+\.)(e[-+]?\d+)?$/i.test(s) ? tidy(Number(s)) : s)).join(" ");
// An element as one text, whatever the order of its attributes, its spaces and how its numbers are written.
const whole = ({ name, a, text = "", children }: Tag): unknown[] => [name, Object.entries(a).map(([k, v]) => [k, plain(v)]).sort(), plain(text), children.map(whole)];
export const canonical = (tag: Tag) => JSON.stringify(whole(tag));
// The elements of the robot, of a link and of a joint that are compared, or only change its look.
const known: Record<string, string[]> = {
  robot: ["link", "joint", "material"],
  link: ["inertial", "visual", "collision"],
  joint: ["origin", "parent", "child", "axis", "calibration", "dynamics", "limit", "mimic", "safety_controller"],
};

// A pose or an axis, in the frame that it is written in and in that of its model. The frame is implied when it is the
// one of the child link of a joint, which has a row of its own.
export type Placed = { frame: string; implied?: boolean; own: number[]; model?: number[] };
type Places = { fields: Map<string, string>; places?: Map<string, Placed> };
// The label is what a shape is listed as, if that is not its kind.
export type Shape = Places & { kind: string; name?: string; label?: string };
export type Item = RecordItem & Places & { shapes?: Shape[] };

const near = (p: number[], q: number[], by: number) => p.every((n, i) => Math.abs(n - q[i]) <= by);

// A pose can be written in another frame, in degrees or as a quaternion, and mean the same. Then it keeps its old text.
function samePlaces(a: Places, b: Places) {
  for (const [name, now] of b.places ?? []) {
    const was = a.places?.get(name);
    if (!was) continue;
    const same = was.frame === now.frame || (was.implied && now.implied);
    const keep = (...fields: string[]) => {
      for (const field of fields.map((f) => name + " " + f)) {
        const old = a.fields.get(field);
        if (old === undefined) b.fields.delete(field);
        else b.fields.set(field, old);
      }
    };
    if (same) keep("relative_to", "expressed_in");
    if (same && near(was.own.slice(3), now.own.slice(3), 5e-7)) keep("rpy (rad)");
    if (!same && was.model && now.model && near(was.model, now.model, 1e-6)) keep("xyz", "xyz (m)", "rpy (rad)", "relative_to", "expressed_in");
  }
}

// For each old and new thing of a pair its place in the old list. An earlier key goes first, and an empty one pairs nothing.
export function pair<T>(old: T[], next: T[], keys: ((t: T) => string)[]) {
  const match = new Map<T, number>();
  for (const key of keys) {
    const free = new Map<string, T[]>();
    for (const s of next) {
      const k = match.has(s) ? "" : key(s);
      if (k && !free.get(k)?.push(s)) free.set(k, [s]);
    }
    old.forEach((s, i) => {
      const same = match.has(s) ? undefined : free.get(key(s))?.shift();
      if (same) match.set(s, i).set(same, i);
    });
  }
  return match;
}

// A row can only show links that the item held before too: another joint can have got its name. And none when the item
// stands where it was, as a model does that only names another placement frame.
function heldInBoth(before: Item, after: Item) {
  const [was, now] = [before, after].map((item) => item.places?.get("pose")?.model), old = new Set(before.holds);
  return was && now && near(was, now, 5e-7) ? [] : after.holds!.filter((id) => old.has(id));
}

// Pair the visual and collision elements of each link: equal ones first, then by name, by geometry
// and by order. Add their fields under the number of the old file. New ones get the numbers after that.
export function matchShapes(a: Document, b: Document, unwritten = defaults) {
  for (const [id, after] of b.items) {
    const before = a.items.get(id);
    if (!before) continue;
    samePlaces(before, after);
    if (after.holds) after.holds = heldInBoth(before, after);
    for (const kind of ["visual", "collision", "geom", "site"]) {
      const [old, next] = [before, after].map((item: Item) => item.shapes?.filter((s) => s.kind === kind) ?? []);
      const text = (s: Shape, only = "") => JSON.stringify([...s.fields].filter(([k]) => k !== "name" && k.startsWith(only)).sort());
      const named = (s: Shape) => s.name ?? "";
      const match = pair(old, next, [(s) => named(s) + text(s), (s) => text(s), named, (s) => text(s, "geometry "), () => "any"]);
      for (const [s, i] of match) if (old[i] !== s) {
        samePlaces(old[i], s);
        s.label = old[i].label;
      }
      let count = old.length;
      const write = (item: RecordItem, s: Shape, i: number) => {
        for (const [k, v] of s.fields) item.fields.set((s.label ?? kind) + (i ? " " + (i + 1) : "") + " " + k, v);
      };
      old.forEach((s, i) => write(before, s, i));
      next.forEach((s) => write(after, s, match.get(s) ?? count++));
    }
    // An element that only one side has is listed without the values that are defaults.
    for (const [one, other] of [[before.fields, after.fields], [after.fields, before.fields]])
      for (const [key, value] of one) {
        const [, tag, name] = /(\w+) (\w+)(?: \(.*\))?$/.exec(key) ?? [];
        if (!other.has(key) && unwritten[tag]?.[name] === value) one.delete(key);
      }
    for (const [key, value] of after.fields) {
      const old = before.fields.get(key);
      if (old !== undefined && old !== value) after.fields.set(key, settled(key, old, value));
    }
  }
  return b;
}

// A link has one joint at most that leads to it. So a joint with a new name between the same two links is the old one.
export function matchJoints(a: Document, b: Document) {
  const ends = ({ level, fields }: RecordItem) => level === "joint" && JSON.stringify([fields.get("parent link"), fields.get("child link")]);
  const old = new Map([...a.items].map(([id, item]) => [ends(item), id]));
  const items: Document["items"] = new Map(),
    renamed = new Map<string, string>();
  for (const [id, item] of b.items) {
    const was = ends(item) && !a.items.has(id) ? old.get(ends(item)) : undefined;
    const before = was && !b.items.has(was) ? a.items.get(was) : undefined;
    if (before && !items.has(was!)) {
      before.fields.set("name", before.name);
      item.fields.set("name", item.name);
      renamed.set(before.name, item.name);
      items.set(was!, item);
    } else items.set(id, item);
  }
  // A joint that mimics it still follows the same one when it has the new name too.
  for (const [id, { fields }] of a.items) {
    const name = renamed.get(fields.get("mimic joint") ?? "");
    if (name && items.get(id)?.fields.get("mimic joint") === name) fields.set("mimic joint", name);
  }
  return { ...b, items };
}

// What a shape is drawn as, from the numbers that its element has.
export const solids: Record<string, (...sizes: number[]) => BufferGeometry> = {
  box: (x, y, z) => new BoxGeometry(x, y, z),
  sphere: (r) => new SphereGeometry(r, 20, 14),
  cylinder: (r, length) => new CylinderGeometry(r, r, length, 24).rotateX(Math.PI / 2),
  capsule: (r, length) => new CapsuleGeometry(r, length, 8, 24).rotateX(Math.PI / 2),
};
export const marker = (name: string, at: Matrix4, radius = 0.016) => fromGeometry(new SphereGeometry(radius, 12, 8), name, at, 1000);
// A joint is drawn as a ball and a rod from its parent link.
export function drawJoint({ name, parts }: RecordItem, parent: Matrix4, at: Matrix4) {
  const a = new Vector3().setFromMatrixPosition(parent),
    b = new Vector3().setFromMatrixPosition(at);
  const dir = b.clone().sub(a);
  if (dir.length() > 1e-6) {
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.clone().normalize());
    parts.push(
      fromGeometry(
        new CylinderGeometry(0.004, 0.004, dir.length(), 10),
        name,
        new Matrix4().makeRotationFromQuaternion(q).setPosition(a.lerp(b, 0.5)),
        1000,
      ),
    );
  }
  parts.push(marker(name, at, 0.012));
}

export function robot(text: string): Document {
  const root = parse(text);
  const items = new Map<string, RecordItem>(),
    links = new Map<string, Tag>(),
    parents = new Map<string, { parent: string; joint: Tag }>();
  const notes = [
    "URDF at zero joint angles. Review covers link geometry references, mass, inertia, joint origins, axes and limits. Materials, plugins and simulation behavior are excluded.",
  ];
  // Plugins, transmissions, sensors and the like: not compared, but two files that differ in them are not the same.
  const unmeasured: Unmeasured = new Map();
  const others = (tag: Tag, of: string) => {
    for (const t of tag.children)
      if (!known[tag.name].includes(t.name)) addPiece(unmeasured, "other robot element", of + canonical(t));
  };
  others(root, "");
  for (const t of root.children) {
    if (!["link", "joint"].includes(t.name)) continue;
    others(t, t.name + " " + t.a.name);
    const name = required(t.a.name),
      id = t.name + ":" + name;
    if (items.has(id) || items.size > 2000) throw new Error("Duplicate name or oversized robot.");
    const fields = new Map<string, string>();
    let holds: string[] | undefined;
    if (t.name === "joint") {
      fields.set("type", required(t.a.type));
      const parent = required(child(t, "parent")?.a.link),
        target = required(child(t, "child")?.a.link);
      if (parents.has(target)) throw new Error("A link has multiple parents.");
      parents.set(target, { parent, joint: t });
      holds = ["link:" + target];
    } else links.set(name, t);
    properties(t, fields);
    const shapes = t.children.filter((s) => s.name === "visual" || s.name === "collision").map((s) => {
      const shape: Shape = { kind: s.name, name: s.a.name, fields: new Map() };
      properties(s, shape.fields);
      return shape;
    });
    const item: Item = { name, level: t.name, fields, parts: [], shapes, holds };
    items.set(id, item);
  }
  if (!links.size || parents.size !== links.size - 1 || [...parents.keys()].some((k) => !links.has(k)))
    throw new Error("Expected a connected URDF link tree. Correct the file or export it again.");
  const world = new Map<string, Matrix4>(),
    active = new Set<string>();
  function frame(name: string): Matrix4 {
    if (!links.has(name) || active.has(name)) throw new Error("Missing link or circular joint.");
    if (!world.has(name)) {
      active.add(name);
      const p = parents.get(name);
      world.set(name, p ? frame(p.parent).clone().multiply(pose(p.joint)) : new Matrix4());
      active.delete(name);
    }
    return world.get(name)!;
  }
  let references = false,
    shapes = 0;
  for (const [name, tag] of links) {
    const item = items.get("link:" + name)!,
      matrix = frame(name);
    const p = parents.get(name);
    if (p) {
      drawJoint(items.get("joint:" + p.joint.a.name)!, frame(p.parent), matrix);
    }
    for (const t of tag.children.filter((t) => t.name === "visual" || t.name === "collision")) {
      const geo = child(t, "geometry")?.children[0];
      if (++shapes > maxParts) throw new Error("Choose a robot with at most 5,000 shapes.");
      if (!geo) throw new Error("Missing link geometry.");
      if (geo.name === "mesh") {
        required(geo.a.filename);
        references = true;
        continue;
      }
      const m = matrix.clone().multiply(pose(t));
      const long = () => [...numbers(geo.a.radius, 1), ...numbers(geo.a.length, 1)];
      const sizes = { box: () => numbers(geo.a.size, 3), sphere: () => numbers(geo.a.radius, 1), cylinder: long, capsule: long }[geo.name];
      const shape = sizes && solids[geo.name](...sizes());
      if (!shape) throw new Error("Unsupported URDF primitive. Correct the file or export it again.");
      if (
        t.name === "visual" ||
        !tag.children.some((c) => c.name === "visual" && child(c, "geometry")?.children[0]?.name !== "mesh")
      )
        item.parts.push(fromGeometry(shape, name, m, 1000));
    }
    if (!item.parts.length) item.parts.push(marker(name, matrix));
  }
  if (references)
    notes.unshift("Schematic view. External mesh paths and scales are compared. Referenced files stay unopened.");
  return { items, notes, unmeasured };
}
