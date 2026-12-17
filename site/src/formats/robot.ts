import { BoxGeometry, CylinderGeometry, Euler, Matrix4, Quaternion, SphereGeometry, Vector3 } from "three";
import { SaxesParser } from "saxes";
import { numbers, fromGeometry } from "./parts.ts";
import type { Document, RecordItem } from "./records.ts";

type Tag = { name: string; a: Record<string, string>; children: Tag[] };
const child = (tag: Tag, name: string) => tag.children.find((t) => t.name === name);
const required = (value: string | undefined) => {
  if (!value?.trim()) throw new Error("Missing robot field.");
  return value;
};
function parse(text: string) {
  const root: Tag = { name: "", a: {}, children: [] },
    stack = [root];
  const parser = new SaxesParser();
  let n = 0;
  parser.on("doctype", () => {
    throw new Error("XML entities are disabled.");
  });
  parser.on("opentag", ({ name, attributes: a }) => {
    if (name.includes(":") || Object.values(a).some((s) => /\$[{(]/.test(s)))
      throw new Error("Expand Xacro locally to URDF before comparing. Macros and includes are disabled.");
    if (stack.length > 64 || ++n > 100000) throw new Error("Robot description is too large.");
    const node: Tag = { name, a, children: [] };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(text).close();
  const robot = child(root, "robot");
  if (!robot) throw new Error("Expected a URDF robot.");
  return robot;
}

function pose(tag: Tag) {
  const origin = child(tag, "origin")?.a;
  const [x, y, z] = numbers(origin?.xyz ?? "0 0 0", 3);
  const [roll, pitch, yaw] = numbers(origin?.rpy ?? "0 0 0", 3);
  return new Matrix4().makeRotationFromEuler(new Euler(roll, pitch, yaw, "ZYX")).setPosition(x, y, z);
}

function properties(tag: Tag, out: Map<string, string>, prefix = "") {
  const count = new Map<string, number>();
  for (const t of tag.children) {
    if (
      ![
        "inertial",
        "inertia",
        "mass",
        "origin",
        "visual",
        "collision",
        "geometry",
        "mesh",
        "sphere",
        "cylinder",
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
    const index = (count.get(t.name) ?? 0) + 1;
    count.set(t.name, index);
    const label = prefix + t.name + (index > 1 ? " " + index : "");
    for (const [k, v] of Object.entries(t.a)) {
      if (k === "name") continue;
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
        : numbers(v, ["rpy", "xyz", "size", "scale"].includes(k) ? 3 : 1).join(" ");
      out.set((t.name === "mass" ? "mass" : label + " " + k) + unit, value);
    }
    properties(t, out, label + " ");
  }
}

export function robot(text: string): Document {
  const root = parse(text);
  const items = new Map<string, RecordItem>(),
    links = new Map<string, Tag>(),
    parents = new Map<string, { parent: string; joint: Tag }>();
  const notes = [
    "URDF at zero joint angles. Review covers link geometry references, mass, inertia, joint origins, axes and limits. Materials, plugins and simulation behavior are excluded.",
  ];
  for (const t of root.children) {
    if (!["link", "joint"].includes(t.name)) continue;
    const name = required(t.a.name),
      id = t.name + ":" + name;
    if (items.has(id) || items.size > 2000) throw new Error("Duplicate name or oversized robot.");
    const fields = new Map<string, string>();
    if (t.name === "joint") {
      fields.set("type", required(t.a.type));
      const parent = required(child(t, "parent")?.a.link),
        target = required(child(t, "child")?.a.link);
      if (parents.has(target)) throw new Error("A link has multiple parents.");
      parents.set(target, { parent, joint: t });
    } else links.set(name, t);
    properties(t, fields);
    items.set(id, { name, level: t.name, fields, parts: [] });
  }
  if (!links.size || parents.size !== links.size - 1 || [...parents.keys()].some((k) => !links.has(k)))
    throw new Error("Expected a connected URDF link tree.");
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
  let references = false;
  for (const [name, tag] of links) {
    const item = items.get("link:" + name)!,
      matrix = frame(name);
    const p = parents.get(name);
    if (p) {
      const joint = items.get("joint:" + p.joint.a.name)!;
      const a = new Vector3().setFromMatrixPosition(frame(p.parent)),
        b = new Vector3().setFromMatrixPosition(matrix);
      const dir = b.clone().sub(a);
      if (dir.length() > 1e-6) {
        const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.clone().normalize());
        joint.parts.push(
          fromGeometry(
            new CylinderGeometry(0.004, 0.004, dir.length(), 10),
            joint.name,
            new Matrix4().makeRotationFromQuaternion(q).setPosition(a.lerp(b, 0.5)),
            1000,
          ),
        );
      }
      joint.parts.push(fromGeometry(new SphereGeometry(0.012, 12, 8), joint.name, matrix, 1000));
    }
    for (const t of tag.children.filter((t) => t.name === "visual" || t.name === "collision")) {
      const geo = child(t, "geometry")?.children[0];
      if (!geo) throw new Error("Missing link geometry.");
      if (geo.name === "mesh") {
        required(geo.a.filename);
        references = true;
        continue;
      }
      const m = matrix.clone().multiply(pose(t));
      const r = () => numbers(geo.a.radius, 1)[0];
      const shape =
        geo.name === "box"
          ? new BoxGeometry(...numbers(geo.a.size, 3))
          : geo.name === "sphere"
            ? new SphereGeometry(r(), 20, 14)
            : geo.name === "cylinder"
              ? new CylinderGeometry(r(), r(), numbers(geo.a.length, 1)[0], 24).rotateX(Math.PI / 2)
              : null;
      if (!shape) throw new Error("Unsupported URDF primitive.");
      if (
        t.name === "visual" ||
        !tag.children.some((c) => c.name === "visual" && child(c, "geometry")?.children[0]?.name !== "mesh")
      )
        item.parts.push(fromGeometry(shape, name, m, 1000));
    }
    if (!item.parts.length) item.parts.push(fromGeometry(new SphereGeometry(0.016, 12, 8), name, matrix, 1000));
  }
  if (references)
    notes.unshift("Schematic view. External mesh paths and scales are compared. Referenced files stay unopened.");
  return { items, notes };
}
