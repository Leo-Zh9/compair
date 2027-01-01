import { box, oneMesh } from "../../../scripts/shared-cases.mjs";

const stl = (parts, again) => parts.map((part) => {
  const { points, triangles } = box(part, again);
  return `solid ${part.name}\n${triangles.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${points[i].join(" ")}\n`).join("")}endloop\nendfacet\n`).join("")}endsolid ${part.name}\n`;
}).join("");

export const cases = {
  stl: [stl, oneMesh, /STL/],
};
