import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "LightBurn", extensions: ["lbrn2", "lbrn"], family: "drawing", group: "structured", beta: true, place: 200,
    about: "Outlines by cut layer. Speed and power are not compared.",
    limits: "LightBurn projects compare rectangles, ellipses, paths and groups by layer. Cut settings such as speed and power are not compared. Texts, images and polygons are left out and counted.",
  },
];
