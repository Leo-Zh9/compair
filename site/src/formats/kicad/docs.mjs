export const docs = {
  readme: [
    "| KiCad boards (`.kicad_pcb`) | Footprints, pads, tracks, vias, zones, graphics, texts and the board outline |",
    "| KiCad schematics (`.kicad_sch`) | Symbols and their fields, labels, wires, and which pins are connected on the sheet |",
  ],
  guide: [
    "| KiCad board (`.kicad_pcb`) | Footprints with reference, value, library, place, turn and side, their pads and graphics, tracks, vias, zones, graphics, texts, the board outline and board settings | KiCad 5 and later. Copper fills, teardrops, dimensions, groups, tables, pictures, embedded files, net classes, plot settings, hidden texts and schematic links are left out and counted. See [KiCad boards](#kicad-boards). |",
    "| KiCad schematic (`.kicad_sch`) | Symbols with reference, value, footprint and other fields, place, turn and unit, library symbols, labels, sheets and their pins, wires, buses, junctions, graphics and texts, and which pins are connected on the sheet | KiCad 6 and later. One sheet at a time: other sheets are listed by name and file, and not opened. Pictures, tables, groups, rule areas and embedded files are left out and counted. See [KiCad schematics](#kicad-schematics). |",
  ],
  llms: ["KiCad boards (.kicad_pcb)", "KiCad schematics (.kicad_sch)"],
};
