import { shapes } from "../../../scripts/shared-cases.mjs";

// The plate from above, with a circle for each part on it
const dxf = (parts) => [0, "SECTION", 2, "ENTITIES", ...parts.flatMap(({ name, at: [x, y], size: [w, d] }) => name === "plate"
  ? [0, "LWPOLYLINE", 8, name, 90, 4, 70, 1, 10, x, 20, y, 10, x + w, 20, y, 10, x + w, 20, y + d, 10, x, 20, y + d]
  : [0, "CIRCLE", 8, name, 10, x, 20, y, 40, w / 2]), 0, "ENDSEC", 0, "EOF"].join("\n") + "\n";

export const cases = {
  dxf: [dxf, shapes("CIRCLE #2", "CIRCLE #3"), /DXF/],
};
