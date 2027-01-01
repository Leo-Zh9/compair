import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "IGES", extensions: ["iges", "igs"], family: "model", group: "cad", place: 20,
    about: "Shape and placement. Names depend on the program that exported it.",
    zUp: true,
  },
];
