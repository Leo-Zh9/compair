import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "KiCad board", extensions: ["kicad_pcb"], family: "board", group: "structured", place: 230,
    about: "KiCad 5 or later. Footprints, tracks, vias, zones and the outline.",
    limits: "KiCad boards from version 5 or later are compared as they are written: footprints, pads, tracks, vias, zones, graphics and texts. Copper fills, dimensions, groups and plot settings are left out and counted.",
  },
  {
    name: "KiCad schematic", extensions: ["kicad_sch"], family: "schematic", group: "structured", place: 240,
    about: "KiCad 6 or later, one sheet at a time. Symbols, labels, wires and connected pins.",
    limits: "KiCad schematics from version 6 or later are compared one sheet at a time: symbols, fields, labels, wires, texts and the pins that are connected on the sheet. Other sheets are not opened.",
  },
];
