import { formats } from "./format.ts";

// Each part is a pad or a hole, and the order of the parts numbers them.
const gerber = (parts) => `%FSLAX46Y46*%\n%MOMM*%\n${parts.map(({ size: [w] }, i) => `%ADD${i + 10}C,${w}*%\n`).join("")}${parts.map(({ at: [x, y] }, i) => `D${i + 10}*\nX${x * 1e6}Y${y * 1e6}D03*\n`).join("")}M02*\n`;

const drill = (parts) => `M48\nMETRIC\n${parts.map(({ size: [w] }, i) => `T${i + 1}C${w}.0\n`).join("")}%\n${parts.map(({ at: [x, y] }, i) => `T${i + 1}\nX${x}.0Y${y}.0\n`).join("")}M30\n`;

const pads = (noun, field, before, after) => ({
  moved: [["property_changed", noun + " 2", "center (mm)", "5, 5", "7, 5"]], reshaped: [["property_changed", noun + " 2", field, before, after]],
  removed: [["removed", noun + " 3"]], added: [["added", noun + " 3"]],
});

export const cases = {
  ...Object.fromEntries(formats[0].extensions.map((type) => [type, [gerber, pads("pad", "shape", "round 3 mm", "round 4 mm"), /Gerber/]])),
  ...Object.fromEntries(formats[1].extensions.map((type) => [type, [drill, pads("hole", "diameter (mm)", "3", "4"), /drill/]])),
};
