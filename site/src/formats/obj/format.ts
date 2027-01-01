import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "Wavefront OBJ", extensions: ["obj"], family: "model", group: "mesh", unitless: true, place: 60,
    about: "Surfaces and groups. The file has no unit, so choose one.",
    triangles: true, printed: true,
  },
];
