import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "Gazebo SDF", extensions: ["sdf"], family: "robot", group: "structured", place: 150,
    about: "The same as URDF, and poses, frames and nested models. Expand includes first.",
    limits: "SDF compares declared properties. Expand includes first. Referenced mesh contents and simulation behavior are excluded.",
  },
];
