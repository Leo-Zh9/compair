import type { BrowserFormat } from "../registry.ts";

const limits =
  "Gerber and drill files compare one layer with the same layer: pads, tracks, areas, holes and slots. What another shape covers is listed too. Names of nets and parts, and what a pad or track is for, are not compared. Whether holes are plated is, when both files say it.";

export const formats: BrowserFormat[] = [
  {
    name: "Gerber", extensions: ["gbr", "ger", "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gtp", "gbp", "gko", "gm1", "g1", "g2", "g3", "g4"], family: "drawing", group: "structured", place: 210,
    about: "Pads, tracks and areas of one circuit board layer.",
    limits,
    limitsPlace: 280,
  },
  {
    name: "Excellon drill", extensions: ["drl", "xln"], family: "drawing", group: "structured", place: 220,
    about: "Place and size of holes and slots.",
    limits,
    limitsPlace: 280,
  },
];
