import { corners, direction, edges, faces, model } from "../../../scripts/shared-cases.mjs";

export function brep(parts) {
  const curves = [], surfaces = [], shapes = [], bodies = [];
  const add = (type, flags, data, uses) => shapes.push({ type, flags, data, uses }) - 1;
  for (const part of parts) {
    const points = corners(part), vertices = points.map((p) => add("Ve", "0101101", `1e-07\n${p.join(" ")}\n0 0\n`, []));
    const lines = edges.map(([a, b]) => {
      const curve = curves.push([1, ...points[a], ...direction(points[a], points[b])].join(" ")), long = Math.hypot(...points[b].map((x, i) => x - points[a][i]));
      return add("Ed", "0101000", ` 1e-07 1 1 0\n1  ${curve} 0 0 ${long}\n0\n`, [["+", vertices[a]], ["-", vertices[b]]]);
    });
    const shell = faces(points).map(({ at, normal, along, up, ring }) => {
      const wire = add("Wi", "0101100", "", ring.map(({ edge, same }) => [same ? "+" : "-", lines[edge]]));
      return ["+", add("Fa", "0101000", `0  1e-07 ${surfaces.push([1, ...at, ...normal, ...along, ...up].join(" "))} 0\n`, [["+", wire]])];
    });
    bodies.push(["+", add("So", "1100000", "", [["+", add("Sh", "0101100", "", shell)]])]);
  }
  add("Co", "1100000", "", bodies);
  const use = ([sign, n]) => `${sign}${shapes.length - n} 0 `;
  return `DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\nLocations 0\nCurve2ds 0\nCurves ${curves.length}\n${curves.join("\n")}\nPolygon3D 0\nPolygonOnTriangulations 0\n`
    + `Surfaces ${surfaces.length}\n${surfaces.join("\n")}\nTriangulations 0\n\nTShapes ${shapes.length}\n`
    + shapes.map(({ type, flags, data, uses }) => `${type}\n${data}\n${flags}\n${uses.map(use).join("")}*\n`).join("") + "\n+1 0 \n";
}

export const cases = {
  brep: [brep, model("unnamed", "unnamed"), /BREP/],
};
