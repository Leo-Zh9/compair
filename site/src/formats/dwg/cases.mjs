import { readFileSync } from "node:fs";

// The library only reads DWG files, so these are two versions of one drawing that AutoCAD saved. An edit is read as in a DXF.
const dwg = (_, again) => readFileSync(new URL(`../../../../fixtures/dwg/attrib-${again ? 2013 : 2018}.dwg`, import.meta.url));

export const cases = {
  dwg: [dwg, {}, /DWG/],
};
