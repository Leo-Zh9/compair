export const extensions = [
  "step",
  "stp",
  "iges",
  "igs",
  "brep",
  "stl",
  "obj",
  "3mf",
  "glb",
  "gltf",
  "dae",
  "urdf",
  "xacro",
  "dxf",
];
export const units = { mm: 1, cm: 10, m: 1000, in: 25.4 };
export type Unit = keyof typeof units;
export const unitNames: Record<Unit, string> = { mm: "millimeters", cm: "centimeters", m: "meters", in: "inches" };
export type Settings = { base: Unit; head: Unit; tolerance: number };
export const finest = 0.001; // mm, the smallest threshold
export const defaults: Settings = { base: "mm", head: "mm", tolerance: 0.15 };
export function ext(name: string) {
  return name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "";
}
export function kind(name: string) {
  const type = ext(name);
  if (!extensions.includes(type)) throw new Error("Unsupported file. Export a STEP or mesh file first.");
  return type === "urdf" || type === "xacro" ? "robot" : type === "dxf" ? "drawing" : "model";
}
export function validate(options: Settings) {
  if (
    ![options.base, options.head].every((u) => Object.hasOwn(units, u)) ||
    !Number.isFinite(options.tolerance) ||
    options.tolerance < finest ||
    options.tolerance > 100
  )
    throw new Error(`Choose valid units and a surface threshold between ${finest} and 100 mm.`);
}
