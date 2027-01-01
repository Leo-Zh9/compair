import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "STEP", extensions: ["step", "stp"], family: "model", group: "cad", place: 10,
    about: "Parts, placement, shape and quantity. The GitHub Action checks STEP pairs exactly.",
    zUp: true,
  },
];
