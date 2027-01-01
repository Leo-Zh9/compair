import { strToU8, zipSync } from "fflate";
import { box, model } from "../../../scripts/shared-cases.mjs";

const threeMF = (parts, again) => {
  const objects = parts.map((part, n) => {
    const { points, triangles } = box(part, again);
    return `<object id="${n + 1}" name="${part.name}"><mesh><vertices>${points.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices>`
      + `<triangles>${triangles.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh></object>`;
  });
  return zipSync({ "3D/3dmodel.model": strToU8(`<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects.join("")}</resources>`
    + `<build>${parts.map((_, n) => `<item objectid="${n + 1}"/>`).join("")}</build></model>`) });
};

export const cases = {
  "3mf": [threeMF, model(), /3MF/],
};
