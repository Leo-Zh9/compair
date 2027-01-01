import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "Open CASCADE BREP", extensions: ["brep"], family: "model", group: "cad", unitless: true, place: 30,
    about: "Shape and placement. The file has no unit, so choose one.",
    zUp: true,
  },
];
