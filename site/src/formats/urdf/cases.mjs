import { links } from "../../../scripts/shared-cases.mjs";

// A link for each part, and a joint that puts it on the plate
const robot = (parts) => `<robot name="r">${parts.map(({ name, at, size }) =>
  `<link name="${name}"><visual><geometry><box size="${size.map((x) => x / 1000).join(" ")}"/></geometry></visual></link>`
  + (name === "plate" ? "" : `<joint name="${name}-joint" type="fixed"><parent link="plate"/><child link="${name}"/><origin xyz="${at.map((x) => x / 1000).join(" ")}"/></joint>`)).join("")}</robot>`;

export const cases = {
  urdf: [robot, links, /URDF|robot description/], xacro: [robot, links, /XACRO|robot description/],
};
