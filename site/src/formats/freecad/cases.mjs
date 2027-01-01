import { strToU8 } from "fflate";
import { file as freecad, shape } from "../../../scripts/freecad-file.mjs";
import { model } from "../../../scripts/shared-cases.mjs";
import { brep } from "../brep/cases.mjs";

const fcstd = (parts) => freecad(parts.map(({ name }) => [name, "Part::Feature", shape(name + ".brp"), true]), Object.fromEntries(parts.map((part) => [part.name + ".brp", strToU8(brep([part]))])));

export const cases = {
  fcstd: [fcstd, model(), /FreeCAD/],
};
