import { box, model } from "../../../scripts/shared-cases.mjs";

const obj = (parts, again) => parts.map((part, n) => {
  const { points, triangles } = box(part, again);
  return `o ${part.name}\n${points.map((p) => `v ${p.join(" ")}\n`).join("")}${triangles.map((t) => `f ${t.map((i) => i + 1 + 8 * n).join(" ")}\n`).join("")}`;
}).join("");

export const cases = {
  obj: [obj, model(), /OBJ/],
};
