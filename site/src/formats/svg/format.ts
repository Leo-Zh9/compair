import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "SVG", extensions: ["svg"], family: "drawing", group: "structured", place: 190,
    about: "Outlines for laser cutting, by layer and color.",
    limits: "SVG outlines are sorted by layer and color. Texts and images are left out and counted. Clips, masks and filters are not applied. An SVG without a size in mm or inches is read at 96 units per inch, or 72 from Illustrator.",
  },
];
