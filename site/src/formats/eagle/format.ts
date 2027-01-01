import type { BrowserFormat } from "../registry.ts";

const limits =
  "Eagle boards and schematics from version 6 or later are compared as they are written, with all sheets: parts, pads, tracks, vias, polygons, graphics, texts, design rules, symbols, labels, wires and the pins on each net. Dimensions, airwires, library parts and view settings are left out and counted.";

export const formats: BrowserFormat[] = [
  {
    name: "Eagle board", extensions: ["brd"], family: "eagle board", group: "structured", place: 250,
    about: "Eagle 6 or later, and Fusion. Parts, tracks, vias, polygons and the outline.",
    limits,
  },
  {
    name: "Eagle schematic", extensions: ["sch"], family: "eagle schematic", group: "structured", place: 260,
    about: "Eagle 6 or later, and Fusion, with all sheets. Symbols, labels, wires and connected pins.",
    limits,
  },
];
