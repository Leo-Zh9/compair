import type { BrowserFormat } from "../registry.ts";

const limits =
  "URDF compares declared properties. Expand Xacro first. Referenced mesh contents and simulation behavior are excluded.";

export const formats: BrowserFormat[] = [
  {
    name: "URDF", extensions: ["urdf"], family: "robot", group: "structured", place: 130,
    about: "Links, joints, limits, mass and inertia. Mesh files are not opened.",
    limits,
  },
  {
    name: "Expanded Xacro", extensions: ["xacro"], family: "robot", group: "structured", place: 140,
    about: "The same as URDF, once it is expanded to one file.",
    limits,
  },
];
