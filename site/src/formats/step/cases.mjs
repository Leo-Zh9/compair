import { turnedStepPart } from "../../../scripts/accuracy/turned.mjs";
import { model } from "../../../scripts/shared-cases.mjs";

// Each record of a turned part gets numbers of its own, and its points move to the place of the part.
const step = (parts) => parts.map(({ name, at, size: [width, , height] }, i) =>
  turnedStepPart([[0, 0], [width / 2, 0], [width / 2, height], [0, height]])
    .replace(/#(\d+)/g, (_, n) => "#" + (+n + i * 1_000_000)).replace("PRODUCT('part','part'", `PRODUCT('${name}','${name}'`)
    .replace(/(CARTESIAN_POINT\('',\()([^)]+)/g, (_, start, p) => start + p.split(",").map((x, k) => (+x + at[k]).toFixed(6))))
  .reduce((all, one) => all.replace("ENDSEC;\nEND-ISO", () => one.split("DATA;\n")[1].trim()));

export const cases = {
  step: [step, model(), /STEP/], stp: [step, model(), /STEP/],
};
