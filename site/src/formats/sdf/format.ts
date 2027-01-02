import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "Gazebo SDF", extensions: ["sdf"], family: "robot", group: "structured", place: 150,
    about: "The same as URDF, and poses, frames, nested models and includes.",
    limits: "SDF compares declared properties. The contents of included files and meshes, and simulation behavior, are excluded.",
  },
];
