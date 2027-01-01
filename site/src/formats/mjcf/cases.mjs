import { poses } from "../../../scripts/shared-cases.mjs";

const mjcf = (parts) => `<mujoco model="m"><worldbody>${parts.map(({ name, at, size }) =>
  `<body name="${name}" pos="${at.map((x) => x / 1000).join(" ")}"><geom type="box" size="${size.map((x) => x / 2000).join(" ")}"/></body>`).join("")}</worldbody></mujoco>`;

export const cases = {
  xml: [mjcf, { ...poses, reshaped: [["property_changed", "pin", "geom geometry box half-size (m)", "0.0015 0.0015 0.005", "0.002 0.0015 0.005"]] }, /MuJoCo|XML/],
};
