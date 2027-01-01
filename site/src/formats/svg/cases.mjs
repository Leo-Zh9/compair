import { shapes } from "../../../scripts/shared-cases.mjs";

const svg = (parts) => `<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="30mm" viewBox="0 0 50 30"><g fill="none" stroke="red">${parts.map(({ name, at: [x, y], size: [w, d] }) =>
  name === "plate" ? `<rect id="${name}" x="${x}" y="${y}" width="${w}" height="${d}"/>` : `<circle id="${name}" cx="${x}" cy="${y}" r="${w / 2}"/>`).join("")}</g></svg>`;

export const cases = {
  svg: [svg, shapes("circle pin", "circle stop", "25"), /SVG/],
};
