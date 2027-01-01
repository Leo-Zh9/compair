import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "MuJoCo MJCF", extensions: ["xml"], family: "robot", group: "structured", place: 160,
    about: "Bodies, joints, geoms, sites and mass. Expand includes first.",
    limits: "MuJoCo models are compared by their declared properties. Expand includes first. Referenced mesh contents and simulation behavior are excluded.",
  },
];
